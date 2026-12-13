// 图片编码器：优先使用 Web Worker + @jsquash/webp（libwebp WASM），失败时自动降级到原生 Canvas WebP/JPEG

import type { CompressPreset } from './presets'
import type { WebpWorkerRequest, WebpWorkerResponse } from './webp-encoder.worker'
import { isAnimatedImage, supportsCanvasWebp } from './detect'
import { computeTargetDimensions, getCompressPreset, replaceFileExtension } from './presets'

// Worker 空闲 60 秒后自动销毁，回收 WASM 堆内存
const WORKER_IDLE_TTL_MS = 60_000
// 单次编码超时上限，避免异常图片或加载卡死导致上传永远挂起
const WORKER_ENCODE_TIMEOUT_MS = 20_000
// libwebp 压缩努力度（0-6）：4 兼顾压缩率与前端速度
const WEBP_ENCODE_METHOD = 4

interface PendingJob {
  resolve: (buffer: ArrayBuffer) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

let workerInstance: Worker | null = null
let workerIdleTimer: ReturnType<typeof setTimeout> | null = null
let wasmDisabled = false
let nextJobId = 1
const pendingJobs = new Map<number, PendingJob>()

function clearIdleTimer() {
  if (workerIdleTimer !== null) {
    clearTimeout(workerIdleTimer)
    workerIdleTimer = null
  }
}

function scheduleIdleTerminate() {
  clearIdleTimer()
  if (pendingJobs.size > 0 || !workerInstance)
    return
  workerIdleTimer = setTimeout(() => {
    if (pendingJobs.size === 0 && workerInstance) {
      workerInstance.terminate()
      workerInstance = null
    }
    workerIdleTimer = null
  }, WORKER_IDLE_TTL_MS)
}

function resetWorker(err: Error, disableWasm = false) {
  clearIdleTimer()
  if (workerInstance) {
    workerInstance.terminate()
    workerInstance = null
  }
  if (disableWasm)
    wasmDisabled = true
  for (const job of pendingJobs.values()) {
    clearTimeout(job.timer)
    job.reject(err)
  }
  pendingJobs.clear()
}

function getWebpWorker(): Worker | null {
  if (wasmDisabled || typeof Worker === 'undefined' || typeof WebAssembly === 'undefined')
    return null
  if (workerInstance)
    return workerInstance
  try {
    const worker = new Worker(new URL('./webp-encoder.worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', (event: MessageEvent<WebpWorkerResponse>) => {
      if (workerInstance !== worker)
        return
      const { id, buffer, error } = event.data
      const job = pendingJobs.get(id)
      if (!job)
        return
      pendingJobs.delete(id)
      clearTimeout(job.timer)
      if (buffer) {
        job.resolve(buffer)
      }
      else {
        job.reject(new Error(error || 'WebP WASM encoding failed'))
      }
      scheduleIdleTerminate()
    })
    worker.addEventListener('error', () => {
      if (workerInstance !== worker)
        return
      // Worker 脚本加载或初始化失败时熔断，后续直接走 Canvas 降级
      resetWorker(new Error('WebP worker error'), true)
    })
    workerInstance = worker
    return worker
  }
  catch {
    wasmDisabled = true
    return null
  }
}

function encodeWebpInWorker(imageData: ImageData, quality: number): Promise<Blob> {
  const worker = getWebpWorker()
  if (!worker)
    return Promise.reject(new Error('WebP worker unavailable'))

  clearIdleTimer()
  const id = nextJobId++
  // 复制一份独立 ArrayBuffer 再转移，避免底层 buffer 偏移问题
  const pixels = imageData.data.slice().buffer

  return new Promise<Blob>((resolve, reject) => {
    const timer = setTimeout(() => {
      // 超时说明 Worker 可能卡死，由 resetWorker 统一 reject 含当前任务在内的所有在途任务并回退 Canvas
      resetWorker(new Error('WebP worker encode timeout'), false)
    }, WORKER_ENCODE_TIMEOUT_MS)

    pendingJobs.set(id, {
      resolve: buffer => resolve(new Blob([buffer], { type: 'image/webp' })),
      reject,
      timer,
    })

    const req: WebpWorkerRequest = {
      id,
      buffer: pixels,
      width: imageData.width,
      height: imageData.height,
      quality,
      method: WEBP_ENCODE_METHOD,
      useSharpYuv: true,
    }
    try {
      worker.postMessage(req, [pixels])
    }
    catch (err) {
      clearTimeout(timer)
      pendingJobs.delete(id)
      reject(err instanceof Error ? err : new Error(String(err)))
      scheduleIdleTerminate()
    }
  })
}

async function encodeWithCanvas(
  canvas: HTMLCanvasElement,
  originalType: string,
  preset: CompressPreset,
): Promise<Blob | null> {
  const useWebp = supportsCanvasWebp()
  const outputType = useWebp ? 'image/webp' : originalType
  const quality = useWebp ? preset.webpQuality / 100 : preset.jpegQuality
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, outputType, quality))
}

/** 按指定压缩等级重新缩放并编码图片；动图、编码失败或未变小时原样返回 */
export async function encodeImage(file: File, level: number): Promise<File> {
  if (await isAnimatedImage(file))
    return file

  let bitmap: ImageBitmap | undefined
  let canvas: HTMLCanvasElement | undefined
  try {
    bitmap = await createImageBitmap(file)
    canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return file

    const preset = getCompressPreset(level)
    const target = computeTargetDimensions(bitmap.width, bitmap.height, preset.maxWidth)
    canvas.width = target.width
    canvas.height = target.height
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, target.width, target.height)

    let blob: Blob | null = null
    try {
      const imageData = ctx.getImageData(0, 0, target.width, target.height)
      blob = await encodeWebpInWorker(imageData, preset.webpQuality)
    }
    catch {
      // WASM 不可用或编码失败时，无感降级到浏览器原生 Canvas（优先 WebP）
      blob = await encodeWithCanvas(canvas, file.type, preset)
    }

    // 没有变小时保留原图：原图已高度压缩，或浏览器不支持编码目标格式
    if (!blob || blob.size >= file.size)
      return file

    const ext = blob.type.split('/')[1] || file.name.split('.').pop() || ''
    return new File([blob], replaceFileExtension(file.name, ext), { type: blob.type })
  }
  catch {
    // 解码失败（如文件损坏）时按原图上传，由后端决定是否接受
    return file
  }
  finally {
    bitmap?.close()
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
  }
}

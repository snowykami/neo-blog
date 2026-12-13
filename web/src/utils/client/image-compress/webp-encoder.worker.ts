/// <reference lib="webworker" />

// 在独立 Web Worker 中按需运行 @jsquash/webp（libwebp WASM），避免阻塞主线程

export interface WebpWorkerRequest {
  id: number
  buffer: ArrayBuffer
  width: number
  height: number
  quality: number
  method: number
  useSharpYuv: boolean
}

export interface WebpWorkerResponse {
  id: number
  buffer?: ArrayBuffer
  error?: string
}

let encodePromise: Promise<typeof import('@jsquash/webp/encode').default> | null = null

function getEncode() {
  if (!encodePromise) {
    encodePromise = import('@jsquash/webp/encode').then(mod => mod.default)
  }
  return encodePromise
}

globalThis.addEventListener('message', async (event: MessageEvent<WebpWorkerRequest>) => {
  const { id, buffer, width, height, quality, method, useSharpYuv } = event.data
  try {
    const encode = await getEncode()
    const imageData = new ImageData(new Uint8ClampedArray(buffer), width, height)
    const encoded = await encode(imageData, {
      quality,
      method,
      use_sharp_yuv: useSharpYuv ? 1 : 0,
    })
    const reply: WebpWorkerResponse = { id, buffer: encoded }
    globalThis.postMessage(reply, [encoded])
  }
  catch (err) {
    const reply: WebpWorkerResponse = {
      id,
      error: err instanceof Error ? err.message : String(err),
    }
    globalThis.postMessage(reply)
  }
})

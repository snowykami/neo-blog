// 图片格式与动图头探测（跳过动图 WebP / APNG，避免压扁为静态第一帧）

// 只处理可重新编码的位图格式；GIF 会丢失动画，SVG 是矢量图，AVIF 已高效压缩，均保持原样
const COMPRESSIBLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

// 读取前 64 KiB 足够覆盖 PNG/WebP 头部元数据块
const HEADER_SNIFF_BYTES = 64 * 1024

export function isCompressibleImage(file: Blob): boolean {
  return COMPRESSIBLE_TYPES.has(file.type)
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24)
      | (bytes[offset + 1] << 16)
      | (bytes[offset + 2] << 8)
      | bytes[offset + 3]) >>> 0
  )
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]
      | (bytes[offset + 1] << 8)
      | (bytes[offset + 2] << 16)
      | (bytes[offset + 3] << 24)) >>> 0
  )
}

function matchAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.length)
    return false
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i))
      return false
  }
  return true
}

/** 检测 WebP 是否为动图（RIFF/WEBP 中存在带动画标志位的 VP8X 或 ANIM 块） */
export function isAnimatedWebpBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || !matchAscii(bytes, 0, 'RIFF') || !matchAscii(bytes, 8, 'WEBP'))
    return false

  let offset = 12
  while (offset + 8 <= bytes.length) {
    const chunkSize = readUint32LE(bytes, offset + 4)
    if (matchAscii(bytes, offset, 'VP8X') && offset + 9 <= bytes.length) {
      // VP8X flags 第 1 字节的 bit 1 (0x02) 表示包含动画
      if ((bytes[offset + 8] & 0x02) !== 0)
        return true
    }
    if (matchAscii(bytes, offset, 'ANIM'))
      return true
    // RIFF chunk 偶数字节对齐
    const step = 8 + chunkSize + (chunkSize & 1)
    if (step <= 8)
      break
    offset += step
  }
  return false
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] as const

/** 检测 PNG 是否为 APNG 动图（IDAT 之前存在 acTL 块） */
export function isAnimatedPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 24)
    return false
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i])
      return false
  }

  let offset = 8
  while (offset + 8 <= bytes.length) {
    const chunkLen = readUint32BE(bytes, offset)
    if (matchAscii(bytes, offset + 4, 'acTL'))
      return true
    if (matchAscii(bytes, offset + 4, 'IDAT') || matchAscii(bytes, offset + 4, 'IEND'))
      return false
    // length(4) + type(4) + data(chunkLen) + crc(4)
    const next = offset + 12 + chunkLen
    if (next <= offset)
      break
    offset = next
  }
  return false
}

const animatedCache = new WeakMap<Blob, boolean>()

/** 同步读取已探测过的动图结论（尚未探测或非动图返回 false） */
export function isKnownAnimatedImage(file: Blob): boolean {
  return animatedCache.get(file) === true
}

/** 异步判断文件是否为动图（Animated WebP / APNG）；解码失败按非动图处理 */
export async function isAnimatedImage(file: Blob): Promise<boolean> {
  if (file.type !== 'image/webp' && file.type !== 'image/png')
    return false
  const cached = animatedCache.get(file)
  if (cached !== undefined)
    return cached
  try {
    const buffer = await file.slice(0, HEADER_SNIFF_BYTES).arrayBuffer()
    const bytes = new Uint8Array(buffer)
    const animated = file.type === 'image/webp' ? isAnimatedWebpBytes(bytes) : isAnimatedPngBytes(bytes)
    animatedCache.set(file, animated)
    return animated
  }
  catch {
    return false
  }
}

let cachedWebpSupport: boolean | null = null

/** 探测浏览器原生 Canvas 是否支持输出 image/webp，结果在页面生命周期内缓存 */
export function supportsCanvasWebp(): boolean {
  if (cachedWebpSupport !== null)
    return cachedWebpSupport
  if (typeof document === 'undefined') {
    cachedWebpSupport = false
    return false
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    cachedWebpSupport = canvas.toDataURL('image/webp').startsWith('data:image/webp')
  }
  catch {
    cachedWebpSupport = false
  }
  return cachedWebpSupport
}

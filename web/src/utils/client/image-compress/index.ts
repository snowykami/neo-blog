// 上传前在浏览器内压缩图片：按档位控制分辨率上限与 WebP 编码质量，0 不压缩

import { isCompressibleImage } from './detect'
import { encodeImage } from './encoder'
import { clampCompressLevel } from './presets'

export {
  isAnimatedImage,
  isAnimatedPngBytes,
  isAnimatedWebpBytes,
  isCompressibleImage,
  isKnownAnimatedImage,
} from './detect'
export {
  clampCompressLevel,
  COMPRESS_MAX_PIXELS,
  COMPRESS_MAX_WIDTH,
  COMPRESS_PRESETS,
  type CompressPreset,
  type CompressPresetKey,
  compressQuality,
  computeTargetDimensions,
  DEFAULT_COMPRESS_LEVEL,
  getCompressPreset,
  replaceFileExtension,
  snapToCompressPreset,
} from './presets'

interface CompressEntry {
  promise: Promise<File>
  result?: File
}

// 同一文件同一等级只压缩一次：界面预览算好的结果在上传时直接复用，展示的体积即实际上传的体积
const cache = new WeakMap<File, Map<number, CompressEntry>>()

/** 按压缩等级压缩图片；不需要压缩或不支持的格式原样返回 */
export function compressImage(file: File, level: number): Promise<File> {
  const clamped = clampCompressLevel(level)
  if (clamped === 0 || !isCompressibleImage(file))
    return Promise.resolve(file)
  let byLevel = cache.get(file)
  if (!byLevel) {
    byLevel = new Map()
    cache.set(file, byLevel)
  }
  let entry = byLevel.get(clamped)
  if (!entry) {
    const created: CompressEntry = {
      promise: encodeImage(file, clamped).then((result) => {
        created.result = result
        return result
      }),
    }
    entry = created
    byLevel.set(clamped, entry)
  }
  return entry.promise
}

/** 同步读取已完成的压缩结果，尚未压缩完成时返回 undefined */
export function peekCompressedImage(file: File, level: number): File | undefined {
  const clamped = clampCompressLevel(level)
  if (clamped === 0 || !isCompressibleImage(file))
    return file
  return cache.get(file)?.get(clamped)?.result
}

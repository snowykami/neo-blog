// 图片压缩档位与分辨率约束配置

/** 默认均衡档的最大宽度（保留导出兼容） */
export const COMPRESS_MAX_WIDTH = 1920

/** 单张图片的最大像素总量上限（约 16MP），防止极端长图/大图触发浏览器 Canvas 内存上限 */
export const COMPRESS_MAX_PIXELS = 16_000_000

/** 默认压缩等级，对应「均衡」档 */
export const DEFAULT_COMPRESS_LEVEL = 5

export interface CompressPreset {
  readonly key: 'original' | 'high' | 'balanced' | 'small'
  /** 对外兼容的压缩等级编号（用于 localStorage 与接口参数） */
  readonly level: number
  /** 目标最大宽度（px）；Infinity 表示不缩放 */
  readonly maxWidth: number
  /** libwebp / WebP 质量（0–100，按实测甜点区校准） */
  readonly webpQuality: number
  /** 无法编码 WebP 时回退到 JPEG 的质量（0–1） */
  readonly jpegQuality: number
}

/** 界面提供的压缩档位，从轻到重排列 */
export const COMPRESS_PRESETS = [
  { key: 'original', level: 0, maxWidth: Number.POSITIVE_INFINITY, webpQuality: 100, jpegQuality: 1 },
  { key: 'high', level: 2, maxWidth: 2560, webpQuality: 85, jpegQuality: 0.9 },
  { key: 'balanced', level: 5, maxWidth: 1920, webpQuality: 78, jpegQuality: 0.84 },
  { key: 'small', level: 7, maxWidth: 1440, webpQuality: 70, jpegQuality: 0.75 },
] as const satisfies readonly CompressPreset[]

export type CompressPresetKey = (typeof COMPRESS_PRESETS)[number]['key']

export function clampCompressLevel(level: number): number {
  return Math.min(Math.max(Math.round(level || 0), 0), 10)
}

/** 把任意等级（如本地存储中的值或调用方传入的默认值）归到最接近的档位 */
export function snapToCompressPreset(level: unknown): number {
  if (typeof level !== 'number' || !Number.isFinite(level))
    return DEFAULT_COMPRESS_LEVEL
  return COMPRESS_PRESETS.reduce<number>(
    (best, preset) => (Math.abs(preset.level - level) < Math.abs(best - level) ? preset.level : best),
    COMPRESS_PRESETS[0].level,
  )
}

/** 根据等级读取对应的档位配置（非预设值自动吸附到最近档位） */
export function getCompressPreset(level: number): CompressPreset {
  const snapped = snapToCompressPreset(clampCompressLevel(level))
  return COMPRESS_PRESETS.find(preset => preset.level === snapped) ?? COMPRESS_PRESETS[2]
}

/** 压缩等级对应的视觉质量小数（0–1），用于界面展示与 Canvas WebP 编码 */
export function compressQuality(level: number): number {
  const clamped = clampCompressLevel(level)
  if (clamped === 0)
    return 1
  return getCompressPreset(clamped).webpQuality / 100
}

/**
 * 计算缩放后的目标尺寸：
 * - 以最大宽度为主约束，避免把超长竖图（如网页长截图）按长边压成无法辨认的细条；
 * - 同时以最大像素总量兜底，防止极端尺寸超出浏览器 Canvas 内存限制；
 * - 绝不放大原图。
 */
export function computeTargetDimensions(
  width: number,
  height: number,
  maxWidth: number,
  maxPixels = COMPRESS_MAX_PIXELS,
): { width: number, height: number } {
  if (width <= 0 || height <= 0)
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }

  let scale = 1
  if (Number.isFinite(maxWidth) && width > maxWidth)
    scale = Math.min(scale, maxWidth / width)

  const pixels = width * height
  if (Number.isFinite(maxPixels) && maxPixels > 0 && pixels * scale * scale > maxPixels)
    scale = Math.min(scale, Math.sqrt(maxPixels / pixels))

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** 将文件名后缀替换为目标扩展名（无后缀时直接追加） */
export function replaceFileExtension(name: string, ext: string): string {
  const cleanExt = ext.replace(/^\.+/, '')
  if (!cleanExt)
    return name
  if (/\.[^/.]+$/.test(name))
    return name.replace(/\.[^/.]+$/, `.${cleanExt}`)
  return `${name}.${cleanExt}`
}

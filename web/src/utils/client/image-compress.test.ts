import { describe, expect, it } from 'vitest'
import {
  COMPRESS_PRESETS,
  compressImage,
  compressQuality,
  computeTargetDimensions,
  DEFAULT_COMPRESS_LEVEL,
  getCompressPreset,
  isAnimatedImage,
  isAnimatedPngBytes,
  isAnimatedWebpBytes,
  isCompressibleImage,
  peekCompressedImage,
  replaceFileExtension,
  snapToCompressPreset,
} from './image-compress'

function makeAsciiBytes(text: string): Uint8Array {
  return Uint8Array.from(text, ch => ch.charCodeAt(0))
}

describe('image-compress', () => {
  it('档位保留原有 level 编号，并使用校准后的 WebP 甜点质量与宽度上限', () => {
    expect(COMPRESS_PRESETS.map(preset => [preset.key, preset.level, preset.maxWidth, preset.webpQuality])).toEqual([
      ['original', 0, Number.POSITIVE_INFINITY, 100],
      ['high', 2, 2560, 85],
      ['balanced', 5, 1920, 78],
      ['small', 7, 1440, 70],
    ])
    expect(compressQuality(0)).toBeCloseTo(1)
    expect(compressQuality(2)).toBeCloseTo(0.85)
    expect(compressQuality(5)).toBeCloseTo(0.78)
    expect(compressQuality(7)).toBeCloseTo(0.7)
    expect(getCompressPreset(3).key).toBe('high')
    expect(DEFAULT_COMPRESS_LEVEL).toBe(5)
  })

  it('把任意等级归到最接近的档位，非法值回退到默认档', () => {
    expect(snapToCompressPreset(0)).toBe(0)
    expect(snapToCompressPreset(3)).toBe(2)
    expect(snapToCompressPreset(5)).toBe(5)
    expect(snapToCompressPreset(10)).toBe(7)
    expect(snapToCompressPreset(null)).toBe(DEFAULT_COMPRESS_LEVEL)
    expect(snapToCompressPreset('5')).toBe(DEFAULT_COMPRESS_LEVEL)
    expect(snapToCompressPreset(Number.NaN)).toBe(DEFAULT_COMPRESS_LEVEL)
  })

  it('按最大宽度缩放，保护超长竖图，同时受最大像素上限兜底且不放大原图', () => {
    // 4K 横图压到 1920
    expect(computeTargetDimensions(3840, 2160, 1920)).toEqual({ width: 1920, height: 1080 })
    // 小于上限时不放大
    expect(computeTargetDimensions(1200, 800, 1920)).toEqual({ width: 1200, height: 800 })
    // 合理长截图（1080×6000，6.48MP < 16MP）保持原始清晰宽度
    expect(computeTargetDimensions(1080, 6000, 1920)).toEqual({ width: 1080, height: 6000 })
    // 极端超大图受 maxPixels 兜底
    const capped = computeTargetDimensions(2000, 20000, 2560, 16_000_000)
    expect(capped.width * capped.height).toBeLessThanOrEqual(16_010_000)
    expect(capped.width).toBeLessThan(2000)
  })

  it('正确替换或追加文件扩展名', () => {
    expect(replaceFileExtension('photo.jpg', 'webp')).toBe('photo.webp')
    expect(replaceFileExtension('my.backup.png', '.webp')).toBe('my.backup.webp')
    expect(replaceFileExtension('avatar', 'webp')).toBe('avatar.webp')
  })

  it('只压缩支持重编码的位图格式（跳过 GIF / SVG / AVIF / 非图片）', () => {
    expect(isCompressibleImage(new Blob([], { type: 'image/jpeg' }))).toBe(true)
    expect(isCompressibleImage(new Blob([], { type: 'image/png' }))).toBe(true)
    expect(isCompressibleImage(new Blob([], { type: 'image/webp' }))).toBe(true)
    expect(isCompressibleImage(new Blob([], { type: 'image/avif' }))).toBe(false)
    expect(isCompressibleImage(new Blob([], { type: 'image/gif' }))).toBe(false)
    expect(isCompressibleImage(new Blob([], { type: 'image/svg+xml' }))).toBe(false)
    expect(isCompressibleImage(new Blob([], { type: 'application/pdf' }))).toBe(false)
  })

  it('识别 Animated WebP 与 APNG 动图并跳过压缩', async () => {
    // 构造带 VP8X 动画标志位 (0x02) 的 WebP 头
    const animWebp = new Uint8Array(24)
    animWebp.set(makeAsciiBytes('RIFF'), 0)
    animWebp.set(makeAsciiBytes('WEBP'), 8)
    animWebp.set(makeAsciiBytes('VP8X'), 12)
    animWebp[16] = 10 // chunk size = 10
    animWebp[20] = 0x02 // animation flag
    expect(isAnimatedWebpBytes(animWebp)).toBe(true)

    const staticWebp = new Uint8Array(animWebp)
    staticWebp[20] = 0x00
    expect(isAnimatedWebpBytes(staticWebp)).toBe(false)

    // 构造含 acTL 块的 APNG 头
    const apng = new Uint8Array(28)
    apng.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 0) // PNG sig
    apng[11] = 8 // acTL length = 8
    apng.set(makeAsciiBytes('acTL'), 12)
    apng[19] = 2 // num_frames = 2
    expect(isAnimatedPngBytes(apng)).toBe(true)

    const apngFile = new File([apng], 'anim.png', { type: 'image/png' })
    expect(await isAnimatedImage(apngFile)).toBe(true)
    expect(await compressImage(apngFile, 5)).toBe(apngFile)
  })

  it('原图档与不支持的格式原样返回', async () => {
    const png = new File(['png'], 'a.png', { type: 'image/png' })
    const gif = new File(['gif'], 'a.gif', { type: 'image/gif' })
    expect(await compressImage(png, 0)).toBe(png)
    expect(await compressImage(gif, 5)).toBe(gif)
    expect(peekCompressedImage(png, 0)).toBe(png)
    expect(peekCompressedImage(gif, 5)).toBe(gif)
    expect(peekCompressedImage(png, 5)).toBeUndefined()
  })

  it('解码失败时按原图上传，且同一文件同一等级只压缩一次', async () => {
    const broken = new File(['not an image'], 'broken.jpg', { type: 'image/jpeg' })
    const first = compressImage(broken, 5)
    expect(compressImage(broken, 5)).toBe(first)
    expect(await first).toBe(broken)
    expect(peekCompressedImage(broken, 5)).toBe(broken)
  })
})

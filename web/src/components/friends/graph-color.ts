// 星点共用适合深色画布的明度，只需保存 OKLab 的两个色度分量。
export interface StarTint { a: number, b: number }

const linear = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
})

function tint(r: number, g: number, b: number): StarTint {
  const l = Math.cbrt(0.41222147 * r + 0.53633254 * g + 0.05144599 * b)
  const m = Math.cbrt(0.2119035 * r + 0.68069955 * g + 0.10739696 * b)
  const s = Math.cbrt(0.08830246 * r + 0.28171884 * g + 0.6299787 * b)
  return {
    a: 1.9779985 * l - 2.4285922 * m + 0.4505937 * s,
    b: 0.025904 * l + 0.7827718 * m - 0.8086758 * s,
  }
}

export function paletteTint(hex: string) {
  const rgb = Number.parseInt(hex.slice(1), 16)
  return tint(linear[rgb >> 16], linear[(rgb >> 8) & 255], linear[rgb & 255])
}

// 按色相聚类，让头像里的主体色比白底、黑边或零星高亮像素更有代表性。
export function dominantTint(pixels: Uint8ClampedArray) {
  const bins = Array.from({ length: 12 }, () => ({ a: 0, b: 0, weight: 0 }))
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128)
      continue
    const { a, b } = tint(linear[pixels[i]], linear[pixels[i + 1]], linear[pixels[i + 2]])
    const chroma = Math.hypot(a, b)
    if (chroma < 0.035)
      continue
    const bin = bins[(Math.round(Math.atan2(b, a) * 6 / Math.PI) + 12) % 12]
    bin.a += a * chroma
    bin.b += b * chroma
    bin.weight += chroma
  }
  const best = bins.reduce((x, y) => x.weight > y.weight ? x : y)
  if (!best.weight)
    return
  return { a: best.a / best.weight, b: best.b / best.weight }
}

export function mixStarTints(colors: StarTint[]) {
  let a = 0
  let b = 0
  for (const color of colors) {
    // 在混合前平衡饱和度，避免鲜艳头像压过其他来源。
    const scale = 0.13 / Math.max(0.04, Math.hypot(color.a, color.b))
    a += color.a * scale
    b += color.b * scale
  }
  const count = Math.max(1, colors.length)
  // 互补色自然过渡到银白，轻微补偿多来源混色造成的褪色。
  const gain = Math.min(1.35 / count, 0.13 / Math.max(0.001, Math.hypot(a, b)))
  return `oklab(80% ${(a * gain).toFixed(5)} ${(b * gain).toFixed(5)})`
}

export function sampleAvatar(image: HTMLImageElement) {
  // 独立小画布避免跨域图片污染后续取色，只在头像首次加载时读取像素。
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 20
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx)
    return
  try {
    ctx.arc(10, 10, 10, 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(image, 0, 0, 20, 20)
    return dominantTint(ctx.getImageData(0, 0, 20, 20).data)
  }
  catch {
    // 跨域头像仍可显示，沿用友链卡片配色。
    return undefined
  }
}

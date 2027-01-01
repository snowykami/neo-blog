'use client'

import { usePageBackground } from '@/contexts/page-background-context'

export function PageBackground() {
  const { background, slots } = usePageBackground()
  const hasSlots = Boolean(slots.base || slots.overlay || slots.left || slots.right)
  const hasImage = background.enabled && Boolean(background.image)
  const hasColor = background.enabled && Boolean(background.color)
  // 蒙版颜色单独也能顶一个纯色背景，所以它自己也算「有内容」
  const hasVeilColor = background.enabled && Boolean(background.veilColor)
  const needsSolidBackdrop = hasImage || hasColor || hasVeilColor || Boolean(slots.base)

  if (!needsSolidBackdrop && !hasSlots)
    return null

  return (
    <div aria-hidden className="pb-root">
      {/* 底色：仅在需要承托背景图/蒙版时渲染，缺省跟随主题 --background */}
      {needsSolidBackdrop && (
        <div className="pb-color" style={hasColor ? { background: background.color } : undefined} />
      )}

      {/* 任意内容：最底层，遮在底色之上、背景图之下（渐变 div、色块、视频等） */}
      {slots.base && <div className="pb-slot-base">{slots.base}</div>}

      {hasImage && background.image && (
        <div
          className="pb-image"
          style={{
            backgroundImage: `url("${background.image.src}")`,
            backgroundPosition: background.image.position,
            backgroundSize: background.image.size,
            filter: background.image.blur > 0 ? `blur(${background.image.blur}px)` : undefined,
            // 模糊会把边缘糊掉，稍微放大盖住
            transform: background.image.blur > 0 ? `scale(${1 + background.image.blur / 60})` : undefined,
            opacity: background.image.opacity,
          }}
        />
      )}

      {/*
        * 蒙版：有背景图时压住图片保证正文对比度；没有背景图时它就是纯色背景
        * （颜色 × 不透明度 直接铺在底色上）。颜色留空则由 CSS 回退到 var(--background)。
        */}
      {(hasImage || hasVeilColor) && (
        <div
          className="pb-veil"
          style={{
            opacity: background.veil,
            ...(background.veilColor ? { '--pb-veil-color': background.veilColor } : {}),
          } as React.CSSProperties}
        />
      )}

      {/* 任意内容：背景图与遮罩之上的整屏覆盖层（噪点、暗角…） */}
      {slots.overlay && <div className="pb-slot-overlay">{slots.overlay}</div>}

      {/* 任意内容：两侧轨道，由调用方决定画什么 */}
      {slots.left && <div className="pb-rail pb-rail-left">{slots.left}</div>}
      {slots.right && <div className="pb-rail pb-rail-right">{slots.right}</div>}
    </div>
  )
}

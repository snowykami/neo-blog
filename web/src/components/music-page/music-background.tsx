'use client'

import { SafeImage } from '@/components/common/safe-image'
import { cn } from '@/lib/utils'
import { formatMusicCoverUrl } from '@/utils/common/image'

/**
 * 播放器页的动态背景（第一期，见 spec 8.10）：放大并高度模糊的封面 + 压暗遮罩，切歌时淡入新封面。
 * 模糊后看不出细节，只请求小尺寸图片；压暗遮罩保证任意封面配色下白色歌词都可读。
 * contained 时铺满最近的定位祖先（悬浮播放器的卡片），否则铺满视口；imageClassName 用于调整封面的样式（如很小的区域里减小模糊半径）；
 * morphBackdrop 时标为顶栏灵动岛展开形变的底色：形变的外壳复制它，胶囊比面板宽出来的部分也是模糊封面而不是纯色（见 topbar-island/island-morph.ts）
 */
export function MusicBackground({ cover, contained = false, imageClassName, morphBackdrop = false }: { cover?: string, contained?: boolean, imageClassName?: string, morphBackdrop?: boolean }) {
  // 全屏播放器页将模糊封面渲染在 1/4 面积内层再经 GPU 放大 2.5 倍（等效 60px 高斯模糊半径），将高分屏离屏模糊显存与带宽压低 75%
  const compactBlurBuffer = !contained && !morphBackdrop && !imageClassName
  return (
    // 播放器页副歌开唱时的镜头推近：data-stage-push 为推近到底时多放大的比例，由 MusicStageEffects 逐帧写入 scale；
    // 单独成为合成层，缩放只改合成参数，不重绘模糊的封面；小窗不推近
    <div
      aria-hidden
      data-stage-push={contained ? undefined : 0.06}
      data-island-morph-bg={morphBackdrop ? '' : undefined}
      className={cn('pointer-events-none inset-0 overflow-hidden bg-neutral-950', contained ? 'absolute' : 'fixed will-change-[scale]')}
    >
      {cover && (
        compactBlurBuffer
          ? (
              <div className="absolute inset-[25%] scale-[2.5] transform-gpu will-change-transform">
                <SafeImage
                  key={cover}
                  src={formatMusicCoverUrl(cover, 256)}
                  alt=""
                  fill
                  sizes="256px"
                  quality={45}
                  fallback={null}
                  className="animate-in object-cover opacity-80 blur-xl saturate-150 duration-1000 fade-in"
                />
              </div>
            )
          : (
              <SafeImage
                // 换封面时重新挂载以触发淡入
                key={cover}
                src={formatMusicCoverUrl(cover, 256)}
                alt=""
                fill
                sizes="256px"
                quality={45}
                fallback={null}
                className={cn('scale-125 animate-in object-cover opacity-80 blur-3xl saturate-150 duration-1000 fade-in', imageClassName)}
              />
            )
      )}
      {compactBlurBuffer && cover && (
        <div
          key={cover}
          className="absolute inset-0 animate-in duration-1000 fade-in"
          style={{
            background: 'radial-gradient(ellipse at 78% 24%, color-mix(in srgb, var(--lyric-accent, transparent) 32%, transparent), transparent 65%), linear-gradient(155deg, #39588144, transparent 48%, #10132599)',
          }}
        />
      )}
      <div className="absolute inset-0 bg-black/50" />
    </div>
  )
}

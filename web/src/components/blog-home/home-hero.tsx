'use client'

import type { HomeHeroHeight, HomeHeroPosition, HomeHeroSettings } from '@/utils/common/siteinfo'
import { useSearchParams } from 'next/navigation'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { SafeImage } from '@/components/common/safe-image'
import { useNav } from '@/contexts/nav-context'
import { useSiteInfo } from '@/contexts/site-info-context'
import { usePathname } from '@/i18n/navigation'
import { cn } from '@/lib/utils'
import SceneObject from './scenery/scene-object'

const HEIGHT_CLASS: Record<HomeHeroHeight, string> = {
  compact: 'h-[clamp(230px,34vh,320px)] md:h-[clamp(300px,38vh,400px)]',
  standard: 'h-[clamp(280px,44vh,420px)] md:h-[clamp(380px,52vh,540px)]',
  immersive: 'h-[clamp(340px,56vh,540px)] md:h-[clamp(480px,72vh,740px)]',
}

const POSITION_CLASS: Record<HomeHeroPosition, string> = {
  center: 'object-center',
  top: 'object-top',
  bottom: 'object-bottom',
}

function resolveHeroHeight(value?: string): HomeHeroHeight {
  return value === 'standard' || value === 'immersive' ? value : 'compact'
}

function resolveHeroPosition(value?: string): HomeHeroPosition {
  return value === 'top' || value === 'bottom' ? value : 'center'
}

// 隔离在独立 Suspense 中读取查询参数：避免阻塞首页完整静态 HTML 直出；
// 仅在默认首页（第 1 页且无标签/分类/搜索筛选）展示头图，翻页或筛选时自动收起以保持浏览效率
function HomeHeroQueryWatcher({ onChange }: { onChange: (isDefault: boolean) => void }) {
  const searchParams = useSearchParams()
  const label = searchParams.get('label')
  const category = searchParams.get('category')
  const query = searchParams.get('query')
  const rawPage = searchParams.get('page')
  const page = rawPage ? Number.parseInt(rawPage, 10) : 1
  const isDefault = !label && !category && !query && (!Number.isFinite(page) || page <= 1)

  useEffect(() => {
    onChange(isDefault)
  }, [isDefault, onChange])

  return null
}

/**
 * 首页头图布局壳：
 * - 头图顶到视口最上方（位于吸顶顶栏之下），底部通过 CSS mask-image 非线性羽化到透明，无缝融入下方背景
 * - 下方内容区（SiteShell）轻微上叠进头图渐变尾端，形成自然的空间层次
 * - 当头图可见且用户尚未滚动到内容区时，通知 NavContext 将顶栏切为半透明毛玻璃；滑入内容区或离开首页后恢复实底卡片
 */
export function HomeHeroLayout({
  initialHero,
  children,
}: {
  initialHero?: HomeHeroSettings
  children: React.ReactNode
}) {
  const { siteInfo, isLoaded } = useSiteInfo()
  const { setHeroGlass } = useNav()
  const pathname = usePathname() || '/'
  const [isDefaultView, setIsDefaultView] = useState(true)
  // 记录最终加载失败（含 SafeImage 内部降级重试后仍失败）的头图来源，场景失败后显示图片：
  // 双图模式下单边失效自动回退到另一张有效图；全部失效时收起头图容器并恢复实底顶栏，避免顶部留出大片空白
  const [failedSources, setFailedSources] = useState<string[]>([])
  const contentRef = useRef<HTMLDivElement>(null)

  const handleDefaultViewChange = useCallback((next: boolean) => {
    setIsDefaultView(next)
  }, [])

  const markSourceFailed = useCallback((url: string) => {
    if (!url)
      return
    setFailedSources(prev => (prev.includes(url) ? prev : [...prev, url]))
  }, [])

  // 客户端加载完成后同步最新站点配置，确保后台保存后能立即反映
  const hero = (isLoaded ? siteInfo.homeHero : initialHero) ?? initialHero
  const rawLightImage = hero?.image?.trim() || ''
  const rawDarkImage = hero?.darkImage?.trim() || ''
  const lightImage = rawLightImage && !failedSources.includes(rawLightImage) ? rawLightImage : ''
  const darkImage = rawDarkImage && !failedSources.includes(rawDarkImage) ? rawDarkImage : ''
  const hasBothImages = Boolean(lightImage && darkImage)
  const singleImage = lightImage || darkImage
  const scene = typeof hero?.scene === 'string' && !failedSources.includes(hero.scene) ? hero.scene : ''
  const showHero = Boolean(scene || singleImage) && isDefaultView
  const heightClass = HEIGHT_CLASS[resolveHeroHeight(hero?.height)]
  const positionClass = POSITION_CLASS[resolveHeroPosition(hero?.position)]
  const isHomeRoute = pathname === '/'

  useEffect(() => {
    if (!showHero || !isHomeRoute) {
      setHeroGlass(false)
      return
    }

    let rafId = 0
    const update = () => {
      rafId = 0
      const contentEl = contentRef.current
      if (!contentEl) {
        setHeroGlass(false)
        return
      }
      const headerEl = document.querySelector<HTMLElement>('[data-site-header="sticky"]')
      const headerBottom = headerEl ? headerEl.getBoundingClientRect().bottom : 72
      // 内容区卡片顶边滑至顶栏下沿附近时切回实底卡片，避免毛玻璃压在正文卡片上影响层次
      const contentTop = contentEl.getBoundingClientRect().top
      setHeroGlass(contentTop > headerBottom + 8)
    }

    const scheduleUpdate = () => {
      if (rafId === 0)
        rafId = window.requestAnimationFrame(update)
    }

    update()
    window.addEventListener('scroll', scheduleUpdate, { passive: true })
    window.addEventListener('resize', scheduleUpdate, { passive: true })
    return () => {
      if (rafId !== 0)
        window.cancelAnimationFrame(rafId)
      window.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
      setHeroGlass(false)
    }
  }, [isHomeRoute, setHeroGlass, showHero])

  return (
    <>
      <Suspense fallback={null}>
        <HomeHeroQueryWatcher onChange={handleDefaultViewChange} />
      </Suspense>

      {showHero && (
        <div
          aria-hidden="true"
          data-home-hero
          className={cn(
            'pointer-events-none relative -mt-[var(--nav-h)] w-full select-none overflow-hidden',
            heightClass,
          )}
        >
          <div className="home-hero-mask relative h-full w-full">
            {scene
              ? <SceneObject hero={hero!} onError={markSourceFailed} />
              : hasBothImages
                ? (
                    <>
                      <SafeImage
                        src={lightImage}
                        alt=""
                        fill
                        sizes="100vw"
                        quality={75}
                        loading="eager"
                        fetchPriority="high"
                        fallback={null}
                        onError={() => markSourceFailed(lightImage)}
                        className={cn('object-cover dark:hidden', positionClass)}
                      />
                      <SafeImage
                        src={darkImage}
                        alt=""
                        fill
                        sizes="100vw"
                        quality={75}
                        loading="eager"
                        fetchPriority="high"
                        fallback={null}
                        onError={() => markSourceFailed(darkImage)}
                        className={cn('hidden object-cover dark:block', positionClass)}
                      />
                    </>
                  )
                : (
                    <SafeImage
                      src={singleImage}
                      alt=""
                      fill
                      sizes="100vw"
                      quality={75}
                      loading="eager"
                      fetchPriority="high"
                      fallback={null}
                      onError={() => markSourceFailed(singleImage)}
                      className={cn('object-cover dark:brightness-[0.84]', positionClass)}
                    />
                  )}
            {/* 顶部极轻柔压暗护底，增强悬浮毛玻璃顶栏的边缘层次 */}
            <div className="absolute inset-x-0 top-0 h-[calc(var(--nav-h)+2.5rem)] bg-gradient-to-b from-black/14 to-transparent dark:from-black/28" />
          </div>
        </div>
      )}

      <div
        ref={contentRef}
        className={cn(
          showHero && 'relative z-10 -mt-12 md:-mt-16 [&>[data-site-shell]]:pt-2 [&>[data-site-shell]]:md:pt-2',
        )}
      >
        {children}
      </div>
    </>
  )
}

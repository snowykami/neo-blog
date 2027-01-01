'use client'

import type { Scene } from './scene'
import type { HomeHeroSettings } from '@/utils/common/siteinfo'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useDevice } from '@/contexts/device-context'
import { usePageBackground } from '@/contexts/page-background-context'
import { useTheme } from '@/contexts/theme-context'
import { enhance } from './enhance'
import { boundaries, periodIndex, scenePeriod } from './period'
import { sceneUrl } from './resource'

export default function SceneObject({ hero, onError }: { hero: HomeHeroSettings, onError: (source: string) => void }) {
  const ref = useRef<HTMLObjectElement>(null)
  const source = hero.scene || ''
  const { mode, isDark } = useDevice()
  const [hour, setHour] = useState<number>()
  const { theme, enabled } = useTheme()
  const { background } = usePageBackground()
  const holiday = enabled && background.decorations ? theme?.id : undefined
  const scene = useMemo(() => {
    try {
      return JSON.parse(source) as Scene
    }
    catch {
      return null
    }
  }, [source])
  const index = hour !== undefined && Array.isArray(scene?.times)
    ? periodIndex(scene.times, scenePeriod(mode, hour, isDark), isDark)
    : -1
  // 在首个布局阶段与 DeviceProvider 一起确定时段，避免先下载、显示错误的默认场景。
  const url = hour === undefined ? null : sceneUrl(hero, index < 0 || index === scene?.time ? undefined : index)

  useLayoutEffect(() => {
    let timer: number | undefined
    function sync() {
      window.clearTimeout(timer)
      const now = new Date()
      setHour(now.getHours())
      if (mode !== 'system')
        return
      const next = new Date(now)
      next.setHours(boundaries.find(h => h > now.getHours()) ?? 24 + boundaries[0], 0, 0, 0)
      timer = window.setTimeout(sync, next.getTime() - now.getTime())
    }
    sync()
    if (mode !== 'system')
      return
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pageshow', sync)
    window.addEventListener('focus', sync)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pageshow', sync)
      window.removeEventListener('focus', sync)
    }
  }, [mode])

  useEffect(() => {
    const host = ref.current
    if (!host)
      return

    let dispose: (() => void) | undefined
    const attach = (event?: Event) => {
      const doc = host.contentDocument
      const svg = doc?.querySelector<SVGSVGElement>('svg[data-focus]')
      if (!svg) {
        // 加载失败时浏览器已显示 object 后备内容，仍在请求时不能提前判错。
        const completed = doc?.readyState === 'complete' && doc.URL !== 'about:blank'
        if (event || completed || host.firstElementChild?.getClientRects().length)
          onError(source)
        return
      }
      dispose?.()
      dispose = enhance(host, svg)
    }
    // 命中浏览器缓存时资源可能已经就绪。
    host.addEventListener('load', attach)
    attach()
    return () => {
      host.removeEventListener('load', attach)
      dispose?.()
    }
  }, [url, source, onError])

  // 只切换 SVG 内的细节，不重载场景，也不打断列车动画。
  useEffect(() => {
    const host = ref.current
    if (!host)
      return
    const detail = holiday === 'spring-festival' || holiday === 'lantern-festival' ? 'lantern' : holiday
    let burst: Animation | undefined
    const sync = () => {
      burst?.cancel()
      host.contentDocument?.querySelectorAll<SVGGElement>('[data-holiday]').forEach((node) => {
        const show = node.dataset.holiday === detail
        node.setAttribute('display', show ? 'inline' : 'none')
        if (show && detail === 'new-year' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          // 夜空里只绽放一次，避免持续吸引阅读时的注意力。
          burst = node.animate([
            { transform: 'scale(0.1)', opacity: 0 },
            { transform: 'scale(0.8)', opacity: 0.85, offset: 0.3 },
            { transform: 'translateY(8px) scale(1)', opacity: 0 },
          ], { duration: 2200, fill: 'forwards' })
        }
      })
    }
    host.addEventListener('load', sync)
    sync()
    return () => {
      host.removeEventListener('load', sync)
      burst?.cancel()
    }
  }, [url, holiday])

  if (!url)
    return <noscript><object data={sceneUrl(hero)} type="image/svg+xml" tabIndex={-1} className="block size-full" /></noscript>

  return <object key={url} ref={ref} data={url} type="image/svg+xml" tabIndex={-1} className="block size-full" onError={() => onError(source)}><span className="block size-full" /></object>
}

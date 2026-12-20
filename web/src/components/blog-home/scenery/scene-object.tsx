'use client'

import type { Scene } from './scene'
import type { HomeHeroSettings } from '@/utils/common/siteinfo'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDevice } from '@/contexts/device-context'
import { enhance } from './enhance'
import { boundaries, periodIndex, scenePeriod } from './period'
import { sceneUrl } from './resource'

export default function SceneObject({ hero, onError }: { hero: HomeHeroSettings, onError: (source: string) => void }) {
  const ref = useRef<HTMLObjectElement>(null)
  const source = hero.scene || ''
  const { mode, isDark } = useDevice()
  const [hour, setHour] = useState<number>()
  // SSR 和首次水合共用后台默认时段，随后依据实际配色和本地晨昏时段切换。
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
  const url = sceneUrl(hero, index < 0 || index === scene?.time ? undefined : index)

  useEffect(() => {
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
        // 水合前失败时浏览器已显示 object 后备内容，仍在请求时不能提前判错。
        const completed = doc?.readyState === 'complete' && doc.URL !== 'about:blank'
        if (event || completed || host.firstElementChild?.getClientRects().length)
          onError(source)
        return
      }
      dispose?.()
      dispose = enhance(host, svg)
    }
    // 静态资源可能在 React 水合以前已经加载完毕。
    host.addEventListener('load', attach)
    attach()
    return () => {
      host.removeEventListener('load', attach)
      dispose?.()
    }
  }, [url, source, onError])

  return <object key={url} ref={ref} data={url} type="image/svg+xml" tabIndex={-1} className="block size-full" onError={() => onError(source)}><span className="block size-full" /></object>
}

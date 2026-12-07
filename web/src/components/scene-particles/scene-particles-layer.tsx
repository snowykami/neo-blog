'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { useDemandSceneWeather, useSceneParticles } from '@/contexts/scene-particles-context'

const LazySceneParticlesCanvas = dynamic(
  () => import('./scene-particles-canvas').then(m => m.SceneParticlesCanvas),
  { ssr: false },
)

/**
 * 场景粒子按需挂载壳（挂在前台 MainShell 内，控制台不挂载）：
 * - 未启用、晴天、访客关掉开关或系统开启「减少动态效果」时，直接返回 null，
 *   不下载 Canvas 引擎 chunk、不创建 DOM、不启动 rAF、不绑定任何监听器；
 * - 即使命中粒子，也等待浏览器空闲后才触发 chunk 下载，确保首屏 FCP/LCP 零阻塞。
 */
export function SceneParticlesLayer() {
  useDemandSceneWeather()
  const { kind, accumulation, thunderstorm, windLevel, temperature } = useSceneParticles()
  const [idleReady, setIdleReady] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined')
      return
    const mql = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!mql)
      return
    setReducedMotion(mql.matches)
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (!kind || reducedMotion || idleReady)
      return
    let idleId: number | undefined
    let timerId: number | undefined
    const activate = () => setIdleReady(true)

    if (typeof window.requestIdleCallback === 'function')
      idleId = window.requestIdleCallback(activate, { timeout: 1800 })
    else
      timerId = window.setTimeout(activate, 800)

    return () => {
      if (idleId !== undefined && typeof window.cancelIdleCallback === 'function')
        window.cancelIdleCallback(idleId)
      if (timerId !== undefined)
        window.clearTimeout(timerId)
    }
  }, [kind, reducedMotion, idleReady])

  if (!kind || reducedMotion || !idleReady)
    return null

  return (
    <LazySceneParticlesCanvas
      kind={kind}
      accumulation={accumulation}
      thunderstorm={thunderstorm}
      windLevel={windLevel}
      temperature={temperature}
    />
  )
}

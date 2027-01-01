'use client'

import type { ResolvedSceneParticle } from '@/lib/scene-particles/resolve'
import type { Weather } from '@/models/weather'
import type { SceneParticlesMode } from '@/utils/common/siteinfo'
import { useLocale } from 'next-intl'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useAuth } from '@/contexts/auth-context'
import { useSiteInfo } from '@/contexts/site-info-context'
import { useTheme } from '@/contexts/theme-context'
import {
  canPreviewSceneParticles,
  readSceneParticlesPreviewCookie,
  resolveSceneParticle,
  SCENE_PARTICLES_DISABLED_VALUE,
  SCENE_PARTICLES_PREVIEW_AUTO,
  SCENE_PARTICLES_STORAGE_KEY,
} from '@/lib/scene-particles/resolve'
import { getVisitorWeather, readCachedVisitorWeather } from '@/lib/visitor-weather'
import { toServiceLanguage } from '@/locales/registry'
import { fallbackSiteInfo } from '@/utils/common/siteinfo'

interface SceneParticlesContextValue extends ResolvedSceneParticle {
  /** 是否允许卡片顶边堆叠 / 冰冻 / 水珠等物理细节（后台全局开关） */
  accumulation: boolean
  /** 访客切换场景粒子总开关 */
  setEnabled: (enabled: boolean) => void
  /** 管理员修改预览 Cookie 后立即刷新 */
  refreshPreview: () => void
  /** 最近一次获取到的访客天气（供弹出框展示提示用） */
  weather: Weather | null
  /** 注册一个实际需要消费天气粒子的界面表面（如前台粒子层、后台预览）；返回清理函数 */
  registerWeatherConsumer: () => () => void
}

const DEFAULT_VALUE: SceneParticlesContextValue = {
  available: false,
  enabled: true,
  kind: null,
  source: null,
  thunderstorm: false,
  windLevel: 2,
  temperature: null,
  needsWeather: false,
  accumulation: true,
  setEnabled: () => {},
  refreshPreview: () => {},
  weather: null,
  registerWeatherConsumer: () => () => {},
}

const SceneParticlesContext = createContext<SceneParticlesContextValue>(DEFAULT_VALUE)

function readStoredDisabled(): boolean {
  try {
    return localStorage.getItem(SCENE_PARTICLES_STORAGE_KEY) === SCENE_PARTICLES_DISABLED_VALUE
  }
  catch {
    return false
  }
}

function writeStoredDisabled(disabled: boolean) {
  try {
    if (disabled)
      localStorage.setItem(SCENE_PARTICLES_STORAGE_KEY, SCENE_PARTICLES_DISABLED_VALUE)
    else
      localStorage.removeItem(SCENE_PARTICLES_STORAGE_KEY)
  }
  catch {
    // 隐私模式写入失败忽略
  }
}

export function SceneParticlesProvider({ children }: { children: React.ReactNode }) {
  const { siteInfo } = useSiteInfo()
  const { ready: themeReady, theme, enabled: themeEnabled } = useTheme()
  const { user, loading: authLoading } = useAuth()
  const locale = useLocale()

  const configMode: SceneParticlesMode = siteInfo.sceneParticles?.mode ?? fallbackSiteInfo.sceneParticles?.mode ?? 'off'
  const accumulation = siteInfo.sceneParticles?.accumulation ?? fallbackSiteInfo.sceneParticles?.accumulation ?? true
  const canPreview = canPreviewSceneParticles(user)

  // 首屏挂载前默认不触发额外逻辑，挂载后对齐本地开关与管理员预览 Cookie
  const [enabled, setEnabledState] = useState(true)
  const [previewChoice, setPreviewChoice] = useState(SCENE_PARTICLES_PREVIEW_AUTO)
  const [weather, setWeather] = useState<Weather | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [weatherConsumers, setWeatherConsumers] = useState(0)

  const registerWeatherConsumer = useCallback(() => {
    setWeatherConsumers(count => count + 1)
    return () => {
      setWeatherConsumers(count => Math.max(0, count - 1))
    }
  }, [])

  const refreshPreview = useCallback(() => {
    setEnabledState(!readStoredDisabled())
    setPreviewChoice(canPreview ? readSceneParticlesPreviewCookie() : SCENE_PARTICLES_PREVIEW_AUTO)
  }, [canPreview])

  useEffect(() => {
    refreshPreview()
    setWeather(readCachedVisitorWeather())
    setHydrated(true)
  }, [refreshPreview])

  const resolved = useMemo(
    () =>
      resolveSceneParticle({
        // 登录和节日预览尚未确定时，不提前播放常驻或天气粒子。
        enabled: hydrated && themeReady && enabled,
        configMode,
        themeEnabled,
        themeParticle: theme?.particle,
        previewChoice,
        canPreview,
        weather,
      }),
    [hydrated, themeReady, enabled, configMode, themeEnabled, theme?.particle, previewChoice, canPreview, weather],
  )

  // 仅当存在实际消费天气粒子的界面表面（排除 /auth、/oauth、非外观控制台）、鉴权完成、
  // 确实进入 weather 分支且未开启「减少动态效果」时，才在浏览器空闲后异步拉取一次共享天气缓存
  useEffect(() => {
    if (!hydrated || authLoading || weatherConsumers <= 0 || !resolved.needsWeather || weather !== null)
      return
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      return

    let cancelled = false
    let idleId: number | undefined
    let timerId: number | undefined

    const run = () => {
      void getVisitorWeather(toServiceLanguage(locale)).then((result) => {
        if (!cancelled && result)
          setWeather(result)
      })
    }

    if (typeof window.requestIdleCallback === 'function')
      idleId = window.requestIdleCallback(run, { timeout: 2500 })
    else
      timerId = window.setTimeout(run, 1500)

    return () => {
      cancelled = true
      if (idleId !== undefined && typeof window.cancelIdleCallback === 'function')
        window.cancelIdleCallback(idleId)
      if (timerId !== undefined)
        window.clearTimeout(timerId)
    }
  }, [hydrated, authLoading, weatherConsumers, resolved.needsWeather, weather, locale])

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next)
    writeStoredDisabled(!next)
  }, [])

  const value = useMemo<SceneParticlesContextValue>(
    () => ({
      ...resolved,
      // 保留 hydrated 前的真实开关态给 UI（例如顶栏弹出框）
      enabled,
      accumulation,
      setEnabled,
      refreshPreview,
      weather,
      registerWeatherConsumer,
    }),
    [resolved, enabled, accumulation, setEnabled, refreshPreview, weather, registerWeatherConsumer],
  )

  return (
    <SceneParticlesContext.Provider value={value}>
      {children}
    </SceneParticlesContext.Provider>
  )
}

export function useSceneParticles() {
  return useContext(SceneParticlesContext)
}

/** 声明当前路由挂载了会使用天气粒子的界面表面，卸载时自动释放 */
export function useDemandSceneWeather() {
  const { registerWeatherConsumer } = useSceneParticles()
  useEffect(() => registerWeatherConsumer(), [registerWeatherConsumer])
}

'use client'

import type { SVGProps } from 'react'
import type { ThemeDefinition, ThemeIconSlot } from '@/themes/types'
import { EyeIcon, HeartIcon, MessageCircleIcon, PinIcon, Share2Icon } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useAuth } from '@/contexts/auth-context'
import { resolveActiveTheme } from '@/themes'
import { applyThemeToDocument } from '@/themes/apply'
import { getThemeIcon } from '@/themes/icons'
import { clearModeOverride, THEME_PACK_EVENT } from '@/themes/mode'
import { resolvePreviewThemeClient } from '@/themes/preview'

/**
 * 主题包的客户端状态。
 *
 * 首屏由布局服务端按日期算好（跨请求缓存）并通过 <html data-theme> 渲染，挂载后按本机时间再确认一次；用户关闭主题的偏好只存在本地，
 * 服务端读不到：因此首帧后由 themeInitScript 先摘掉属性（避免闪一下），这里再把状态对齐，
 * 让顶栏的开关与页面显示保持一致。
 */

/** 本地偏好键：值为 'off' 表示用户关闭了自动主题；不写入表示跟随 */
export const THEME_PACK_STORAGE_KEY = 'theme-pack'

const DISABLED_VALUE = 'off'

let effectStylesPromise: Promise<unknown> | null = null

/** 仅在启用了带粒子/背景动效的主题时按需加载动效样式表，普通访客首屏零开销 */
export function ensureThemeEffectStyles() {
  effectStylesPromise ??= import('@/themes/effect-styles').catch(() => {
    effectStylesPromise = null
  })
  return effectStylesPromise
}

interface ThemeContextValue {
  /** 当前实际生效的主题：服务端按日期算出，管理员的预览 cookie 在客户端覆盖 */
  theme: ThemeDefinition | null
  /** 当前是否生效（用户可关闭） */
  enabled: boolean
  setEnabled: (enabled: boolean) => void
  /** 重新按预览 cookie 解析并应用（控制台切换预览后调用） */
  refreshTheme: () => void
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: null,
  enabled: false,
  refreshTheme: () => {},
  setEnabled: () => {},
})

function readStoredDisabled(): boolean {
  try {
    return localStorage.getItem(THEME_PACK_STORAGE_KEY) === DISABLED_VALUE
  }
  catch {
    return false
  }
}

function writeStoredDisabled(disabled: boolean) {
  try {
    if (disabled)
      localStorage.setItem(THEME_PACK_STORAGE_KEY, DISABLED_VALUE)
    else
      localStorage.removeItem(THEME_PACK_STORAGE_KEY)
  }
  catch {
    // 隐私模式等场景写入失败时忽略，仅影响下次访问是否自动开启
  }
}

export function ThemeProvider({
  theme,
  children,
}: {
  theme: ThemeDefinition | null
  children: React.ReactNode
}) {
  // 服务端只按日期算主题；管理员的预览主题在客户端按 cookie 覆盖，避免服务端读 cookie。
  // 只有当前登录用户是管理员时才应用预览（见 themes/preview.ts 的 canPreviewTheme）；登录、登出后重新解析
  const { user } = useAuth()
  const role = user?.role
  const [activeTheme, setActiveTheme] = useState<ThemeDefinition | null>(theme)
  const [enabled, setEnabledState] = useState(Boolean(theme))

  const refreshTheme = useCallback(() => {
    // 服务端给的是跨请求缓存的结果（见 themes/active-theme.server.ts），跨天前后可能还是昨天的主题：按本机时间再判断一次
    const dated = resolveActiveTheme()
    const resolved = resolvePreviewThemeClient(dated, role ? { role } : null)
    setActiveTheme(resolved.theme)
    // 节日主题开关与管理员预览保持独立：后台切换预览时会先清掉禁用键，之后顶栏手动关闭刷新也保持关闭
    const active = Boolean(resolved.theme) && !readStoredDisabled()
    setEnabledState(active)
    if (active && resolved.theme?.effect)
      void ensureThemeEffectStyles()
    applyThemeToDocument(active ? resolved.theme : null)
    if (!active)
      clearModeOverride()
    // 通知 DeviceProvider 按最新的 data-theme-mode 重新解析明暗（解决预览/跨天切节日时明暗不同步）
    window.dispatchEvent(new Event(THEME_PACK_EVENT))
  }, [role])

  // 挂载后（以及登录状态变化后）按本地偏好 + 预览 cookie 对齐一次；服务端渲染阶段默认按「生效」输出
  useEffect(() => {
    refreshTheme()
  }, [refreshTheme])

  const setEnabled = useCallback((next: boolean) => {
    const active = next && Boolean(activeTheme)
    setEnabledState(active)
    if (active && activeTheme?.effect)
      void ensureThemeEffectStyles()
    applyThemeToDocument(active ? activeTheme : null)
    writeStoredDisabled(!active)
    // 节日绑定的明暗由 DeviceProvider 落地：关掉主题时清掉手动覆盖、恢复用户自己的设置
    if (!active)
      clearModeOverride()
    window.dispatchEvent(new Event(THEME_PACK_EVENT))
  }, [activeTheme])

  const value = useMemo(
    () => ({ theme: activeTheme, enabled, setEnabled, refreshTheme }),
    [activeTheme, enabled, setEnabled, refreshTheme],
  )

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  return useContext(ThemeContext)
}

/** 当前主题为某个槽位指定的图标；未指定或已关闭时返回 undefined，由调用方回落默认图标 */
export function useThemeSlotIcon(slot: ThemeIconSlot) {
  const { theme, enabled } = useTheme()
  if (!enabled)
    return undefined
  return getThemeIcon(theme?.icons?.[slot])
}

/** 生成某个槽位的图标组件：主题生效时换成节日图形，否则用传入的默认图标 */
function createSlotIcon(slot: ThemeIconSlot, fallback: typeof HeartIcon) {
  return function SlotIcon(props: SVGProps<SVGSVGElement>) {
    const Icon = useThemeSlotIcon(slot) ?? fallback
    return <Icon aria-hidden {...props} />
  }
}

/**
 * 可被主题替换的图标入口。
 * 组件直接引用这些包装而不是具体的节日图形，因此新增主题时不需要改任何页面代码。
 */
export const LikeIcon = createSlotIcon('like', HeartIcon)
export const CommentIcon = createSlotIcon('comment', MessageCircleIcon)
export const ViewIcon = createSlotIcon('view', EyeIcon)
export const PinnedIcon = createSlotIcon('pin', PinIcon)
export const ShareIcon = createSlotIcon('share', Share2Icon)

'use client'

import type { ThemeDefinition } from '@/themes/types'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useAuth } from '@/contexts/auth-context'
import { resolveActiveTheme } from '@/themes'
import { resolvePreviewThemeClient } from '@/themes/preview'

export { MessageCircleIcon as CommentIcon, HeartIcon as LikeIcon, PinIcon as PinnedIcon, Share2Icon as ShareIcon, EyeIcon as ViewIcon } from 'lucide-react'

export const THEME_PACK_STORAGE_KEY = 'theme-pack'
const DISABLED_VALUE = 'off'

interface ThemeContextValue {
  /** 区分登录确认中和已确认今天没有节日。 */
  ready: boolean
  /** 当前实际生效的主题：浏览器按日期算出，管理员的预览 cookie 在客户端覆盖 */
  theme: ThemeDefinition | null
  /** 当前是否生效（用户可关闭） */
  enabled: boolean
  setEnabled: (enabled: boolean) => void
  /** 重新按预览 cookie 解析并应用（控制台切换预览后调用） */
  refreshTheme: () => void
}

const ThemeContext = createContext<ThemeContextValue>({
  ready: false,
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

// 等登录状态确定后再选择节日，避免短暂展示错误的预览或粒子。
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const role = user?.role
  const [theme, setTheme] = useState<ThemeDefinition | null>()
  const [enabled, setEnabledState] = useState(false)

  const refreshTheme = useCallback(() => {
    if (loading)
      return
    const resolved = resolvePreviewThemeClient(resolveActiveTheme(), role ? { role } : null)
    setTheme(resolved.theme)
    setEnabledState(Boolean(resolved.theme) && !readStoredDisabled())
  }, [loading, role])

  useEffect(() => {
    refreshTheme()
  }, [refreshTheme])

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next && Boolean(theme))
    writeStoredDisabled(!next)
  }, [theme])

  const value = useMemo(
    () => ({ ready: theme !== undefined, theme: theme ?? null, enabled, setEnabled, refreshTheme }),
    [theme, enabled, setEnabled, refreshTheme],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  return useContext(ThemeContext)
}

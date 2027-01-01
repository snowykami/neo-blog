'use client'

import { SparklesIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { THEME_PACK_STORAGE_KEY, useTheme } from '@/contexts/theme-context'
import { BUILTIN_THEMES } from '@/themes'
import { getThemeIcon } from '@/themes/icons'
import { readPreviewCookie, THEME_PREVIEW_AUTO, THEME_PREVIEW_NEVER, writePreviewCookie } from '@/themes/preview'

/**
 * 节日主题预览（控制台 → 全局设置 → 外观）。
 *
 * 节日主题按日期自动触发，一年只有几天能看到效果，改配色时几乎没法验证，
 * 所以这里给管理员一个强制指定主题的入口，选择写进 cookie，由 ThemeProvider 在客户端应用
 * （只在当前登录用户是管理员时生效，见 themes/preview.ts）。只对本浏览器生效，不影响访客。
 */
export function ThemePackPreviewField() {
  const t = useTranslations('Console.global')
  const tPack = useTranslations('ThemePack')
  const tIsland = useTranslations('TopbarIsland')
  const { theme, enabled, refreshTheme } = useTheme()
  const [preview, setPreview] = useState(THEME_PREVIEW_AUTO)

  // cookie 是浏览器端的，挂载后再回显，避免与静态结构不一致
  useEffect(() => {
    setPreview(readPreviewCookie())
  }, [])

  const GreetingIcon = getThemeIcon(theme?.icon)
  const themeName = (id: string) => tPack.has(`names.${id}`) ? tPack(`names.${id}`) : id

  const handleChange = (value: string) => {
    setPreview(value)
    writePreviewCookie(value === THEME_PREVIEW_AUTO ? null : value)
    // 预览就是「要看效果」，所以顺手把本浏览器的「关闭节日主题」偏好清掉，否则选了也看不见
    // 「从不使用」本身就是要关掉，不需要清
    if (value !== THEME_PREVIEW_AUTO && value !== THEME_PREVIEW_NEVER) {
      try {
        localStorage.removeItem(THEME_PACK_STORAGE_KEY)
      }
      catch {}
    }
    // 立即在客户端应用，不需要等服务端重新渲染
    refreshTheme()
  }

  return (
    <div className="grid gap-2 md:col-span-2">
      <div className="flex items-center gap-1.5 text-sm font-medium">
        <SparklesIcon aria-hidden className="size-4 text-primary" />
        {t('theme_pack_preview')}
      </div>
      <Select value={preview} onValueChange={handleChange}>
        <SelectTrigger className="w-full md:w-72">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={THEME_PREVIEW_AUTO}>{t('theme_pack_preview_auto')}</SelectItem>
          <SelectItem value={THEME_PREVIEW_NEVER}>{t('theme_pack_preview_never')}</SelectItem>
          {BUILTIN_THEMES.map(item => (
            <SelectItem key={item.id} value={item.id}>
              {themeName(item.id)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{t('theme_pack_preview_desc')}</p>
      <p className="text-xs text-muted-foreground">
        {theme && !enabled
          ? t('theme_pack_preview_disabled')
          : theme ? t('theme_pack_preview_active', { name: themeName(theme.id) }) : t('theme_pack_preview_none')}
      </p>
      {/* 只展示样例，不触发灵动岛通知或写入每日问候记录。 */}
      {theme && enabled && GreetingIcon && (
        <div className="inline-flex w-fit items-center gap-2 rounded-full bg-foreground px-3 py-1.5 text-xs text-background">
          <GreetingIcon aria-hidden className="size-4" />
          {tIsland('holiday', { name: themeName(theme.id) })}
        </div>
      )}
    </div>
  )
}

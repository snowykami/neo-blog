'use client'

import { CheckIcon, CloudRainIcon, LeafIcon, PaletteIcon, SnowflakeIcon, SparklesIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { updateUser } from '@/api/user'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { useAuth } from '@/contexts/auth-context'
import { useSceneParticles } from '@/contexts/scene-particles-context'
import { useSiteInfo } from '@/contexts/site-info-context'
import { useTheme } from '@/contexts/theme-context'
import { useColorSchemeName } from '@/hooks/use-color-scheme-name'
import { useErrorMessageT } from '@/hooks/use-translations'
import { cn } from '@/lib/utils'
import {
  applyColorScheme,
  pickColorScheme,
  readStoredColorScheme,
  writeStoredColorScheme,
} from '@/themes/color-scheme'
import { fallbackSiteInfo } from '@/utils/common/siteinfo'

// 访客也能切换配色：选择结果保存在 localStorage；登录用户额外同步到账号偏好（存储与选择规则见 themes/color-scheme.ts）

/**
 * 当前配色及其切换逻辑：优先级为「账号偏好（登录后）> 本地保存 > 站点默认配色」
 * 配色通过 html 的 data-user-color 生效，与后台个性化设置保持同一套机制
 */
export function useColorScheme() {
  const { siteInfo } = useSiteInfo()
  const { user, setUser } = useAuth()
  const t = useTranslations('ColorScheme')
  const errorMessageT = useErrorMessageT()

  const colorSchemes = useMemo(
    () => (siteInfo.colorSchemes?.length ? siteInfo.colorSchemes : fallbackSiteInfo.colorSchemes),
    [siteInfo.colorSchemes],
  )
  const defaultColorScheme = siteInfo.defaultColorScheme || fallbackSiteInfo.defaultColorScheme
  const [color, setColor] = useState(defaultColorScheme)

  // 服务端渲染读不到 localStorage，挂载后（以及登录状态变化后）再按优先级确定一次当前配色
  useEffect(() => {
    const next = pickColorScheme({
      account: user?.preferredColor,
      stored: readStoredColorScheme(),
      fallback: defaultColorScheme,
      allowed: colorSchemes,
    })
    if (!next)
      return
    setColor(next)
    applyColorScheme(next)
  }, [colorSchemes, defaultColorScheme, user?.preferredColor])

  const selectColor = useCallback((scheme: string) => {
    if (scheme === color)
      return
    const previous = color
    setColor(scheme)
    applyColorScheme(scheme)
    writeStoredColorScheme(scheme)
    if (!user)
      return
    updateUser({ id: user.id, preferredColor: scheme })
      .then(() => {
        // 同步到全局用户状态，其他使用 user.preferredColor 的地方无需刷新页面
        setUser({ ...user, preferredColor: scheme })
      })
      .catch((error) => {
        // 同步失败时回滚到切换前的配色，避免本地与账号偏好不一致
        setColor(previous)
        applyColorScheme(previous)
        writeStoredColorScheme(previous)
        toast.error(t('update_failed'), {
          description: errorMessageT(error),
        })
      })
  }, [color, errorMessageT, t, user, setUser])

  return { color, colorSchemes, selectColor }
}

/**
 * 配色圆形色块：data-user-color 让每个圆点按对应配色计算自己的主色
 */
export function ColorSchemeCircles({
  color,
  colorSchemes,
  onSelect,
  className,
}: {
  color: string
  colorSchemes: string[]
  onSelect: (scheme: string) => void
  className?: string
}) {
  const schemeName = useColorSchemeName()
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      {colorSchemes.map(scheme => (
        <button
          key={scheme}
          type="button"
          data-user-color={scheme}
          onClick={() => onSelect(scheme)}
          aria-label={schemeName(scheme)}
          aria-pressed={color === scheme}
          title={schemeName(scheme)}
          className={cn(
            'inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-transparent transition-[transform,box-shadow] duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card max-sm:size-10',
            color === scheme && 'ring-foreground/40',
          )}
        >
          {color === scheme && <CheckIcon aria-hidden className="size-4" />}
        </button>
      ))}
    </div>
  )
}

/**
 * 节日主题与场景粒子双开关：
 * - 节日主题开关：仅当前有生效节日时显示；开启时提示上方自定义配色会被节日覆盖；
 * - 场景粒子开关：总控所有 Canvas 粒子（节日自带粒子与实时天气粒子）；关闭节日主题时粒子自动回落至实时天气/站点设置。
 */
export function ThemePackSection() {
  const t = useTranslations('ThemePack')
  const tMode = useTranslations('ThemeMode')
  const tParticles = useTranslations('SceneParticles')
  const { theme, enabled, setEnabled } = useTheme()
  const particles = useSceneParticles()

  if (!theme && !particles.available)
    return null

  const nameKey = theme ? `names.${theme.id}` : ''
  const themeName = theme ? (t.has(nameKey) ? t(nameKey) : theme.id) : ''

  const ParticleIcon = particles.kind === 'rain'
    ? CloudRainIcon
    : particles.kind === 'leaves'
      ? LeafIcon
      : SnowflakeIcon

  const particleSubLabel = particles.kind
    ? tParticles(`kinds.${particles.kind}`)
    : particles.source === 'weather'
      ? tParticles('follow_weather')
      : null

  return (
    <div className="mt-3 grid gap-2 border-t border-border pt-3 text-xs">
      {theme && (
        <>
          <div className="font-medium text-muted-foreground">{t('title')}</div>
          {/* 整行是开关的 label：点主题名同样切换 */}
          <label className="-mx-1 flex cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1 hover:bg-accent/50">
            <span className="flex min-w-0 items-center gap-1.5">
              <SparklesIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
              <span className="truncate">{themeName}</span>
              {/* 节日绑定的明暗：让用户知道当前为什么是夜里 */}
              {theme.mode && (
                <span className="shrink-0 text-muted-foreground/70">
                  ·
                  {' '}
                  {tMode(`${theme.mode}_mode`)}
                </span>
              )}
            </span>
            <Switch
              checked={enabled}
              onCheckedChange={setEnabled}
              aria-label={t('title')}
              title={enabled ? t('disable') : t('enable')}
            />
          </label>
          {enabled && (
            <p className="text-[11px] leading-snug text-muted-foreground/80">
              {t('color_override_hint')}
            </p>
          )}
        </>
      )}

      {particles.available && (
        <div className={cn(theme && 'mt-1 border-t border-border/70 pt-2')}>
          <label className="-mx-1 flex cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1 hover:bg-accent/50">
            <span className="flex min-w-0 items-center gap-1.5">
              <ParticleIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
              <span className="truncate">{tParticles('title')}</span>
              {particleSubLabel && (
                <span className="shrink-0 text-muted-foreground/70">
                  ·
                  {' '}
                  {particleSubLabel}
                </span>
              )}
            </span>
            <Switch
              checked={particles.enabled}
              onCheckedChange={particles.setEnabled}
              aria-label={tParticles('title')}
              title={particles.enabled ? tParticles('disable') : tParticles('enable')}
            />
          </label>
        </div>
      )}
    </div>
  )
}

/**
 * 顶栏配色切换：调色盘图标 + 弹层里的圆形色块
 */
export function ColorSchemePicker({ className }: { className?: string }) {
  const t = useTranslations('ColorScheme')
  const { color, colorSchemes, selectColor } = useColorScheme()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('title')}
          title={t('title')}
          className={cn('focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
        >
          <PaletteIcon aria-hidden className="size-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto max-w-[16rem]">
        <div className="pb-2 text-xs font-medium text-muted-foreground">{t('title')}</div>
        <ColorSchemeCircles
          color={color}
          colorSchemes={colorSchemes}
          onSelect={selectColor}
        />
        <ThemePackSection />
      </PopoverContent>
    </Popover>
  )
}

'use client'

import { CloudRainIcon, CloudSnowIcon, LeafIcon, SnowflakeIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useDemandSceneWeather, useSceneParticles } from '@/contexts/scene-particles-context'
import {
  readSceneParticlesPreviewCookie,
  SCENE_PARTICLES_PREVIEW_AUTO,
  SCENE_PARTICLES_PREVIEW_NEVER,
  SCENE_PARTICLES_STORAGE_KEY,
  writeSceneParticlesPreviewCookie,
} from '@/lib/scene-particles/resolve'
import { SCENE_PARTICLE_KINDS } from '@/themes/types'

/**
 * 场景粒子预览（控制台 → 全局设置 → 外观 → 场景粒子）。
 * 仅写入当前浏览器的 Cookie，只对管理员生效，便于随时调试下雪冰冻/下雨溅水/雨夹雪/落叶而不影响访客。
 */
export function SceneParticlesPreviewField() {
  useDemandSceneWeather()
  const t = useTranslations('Console.global')
  const tParticles = useTranslations('SceneParticles')
  const { kind, enabled, refreshPreview } = useSceneParticles()
  const [preview, setPreview] = useState(SCENE_PARTICLES_PREVIEW_AUTO)

  useEffect(() => {
    setPreview(readSceneParticlesPreviewCookie())
  }, [])

  const handleChange = (value: string) => {
    setPreview(value)
    writeSceneParticlesPreviewCookie(value === SCENE_PARTICLES_PREVIEW_AUTO ? null : value)
    if (value !== SCENE_PARTICLES_PREVIEW_AUTO && value !== SCENE_PARTICLES_PREVIEW_NEVER) {
      try {
        localStorage.removeItem(SCENE_PARTICLES_STORAGE_KEY)
      }
      catch {}
    }
    refreshPreview()
  }

  const iconFor = (k: string) => {
    if (k === 'rain')
      return <CloudRainIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
    if (k === 'sleet')
      return <CloudSnowIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
    if (k === 'leaves')
      return <LeafIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
    return <SnowflakeIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
  }

  return (
    <div className="grid gap-2 md:col-span-2">
      <div className="flex items-center gap-1.5 text-sm font-medium">
        <SnowflakeIcon aria-hidden className="size-4 text-primary" />
        {t('scene_particles_preview')}
      </div>
      <Select value={preview} onValueChange={handleChange}>
        <SelectTrigger className="w-full md:w-72">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={SCENE_PARTICLES_PREVIEW_AUTO}>{t('scene_particles_preview_auto')}</SelectItem>
          <SelectItem value={SCENE_PARTICLES_PREVIEW_NEVER}>{t('scene_particles_preview_never')}</SelectItem>
          {SCENE_PARTICLE_KINDS.map(item => (
            <SelectItem key={item} value={item}>
              <span className="flex items-center gap-2">
                {iconFor(item)}
                {tParticles(`kinds.${item}`)}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{t('scene_particles_preview_desc')}</p>
      <p className="text-xs text-muted-foreground">
        {!enabled
          ? t('scene_particles_preview_disabled')
          : kind
            ? t('scene_particles_preview_active', { name: tParticles(`kinds.${kind}`) })
            : t('scene_particles_preview_none')}
      </p>
    </div>
  )
}

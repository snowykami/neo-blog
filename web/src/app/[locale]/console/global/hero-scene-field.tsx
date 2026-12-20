'use client'

import type { PickedAsset } from '@/components/common/asset-picker'
import { FolderOpenIcon, XIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useController, useFormContext, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import HeroScene from '@/components/blog-home/scenery/hero-scene'
import { MAX_SCENE_BYTES, parseScene } from '@/components/blog-home/scenery/scene'
import { AssetPicker } from '@/components/common/asset-picker'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getFileUri } from '@/utils/client/file'

export default function HeroSceneField({ name, label, description }: { name: string, label: string, description?: string }) {
  const t = useTranslations('Console.global')
  const picker = useTranslations('AssetPicker')
  const { control, clearErrors } = useFormContext()
  const request = useRef<AbortController | null>(null)
  const [loading, setLoading] = useState(false)
  const { field, formState: { isSubmitting } } = useController({
    name,
    control,
    rules: { validate: () => !request.current || t('loading') },
  })
  const height = useWatch({ control, name: 'home_hero_height' })
  const source = typeof field.value === 'string' ? field.value : ''
  const scene = useMemo(() => parseScene(source), [source])

  useEffect(() => () => request.current?.abort(), [])

  async function selectScene([asset]: PickedAsset[]) {
    if (!asset || request.current)
      return
    if (asset.size > MAX_SCENE_BYTES)
      return toast.error(t('home_hero_scene_invalid'))

    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    try {
      // 通过站内代理读取原始文件，保存校验后的副本，不依赖资产地址或外部存储的跨域配置。
      const response = await fetch(`${getFileUri(asset.id)}?proxy=1`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        redirect: 'error',
      })
      if (!response.ok)
        throw new Error(String(response.status))
      if (Number(response.headers.get('content-length')) > MAX_SCENE_BYTES) {
        void response.body?.cancel()
        return toast.error(t('home_hero_scene_invalid'))
      }
      const next = parseScene(await response.text())
      const value = JSON.stringify(next)
      if (!next || new TextEncoder().encode(value).length > MAX_SCENE_BYTES)
        return toast.error(t('home_hero_scene_invalid'))
      if (!controller.signal.aborted)
        field.onChange(value)
    }
    catch {
      if (!controller.signal.aborted)
        toast.error(picker('load_error'))
    }
    finally {
      request.current = null
      if (!controller.signal.aborted) {
        clearErrors(name)
        setLoading(false)
      }
    }
  }

  return (
    <fieldset className="min-w-0 space-y-2 md:col-span-2" disabled={loading || isSubmitting} aria-busy={loading}>
      <legend className="text-sm font-medium">{label}</legend>
      <p className="text-sm text-muted-foreground">{description}</p>
      <div className="flex items-center gap-2">
        <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md border px-3 text-sm">
          <span className="flex-1 truncate">{loading ? t('loading') : scene?.name || 'svg-1 JSON'}</span>
          {scene && (
            <Select value={String(scene.time)} onValueChange={time => field.onChange(JSON.stringify({ ...scene, time: Number(time) }))}>
              <SelectTrigger size="sm" aria-label={t('home_hero_scene_time')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {scene.times.map((time, index) => <SelectItem key={index} value={String(index)}>{time.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          {source && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('home_hero_scene_remove')} onClick={() => field.onChange('')}>
              <XIcon className="text-destructive" />
            </Button>
          )}
        </div>
        <AssetPicker accept=".json,application/json" maxSize={MAX_SCENE_BYTES} onSelect={selectScene}>
          <Button type="button" variant="outline">
            <FolderOpenIcon />
            {picker('choose')}
          </Button>
        </AssetPicker>
      </div>
      {scene && (
        <div className="aspect-[4/1] w-full overflow-hidden rounded-xl">
          <HeroScene source={source} height={height} />
        </div>
      )}
    </fieldset>
  )
}

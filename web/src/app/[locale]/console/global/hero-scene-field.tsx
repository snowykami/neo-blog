'use client'

import { useTranslations } from 'next-intl'
import { useMemo, useRef } from 'react'
import { useController, useFormContext, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import HeroScene from '@/components/blog-home/scenery/hero-scene'
import { MAX_SCENE_BYTES, parseScene } from '@/components/blog-home/scenery/scene'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export default function HeroSceneField({ name, label, description }: { name: string, label: string, description?: string }) {
  const t = useTranslations('Console.global')
  const { control } = useFormContext()
  const { field } = useController({ name, control })
  const height = useWatch({ control, name: 'home_hero_height' })
  const input = useRef<HTMLInputElement>(null)
  const source = typeof field.value === 'string' ? field.value : ''
  const scene = useMemo(() => parseScene(source), [source])

  async function upload(file: File) {
    try {
      const next = file.size <= MAX_SCENE_BYTES && parseScene(await file.text())
      const value = JSON.stringify(next)
      if (!next || new TextEncoder().encode(value).length > MAX_SCENE_BYTES)
        return toast.error(t('home_hero_scene_invalid'))
      field.onChange(value)
    }
    catch {
      toast.error(t('home_hero_scene_invalid'))
    }
  }

  return (
    <fieldset className="min-w-0 space-y-3">
      <legend className="text-sm font-medium">{label}</legend>
      <p className="text-sm text-muted-foreground">{description}</p>
      {scene && (
        <div className="aspect-[4/1] w-full overflow-hidden rounded-xl">
          <HeroScene source={source} height={height} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          hidden
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file)
              void upload(file)
          }}
        />
        <Button type="button" variant="outline" onClick={() => input.current?.click()}>{t('home_hero_scene_upload')}</Button>
        {scene && (
          <>
            <span className="break-all text-sm">{scene.name}</span>
            <Select value={String(scene.time)} onValueChange={time => field.onChange(JSON.stringify({ ...scene, time: Number(time) }))}>
              <SelectTrigger aria-label={t('home_hero_scene_time')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {scene.times.map((time, index) => <SelectItem key={index} value={String(index)}>{time.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </>
        )}
        {source && <Button type="button" variant="ghost" onClick={() => field.onChange('')}>{t('home_hero_scene_remove')}</Button>}
      </div>
    </fieldset>
  )
}

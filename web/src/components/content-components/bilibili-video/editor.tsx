'use client'

import type { ContentEditorActionProps } from '../types'
import type { VideoClip } from './clip'
import { PlayIcon, RotateCcwIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, useState } from 'react'
import { useFormContext } from 'react-hook-form'
import { Button } from '@/components/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { Spinner } from '@/components/ui/spinner'
import { BV_ID, timestamp, validRange } from './clip'
import { bindClip } from './playback'
import { useVideo, videoSize } from './use-video'

export default function VideoEditor({ values, setValues }: ContentEditorActionProps<VideoClip>) {
  const t = useTranslations('ContentComponents.bilibiliVideo')
  const { control } = useFormContext<VideoClip>()
  const { bvid = '', start = 0, end = 0 } = values
  const { data, retry } = useVideo(bvid)
  const video = useRef<HTMLVideoElement>(null)
  const [previewing, setPreviewing] = useState(false)
  const [failedId, setFailedId] = useState('')
  const duration = data?.duration ?? 0
  const stop = end || duration
  const valid = validRange(start, stop) && stop <= duration && start < stop

  useEffect(() => {
    const el = video.current
    if (el && previewing && valid)
      return bindClip(el, start, end, () => setFailedId(bvid))
  }, [previewing, valid, start, end, bvid, failedId, data])

  function select(from: number, to: number) {
    const el = video.current
    setPreviewing(false)
    if (el) {
      el.pause()
      el.currentTime = from !== start ? from : Math.max(0, to - 0.05)
    }
    // 手动输入零是空区间，保持表单无效；只有右端到达片尾才保存为自然结束。
    setValues({ start: from, end: to === duration ? 0 : to === 0 ? -1 : to })
  }

  function preview() {
    const el = video.current
    if (el) {
      setPreviewing(true)
      el.currentTime = start
      void el.play().catch(() => {
        if (el === video.current && !el.paused)
          setFailedId(bvid)
      })
    }
  }

  return (
    <div className="grid min-w-0 gap-4">
      <FormField
        control={control}
        name="bvid"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('fields.bvid')}</FormLabel>
            <FormControl>
              <Input
                {...field}
                placeholder="BV1tnSAzFEhX"
                autoComplete="off"
                onChange={(event) => {
                  const raw = event.target.value.trim()
                  const id = raw.match(/^https?:\/\/(?:www\.)?bilibili\.com\/video\/(BV[\da-z]{10})(?:[/?#]|$)/i)?.[1] ?? raw
                  if (id !== bvid) {
                    setPreviewing(false)
                    setFailedId('')
                    setValues({ bvid: id, start: 0, end: 0 })
                  }
                }}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      {BV_ID.test(bvid) && (data === undefined
        ? <Spinner className="mx-auto" />
        : !data || failedId === bvid
            ? (
                <div className="flex items-center justify-between gap-2 text-sm">
                  {t('failed')}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setFailedId('')
                      retry()
                    }}
                  >
                    {t('retry')}
                  </Button>
                </div>
              )
            : (
                <>
                  <div className="grid min-w-0 gap-2">
                    <video
                      key={bvid}
                      ref={video}
                      className="mx-auto block w-full rounded-xl bg-black object-contain"
                      style={videoSize(data, 35)}
                      controls
                      playsInline
                      preload="metadata"
                      src={data.src}
                      aria-label={data.title}
                      onError={() => setFailedId(bvid)}
                      onPause={() => setPreviewing(false)}
                    />
                    <div className="flex min-w-0 items-center gap-3 text-sm">
                      <span className="min-w-0 flex-1 truncate" title={data.title}>{data.title}</span>
                      <span className="font-mono text-xs text-muted-foreground">{timestamp(duration)}</span>
                    </div>
                  </div>
                  <div className="px-2 py-2">
                    <Slider
                      aria-label={t('range')}
                      min={0}
                      max={duration}
                      minStepsBetweenThumbs={1}
                      step={1}
                      value={valid ? [start, stop] : [0, duration]}
                      onValueChange={([from, to]) => select(from, to)}
                    />
                  </div>
                  <div className="grid min-w-0 grid-cols-2 gap-3">
                    {(['start', 'end'] as const).map(name => (
                      <FormField
                        key={name}
                        name={name}
                        control={control}
                        render={({ field }) => {
                          const first = name === 'start'
                          const time = duration < 86400
                          const display = (n: number) => time ? timestamp(n) : n
                          return (
                            <FormItem className="min-w-0">
                              <FormLabel>
                                {t(`fields.${name}`)}
                                {!time && ' (s)'}
                              </FormLabel>
                              <FormControl>
                                <Input
                                  {...field}
                                  type={time ? 'time' : 'number'}
                                  required
                                  step={1}
                                  className="font-mono tabular-nums"
                                  min={display(first ? 0 : 1)}
                                  max={display(first ? duration - 1 : duration)}
                                  value={display(first ? start : Math.max(0, stop))}
                                  onChange={({ target }) => {
                                    if (!Number.isFinite(target.valueAsNumber))
                                      return
                                    const seconds = target.valueAsNumber / (time ? 1000 : 1)
                                    select(first ? seconds : start, first ? stop : seconds)
                                  }}
                                />
                              </FormControl>
                            </FormItem>
                          )
                        }}
                      />
                    ))}
                  </div>
                  {!valid && <p className="text-sm text-destructive" role="alert">{t('invalid')}</p>}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => select(0, duration)}>
                      <RotateCcwIcon />
                      {t('reset')}
                    </Button>
                    <Button type="button" size="sm" disabled={!valid} onClick={preview}>
                      <PlayIcon />
                      {t('preview')}
                      {valid && <span className="font-mono">{timestamp(stop - start)}</span>}
                    </Button>
                  </div>
                </>
              ))}
    </div>
  )
}

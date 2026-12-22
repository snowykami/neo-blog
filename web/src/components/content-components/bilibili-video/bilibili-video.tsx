'use client'

import type { VideoClip } from './clip'
import { ExternalLinkIcon, PlayIcon, RotateCcwIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import Image from 'next/image'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { BV_ID, clipLabel, validRange, videoLink } from './clip'
import { bindClip } from './playback'
import { useVideo, videoSize } from './use-video'

export default function BilibiliVideo({ bvid, start = 0, end = 0 }: VideoClip) {
  if (typeof bvid !== 'string' || !BV_ID.test(bvid) || !validRange(start, end))
    throw new Error('Invalid Bilibili clip')
  return <Player key={`${bvid}:${start}:${end}`} bvid={bvid} start={start} end={end} />
}

function Player({ bvid, start, end }: VideoClip) {
  const t = useTranslations('ContentComponents.bilibiliVideo')
  const { data, retry } = useVideo(bvid)
  const [failed, setFailed] = useState(false)
  const [showCover, setShowCover] = useState(true)
  const video = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const el = video.current
    if (!el || (!start && !end))
      return
    return bindClip(el, start, end, () => setFailed(true))
  }, [data, failed, start, end])

  return (
    <div className="mx-auto grid w-full min-w-0 gap-2" style={data ? { maxWidth: videoSize(data, 72).maxWidth } : undefined}>
      {data === undefined
        ? <Skeleton className="aspect-video w-full rounded-xl" />
        : failed || !data || start >= data.duration
          ? (
              <div className="grid justify-items-center gap-2 rounded-xl border bg-muted/40 p-4 text-center text-sm">
                {t('failed')}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setShowCover(true)
                    setFailed(false)
                    retry()
                  }}
                >
                  <RotateCcwIcon />
                  {t('retry')}
                </Button>
              </div>
            )
          : (
              <div className="relative w-full overflow-hidden rounded-xl bg-black" style={videoSize(data, 72)}>
                <video
                  ref={video}
                  className="block size-full object-contain"
                  src={data.src}
                  aria-label={data.title}
                  preload="none"
                  controls
                  playsInline
                  onPlay={() => setShowCover(false)}
                  onError={() => setFailed(true)}
                />
                {showCover && data.cover && (
                  <button
                    type="button"
                    aria-label={t('play')}
                    className="absolute inset-0 grid cursor-pointer place-items-center focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-white"
                    onClick={() => {
                      setShowCover(false)
                      void video.current?.play().catch(() => {})
                    }}
                  >
                    <Image src={data.cover} alt="" fill unoptimized referrerPolicy="no-referrer" className="object-contain" onError={() => setShowCover(false)} />
                    <span className="relative grid size-12 place-items-center rounded-full bg-black/60 text-white shadow-lg backdrop-blur-sm">
                      <PlayIcon className="ml-0.5 size-5 fill-current" />
                    </span>
                  </button>
                )}
              </div>
            )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <a href={videoLink(bvid, start)} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 basis-32 items-center gap-1 hover:text-primary" title={t('open')}>
          <ExternalLinkIcon className="size-3.5 shrink-0" />
          <span className="truncate">{data?.title || bvid}</span>
        </a>
        {(start > 0 || end > 0) && <span className="font-mono tabular-nums">{clipLabel(start, end || data?.duration || 0)}</span>}
      </div>
    </div>
  )
}

'use client'

import type { ComponentHeight } from '../layout'
import { Music2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { ProgressControl } from '@/components/common/controlled-progress'
import { SafeImage } from '@/components/common/safe-image'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { formatDurationMMSS } from '@/utils/common/datetime'
import { formatMusicCoverUrl } from '@/utils/common/image'
import { useComponentHeight } from '../use-component-height'

export interface MusicCardProgress {
  // 是否为卡片对应的曲目：不是时进度行仍然渲染（只是不可拖动），避免开始播放后才出现进度行把卡片撑开
  active: boolean
  currentTime: number
  duration: number | null
  onSeek: (seconds: number) => void
}

/** 高度 5 单位（304px）及以上时显示多行歌词区 */
export function isTallMusicCard(height: ComponentHeight | null): boolean {
  return height != null && height >= 5
}

/** 2 单位（112px）的单行卡片：只有封面、标题与按钮，进度行依然常显示；高度紧张，封面收到 4rem 以免进度行被裁切 */
function isCompactMusicCard(height: ComponentHeight | null): boolean {
  return height === 2
}

// 各高度档位的卡片布局与封面尺寸（自动高度为 auto）
const AUTO_CARD_LAYOUT = { card: 'gap-2 p-3', cover: 'size-16' }
// 最低档位只留给封面 + 标题 + 进度条：收紧内边距、封面收到 3.5rem，避免进度条贴着下边框甚至被裁切
const COMPACT_CARD_LAYOUT = { card: 'h-full overflow-hidden content-center p-2.5', cover: 'size-14 @max-3xs:hidden' }
const NORMAL_CARD_LAYOUT = { card: 'h-full overflow-hidden content-center p-4', cover: 'size-24' }
// 头部（标题 / 进度）与歌词区两行，歌词区占满剩余高度；最高档位封面略大
const TALL_CARD_LAYOUT = { card: 'h-full overflow-hidden grid-rows-[auto_minmax(0,1fr)] gap-2.5 p-4', cover: 'size-20' }
const TALLEST_CARD_LAYOUT = { card: TALL_CARD_LAYOUT.card, cover: 'size-24' }

function getCardLayout(height: ComponentHeight | null) {
  if (height == null)
    return AUTO_CARD_LAYOUT
  if (isCompactMusicCard(height))
    return COMPACT_CARD_LAYOUT
  if (!isTallMusicCard(height))
    return NORMAL_CARD_LAYOUT
  return height >= 7 ? TALLEST_CARD_LAYOUT : TALL_CARD_LAYOUT
}

/**
 * 音乐卡片的展示部分（网易云与自定义音频共用）：封面、标题、副标题、操作按钮，以及可拖动的进度
 * loading 时显示骨架；进度行常显示（不播放时也不隐藏），避免播放开始时把卡片撑开；
 * 不能播放时（progress 为空）在进度行的位置显示 note；lyrics 为 5 单位及以上高度时的歌词区
 */
export function MusicCardView({ cover, title, href, subtitle, action, progress, note, loading, lyrics }: {
  cover?: string
  title?: string
  href?: string
  subtitle?: React.ReactNode
  action?: React.ReactNode
  progress?: MusicCardProgress | null
  note?: React.ReactNode
  loading?: boolean
  lyrics?: React.ReactNode
}) {
  const height = useComponentHeight()
  const layout = getCardLayout(height)
  const tall = isTallMusicCard(height)
  return (
    // minmax(0,1fr)：网格项默认不小于内容宽度，过长的一行歌词会把卡片撑宽，导致无法触发横向滚动
    <div className={cn('grid grid-cols-[minmax(0,1fr)] rounded-xl border bg-card text-card-foreground', layout.card)}>
      {/* 封面 | 标题、副标题与进度 | 播放按钮；items-start：标题顶部与封面顶部对齐，播放按钮单独居中 */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-1">
        {/* 封面 */}
        <div className={cn('relative shrink-0 overflow-hidden rounded-lg bg-muted', layout.cover)}>
          {cover
            ? <SafeImage src={formatMusicCoverUrl(cover, 192)} alt="" fill sizes="96px" quality={60} className="object-cover" />
            : loading
              ? <Skeleton className="size-full" />
              : <Music2Icon aria-hidden className="absolute inset-0 m-auto size-6 text-muted-foreground" />}
        </div>
        {/* 内容区：列宽显式为 minmax(0,1fr)，否则隐式的 auto 列会按最长一行（如超长的署名歌词）撑宽，进度行跟着被挤出卡片 */}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-3">
          {loading
            ? (
                <div className="grid gap-2">
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-3.5 w-1/3" />
                </div>
              )
            : (
                <>
                  {title && (href
                    ? <a href={href} target="_blank" rel="noopener noreferrer" className="block truncate font-semibold leading-tight text-foreground no-underline hover:text-primary">{title}</a>
                    : <p className="truncate font-semibold leading-tight text-foreground">{title}</p>)}
                  {subtitle}
                  {progress
                    ? <MusicCardProgressRow {...progress} />
                    : note && <p className="truncate text-xs text-muted-foreground">{note}</p>}
                </>
              )}
        </div>
        {/* 操作按钮 */}
        {action && <div className="self-center">{action}</div>}
      </div>
      {tall && <div className="min-h-0">{lyrics}</div>}
    </div>
  )
}

/** 歌词区的提示文字（未播放、没有歌词等） */
export function MusicCardLyricHint({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center px-2 text-center text-sm text-muted-foreground">{children}</div>
}

function MusicCardProgressRow({ active, currentTime, duration, onSeek }: MusicCardProgress) {
  const t = useTranslations('ContentComponents.neteaseSong')
  // 拖动进度时的预览位置（百分比），松开后才真正跳转
  const [dragPercent, setDragPercent] = useState<number | null>(null)
  const total = duration && Number.isFinite(duration) ? duration : 0
  // 只有卡片对应的曲目可以拖动；其余情况已知时长时仍显示总时长，避免显示 --:-- 像是加载失败
  const hasDuration = active && total > 0
  const progress = hasDuration ? Math.min(100, (currentTime / total) * 100) : 0
  const shownSeconds = hasDuration && dragPercent != null ? (dragPercent / 100) * total : currentTime
  const shownTime = formatDurationMMSS(Math.floor(shownSeconds))
  const totalTime = total > 0 ? formatDurationMMSS(Math.floor(total)) : '--:--'

  return (
    <div className="flex items-center gap-2 text-xs leading-none text-muted-foreground tabular-nums">
      <span className="w-10 shrink-0 text-left">{shownTime}</span>
      <ProgressControl
        className="flex-1"
        value={progress}
        disabled={!hasDuration}
        step={2}
        ariaLabel={t('progress')}
        ariaValueText={`${shownTime} / ${totalTime}`}
        onCancel={() => setDragPercent(null)}
        onChange={setDragPercent}
        onChangeEnd={(value) => {
          setDragPercent(null)
          if (hasDuration)
            onSeek((value / 100) * total)
        }}
      />
      <span className="w-10 shrink-0 text-right">{totalTime}</span>
    </div>
  )
}

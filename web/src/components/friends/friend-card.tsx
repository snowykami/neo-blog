'use client'

import type { CSSProperties } from 'react'
import type {
  FriendColorKey,
  FriendGroupPresetKey,
  FriendHealthStatus,
  FriendTechCategory,
  FriendTechItem,
} from '@/models/friend'
import { InfoIcon, RssIcon, XIcon } from 'lucide-react'
import { useLocale, useTimeZone, useTranslations } from 'next-intl'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ImageAvatar } from '@/components/common/avatar'
import { FriendTechIcon, getFriendTechVisualMeta } from '@/components/friends/friend-tech-icon'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import {
  formatFriendCompactPostDate,
  formatFriendPostDate,
  FRIEND_TECH_CATEGORIES,
  resolveFriendPalette,
} from '@/models/friend'
import { DEFAULT_TIME_ZONE, getDateInTimeZone } from '@/utils/common/time-zone'
import './friend-card.css'

const HOVER_OPEN_DELAY_MS = 60
const HOVER_CLOSE_DELAY_MS = 150

export interface FriendCardItem {
  name: string
  url: string
  avatar: string
  avatarUrl?: string
  description: string
  colorKey: FriendColorKey | string
  healthStatus?: FriendHealthStatus
  latencyMs?: number
  techStack?: FriendTechItem[]
  lastPostAt?: string | null
}

export function useFriendPresetTranslator() {
  const t = useTranslations('Friends')
  return {
    groupName(presetKey: FriendGroupPresetKey, customName: string): string {
      switch (presetKey) {
        case 'friends':
          return t('preset_friends')
        case 'seniors':
          return t('preset_seniors')
        case 'official':
          return t('preset_official')
        case 'projects':
          return t('preset_projects')
        case 'tech':
          return t('preset_tech')
        case 'others':
          return t('preset_others')
        default:
          return customName || t('preset_others')
      }
    },
    groupDescription(presetKey: FriendGroupPresetKey, customDesc: string): string {
      if (customDesc)
        return customDesc
      switch (presetKey) {
        case 'friends':
          return t('preset_friends_desc')
        case 'seniors':
          return t('preset_seniors_desc')
        case 'official':
          return t('preset_official_desc')
        case 'projects':
          return t('preset_projects_desc')
        case 'tech':
          return t('preset_tech_desc')
        case 'others':
          return t('preset_others_desc')
        default:
          return ''
      }
    },
  }
}

function normalizeTechStack(items?: FriendTechItem[]): FriendTechItem[] {
  if (!Array.isArray(items) || items.length === 0)
    return []
  const seen = new Set<string>()
  const result: FriendTechItem[] = []
  for (const raw of items) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.name !== 'string')
      continue
    const id = raw.id.trim().toLowerCase()
    const name = raw.name.trim()
    if (!id || !name || seen.has(id))
      continue
    const category: FriendTechCategory = (FRIEND_TECH_CATEGORIES as readonly string[]).includes(raw.category)
      ? raw.category
      : 'framework'
    seen.add(id)
    result.push({ id, name, category })
  }
  return result
}

/**
 * 友链头像右下角徽标选取策略：
 * 优先展示博客 / CMS 系统（如 Hugo、Halo、WordPress、Astro 等）；
 * 若未探测到具体 CMS，则回退展示首个前端框架（如 Next.js、Nuxt、Vue、React 等）；
 * 仅有 CDN / Web 服务器时返回 null，不展示头像徽标
 */
export function pickFriendAvatarTech(techStack: FriendTechItem[]): FriendTechItem | null {
  const cms = techStack.find(item => item.category === 'cms')
  if (cms)
    return cms
  return techStack.find(item => item.category === 'framework') ?? null
}

function FriendProbeSignal({
  healthStatus = 'unknown',
  latencyMs = 0,
}: {
  healthStatus?: FriendHealthStatus
  latencyMs?: number
}) {
  const t = useTranslations('Friends')

  if (healthStatus === 'unknown')
    return null

  if (healthStatus === 'unreachable') {
    return (
      <span
        role="img"
        className="pointer-events-auto inline-flex items-center justify-center text-destructive/90"
        title={t('probe_unreachable')}
        aria-label={t('probe_unreachable')}
      >
        <XIcon aria-hidden="true" className="size-3.5 stroke-[2.5]" />
      </span>
    )
  }

  let filledBars = 1
  if (healthStatus === 'healthy') {
    if (latencyMs >= 0 && latencyMs < 1000)
      filledBars = 3
    else if (latencyMs < 2000)
      filledBars = 2
  }

  const label = latencyMs > 0
    ? t('probe_latency', { ms: latencyMs })
    : t('probe_reachable')

  return (
    <span
      role="img"
      className="pointer-events-auto inline-flex h-3 items-end gap-[2px]"
      title={label}
      aria-label={label}
    >
      <i aria-hidden="true" className={cn('h-[5px] w-[2.5px] rounded-[1px]', filledBars >= 1 ? 'bg-(--fl-sig)' : 'bg-(--fl-sig-muted)')} />
      <i aria-hidden="true" className={cn('h-[8.5px] w-[2.5px] rounded-[1px]', filledBars >= 2 ? 'bg-(--fl-sig)' : 'bg-(--fl-sig-muted)')} />
      <i aria-hidden="true" className={cn('h-3 w-[2.5px] rounded-[1px]', filledBars >= 3 ? 'bg-(--fl-sig)' : 'bg-(--fl-sig-muted)')} />
    </span>
  )
}

function FriendTechPopover({
  siteName,
  techStack,
  healthStatus = 'unknown',
  latencyMs = 0,
  lastPostDate = null,
  lastPostAt = null,
}: {
  siteName: string
  techStack: FriendTechItem[]
  healthStatus?: FriendHealthStatus
  latencyMs?: number
  lastPostDate?: string | null
  lastPostAt?: string | null
}) {
  const t = useTranslations('Friends')
  const [open, setOpen] = useState(false)
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerTypeRef = useRef<string>('')
  const openedByHoverRef = useRef(false)

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  // 兼容 Next.js <Activity> 隐藏态与常规卸载，确保离场立即收起浮层并清理定时器
  useLayoutEffect(() => {
    return () => {
      clearTimers()
      openedByHoverRef.current = false
      setOpen(false)
    }
  }, [clearTimers])

  const scheduleHoverOpen = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
    if (open || openTimerRef.current !== null)
      return
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null
      openedByHoverRef.current = true
      setOpen(true)
    }, HOVER_OPEN_DELAY_MS)
  }, [open])

  const scheduleHoverClose = useCallback(() => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    // 仅当浮层由纯鼠标悬停触发时才自动延时收起；已点击固定或键盘展开时保持常驻直至主动关闭
    if (!openedByHoverRef.current)
      return
    if (closeTimerRef.current !== null)
      clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      openedByHoverRef.current = false
      setOpen(false)
    }, HOVER_CLOSE_DELAY_MS)
  }, [])

  const groupedTech = useMemo(() => {
    const groups: { category: FriendTechCategory, items: FriendTechItem[] }[] = []
    for (const cat of FRIEND_TECH_CATEGORIES) {
      const catItems = techStack.filter(item => item.category === cat)
      if (catItems.length > 0)
        groups.push({ category: cat, items: catItems })
    }
    return groups
  }, [techStack])
  const hasTechGroups = groupedTech.length > 0
  const ariaLabel = hasTechGroups
    ? t('tech_stack_aria', { name: siteName })
    : t('site_info_aria', { name: siteName })

  const categoryLabel = (cat: FriendTechCategory): string => {
    switch (cat) {
      case 'cdn':
        return t('tech_cat_cdn')
      case 'server':
        return t('tech_cat_server')
      case 'cms':
        return t('tech_cat_cms')
      case 'framework':
        return t('tech_cat_framework')
    }
  }

  let probeSummary: string | null = null
  let probeDotClass = 'bg-emerald-500'
  if (healthStatus === 'unreachable') {
    probeSummary = t('probe_unreachable')
    probeDotClass = 'bg-destructive'
  }
  else if (healthStatus === 'healthy' || healthStatus === 'slow') {
    if (healthStatus === 'slow' || latencyMs >= 1000)
      probeDotClass = 'bg-amber-500'
    probeSummary = latencyMs > 0 ? `${latencyMs} ms` : t('probe_reachable')
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        clearTimers()
        openedByHoverRef.current = false
        setOpen(nextOpen)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className="group/info pointer-events-auto -m-[7px] inline-flex size-7 items-center justify-center rounded-md text-(--fl-sig) opacity-75 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none"
          onPointerDown={(e) => {
            pointerTypeRef.current = e.pointerType
          }}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse')
              scheduleHoverOpen()
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === 'mouse')
              scheduleHoverClose()
          }}
          onClick={(e) => {
            // 桌面端鼠标悬停已展开时，单击将其固定为常驻展开态而不误触发收起
            if (pointerTypeRef.current === 'mouse' && open && openedByHoverRef.current) {
              e.preventDefault()
              clearTimers()
              openedByHoverRef.current = false
            }
            pointerTypeRef.current = ''
          }}
        >
          <span className="flex size-5 items-center justify-center rounded-md transition-colors group-hover/info:bg-black/6 group-focus-visible/info:ring-2 group-focus-visible/info:ring-ring dark:group-hover/info:bg-white/10">
            <InfoIcon aria-hidden="true" className="size-3.5" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={12}
        aria-label={ariaLabel}
        className="w-64 max-w-[calc(100vw-1.5rem)] rounded-xl p-3 shadow-lg sm:w-72"
        onOpenAutoFocus={(e) => {
          // 浮层内无交互控件，保持焦点留在已带 aria-expanded 的触发按钮上，确保 Escape / Tab 顺序自然连贯
          e.preventDefault()
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') {
            if (closeTimerRef.current !== null) {
              clearTimeout(closeTimerRef.current)
              closeTimerRef.current = null
            }
          }
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse')
            scheduleHoverClose()
        }}
      >
        <div className="grid gap-2.5">
          <div className={cn('flex items-center justify-between gap-2', hasTechGroups && 'border-b border-border/60 pb-2')}>
            <span className="truncate text-xs font-semibold text-foreground">
              {hasTechGroups ? t('tech_stack_title') : siteName}
            </span>
            {probeSummary && (
              <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                <span className={cn('size-1.5 rounded-full', probeDotClass)} aria-hidden="true" />
                <span>{probeSummary}</span>
              </span>
            )}
          </div>

          {hasTechGroups && (
            <div className="grid gap-2">
              {groupedTech.map(group => (
                <div key={group.category} className="grid gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {categoryLabel(group.category)}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {group.items.map((tech) => {
                      const visualMeta = getFriendTechVisualMeta(tech.id)
                      return (
                        <span
                          key={tech.id}
                          className="inline-flex min-h-6 items-center gap-1.5 rounded-md border border-border/70 bg-muted/45 px-2 py-0.5 text-xs font-medium text-foreground"
                        >
                          <FriendTechIcon
                            id={tech.id}
                            category={tech.category}
                            className={visualMeta.isWordmarkBadge ? visualMeta.badgeHeightClass : 'size-3.5 text-foreground/90'}
                          />
                          <span>{tech.name}</span>
                        </span>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {lastPostDate && (
            <div className="flex items-center gap-1.5 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
              <RssIcon aria-hidden="true" className="size-3 shrink-0" />
              <time dateTime={lastPostAt ?? lastPostDate} className="truncate tabular-nums">
                {t('last_post_at', { date: lastPostDate })}
              </time>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const TITLE_MARQUEE_GAP_PX = 28
const TITLE_MARQUEE_SPEED_PX_S = 32
const TITLE_MARQUEE_START_DELAY_MS = 300
const TITLE_MARQUEE_LOOP_HOLD_MS = 1000
const TITLE_MARQUEE_FADE = '10px'
const TITLE_MASK_END = `linear-gradient(to right, black, black calc(100% - ${TITLE_MARQUEE_FADE}), transparent)`
const TITLE_MASK_BOTH = `linear-gradient(to right, transparent, black ${TITLE_MARQUEE_FADE}, black calc(100% - ${TITLE_MARQUEE_FADE}), transparent)`

/**
 * 精确测量单行文本自然宽度：优先用 Range.getBoundingClientRect() 获取亚像素浮点宽度，
 * 避免对 `truncate`（overflow: hidden + text-overflow: ellipsis）元素直接读整数 scrollWidth 时因取整或省略号吞字漏判；
 * 在 jsdom 等不支持 Range 布局测量的测试环境中自动回退到 scrollWidth。
 */
function measureSingleLineTextWidth(textEl: HTMLElement): number {
  if (typeof document !== 'undefined' && typeof document.createRange === 'function') {
    try {
      const range = document.createRange()
      range.selectNodeContents(textEl)
      const rangeWidth = range.getBoundingClientRect().width
      if (rangeWidth > 0)
        return rangeWidth
    }
    catch {
      // 忽略极端 DOM 状态，回退至 scrollWidth
    }
  }
  return textEl.scrollWidth
}

/**
 * 友链卡片标题：静止时零开销单行省略；悬停/聚焦且名称确实溢出时以跑马灯匀速循环滚动展示全名。
 * `.cf-friends-name` 始终仅包裹单份完整名称，保证友链朋友圈爬虫读取结果不重复。
 */
function FriendCardTitle({
  name,
  active,
  interactive,
  rightPadClass,
}: {
  name: string
  active: boolean
  interactive: boolean
  rightPadClass: string
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const trackRef = useRef<HTMLSpanElement>(null)
  const [marqueeWidth, setMarqueeWidth] = useState(0)

  useEffect(() => {
    if (!active) {
      setMarqueeWidth(0)
      return
    }
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setMarqueeWidth(0)
      return
    }
    const viewport = viewportRef.current
    const text = textRef.current
    if (!viewport || !text)
      return
    const viewportRectWidth = viewport.getBoundingClientRect().width
    const viewportWidth = viewportRectWidth > 0 ? viewportRectWidth : viewport.clientWidth
    const contentWidth = measureSingleLineTextWidth(text)
    setMarqueeWidth(contentWidth > viewportWidth + 0.5 ? Math.ceil(contentWidth) : 0)
  }, [active, name, rightPadClass])

  const scrolling = active && marqueeWidth > 0

  useEffect(() => {
    const viewport = viewportRef.current
    const track = trackRef.current
    if (!scrolling || !viewport || !track || typeof track.animate !== 'function')
      return

    const distance = marqueeWidth + TITLE_MARQUEE_GAP_PX
    const travelMs = (distance / TITLE_MARQUEE_SPEED_PX_S) * 1000
    const duration = travelMs + TITLE_MARQUEE_LOOP_HOLD_MS
    const travelEnd = travelMs / duration
    const timing: KeyframeAnimationOptions = {
      delay: TITLE_MARQUEE_START_DELAY_MS,
      duration,
      iterations: Infinity,
      easing: 'linear',
    }

    const animations = [
      track.animate([
        { offset: 0, transform: 'translateX(0)' },
        { offset: travelEnd, transform: `translateX(${-distance}px)` },
        { offset: 1, transform: `translateX(${-distance}px)` },
      ], timing),
      viewport.animate([
        { offset: 0, maskImage: TITLE_MASK_BOTH, webkitMaskImage: TITLE_MASK_BOTH },
        { offset: travelEnd, maskImage: TITLE_MASK_BOTH, webkitMaskImage: TITLE_MASK_BOTH },
        { offset: Math.min(1, travelEnd + 0.001), maskImage: TITLE_MASK_END, webkitMaskImage: TITLE_MASK_END },
        { offset: 1, maskImage: TITLE_MASK_END, webkitMaskImage: TITLE_MASK_END },
      ], timing),
    ]

    return () => {
      animations.forEach(a => a.cancel())
    }
  }, [marqueeWidth, scrolling])

  return (
    <div className={cn('min-w-0 text-sm leading-snug font-semibold', rightPadClass)}>
      <div
        ref={viewportRef}
        data-friend-title-marquee={scrolling ? 'running' : 'idle'}
        className="relative min-w-0 overflow-hidden whitespace-nowrap"
        style={scrolling ? { maskImage: TITLE_MASK_END, WebkitMaskImage: TITLE_MASK_END } : undefined}
      >
        {scrolling
          ? (
              <span
                ref={trackRef}
                className="inline-flex will-change-transform"
                style={{ gap: TITLE_MARQUEE_GAP_PX }}
              >
                <span ref={textRef} className={cn(interactive && 'cf-friends-name')}>{name}</span>
                <span aria-hidden="true">{name}</span>
              </span>
            )
          : (
              <span ref={textRef} className={cn('block truncate', interactive && 'cf-friends-name')}>
                {name}
              </span>
            )}
      </div>
    </div>
  )
}

export function FriendCard({
  item,
  interactive = true,
  showActivityBadge = false,
  referenceTime,
  className,
}: {
  item: FriendCardItem
  interactive?: boolean
  showActivityBadge?: boolean
  /** 列表共享的基准时间戳（毫秒） */
  referenceTime?: number
  className?: string
}) {
  const t = useTranslations('Friends')
  const palette = resolveFriendPalette(item.colorKey)
  const initial = (item.name || '?').trim().slice(0, 1).toUpperCase()
  const style = {
    '--fl-h': String(palette.h),
    '--fl-c': String(palette.c),
  } as CSSProperties

  const locale = useLocale()
  const timeZone = useTimeZone() ?? DEFAULT_TIME_ZONE
  const [clientTime, setClientTime] = useState<number>()
  useEffect(() => {
    if (referenceTime === undefined)
      setClientTime(Date.now())
  }, [referenceTime])
  const now = referenceTime ?? clientTime

  const primaryAvatar = item.avatarUrl || item.avatar || undefined
  const backupAvatar = item.avatarUrl && item.avatarUrl !== item.avatar ? item.avatar : undefined
  const techStack = useMemo(() => normalizeTechStack(item.techStack), [item.techStack])
  const avatarTech = useMemo(() => pickFriendAvatarTech(techStack), [techStack])
  const hasTechStack = techStack.length > 0
  const lastPostDate = useMemo(() => formatFriendPostDate(item.lastPostAt, timeZone), [item.lastPostAt, timeZone])
  const compactPostDate = useMemo(() => {
    const today = now === undefined ? undefined : getDateInTimeZone(timeZone, new Date(now))
    return formatFriendCompactPostDate(lastPostDate, today, locale)
  }, [lastPostDate, now, timeZone, locale])
  const lastPostTitle = useMemo(() => {
    if (!lastPostDate || !item.lastPostAt)
      return undefined
    const time = new Date(item.lastPostAt).toLocaleTimeString('en-GB', { timeZone })
    return t('last_post_at', { date: `${lastPostDate} ${time}` })
  }, [lastPostDate, item.lastPostAt, timeZone, t])
  const hasInfoPopover = hasTechStack || Boolean(lastPostDate)
  const hasSignal = Boolean(item.healthStatus && item.healthStatus !== 'unknown')
  const showPinnedDateBadge = Boolean(showActivityBadge && compactPostDate)
  const showSignal = hasSignal && (!showPinnedDateBadge || item.healthStatus === 'unreachable')

  let titleRightPadClass = 'pr-1'
  if (showPinnedDateBadge && compactPostDate) {
    if (compactPostDate.length > 5)
      titleRightPadClass = showSignal ? 'pr-[118px]' : 'pr-[100px]'
    else
      titleRightPadClass = showSignal ? 'pr-[108px]' : 'pr-[90px]'
  }
  else if (hasInfoPopover && showSignal) {
    titleRightPadClass = 'pr-10'
  }
  else if (hasInfoPopover || showSignal) {
    titleRightPadClass = 'pr-5'
  }

  const siteDisplayName = item.name || t('preview_default_name')
  const [titleHovered, setTitleHovered] = useState(false)

  const innerBody = (
    <>
      {interactive && <span className="cf-friends-avatar hidden" data-src={item.avatar} aria-hidden />}
      <div
        className={cn(
          'relative shrink-0 transition-transform duration-200',
          interactive && 'group-hover/fcard:scale-105',
        )}
      >
        <ImageAvatar
          src={primaryAvatar}
          fallbackSrc={backupAvatar}
          alt=""
          fallback={initial}
          sizes="48px"
          fallbackDelayMs={150}
          className="size-11 ring-2 ring-white/55 dark:ring-white/15"
          fallbackClassName="text-sm font-bold text-white"
          fallbackStyle={{ backgroundColor: 'var(--fl-avatar-bg)' }}
        />
        {avatarTech && (
          <span
            title={avatarTech.name}
            aria-hidden="true"
            data-friend-avatar-tech={avatarTech.id}
            className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full bg-(--fl-pill-bg) text-zinc-900 shadow-[0_1px_3px_rgba(0,0,0,0.12)] ring-1 ring-(--fl-pill-border) backdrop-blur-sm dark:text-zinc-100"
          >
            <FriendTechIcon
              id={avatarTech.id}
              category={avatarTech.category}
              variant="official"
              className="size-[11px]"
            />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1 whitespace-normal">
        <FriendCardTitle
          name={siteDisplayName}
          active={interactive && titleHovered}
          interactive={interactive}
          rightPadClass={titleRightPadClass}
        />
        <div className="mt-0.5 line-clamp-2 pr-0.5 text-xs leading-snug wrap-anywhere text-(--fl-desc)">
          {item.description || t('no_description')}
        </div>
      </div>
    </>
  )

  return (
    <div
      data-interactive={interactive ? 'true' : undefined}
      onMouseEnter={interactive ? () => setTitleHovered(true) : undefined}
      onMouseLeave={interactive ? () => setTitleHovered(false) : undefined}
      className={cn(
        'friend-card-adaptive group/fcard relative h-[80px] min-w-0 overflow-hidden rounded-xl text-left transition-[background-color,box-shadow] duration-200 motion-reduce:transition-none',
        className,
      )}
      style={style}
    >
      {interactive
        ? (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              onFocus={() => setTitleHovered(true)}
              onBlur={() => setTitleHovered(false)}
              className="cf-friends-link flex h-full w-full min-w-0 items-center gap-3 rounded-xl px-3.5 py-2.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
            >
              {innerBody}
            </a>
          )
        : (
            <div className="flex h-full w-full min-w-0 items-center gap-3 px-3.5 py-2.5">
              {innerBody}
            </div>
          )}

      {(hasInfoPopover || showSignal || showPinnedDateBadge) && (
        <div className="friend-card-meta pointer-events-none absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5">
          {!showPinnedDateBadge && compactPostDate && interactive && (
            <span className="friend-card-hover-date pointer-events-none absolute top-1/2 right-full mr-1.5 inline-flex h-[18px] -translate-y-1/2 items-center rounded-full bg-(--fl-pill-bg) px-1.5 text-[10px] leading-none font-medium whitespace-nowrap text-(--fl-sig) opacity-0 ring-1 ring-(--fl-pill-border) backdrop-blur-xs transition-opacity duration-150 select-none">
              <time
                dateTime={item.lastPostAt ?? lastPostDate ?? undefined}
                suppressHydrationWarning
                className="tabular-nums"
              >
                {t('last_post_short', { date: compactPostDate })}
              </time>
            </span>
          )}
          {showPinnedDateBadge && compactPostDate && (
            <span
              title={lastPostTitle}
              className="pointer-events-auto inline-flex h-[18px] shrink-0 items-center rounded-full bg-(--fl-pill-bg) px-1.5 text-[10px] leading-none font-medium whitespace-nowrap text-(--fl-sig) ring-1 ring-(--fl-pill-border) select-none"
            >
              <time
                dateTime={item.lastPostAt ?? lastPostDate ?? undefined}
                suppressHydrationWarning
                className="tabular-nums"
              >
                {t('last_post_short', { date: compactPostDate })}
              </time>
            </span>
          )}
          {hasInfoPopover && (
            <FriendTechPopover
              siteName={siteDisplayName}
              techStack={techStack}
              healthStatus={item.healthStatus}
              latencyMs={item.latencyMs}
              lastPostDate={lastPostDate}
              lastPostAt={item.lastPostAt}
            />
          )}
          {showSignal && (
            <FriendProbeSignal healthStatus={item.healthStatus} latencyMs={item.latencyMs} />
          )}
        </div>
      )}
    </div>
  )
}

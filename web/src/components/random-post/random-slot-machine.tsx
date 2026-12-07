'use client'

import type { RandomPostSlotItem, RandomPostSlotMode, RandomSlotKind } from '@/models/post'
import {
  ArrowRightIcon,
  ClockIcon,
  DicesIcon,
  EyeIcon,
  FlameIcon,
  XIcon,
} from 'lucide-react'
import { useFormatter, useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getRandomPostSlots } from '@/api/post'
import { SafeImage } from '@/components/common/safe-image'
import { markNextVisitAsRandom } from '@/components/common/visit-reporter'
import { SectionTitle } from '@/components/layout/site-shell'
import { Button } from '@/components/ui/button'
import { useErrorMessageT, useOperationT } from '@/hooks/use-translations'
import { Link, useRouter } from '@/i18n/navigation'
import { cn } from '@/lib/utils'
import { localeToTranslationLang } from '@/models/translation'
import { stripInlineMarkdown } from '@/utils/common/inline-markdown'
import { getPostUrl } from '@/utils/common/route'

const SESSION_EXCLUDE_KEY = 'neo_blog_random_seen_ids'
const MAX_SESSION_EXCLUDE = 60
const REEL_ITEM_HEIGHT = 40
const REEL_LENGTH_BASE = 18
const SLOT_DURATIONS_MS = [1020, 1380, 1740] as const

function readSeenIds(): number[] {
  if (typeof window === 'undefined')
    return []
  try {
    const raw = window.sessionStorage.getItem(SESSION_EXCLUDE_KEY)
    if (!raw)
      return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed))
      return []
    return parsed.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0).slice(-MAX_SESSION_EXCLUDE)
  }
  catch {
    return []
  }
}

function writeSeenIds(ids: number[]) {
  if (typeof window === 'undefined')
    return
  try {
    window.sessionStorage.setItem(SESSION_EXCLUDE_KEY, JSON.stringify(ids.slice(-MAX_SESSION_EXCLUDE)))
  }
  catch {
    // 隐私模式或配额不足时静默降级
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 构造老虎机滚轮队列：用站内真实公开标题填充前段，末尾精准落定到目标文章标题 */
function buildReelStrip(targetTitle: string, poolTitles: string[], length: number): string[] {
  const candidates = poolTitles.length > 0 ? poolTitles : [targetTitle]
  const strip: string[] = []
  for (let i = 0; i < length - 1; i++) {
    const picked = candidates[Math.floor(Math.random() * candidates.length)] || targetTitle
    if (i >= length - 3 && picked === targetTitle && candidates.length > 1) {
      const alt = candidates.find(t => t !== targetTitle) ?? picked
      strip.push(alt)
    }
    else {
      strip.push(picked)
    }
  }
  strip.push(targetTitle)
  return strip
}

/**
 * 物理老虎机变速位置曲线：
 * 0~9% 起步急加速 → 9~45% 高速巡航 → 45~90% 长尾阻力逐格减速至微过冲 +5px → 90~100% 弹性回拉精确落定
 */
function evalSlotPosition(t: number, totalDist: number): number {
  if (t >= 1)
    return totalDist
  if (t < 0.9) {
    const u = t / 0.9
    const eased = u < 0.1
      ? (u / 0.1) * (u / 0.1) * 0.08
      : 0.08 + 0.92 * (1 - (1 - (u - 0.1) / 0.9) ** 4.3)
    return eased * (totalDist + 5)
  }
  const b = (t - 0.9) / 0.1
  return totalDist + 5 * Math.cos(b * Math.PI * 0.5)
}

function getSlotMeta(slot: RandomSlotKind) {
  switch (slot) {
    case 'popular':
      return {
        icon: FlameIcon,
        iconClass: 'text-orange-500 dark:text-orange-400',
        labelKey: 'slot_popular' as const,
      }
    case 'vintage':
      return {
        icon: ClockIcon,
        iconClass: 'text-amber-600 dark:text-amber-400',
        labelKey: 'slot_vintage' as const,
      }
    default:
      return {
        icon: DicesIcon,
        iconClass: 'text-primary',
        labelKey: 'slot_serendipity' as const,
      }
  }
}

/** 无封面文章的柔和渐变占位（按文章 ID 取稳定色相，不重复渲染分类胶囊） */
function FallbackCover({ id }: { id: number }) {
  const hueShift = (id * 47) % 360
  return (
    <div
      aria-hidden
      className="relative h-full w-full overflow-hidden"
      style={{
        background: `linear-gradient(135deg, oklch(0.42 0.12 ${hueShift}), oklch(0.56 0.14 ${(hueShift + 38) % 360}))`,
      }}
    >
      <div
        className="pointer-events-none absolute -top-8 -right-8 size-28 rounded-full border border-white/20"
        style={{ background: 'radial-gradient(circle, rgba(255,255,255,0.16), transparent 70%)' }}
      />
      <div className="pointer-events-none absolute -bottom-10 -left-6 size-24 rounded-full bg-white/10 blur-xl" />
    </div>
  )
}

interface RandomSlotMachineProps {
  /** dialog：居中弹层模式；page：独立 /random 页面模式 */
  variant: 'dialog' | 'page'
  /** 仅 dialog 模式传入，用于关闭弹层 */
  onClose?: () => void
}

export function RandomSlotMachine({ variant, onClose }: RandomSlotMachineProps) {
  const t = useTranslations('Random')
  const commonT = useTranslations('Common')
  const errorMessageT = useErrorMessageT()
  const operationT = useOperationT()
  const format = useFormatter()
  const locale = useLocale()
  const router = useRouter()

  const [mode, setMode] = useState<RandomPostSlotMode>('all')
  const [loading, setLoading] = useState(true)
  const [picks, setPicks] = useState<RandomPostSlotItem[]>([])
  const [reelStrips, setReelStrips] = useState<string[][]>([])
  const [lockedSlots, setLockedSlots] = useState<boolean[]>([])
  const [spinSeq, setSpinSeq] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const trackRefs = useRef<Array<HTMLDivElement | null>>([])
  const rafIdsRef = useRef<number[]>([])
  const requestSeqRef = useRef(0)

  const cancelAllRafs = useCallback(() => {
    rafIdsRef.current.forEach(id => cancelAnimationFrame(id))
    rafIdsRef.current = []
  }, [])

  const startSpin = useCallback(async (targetMode: RandomPostSlotMode, isInitial = false) => {
    const seq = ++requestSeqRef.current
    cancelAllRafs()
    setLoading(true)

    try {
      const exclude = readSeenIds()
      const res = await getRandomPostSlots({
        exclude,
        mode: targetMode,
        lang: localeToTranslationLang(locale),
      })
      if (seq !== requestSeqRef.current)
        return

      const data = res.data
      const nextPicks = data.picks ?? []
      setNowMs(Date.now())

      if (nextPicks.length > 0) {
        const pickedIds = nextPicks.map(item => item.id)
        if (data.roundReset) {
          writeSeenIds(pickedIds)
          if (!isInitial)
            toast.info(t('round_reset_notice'))
        }
        else {
          writeSeenIds([...exclude, ...pickedIds])
        }
      }

      const nextStrips = nextPicks.map((item, idx) =>
        buildReelStrip(item.title, data.reelTitles ?? [], REEL_LENGTH_BASE + idx * 5),
      )

      setPicks(nextPicks)
      setReelStrips(nextStrips)
      setLockedSlots(nextPicks.map(() => false))
      setLoading(false)
      setSpinSeq(s => s + 1)
    }
    catch (err) {
      if (seq !== requestSeqRef.current)
        return
      setLoading(false)
      toast.error(errorMessageT(err, operationT('fetch_failed')))
    }
  }, [cancelAllRafs, errorMessageT, locale, operationT, t])

  // 首次挂载拉取
  useEffect(() => {
    const timer = setTimeout(() => {
      void startSpin('all', true)
    }, 0)
    return () => {
      clearTimeout(timer)
      cancelAllRafs()
    }
  }, [cancelAllRafs, startSpin])

  // 每次 spinSeq 递增后驱动三槽错峰物理老虎机动画
  useEffect(() => {
    if (spinSeq === 0 || picks.length === 0)
      return
    cancelAllRafs()

    if (prefersReducedMotion()) {
      const timers = picks.map((_, idx) =>
        setTimeout(() => {
          setLockedSlots(prev => prev.map((v, i) => (i === idx ? true : v)))
        }, idx * 90),
      )
      return () => timers.forEach(clearTimeout)
    }

    const startTime = performance.now()
    const totalSlots = picks.length
    const prevYs = Array.from<number>({ length: totalSlots }).fill(0)
    const settled = Array.from<boolean>({ length: totalSlots }).fill(false)

    const tick = (now: number) => {
      let anyRunning = false
      for (let idx = 0; idx < totalSlots; idx++) {
        if (settled[idx])
          continue
        const trackEl = trackRefs.current[idx]
        const strip = reelStrips[idx]
        if (!trackEl || !strip || strip.length <= 1) {
          settled[idx] = true
          setLockedSlots(prev => prev.map((v, i) => (i === idx ? true : v)))
          continue
        }

        const duration = SLOT_DURATIONS_MS[idx] ?? 1600
        const totalDist = (strip.length - 1) * REEL_ITEM_HEIGHT
        const tProgress = Math.min(1, (now - startTime) / duration)
        const y = evalSlotPosition(tProgress, totalDist)
        const speed = Math.abs(y - prevYs[idx])
        prevYs[idx] = y

        const blur = speed > 7.5 ? Math.min(2.4, (speed - 7.5) * 0.085) : 0
        trackEl.style.transform = `translate3d(0, -${y.toFixed(2)}px, 0)`
        trackEl.style.filter = blur > 0.15 ? `blur(${blur.toFixed(2)}px)` : 'none'

        if (tProgress < 1) {
          anyRunning = true
        }
        else {
          settled[idx] = true
          trackEl.style.transform = `translate3d(0, -${totalDist}px, 0)`
          trackEl.style.filter = 'none'
          setLockedSlots(prev => prev.map((v, i) => (i === idx ? true : v)))
        }
      }

      if (anyRunning) {
        rafIdsRef.current.push(requestAnimationFrame(tick))
      }
    }

    rafIdsRef.current.push(requestAnimationFrame(tick))
    return cancelAllRafs
  }, [spinSeq, picks, reelStrips, cancelAllRafs])

  // Space 快捷键换一批（避开输入框与聚焦在按钮上时的重复触发）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey || e.repeat)
        return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON' || target.tagName === 'A' || target.isContentEditable))
        return
      e.preventDefault()
      void startSpin(mode)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode, startSpin])

  const lockedCount = useMemo(() => lockedSlots.filter(Boolean).length, [lockedSlots])
  const allLocked = !loading && picks.length > 0 && lockedCount >= picks.length
  const isSpinning = loading || (picks.length > 0 && !allLocked)

  const handleModeChange = (nextMode: RandomPostSlotMode) => {
    if (nextMode === mode && !isSpinning)
      return
    setMode(nextMode)
    void startSpin(nextMode)
  }

  const handleNavigatePost = (post: RandomPostSlotItem, e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)
      return
    e.preventDefault()
    markNextVisitAsRandom()
    onClose?.()
    router.push(getPostUrl({ post }))
  }

  const gridColsClass = picks.length === 1
    ? 'grid-cols-1 max-w-sm mx-auto'
    : picks.length === 2
      ? 'grid-cols-1 md:grid-cols-2 max-w-2xl mx-auto'
      : 'grid-cols-1 md:grid-cols-3'

  const renderCard = (item: RandomPostSlotItem, idx: number) => {
    const locked = Boolean(lockedSlots[idx])
    const meta = getSlotMeta(item.slot)
    const SlotIcon = meta.icon
    const summary = stripInlineMarkdown(item.description) || item.excerpt || ''
    const postUrl = getPostUrl({ post: item })
    const relativeTime = format.relativeTime(new Date(item.createdAt), new Date(nowMs))

    return (
      <div
        key={`${spinSeq}-${item.id}-${idx}`}
        className={cn(
          'relative flex min-h-[296px] flex-col overflow-hidden rounded-2xl border bg-background transition-[border-color,transform,box-shadow] duration-200',
          locked
            ? 'border-primary/30 bg-card shadow-[var(--surface-shadow)] hover:-translate-y-0.5 hover:border-primary/70 hover:shadow-[var(--surface-shadow-scrolled)]'
            : 'border-border',
        )}
      >
        <div className="flex items-center justify-between border-b border-border/80 bg-card px-3.5 py-2.5 text-xs font-semibold">
          <span className="inline-flex items-center gap-1.5 text-foreground/90">
            <SlotIcon aria-hidden className={cn('size-3.5 shrink-0', meta.iconClass)} />
            <span>{t(meta.labelKey)}</span>
          </span>
          <span
            aria-hidden
            className={cn(
              'size-2 rounded-full transition-all duration-200',
              locked
                ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]'
                : 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]',
            )}
          />
        </div>

        <div className="relative flex flex-1 flex-col">
          {!locked
            ? (
                <div className="flex flex-1 flex-col justify-center px-3.5 py-4">
                  <div
                    className="relative h-[120px] overflow-hidden rounded-xl border border-border bg-card px-3"
                    style={{
                      maskImage: 'linear-gradient(to bottom, transparent, #000 24%, #000 76%, transparent)',
                      WebkitMaskImage: 'linear-gradient(to bottom, transparent, #000 24%, #000 76%, transparent)',
                    }}
                  >
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-x-2 top-1/2 h-10 -translate-y-1/2 rounded-lg border border-primary/35 bg-(--primary-soft)"
                    />
                    <div
                      ref={(el) => {
                        trackRefs.current[idx] = el
                      }}
                      className="flex flex-col will-change-transform"
                    >
                      <div className="h-10 shrink-0" aria-hidden />
                      {(reelStrips[idx] ?? [item.title]).map((title, rIdx) => (
                        <div
                          key={`${rIdx}-${title}`}
                          className="flex h-10 shrink-0 items-center truncate text-[13px] font-semibold text-foreground/90"
                        >
                          <span className="truncate">{title}</span>
                        </div>
                      ))}
                      <div className="h-10 shrink-0" aria-hidden />
                    </div>
                  </div>
                </div>
              )
            : (
                <Link
                  href={postUrl}
                  onClick={e => handleNavigatePost(item, e)}
                  className="group flex flex-1 flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <div className="relative aspect-[16/9] w-full shrink-0 overflow-hidden bg-muted">
                    {item.cover
                      ? (
                          <SafeImage
                            src={item.cover}
                            alt=""
                            fill
                            quality={60}
                            sizes="(max-width: 768px) calc(100vw - 48px), 260px"
                            className="object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
                          />
                        )
                      : <FallbackCover id={item.id} />}
                  </div>

                  <div className="flex flex-1 flex-col p-3.5">
                    <div className="mb-1 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                      <span className="truncate">{item.category?.name || commonT('uncategorized')}</span>
                      <span aria-hidden>·</span>
                      <span className="shrink-0">{relativeTime}</span>
                    </div>

                    <h3 className="pangu-autospace mb-1.5 line-clamp-2 text-[15px] leading-snug font-bold text-card-foreground transition-colors group-hover:text-primary">
                      {item.title}
                    </h3>

                    {summary && (
                      <p className="pangu-autospace mb-3 line-clamp-2 text-xs leading-relaxed text-(--post-summary-fg)">
                        {summary}
                      </p>
                    )}

                    <div className="mt-auto flex items-center justify-between border-t border-dashed border-border pt-2.5 text-xs text-muted-foreground tabular-nums">
                      <span className="inline-flex items-center gap-1.5">
                        <span>{t('read_minutes', { minutes: item.readMinutes })}</span>
                        <span aria-hidden>·</span>
                        <span className="inline-flex items-center gap-1">
                          <EyeIcon aria-hidden className="size-3.5" />
                          {item.viewCount}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-0.5 font-semibold text-primary">
                        {t('read_now')}
                        <ArrowRightIcon aria-hidden className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
                      </span>
                    </div>
                  </div>
                </Link>
              )}
        </div>
      </div>
    )
  }

  const bodyContent = loading && picks.length === 0
    ? (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          {[0, 1, 2].map(n => (
            <div key={n} className="flex min-h-[296px] flex-col overflow-hidden rounded-2xl border border-border bg-card">
              <div className="flex items-center justify-between border-b border-border/80 px-3.5 py-2.5">
                <div className="h-4 w-16 animate-pulse rounded bg-muted" />
                <div className="size-2 rounded-full bg-amber-400/70" />
              </div>
              <div className="flex flex-1 items-center justify-center p-4">
                <div className="h-[120px] w-full animate-pulse rounded-xl bg-muted/70" />
              </div>
            </div>
          ))}
        </div>
      )
    : picks.length === 0
      ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-2 text-center">
            <DicesIcon aria-hidden className="size-9 text-muted-foreground/50" />
            <p className="text-sm font-medium text-foreground/80">{t('empty_title')}</p>
            <p className="text-xs text-muted-foreground">{t('empty_desc')}</p>
          </div>
        )
      : (
          <div className={cn('grid gap-3.5', gridColsClass)}>
            {picks.map((item, idx) => renderCard(item, idx))}
          </div>
        )

  if (variant === 'dialog') {
    return (
      <div className="flex max-h-[min(86dvh,760px)] flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <SectionTitle as="h2" className="text-base md:text-lg">
            {t('slot_heading')}
          </SectionTitle>
          {onClose && (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={commonT('close')}
              onClick={onClose}
              className="size-8 rounded-lg"
            >
              <XIcon className="size-4" />
            </Button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {bodyContent}
        </div>

        <div className="flex items-center justify-end border-t border-border bg-muted/60 px-5 py-3">
          <Button
            type="button"
            size="sm"
            disabled={loading}
            onClick={() => void startSpin(mode)}
          >
            <DicesIcon aria-hidden className={cn('size-4', isSpinning && 'animate-spin')} />
            <span>{t('spin_again')}</span>
          </Button>
        </div>
      </div>
    )
  }

  const modeOptions: { value: RandomPostSlotMode, label: string }[] = [
    { value: 'all', label: t('filter_all') },
    { value: 'vintage', label: t('filter_vintage') },
    { value: 'popular', label: t('filter_popular') },
  ]

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <SectionTitle as="h1" className="text-xl md:text-2xl">
          {t('slot_heading')}
        </SectionTitle>
        <Button
          type="button"
          size="sm"
          disabled={loading}
          onClick={() => void startSpin(mode)}
        >
          <DicesIcon aria-hidden className={cn('size-4', isSpinning && 'animate-spin')} />
          <span>{t('spin_again')}</span>
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-1" role="group" aria-label={t('filter_label')}>
        {modeOptions.map(opt => (
          <button
            key={opt.value}
            type="button"
            onClick={() => handleModeChange(opt.value)}
            className={cn(
              'h-8 cursor-pointer rounded-full px-3.5 text-xs font-medium transition-colors',
              mode === opt.value
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'surface-card bg-card text-muted-foreground hover:text-foreground',
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="surface-card rounded-2xl bg-card p-4 md:p-5">
        {bodyContent}
      </div>
    </div>
  )
}

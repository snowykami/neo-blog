'use client'

import type { MusicTtmlVariant } from '@/api/music'
import type { LyricSourceKind } from '@/lib/lyrics/resolve'
import type { LyricSource, ResolvedLyrics } from '@/lib/lyrics/types'
import { ChevronDownIcon, LoaderCircleIcon, PinIcon, RotateCwIcon, SparklesIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { toast } from 'sonner'
import { fetchTtmlVariants } from '@/api/music'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useAuth } from '@/contexts/auth-context'
import { reloadAnnotations, useLyricAnnotations } from '@/contexts/lyric-annotations'
import { reloadMotion, useLyricMotionGenerating } from '@/contexts/lyric-motion'
import { setLyricSitePin, useLyricSitePin, useLyricSitePinTtmlFile } from '@/contexts/lyric-settings'
import { useLyricSingersGenerating } from '@/contexts/lyric-singers'
import { useMusic } from '@/contexts/music-context'
import { reloadSongTtmlSource, setSongLyricVersion } from '@/contexts/song-lyrics'
import { cn } from '@/lib/utils'
import { isAdmin } from '@/utils/common/permission'
import { LyricSourceIcon } from './lyric-source-icons'

const SOURCE_KEYS: Record<Exclude<LyricSource, 'none'>, string> = {
  'ncm-yrc': 'lyric_source_ncm',
  'ncm-lrc': 'lyric_source_ncm',
  'qq-qrc': 'lyric_source_qq',
  'qq-lrc': 'lyric_source_qq',
  'kugou-krc': 'lyric_source_kugou',
  'kugou-lrc': 'lyric_source_kugou',
  'ttml-amll': 'lyric_source_amll',
  'ttml-custom': 'lyric_source_custom',
}

/** 歌词来源的名称：自定义 TTML 源有名称时用它，否则为来源的通用名称（t 为 MusicPage 命名空间）；没有歌词时为 null */
export function lyricSourceLabel(lyrics: Pick<ResolvedLyrics, 'source' | 'sourceName'>, t: (key: string) => string): string | null {
  if (lyrics.source === 'none')
    return null
  return lyrics.sourceName || t(SOURCE_KEYS[lyrics.source])
}

const AUTO = 'auto'
const VARIANT_PREFIX = 'ttml-variant:'

interface PendingPinTarget {
  kind: LyricSourceKind | null
  ttmlFile?: string | null
}

/**
 * 歌词来源标签：来源的标志 + 「来源 · 逐字 / 逐行 · 翻译 · 音译」（功能与 StarryPlayer 播放页的歌词标签一致，外观为我们自己的单色标志样式）。
 * 只有管理员看得到（spec 7.2n）：读者不选歌词，一律显示全站版本（管理员为这首歌选定的来源，没有选定时按质量自动选择）。
 * 点击打开菜单：有多个来源时可切换，选择某个来源即设为这首歌的全站默认来源（选「自动」改为按等级选择）；
 * 若 AMLL TTML DB 中存在同一首歌的多份投稿副本，按需加载并展示副本列表，支持固定具体副本；
 * 并始终可以「重新获取歌词」（重新从所有来源获取，获取失败或歌词不对时使用）；
 * 更高等级的来源仍在请求中时显示加载图标；叠加了 AI 歌词标注时在最前面显示 AI 标志，正在生成时标志呼吸闪烁。
 * 设为全站默认后后端立即按它重新选出全站歌词版本并生成歌词特效；当前的特效在后台手动编辑过时先确认（切换后不再显示，切换回来时恢复）
 */
export function LyricSourceBadge({ className }: { className?: string }) {
  const t = useTranslations('MusicPage')
  const { lyrics, lyricStatus, lyricCandidates, lyricKind, lyricSourcesPending, refreshLyrics, lyricAnnotated, lyricAnnotationsGenerating, lyricAiTranslated, lyricTranslationsGenerating, lyricAiRomanized, lyricPronunciationsGenerating, currentTrack } = useMusic()
  const { user } = useAuth()
  const admin = !!user && isAdmin({ user })
  const trackId = currentTrack?.id ?? 0
  const sitePin = useLyricSitePin(trackId > 0 ? trackId : null)
  const sitePinTtmlFile = useLyricSitePinTtmlFile(trackId > 0 ? trackId : null)
  const annotationsEdited = useLyricAnnotations(trackId > 0 ? trackId : null)?.edited ?? false
  const lyricSource = lyrics.source !== 'none' ? lyrics.source : null
  const lyricSingersGenerating = useLyricSingersGenerating(trackId > 0 ? trackId : null, lyricSource)
  const lyricMotionGenerating = useLyricMotionGenerating(trackId > 0 ? trackId : null, lyricSource)
  // 等待确认的全站来源切换（当前特效手动编辑过）
  const [confirmTarget, setConfirmTarget] = useState<PendingPinTarget | null>(null)
  const [saving, setSaving] = useState(false)
  const [variants, setVariants] = useState<MusicTtmlVariant[]>([])
  const [variantsLoading, setVariantsLoading] = useState(false)

  if (!admin || lyricStatus === 'loading')
    return null

  // 切歌时按 track.id 重挂载。每次展开重新获取，包含稍后匹配到的 QQ 投稿。
  const loadVariants = () => {
    if (trackId <= 0 || variantsLoading)
      return
    setVariantsLoading(true)
    fetchTtmlVariants(trackId)
      .then(res => setVariants(res.variants ?? []))
      .catch(() => setVariants([]))
      .finally(() => setVariantsLoading(false))
  }

  const saveSitePin = (target: PendingPinTarget) => {
    const nextFile = target.kind === 'ttml' ? (target.ttmlFile ?? null) : null
    // 设为全站默认：后端返回重新选出的全站版本，按新版本重新取歌词特效；同步重新拉取 TTML 正文，避免本地设置缺失时沿用旧副本
    setSaving(true)
    setLyricSitePin(trackId, target.kind, nextFile)
      .then((version) => {
        reloadSongTtmlSource(trackId)
        setSongLyricVersion(trackId, version)
        reloadAnnotations(trackId)
        reloadMotion(trackId)
        toast.success(t(target.kind ? 'lyric_site_pin_saved' : 'lyric_site_pin_cleared'))
      })
      .catch(() => toast.error(t('lyric_site_pin_failed')))
      .finally(() => setSaving(false))
  }

  const selected = sitePin === 'ttml' && sitePinTtmlFile
    ? `${VARIANT_PREFIX}${sitePinTtmlFile}`
    : (sitePin ?? AUTO)

  const selectSource = (value: string) => {
    const target: PendingPinTarget = value === AUTO
      ? { kind: null, ttmlFile: null }
      : value.startsWith(VARIANT_PREFIX)
        ? { kind: 'ttml', ttmlFile: value.slice(VARIANT_PREFIX.length) }
        : { kind: value as LyricSourceKind, ttmlFile: null }
    if (annotationsEdited && value !== selected) {
      setConfirmTarget(target)
      return
    }
    saveSitePin(target)
  }

  const describe = (target: ResolvedLyrics) => {
    if (target.source === 'none' || target.lines.length === 0)
      return t(target.instrumental ? 'lyric_badge_instrumental' : 'lyric_badge_none')
    return [
      lyricSourceLabel(target, t),
      t(target.wordTimed ? 'lyric_badge_word' : 'lyric_badge_line'),
      (target.source === lyrics.source && (lyricAiTranslated || lyricTranslationsGenerating))
        ? t('lyric_badge_ai_translation')
        : target.lines.some(line => line.translation || line.secondaryTranslation) && t('lyric_badge_translation'),
      (target.source === lyrics.source && (lyricAiRomanized || lyricPronunciationsGenerating))
        ? t('lyric_badge_ai_romanization')
        : target.lines.some(line => line.romanization) && t('lyric_badge_romanization'),
    ].filter(Boolean).join(' · ')
  }

  const describeVariant = (variant: MusicTtmlVariant) => {
    const s = variant.summary
    if (!s)
      return variant.platform.toUpperCase()
    return [
      t('lyric_amll_variant_lines', { count: s.lines }),
      s.agents > 1
        ? t('lyric_amll_variant_multi_agents', { count: s.agents })
        : t('lyric_amll_variant_solo'),
      s.hasTranslation && t('lyric_badge_translation'),
      s.hasRomanization && t('lyric_badge_romanization'),
      s.hasBg && t('lyric_amll_variant_bg'),
    ].filter(Boolean).join(' · ')
  }

  const showVariants = variants.length > 1 || sitePinTtmlFile != null
  const switchable = lyricCandidates.length > 1 || sitePin != null || showVariants
  const pinned = sitePin != null
  const aiActive = lyricAnnotated
    || lyricAnnotationsGenerating
    || lyricMotionGenerating
    || lyricSingersGenerating
    || lyricAiTranslated
    || lyricTranslationsGenerating
    || lyricAiRomanized
    || lyricPronunciationsGenerating
  const aiGenerating = lyricAnnotationsGenerating || lyricMotionGenerating || lyricSingersGenerating || lyricTranslationsGenerating || lyricPronunciationsGenerating
  const aiLabel = [
    (lyricAnnotated || lyricAnnotationsGenerating) && t(lyricAnnotationsGenerating ? 'lyric_badge_ai_generating' : 'lyric_badge_ai_effects'),
    lyricSingersGenerating && t('lyric_badge_ai_singers'),
    (lyricAiTranslated || lyricTranslationsGenerating) && t('lyric_badge_ai_translation'),
    (lyricAiRomanized || lyricPronunciationsGenerating) && t('lyric_badge_ai_romanization'),
  ].filter(Boolean).join(' · ')
  const badgeText = describe(lyrics)
  const badge = (
    <span className="inline-flex h-[1.125rem] max-w-full min-w-0 items-center gap-1 rounded-full bg-white/10 px-1.5 text-[10px] leading-none font-medium whitespace-nowrap text-white/70 transition-colors hover:bg-white/15 hover:text-white/90">
      {/* AI 能力统一收敛为单个标志（特效 / 翻译 / 读音任一启用即显示，任一生成中呼吸闪烁） */}
      {aiActive && (
        <span title={aiLabel} className="inline-flex shrink-0">
          <SparklesIcon aria-hidden className={cn('size-3', aiGenerating && 'motion-safe:animate-pulse')} />
          <span className="sr-only">{aiLabel}</span>
        </span>
      )}
      {/* 来源标志：网易云、QQ 音乐、AMLL 等各自的标志，统一为与文字相同的单色 */}
      <LyricSourceIcon source={lyrics.lines.length > 0 ? lyrics.source : 'none'} className="size-3 shrink-0" />
      <span className="sr-only">{t('lyric_badge_label')}</span>
      <span className="min-w-0 truncate">{badgeText}</span>
      {pinned && <PinIcon aria-label={t('lyric_badge_site_pinned')} className="size-2.5 shrink-0" />}
      {lyricSourcesPending && <LoaderCircleIcon aria-label={t('lyric_badge_upgrading')} className="size-2.5 shrink-0 motion-safe:animate-spin" />}
      <ChevronDownIcon aria-hidden className="-mr-0.5 size-2.5 shrink-0" />
    </span>
  )

  return (
    <>
      <DropdownMenu modal={false} onOpenChange={open => open && loadVariants()}>
        <DropdownMenuTrigger
          disabled={saving}
          title={`${t(switchable ? 'lyric_badge_switch_site' : 'lyric_badge_label')} · ${badgeText}`}
          // className 加在外层：页面用它控制标签在网格中的位置（移动端居中）
          className={cn('inline-flex max-w-full min-w-0 rounded-full focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none', className)}
        >
          {badge}
        </DropdownMenuTrigger>
        {/* 播放器页固定为深色界面；下拉菜单渲染在 body 下，单独加 dark。层级高于悬浮播放器的弹层（z-1000） */}
        <DropdownMenuContent align="start" className="dark z-1001 min-w-60 border-white/10 bg-neutral-900/95 text-white backdrop-blur-xl">
          {(switchable || variantsLoading) && (
            <>
              <DropdownMenuLabel className="grid text-xs text-white/60">
                {t('lyric_badge_switch_site')}
                <span className="text-[11px] font-normal text-white/40">{t('lyric_badge_switch_site_hint')}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator className="bg-white/10" />
              <DropdownMenuRadioGroup value={selected} onValueChange={selectSource}>
                <DropdownMenuRadioItem value={AUTO} className="text-xs">
                  <span className="grid">
                    {t('lyric_badge_auto')}
                    {lyricKind && selected === AUTO && <span className="text-[11px] text-white/50">{describe(lyrics)}</span>}
                  </span>
                </DropdownMenuRadioItem>
                {lyricCandidates.map(candidate => (
                  <DropdownMenuRadioItem key={candidate.kind} value={candidate.kind} className="gap-2 text-xs">
                    <LyricSourceIcon source={candidate.lyrics.source} className="size-3.5 shrink-0 text-white/80" />
                    {describe(candidate.lyrics)}
                  </DropdownMenuRadioItem>
                ))}
                {showVariants && (
                  <>
                    <DropdownMenuSeparator className="bg-white/10" />
                    <DropdownMenuLabel className="py-1 text-[11px] font-normal text-white/45">
                      {t('lyric_amll_variants_title')}
                    </DropdownMenuLabel>
                    {variants.map(variant => (
                      <DropdownMenuRadioItem
                        key={variant.file}
                        value={`${VARIANT_PREFIX}${variant.file}`}
                        className="items-start gap-2 text-xs"
                      >
                        <LyricSourceIcon source="ttml-amll" className="mt-0.5 size-3.5 shrink-0 text-white/80" />
                        <span className="grid min-w-0">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate font-medium">
                              {variant.author ? `@${variant.author}` : t('lyric_amll_variant_unknown_author')}
                            </span>
                            {variant.isDefault && (
                              <span className="rounded bg-white/10 px-1 py-0.5 text-[10px] leading-none text-white/60">
                                {t('lyric_amll_variant_default')}
                              </span>
                            )}
                          </span>
                          <span className="truncate text-[11px] text-white/50">{describeVariant(variant)}</span>
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </>
                )}
              </DropdownMenuRadioGroup>
              {variantsLoading && (
                <div className="flex items-center gap-2 px-2 py-1.5 text-[11px] text-white/45">
                  <LoaderCircleIcon aria-hidden className="size-3 motion-safe:animate-spin" />
                  {t('lyric_amll_variants_loading')}
                </div>
              )}
              <DropdownMenuSeparator className="bg-white/10" />
            </>
          )}
          {/* 重新从所有来源获取（获取失败或歌词不对时）；获取期间显示加载并暂时不可点 */}
          <DropdownMenuItem
            disabled={lyricSourcesPending}
            onSelect={refreshLyrics}
            className="gap-2 text-xs"
          >
            <RotateCwIcon aria-hidden className={cn('size-3.5 shrink-0 text-white/80', lyricSourcesPending && 'motion-safe:animate-spin')} />
            <span className="grid">
              {t('lyric_refresh')}
              <span className="text-[11px] text-white/50">{t('lyric_refresh_hint')}</span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmTarget != null}
        onOpenChange={open => !open && setConfirmTarget(null)}
        title={t('lyric_site_switch_edited_title')}
        description={t('lyric_site_switch_edited_description')}
        confirmLabel={t('lyric_site_switch_confirm')}
        confirmVariant="destructive"
        onConfirm={() => {
          if (confirmTarget != null)
            saveSitePin(confirmTarget)
          setConfirmTarget(null)
        }}
      />
    </>
  )
}

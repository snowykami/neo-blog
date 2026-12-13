'use client'

import type { TocHeading } from '@/models/toc'
import type { ContentTranslationTargetType } from '@/models/translation'
import type { ContentReferenceLink } from '@/utils/server/content-links'
import { AlertTriangleIcon, LanguagesIcon, Loader2Icon, RefreshCwIcon, RotateCcwIcon } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { renderSafeContentAction } from '@/actions/render-content'
import { getPublicOriginalContent, triggerPublicContentTranslation } from '@/api/translation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/contexts/auth-context'
import { useSiteInfo } from '@/contexts/site-info-context'
import { cn } from '@/lib/utils'
import { formatTranslationLangName, localeToTranslationLang } from '@/models/translation'
import { calculateReadingTime, countWords } from '@/utils/common/post'
import { useContentTranslationState } from './content-translation-context'

export interface InitialTranslationMeta {
  targetLang: string
  sourceLang: string
  isManual: boolean
  isStale: boolean
}

interface ContentTranslationBarProps {
  targetType: ContentTranslationTargetType
  targetId: number
  sourceLanguage?: string
  initialTranslation?: InitialTranslationMeta | null
  className?: string
}

interface TranslationDocSnapshot {
  title: string
  description: string
  html: string
  headings: TocHeading[]
  links?: ContentReferenceLink[]
  words: number
  minutes: number
  labelNames?: Record<string, string>
  categoryName?: string
}

export function syncDocumentTitle(prevTitle: string, nextTitle: string, siteName?: string) {
  if (typeof document === 'undefined' || !nextTitle)
    return
  if (prevTitle && document.title.startsWith(prevTitle)) {
    document.title = nextTitle + document.title.slice(prevTitle.length)
    return
  }
  document.title = siteName ? `${nextTitle} - ${siteName}` : nextTitle
}

/**
 * 文章 / 独立页面前台翻译状态栏与按需切换器：
 * - 切回原文或按需翻译拿到的 HTML 均通过服务端 Server Action（renderSafeContentAction）完成 XSS 净化、代码高亮与目录提取；
 * - 全部状态通过 ContentTranslationStateProvider 声明式同步到标题、摘要、正文、目录、版权卡片、阅读灵动岛、分享弹窗、字数统计与组件岛；
 * - 兼容 Next.js <Activity> 隐藏/恢复与 PostHeavySubtree LRU 重建：隐藏时取消在途请求提交并复位 busy，恢复时自动重新同步 document.title。
 */
export function ContentTranslationBar({
  targetType,
  targetId,
  sourceLanguage,
  initialTranslation = null,
  className,
}: ContentTranslationBarProps) {
  const t = useTranslations('Translation')
  const codeBlockT = useTranslations('CodeBlock')
  const locale = useLocale()
  const { user } = useAuth()
  const { siteInfo } = useSiteInfo()
  const translationCtx = useContentTranslationState()
  const targetLang = localeToTranslationLang(locale)

  const [activeMeta, setActiveMeta] = useState<InitialTranslationMeta | null>(initialTranslation)
  const [showingTranslated, setShowingTranslated] = useState<boolean>(Boolean(initialTranslation))
  const [busyAction, setBusyAction] = useState<'refresh' | 'original' | 'translate' | null>(null)
  const busy = busyAction !== null

  const originalRef = useRef<TranslationDocSnapshot | null>(null)
  const translatedRef = useRef<TranslationDocSnapshot | null>(null)
  const inFlightRef = useRef(false)
  const requestIdRef = useRef(0)
  const lastTitleRef = useRef(translationCtx?.initial.title ?? '')

  // 服务端刷新（router.refresh）或路由参数/翻译元信息变化时，与 Provider 精确对齐复位本地状态与快照缓存
  const resetKey = [
    targetType,
    targetId,
    targetLang,
    initialTranslation?.targetLang ?? '',
    initialTranslation?.isManual ? '1' : '0',
    initialTranslation?.isStale ? '1' : '0',
    translationCtx?.initialVersion ?? 0,
  ].join('|')
  const [trackedResetKey, setTrackedResetKey] = useState(resetKey)
  if (trackedResetKey !== resetKey) {
    setTrackedResetKey(resetKey)
    setActiveMeta(initialTranslation)
    setShowingTranslated(Boolean(initialTranslation))
    setBusyAction(null)
  }

  const lastResetKeyRef = useRef(resetKey)
  const resetTranslationState = translationCtx?.resetTranslationState
  useEffect(() => {
    // 仅在 resetKey 真正变化时清理缓存快照并同步清空 Provider 覆盖态；
    // React 19 <Activity> 恢复可见时会重跑 effect 但 resetKey 不变，严禁在此误清缓存快照
    if (lastResetKeyRef.current === resetKey)
      return
    lastResetKeyRef.current = resetKey
    originalRef.current = null
    translatedRef.current = null
    inFlightRef.current = false
    requestIdRef.current += 1
    resetTranslationState?.()
  }, [resetKey, resetTranslationState])

  // <Activity> 隐藏或组件卸载时失效所有在途请求、复位 busy，并将 lastTitleRef 归位为首屏标题（便于返回本页时重同步 document.title）
  const initialTitle = translationCtx?.initial.title ?? ''
  useEffect(() => {
    return () => {
      requestIdRef.current += 1
      inFlightRef.current = false
      setBusyAction(null)
      lastTitleRef.current = initialTitle
    }
  }, [initialTitle])

  // 客户端切换译文/原文、router.refresh 回到首屏态，以及从 <Activity> 缓存返回本页时，自动同步浏览器标签页标题
  const activeTitle = translationCtx?.state?.title
  useEffect(() => {
    const desiredTitle = activeTitle || initialTitle
    if (!desiredTitle)
      return
    if (activeTitle || lastTitleRef.current !== desiredTitle) {
      syncDocumentTitle(lastTitleRef.current || initialTitle, desiredTitle, siteInfo.metadata?.name)
      lastTitleRef.current = desiredTitle
    }
  }, [activeTitle, initialTitle, siteInfo.metadata?.name])

  const getCurrentSnapshot = useCallback((): TranslationDocSnapshot => {
    const base = translationCtx?.state ?? translationCtx?.initial
    return {
      title: base?.title ?? '',
      description: base?.description ?? '',
      html: base?.html ?? '',
      headings: base?.headings ?? [],
      links: base?.links,
      words: base?.words ?? 0,
      minutes: base?.minutes ?? 0,
      labelNames: base?.labelNames,
      categoryName: base?.categoryName,
    }
  }, [translationCtx?.initial, translationCtx?.state])

  const applySnapshot = useCallback((snap: TranslationDocSnapshot) => {
    translationCtx?.applyTranslationState({
      title: snap.title,
      description: snap.description,
      html: snap.html,
      headings: snap.headings,
      links: snap.links,
      words: snap.words,
      minutes: snap.minutes,
      labelNames: snap.labelNames,
      categoryName: snap.categoryName,
    })
  }, [translationCtx])

  const handleShowOriginal = useCallback(async () => {
    if (!showingTranslated || inFlightRef.current)
      return
    if (!translatedRef.current)
      translatedRef.current = getCurrentSnapshot()

    if (originalRef.current) {
      applySnapshot(originalRef.current)
      setShowingTranslated(false)
      return
    }

    inFlightRef.current = true
    const reqId = ++requestIdRef.current
    setBusyAction('original')
    try {
      const doc = await getPublicOriginalContent(targetType, targetId)
      if (!doc || reqId !== requestIdRef.current)
        return
      const rendered = await renderSafeContentAction(doc.content, codeBlockT('copy'))
      if (reqId !== requestIdRef.current)
        return
      const snap: TranslationDocSnapshot = {
        title: doc.title,
        description: doc.description,
        html: rendered.html,
        headings: rendered.headings,
        links: rendered.links,
        words: countWords(doc.content),
        minutes: calculateReadingTime(doc.content),
        labelNames: doc.labelNames,
        categoryName: doc.categoryName,
      }
      originalRef.current = snap
      applySnapshot(snap)
      setShowingTranslated(false)
    }
    catch {
      if (reqId === requestIdRef.current)
        toast.error(t('load_original_failed'))
    }
    finally {
      if (reqId === requestIdRef.current) {
        inFlightRef.current = false
        setBusyAction(null)
      }
    }
  }, [applySnapshot, codeBlockT, getCurrentSnapshot, showingTranslated, t, targetId, targetType])

  const handleShowTranslated = useCallback(async () => {
    if (showingTranslated || inFlightRef.current)
      return
    if (!originalRef.current)
      originalRef.current = getCurrentSnapshot()

    if (translatedRef.current && activeMeta) {
      applySnapshot(translatedRef.current)
      setShowingTranslated(true)
      return
    }

    inFlightRef.current = true
    const reqId = ++requestIdRef.current
    setBusyAction('translate')
    try {
      const res = await triggerPublicContentTranslation(targetType, targetId, targetLang)
      const data = res.data
      if (!data || reqId !== requestIdRef.current)
        return
      if (data.sameLanguage) {
        toast.info(t('same_language'))
        return
      }
      const baseOriginal = originalRef.current ?? getCurrentSnapshot()
      const rendered = data.content
        ? await renderSafeContentAction(data.content, codeBlockT('copy'))
        : { html: baseOriginal.html, headings: baseOriginal.headings, links: baseOriginal.links }
      if (reqId !== requestIdRef.current)
        return
      const snap: TranslationDocSnapshot = {
        title: data.title || baseOriginal.title,
        description: data.description || baseOriginal.description,
        html: rendered.html,
        headings: rendered.headings,
        links: rendered.links,
        words: data.content ? countWords(data.content) : baseOriginal.words,
        minutes: data.content ? calculateReadingTime(data.content) : baseOriginal.minutes,
        labelNames: data.labelNames ?? baseOriginal.labelNames,
        categoryName: data.categoryName || baseOriginal.categoryName,
      }
      translatedRef.current = snap
      setActiveMeta({
        targetLang: data.targetLang,
        sourceLang: data.sourceLang,
        isManual: data.isManual,
        isStale: data.isStale,
      })
      applySnapshot(snap)
      setShowingTranslated(true)
    }
    catch {
      if (reqId === requestIdRef.current)
        toast.error(t('translate_failed'))
    }
    finally {
      if (reqId === requestIdRef.current) {
        inFlightRef.current = false
        setBusyAction(null)
      }
    }
  }, [activeMeta, applySnapshot, codeBlockT, getCurrentSnapshot, showingTranslated, t, targetId, targetLang, targetType])

  const handleRefreshTranslation = useCallback(async () => {
    if (inFlightRef.current)
      return

    inFlightRef.current = true
    const reqId = ++requestIdRef.current
    setBusyAction('refresh')
    try {
      const res = await triggerPublicContentTranslation(targetType, targetId, targetLang)
      const data = res.data
      if (!data || reqId !== requestIdRef.current)
        return
      const fallbackSnap = originalRef.current ?? getCurrentSnapshot()
      const rendered = data.content
        ? await renderSafeContentAction(data.content, codeBlockT('copy'))
        : { html: fallbackSnap.html, headings: fallbackSnap.headings, links: fallbackSnap.links }
      if (reqId !== requestIdRef.current)
        return
      // 原文已改写为与当前目标语言相同的语种时，直接切回最新原文并清除过期旧译文状态
      if (data.sameLanguage) {
        const origSnap: TranslationDocSnapshot = {
          title: data.title || fallbackSnap.title,
          description: data.description,
          html: rendered.html,
          headings: rendered.headings,
          links: rendered.links,
          words: data.content ? countWords(data.content) : fallbackSnap.words,
          minutes: data.content ? calculateReadingTime(data.content) : fallbackSnap.minutes,
          labelNames: originalRef.current?.labelNames,
          categoryName: originalRef.current?.categoryName,
        }
        originalRef.current = origSnap
        translatedRef.current = null
        applySnapshot(origSnap)
        setActiveMeta(null)
        setShowingTranslated(false)
        toast.info(t('same_language'))
        return
      }
      const snap: TranslationDocSnapshot = {
        title: data.title || fallbackSnap.title,
        description: data.description,
        html: rendered.html,
        headings: rendered.headings,
        links: rendered.links,
        words: data.content ? countWords(data.content) : fallbackSnap.words,
        minutes: data.content ? calculateReadingTime(data.content) : fallbackSnap.minutes,
        labelNames: data.labelNames ?? originalRef.current?.labelNames,
        categoryName: data.categoryName || originalRef.current?.categoryName,
      }
      translatedRef.current = snap
      setActiveMeta({
        targetLang: data.targetLang,
        sourceLang: data.sourceLang,
        isManual: data.isManual,
        isStale: data.isStale,
      })
      applySnapshot(snap)
      setShowingTranslated(true)
      toast.success(t('update_translation_success'))
    }
    catch {
      if (reqId === requestIdRef.current)
        toast.error(t('translate_failed'))
    }
    finally {
      if (reqId === requestIdRef.current) {
        inFlightRef.current = false
        setBusyAction(null)
      }
    }
  }, [applySnapshot, codeBlockT, getCurrentSnapshot, t, targetId, targetLang, targetType])

  const isSameSourceLang = Boolean(sourceLanguage && sourceLanguage === targetLang)
  const canTrigger = Boolean(
    !isSameSourceLang
    && siteInfo.contentTranslationEnabled
    && (user || siteInfo.contentTranslationAllowAnonymous),
  )

  if (isSameSourceLang || (!activeMeta && !canTrigger))
    return null

  const langLabel = formatTranslationLangName(activeMeta?.targetLang ?? targetLang, locale)

  return (
    <div
      className={cn(
        'mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground',
        className,
      )}
    >
      <div role="status" aria-live="polite" className="flex min-w-0 flex-wrap items-center gap-2">
        <LanguagesIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
        {showingTranslated && activeMeta
          ? (
              <>
                <span>
                  {activeMeta.isManual
                    ? t('viewing_manual', { lang: langLabel })
                    : t('viewing_ai', { lang: langLabel })}
                </span>
                {activeMeta.isStale && (
                  <Badge variant="outline" className="gap-1 border-amber-500/40 text-[11px] text-amber-600 dark:text-amber-400">
                    <AlertTriangleIcon className="size-3" aria-hidden />
                    {t('stale_badge')}
                  </Badge>
                )}
              </>
            )
          : (
              <span>
                {activeMeta
                  ? t('viewing_original_with_cache', { lang: langLabel })
                  : t('translate_hint', { lang: langLabel })}
              </span>
            )}
      </div>

      <div className="flex items-center gap-1.5">
        {showingTranslated
          ? (
              <>
                {activeMeta?.isStale && !activeMeta.isManual && canTrigger && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-7 gap-1.5 px-2.5 text-xs"
                    disabled={busy}
                    onClick={handleRefreshTranslation}
                  >
                    {busyAction === 'refresh' ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden /> : <RefreshCwIcon className="size-3.5" aria-hidden />}
                    {t('update_translation')}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  disabled={busy}
                  onClick={handleShowOriginal}
                >
                  {busyAction === 'original' ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden /> : <RotateCcwIcon className="size-3.5" aria-hidden />}
                  {t('show_original')}
                </Button>
              </>
            )
          : (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={busy}
                onClick={handleShowTranslated}
              >
                {busyAction === 'translate' ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden /> : <LanguagesIcon className="size-3.5" aria-hidden />}
                {activeMeta ? t('show_translation', { lang: langLabel }) : t('translate_now', { lang: langLabel })}
              </Button>
            )}
      </div>
    </div>
  )
}

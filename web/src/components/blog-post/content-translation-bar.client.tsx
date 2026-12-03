'use client'

import type { ContentTranslationTargetType } from '@/models/translation'
import { AlertTriangleIcon, LanguagesIcon, Loader2Icon, RotateCcwIcon } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { renderSafeContentHtmlAction } from '@/actions/render-content'
import { getPublicOriginalContent, triggerPublicContentTranslation } from '@/api/translation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/contexts/auth-context'
import { useSiteInfo } from '@/contexts/site-info-context'
import { cn } from '@/lib/utils'
import { formatTranslationLangName, localeToTranslationLang } from '@/models/translation'
import { getVisibleElementById } from '@/utils/client/dom'

export interface InitialTranslationMeta {
  targetLang: string
  sourceLang: string
  isManual: boolean
  isStale: boolean
}

interface ContentTranslationBarProps {
  targetType: ContentTranslationTargetType
  targetId: number
  containerId: string
  titleId: string
  descriptionId?: string
  sourceLanguage?: string
  initialTranslation?: InitialTranslationMeta | null
  className?: string
}

interface DomSnapshot {
  title: string
  description: string
  html: string
}

/**
 * 文章 / 独立页面前台翻译状态栏与按需切换器：
 * - 全部 DOM 查找使用 getVisibleElementById，兼容 Next.js <Activity> 多隐藏文章实例；
 * - 切回原文或按需翻译拿到的 HTML 均通过服务端 Server Action（renderContentHtml）完成 XSS 净化与代码高亮/公式增强后再写入。
 */
export function ContentTranslationBar({
  targetType,
  targetId,
  containerId,
  titleId,
  descriptionId,
  sourceLanguage,
  initialTranslation = null,
  className,
}: ContentTranslationBarProps) {
  const t = useTranslations('Translation')
  const codeBlockT = useTranslations('CodeBlock')
  const locale = useLocale()
  const { user } = useAuth()
  const { siteInfo } = useSiteInfo()
  const targetLang = localeToTranslationLang(locale)

  const [activeMeta, setActiveMeta] = useState<InitialTranslationMeta | null>(initialTranslation)
  const [showingTranslated, setShowingTranslated] = useState<boolean>(Boolean(initialTranslation))
  const [busy, setBusy] = useState(false)

  const originalRef = useRef<DomSnapshot | null>(null)
  const translatedRef = useRef<DomSnapshot | null>(null)

  const applySnapshot = useCallback((snap: DomSnapshot) => {
    const titleEl = getVisibleElementById(titleId)
    if (titleEl && snap.title)
      titleEl.textContent = snap.title
    if (descriptionId) {
      const descEl = getVisibleElementById(descriptionId)
      if (descEl)
        descEl.textContent = snap.description
    }
    const contentEl = getVisibleElementById(containerId)
    if (contentEl)
      contentEl.innerHTML = snap.html
  }, [containerId, descriptionId, titleId])

  const captureCurrent = useCallback((): DomSnapshot => {
    const titleEl = getVisibleElementById(titleId)
    const descEl = descriptionId ? getVisibleElementById(descriptionId) : null
    const contentEl = getVisibleElementById(containerId)
    return {
      title: titleEl?.textContent ?? '',
      description: descEl?.textContent ?? '',
      html: contentEl?.innerHTML ?? '',
    }
  }, [containerId, descriptionId, titleId])

  const handleShowOriginal = useCallback(async () => {
    if (!showingTranslated)
      return
    if (!translatedRef.current)
      translatedRef.current = captureCurrent()

    if (originalRef.current) {
      applySnapshot(originalRef.current)
      setShowingTranslated(false)
      return
    }

    setBusy(true)
    try {
      const doc = await getPublicOriginalContent(targetType, targetId)
      if (!doc)
        return
      const safeHtml = await renderSafeContentHtmlAction(doc.content, codeBlockT('copy'))
      const snap: DomSnapshot = {
        title: doc.title,
        description: doc.description,
        html: safeHtml,
      }
      originalRef.current = snap
      applySnapshot(snap)
      setShowingTranslated(false)
    }
    catch {
      toast.error(t('load_original_failed'))
    }
    finally {
      setBusy(false)
    }
  }, [applySnapshot, captureCurrent, codeBlockT, showingTranslated, t, targetId, targetType])

  const handleShowTranslated = useCallback(async () => {
    if (showingTranslated)
      return
    if (!originalRef.current)
      originalRef.current = captureCurrent()

    if (translatedRef.current && activeMeta) {
      applySnapshot(translatedRef.current)
      setShowingTranslated(true)
      return
    }

    setBusy(true)
    try {
      const res = await triggerPublicContentTranslation(targetType, targetId, targetLang)
      const data = res.data
      if (!data)
        return
      if (data.sameLanguage) {
        toast.info(t('same_language'))
        return
      }
      const safeHtml = data.content
        ? await renderSafeContentHtmlAction(data.content, codeBlockT('copy'))
        : originalRef.current.html
      const snap: DomSnapshot = {
        title: data.title || originalRef.current.title,
        description: data.description || originalRef.current.description,
        html: safeHtml,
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
      toast.error(t('translate_failed'))
    }
    finally {
      setBusy(false)
    }
  }, [activeMeta, applySnapshot, captureCurrent, codeBlockT, showingTranslated, t, targetId, targetLang, targetType])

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
      <div className="flex min-w-0 flex-wrap items-center gap-2">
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
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={busy}
                onClick={handleShowOriginal}
              >
                {busy ? <Loader2Icon className="size-3.5 animate-spin" /> : <RotateCcwIcon className="size-3.5" />}
                {t('show_original')}
              </Button>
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
                {busy ? <Loader2Icon className="size-3.5 animate-spin" /> : <LanguagesIcon className="size-3.5" />}
                {activeMeta ? t('show_translation', { lang: langLabel }) : t('translate_now', { lang: langLabel })}
              </Button>
            )}
      </div>
    </div>
  )
}

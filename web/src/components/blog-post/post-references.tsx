'use client'

import type { ContentReferenceLink } from '@/utils/server/content-links'
import { ArrowUpRightIcon, ChevronDownIcon, ChevronUpIcon, CornerLeftUpIcon, Link2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { COMPONENT_FALLBACK_ATTR } from '@/components/content-components/constants'
import { Button } from '@/components/ui/button'
import { Link } from '@/i18n/navigation'
import { cn } from '@/lib/utils'
import { getVisibleElementById } from '@/utils/client/dom'
import { useContentTranslationState } from './content-translation-context'

const COLLAPSE_THRESHOLD = 4
const HIGHLIGHT_CLASSES = ['bg-primary/20', 'rounded', 'px-0.5', 'transition-colors', 'duration-500']

function isElementRendered(el: HTMLElement | null): el is HTMLElement {
  if (!el)
    return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 || rect.height > 0
}

/**
 * 文章底部「文中提及的链接」参考区块（位于正文末尾、版权卡片上方）：
 * - 随 AI 译文/原文切换同步更新链接标题与列表
 * - 链接数 <= 4 时全部展开；超过 4 条时默认展示前 4 条并支持展开/收起
 * - 支持一键定位回该链接在正文中首次出现的位置（或对应自定义组件块）并短暂高亮
 */
export function PostReferences({
  links,
  containerId = 'blog-content',
  className,
}: {
  links: ContentReferenceLink[]
  containerId?: string
  className?: string
}) {
  const t = useTranslations('PostReferences')
  const listId = useId()
  const activeLinks = useContentTranslationState()?.state?.links ?? links
  const [expanded, setExpanded] = useState(false)
  const highlightTimerRef = useRef<number | null>(null)
  const highlightedRef = useRef<{ el: HTMLElement, classes: string[] } | null>(null)

  const clearHighlight = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
    if (highlightedRef.current) {
      highlightedRef.current.el.classList.remove(...highlightedRef.current.classes)
      highlightedRef.current = null
    }
  }, [])

  useEffect(() => clearHighlight, [clearHighlight])

  const locateInArticle = useCallback((href: string) => {
    const container = getVisibleElementById(containerId)
    if (!container)
      return
    const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href]'))
    const visibleAnchor = anchors.find(
      a => (a.getAttribute('href') || '').trim() === href
        && !a.closest(`[${COMPONENT_FALLBACK_ATTR}]`)
        && isElementRendered(a),
    )

    let target: HTMLElement | null = visibleAnchor ?? null
    // 若链接来源于已水合的自定义组件（如 postRef / githubRepo / neteaseSong），向上解析到可见的组件容器
    if (!target) {
      const fallbackAnchor = anchors.find(a => (a.getAttribute('href') || '').trim() === href)
      const componentHost = fallbackAnchor?.closest<HTMLElement>('[data-component]') ?? null
      if (isElementRendered(componentHost))
        target = componentHost
    }
    if (!target)
      return

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })

    clearHighlight()
    // 只记录目标元素原本不存在的类名，清理时绝不剥离元素既有的样式（如卡片上的 transition-colors / rounded）
    const addedClasses = HIGHLIGHT_CLASSES.filter(cls => !target.classList.contains(cls))
    if (addedClasses.length > 0) {
      target.classList.add(...addedClasses)
      highlightedRef.current = { el: target, classes: addedClasses }
      highlightTimerRef.current = window.setTimeout(clearHighlight, 1800)
    }
  }, [clearHighlight, containerId])

  if (activeLinks.length === 0)
    return null

  const collapsible = activeLinks.length > COLLAPSE_THRESHOLD
  const visibleLinks = collapsible && !expanded ? activeLinks.slice(0, COLLAPSE_THRESHOLD) : activeLinks
  const hiddenCount = activeLinks.length - COLLAPSE_THRESHOLD

  return (
    <section
      id="post-references"
      aria-label={t('title')}
      className={cn('rounded-xl bg-foreground/[.03] px-4 py-3.5 sm:px-5 sm:py-4', className)}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground/85">
          <Link2Icon className="size-4 text-primary" aria-hidden />
          <span>{t('title')}</span>
          <span className="rounded-md bg-foreground/[.06] px-1.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
            {activeLinks.length}
          </span>
        </div>
      </div>

      <ol id={listId} className="mt-2.5 grid gap-1">
        {visibleLinks.map((item, index) => {
          const showSubHost = item.label.toLowerCase() !== item.hostDisplay.toLowerCase()
          const linkBody = (
            <>
              <span className="min-w-0 truncate text-sm font-medium text-foreground/85 transition-colors group-hover:text-primary">
                {item.label}
              </span>
              {showSubHost && (
                <span className="hidden min-w-0 truncate font-mono text-xs text-muted-foreground/80 sm:inline">
                  {item.hostDisplay}
                </span>
              )}
              {item.external && (
                <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground/65 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary" aria-hidden />
              )}
            </>
          )
          return (
            <li
              key={item.href}
              className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-foreground/[.035]"
            >
              <span className="w-5 shrink-0 text-right font-mono text-xs text-muted-foreground/70 tabular-nums">
                {index + 1}
                .
              </span>
              {item.external
                ? (
                    <a
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={item.href}
                      className="group flex min-w-0 flex-1 items-baseline gap-2"
                    >
                      {linkBody}
                    </a>
                  )
                : (
                    <Link
                      href={item.href}
                      title={item.href}
                      className="group flex min-w-0 flex-1 items-baseline gap-2"
                    >
                      {linkBody}
                    </Link>
                  )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-7 shrink-0 text-muted-foreground/70 hover:text-primary"
                aria-label={t('locate_in_article')}
                title={t('locate_in_article')}
                onClick={() => locateInArticle(item.href)}
              >
                <CornerLeftUpIcon className="size-3.5" aria-hidden />
              </Button>
            </li>
          )
        })}
      </ol>

      {collapsible && (
        <div className="mt-2 flex justify-center border-t border-border/40 pt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            aria-controls={listId}
            className="h-7 gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded(prev => !prev)}
          >
            {expanded
              ? (
                  <>
                    <ChevronUpIcon className="size-3.5" aria-hidden />
                    <span>{t('collapse')}</span>
                  </>
                )
              : (
                  <>
                    <ChevronDownIcon className="size-3.5" aria-hidden />
                    <span>{t('expand_more', { count: hiddenCount })}</span>
                  </>
                )}
          </Button>
        </div>
      )}
    </section>
  )
}

'use client'

import type { ContentTheme } from '@/lib/content-theme'
import type { Post } from '@/models/post'
import { useMemo } from 'react'
import { SafeImage } from '@/components/common/safe-image'
import { contentWebFonts } from '@/lib/content-theme'
import { AISummary } from './ai-summary'
import { ContentFontLinks } from './content-font-links'
import { ContentKatexStyles } from './content-katex-styles'
import { useContentTranslationState } from './content-translation-context'
import { PostMeta } from './post-meta'

/** 正文主标题槽位：首屏渲染服务端标题，客户端切换译文/原文时自动同步 */
export function TranslatedTitle({
  id,
  initialTitle,
  className,
}: {
  id: string
  initialTitle: string
  className?: string
}) {
  const title = useContentTranslationState()?.state?.title || initialTitle
  return <h1 id={id} className={className}>{title}</h1>
}

/** 封面图槽位：随译文切换同步更新无障碍 alt 文本 */
export function TranslatedCoverImage({
  src,
  initialAlt,
  fallbackAlt,
  sizes,
  decoding,
}: {
  src: string
  initialAlt: string
  fallbackAlt?: string
  sizes: string
  decoding?: 'sync' | 'async' | 'auto'
}) {
  const translatedTitle = useContentTranslationState()?.state?.title
  const alt = translatedTitle || initialAlt || fallbackAlt || ''
  return (
    <SafeImage
      src={src}
      alt={alt}
      fill
      quality={60}
      preload
      loading="eager"
      decoding={decoding}
      fetchPriority="high"
      sizes={sizes}
      className="object-cover"
    />
  )
}

/**
 * 摘要 / 描述槽位：
 * - AI 摘要沿用 AISummary 的行内 Markdown 解析，避免译文切换时丢失粗体/代码/链接/换行格式；
 * - 译文与原文在“有摘要/无摘要”不对称时自动显隐，不留空卡片也不丢失切换后出现的摘要。
 */
export function TranslatedDescription({
  id,
  initialDescription,
  byAi = false,
  aiLabel = '',
  className,
}: {
  id: string
  initialDescription: string
  byAi?: boolean
  aiLabel?: string
  className?: string
}) {
  const translationState = useContentTranslationState()?.state
  const description = translationState ? translationState.description : initialDescription
  if (!description)
    return null
  if (byAi)
    return <AISummary text={description} label={aiLabel} textId={id} className={className} />
  return <p id={id} className={className}>{description}</p>
}

/** 文章元信息槽位：客户端切换译文/原文时同步刷新分类与标签译名（slug 与链接保持不变） */
export function TranslatedPostMeta({
  post,
  showAuthor = false,
  showUpdated = false,
  className,
}: {
  post: Post
  showAuthor?: boolean
  showUpdated?: boolean
  className?: string
}) {
  const translationState = useContentTranslationState()?.state
  const effectivePost = useMemo<Post>(() => {
    if (!translationState)
      return post
    const nextLabels = translationState.labelNames && post.labels?.length
      ? post.labels.map(label => ({
          ...label,
          name: translationState.labelNames?.[String(label.id)] || label.name,
        }))
      : post.labels
    const nextCategory = translationState.categoryName && post.category
      ? { ...post.category, name: translationState.categoryName }
      : post.category
    if (nextLabels === post.labels && nextCategory === post.category)
      return post
    return {
      ...post,
      labels: nextLabels,
      category: nextCategory,
    }
  }, [post, translationState])

  return <PostMeta post={effectivePost} showAuthor={showAuthor} showUpdated={showUpdated} className={className} />
}

/**
 * 正文 HTML 槽位：读取 ContentTranslationStateProvider 中的当前语言 HTML。
 * 当 PostHeavySubtree 因 Next.js <Activity> 内存 LRU 驱逐并重新挂载时，仍恢复当前激活语言的译文/原文 HTML，
 * 避免正文回退为首屏语言导致与标题、目录、灵动岛错位。
 */
export function TranslatedContentBody({
  id,
  theme,
  className,
}: {
  id: string
  theme: ContentTheme
  className?: string
}) {
  const ctx = useContentTranslationState()
  const activeHtml = ctx?.state?.html
  const html = activeHtml ?? ctx?.initial.html ?? ''
  return (
    <>
      {/* 过期译文切回包含新公式/新字体的原文时，按需将对应样式表提升至 head 并自动去重 */}
      {activeHtml && (
        <>
          <ContentFontLinks fonts={contentWebFonts(theme, activeHtml)} />
          <ContentKatexStyles html={activeHtml} />
        </>
      )}
      <article
        id={id}
        className={className}
        data-content-theme={theme}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </>
  )
}

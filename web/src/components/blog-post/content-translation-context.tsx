'use client'

import type { ReactNode } from 'react'
import type { TocHeading } from '@/models/toc'
import type { ContentReferenceLink } from '@/utils/server/content-links'
import { createContext, useCallback, useContext, useMemo, useState } from 'react'

export interface ContentTranslationSnapshot {
  title: string
  description: string
  html: string
  headings: TocHeading[]
  links?: ContentReferenceLink[]
  words: number
  minutes: number
  labelNames?: Record<string, string>
  categoryName?: string
  /** 每次切换译文/原文递增，供目录、灵动岛、组件岛与正文增强组件重新绑定新 DOM */
  revision: number
}

interface ContentTranslationContextValue {
  /** 当前覆盖态；未发生客户端译文/原文切换时为 null（各组件直接使用服务端首屏 props） */
  state: ContentTranslationSnapshot | null
  /** 首屏服务端传下的初始快照，供 ContentTranslationBar 与正文槽位复用 */
  initial: ContentTranslationSnapshot
  /** 首屏服务端快照发生刷新（如 router.refresh）时递增，供 ContentTranslationBar 精确对齐重置条件 */
  initialVersion: number
  applyTranslationState: (next: Omit<ContentTranslationSnapshot, 'revision'>) => void
  resetTranslationState: () => void
}

const ContentTranslationContext = createContext<ContentTranslationContextValue | null>(null)

export function ContentTranslationStateProvider({
  initialTitle,
  initialDescription,
  initialHtml,
  initialHeadings,
  initialLinks,
  initialWords,
  initialMinutes,
  initialLabelNames,
  initialCategoryName,
  children,
}: {
  initialTitle: string
  initialDescription: string
  initialHtml: string
  initialHeadings: TocHeading[]
  initialLinks?: ContentReferenceLink[]
  initialWords: number
  initialMinutes: number
  initialLabelNames?: Record<string, string>
  initialCategoryName?: string
  children: ReactNode
}) {
  const initial = useMemo<ContentTranslationSnapshot>(() => ({
    title: initialTitle,
    description: initialDescription,
    html: initialHtml,
    headings: initialHeadings,
    links: initialLinks,
    words: initialWords,
    minutes: initialMinutes,
    labelNames: initialLabelNames,
    categoryName: initialCategoryName,
    revision: 0,
  }), [initialCategoryName, initialDescription, initialHeadings, initialHtml, initialLabelNames, initialLinks, initialMinutes, initialTitle, initialWords])

  const labelNamesKey = useMemo(
    () => (initialLabelNames
      ? JSON.stringify(Object.entries(initialLabelNames).sort(([a], [b]) => a.localeCompare(b)))
      : ''),
    [initialLabelNames],
  )
  const categoryNameKey = initialCategoryName ?? ''

  const [state, setState] = useState<ContentTranslationSnapshot | null>(null)
  const [initialVersion, setInitialVersion] = useState(0)
  const [trackedInitial, setTrackedInitial] = useState({
    title: initialTitle,
    description: initialDescription,
    html: initialHtml,
    labelNamesKey,
    categoryNameKey,
  })

  // router.refresh() 或服务端重渲染刷新首屏快照（含标签/分类译名变更）时，清空旧客户端覆盖态并递增版本号
  if (
    trackedInitial.title !== initialTitle
    || trackedInitial.description !== initialDescription
    || trackedInitial.html !== initialHtml
    || trackedInitial.labelNamesKey !== labelNamesKey
    || trackedInitial.categoryNameKey !== categoryNameKey
  ) {
    setTrackedInitial({
      title: initialTitle,
      description: initialDescription,
      html: initialHtml,
      labelNamesKey,
      categoryNameKey,
    })
    setInitialVersion(v => v + 1)
    if (state !== null)
      setState(null)
  }

  const applyTranslationState = useCallback((next: Omit<ContentTranslationSnapshot, 'revision'>) => {
    setState(prev => ({
      ...next,
      revision: (prev?.revision ?? 0) + 1,
    }))
  }, [])

  const resetTranslationState = useCallback(() => {
    setState(null)
  }, [])

  const value = useMemo<ContentTranslationContextValue>(() => ({
    state,
    initial,
    initialVersion,
    applyTranslationState,
    resetTranslationState,
  }), [applyTranslationState, initial, initialVersion, resetTranslationState, state])

  return (
    <ContentTranslationContext.Provider value={value}>
      {children}
    </ContentTranslationContext.Provider>
  )
}

/**
 * 读取当前文章 / 独立页面的客户端翻译覆盖态。
 * 在 Provider 之外（如列表页、后台预览或单测单独渲染子组件）安全返回 null。
 */
export function useContentTranslationState(): ContentTranslationContextValue | null {
  return useContext(ContentTranslationContext)
}

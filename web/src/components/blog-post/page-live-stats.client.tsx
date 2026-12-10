'use client'

import { useContentTranslationState } from './content-translation-context'
import { PostStats } from './post-meta'

/** 独立页面侧栏的字数与阅读时长：切换译文/原文时与正文同步更新 */
export function PageLiveStats({ words, minutes }: { words: number, minutes: number }) {
  const translationState = useContentTranslationState()?.state
  return (
    <PostStats
      words={translationState?.words ?? words}
      minutes={translationState?.minutes ?? minutes}
    />
  )
}

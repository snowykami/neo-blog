'use client'

import type { LyricOutro } from '@/lib/lyrics/types'
import { fetchSongHotComment } from '@/api/music'
import { createKeyedCacheStore } from './music-resource-store'

/**
 * 歌曲精选网易云热评的会话内缓存：切歌后立即与歌词、特效、翻译并行获取，
 * 用于在 AI 标注尚未完成或逐行 LRC 不走 AI 特效时也能第一时间渲染尾奏热评。
 */
const hotCommentStore = createKeyedCacheStore<LyricOutro | null>({
  fetcher: fetchSongHotComment,
  fallback: null,
  autoFetchOnSubscribe: false,
})

export const requestSongHotComment = hotCommentStore.preload

export const useSongHotComment = hotCommentStore.useValue

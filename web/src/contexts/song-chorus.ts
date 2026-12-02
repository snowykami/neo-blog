'use client'

import type { MusicChorus } from '@/api/music'
import { fetchSongChorus } from '@/api/music'
import { createKeyedCacheStore } from './music-resource-store'

/**
 * 网易云标出的副歌 / 高潮片段（spec 7.2g）：按歌曲 id 在本页内缓存，每首歌只请求一次；失败或没有时为空数组
 */
const EMPTY: MusicChorus[] = []

const chorusStore = createKeyedCacheStore<MusicChorus[]>({
  fetcher: fetchSongChorus,
  fallback: EMPTY,
  autoFetchOnSubscribe: true,
})

/** 后台静默预热指定曲目的副歌时间区间缓存（同一首歌全局只请求一次） */
export const preloadSongChorus = chorusStore.preload

/** 读取已缓存的副歌区间（尚未就绪时返回空数组） */
export const getCachedSongChorus = chorusStore.getCached

export const useSongChorus = chorusStore.useValue

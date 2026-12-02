'use client'

import { useCallback, useSyncExternalStore } from 'react'

interface CacheEntry<V> {
  value: V
  started: boolean
  listeners: Set<() => void>
}

export interface KeyedCacheStore<V> {
  preload: (id: number) => void
  getCached: (id: number | null | undefined) => V
  useValue: (id: number | null | undefined) => V
}

const DEFAULT_MAX_ENTRIES = 200

/**
 * 通用按歌曲数字 ID 索引的单次请求外部 Store 工厂：
 * - 同一 ID 会话内仅发起一次请求，支持多组件共享订阅与后台预热
 * - 带 LRU 容量上限（默认 200 条），避免长会话内存无界增长
 */
export function createKeyedCacheStore<V>({
  fetcher,
  fallback,
  autoFetchOnSubscribe = true,
  maxEntries = DEFAULT_MAX_ENTRIES,
}: {
  fetcher: (id: number) => Promise<V>
  fallback: V
  autoFetchOnSubscribe?: boolean
  maxEntries?: number
}): KeyedCacheStore<V> {
  const entries = new Map<number, CacheEntry<V>>()

  function evictIfNeeded(protectedId: number) {
    if (entries.size <= maxEntries)
      return
    for (const [key, entry] of entries) {
      if (entries.size <= maxEntries)
        break
      if (key !== protectedId && entry.listeners.size === 0)
        entries.delete(key)
    }
  }

  function getOrCreateEntry(id: number): CacheEntry<V> {
    let entry = entries.get(id)
    if (entry) {
      // 刷新 LRU 顺序
      entries.delete(id)
      entries.set(id, entry)
      return entry
    }
    entry = { value: fallback, started: false, listeners: new Set() }
    entries.set(id, entry)
    evictIfNeeded(id)
    return entry
  }

  function startFetch(id: number, entry: CacheEntry<V>) {
    if (entry.started)
      return
    entry.started = true
    fetcher(id).then(
      (result) => {
        entry.value = result
        entry.listeners.forEach(fn => fn())
      },
      () => {
        entry.listeners.forEach(fn => fn())
      },
    )
  }

  function preload(id: number): void {
    if (!Number.isFinite(id) || id <= 0)
      return
    const entry = getOrCreateEntry(id)
    startFetch(id, entry)
  }

  function getCached(id: number | null | undefined): V {
    if (id == null || !Number.isFinite(id) || id <= 0)
      return fallback
    return entries.get(id)?.value ?? fallback
  }

  function useValue(id: number | null | undefined): V {
    const validId = id != null && Number.isFinite(id) && id > 0 ? id : null
    const subscribe = useCallback((listener: () => void) => {
      if (validId == null)
        return () => {}
      const entry = getOrCreateEntry(validId)
      if (autoFetchOnSubscribe)
        startFetch(validId, entry)
      entry.listeners.add(listener)
      return () => {
        entry.listeners.delete(listener)
      }
    }, [validId])

    return useSyncExternalStore(
      subscribe,
      () => (validId == null ? fallback : (entries.get(validId)?.value ?? fallback)),
      () => fallback,
    )
  }

  return { preload, getCached, useValue }
}

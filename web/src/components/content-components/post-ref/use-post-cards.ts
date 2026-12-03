'use client'

import type { PostCard } from '@/models/post'
import { useEffect, useState } from 'react'
import { getPostCards } from '@/api/post'
import { localeToTranslationLang } from '@/models/translation'

/**
 * 文章引用卡片的数据：同一页面内的卡片合并成一次请求
 * - 按 `${lang}:${id}` 分桶缓存，SPA 切换界面语言后不会串用旧语言卡片；
 * - 组件岛在一次提交内挂载全部组件，各自的 effect 会先登记 id，再在下一个宏任务里统一取数；
 * - 取不到的 id（私密、已删除、已不存在）缓存为 null，渲染成「内容不可访问」；
 * - 请求失败不缓存，重新挂载时会再次请求。
 */

export type PostCardState
  = | { status: 'loading' }
    | { status: 'success', card: PostCard | null }
    | { status: 'error' }

type Listener = (state: PostCardState) => void

const cards = new Map<string, PostCard | null>()
const listeners = new Map<string, Set<Listener>>()
// 按语言分桶等待合并请求的 id
const pendingByLang = new Map<string, Set<number>>()
let flushTimer: ReturnType<typeof setTimeout> | undefined

function currentDocumentLang(): string {
  if (typeof document === 'undefined')
    return ''
  const raw = document.documentElement?.lang?.trim()
  return raw ? localeToTranslationLang(raw) : ''
}

function cacheKey(lang: string, id: number): string {
  return `${lang}:${id}`
}

function readCached(lang: string, id: number): PostCardState {
  // 0 表示还没选文章，直接按不可访问处理，等属性弹窗补全
  if (id <= 0)
    return { status: 'success', card: null }
  const key = cacheKey(lang, id)
  if (!cards.has(key))
    return { status: 'loading' }
  return { status: 'success', card: cards.get(key) ?? null }
}

function settle(key: string, state: PostCardState) {
  listeners.get(key)?.forEach(listener => listener(state))
  listeners.delete(key)
}

function flush() {
  flushTimer = undefined
  const batches = [...pendingByLang.entries()]
  pendingByLang.clear()
  for (const [lang, idSet] of batches) {
    const ids = [...idSet]
    if (!ids.length)
      continue
    const request = lang ? getPostCards(ids, lang) : getPostCards(ids)
    request.then(({ data }) => {
      const byID = new Map(data.cards.map(card => [card.id, card]))
      for (const id of ids) {
        const key = cacheKey(lang, id)
        const card = byID.get(id) ?? null
        cards.set(key, card)
        settle(key, { status: 'success', card })
      }
    }, () => {
      for (const id of ids)
        settle(cacheKey(lang, id), { status: 'error' })
    })
  }
}

/** 读取一篇文章的卡片数据：同一批挂载的卡片共用一个请求 */
export function usePostCard(id: number): PostCardState {
  const lang = currentDocumentLang()
  const key = cacheKey(lang, id)
  const [state, setState] = useState<{ key: string, value: PostCardState }>(() => ({
    key,
    value: readCached(lang, id),
  }))

  useEffect(() => {
    if (id <= 0)
      return
    const cached = readCached(lang, id)
    if (cached.status !== 'loading') {
      setState({ key, value: cached })
      return
    }
    let waiting = listeners.get(key)
    if (!waiting) {
      waiting = new Set()
      listeners.set(key, waiting)
    }
    const listener: Listener = value => setState({ key, value })
    waiting.add(listener)
    let bucket = pendingByLang.get(lang)
    if (!bucket) {
      bucket = new Set()
      pendingByLang.set(lang, bucket)
    }
    bucket.add(id)
    flushTimer ??= setTimeout(flush, 0)
    return () => {
      waiting.delete(listener)
    }
  }, [id, key, lang])

  // id 或 lang 变化后、新结果返回前按加载中处理
  return state.key === key ? state.value : readCached(lang, id)
}

'use server'

import process from 'node:process'
import { updateTag } from 'next/cache'
import { CacheTag } from '@/lib/cache-tags'

const ALL_DEV_CACHE_TAGS = [
  CacheTag.Posts,
  CacheTag.Pages,
  CacheTag.Users,
  CacheTag.Friends,
  CacheTag.Site,
] as const

const ALLOWED_TAGS = new Set<string>(ALL_DEV_CACHE_TAGS)

/**
 * 仅本地开发态生效：next dev 未挂载轮询后端版本号的 use-cache-handler，
 * 后台写入前台可见内容后同步失效内存里的 `'use cache'` 标签，避免刷新前台继续命中 300s 的旧缓存。
 * 生产环境直接返回（由后端标签版本号与 use-cache-handler 自动失效），零性能开销且不暴露外部缓存失效入口。
 */
export async function invalidateDevCacheTags(tags?: string[]): Promise<void> {
  if (process.env.NODE_ENV !== 'development')
    return
  const targets = tags && tags.length > 0
    ? tags.filter(tag => ALLOWED_TAGS.has(tag))
    : ALL_DEV_CACHE_TAGS
  for (const tag of targets)
    updateTag(tag)
}

'use server'

import process from 'node:process'
import { updateTag } from 'next/cache'
import { CacheTag } from '@/lib/cache-tags'

/**
 * 仅本地开发态生效：next dev 未挂载轮询后端版本号的 use-cache-handler，
 * 后台保存全局配置后同步失效 `site` 缓存标签，避免刷新前台继续命中 300s 的旧缓存。
 * 生产环境直接返回（由后端标签版本号与 use-cache-handler 自动失效），零性能开销且不暴露外部缓存失效入口。
 */
export async function invalidateSiteCacheInDev(): Promise<void> {
  if (process.env.NODE_ENV !== 'development')
    return
  updateTag(CacheTag.Site)
}

import type { HomeHeroHeight } from '@/utils/common/siteinfo'
import { cacheLife, cacheTag } from 'next/cache'
import { getCachedSiteInfo } from '@/api/misc.server'
import { sceneUrl } from '@/components/blog-home/scenery/resource'
import { renderStaticScene } from '@/components/blog-home/scenery/static-svg'
import { CacheTag } from '@/lib/cache-tags'

async function cachedScene(source: string, height?: HomeHeroHeight, time?: number) {
  'use cache'
  cacheLife('site')
  cacheTag(CacheTag.Site)
  return renderStaticScene(source, height, 'hero-', time)
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  const raw = url.searchParams.get('time')
  // 只允许 svg-1 支持的六个索引进入缓存键。
  if (raw !== null && !/^[0-5]$/.test(raw))
    return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  const time = raw === null ? undefined : Number(raw)
  const { homeHero } = await getCachedSiteInfo()
  const svg = homeHero?.scene && await cachedScene(homeHero.scene, homeHero.height, time)
  if (!svg)
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })

  // 旧页面仍可显示当前场景，但不能把它缓存到旧版本地址。
  const current = url.pathname + url.search === sceneUrl(homeHero, time)
  return new Response(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': current ? 'public, max-age=3600' : 'no-store',
      'Content-Security-Policy': 'default-src \'none\'; frame-ancestors \'self\'',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

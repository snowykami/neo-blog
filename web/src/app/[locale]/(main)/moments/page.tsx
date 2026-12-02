import type { Metadata } from 'next'
import type { FriendFeedPublicData } from '@/models/friend'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { cacheLife, cacheTag } from 'next/cache'
import { locale as rootLocale } from 'next/root-params'
import { getPublicFriendFeed } from '@/api/friend'
import { getCachedSiteInfo } from '@/api/misc.server'
import { resolveRouteLocale } from '@/i18n/routing'
import { CacheTag, skipBackendAtBuild } from '@/lib/cache-tags'
import { buildPublicPageMetadata } from '@/lib/seo'
import { mainPath } from '@/utils/common/route'
import { MomentsFeed } from './moments-feed'

export const ensureStatic = 'navigation'

export async function generateMetadata(): Promise<Metadata> {
  const locale = resolveRouteLocale(await rootLocale())
  setRequestLocale(locale)
  skipBackendAtBuild()
  const [siteInfo, routeT, moments] = await Promise.all([
    getCachedSiteInfo(),
    getTranslations('Route'),
    loadPublicMoments(),
  ])
  return buildPublicPageMetadata({
    locale,
    pathname: mainPath.moments,
    siteInfo,
    title: routeT('moments'),
    description: routeT('moments_desc', { site: siteInfo.metadata.name }),
    forceNoIndex: !moments.data.enabled,
  })
}

const EMPTY_MOMENTS: FriendFeedPublicData = {
  enabled: true,
  retentionDays: 90,
  maxArticleAgeDays: 180,
  stats: {
    totalItems: 0,
    activeFriends: 0,
    updated7d: 0,
    lastSyncedAt: null,
  },
  groups: [],
  activeFriends: [],
  items: [],
  nextCursor: '',
  hasMore: false,
}

// 朋友圈首屏跨请求缓存：后台同步新 RSS 条目、修改配置或审核友链时 friends 标签失效
// 不吞掉后端异常，避免瞬时故障被固化为缓存脏数据；同时在缓存边界冻结 referenceDateIso
async function loadPublicMoments(): Promise<{ data: FriendFeedPublicData, referenceDateIso: string }> {
  'use cache'
  cacheLife('site')
  cacheTag(CacheTag.Friends, CacheTag.Site)
  const data = await getPublicFriendFeed({ size: 20 }).then(res => res.data ?? EMPTY_MOMENTS)
  return {
    data,
    referenceDateIso: new Date().toISOString().slice(0, 10),
  }
}

export default async function MomentsPage() {
  const locale = resolveRouteLocale(await rootLocale())
  setRequestLocale(locale)
  skipBackendAtBuild()
  const { data: initialData, referenceDateIso } = await loadPublicMoments()
  return <MomentsFeed initialData={initialData} referenceDateIso={referenceDateIso} />
}

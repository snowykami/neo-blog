import type { Metadata } from 'next'
import type { Label } from '@/models/label'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { cacheLife, cacheTag } from 'next/cache'
import { locale as rootLocale } from 'next/root-params'
import { getLabels } from '@/api/label'
import { getCachedSiteInfo } from '@/api/misc.server'
import BlogSidebar from '@/components/blog-sidebar'
import { getCachedSidebarData } from '@/components/blog-sidebar/sidebar-data'
import { SectionTitle, SiteShell } from '@/components/layout/site-shell'
import { Link } from '@/i18n/navigation'
import { resolveRouteLocale } from '@/i18n/routing'
import { CacheTag, skipBackendAtBuild } from '@/lib/cache-tags'
import { buildPublicPageMetadata } from '@/lib/seo'
import { localeToTranslationLang } from '@/models/translation'
import { getLabelUrl, mainPath } from '@/utils/common/route'

export const ensureStatic = 'navigation'

export async function generateMetadata(): Promise<Metadata> {
  const locale = resolveRouteLocale(await rootLocale())
  setRequestLocale(locale)
  const [siteInfo, routeT] = await Promise.all([
    getCachedSiteInfo(),
    getTranslations('Route'),
  ])
  return buildPublicPageMetadata({
    locale,
    pathname: mainPath.label,
    siteInfo,
    title: routeT('label'),
    description: routeT('label_desc', { site: siteInfo.metadata.name }),
  })
}

// 标签列表跨请求缓存，文章、标签变化时 posts 标签失效；取不到时抛错（不缓存）
async function loadLabels(lang: string): Promise<Label[]> {
  'use cache'
  cacheLife('site')
  cacheTag(CacheTag.Posts)
  return getLabels({ lang }).then(res => res.data.labels ?? [])
}

export default async function LabelPage() {
  const locale = resolveRouteLocale(await rootLocale())
  setRequestLocale(locale)
  // 取不到时抛错，不把空列表缓存成页面：错误时 Next 继续提供上一份成功生成的页面（见 api/misc.server.ts）
  skipBackendAtBuild()
  const [rawLabels, sidebarData] = await Promise.all([
    loadLabels(localeToTranslationLang(locale)),
    getCachedSidebarData(['labels']),
  ])
  const t = await getTranslations()
  // 没有公开文章的标签点进去是空列表，不显示（与侧栏标签云一致）
  const labels = rawLabels.filter(label => label.postCount === undefined || label.postCount > 0)

  return (
    <SiteShell
      // 本页就是完整的标签列表，侧栏不再重复一份标签云
      sidebar={<BlogSidebar exclude={['labels']} initialData={sidebarData} />}
    >
      <SectionTitle as="h1" className="mx-4 text-xl md:mx-2 md:text-2xl">
        {t('Route.label')}
        {labels.length > 0 && <span className="ml-2 text-base font-medium text-muted-foreground tabular-nums">{labels.length}</span>}
      </SectionTitle>
      <div className="surface-card rounded-2xl bg-card p-4 md:p-6">
        {labels.length === 0
          ? <p className="py-10 text-center text-muted-foreground">{t('Archive.empty')}</p>
          : (
              <div className="flex flex-wrap gap-2">
                {labels.map(label => (
                  <Link
                    key={label.id}
                    href={getLabelUrl(label)}
                    prefetch={false}
                    unstable_dynamicOnHover={false}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-secondary px-3 py-1.5 text-sm text-secondary-foreground transition-[color,background-color,transform] duration-150 hover:bg-primary/15 hover:text-primary active:scale-[.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {label.name}
                    {typeof label.postCount === 'number' && (
                      <span className="text-xs text-muted-foreground tabular-nums">{label.postCount}</span>
                    )}
                  </Link>
                ))}
              </div>
            )}
      </div>
    </SiteShell>
  )
}

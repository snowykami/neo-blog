import type { Category } from '@/models/category'
import type { Post } from '@/models/post'
import { getLocale } from 'next-intl/server'
import { cacheLife, cacheTag } from 'next/cache'
import { notFound } from 'next/navigation'
import { cache } from 'react'
import { getCategories, listPosts } from '@/api/post'
import { CacheTag, skipBackendAtBuild } from '@/lib/cache-tags'
import { OrderBy } from '@/models/common'
import { localeToTranslationLang } from '@/models/translation'

// 没有按 slug 查询分类的接口，从分类列表中查找。分类列表跨请求缓存（分类页、分类列表页、侧栏共用）；分类增删改时 posts 标签失效。
// 取不到时抛错（不缓存）
async function loadCategories(lang: string): Promise<Category[]> {
  'use cache'
  cacheLife('site')
  cacheTag(CacheTag.Posts)
  return getCategories({ lang }).then(res => res.data.categories ?? [])
}

/** 分类列表（跨请求缓存）；同一次渲染里多处调用只读一次。取不到时抛错 */
export const getCachedCategories = cache(async (): Promise<Category[]> => {
  skipBackendAtBuild()
  const lang = localeToTranslationLang(await getLocale())
  return loadCategories(lang)
})

/**
 * 按 slug 找分类：分类列表取到了但没有这个 slug 时 404；列表取不到时返回 undefined，页面按 slug 照常显示
 */
export async function findCategoryOr404(slug: string): Promise<Category | undefined> {
  const categories = await getCachedCategories().catch(() => null)
  const category = categories?.find(c => c.slug === slug)
  if (categories && !category)
    notFound()
  return category
}

/** 分类页每页的文章数 */
export const CATEGORY_PAGE_SIZE = 20

function slimCategoryPost(post: Post): Post {
  return post.description || post.excerpt ? { ...post, content: '' } : post
}

function fetchCategoryPosts(slug: string, page: number, lang: string): Promise<{ posts: Post[], total: number }> {
  return listPosts({
    page,
    size: CATEGORY_PAGE_SIZE,
    category: slug,
    orderBy: OrderBy.CreatedAt,
    desc: true,
    lang,
  }).then(res => ({ posts: (res.data.posts || []).map(slimCategoryPost), total: res.data.total || 0 }))
}

// 只缓存第一页（文章、分类、标签变化时 posts 标签失效）：页码来自地址栏，随手就能拼出无数个，翻页也少，后面的页照常向后端取。
// slug 已确认是存在的分类（findCategoryOr404 之后才调用），条目数不超过分类数
async function loadFirstPage(slug: string, lang: string): Promise<{ posts: Post[], total: number }> {
  'use cache'
  cacheLife('site')
  cacheTag(CacheTag.Posts)
  return fetchCategoryPosts(slug, 1, lang)
}

/** 分类下某一页的文章；取不到时抛错、不进缓存，由页面按空列表显示。同一次渲染里标题的篇数与列表共用一次读取 */
export const listCategoryPosts = cache(async (slug: string, page: number): Promise<{ posts: Post[], total: number }> => {
  skipBackendAtBuild()
  const lang = localeToTranslationLang(await getLocale())
  return page === 1 ? loadFirstPage(slug, lang) : fetchCategoryPosts(slug, page, lang)
})

import type { PageModel } from '@/models/page'

/** 导航中展示的自定义页面：只取公开且勾选了「导航展示」的页面，按导航排序升序，并裁剪顶栏不需要的重字段（服务端预取与浏览器刷新共用） */
export function toNavPages(pages: PageModel[] | undefined | null): PageModel[] {
  return (pages || [])
    .filter(page => page.showInNav && !page.isPrivate)
    .sort((a, b) => a.navOrder - b.navOrder || a.id - b.id)
    .map(({ id, title, titleTranslated, slug, showInNav, openInNewTab, isPrivate, navOrder, icon, kind, linkUrl, parentId }) => ({
      id,
      title,
      titleTranslated,
      slug,
      showInNav,
      openInNewTab: Boolean(openInNewTab),
      isPrivate,
      navOrder,
      icon,
      kind,
      linkUrl,
      parentId: parentId ?? null,
    } satisfies Partial<PageModel>) as PageModel)
}

export interface NavPageNode {
  page: PageModel
  children?: PageModel[]
}

/**
 * 将平铺的导航页面按一层文件夹结构组装：
 * - 顶层普通页面直接作为叶子节点
 * - 顶层文件夹（kind === 'folder'）收纳 parentId 指向它的子页面（按 navOrder 升序）
 * - 没有任何可见子页面的空文件夹自动隐藏，避免前台出现空二级菜单
 */
export function buildNavPageTree(pages: PageModel[]): NavPageNode[] {
  const childrenByFolder = new Map<number, PageModel[]>()
  for (const page of pages) {
    if (page.kind !== 'folder' && page.parentId) {
      const list = childrenByFolder.get(page.parentId)
      if (list)
        list.push(page)
      else
        childrenByFolder.set(page.parentId, [page])
    }
  }
  const nodes: NavPageNode[] = []
  for (const page of pages) {
    if (page.parentId)
      continue
    if (page.kind === 'folder') {
      const children = childrenByFolder.get(page.id)
      if (children && children.length > 0)
        nodes.push({ page, children })
      continue
    }
    nodes.push({ page })
  }
  return nodes
}

/** 导航页面的请求参数：服务端与浏览器一致 */
export const NAV_PAGES_QUERY = { onlyNav: true, noContent: true, page: 1, size: 100 } as const

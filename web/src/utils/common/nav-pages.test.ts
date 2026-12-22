import type { PageModel } from '@/models/page'
import { describe, expect, it } from 'vitest'
import { resolveBuiltinPageLabel } from '@/lib/builtin-pages'
import { buildNavPageTree, toNavPages } from './nav-pages'

function makePage(overrides: Partial<PageModel> & { id: number, title: string }): PageModel {
  return {
    userId: 1,
    user: {} as PageModel['user'],
    slug: `page-${overrides.id}`,
    description: '',
    cover: '',
    content: '',
    type: 'html',
    isPrivate: false,
    showInNav: true,
    openInNewTab: false,
    navOrder: 0,
    layout: 'reading',
    kind: 'content',
    linkUrl: '',
    fullscreen: false,
    htmlSizeMode: 'fill',
    htmlAspectRatio: '',
    htmlHeight: 0,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

describe('buildNavPageTree', () => {
  it('下拉菜单保留作者指定的译名，未翻译的内置链接仍使用界面语言', () => {
    const link = makePage({ id: 2, title: 'Links', kind: 'link', linkUrl: '/friends', parentId: 1 })
    const [folder] = buildNavPageTree(toNavPages([
      makePage({ id: 1, title: 'Explore', kind: 'folder', titleTranslated: true }),
      { ...link, titleTranslated: true },
    ]))
    expect(folder.page.title).toBe('Explore')
    expect(resolveBuiltinPageLabel(folder.children![0], () => 'Friends')).toBe('Links')
    expect(resolveBuiltinPageLabel(link, () => 'Friends')).toBe('Friends')
  })
  it('按 navOrder 混排顶层页面与文件夹，并收纳子页面', () => {
    const pages = toNavPages([
      makePage({ id: 1, title: '友链', kind: 'link', linkUrl: '/links', navOrder: 10 }),
      makePage({ id: 2, title: '项目', kind: 'folder', navOrder: 20 }),
      makePage({ id: 3, title: '子项 B', parentId: 2, navOrder: 20 }),
      makePage({ id: 4, title: '子项 A', parentId: 2, navOrder: 10 }),
      makePage({ id: 5, title: '朋友圈', kind: 'link', linkUrl: '/moments', navOrder: 30 }),
    ])

    const tree = buildNavPageTree(pages)
    expect(tree.map(n => n.page.title)).toEqual(['友链', '项目', '朋友圈'])
    expect(tree[1]?.children?.map(c => c.title)).toEqual(['子项 A', '子项 B'])
  })

  it('自动隐藏没有可见子页面的空文件夹与隐藏文件夹的子项', () => {
    const pages = toNavPages([
      makePage({ id: 10, title: '空文件夹', kind: 'folder', navOrder: 10 }),
      makePage({ id: 11, title: '私密子页', parentId: 10, isPrivate: true, navOrder: 10 }),
      makePage({ id: 12, title: '关闭导航的文件夹', kind: 'folder', showInNav: false, navOrder: 20 }),
      makePage({ id: 13, title: '被隐藏文件夹的子页', parentId: 12, showInNav: true, navOrder: 10 }),
      makePage({ id: 14, title: '关于', navOrder: 30 }),
    ])

    const tree = buildNavPageTree(pages)
    expect(tree.map(n => n.page.title)).toEqual(['关于'])
  })
})

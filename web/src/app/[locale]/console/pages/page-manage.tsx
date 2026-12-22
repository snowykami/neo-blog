'use client'

import type { BuiltinPagePreset } from '@/lib/builtin-pages'
import type { PageModel } from '@/models/page'
import type { BaseResponseError } from '@/models/resp'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleOffIcon,
  CodeXmlIcon,
  CompassIcon,
  Ellipsis,
  ExternalLinkIcon,
  Eye,
  FolderIcon,
  HandshakeIcon,
  LinkIcon,
  PanelsTopLeftIcon,
  PencilIcon,
  SparklesIcon,
} from 'lucide-react'
import { useTranslations } from 'next-intl'
import { parseAsBoolean, parseAsInteger, useQueryState } from 'nuqs'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { listPagesAdmin } from '@/api/admin'
import { createPage, deletePage, listMyPages, reorderNavPages, updatePage } from '@/api/page'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { PAGE_ICON_NONE, resolvePageNavIcon } from '@/components/common/page-icon-picker'
import { PageSizeSelector } from '@/components/common/page-size-selector'
import { PaginationController } from '@/components/common/pagination'
import { SortableDragHandle, SortableList } from '@/components/common/sortable-list'
import { MetadataTranslations } from '@/components/console/common/metadata-translations'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { useAuth } from '@/contexts/auth-context'
import { useConsoleQuery } from '@/hooks/use-console-query'
import { useDebouncedState } from '@/hooks/use-debounce'
import { useErrorMessageT, useOperationT } from '@/hooks/use-translations'
import { Link } from '@/i18n/navigation'
import { BUILTIN_PAGES, matchBuiltinPage, resolveBuiltinPageLabel } from '@/lib/builtin-pages'
import { cn } from '@/lib/utils'
import { OrderBy } from '@/models/common'
import { isAdmin } from '@/utils/common/permission'
import { consolePath, getPageEditUrl, getPageUrl, getPageViewUrl } from '@/utils/common/route'
import { PageMetaDialog } from './page-meta-dialog'

const PAGE_SIZE = 15

// 查看：链接页面直接打开其地址；私密页面前台 404，打开后台预览
function getPageOpenUrl(page: PageModel) {
  return page.kind === 'link' && page.linkUrl ? page.linkUrl : getPageViewUrl(page)
}

// 「查看」打开的是后台预览（私密的正文 / HTML 页面）
function isPreview(page: PageModel) {
  return page.isPrivate && !(page.kind === 'link' && page.linkUrl)
}

function isFriendsLinkPage(page: PageModel) {
  return matchBuiltinPage(page)?.key === 'friends'
}

// 列表为空时的固定引用：onPageChange 的 useCallback 依赖 pages
const EMPTY_PAGES: PageModel[] = []

const PageItem = memo(({
  folderName,
  isAdminUser,
  onPageChange,
  onToggleNav,
  onRequestEditMeta,
  onRequestDelete,
  page,
  showAuthor,
}: {
  folderName?: string
  isAdminUser: boolean
  onPageChange: ({ page }: { page: Partial<PageModel> & Pick<PageModel, 'id'> }) => void
  onToggleNav: (page: PageModel, nextShowInNav: boolean) => void
  onRequestEditMeta: (page: PageModel) => void
  onRequestDelete: (page: PageModel) => void
  page: PageModel
  showAuthor: boolean // 管理员看所有人的页面时显示作者
}) => {
  const t = useTranslations('Console.pages')
  const metaT = useTranslations('Console.pages.meta')
  const routeT = useTranslations('Route')
  const editorT = useTranslations('Console.editor')
  const stateT = useTranslations('State')
  const operationT = useOperationT()
  const ResolvedIcon = resolvePageNavIcon(page)
  const isFolder = page.kind === 'folder'
  const isBuiltin = Boolean(matchBuiltinPage(page))
  const displayTitle = resolveBuiltinPageLabel(page, routeT) || editorT('untitled_page')

  return (
    <div className="flex w-full flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {ResolvedIcon
            ? <ResolvedIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            : page.icon === PAGE_ICON_NONE
              ? <CircleOffIcon className="size-3.5 shrink-0 text-muted-foreground/50" aria-hidden />
              : null}
          {page.kind === 'link' || isFolder
            ? (
                <button
                  type="button"
                  onClick={() => onRequestEditMeta(page)}
                  className="block w-fit max-w-full cursor-pointer truncate text-left text-sm font-medium transition-colors hover:text-primary"
                >
                  {displayTitle}
                </button>
              )
            : (
                <Link
                  href={getPageEditUrl(page)}
                  className="block w-fit max-w-full truncate text-left text-sm font-medium transition-colors hover:text-primary"
                >
                  {displayTitle}
                </Link>
              )}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary">
            ID:
            {page.id}
          </Badge>
          {isBuiltin && (
            <Badge variant="secondary" className="bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300">
              {t('builtin_badge')}
            </Badge>
          )}
          {/* 链接页面与文件夹的 slug 只是内部标识，不展示 */}
          {page.kind !== 'link' && !isFolder && <Badge variant="secondary">{page.slug}</Badge>}
          {isFolder && (
            <Badge variant="outline" className="gap-1">
              <FolderIcon aria-hidden className="size-3" />
              {t('folder_badge')}
            </Badge>
          )}
          {!isFolder && folderName && (
            <Badge variant="secondary" className="gap-1 bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300">
              <FolderIcon aria-hidden className="size-3" />
              {folderName}
            </Badge>
          )}
          {page.kind === 'link' && (
            <Badge variant="outline" className="max-w-56 gap-1 font-mono" title={page.linkUrl}>
              <LinkIcon aria-hidden className="size-3" />
              <span className="truncate">{page.linkUrl}</span>
            </Badge>
          )}
          {page.kind === 'html' && (
            <Badge variant="outline" className="gap-1">
              <CodeXmlIcon aria-hidden className="size-3" />
              {t('html_badge')}
            </Badge>
          )}
          {page.fullscreen && <Badge variant="outline">{t('fullscreen_badge')}</Badge>}
          {page.hasDraft && (
            <Badge variant="secondary" className="bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
              {editorT('status_unpublished_changes')}
            </Badge>
          )}
          <Badge
            variant="secondary"
            className={page.isPrivate
              ? 'bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300'
              : 'bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300'}
          >
            {page.isPrivate ? stateT('private') : stateT('public')}
          </Badge>
          {page.showInNav && (
            <Badge variant="secondary" className="bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300">
              {t('in_nav_badge')}
            </Badge>
          )}
          {page.openInNewTab && (
            <Badge variant="outline" className="gap-1">
              <ExternalLinkIcon aria-hidden className="size-3" />
              {t('new_tab_badge')}
            </Badge>
          )}
          {showAuthor && page.user && (
            <Badge variant="secondary" className="bg-teal-100 text-teal-800 dark:bg-teal-500/15 dark:text-teal-300">
              {t('author', { name: page.user.nickname || page.user.username })}
            </Badge>
          )}
        </div>
      </div>

      <div className="ml-auto flex items-center gap-2.5">
        {isAdminUser && isFriendsLinkPage(page) && (
          <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" asChild>
            <Link href={consolePath.friend}>
              <HandshakeIcon className="size-3.5" />
              {t('manage_friends_data')}
            </Link>
          </Button>
        )}
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none">
          <Switch
            checked={page.showInNav}
            onCheckedChange={checked => onToggleNav(page, checked)}
            aria-label={metaT('show_in_nav')}
          />
          <span className="hidden sm:inline">{metaT('show_in_nav')}</span>
        </label>
        {!isFolder && (
          <Button variant="ghost" size="icon-sm" asChild>
            <a href={getPageOpenUrl(page)} target="_blank" rel="noreferrer" aria-label={operationT(isPreview(page) ? 'preview' : 'view')} title={operationT(isPreview(page) ? 'preview' : 'view')}>
              <Eye className="size-4" />
            </a>
          </Button>
        )}
        {page.kind !== 'content' && (page.kind !== 'html' || isAdminUser) && (
          <MetadataTranslations target="page_meta" id={page.id} title={page.title} description={page.description} />
        )}
        <PageDropdownMenu
          page={page}
          onPageChange={onPageChange}
          onRequestEditMeta={onRequestEditMeta}
          onRequestDelete={onRequestDelete}
        />
      </div>
    </div>
  )
})

export function PageManage() {
  const { user } = useAuth()
  // 管理员可管理所有人的页面（与文章管理一致，可切换「只看我的」），编辑者只能管理自己的页面
  const isAdminUser = !!user && isAdmin({ user })
  const t = useTranslations('Console.pages')
  const routeT = useTranslations('Route')
  const stateT = useTranslations('State')
  const errorMessageT = useErrorMessageT()
  const operationT = useOperationT()
  const [page, setPage] = useQueryState(
    'page',
    parseAsInteger.withDefault(1).withOptions({ history: 'replace', clearOnDefault: true }),
  )
  const [size, setSize] = useQueryState(
    'size',
    parseAsInteger.withDefault(PAGE_SIZE).withOptions({ history: 'replace', clearOnDefault: true }),
  )
  const [queryInput, setQueryInput, debouncedQueryInput] = useDebouncedState('', 200)
  const [metaDialogOpen, setMetaDialogOpen] = useState(false)
  const [editingPage, setEditingPage] = useState<PageModel | null>(null)
  const [deletingPage, setDeletingPage] = useState<PageModel | null>(null)
  const [onlyMine, setOnlyMine] = useQueryState(
    'only_mine',
    parseAsBoolean.withDefault(false).withOptions({ history: 'replace', clearOnDefault: true }),
  )

  // 导航菜单排序区（展示全部启用了「导航展示」的页面，支持拖拽排序与一键开关）
  const [navItems, setNavItems] = useState<PageModel[]>([])
  const [folders, setFolders] = useState<PageModel[] | undefined>(undefined)
  const [linkPages, setLinkPages] = useState<PageModel[]>([])
  const [linkPagesLoaded, setLinkPagesLoaded] = useState(false)
  const [navLoading, setNavLoading] = useState(false)
  const [savingNavOrder, setSavingNavOrder] = useState(false)
  const [togglingBuiltinKey, setTogglingBuiltinKey] = useState<string | null>(null)

  const loadFolders = useCallback(() => {
    if (!user)
      return Promise.resolve()
    const params = { page: 1, size: 100, kind: 'folder' as const, noContent: true, orderBy: OrderBy.CreatedAt, desc: false }
    const req = isAdminUser ? listPagesAdmin({ ...params, userId: 0 }) : listMyPages(params)
    return req
      .then((res) => {
        const list = [...(res.data.pages || [])].sort((a, b) => a.navOrder - b.navOrder || a.id - b.id)
        setFolders(list)
      })
      .catch(() => {})
  }, [isAdminUser, user])

  const loadLinkPages = useCallback(() => {
    if (!user || !isAdminUser)
      return Promise.resolve()
    return listPagesAdmin({ page: 1, size: 100, kind: 'link', noContent: true, orderBy: OrderBy.CreatedAt, desc: false, userId: 0 })
      .then(res => setLinkPages(res.data.pages || []))
      .catch(() => {})
      .finally(() => setLinkPagesLoaded(true))
  }, [isAdminUser, user])

  const loadNavPages = useCallback(() => {
    if (!user)
      return Promise.resolve()
    setNavLoading(true)
    const params = { page: 1, size: 100, onlyNav: true, noContent: true, orderBy: OrderBy.CreatedAt, desc: false }
    const req = isAdminUser ? listPagesAdmin({ ...params, userId: 0 }) : listMyPages(params)
    return req
      .then((res) => {
        const sorted = [...(res.data.pages || [])].sort((a, b) => a.navOrder - b.navOrder || a.id - b.id)
        setNavItems(sorted)
      })
      .catch(() => {})
      .finally(() => setNavLoading(false))
  }, [isAdminUser, user])

  useEffect(() => {
    loadNavPages()
    loadFolders()
    loadLinkPages()
  }, [loadFolders, loadLinkPages, loadNavPages])

  const folderNameById = useMemo(
    () => new Map((folders ?? []).map(item => [item.id, item.title])),
    [folders],
  )

  // 回到这个页面时先显示上次的结果，同时重新请求（见 hooks/use-console-query.ts）；写操作后缓存会被清空
  const pagesQuery = useConsoleQuery(
    user ? ['page/list', isAdminUser, page, size, debouncedQueryInput, onlyMine] : null,
    () => {
      const params = { page, size, query: debouncedQueryInput, noContent: true, orderBy: OrderBy.CreatedAt, desc: true }
      return (isAdminUser ? listPagesAdmin({ ...params, userId: onlyMine ? user!.id : 0 }) : listMyPages(params))
        .then(res => ({ pages: res.data.pages, total: res.data.total }))
    },
    { onError: error => toast.error(`${operationT('fetch_failed')}: ${errorMessageT(error)}`) },
  )
  const pages = pagesQuery.data?.pages ?? EMPTY_PAGES
  const total = pagesQuery.data?.total ?? 0
  const loading = (!user && !pagesQuery.data) || (pagesQuery.loading && !pagesQuery.data)
  const { refresh: loadPages, setData: setPageList } = pagesQuery

  // 搜索词变化时回到第一页
  const prevQueryRef = useRef(debouncedQueryInput)
  useEffect(() => {
    if (prevQueryRef.current === debouncedQueryInput)
      return
    prevQueryRef.current = debouncedQueryInput
    void setPage(1)
  }, [debouncedQueryInput, setPage])

  // 已有页面就地更新；新建页面需要后端的排序与分页结果，重新拉取列表
  const pagesRef = useRef(pages)
  pagesRef.current = pages
  const onPageChange = useCallback(({ page }: { page: Partial<PageModel> & Pick<PageModel, 'id'> }) => {
    const existing = pagesRef.current.find(item => item.id === page.id)
    if (!existing) {
      loadPages()
      loadNavPages()
      loadFolders()
      loadLinkPages()
      return
    }
    const convertedFromFolder = existing.kind === 'folder' && page.kind !== undefined && page.kind !== 'folder'
    setPageList(prev => prev && {
      ...prev,
      pages: prev.pages.map((item) => {
        if (item.id === page.id)
          return { ...item, ...page }
        // 文件夹改为其他类型时，后端已在同事务内清空其子页面的 parentId，前端本地缓存同步拆离
        if (convertedFromFolder && item.parentId === page.id)
          return { ...item, parentId: null }
        return item
      }),
    })
    if (convertedFromFolder) {
      setNavItems(prev => prev.map(item => (item.parentId === page.id ? { ...item, parentId: null } : item)))
    }
    loadNavPages()
    loadFolders()
    loadLinkPages()
  }, [loadFolders, loadLinkPages, loadNavPages, loadPages, setPageList])

  const onPageDelete = useCallback(({ pageId }: { pageId: number }) => {
    setPageList(prev => prev && {
      pages: prev.pages
        .filter(item => item.id !== pageId)
        .map(item => (item.parentId === pageId ? { ...item, parentId: null } : item)),
      total: Math.max(0, prev.total - 1),
    })
    setNavItems(prev => prev
      .filter(item => item.id !== pageId)
      .map(item => (item.parentId === pageId ? { ...item, parentId: null } : item)))
    setFolders(prev => prev?.filter(item => item.id !== pageId))
    setLinkPages(prev => prev.filter(item => item.id !== pageId))
  }, [setPageList])

  const handleToggleNav = useCallback((target: PageModel, nextShowInNav: boolean) => {
    updatePage({ page: { id: target.id, showInNav: nextShowInNav } })
      .then(() => {
        toast.success(operationT('update_success'))
        onPageChange({ page: { id: target.id, showInNav: nextShowInNav } })
      })
      .catch((error: BaseResponseError) => {
        toast.error(`${operationT('update_failed')}: ${errorMessageT(error)}`)
      })
  }, [errorMessageT, onPageChange, operationT])

  const persistNavOrder = useCallback(async (nextItems: PageModel[]) => {
    setNavItems(nextItems)
    setSavingNavOrder(true)
    try {
      await reorderNavPages(nextItems.map(item => item.id))
      toast.success(t('nav_reorder_saved'))
      loadPages()
    }
    catch (error) {
      toast.error(`${operationT('update_failed')}: ${errorMessageT(error)}`)
      loadNavPages()
    }
    finally {
      setSavingNavOrder(false)
    }
  }, [errorMessageT, loadNavPages, loadPages, operationT, t])

  const moveNavItem = useCallback((index: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= navItems.length || savingNavOrder)
      return
    const next = [...navItems]
    const [moved] = next.splice(index, 1)
    next.splice(toIndex, 0, moved)
    void persistNavOrder(next)
  }, [navItems, persistNavOrder, savingNavOrder])

  // 将数据库中已有的内置链接页按预设 key 归类（若存在多条同路径记录，优先关联公开且已开启导航的那条）
  const builtinPageByKey = useMemo(() => {
    const map = new Map<BuiltinPagePreset['key'], PageModel>()
    const candidates = [...navItems, ...linkPages]
    for (const item of candidates) {
      const preset = matchBuiltinPage(item)
      if (!preset)
        continue
      const prev = map.get(preset.key)
      if (!prev || ((!prev.showInNav || prev.isPrivate) && item.showInNav && !item.isPrivate))
        map.set(preset.key, item)
    }
    return map
  }, [linkPages, navItems])

  const enabledBuiltinCount = useMemo(
    () => BUILTIN_PAGES.filter((preset) => {
      const existing = builtinPageByKey.get(preset.key)
      return Boolean(existing && existing.showInNav && !existing.isPrivate)
    }).length,
    [builtinPageByKey],
  )

  const handleToggleBuiltin = useCallback(async (preset: BuiltinPagePreset, nextEnabled: boolean) => {
    if (togglingBuiltinKey || !linkPagesLoaded)
      return
    setTogglingBuiltinKey(preset.key)
    try {
      const existing = builtinPageByKey.get(preset.key)
      if (existing) {
        const patch = nextEnabled
          ? { id: existing.id, showInNav: true, isPrivate: false }
          : { id: existing.id, showInNav: false }
        await updatePage({ page: patch })
        toast.success(operationT('update_success'))
        setLinkPages(prev => prev.map(item => (item.id === existing.id ? { ...item, ...patch } : item)))
        onPageChange({ page: patch })
        await Promise.all([loadNavPages(), loadLinkPages()])
      }
      else if (nextEnabled) {
        await createPage({
          page: {
            title: routeT(preset.routeTitleKey),
            slug: '',
            kind: 'link',
            linkUrl: preset.linkUrl,
            icon: preset.icon,
            showInNav: true,
            openInNewTab: false,
            isPrivate: false,
            content: '',
            type: 'html',
          },
        })
        toast.success(t('builtin_enabled_toast', { name: routeT(preset.routeTitleKey) }))
        loadPages()
        await Promise.all([loadNavPages(), loadLinkPages()])
      }
    }
    catch (error) {
      toast.error(`${operationT('update_failed')}: ${errorMessageT(error as BaseResponseError)}`)
    }
    finally {
      setTogglingBuiltinKey(null)
    }
  }, [builtinPageByKey, errorMessageT, linkPagesLoaded, loadLinkPages, loadNavPages, loadPages, onPageChange, operationT, routeT, t, togglingBuiltinKey])

  const openCreateDialog = useCallback(() => {
    setEditingPage(null)
    setMetaDialogOpen(true)
  }, [])

  const openEditDialog = useCallback((target: PageModel) => {
    setEditingPage(target)
    setMetaDialogOpen(true)
  }, [])

  const handleDeleteOne = useCallback(async () => {
    if (!deletingPage)
      return
    await deletePage({ id: deletingPage.id })
    toast.success(operationT('delete_success'))
    onPageDelete({ pageId: deletingPage.id })
  }, [deletingPage, operationT, onPageDelete])

  return (
    <div className="grid gap-5">
      {/* 顶栏「页面」下拉菜单的可视化拖拽排序面板 */}
      <div className="grid gap-3 rounded-xl border bg-card p-4 shadow-[0_1px_1px_-0.5px_rgba(0,0,0,0.035),0_3px_8px_-2px_rgba(0,0,0,0.035)] dark:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-0.5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <PanelsTopLeftIcon className="size-4 text-primary" />
              <span>{t('nav_section_title')}</span>
              <Badge variant="secondary" className="tabular-nums">{navItems.length}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">{t('nav_section_desc')}</p>
          </div>
        </div>

        {navLoading && navItems.length === 0
          ? (
              <div className="grid gap-2">
                <Skeleton className="h-11 w-full rounded-lg" />
              </div>
            )
          : navItems.length === 0
            ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed py-5 text-xs text-muted-foreground">
                  <CompassIcon className="size-4" />
                  <span>{t('nav_section_empty')}</span>
                </div>
              )
            : (
                <SortableList
                  items={navItems}
                  getId={item => item.id}
                  disabled={savingNavOrder}
                  onReorder={nextItems => void persistNavOrder(nextItems)}
                  renderItem={(navItem, index, dragCtx) => {
                    const NavIcon = resolvePageNavIcon(navItem)
                    const navIsFolder = navItem.kind === 'folder'
                    const parentFolderName = navItem.parentId ? folderNameById.get(navItem.parentId) : undefined
                    const hrefText = navItem.kind === 'link' && navItem.linkUrl ? navItem.linkUrl : getPageUrl(navItem)
                    return (
                      <div
                        className={cn(
                          'flex items-center gap-2.5 rounded-lg border bg-background/60 px-3 py-2 transition-colors',
                          dragCtx.isDragging && 'border-primary/40 bg-card',
                        )}
                      >
                        <SortableDragHandle
                          ctx={dragCtx}
                          disabled={navItems.length <= 1 || savingNavOrder}
                          label={t('nav_drag_handle')}
                          className="-ml-1"
                        />
                        {NavIcon
                          ? <NavIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                          : <CircleOffIcon className="size-3.5 shrink-0 text-muted-foreground/50" aria-hidden />}
                        <span className="min-w-0 truncate text-sm font-medium">{resolveBuiltinPageLabel(navItem, routeT)}</span>
                        {navIsFolder
                          ? (
                              <Badge variant="outline" className="shrink-0 gap-1">
                                <FolderIcon aria-hidden className="size-3" />
                                {t('folder_badge')}
                              </Badge>
                            )
                          : <span className="hidden truncate font-mono text-xs text-muted-foreground sm:inline">{hrefText}</span>}
                        {!navIsFolder && parentFolderName && (
                          <Badge variant="secondary" className="shrink-0 gap-1 bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300">
                            <FolderIcon aria-hidden className="size-3" />
                            {parentFolderName}
                          </Badge>
                        )}
                        {navItem.openInNewTab && (
                          <span title={t('new_tab_badge')} className="inline-flex shrink-0 items-center">
                            <ExternalLinkIcon aria-hidden className="size-3.5 text-muted-foreground" />
                            <span className="sr-only">{t('new_tab_badge')}</span>
                          </span>
                        )}
                        {navItem.isPrivate && (
                          <Badge variant="secondary" className="bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300">
                            {stateT('private')}
                          </Badge>
                        )}
                        <div className="ml-auto flex items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('nav_move_up')}
                            disabled={index === 0 || savingNavOrder}
                            onClick={() => moveNavItem(index, index - 1)}
                          >
                            <ArrowUpIcon />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('nav_move_down')}
                            disabled={index === navItems.length - 1 || savingNavOrder}
                            onClick={() => moveNavItem(index, index + 1)}
                          >
                            <ArrowDownIcon />
                          </Button>
                          {navItem.kind === 'link' || navIsFolder
                            ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={operationT('edit')}
                                  title={operationT('edit')}
                                  onClick={() => openEditDialog(navItem)}
                                >
                                  <PencilIcon />
                                </Button>
                              )
                            : (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={operationT('edit')}
                                  title={operationT('edit')}
                                  asChild
                                >
                                  <Link href={getPageEditUrl(navItem)} prefetch>
                                    <PencilIcon />
                                  </Link>
                                </Button>
                              )}
                          <Switch
                            checked={navItem.showInNav}
                            onCheckedChange={checked => handleToggleNav(navItem, checked)}
                            aria-label={t('nav_remove_switch')}
                            className="ml-1"
                          />
                        </div>
                      </div>
                    )
                  }}
                />
              )}
      </div>

      {/* 内置页面预设区：一键开关即可加入/移出顶栏导航，并自动随界面语言切换多语言标题 */}
      {isAdminUser && (
        <div className="grid gap-3 rounded-xl border bg-card p-4 shadow-[0_1px_1px_-0.5px_rgba(0,0,0,0.035),0_3px_8px_-2px_rgba(0,0,0,0.035)] dark:shadow-none">
          <div className="grid gap-0.5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <SparklesIcon className="size-4 text-primary" />
              <span>{t('builtin_section_title')}</span>
              <Badge variant="secondary" className="tabular-nums">
                {enabledBuiltinCount}
                /
                {BUILTIN_PAGES.length}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{t('builtin_section_desc')}</p>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {BUILTIN_PAGES.map((preset) => {
              const existing = builtinPageByKey.get(preset.key)
              const enabled = Boolean(existing && existing.showInNav && !existing.isPrivate)
              const BuiltinIcon = resolvePageNavIcon(existing ?? { kind: 'link', linkUrl: preset.linkUrl, icon: preset.icon })
              const label = existing ? resolveBuiltinPageLabel(existing, routeT) : routeT(preset.routeTitleKey)
              const switchDisabled = !linkPagesLoaded || togglingBuiltinKey !== null
              return (
                <div
                  key={preset.key}
                  className={cn(
                    'flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors',
                    enabled ? 'border-primary/25 bg-primary/[0.03]' : 'bg-background/50',
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    {BuiltinIcon && (
                      <BuiltinIcon
                        className={cn('mt-0.5 size-4 shrink-0', enabled ? 'text-primary' : 'text-muted-foreground')}
                        aria-hidden
                      />
                    )}
                    <div className="grid min-w-0 gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium">{label}</span>
                        <span className="font-mono text-xs text-muted-foreground">{preset.linkUrl}</span>
                      </div>
                      <p className="line-clamp-1 text-xs text-muted-foreground">{t(preset.descKey)}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {preset.manageHref && preset.manageLabelKey && (
                      <Button variant="outline" size="sm" asChild className="hidden h-7 px-2 text-xs sm:inline-flex">
                        <Link href={preset.manageHref}>
                          {t(preset.manageLabelKey)}
                        </Link>
                      </Button>
                    )}
                    {existing && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={operationT('edit')}
                        title={operationT('edit')}
                        onClick={() => openEditDialog(existing)}
                      >
                        <PencilIcon />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={operationT('view')}
                      title={operationT('view')}
                      asChild
                    >
                      <a href={existing?.linkUrl || preset.linkUrl} target="_blank" rel="noreferrer">
                        <Eye />
                      </a>
                    </Button>
                    <Switch
                      checked={enabled}
                      disabled={switchDisabled}
                      onCheckedChange={checked => void handleToggleBuiltin(preset, checked)}
                      aria-label={`${label} - ${t('in_nav_badge')}`}
                      className="ml-1"
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 全部页面列表 */}
      <div>
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Input
              type="search"
              placeholder={t('search_pages')}
              value={queryInput}
              onChange={event => setQueryInput(event.target.value)}
              className="max-w-sm"
            />
            {isAdminUser && (
              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  id="page-manage-only-mine"
                  checked={onlyMine}
                  onCheckedChange={(checked) => {
                    setOnlyMine(checked)
                    setPage(1)
                  }}
                />
                <Label htmlFor="page-manage-only-mine">{t('only_mine')}</Label>
              </div>
            )}
          </div>
          <Button size="sm" onClick={openCreateDialog}>{t('create_page')}</Button>
        </div>
        <PageMetaDialog
          folders={folders}
          open={metaDialogOpen}
          onOpenChange={setMetaDialogOpen}
          page={editingPage}
          onPageChange={onPageChange}
        />
        <ConfirmDialog
          open={!!deletingPage}
          onOpenChange={open => !open && setDeletingPage(null)}
          title={deletingPage?.title ? operationT('delete_confirm_title', { name: deletingPage.title }) : operationT('confirm_delete')}
          description={operationT('delete_description')}
          confirmLabel={operationT('delete')}
          errorText={operationT('delete_failed')}
          confirmVariant="destructive"
          onConfirm={handleDeleteOne}
        />
        <div className="overflow-hidden rounded-xl border bg-card shadow-[0_1px_1px_-0.5px_rgba(0,0,0,0.035),0_3px_8px_-2px_rgba(0,0,0,0.035)] empty:hidden dark:shadow-none">
          {loading && (
            <div className="divide-y" aria-busy="true">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="flex items-center gap-3 px-4 py-3.5">
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/5 max-w-xs" />
                    <div className="flex gap-2">
                      <Skeleton className="h-4 w-14 rounded-md" />
                      <Skeleton className="h-4 w-20 rounded-md" />
                      <Skeleton className="h-4 w-16 rounded-md" />
                    </div>
                  </div>
                  <Skeleton className="size-8 shrink-0 rounded-md" />
                </div>
              ))}
            </div>
          )}
          {/* 加载完成后列表为空：区分「没有页面」与「没有匹配搜索的页面」 */}
          {!loading && pagesQuery.data && pages.length === 0 && (
            <Empty className="py-12">
              <EmptyDescription>{t(debouncedQueryInput ? 'empty_search' : 'empty')}</EmptyDescription>
            </Empty>
          )}
          {!loading && pages.length > 0 && (
            <div className="divide-y">
              {pages.map(pageItem => (
                <PageItem
                  key={pageItem.id}
                  page={pageItem}
                  folderName={pageItem.parentId ? folderNameById.get(pageItem.parentId) : undefined}
                  isAdminUser={isAdminUser}
                  showAuthor={isAdminUser}
                  onPageChange={onPageChange}
                  onToggleNav={handleToggleNav}
                  onRequestEditMeta={openEditDialog}
                  onRequestDelete={setDeletingPage}
                />
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center justify-center py-4">
          {total > 0 && (
            <PaginationController page={page} onPageChange={setPage} total={total} pageSize={size} />
          )}
          <PageSizeSelector
            size={size}
            onSizeChange={(nextSize) => {
              setSize(nextSize)
              setPage(1)
            }}
          />
        </div>
      </div>
    </div>
  )
}

function PageDropdownMenu({
  onPageChange,
  onRequestEditMeta,
  onRequestDelete,
  page,
}: {
  onPageChange: ({ page }: { page: Partial<PageModel> & Pick<PageModel, 'id'> }) => void
  onRequestEditMeta: (page: PageModel) => void
  onRequestDelete: (page: PageModel) => void
  page: PageModel
}) {
  const operationT = useOperationT()
  const metaT = useTranslations('Console.pages.meta')
  const errorMessageT = useErrorMessageT()

  const togglePrivate = () => {
    updatePage({ page: { id: page.id, isPrivate: !page.isPrivate } })
      .then(() => {
        toast.success(operationT('update_success'))
        onPageChange({ page: { id: page.id, isPrivate: !page.isPrivate } })
      })
      .catch((error: BaseResponseError) => toast.error(`${operationT('update_failed')}: ${errorMessageT(error)}`))
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={operationT('more')} title={operationT('more')}>
          <Ellipsis className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-36" align="end">
        {/* 链接页面与文件夹直接打开元信息弹窗；正文与 HTML 页面可进入编辑器，也可在列表直接调整元信息（如所属文件夹） */}
        {page.kind === 'link' || page.kind === 'folder'
          ? <DropdownMenuItem onClick={() => onRequestEditMeta(page)}>{operationT('edit')}</DropdownMenuItem>
          : (
              <>
                <DropdownMenuItem asChild><Link href={getPageEditUrl(page)} prefetch>{operationT('edit')}</Link></DropdownMenuItem>
                <DropdownMenuItem onClick={() => onRequestEditMeta(page)}>{metaT('edit_page')}</DropdownMenuItem>
              </>
            )}
        {page.kind !== 'folder' && (
          <DropdownMenuItem asChild><a href={getPageOpenUrl(page)} target="_blank" rel="noreferrer">{operationT(isPreview(page) ? 'preview' : 'view')}</a></DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={togglePrivate}>{operationT(page.isPrivate ? 'set_public' : 'set_private')}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onRequestDelete(page)} className="text-destructive">
          {operationT('delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

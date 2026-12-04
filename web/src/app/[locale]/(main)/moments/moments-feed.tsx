'use client'

import type { CSSProperties } from 'react'
import type {
  FriendFeedActiveFriend,
  FriendFeedGroup,
  FriendFeedItem,
  FriendFeedPublicData,
} from '@/models/friend'
import {
  ArrowUpRightIcon,
  ClockIcon,
  FilterIcon,
  FlameIcon,
  LinkIcon,
  Loader2Icon,
  RssIcon,
  SearchIcon,
  SparklesIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getPublicFriendFeed } from '@/api/friend'
import { SidebarCard } from '@/components/blog-sidebar/sidebar-card'
import { useFriendPresetTranslator } from '@/components/friends/friend-card'
import { SectionTitle, SiteShell } from '@/components/layout/site-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { tabsListVariants, tabsTriggerVariants } from '@/components/ui/tabs'
import { useDebouncedValue } from '@/hooks/use-debounce'
import { useErrorMessageT } from '@/hooks/use-translations'
import { Link } from '@/i18n/navigation'
import { cn } from '@/lib/utils'
import { formatFriendPostDate, resolveFriendPalette } from '@/models/friend'
import { mainPath } from '@/utils/common/route'

const PAGE_SIZE = 20

function extractHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host
  }
  catch {
    return rawUrl
  }
}

function dayDiffUtc(refIsoDay: string, itemIsoDay: string): number {
  const refMs = Date.parse(`${refIsoDay}T00:00:00Z`)
  const itemMs = Date.parse(`${itemIsoDay}T00:00:00Z`)
  if (!Number.isFinite(refMs) || !Number.isFinite(itemMs))
    return 9999
  return Math.floor((refMs - itemMs) / 86_400_000)
}

function FriendMiniAvatar({
  name,
  avatarUrl,
  colorKey,
  size = 'md',
}: {
  name: string
  avatarUrl?: string
  colorKey?: string
  size?: 'sm' | 'md'
}) {
  const [failed, setFailed] = useState(false)
  const palette = resolveFriendPalette(colorKey)
  const initial = (name || '?').trim().slice(0, 1).toUpperCase()
  const dim = size === 'sm' ? 'size-7 text-xs' : 'size-9 text-sm'
  const badgeStyle = {
    backgroundColor: `oklch(0.92 ${palette.c} ${palette.h})`,
    color: `oklch(0.42 ${palette.c} ${palette.h})`,
  } as CSSProperties

  if (avatarUrl && !failed) {
    return (
      // eslint-disable-next-line next/no-img-element -- 友链头像走站内代理，且需 onError 静默降级为首字母圆徽标
      <img
        src={avatarUrl}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={cn(dim, 'shrink-0 rounded-full border border-border/50 bg-muted object-cover')}
      />
    )
  }
  return (
    <span
      aria-hidden
      style={badgeStyle}
      className={cn(dim, 'inline-flex shrink-0 items-center justify-center rounded-full font-semibold')}
    >
      {initial}
    </span>
  )
}

function MomentCoverThumb({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed)
    return null
  return (
    <div className="pointer-events-none relative h-24 w-32 shrink-0 overflow-hidden rounded-xl border border-border/40 bg-muted/40 sm:h-24 sm:w-36">
      {/* eslint-disable-next-line next/no-img-element -- 外部 RSS 封面域名不可穷举，且加载失败时需直接隐藏不留破图；紧邻文章标题，使用空 alt 避免屏幕阅读器重复朗读 */}
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="size-full object-cover transition-transform duration-300 group-hover/moment:scale-[1.03]"
      />
    </div>
  )
}

function MomentCard({
  item,
  groupLabel,
  onFilterFriend,
  isFilteredFriend,
  filterOnlyLabel,
  clearFilterLabel,
}: {
  item: FriendFeedItem
  groupLabel: string
  onFilterFriend: (friend: FriendFeedItem['friend']) => void
  isFilteredFriend: boolean
  filterOnlyLabel: string
  clearFilterLabel: string
}) {
  const dateText = formatFriendPostDate(item.publishedAt) ?? ''
  const host = extractHost(item.friend.url || item.link)
  return (
    // W3C / Inclusive Components Stretched Link 模式（与首页 PostList 一致）：
    // 1. 仅在文章主标题 <h3> 内挂载主链接 <a>，通过 after:absolute after:inset-0 铺满整张卡片，
    //    让整卡任意区域均可原生点击/右键复制/中键新标签打开，同时屏幕阅读器只朗读简洁的文章标题；
    // 2. 次级交互控件（友链主页链接、只看 TA 筛选按钮）使用 relative z-10 浮于 ::after 之上，
    //    互不嵌套、互不误触，且悬停次级控件时主标题自动取消高亮，清晰区分点击目标
    <article className="surface-card group/moment relative flex flex-col gap-3 rounded-2xl bg-card p-4 transition-colors duration-150 hover:border-primary/25 focus-within:border-primary/25 sm:p-5">
      {/* 顶部：友链身份（独立次级链接，z-10 浮于整卡主链接之上） + 分组 + 日期 */}
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <a
            href={item.friend.url}
            target="_blank"
            rel="noopener noreferrer"
            className="relative z-10 flex min-w-0 items-center gap-2.5 rounded-md outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FriendMiniAvatar
              key={item.friend.avatarUrl || `friend-${item.friend.id}`}
              name={item.friend.name}
              avatarUrl={item.friend.avatarUrl}
              colorKey={item.friend.colorKey}
            />
            <span className="pangu-autospace truncate text-sm font-semibold text-foreground/90 transition-colors hover:text-primary hover:underline underline-offset-4">
              {item.friend.name}
            </span>
          </a>
          {groupLabel && (
            <Badge variant="secondary" className="h-5 shrink-0 rounded-md px-1.5 text-[11px] font-normal">
              {groupLabel}
            </Badge>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
          {dateText && <span>{dateText}</span>}
          <ArrowUpRightIcon className="size-3.5 opacity-60 transition-transform duration-150 group-hover/moment:translate-x-0.5 group-hover/moment:-translate-y-0.5 group-hover/moment:text-primary group-hover/moment:opacity-100" aria-hidden />
        </div>
      </div>

      {/* 主体：保持 static 定位使标题内 <a> 的 ::after 铺满整张 <article>；有封面时右侧展示缩略图 */}
      <div className="flex min-w-0 items-start gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h3 className="pangu-autospace line-clamp-2 text-base leading-snug font-semibold text-card-foreground sm:text-[1.0625rem]">
            <a
              href={item.link}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-sm outline-none transition-colors duration-150 after:absolute after:inset-0 after:z-0 after:rounded-2xl hover:text-primary focus-visible:text-primary focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset active:text-(--primary-active)"
            >
              {item.title}
            </a>
          </h3>
          {item.summary && (
            <p className="pangu-autospace line-clamp-3 text-sm leading-relaxed text-muted-foreground">
              {item.summary}
            </p>
          )}
        </div>
        {item.cover && <MomentCoverThumb key={item.cover} src={item.cover} />}
      </div>

      {/* 底部：来源域名 + 作者 + 只看 TA（次级按钮 z-10 浮于主链接之上） */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-foreground/8 pt-2.5 text-xs text-muted-foreground">
        <div className="flex min-w-0 items-center gap-2 truncate">
          <span className="truncate">{host}</span>
          {item.author && item.author !== item.friend.name && (
            <>
              <span aria-hidden>·</span>
              <span className="truncate">{item.author}</span>
            </>
          )}
        </div>
        <button
          type="button"
          aria-pressed={isFilteredFriend}
          onClick={() => onFilterFriend(item.friend)}
          className={cn(
            'relative z-10 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
            isFilteredFriend
              ? 'bg-primary/15 font-medium text-primary hover:bg-primary/20'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          <FilterIcon className="size-3" aria-hidden />
          {isFilteredFriend ? clearFilterLabel : filterOnlyLabel}
        </button>
      </div>
    </article>
  )
}

export function MomentsFeed({
  initialData,
  referenceDateIso,
}: {
  initialData: FriendFeedPublicData
  referenceDateIso: string
}) {
  const t = useTranslations('Moments')
  const errorMessageT = useErrorMessageT()
  const translatePreset = useFriendPresetTranslator()

  const [items, setItems] = useState<FriendFeedItem[]>(initialData.items)
  const [nextCursor, setNextCursor] = useState<string>(initialData.nextCursor)
  const [hasMore, setHasMore] = useState<boolean>(initialData.hasMore)
  const [stats, setStats] = useState(initialData.stats)
  const [groups, setGroups] = useState<FriendFeedGroup[]>(initialData.groups)
  const [activeFriends, setActiveFriends] = useState<FriendFeedActiveFriend[]>(initialData.activeFriends)

  const [selectedGroupId, setSelectedGroupId] = useState<number>(0)
  const [selectedFriend, setSelectedFriend] = useState<{ id: number, name: string } | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, 320)

  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreFailed, setLoadMoreFailed] = useState(false)
  const requestSeqRef = useRef(0)
  const didMountFilterRef = useRef(false)
  const loadingMoreRef = useRef(false)
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null)

  const resolveGroupLabel = useCallback((group: { presetKey?: FriendFeedGroup['presetKey'], name?: string }) => {
    return translatePreset.groupName(group.presetKey ?? 'custom', group.name ?? '')
  }, [translatePreset])

  const fetchFeed = useCallback(async (opts: { cursor?: string, append?: boolean, groupId: number, linkId: number, q: string }) => {
    const seq = ++requestSeqRef.current
    if (opts.append) {
      loadingMoreRef.current = true
      setLoadingMore(true)
      setLoadMoreFailed(false)
    }
    else {
      loadingMoreRef.current = false
      setLoading(true)
      setLoadingMore(false)
      setLoadMoreFailed(false)
    }

    try {
      const res = await getPublicFriendFeed({
        cursor: opts.cursor,
        size: PAGE_SIZE,
        groupId: opts.groupId || undefined,
        linkId: opts.linkId || undefined,
        q: opts.q || undefined,
      })
      if (seq !== requestSeqRef.current || !res.data)
        return
      const data = res.data
      setItems(prev => (opts.append ? [...prev, ...data.items] : data.items))
      setNextCursor(data.nextCursor || '')
      setHasMore(Boolean(data.hasMore))
      if (!opts.append && !opts.groupId && !opts.linkId && !opts.q) {
        setStats(data.stats)
        setGroups(data.groups)
        setActiveFriends(data.activeFriends)
      }
    }
    catch (err) {
      if (seq === requestSeqRef.current) {
        if (opts.append)
          setLoadMoreFailed(true)
        toast.error(errorMessageT(err))
      }
    }
    finally {
      if (seq === requestSeqRef.current) {
        loadingMoreRef.current = false
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [errorMessageT])

  // 筛选或搜索变化时重新从头拉取（首次挂载复用 SSR 首屏数据不发多余请求）
  useEffect(() => {
    if (!didMountFilterRef.current) {
      didMountFilterRef.current = true
      return
    }
    void fetchFeed({
      groupId: selectedGroupId,
      linkId: selectedFriend?.id ?? 0,
      q: debouncedSearch.trim(),
    })
  }, [selectedGroupId, selectedFriend, debouncedSearch, fetchFeed])

  const handleSelectGroup = useCallback((groupId: number) => {
    setSelectedGroupId(groupId)
    if (groupId !== 0)
      setSelectedFriend(null)
  }, [])

  const handleToggleFriend = useCallback((friend: { id: number, name: string }) => {
    setSelectedFriend((prev) => {
      const next = prev?.id === friend.id ? null : { id: friend.id, name: friend.name }
      if (next)
        setSelectedGroupId(0)
      return next
    })
  }, [])

  const handleLoadMore = useCallback(() => {
    if (!hasMore || !nextCursor || loadingMoreRef.current || loading)
      return
    void fetchFeed({
      cursor: nextCursor,
      append: true,
      groupId: selectedGroupId,
      linkId: selectedFriend?.id ?? 0,
      q: debouncedSearch.trim(),
    })
  }, [hasMore, nextCursor, loading, fetchFeed, selectedGroupId, selectedFriend, debouncedSearch])

  // 滚动到底部自动加载下一页（距视口底部 320px 时提前预拉；失败后暂停自动触发改由手动点击重试，防死循环）
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current
    if (!sentinel || !hasMore || !nextCursor || loading || loadingMore || loadMoreFailed)
      return
    if (typeof IntersectionObserver === 'undefined')
      return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(entry => entry.isIntersecting))
          handleLoadMore()
      },
      { rootMargin: '0px 0px 320px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, nextCursor, loading, loadingMore, loadMoreFailed, handleLoadMore])

  // 按时间桶分组：今天 / 昨天 / 本周 / YYYY-MM
  const buckets = useMemo(() => {
    const result: { key: string, label: string, items: FriendFeedItem[] }[] = []
    const map = new Map<string, { key: string, label: string, items: FriendFeedItem[] }>()
    for (const item of items) {
      const isoDay = formatFriendPostDate(item.publishedAt) ?? ''
      const diff = isoDay ? dayDiffUtc(referenceDateIso, isoDay) : 9999
      let key: string
      let label: string
      if (diff <= 0) {
        key = 'today'
        label = t('bucket_today')
      }
      else if (diff === 1) {
        key = 'yesterday'
        label = t('bucket_yesterday')
      }
      else if (diff <= 7) {
        key = 'week'
        label = t('bucket_week')
      }
      else if (isoDay) {
        key = isoDay.slice(0, 7)
        label = key
      }
      else {
        key = 'earlier'
        label = t('bucket_earlier')
      }
      let bucket = map.get(key)
      if (!bucket) {
        bucket = { key, label, items: [] }
        map.set(key, bucket)
        result.push(bucket)
      }
      bucket.items.push(item)
    }
    return result
  }, [items, referenceDateIso, t])

  const lastSyncedDay = formatFriendPostDate(stats.lastSyncedAt)

  const sidebar = (
    <div className="flex flex-col gap-4">
      <SidebarCard title={t('overview_title')} icon={RssIcon} contentClassName="grid gap-3">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-muted/50 px-2 py-2.5">
            <div className="text-lg font-bold text-foreground tabular-nums">{stats.totalItems}</div>
            <div className="text-[11px] text-muted-foreground">{t('stat_items')}</div>
          </div>
          <div className="rounded-xl bg-muted/50 px-2 py-2.5">
            <div className="text-lg font-bold text-foreground tabular-nums">{stats.activeFriends}</div>
            <div className="text-[11px] text-muted-foreground">{t('stat_friends')}</div>
          </div>
          <div className="rounded-xl bg-muted/50 px-2 py-2.5">
            <div className="text-lg font-bold text-primary tabular-nums">{stats.updated7d}</div>
            <div className="text-[11px] text-muted-foreground">{t('stat_7d')}</div>
          </div>
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <ClockIcon className="size-3.5" aria-hidden />
            {t('retention_hint', { cacheDays: initialData.retentionDays, maxAgeDays: initialData.maxArticleAgeDays })}
          </span>
        </div>
        {lastSyncedDay && (
          <div className="text-xs text-muted-foreground/80">
            {t('last_synced', { date: lastSyncedDay })}
          </div>
        )}
      </SidebarCard>

      {activeFriends.length > 0 && (
        <SidebarCard title={t('active_friends_title')} icon={FlameIcon} contentClassName="grid gap-1.5">
          {activeFriends.map((friend) => {
            const active = selectedFriend?.id === friend.id
            return (
              <button
                key={friend.id}
                type="button"
                onClick={() => handleToggleFriend({ id: friend.id, name: friend.name })}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors',
                  active
                    ? 'bg-primary/12 text-primary'
                    : 'hover:bg-accent/60 text-foreground/85',
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FriendMiniAvatar
                    name={friend.name}
                    avatarUrl={friend.avatarUrl}
                    colorKey={friend.colorKey}
                    size="sm"
                  />
                  <span className="pangu-autospace truncate text-sm font-medium">{friend.name}</span>
                </div>
                <Badge variant={active ? 'default' : 'secondary'} className="h-5 shrink-0 rounded-md px-1.5 text-[11px] tabular-nums">
                  {friend.itemCount}
                </Badge>
              </button>
            )
          })}
        </SidebarCard>
      )}
    </div>
  )

  return (
    <SiteShell sidebar={initialData.enabled ? sidebar : undefined}>
      <div className="flex min-w-0 flex-col gap-4">
        {/* 页头卡片 */}
        <section className="surface-card flex flex-col gap-4 rounded-2xl bg-card p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <SectionTitle as="h1" className="text-xl sm:text-2xl">{t('title')}</SectionTitle>
              <p className="pangu-autospace pl-4 text-sm text-muted-foreground">
                {t('subtitle', { friends: stats.activeFriends, maxAgeDays: initialData.maxArticleAgeDays })}
              </p>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href={mainPath.friends}>
                <UsersIcon className="size-4" aria-hidden />
                {t('to_links')}
              </Link>
            </Button>
          </div>

          {initialData.enabled && (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {/* 分组筛选胶囊 */}
              <div
                role="tablist"
                aria-label={t('filter_group')}
                className={cn(tabsListVariants({ variant: 'default' }), 'max-w-full justify-start overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden')}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedGroupId === 0}
                  data-state={selectedGroupId === 0 ? 'active' : 'inactive'}
                  onClick={() => handleSelectGroup(0)}
                  className={cn(tabsTriggerVariants({ variant: 'default' }), 'h-7 flex-none px-2.5 text-xs')}
                >
                  {t('filter_all')}
                </button>
                {groups.map((g) => {
                  const label = resolveGroupLabel(g)
                  const active = selectedGroupId === g.id
                  return (
                    <button
                      key={g.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-state={active ? 'active' : 'inactive'}
                      onClick={() => handleSelectGroup(g.id)}
                      className={cn(tabsTriggerVariants({ variant: 'default' }), 'h-7 flex-none gap-1 px-2.5 text-xs')}
                    >
                      <span>{label}</span>
                      <span className="text-[11px] opacity-65 tabular-nums">{g.itemCount}</span>
                    </button>
                  )
                })}
              </div>

              {/* 搜索框 */}
              <div className="relative w-full sm:w-60">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input
                  value={searchInput}
                  onChange={e => setSearchInput(e.target.value)}
                  placeholder={t('search_placeholder')}
                  className="h-8 pl-8 pr-7 text-xs"
                />
                {searchInput && (
                  <button
                    type="button"
                    aria-label={t('clear_search')}
                    onClick={() => setSearchInput('')}
                    className="absolute top-1/2 right-1 -translate-y-1/2 rounded-md p-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {selectedFriend && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">{t('filtering_friend')}</span>
              <Badge variant="secondary" className="gap-1.5 rounded-md pl-2 pr-1">
                <span>{selectedFriend.name}</span>
                <button
                  type="button"
                  onClick={() => setSelectedFriend(null)}
                  aria-label={t('clear_friend_filter')}
                  className="rounded-sm p-0.5 hover:bg-foreground/10"
                >
                  <XIcon className="size-3" />
                </button>
              </Badge>
            </div>
          )}
        </section>

        {/* 主体 Feed 流 */}
        {!initialData.enabled
          ? (
              <div className="surface-card rounded-2xl bg-card p-10">
                <Empty>
                  <SparklesIcon className="size-8 text-muted-foreground/60" aria-hidden />
                  <EmptyTitle>{t('disabled_title')}</EmptyTitle>
                  <EmptyDescription>{t('disabled_desc')}</EmptyDescription>
                </Empty>
              </div>
            )
          : loading
            ? (
                <div className="surface-card flex items-center justify-center gap-2 rounded-2xl bg-card p-12 text-sm text-muted-foreground">
                  <Loader2Icon className="size-4 animate-spin" aria-hidden />
                  <span>{t('loading')}</span>
                </div>
              )
            : items.length === 0
              ? (
                  <div className="surface-card rounded-2xl bg-card p-10">
                    <Empty>
                      <LinkIcon className="size-8 text-muted-foreground/60" aria-hidden />
                      <EmptyTitle>{t('empty_title')}</EmptyTitle>
                      <EmptyDescription>{t('empty_desc')}</EmptyDescription>
                    </Empty>
                  </div>
                )
              : (
                  <div className="flex flex-col gap-5">
                    {buckets.map(bucket => (
                      <section key={bucket.key} className="flex flex-col gap-3">
                        <div className="flex items-center gap-3 px-1">
                          <span className="text-xs font-semibold tracking-wide text-muted-foreground">{bucket.label}</span>
                          <div className="h-px flex-1 bg-border/60" />
                        </div>
                        <div className="flex flex-col gap-3">
                          {bucket.items.map(item => (
                            <MomentCard
                              key={item.id}
                              item={item}
                              groupLabel={resolveGroupLabel({ presetKey: item.friend.groupPresetKey, name: item.friend.groupName })}
                              onFilterFriend={handleToggleFriend}
                              isFilteredFriend={selectedFriend?.id === item.friend.id}
                              filterOnlyLabel={t('filter_only_friend')}
                              clearFilterLabel={t('clear_friend_filter')}
                            />
                          ))}
                        </div>
                      </section>
                    ))}

                    {hasMore && (
                      <div ref={loadMoreSentinelRef} className="flex justify-center pt-1">
                        {loadingMore
                          ? (
                              <div className="inline-flex h-9 items-center gap-2 text-sm text-muted-foreground">
                                <Loader2Icon className="size-4 animate-spin" aria-hidden />
                                <span>{t('loading')}</span>
                              </div>
                            )
                          : (
                              <Button
                                type="button"
                                variant="outline"
                                onClick={handleLoadMore}
                                className="min-w-40 rounded-xl"
                              >
                                {t('load_more')}
                              </Button>
                            )}
                      </div>
                    )}
                  </div>
                )}
      </div>
    </SiteShell>
  )
}

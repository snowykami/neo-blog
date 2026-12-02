'use client'

import type { FriendFeedAdminItem, FriendFeedSettings } from '@/models/friend'
import {
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  Loader2Icon,
  RefreshCwIcon,
  RssIcon,
  SearchIcon,
  Trash2Icon,
} from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import {
  adminDeleteFriendFeedItem,
  adminGetFriendFeedSettings,
  adminListFriendFeedItems,
  adminSetFriendFeedItemHidden,
  adminSyncAllFriendFeeds,
  adminUpdateFriendFeedSettings,
} from '@/api/friend'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useDebouncedValue } from '@/hooks/use-debounce'
import { formatFriendPostDate } from '@/models/friend'

interface FriendFeedSettingsFormValues {
  enabled: boolean
  retentionDays: string
  maxArticleAgeDays: string
  maxPerLink: string
  syncIntervalHours: string
}

const DEFAULT_FORM_VALUES: FriendFeedSettingsFormValues = {
  enabled: true,
  retentionDays: '90',
  maxArticleAgeDays: '180',
  maxPerLink: '100',
  syncIntervalHours: '3',
}

function toFormValues(settings: FriendFeedSettings): FriendFeedSettingsFormValues {
  return {
    enabled: settings.enabled,
    retentionDays: String(settings.retentionDays),
    maxArticleAgeDays: String(settings.maxArticleAgeDays),
    maxPerLink: String(settings.maxPerLink),
    syncIntervalHours: String(settings.syncIntervalHours),
  }
}

function validateIntRange(raw: string, min: number, max: number, message: string): true | string {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed))
    return message
  const num = Number(trimmed)
  if (!Number.isSafeInteger(num) || num < min || num > max)
    return message
  return true
}

const PAGE_SIZE = 20

export function FriendMomentsPanel() {
  const t = useTranslations('Console.friends')
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [syncingAll, setSyncingAll] = useState(false)

  const form = useForm<FriendFeedSettingsFormValues>({
    defaultValues: DEFAULT_FORM_VALUES,
  })

  const [items, setItems] = useState<FriendFeedAdminItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [hiddenFilter, setHiddenFilter] = useState<'all' | 'visible' | 'hidden'>('all')
  const [keyword, setKeyword] = useState('')
  const debouncedKeyword = useDebouncedValue(keyword, 300)
  const [loadingItems, setLoadingItems] = useState(false)
  const [busyItemId, setBusyItemId] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<FriendFeedAdminItem | null>(null)

  const itemsReqSeqRef = useRef(0)
  const prevDebouncedRef = useRef(debouncedKeyword)

  useEffect(() => {
    let active = true
    void adminGetFriendFeedSettings()
      .then((res) => {
        if (!active)
          return
        if (res.data)
          form.reset(toFormValues(res.data))
        setSettingsLoaded(true)
      })
      .catch(() => {
        if (active)
          toast.error(t('moments_load_failed'))
      })
    return () => {
      active = false
    }
  }, [form, t])

  const loadItems = useCallback(async (nextPage: number, nextHidden: 'all' | 'visible' | 'hidden', nextQuery: string) => {
    const seq = ++itemsReqSeqRef.current
    setLoadingItems(true)
    try {
      const res = await adminListFriendFeedItems({
        page: nextPage,
        size: PAGE_SIZE,
        hidden: nextHidden,
        q: nextQuery,
      })
      if (seq !== itemsReqSeqRef.current)
        return
      if (res.data) {
        setItems(res.data.items)
        setTotal(res.data.total)
      }
    }
    catch {
      if (seq === itemsReqSeqRef.current)
        toast.error(t('moments_load_failed'))
    }
    finally {
      if (seq === itemsReqSeqRef.current)
        setLoadingItems(false)
    }
  }, [t])

  useEffect(() => {
    // 防抖后的搜索词变化时，如果当前不在第 1 页则先回退第 1 页，避免发两次请求
    if (prevDebouncedRef.current !== debouncedKeyword) {
      prevDebouncedRef.current = debouncedKeyword
      if (page !== 1) {
        setPage(1)
        return
      }
    }
    void loadItems(page, hiddenFilter, debouncedKeyword)
  }, [page, hiddenFilter, debouncedKeyword, loadItems])

  const onSaveSettings = form.handleSubmit(async (values) => {
    if (!settingsLoaded)
      return
    setSavingSettings(true)
    try {
      const res = await adminUpdateFriendFeedSettings({
        enabled: values.enabled,
        retentionDays: Number(values.retentionDays.trim()),
        maxArticleAgeDays: Number(values.maxArticleAgeDays.trim()),
        maxPerLink: Number(values.maxPerLink.trim()),
        syncIntervalHours: Number(values.syncIntervalHours.trim()),
      })
      if (res.data)
        form.reset(toFormValues(res.data))
      toast.success(t('moments_settings_saved'))
      if (page !== 1)
        setPage(1)
      else
        void loadItems(1, hiddenFilter, debouncedKeyword)
    }
    catch {
      toast.error(t('moments_settings_save_failed'))
    }
    finally {
      setSavingSettings(false)
    }
  })

  const handleSyncAll = async () => {
    setSyncingAll(true)
    try {
      await adminSyncAllFriendFeeds()
      toast.success(t('moments_sync_triggered'))
    }
    catch {
      toast.error(t('moments_sync_failed'))
    }
    finally {
      setSyncingAll(false)
    }
  }

  const refreshAfterMutation = useCallback((removedFromCurrentView: boolean) => {
    if (removedFromCurrentView && items.length <= 1 && page > 1) {
      setPage(p => p - 1)
      return
    }
    void loadItems(page, hiddenFilter, debouncedKeyword)
  }, [items.length, page, hiddenFilter, debouncedKeyword, loadItems])

  const handleToggleHidden = async (item: FriendFeedAdminItem) => {
    setBusyItemId(item.id)
    try {
      await adminSetFriendFeedItemHidden(item.id, !item.hidden)
      toast.success(item.hidden ? t('moments_item_shown') : t('moments_item_hidden'))
      if (hiddenFilter === 'all') {
        setItems(prev => prev.map(it => (it.id === item.id ? { ...it, hidden: !item.hidden } : it)))
      }
      else {
        refreshAfterMutation(true)
      }
    }
    catch {
      toast.error(t('moments_item_action_failed'))
    }
    finally {
      setBusyItemId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget)
      return
    const target = deleteTarget
    setBusyItemId(target.id)
    try {
      await adminDeleteFriendFeedItem(target.id)
      setDeleteTarget(null)
      toast.success(t('moments_item_deleted'))
      refreshAfterMutation(true)
    }
    catch {
      toast.error(t('moments_item_action_failed'))
    }
    finally {
      setBusyItemId(null)
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <RssIcon className="size-4 text-primary" aria-hidden />
              {t('moments_settings_title')}
            </CardTitle>
            <CardDescription>{t('moments_settings_desc')}</CardDescription>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={handleSyncAll} disabled={syncingAll}>
            {syncingAll ? <Loader2Icon className="size-4 animate-spin" aria-hidden /> : <RefreshCwIcon className="size-4" aria-hidden />}
            {t('moments_sync_all')}
          </Button>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={onSaveSettings} className="grid gap-4">
              <FormField
                control={form.control}
                name="enabled"
                render={({ field }) => (
                  <FormItem className="flex items-center justify-between gap-4 rounded-xl border p-3.5">
                    <div className="space-y-0.5">
                      <FormLabel>{t('moments_enabled')}</FormLabel>
                      <FormDescription>{t('moments_enabled_desc')}</FormDescription>
                    </div>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} disabled={!settingsLoaded} />
                    </FormControl>
                  </FormItem>
                )}
              />

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <FormField
                  control={form.control}
                  name="retentionDays"
                  rules={{
                    validate: v => validateIntRange(v, 7, 365, t('moments_retention_days_desc')),
                  }}
                  render={({ field }) => (
                    <FormItem className="grid gap-2">
                      <FormLabel>{t('moments_retention_days')}</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          inputMode="numeric"
                          step={1}
                          min={7}
                          max={365}
                          disabled={!settingsLoaded}
                          value={field.value}
                          onChange={e => field.onChange(e.target.value)}
                        />
                      </FormControl>
                      <FormDescription>{t('moments_retention_days_desc')}</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="maxArticleAgeDays"
                  rules={{
                    validate: v => validateIntRange(v, 7, 730, t('moments_max_article_age_days_desc')),
                  }}
                  render={({ field }) => (
                    <FormItem className="grid gap-2">
                      <FormLabel>{t('moments_max_article_age_days')}</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          inputMode="numeric"
                          step={1}
                          min={7}
                          max={730}
                          disabled={!settingsLoaded}
                          value={field.value}
                          onChange={e => field.onChange(e.target.value)}
                        />
                      </FormControl>
                      <FormDescription>{t('moments_max_article_age_days_desc')}</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="maxPerLink"
                  rules={{
                    validate: v => validateIntRange(v, 1, 500, t('moments_max_per_link_desc')),
                  }}
                  render={({ field }) => (
                    <FormItem className="grid gap-2">
                      <FormLabel>{t('moments_max_per_link')}</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          inputMode="numeric"
                          step={1}
                          min={1}
                          max={500}
                          disabled={!settingsLoaded}
                          value={field.value}
                          onChange={e => field.onChange(e.target.value)}
                        />
                      </FormControl>
                      <FormDescription>{t('moments_max_per_link_desc')}</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="syncIntervalHours"
                  rules={{
                    validate: v => validateIntRange(v, 1, 24, t('moments_sync_interval_hours_desc')),
                  }}
                  render={({ field }) => (
                    <FormItem className="grid gap-2">
                      <FormLabel>{t('moments_sync_interval_hours')}</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          inputMode="numeric"
                          step={1}
                          min={1}
                          max={24}
                          disabled={!settingsLoaded}
                          value={field.value}
                          onChange={e => field.onChange(e.target.value)}
                        />
                      </FormControl>
                      <FormDescription>{t('moments_sync_interval_hours_desc')}</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="flex justify-end">
                <Button type="submit" disabled={!settingsLoaded || savingSettings}>
                  {savingSettings && <Loader2Icon className="size-4 animate-spin" aria-hidden />}
                  {t('moments_save_settings')}
                </Button>
              </div>
            </form>
          </Form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="text-base">
              {t('moments_items_title')}
              <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">
                (
                {total}
                )
              </span>
            </CardTitle>
            <CardDescription>{t('moments_items_desc')}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border p-0.5 text-xs">
              {(['all', 'visible', 'hidden'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setHiddenFilter(mode)
                    setPage(1)
                  }}
                  className={
                    hiddenFilter === mode
                      ? 'rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground'
                      : 'rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground'
                  }
                >
                  {t(`moments_filter_${mode}`)}
                </button>
              ))}
            </div>
            <div className="relative w-52">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
                placeholder={t('moments_search_placeholder')}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              disabled={loadingItems}
              onClick={() => void loadItems(page, hiddenFilter, debouncedKeyword)}
              aria-label={t('moments_sync_all')}
            >
              <RefreshCwIcon className={loadingItems ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden />
            </Button>
          </div>
        </CardHeader>

        <CardContent className="grid gap-3">
          {loadingItems
            ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                  <Loader2Icon className="size-4 animate-spin" aria-hidden />
                  <span>{t('moments_loading')}</span>
                </div>
              )
            : items.length === 0
              ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">{t('moments_items_empty')}</p>
                )
              : (
                  <div className="divide-y rounded-xl border">
                    {items.map((item) => {
                      const busy = busyItemId === item.id
                      return (
                        <div key={item.id} className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <a
                                href={item.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex min-w-0 items-center gap-1 text-sm font-medium text-foreground hover:text-primary"
                              >
                                <span className="truncate">{item.title}</span>
                                <ExternalLinkIcon className="size-3 shrink-0 opacity-60" aria-hidden />
                              </a>
                              {item.hidden && (
                                <Badge variant="secondary" className="text-[11px]">{t('moments_badge_hidden')}</Badge>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                              <span>{item.friend.name}</span>
                              <span>·</span>
                              <span>{t('moments_published_at', { date: formatFriendPostDate(item.publishedAt) ?? '-' })}</span>
                              <span>·</span>
                              <span>{t('moments_expires_at', { date: formatFriendPostDate(item.expiresAt) ?? '-' })}</span>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleToggleHidden(item)}
                            >
                              {item.hidden ? <EyeIcon className="size-3.5" aria-hidden /> : <EyeOffIcon className="size-3.5" aria-hidden />}
                              {item.hidden ? t('moments_action_show') : t('moments_action_hide')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              disabled={busy}
                              onClick={() => setDeleteTarget(item)}
                              aria-label={t('moments_action_delete')}
                            >
                              <Trash2Icon className="size-4 text-destructive" aria-hidden />
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

          {(totalPages > 1 || page > 1) && (
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span className="tabular-nums">{`${page} / ${totalPages}`}</span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page <= 1 || loadingItems}
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                >
                  {t('moments_prev_page')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages || loadingItems}
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                >
                  {t('moments_next_page')}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open)
            setDeleteTarget(null)
        }}
        title={t('moments_action_delete')}
        description={deleteTarget ? `${deleteTarget.friend.name} · ${deleteTarget.title}` : ''}
        confirmLabel={t('moments_action_delete')}
        confirmVariant="destructive"
        onConfirm={handleConfirmDelete}
      />
    </div>
  )
}

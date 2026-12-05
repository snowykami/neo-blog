'use client'
import type { StorageMirrorSyncStatus, StorageProviderConfig, StorageProviderUsage } from '@/models/file'
import { ArrowRightLeft, PlugZap, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { memo, useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { cancelStorageMirrorSync, deleteStorageProvider, getStorageMirrorSync, listStorageProviders, startStorageMirrorSync, testStorageProvider } from '@/api/file'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { CreateOrUpdateStorageDialog } from '@/components/console/create-storage-dialog'
import { isDirectStorage, StorageMigrationDialog, StorageMigrationProgress, useStorageMigration } from '@/components/console/storage-migration'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useConsoleQuery } from '@/hooks/use-console-query'
import { useCommonT, useErrorMessageT, useOperationT } from '@/hooks/use-translations'
import { formatDataSize } from '@/utils/common/datasize'

const EMPTY_USAGE: StorageProviderUsage = { files: 0, bytes: 0, pageHtmlVersions: 0 }
const EMPTY_PROVIDERS: StorageProviderConfig[] = []
const EMPTY_USAGE_MAP: Record<string, StorageProviderUsage> = {}

const StorageProviderItem = memo(({
  storage,
  primaryName,
  usage,
  canMigrate,
  mirrorSyncRunning,
  testing,
  onRequestTest,
  onRequestMirrorSync,
  onRequestEdit,
  onRequestMigrate,
  onRequestDelete,
}: {
  storage: StorageProviderConfig
  primaryName?: string
  usage: StorageProviderUsage
  canMigrate: boolean
  mirrorSyncRunning: boolean
  testing: boolean
  onRequestTest: (storage: StorageProviderConfig) => void
  onRequestMirrorSync: (storage: StorageProviderConfig) => void
  onRequestEdit: (storage: StorageProviderConfig) => void
  onRequestMigrate: (storage: StorageProviderConfig) => void
  onRequestDelete: (storage: StorageProviderConfig) => void
}) => {
  const t = useTranslations('Console.storages')
  const operationT = useOperationT()
  const commonT = useCommonT()
  const isMirror = Boolean(storage.mirrorOfId)
  const inUse = usage.files > 0 || usage.pageHtmlVersions > 0
  return (
    <div className="px-4 py-3 transition-colors hover:bg-muted/40">
      <div className="flex w-full items-center gap-3">
        {/* left */}
        <div className="flex items-center gap-3">
          <div>
            <div className="text-sm font-medium">{storage.name}</div>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <span className="text-xs text-muted-foreground">
                {commonT('id')}
                :
                {storage.id}

              </span>
              <span className="text-xs text-muted-foreground">
                {t('storage_type')}
                :
                {storage.type}
              </span>
              <span className="text-xs text-muted-foreground">
                {t('usage', { files: usage.files, size: formatDataSize({ size: usage.bytes }) })}
                {usage.pageHtmlVersions > 0 && ` · ${t('usage_pages', { n: usage.pageHtmlVersions })}`}
              </span>
              {storage.isDefault && <Badge className="text-xs">{commonT('default')}</Badge>}
              {isMirror && (
                <Badge variant="secondary" className="text-xs">
                  {t('mirror.badge', { primary: primaryName || `#${storage.mirrorOfId}` })}
                </Badge>
              )}
              <Badge variant="outline" className="text-xs" title={t(isDirectStorage(storage) ? 'direct_hint' : 'proxy_hint')}>
                {t(isDirectStorage(storage) ? 'migration.direct' : 'migration.proxy')}
              </Badge>
            </div>
          </div>
        </div>
        {/* right */}
        <div className="flex items-center ml-auto justify-end gap-2">
          <Button variant="outline" size="sm" disabled={testing} onClick={() => onRequestTest(storage)}>
            {testing ? <Spinner /> : <PlugZap className="size-4" />}
            {testing ? t('testing') : t('test_connection')}
          </Button>
          {isMirror && (
            <Button variant="outline" size="sm" disabled={mirrorSyncRunning} onClick={() => onRequestMirrorSync(storage)}>
              <RefreshCw className="size-4" />
              {t('mirror.sync_now')}
            </Button>
          )}
          {!isMirror && inUse && (
            <Button variant="outline" size="sm" disabled={!canMigrate} onClick={() => onRequestMigrate(storage)}>
              <ArrowRightLeft />
              {t('migration.migrate')}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => onRequestEdit(storage)}>
            {operationT('edit')}
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="text-red-500 hover:text-red-600"
            aria-label={operationT('delete')}
            title={operationT('delete')}
            onClick={() => onRequestDelete(storage)}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  )
})

export function StorageProviderManage() {
  const t = useTranslations('Console.storages')
  const operationT = useOperationT()
  const errorMessageT = useErrorMessageT()
  const storagesQuery = useConsoleQuery(
    ['console/storages'],
    () => listStorageProviders().then(res => ({
      providers: res.data.providers || [],
      usage: res.data.usage || {},
    })),
    { onError: error => toast.error(`${t('fetch_storages_failed')}: ${errorMessageT(error)}`) },
  )
  const storages = storagesQuery.data?.providers ?? EMPTY_PROVIDERS
  const usage = storagesQuery.data?.usage ?? EMPTY_USAGE_MAP
  const loading = storagesQuery.loading && !storagesQuery.data
  const onStorageProviderAnyChange = storagesQuery.refresh
  // 迁移结束后刷新各存储的占用
  const migration = useStorageMigration(onStorageProviderAnyChange)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingStorage, setEditingStorage] = useState<StorageProviderConfig | undefined>(undefined)
  const [migratingStorage, setMigratingStorage] = useState<StorageProviderConfig | null>(null)
  const [deletingStorage, setDeletingStorage] = useState<StorageProviderConfig | null>(null)
  const [testingId, setTestingId] = useState<number | null>(null)
  const [mirrorSync, setMirrorSync] = useState<StorageMirrorSyncStatus | null>(null)

  const refreshMirrorSync = useCallback(async () => {
    try {
      const res = await getStorageMirrorSync()
      setMirrorSync(res.data.sync)
    }
    catch {
      // 轮询失败时保留上一次进度
    }
  }, [])

  useEffect(() => {
    void refreshMirrorSync()
  }, [refreshMirrorSync])

  const mirrorSyncRunning = mirrorSync?.state === 'running'

  useEffect(() => {
    if (!mirrorSyncRunning)
      return
    const timer = setInterval(() => void refreshMirrorSync(), 1500)
    return () => clearInterval(timer)
  }, [mirrorSyncRunning, refreshMirrorSync])

  const handleMirrorSync = useCallback(async (storage: StorageProviderConfig) => {
    try {
      const res = await startStorageMirrorSync({ mirrorProviderId: storage.id })
      setMirrorSync(res.data)
      toast.success(t('mirror.sync_started'))
    }
    catch (err) {
      const detail = errorMessageT(err)
      toast.error(detail ? `${t('mirror.sync_failed')}: ${detail}` : t('mirror.sync_failed'))
    }
  }, [errorMessageT, t])

  const handleCancelMirrorSync = useCallback(async () => {
    try {
      await cancelStorageMirrorSync()
      toast.success(t('mirror.sync_canceled'))
      void refreshMirrorSync()
    }
    catch (err) {
      toast.error(errorMessageT(err))
    }
  }, [errorMessageT, refreshMirrorSync, t])

  const handleTestOne = useCallback(async (storage: StorageProviderConfig) => {
    setTestingId(storage.id)
    try {
      const res = await testStorageProvider({ provider: storage })
      toast.success(t('test_success', { latency: res.data.latencyMs }))
    }
    catch (err) {
      const detail = errorMessageT(err)
      toast.error(detail ? `${t('test_failed')}: ${detail}` : t('test_failed'))
    }
    finally {
      setTestingId(current => (current === storage.id ? null : current))
    }
  }, [errorMessageT, t])

  const openCreateDialog = useCallback(() => {
    setEditingStorage(undefined)
    setDialogOpen(true)
  }, [])

  const openEditDialog = useCallback((storage: StorageProviderConfig) => {
    setEditingStorage(storage)
    setDialogOpen(true)
  }, [])

  const handleMigrationStarted = useCallback(() => {
    setMigratingStorage(null)
    migration.refresh()
  }, [migration.refresh])

  const handleDeleteOne = useCallback(async () => {
    if (!deletingStorage)
      return
    await deleteStorageProvider({ id: deletingStorage.id })
    toast.success(operationT('delete_success'))
    onStorageProviderAnyChange()
  }, [deletingStorage, operationT, onStorageProviderAnyChange])

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between mb-4 gap-3">
        {/* left header */}
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={openCreateDialog}>{operationT('create')}</Button>
          </div>
        </div>
        {/* right header */}
        <div className="flex items-center gap-4 w-full sm:w-auto justify-end">
          <div className="flex items-center gap-2"></div>
        </div>
      </div>
      <CreateOrUpdateStorageDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        initStorageProvider={editingStorage}
        allProviders={storages}
        onCreate={onStorageProviderAnyChange}
      />
      <StorageMigrationDialog
        open={!!migratingStorage}
        onOpenChange={open => !open && setMigratingStorage(null)}
        source={migratingStorage ?? undefined}
        usage={migratingStorage ? (usage[migratingStorage.id] ?? EMPTY_USAGE) : undefined}
        onStarted={handleMigrationStarted}
      />
      <ConfirmDialog
        open={!!deletingStorage}
        onOpenChange={open => !open && setDeletingStorage(null)}
        title={deletingStorage?.name ? operationT('delete_confirm_title', { name: deletingStorage.name }) : operationT('confirm_delete')}
        description={operationT('delete_description')}
        confirmLabel={operationT('delete')}
        errorText={operationT('delete_failed')}
        confirmVariant="destructive"
        onConfirm={handleDeleteOne}
      />
      {migration.status && (
        <StorageMigrationProgress status={migration.status} providers={storages} onChange={migration.refresh} />
      )}
      {mirrorSync && (
        <Card className="mb-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              {t('mirror.sync_title', {
                primary: storages.find(p => p.id === mirrorSync.primaryId)?.name ?? `#${mirrorSync.primaryId}`,
                mirror: storages.find(p => p.id === mirrorSync.mirrorId)?.name ?? `#${mirrorSync.mirrorId}`,
              })}
            </CardTitle>
            <CardDescription className="text-xs">
              {t('mirror.sync_summary', {
                done: mirrorSync.done,
                total: mirrorSync.objects,
                copied: mirrorSync.copied,
                skipped: mirrorSync.skipped,
                failed: mirrorSync.failed,
              })}
            </CardDescription>
            <CardAction className="flex items-center gap-2">
              <Badge variant={mirrorSync.state === 'failed' ? 'destructive' : mirrorSync.state === 'done' ? 'default' : 'secondary'}>
                {t(`migration.state.${mirrorSync.state}`)}
              </Badge>
              {mirrorSyncRunning && (
                <Button size="sm" variant="outline" onClick={handleCancelMirrorSync}>
                  {operationT('cancel')}
                </Button>
              )}
            </CardAction>
          </CardHeader>
          <CardContent className="grid gap-2">
            <Progress value={mirrorSync.objects > 0 ? Math.round((mirrorSync.done / mirrorSync.objects) * 100) : (mirrorSync.state === 'done' ? 100 : 0)} />
            {mirrorSync.errors?.length > 0 && (
              <p className="text-xs text-destructive break-all">{mirrorSync.errors[mirrorSync.errors.length - 1]}</p>
            )}
          </CardContent>
        </Card>
      )}
      <div className="overflow-hidden rounded-xl border bg-card divide-y shadow-[0_1px_1px_-0.5px_rgba(0,0,0,0.035),0_3px_8px_-2px_rgba(0,0,0,0.035)] empty:hidden dark:shadow-none">
        {loading && (
          <div className="divide-y" aria-busy="true" aria-label={t('loading')}>
            {Array.from({ length: 3 }, (_, idx) => (
              <div key={idx} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="space-y-2">
                  <Skeleton className="h-4 w-32" />
                  <div className="flex gap-2">
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="h-3 w-20" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Skeleton className="h-8 w-14 rounded-md" />
                  <Skeleton className="size-8 rounded-md" />
                </div>
              </div>
            ))}
          </div>
        )}
        {!loading && storages.length === 0 && (
          <Empty className="py-10">
            <EmptyDescription>{t('no_storages')}</EmptyDescription>
          </Empty>
        )}
        {!loading && storages.map(storage => (
          <div id={`storage-${storage.id}`} key={storage.id}>
            <StorageProviderItem
              storage={storage}
              primaryName={storage.mirrorOfId ? storages.find(p => p.id === storage.mirrorOfId)?.name : undefined}
              usage={usage[storage.id] ?? EMPTY_USAGE}
              canMigrate={storages.filter(p => !p.mirrorOfId).length > 1 && !migration.running}
              mirrorSyncRunning={mirrorSyncRunning}
              testing={testingId === storage.id}
              onRequestTest={handleTestOne}
              onRequestMirrorSync={handleMirrorSync}
              onRequestEdit={openEditDialog}
              onRequestMigrate={setMigratingStorage}
              onRequestDelete={setDeletingStorage}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

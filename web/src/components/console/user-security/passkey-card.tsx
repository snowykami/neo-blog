'use client'

import type { PasskeyItem } from '@/api/passkey'
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser'
import {
  AlertTriangleIcon,
  CheckIcon,
  CloudIcon,
  KeyRoundIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  beginPasskeyRegistration,
  deletePasskey,
  finishPasskeyRegistration,
  listPasskeys,
  renamePasskey,
} from '@/api/passkey'
import { Popconfirm } from '@/components/common/popconfirm'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { useErrorMessageT } from '@/hooks/use-translations'

function readWebAuthnErrorMeta(err: unknown): { name: string, code: string } {
  if (!err || typeof err !== 'object')
    return { name: '', code: '' }
  const obj = err as { name?: unknown, code?: unknown }
  return {
    name: typeof obj.name === 'string' ? obj.name : '',
    code: typeof obj.code === 'string' ? obj.code : '',
  }
}

function guessDefaultDeviceName(): string {
  if (typeof navigator === 'undefined')
    return 'Passkey'
  const ua = navigator.userAgent
  if (/iPhone/i.test(ua))
    return 'iPhone'
  if (/iPad/i.test(ua))
    return 'iPad'
  if (/Macintosh|Mac OS X/i.test(ua))
    return 'Mac'
  if (/Windows/i.test(ua))
    return 'Windows'
  if (/Android/i.test(ua))
    return 'Android'
  if (/Linux/i.test(ua))
    return 'Linux'
  return 'Passkey'
}

export function PasskeyCard() {
  const t = useTranslations('Console.user_security.passkey')
  const errorMessageT = useErrorMessageT()
  const format = useFormatter()

  const [supported, setSupported] = useState(true)
  const [items, setItems] = useState<PasskeyItem[]>([])
  const [loading, setLoading] = useState(true)

  const [addOpen, setAddOpen] = useState(false)
  const [deviceName, setDeviceName] = useState('')
  const [registering, setRegistering] = useState(false)

  const [editingId, setEditingId] = useState<number | null>(null)
  const [editingName, setEditingName] = useState('')
  const [renaming, setRenaming] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await listPasskeys()
      setItems(res.data.passkeys ?? [])
    }
    catch (err) {
      toast.error(errorMessageT(err))
    }
    finally {
      setLoading(false)
    }
  }, [errorMessageT])

  useEffect(() => {
    setSupported(typeof window !== 'undefined' && window.isSecureContext && browserSupportsWebAuthn())
    void load()
  }, [load])

  const handleOpenAdd = () => {
    setDeviceName(guessDefaultDeviceName())
    setAddOpen(true)
  }

  const handleRegister = async () => {
    setRegistering(true)
    try {
      const beginRes = await beginPasskeyRegistration()
      const { sessionKey, options } = beginRes.data
      const attestation = await startRegistration({ optionsJSON: options })
      const finishRes = await finishPasskeyRegistration(
        sessionKey,
        deviceName.trim() || guessDefaultDeviceName(),
        attestation,
      )
      setItems(prev => [finishRes.data, ...prev])
      setAddOpen(false)
      toast.success(t('register_success'))
    }
    catch (err) {
      const { name, code } = readWebAuthnErrorMeta(err)
      if (name === 'NotAllowedError' || name === 'AbortError') {
        toast.info(t('register_cancelled'))
      }
      else if (name === 'InvalidStateError' || code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') {
        toast.error(t('already_registered'))
      }
      else if (name === 'SecurityError') {
        toast.error(t('unsupported'))
      }
      else {
        const msg = errorMessageT(err)
        toast.error(msg ? `${t('register_failed')}: ${msg}` : t('register_failed'))
      }
    }
    finally {
      setRegistering(false)
    }
  }

  const handleSaveRename = async (id: number, originalName: string) => {
    if (renaming)
      return
    const trimmed = editingName.trim()
    if (!trimmed) {
      toast.error(t('name_required'))
      return
    }
    if (trimmed === originalName) {
      setEditingId(null)
      return
    }
    setRenaming(true)
    try {
      await renamePasskey(id, trimmed)
      setItems(prev => prev.map(item => (item.id === id ? { ...item, name: trimmed } : item)))
      setEditingId(null)
      toast.success(t('rename_success'))
    }
    catch (err) {
      const msg = errorMessageT(err)
      toast.error(msg ? `${t('rename_failed')}: ${msg}` : t('rename_failed'))
    }
    finally {
      setRenaming(false)
    }
  }

  const handleDelete = async (id: number) => {
    await deletePasskey(id)
    setItems(prev => prev.filter(item => item.id !== id))
    toast.success(t('delete_success'))
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyRoundIcon className="size-4 text-primary" />
              {t('title')}
            </CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!supported || registering || loading}
            onClick={handleOpenAdd}
            className="gap-1.5"
          >
            <PlusIcon className="size-4" />
            {t('add')}
          </Button>
        </CardHeader>
        <CardContent>
          {!supported && (
            <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              {t('unsupported')}
            </p>
          )}
          {loading
            ? (
                <div className="grid gap-2">
                  <Skeleton className="h-14 w-full rounded-lg" />
                </div>
              )
            : items.length === 0
              ? (
                  <p className="text-sm text-muted-foreground">{t('empty')}</p>
                )
              : (
                  <div className="grid gap-2.5">
                    {items.map((item) => {
                      const isEditing = editingId === item.id
                      return (
                        <div
                          key={item.id}
                          className="flex w-full items-center justify-between gap-3 rounded-lg border bg-background px-3.5 py-2.5"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                              <KeyRoundIcon className="size-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                              {isEditing
                                ? (
                                    <div className="flex min-w-0 items-center gap-1.5">
                                      <Input
                                        autoFocus
                                        disabled={renaming}
                                        value={editingName}
                                        onChange={e => setEditingName(e.target.value)}
                                        maxLength={64}
                                        className="h-8 min-w-0 flex-1 sm:max-w-56 text-sm"
                                        onKeyDown={(e) => {
                                          if (e.nativeEvent.isComposing || renaming)
                                            return
                                          if (e.key === 'Enter')
                                            void handleSaveRename(item.id, item.name)
                                          else if (e.key === 'Escape')
                                            setEditingId(null)
                                        }}
                                      />
                                      <Button
                                        type="button"
                                        size="icon"
                                        variant="ghost"
                                        className="size-8 shrink-0"
                                        disabled={renaming}
                                        onClick={() => void handleSaveRename(item.id, item.name)}
                                        aria-label={t('save')}
                                      >
                                        {renaming ? <Loader2Icon className="size-4 animate-spin" /> : <CheckIcon className="size-4" />}
                                      </Button>
                                      <Button
                                        type="button"
                                        size="icon"
                                        variant="ghost"
                                        className="size-8 shrink-0"
                                        disabled={renaming}
                                        onClick={() => setEditingId(null)}
                                        aria-label={t('cancel')}
                                      >
                                        <XIcon className="size-4" />
                                      </Button>
                                    </div>
                                  )
                                : (
                                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                                      <span className="truncate text-sm font-medium">{item.name}</span>
                                      {item.backupState && (
                                        <Badge variant="secondary" className="gap-1 text-[11px]">
                                          <CloudIcon className="size-3" />
                                          {t('synced')}
                                        </Badge>
                                      )}
                                      {item.cloneWarning && (
                                        <Badge variant="destructive" className="gap-1 text-[11px]">
                                          <AlertTriangleIcon className="size-3" />
                                          {t('clone_warning')}
                                        </Badge>
                                      )}
                                    </div>
                                  )}
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                                <span>
                                  {t('created_at', {
                                    date: format.dateTime(new Date(item.createdAt), { dateStyle: 'medium' }),
                                  })}
                                </span>
                                <span>
                                  {item.lastUsedAt
                                    ? t('last_used_at', {
                                        date: format.dateTime(new Date(item.lastUsedAt), { dateStyle: 'medium', timeStyle: 'short' }),
                                      })
                                    : t('never_used')}
                                </span>
                              </div>
                            </div>
                          </div>

                          {!isEditing && (
                            <div className="flex shrink-0 items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-8 text-muted-foreground"
                                onClick={() => {
                                  setEditingId(item.id)
                                  setEditingName(item.name)
                                }}
                                aria-label={t('rename')}
                                title={t('rename')}
                              >
                                <PencilIcon className="size-4" />
                              </Button>
                              <Popconfirm
                                title={t('confirm_delete')}
                                description={t('confirm_delete_desc', { name: item.name })}
                                confirmText={t('delete')}
                                errorText={t('delete_failed')}
                                destructive
                                onConfirm={() => handleDelete(item.id)}
                              >
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-8 text-destructive hover:text-destructive"
                                  aria-label={t('delete')}
                                  title={t('delete')}
                                >
                                  <Trash2Icon className="size-4" />
                                </Button>
                              </Popconfirm>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
        </CardContent>
      </Card>

      <Dialog open={addOpen} onOpenChange={open => !registering && setAddOpen(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('add_dialog_title')}</DialogTitle>
            <DialogDescription>{t('add_dialog_desc')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-2">
            <Label htmlFor="passkey-device-name">{t('device_name_label')}</Label>
            <Input
              id="passkey-device-name"
              value={deviceName}
              onChange={e => setDeviceName(e.target.value)}
              placeholder={t('device_name_placeholder')}
              maxLength={64}
              disabled={registering}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing)
                  return
                if (e.key === 'Enter' && !registering)
                  void handleRegister()
              }}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={registering} onClick={() => setAddOpen(false)}>
              {t('cancel')}
            </Button>
            <Button type="button" disabled={registering} onClick={() => void handleRegister()}>
              {registering && <Loader2Icon className="mr-1.5 size-4 animate-spin" />}
              {t('continue_register')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

'use client'

import type { ContentTranslation, TranslationTargetType } from '@/models/translation'
import { LanguagesIcon } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { deleteContentTranslationForEdit, listContentTranslationsForEdit, saveContentTranslationManual } from '@/api/translation'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DeleteButtonWithPopconfirm } from '@/components/common/delete-button-with-popconfirm'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useOperationT } from '@/hooks/use-translations'
import { CONTENT_TRANSLATION_LANGUAGES, formatTranslationLangName, localeToTranslationLang } from '@/models/translation'

interface Props {
  target: Exclude<TranslationTargetType, 'post' | 'page'>
  id: number
  title: string
  description?: string
}

export function MetadataTranslations(props: Props) {
  const t = useTranslations('Console.editor.translation')
  const operationT = useOperationT()
  const [dirty, setDirty] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const changeOpen = (value: boolean) => {
    if (busy)
      return
    if (!value && dirty) {
      setConfirmDiscard(true)
      return
    }
    setOpen(value)
  }
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="icon-sm" title={t('title')} aria-label={`${t('title')} · ${props.title}`}>
          <LanguagesIcon />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">{`${t('title')} · ${props.title}`}</DialogTitle>
          <DialogDescription>{t('metadata_hint')}</DialogDescription>
        </DialogHeader>
        {open && <MetadataForm {...props} setBusy={setBusy} busy={busy} setDirty={setDirty} />}
        {confirmDiscard && (
          <ConfirmDialog
            open={confirmDiscard}
            onOpenChange={setConfirmDiscard}
            title={operationT('unsaved_changes')}
            confirmLabel={operationT('discard_changes')}
            onConfirm={() => {
              setDirty(false)
              setConfirmDiscard(false)
              setOpen(false)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function MetadataForm({ id, target, title, description, busy, setBusy, setDirty }: Props & { busy: boolean, setBusy: (busy: boolean) => void, setDirty: (dirty: boolean) => void }) {
  const t = useTranslations('Console.editor.translation')
  const locale = useLocale()
  const [rows, setRows] = useState<ContentTranslation[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [lang, setLang] = useState<string>(() => localeToTranslationLang(locale) === 'en' ? 'zh' : 'en')
  const form = useForm({ defaultValues: { title: '', description: '' } })
  const { reset } = form
  const current = rows?.find(row => row.targetLang === lang)
  const dirty = form.formState.isDirty

  useEffect(() => {
    setDirty(dirty)
  }, [dirty, setDirty])

  useEffect(() => {
    let active = true
    listContentTranslationsForEdit(target, id).then(({ data }) => {
      if (active)
        setRows(data.translations)
    }).catch(() => {
      if (active)
        setFailed(true)
    })
    return () => {
      active = false
    }
  }, [target, id])

  useEffect(() => {
    reset({ title: current?.title ?? '', description: current?.description ?? '' })
  }, [current, reset])

  if (failed)
    return <p role="alert">{t('load_failed')}</p>
  if (!rows)
    return <p role="status">{t('loading')}</p>

  const save = form.handleSubmit(async (values) => {
    setBusy(true)
    try {
      const { data } = await saveContentTranslationManual(target, id, lang, { ...values, content: '' })
      setRows([...rows.filter(row => row.targetLang !== lang), data])
      toast.success(t('save_success'))
    }
    catch {
      toast.error(t('save_failed'))
    }
    finally {
      setBusy(false)
    }
  })

  const remove = async () => {
    setBusy(true)
    try {
      await deleteContentTranslationForEdit(target, id, lang)
      setRows(rows.filter(row => row.targetLang !== lang))
      toast.success(t('delete_success'))
    }
    finally {
      setBusy(false)
    }
  }

  const langName = formatTranslationLangName(lang, locale)
  return (
    <Form {...form}>
      <form onSubmit={save} className="grid gap-4">
        <Select value={lang} onValueChange={setLang} disabled={busy || dirty}>
          <SelectTrigger className="w-full" aria-label={t('title')}><SelectValue /></SelectTrigger>
          <SelectContent>
            {CONTENT_TRANSLATION_LANGUAGES.map((code) => {
              const item = rows.find(row => row.targetLang === code)
              return (
                <SelectItem key={code} value={code}>
                  {formatTranslationLangName(code, locale)}
                  {' · '}
                  {item ? t(item.isManual ? 'badge_manual' : 'ai_translate') : t('status_missing')}
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
        {current?.isStale && <p className="text-sm text-muted-foreground">{t('status_stale')}</p>}
        <FormField
          control={form.control}
          name="title"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t(target === 'page_meta' ? 'field_title' : 'field_name')}</FormLabel>
              <FormControl><Input {...field} placeholder={title} maxLength={120} disabled={busy} /></FormControl>
            </FormItem>
          )}
        />
        {target !== 'label' && (
          <FormField
            control={form.control}
            name="description"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('field_description')}</FormLabel>
                <FormControl><Textarea {...field} placeholder={description} maxLength={500} disabled={busy} /></FormControl>
              </FormItem>
            )}
          />
        )}
        <div className="flex items-center justify-end gap-3">
          {current && !busy && !dirty && (
            <DeleteButtonWithPopconfirm name={langName} description={t('delete_confirm_desc', { lang: langName })} onDelete={remove} />
          )}
          {dirty && <Button type="button" variant="ghost" disabled={busy} onClick={() => reset()}>{t('cancel')}</Button>}
          <Button type="submit" disabled={busy || (!form.watch('title').trim() && !form.watch('description').trim())}>{t('save_manual')}</Button>
        </div>
      </form>
    </Form>
  )
}

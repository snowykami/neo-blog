'use client'

import type { ContentTranslation, ContentTranslationListResp, ContentTranslationTargetType } from '@/models/translation'
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  InfoIcon,
  LanguagesIcon,
  Loader2Icon,
  PencilIcon,
  RefreshCwIcon,
  SparklesIcon,
  Trash2Icon,
} from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  deleteContentTranslationForEdit,
  generateContentTranslationForEdit,
  listContentTranslationsForEdit,
  saveContentTranslationManual,
  updateContentSourceLanguage,
} from '@/api/translation'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { CONTENT_TRANSLATION_LANGUAGES, formatTranslationLangName } from '@/models/translation'

export interface EditorTranslationSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: ContentTranslationTargetType
  docId: number
  readOnly?: boolean
  isUnpublished?: boolean
  hasUnpublishedChanges?: boolean
}

interface EditingDraft {
  lang: string
  title: string
  description: string
  content: string
  sourceLang: string
}

export function EditorTranslationSheet({
  open,
  onOpenChange,
  target,
  docId,
  readOnly = false,
  isUnpublished = false,
  hasUnpublishedChanges = false,
}: EditorTranslationSheetProps) {
  const t = useTranslations('Console.editor.translation')
  const locale = useLocale()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<ContentTranslationListResp | null>(null)
  const [busyLang, setBusyLang] = useState<string | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [editing, setEditing] = useState<EditingDraft | null>(null)
  const [savingManual, setSavingManual] = useState(false)
  const [savingSourceLang, setSavingSourceLang] = useState(false)
  const [deleteTargetLang, setDeleteTargetLang] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await listContentTranslationsForEdit(target, docId)
      setData(res.data ?? null)
    }
    catch {
      toast.error(t('load_failed'))
    }
    finally {
      setLoading(false)
    }
  }, [docId, t, target])

  useEffect(() => {
    if (open) {
      setEditing(null)
      setDeleteTargetLang(null)
      void load()
    }
  }, [load, open])

  const byLang = useMemo(() => {
    const map = new Map<string, ContentTranslation>()
    for (const item of data?.translations ?? [])
      map.set(item.targetLang, item)
    return map
  }, [data])

  const supportedLangs = data?.supportedLanguages?.length
    ? data.supportedLanguages
    : [...CONTENT_TRANSLATION_LANGUAGES]

  const aiAvailable = Boolean(data?.aiAvailable)
  const sourceLanguage = data?.sourceLanguage || ''
  const anyBusy = batchBusy || busyLang !== null || savingManual || savingSourceLang

  const handleChangeSourceLang = async (value: string) => {
    const nextLang = value === 'auto' ? '' : value
    setSavingSourceLang(true)
    try {
      await updateContentSourceLanguage(target, docId, nextLang)
      setEditing(null)
      toast.success(t('source_lang_saved'))
      await load()
    }
    catch {
      toast.error(t('source_lang_failed'))
    }
    finally {
      setSavingSourceLang(false)
    }
  }

  const handleGenerate = async (lang: string, force: boolean) => {
    setBusyLang(lang)
    try {
      const res = await generateContentTranslationForEdit(target, docId, lang, force)
      if (res.data?.sameLanguage) {
        toast.info(t('same_language', { lang: formatTranslationLangName(lang, locale) }))
      }
      else {
        toast.success(t('generate_success', { lang: formatTranslationLangName(lang, locale) }))
      }
      await load()
    }
    catch {
      toast.error(t('generate_failed'))
    }
    finally {
      setBusyLang(null)
    }
  }

  const handleGenerateAll = async () => {
    setBatchBusy(true)
    let okCount = 0
    let failCount = 0
    try {
      for (const lang of supportedLangs) {
        if (sourceLanguage && lang === sourceLanguage)
          continue
        const existing = byLang.get(lang)
        // 已有最新译文或人工精修译文时跳过，避免覆盖人工版本与浪费预算
        if (existing && (!existing.isStale || existing.isManual))
          continue
        setBusyLang(lang)
        try {
          const res = await generateContentTranslationForEdit(target, docId, lang, true)
          if (res.data && !res.data.sameLanguage)
            okCount++
        }
        catch {
          failCount++
        }
      }
      await load()
      if (failCount > 0)
        toast.warning(t('batch_partial', { ok: okCount, failed: failCount }))
      else
        toast.success(t('batch_done', { count: okCount }))
    }
    finally {
      setBusyLang(null)
      setBatchBusy(false)
    }
  }

  const handleStartEdit = (lang: string) => {
    const existing = byLang.get(lang)
    setEditing({
      lang,
      title: existing?.title ?? '',
      description: existing?.description ?? '',
      content: existing?.content ?? '',
      sourceLang: existing?.sourceLang ?? '',
    })
  }

  const handleSaveManual = async () => {
    if (!editing)
      return
    if (!editing.title.trim() && !editing.content.trim()) {
      toast.error(t('validation_empty'))
      return
    }
    setSavingManual(true)
    try {
      await saveContentTranslationManual(target, docId, editing.lang, {
        title: editing.title,
        description: editing.description,
        content: editing.content,
        sourceLang: editing.sourceLang,
      })
      toast.success(t('save_success'))
      setEditing(null)
      await load()
    }
    catch {
      toast.error(t('save_failed'))
    }
    finally {
      setSavingManual(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTargetLang)
      return
    const lang = deleteTargetLang
    setBusyLang(lang)
    try {
      await deleteContentTranslationForEdit(target, docId, lang)
      toast.success(t('delete_success'))
      if (editing?.lang === lang)
        setEditing(null)
      setDeleteTargetLang(null)
      await load()
    }
    catch {
      toast.error(t('delete_failed'))
    }
    finally {
      setBusyLang(null)
    }
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
          <SheetHeader className="border-b px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
              <div className="space-y-1">
                <SheetTitle className="flex items-center gap-2 text-base">
                  <LanguagesIcon className="size-4 text-primary" />
                  {t('title')}
                </SheetTitle>
                <SheetDescription className="text-xs">
                  {t('description')}
                </SheetDescription>
              </div>
              {!readOnly && aiAvailable && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={loading || anyBusy || isUnpublished}
                  onClick={handleGenerateAll}
                  className="shrink-0 gap-1.5"
                >
                  {batchBusy ? <Loader2Icon className="size-3.5 animate-spin" /> : <SparklesIcon className="size-3.5" />}
                  {t('translate_all')}
                </Button>
              )}
            </div>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {(isUnpublished || hasUnpublishedChanges) && (
              <div className="mb-3 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-700 dark:text-amber-300">
                <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
                <span>{isUnpublished ? t('unpublished_warning') : t('draft_changes_notice')}</span>
              </div>
            )}

            {data && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5">
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-foreground/90">{t('source_lang_label')}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {data.sourceLanguageManual
                      ? t('source_lang_manual_hint')
                      : sourceLanguage
                        ? t('source_lang_auto_detected', { lang: formatTranslationLangName(sourceLanguage, locale) })
                        : t('source_lang_auto_unknown')}
                  </div>
                </div>
                <Select
                  value={data.sourceLanguageManual && sourceLanguage && supportedLangs.includes(sourceLanguage) ? sourceLanguage : 'auto'}
                  onValueChange={handleChangeSourceLang}
                  disabled={readOnly || anyBusy}
                >
                  <SelectTrigger className="h-8 w-full text-xs sm:w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t('source_lang_auto')}</SelectItem>
                    {supportedLangs.map(lang => (
                      <SelectItem key={lang} value={lang}>
                        {`${formatTranslationLangName(lang, locale)} (${lang})`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {loading && !data
              ? (
                  <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
                    <Loader2Icon className="mr-2 size-4 animate-spin" />
                    {t('loading')}
                  </div>
                )
              : (
                  <div className="grid gap-3">
                    {supportedLangs.map((lang) => {
                      const item = byLang.get(lang)
                      const isBusy = busyLang === lang
                      const isEditingThis = editing?.lang === lang
                      const isSourceLang = Boolean(sourceLanguage && lang === sourceLanguage)
                      const langName = formatTranslationLangName(lang, locale)

                      return (
                        <div key={lang} className="rounded-xl border border-border/70 bg-card/60 p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium">{langName}</span>
                              <span className="text-xs text-muted-foreground">{lang}</span>
                              {isSourceLang && (
                                <Badge variant="secondary" className="text-[11px] text-primary">
                                  {t('badge_source_lang')}
                                </Badge>
                              )}
                              {!item && !isSourceLang && (
                                <Badge variant="outline" className="text-[11px] text-muted-foreground">
                                  {t('status_missing')}
                                </Badge>
                              )}
                              {item && !item.isStale && (
                                <Badge variant="secondary" className="gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                                  <CheckCircle2Icon className="size-3" />
                                  {t('status_fresh')}
                                </Badge>
                              )}
                              {item?.isStale && (
                                <Badge variant="outline" className="gap-1 border-amber-500/40 text-[11px] text-amber-600 dark:text-amber-400">
                                  <AlertTriangleIcon className="size-3" />
                                  {t('status_stale')}
                                </Badge>
                              )}
                              {item?.isManual && (
                                <Badge variant="secondary" className="text-[11px]">
                                  {t('badge_manual')}
                                </Badge>
                              )}
                            </div>

                            {!readOnly && (!isSourceLang || item) && (
                              <div className="flex items-center gap-1">
                                {!isSourceLang && aiAvailable && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant={item ? 'ghost' : 'secondary'}
                                    className="h-7 gap-1 px-2 text-xs"
                                    disabled={anyBusy || isUnpublished}
                                    onClick={() => handleGenerate(lang, Boolean(item))}
                                  >
                                    {isBusy
                                      ? <Loader2Icon className="size-3.5 animate-spin" />
                                      : item
                                        ? <RefreshCwIcon className="size-3.5" />
                                        : <SparklesIcon className="size-3.5" />}
                                    {item ? t('retranslate') : t('ai_translate')}
                                  </Button>
                                )}
                                {!isSourceLang && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 gap-1 px-2 text-xs"
                                    disabled={anyBusy}
                                    onClick={() => isEditingThis ? setEditing(null) : handleStartEdit(lang)}
                                  >
                                    <PencilIcon className="size-3.5" />
                                    {isEditingThis ? t('cancel') : t('edit')}
                                  </Button>
                                )}
                                {item && (
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="size-7 text-muted-foreground hover:text-destructive"
                                    disabled={anyBusy}
                                    onClick={() => setDeleteTargetLang(lang)}
                                    aria-label={t('delete')}
                                  >
                                    <Trash2Icon className="size-3.5" />
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>

                          {item && !isEditingThis && (
                            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                              {item.title && <p className="truncate font-medium text-foreground/85">{item.title}</p>}
                              {item.description && <p className="line-clamp-2">{item.description}</p>}
                            </div>
                          )}

                          {isEditingThis && editing && (
                            <div className="mt-3 grid gap-3 border-t border-border/60 pt-3">
                              <div className="grid gap-1.5">
                                <Label className="text-xs">{t('field_title')}</Label>
                                <Input
                                  value={editing.title}
                                  onChange={e => setEditing({ ...editing, title: e.target.value })}
                                  className="h-8 text-sm"
                                />
                              </div>
                              <div className="grid gap-1.5">
                                <Label className="text-xs">{t('field_description')}</Label>
                                <Textarea
                                  value={editing.description}
                                  onChange={e => setEditing({ ...editing, description: e.target.value })}
                                  rows={2}
                                  className="text-sm"
                                />
                              </div>
                              <div className="grid gap-1.5">
                                <Label className="text-xs">{t('field_content')}</Label>
                                <Textarea
                                  value={editing.content}
                                  onChange={e => setEditing({ ...editing, content: e.target.value })}
                                  rows={8}
                                  className="font-mono text-xs"
                                />
                              </div>
                              <div className="flex justify-end gap-2">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={savingManual}
                                  onClick={() => setEditing(null)}
                                >
                                  {t('cancel')}
                                </Button>
                                <Button type="button" size="sm" disabled={savingManual} onClick={handleSaveManual}>
                                  {savingManual && <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />}
                                  {t('save_manual')}
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
          </div>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={deleteTargetLang !== null}
        onOpenChange={openState => !openState && setDeleteTargetLang(null)}
        title={t('delete_confirm_title')}
        description={deleteTargetLang
          ? t('delete_confirm_desc', { lang: formatTranslationLangName(deleteTargetLang, locale) })
          : ''}
        confirmLabel={t('delete')}
        errorText={t('delete_failed')}
        onConfirm={handleConfirmDelete}
      />
    </>
  )
}

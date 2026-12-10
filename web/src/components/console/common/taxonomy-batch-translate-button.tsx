'use client'

import { ChevronDownIcon, LanguagesIcon, Loader2Icon } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'
import { toast } from 'sonner'
import { translateAllTaxonomyForAdmin } from '@/api/translation'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAuth } from '@/contexts/auth-context'
import { useSiteInfo } from '@/contexts/site-info-context'
import { CONTENT_TRANSLATION_LANGUAGES, formatTranslationLangName } from '@/models/translation'
import { isAdmin } from '@/utils/common/permission'

/** 后台管理员一键批量翻译全站标签与分类按钮（与 POST /api/v1/label/translations/:lang/ai 权限严格对齐） */
export function TaxonomyBatchTranslateButton() {
  const t = useTranslations('Translation')
  const locale = useLocale()
  const { user } = useAuth()
  const { siteInfo } = useSiteInfo()
  const [busyLang, setBusyLang] = useState<string | null>(null)

  if (!user || !isAdmin({ user }) || !siteInfo.contentTranslationEnabled)
    return null

  const handleTranslate = async (lang: string) => {
    if (busyLang)
      return
    setBusyLang(lang)
    try {
      const res = await translateAllTaxonomyForAdmin(lang, false)
      const data = res.data
      if (!data)
        return
      if (data.labelsTranslated === 0 && data.categoriesTranslated === 0) {
        toast.info(t('batch_translate_taxonomy_noop'))
      }
      else {
        toast.success(t('batch_translate_taxonomy_done', {
          labels: data.labelsTranslated,
          categories: data.categoriesTranslated,
          skipped: data.skipped,
        }))
      }
    }
    catch {
      toast.error(t('translate_failed'))
    }
    finally {
      setBusyLang(null)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="default"
          disabled={busyLang !== null}
          aria-label={t('batch_translate_taxonomy')}
          title={t('batch_translate_taxonomy')}
          className="shrink-0 gap-1.5"
        >
          {busyLang
            ? <Loader2Icon className="size-4 animate-spin" aria-hidden />
            : <LanguagesIcon className="size-4" aria-hidden />}
          <span className="hidden sm:inline">{t('batch_translate_taxonomy')}</span>
          <ChevronDownIcon className="size-3.5 opacity-60" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {CONTENT_TRANSLATION_LANGUAGES.map((lang) => {
          const langLabel = formatTranslationLangName(lang, locale)
          return (
            <DropdownMenuItem
              key={lang}
              disabled={busyLang !== null}
              onSelect={() => void handleTranslate(lang)}
            >
              {t('batch_translate_taxonomy_lang', { lang: langLabel })}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

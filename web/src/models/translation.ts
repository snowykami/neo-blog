export type ContentTranslationTargetType = 'post' | 'page'
export type TranslationTargetType = ContentTranslationTargetType | 'page_meta' | 'label' | 'category'

export const CONTENT_TRANSLATION_LANGUAGES = ['zh', 'zh-tw', 'en', 'ja', 'ko'] as const
export type ContentTranslationLang = (typeof CONTENT_TRANSLATION_LANGUAGES)[number]

export interface ContentTranslation {
  targetType: TranslationTargetType
  targetId: number
  targetLang: string
  sourceLang: string
  sourceHash: string
  title: string
  description: string
  content: string
  labelNames?: Record<string, string>
  categoryName?: string
  isManual: boolean
  isStale: boolean
  sameLanguage?: boolean
  updatedAt: string
}

export interface ContentTranslationListResp {
  targetType: TranslationTargetType
  targetId: number
  currentSourceHash: string
  sourceLanguage: string
  sourceLanguageManual: boolean
  supportedLanguages: string[]
  translations: ContentTranslation[]
  aiAvailable: boolean
}

export interface PublicContentTranslationResp {
  targetType: ContentTranslationTargetType
  targetId: number
  targetLang: string
  translation: ContentTranslation | null
  labelNames?: Record<string, string>
  categoryName?: string
  availableLanguages: string[]
  canTrigger: boolean
}

export interface TaxonomyTranslateBatchResp {
  targetLang: string
  labelsTranslated: number
  categoriesTranslated: number
  skipped: number
}

/** 将前端路由 locale（如 zh-CN / zh-HK / en / ja / ko）映射为后端统一的译文语言代码 */
export function localeToTranslationLang(locale: string): ContentTranslationLang {
  const lower = locale.trim().toLowerCase()
  if (lower === 'zh-hk' || lower === 'zh-tw' || lower === 'zh-mo' || lower.startsWith('zh-hant'))
    return 'zh-tw'
  if (lower === 'zh' || lower.startsWith('zh-'))
    return 'zh'
  if (lower === 'ja' || lower.startsWith('ja-'))
    return 'ja'
  if (lower === 'ko' || lower.startsWith('ko-'))
    return 'ko'
  return 'en'
}

/** 使用 Intl.DisplayNames 格式化语言代码名称 */
export function formatTranslationLangName(code: string, displayLocale: string): string {
  try {
    const normalized = code === 'zh' ? 'zh-Hans' : code === 'zh-tw' ? 'zh-Hant' : code
    return new Intl.DisplayNames([displayLocale], { type: 'language' }).of(normalized) ?? code
  }
  catch {
    return code
  }
}

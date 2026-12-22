import type { BaseResponse } from '@/models/resp'
import type {
  ContentTranslation,
  ContentTranslationListResp,
  ContentTranslationTargetType,
  PublicContentTranslationResp,
  TaxonomyTranslateBatchResp,
  TranslationTargetType,
} from '@/models/translation'
import axiosClient from './client'

function basePath(targetType: TranslationTargetType, id: number): string {
  if (targetType === 'page_meta')
    return `/page/p/${id}/metadata-translations`
  if (targetType === 'category')
    return `/post/c/${id}/translations`
  if (targetType === 'label')
    return `/label/l/${id}/translations`
  return targetType === 'post' ? `/post/p/${id}/translations` : `/page/p/${id}/translations`
}

/** 前台查看原文：从公开详情接口拉取原文标题、简介、正文及文章标签/分类原名 */
export async function getPublicOriginalContent(
  targetType: ContentTranslationTargetType,
  id: number,
): Promise<{
  title: string
  description: string
  content: string
  labelNames?: Record<string, string>
  categoryName?: string
} | null> {
  const path = targetType === 'post' ? `/post/p/${id}` : `/page/p/${id}`
  const res = await axiosClient.get<BaseResponse<{
    title?: string
    description?: string
    content?: string
    labels?: Array<{ id: number, name: string }>
    category?: { name?: string } | null
  } | null>>(path)
  const doc = res.data?.data
  if (!doc)
    return null
  let labelNames: Record<string, string> | undefined
  if (Array.isArray(doc.labels) && doc.labels.length > 0) {
    labelNames = {}
    for (const label of doc.labels) {
      if (label?.id && label.name)
        labelNames[String(label.id)] = label.name
    }
  }
  return {
    title: doc.title ?? '',
    description: doc.description ?? '',
    content: doc.content ?? '',
    labelNames,
    categoryName: doc.category?.name ?? undefined,
  }
}

/** 前台读取指定语言的已缓存译文（不触发 AI 调用，服务端与客户端均可调用） */
export async function getPublicContentTranslation(
  targetType: ContentTranslationTargetType,
  id: number,
  lang: string,
): Promise<BaseResponse<PublicContentTranslationResp>> {
  const res = await axiosClient.get(`${basePath(targetType, id)}/${encodeURIComponent(lang)}`)
  return res.data
}

/** 前台按需触发 AI 翻译（受匿名开关与限流约束） */
export async function triggerPublicContentTranslation(
  targetType: ContentTranslationTargetType,
  id: number,
  lang: string,
): Promise<BaseResponse<ContentTranslation>> {
  const res = await axiosClient.post(
    `${basePath(targetType, id)}/${encodeURIComponent(lang)}/translate`,
    undefined,
    { timeout: 180_000 },
  )
  return res.data
}

/** 后台编辑器：列出指定对象的全部语言译文 */
export async function listContentTranslationsForEdit(
  targetType: TranslationTargetType,
  id: number,
): Promise<BaseResponse<ContentTranslationListResp>> {
  const res = await axiosClient.get(basePath(targetType, id))
  return res.data
}

/** 后台编辑器：AI 生成或强制重翻指定语言译文 */
export async function generateContentTranslationForEdit(
  targetType: ContentTranslationTargetType,
  id: number,
  lang: string,
  force = false,
): Promise<BaseResponse<ContentTranslation>> {
  const res = await axiosClient.post(
    `${basePath(targetType, id)}/${encodeURIComponent(lang)}/ai`,
    { force },
    { timeout: 180_000 },
  )
  return res.data
}

/** 后台编辑器：人工保存 / 精修指定语言译文 */
export async function saveContentTranslationManual(
  targetType: TranslationTargetType,
  id: number,
  lang: string,
  data: { title: string, description: string, content: string, sourceLang?: string },
): Promise<BaseResponse<ContentTranslation>> {
  const res = await axiosClient.put(
    `${basePath(targetType, id)}/${encodeURIComponent(lang)}`,
    data,
  )
  return res.data
}

/** 后台编辑器：删除指定语言译文 */
export async function deleteContentTranslationForEdit(
  targetType: TranslationTargetType,
  id: number,
  lang: string,
): Promise<BaseResponse<null>> {
  const res = await axiosClient.delete(`${basePath(targetType, id)}/${encodeURIComponent(lang)}`)
  return res.data
}

/** 后台编辑器：设置原文语言（传空字符串表示恢复自动检测） */
export async function updateContentSourceLanguage(
  targetType: ContentTranslationTargetType,
  id: number,
  language: string,
): Promise<BaseResponse<{ sourceLanguage: string, sourceLanguageManual: boolean }>> {
  const res = await axiosClient.put(`${basePath(targetType, id)}/source-language`, { language })
  return res.data
}

/** 管理员：一键批量翻译全站标签与分类到指定目标语言 */
export async function translateAllTaxonomyForAdmin(
  lang: string,
  force = false,
): Promise<BaseResponse<TaxonomyTranslateBatchResp>> {
  const res = await axiosClient.post(
    `/label/translations/${encodeURIComponent(lang)}/ai`,
    { force },
    { timeout: 180_000 },
  )
  return res.data
}

'use server'

import type { TocHeading } from '@/models/toc'
import type { ContentReferenceLink } from '@/utils/server/content-links'
import { renderContentHtml } from '@/utils/server/render-content'

const MAX_ACTION_HTML_CHARS = 512_000
const MAX_COPY_LABEL_CHARS = 64

export interface RenderedSafeContent {
  html: string
  headings: TocHeading[]
  links: ContentReferenceLink[]
}

/**
 * 供客户端按需切换原文 / 译文时复用服务端完整的正文净化、代码高亮、公式与目录提取管线，
 * 避免将 DOMPurify / cheerio 打包到浏览器端，同时与首屏 SSR 渲染结果与目录锚点保持一致。
 * 对公开 Server Action 入参做运行时类型与长度校验，且禁用写入共享 SSR renderCache，防止驱逐/内存放大攻击。
 */
export async function renderSafeContentAction(rawHtml: string, copyLabel: string): Promise<RenderedSafeContent> {
  if (typeof rawHtml !== 'string' || typeof copyLabel !== 'string')
    return { html: '', headings: [], links: [] }
  if (!rawHtml || rawHtml.length > MAX_ACTION_HTML_CHARS)
    return { html: '', headings: [], links: [] }
  const safeCopyLabel = copyLabel.slice(0, MAX_COPY_LABEL_CHARS)
  return renderContentHtml(rawHtml, { copyLabel: safeCopyLabel, cache: false })
}

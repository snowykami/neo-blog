'use server'

import { renderContentHtml } from '@/utils/server/render-content'

/**
 * 服务端安全渲染文章/页面 HTML（复用首屏 SSR 的完整净化、代码高亮、KaTeX、行内图标与标题锚点管线），
 * 供客户端切换原文 / 按需译文时调用，避免直接写入未净化 HTML 造成 XSS 或丢失正文增强效果。
 */
export async function renderSafeContentHtmlAction(rawHtml: string, copyLabel: string): Promise<string> {
  const { html } = await renderContentHtml(rawHtml || '', { copyLabel })
  return html
}

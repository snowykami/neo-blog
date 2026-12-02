import type {
  AITaxonomyPayload,
  AITaxonomySuggestion,
  AITitlesPayload,
  AIWriteEvent,
  AIWriteRequest,
  AIWriteTarget,
} from '@/models/ai-write'
import type { BaseResponse } from '@/models/resp'
import axiosClient from './client'
import { consumeSseStream } from './sse'

/**
 * 编辑器 AI 写作（帮写 / 润色）：后端以 SSE 流式返回，逐个回调事件，流结束后 resolve
 * 校验失败（无权限、未配置 AI 等）时后端返回普通 JSON 错误，按 axios 错误抛出；通过 signal 取消
 */
export async function streamAIWrite({ target, id, request, signal, onEvent }: {
  target: AIWriteTarget
  id: number
  request: AIWriteRequest
  signal: AbortSignal
  onEvent: (event: AIWriteEvent) => void
}): Promise<void> {
  await consumeSseStream<AIWriteEvent>({
    method: 'POST',
    url: `/${target}/p/${id}/ai-write`,
    data: request,
    withCredentials: true,
    signal,
    parse: ({ event, payload }) => {
      const rec = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      switch (event) {
        case 'delta':
          return { event, text: String(rec.text ?? '') }
        case 'error':
          return { event, message: String(rec.message ?? '') }
        case 'queued':
        case 'thinking':
        case 'done':
        case 'ping':
          return { event }
        default:
          return null
      }
    },
    onEvent,
  })
}

/** 为文章或独立页面一键生成候选标题（document 留空时后端回退读取库中草稿/正文） */
export async function suggestAITitles({
  target,
  id,
  payload,
}: {
  target: AIWriteTarget
  id: number
  payload?: AITitlesPayload
}): Promise<BaseResponse<{ titles: string[] }>> {
  const res = await axiosClient.post<BaseResponse<{ titles: string[] }>>(
    `/${target}/p/${id}/ai-titles`,
    payload ?? {},
    { timeout: 60_000 },
  )
  return res.data
}

/** 为文章推荐已有分类、已有标签及建议新建标签 */
export async function suggestPostTaxonomy({
  postId,
  payload,
}: {
  postId: number
  payload?: AITaxonomyPayload
}): Promise<BaseResponse<AITaxonomySuggestion>> {
  const res = await axiosClient.post<BaseResponse<AITaxonomySuggestion>>(
    `/post/p/${postId}/ai-taxonomy`,
    payload ?? {},
    { timeout: 60_000 },
  )
  return res.data
}

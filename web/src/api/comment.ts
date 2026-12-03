import type { Comment, CommentTranslation, UserComment } from '@/models/comment'
import type { PaginationParams } from '@/models/common'
import type { BaseResponse } from '@/models/resp'
import type { TargetType } from '@/models/types'
import { OrderBy } from '@/models/common'
import axiosClient from './client'

export async function createComment({
  targetType,
  targetId,
  content,
  attachmentIds = [],
  mentionUserIds = [],
  replyId = null,
  isPrivate = false,
  showClientInfo = false,
}: {
  targetType: TargetType
  targetId: number
  content: string
  attachmentIds?: number[]
  mentionUserIds?: number[] // 被 @ 的用户，最多 3 个（正文里仍写 @用户名）
  replyId: number | null
  isPrivate: boolean
  showClientInfo: boolean
}): Promise<BaseResponse<{ id: number, pending?: boolean }>> {
  const res = await axiosClient.post('/comment/c', {
    targetType,
    targetId,
    content,
    attachmentIds,
    mentionUserIds,
    replyId,
    isPrivate,
    showClientInfo,
  })
  return res.data
}

export async function updateComment({
  id,
  content,
  attachmentIds,
  mentionUserIds,
  isPrivate = false,
  showClientInfo = false,
}: {
  id: number
  content: string
  attachmentIds?: number[] // 不传时保持原有附件，空数组清空
  mentionUserIds?: number[] // 不传时保持原有提及，空数组清空
  isPrivate?: boolean // 可选字段，默认为 false
  showClientInfo?: boolean
}): Promise<BaseResponse<Comment>> {
  const res = await axiosClient.put(`/comment/c/${id}`, {
    content,
    attachmentIds,
    mentionUserIds,
    isPrivate,
    showClientInfo,
  })
  return res.data
}

export async function deleteComment({ id }: { id: number }): Promise<void> {
  await axiosClient.delete(`/comment/c/${id}`)
}

export async function batchDeleteComments({ ids }: { ids: number[] }): Promise<BaseResponse<{ deleted: number }>> {
  const res = await axiosClient.post('/comment/batch-delete', { ids })
  return res.data
}

export async function listComments({
  targetType,
  targetId,
  depth = 0,
  commentId = 0,
  orderBy = OrderBy.CreatedAt,
  desc = true,
  page = 1,
  size = 10,
  targetLang,
}: {
  targetType: TargetType
  targetId: number
  depth: number
  commentId: number
  targetLang?: string
} & PaginationParams) {
  const res = await axiosClient.get(`/comment/list`, {
    params: {
      targetType,
      targetId,
      depth,
      orderBy,
      desc,
      page,
      size,
      commentId,
      targetLang,
    },
  })
  return res.data
}

// 主评论下的整个回复线程（不限层级），按时间正序
export async function listCommentThread({
  targetType,
  targetId,
  rootId,
  targetLang,
}: {
  targetType: TargetType
  targetId: number
  rootId: number
  targetLang?: string
}): Promise<BaseResponse<{ comments: Comment[] }>> {
  const res = await axiosClient.get(`/comment/list`, {
    params: { targetType, targetId, rootId, orderBy: OrderBy.CreatedAt, desc: false, page: 1, size: 1000, targetLang },
  })
  return res.data
}

export async function getComment({ id, targetLang }: { id: number, targetLang?: string }): Promise<BaseResponse<Comment>> {
  const res = await axiosClient.get(`/comment/c/${id}`, {
    params: targetLang ? { targetLang } : undefined,
  })
  return res.data
}

// AI 翻译评论：源语言由 AI 识别，译文按评论与目标语言缓存，评论内容变化后重新翻译
export async function translateComment({ id, targetLang }: { id: number, targetLang: string }): Promise<BaseResponse<CommentTranslation>> {
  const res = await axiosClient.post(`/comment/c/${id}/translate`, { targetLang })
  return res.data
}

// 用户主页：列出某用户发表的评论，可见范围由后端按权限过滤
export async function listUserComments({
  userId,
  orderBy = OrderBy.CreatedAt,
  desc = true,
  page = 1,
  size = 10,
}: {
  userId: number
} & PaginationParams): Promise<BaseResponse<{ comments: UserComment[], total: number }>> {
  const res = await axiosClient.get('/comment/user', {
    params: { userId, orderBy, desc, page, size },
  })
  return res.data
}

import type { LinkPreviewTargetType } from './link-preview'
import type { BaseResponse } from '@/models/resp'
import axiosClient from './client'

export interface BilibiliVideo {
  title: string
  cover: string
  width: number
  height: number
  duration: number
  src: string
}

export async function getBilibiliVideo(bvid: string, signal: AbortSignal, targetType?: LinkPreviewTargetType, targetId?: number) {
  const res = await axiosClient.get<BaseResponse<BilibiliVideo>>('/misc/bilibili/video', {
    params: { bvid, targetType, targetId },
    signal,
  })
  return res.data.data
}

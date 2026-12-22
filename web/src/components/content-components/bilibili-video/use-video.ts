'use client'

import type { BilibiliVideo } from '@/api/bilibili'
import { useEffect, useState } from 'react'
import { getBilibiliVideo } from '@/api/bilibili'
import { useLinkPreviewScope } from '@/components/common/link-preview-context'
import { BV_ID } from './clip'

// 签名直链会过期，避免把它放进页面永久缓存，更不能写进正文。
export function useVideo(bvid: string) {
  const { targetType, targetId } = useLinkPreviewScope()
  const [attempt, retry] = useState(0)
  const key = `${targetType}:${targetId}:${bvid}:${attempt}`
  const [state, setState] = useState<{ key: string, data: BilibiliVideo | null }>()
  useEffect(() => {
    if (!BV_ID.test(bvid))
      return
    const controller = new AbortController()
    const { signal } = controller
    getBilibiliVideo(bvid, signal, targetType, targetId).then(
      data => !signal.aborted && setState({ key, data }),
      () => !signal.aborted && setState({ key, data: null }),
    )
    return () => controller.abort()
  }, [key, bvid, targetId, targetType])
  return { data: state?.key === key ? state.data : undefined, retry: () => retry(n => n + 1) }
}

// 保留横竖屏比例，同时限制原始像素宽度和视口高度。
export function videoSize({ width, height }: BilibiliVideo, maxVh: number) {
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9
  return { aspectRatio: String(ratio), maxWidth: `min(${width || 1280}px, ${maxVh * ratio}vh)` }
}

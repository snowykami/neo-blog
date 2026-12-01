'use client'

import type { ComponentProps } from 'react'
import type { CommentSection } from './index'
import dynamic from 'next/dynamic'
import { useSearchParams } from 'next/navigation'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { hasCommentDeepLinkInLocation } from './comment-locate'

// 评论区离视口还有这么远时开始加载（约一屏半）：滚到时通常已经就绪
const PRELOAD_MARGIN = '1200px 0px'
const COMMENT_SKELETON_ITEMS = Array.from({ length: 2 })

function CommentsSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <Skeleton className="mb-6 h-8 w-48" />
      {COMMENT_SKELETON_ITEMS.map((_, i) => (
        <div key={i} className="flex gap-3">
          <Skeleton className="size-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/4" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        </div>
      ))}
    </div>
  )
}

const LazyCommentSection = dynamic(() => import('./index').then(m => m.CommentSection), {
  ssr: false,
  loading: () => <CommentsSkeleton />,
})

// 将 useSearchParams 隔离在无占位 Suspense 叶节点中，保证文章页 ensureStatic = 'navigation' 静态壳不退化，
// 同时支持读者已在文章顶部（评论区尚未挂载）时点击顶栏灵动岛/搜索里的同页 ?comment= 深链立即唤醒加载
function CommentDeepLinkWakeup({ onWake }: { onWake: () => void }) {
  const searchParams = useSearchParams()
  const hasComment = searchParams.has('comment')
  useEffect(() => {
    if (hasComment)
      onWake()
  }, [hasComment, onWake])
  return null
}

/**
 * 文章页的评论区：评论列表、输入框、@提及与附件的代码（约 40 KB）不进首屏包，评论区接近视口时才加载并请求评论；
 * 触发加载前先用等高空白容器占位（避免首包 HTML 混入 aria-busy 骨架），进入视口加载期间再展示骨架
 */
export function DeferredCommentSection(props: ComponentProps<typeof CommentSection>) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const wake = useCallback(() => setVisible(true), [])

  useEffect(() => {
    if (visible)
      return
    if (hasCommentDeepLinkInLocation()) {
      setVisible(true)
      return
    }
    const onHashChange = () => {
      if (hasCommentDeepLinkInLocation())
        setVisible(true)
    }
    window.addEventListener('hashchange', onHashChange)
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return () => window.removeEventListener('hashchange', onHashChange)
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: PRELOAD_MARGIN })
    observer.observe(element)
    return () => {
      observer.disconnect()
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [visible])

  return (
    <div ref={ref}>
      {!visible && (
        <Suspense fallback={null}>
          <CommentDeepLinkWakeup onWake={wake} />
        </Suspense>
      )}
      {visible ? <LazyCommentSection {...props} /> : <div className="min-h-40" />}
    </div>
  )
}

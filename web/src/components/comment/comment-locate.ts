export const COMMENT_LOCATE_LAYOUT_SETTLE_MS = 60
export const COMMENT_LOCATE_SCROLL_SETTLE_MS = 120
export const COMMENT_LOCATE_ALREADY_VISIBLE_DELAY_MS = 80
export const COMMENT_LOCATE_MAX_SCROLL_WAIT_MS = 680
export const COMMENT_LOCATE_FLASH_DURATION_MS = 2800

const COMMENT_HASH_RE = /^#comment-(\d+)$/

export function parsePositiveCommentId(raw: string | null | undefined): number {
  if (!raw)
    return 0
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : 0
}

/** 地址里带着要定位的评论（通知深链 ?comment=、#comment-xx 或 #comments 锚点） */
export function hasCommentDeepLinkInLocation(loc: Pick<Location, 'search' | 'hash'> = window.location): boolean {
  return new URLSearchParams(loc.search).has('comment') || loc.hash.startsWith('#comment')
}

/**
 * 读出地址里的 ?comment=<id>（或 #comment-<id>）并从地址栏移除：
 * 用原生 history.replaceState 且 state 传 null（Next 推荐写法），使 Next 同步路由状态且保留内部历史状态；
 * 移除后刷新、分享、浏览器后退回到本页都不会重复触发定位与闪烁，而再次从通知点击同一条评论仍能重新触发
 */
export function takeCommentParamFromLocation(): number {
  const url = new URL(window.location.href)
  const rawQuery = url.searchParams.get('comment')
  if (rawQuery !== null) {
    url.searchParams.delete('comment')
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    return parsePositiveCommentId(rawQuery)
  }
  const hashMatch = COMMENT_HASH_RE.exec(url.hash)
  if (hashMatch) {
    window.history.replaceState(null, '', `${url.pathname}${url.search}`)
    return parsePositiveCommentId(hashMatch[1])
  }
  return 0
}

function isNodeComfortablyInViewport(node: HTMLElement): boolean {
  const vh = window.innerHeight || document.documentElement.clientHeight || 0
  if (vh <= 0)
    return true
  const rect = node.getBoundingClientRect()
  // 预留顶栏高度（约 72px）与底部呼吸边距（48px）
  return rect.top >= 72 && rect.bottom <= vh - 48
}

/**
 * 滚动到目标评论并在其进入视口后触发高亮闪烁：
 * - 若目标尚在视口外（如从长文顶部滚向底部评论区），通过 IntersectionObserver 等滚入视口并略微停稳后再点亮，
 *   避免动画在滚动途中就已经播完一半
 * - 遵循 prefers-reduced-motion：直接瞬时定位并展示静态柔和指示
 */
export function scrollAndFlashComment({
  getNode,
  onFlash,
  onFinish,
}: {
  getNode: () => { node: HTMLElement, commentId: number } | null
  onFlash: (commentId: number) => void
  onFinish: () => void
}): () => void {
  let disposed = false
  let flashed = false
  let observer: IntersectionObserver | null = null
  let settleTimer: number | null = null
  let maxWaitTimer: number | null = null
  let finishTimer: number | null = null

  const clearPendingWait = () => {
    if (observer) {
      observer.disconnect()
      observer = null
    }
    if (settleTimer !== null) {
      window.clearTimeout(settleTimer)
      settleTimer = null
    }
    if (maxWaitTimer !== null) {
      window.clearTimeout(maxWaitTimer)
      maxWaitTimer = null
    }
  }

  const layoutTimer = window.setTimeout(() => {
    if (disposed)
      return
    const resolved = getNode()
    if (!resolved || !resolved.node.isConnected)
      return
    const { node, commentId } = resolved
    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const alreadyInView = isNodeComfortablyInViewport(node)

    if (typeof node.scrollIntoView === 'function')
      node.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })

    const triggerFlash = () => {
      if (disposed || flashed)
        return
      flashed = true
      clearPendingWait()
      onFlash(commentId)
      finishTimer = window.setTimeout(() => {
        if (!disposed)
          onFinish()
      }, COMMENT_LOCATE_FLASH_DURATION_MS)
    }

    if (reduced) {
      triggerFlash()
      return
    }

    if (alreadyInView || typeof IntersectionObserver === 'undefined') {
      settleTimer = window.setTimeout(triggerFlash, COMMENT_LOCATE_ALREADY_VISIBLE_DELAY_MS)
      return
    }

    observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(entry => entry.isIntersecting))
          return
        if (observer) {
          observer.disconnect()
          observer = null
        }
        if (maxWaitTimer !== null) {
          window.clearTimeout(maxWaitTimer)
          maxWaitTimer = null
        }
        if (settleTimer === null)
          settleTimer = window.setTimeout(triggerFlash, COMMENT_LOCATE_SCROLL_SETTLE_MS)
      },
      {
        threshold: 0.2,
        rootMargin: '-64px 0px -40px 0px',
      },
    )
    observer.observe(node)
    maxWaitTimer = window.setTimeout(triggerFlash, COMMENT_LOCATE_MAX_SCROLL_WAIT_MS)
  }, COMMENT_LOCATE_LAYOUT_SETTLE_MS)

  return () => {
    disposed = true
    window.clearTimeout(layoutTimer)
    clearPendingWait()
    if (finishTimer !== null)
      window.clearTimeout(finishTimer)
  }
}

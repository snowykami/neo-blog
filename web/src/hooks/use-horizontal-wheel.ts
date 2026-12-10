'use client'

import * as React from 'react'

/**
 * 将 WheelEvent 的 delta 规范化为像素值（兼容 DOM_DELTA_PIXEL / LINE / PAGE）
 */
function normalizeWheelDelta(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === 1)
    return delta * 16
  if (deltaMode === 2)
    return delta * pageSize
  return delta
}

/**
 * 为横向滚动容器绑定原生非被动（passive: false）wheel 监听：
 * - 当容器存在横向溢出时，将鼠标纵向滚轮（deltaY）转为横向滚动（scrollLeft），并阻止事件穿透导致页面上下滚动
 * - 触控板双指横向滑动带轻微斜向 deltaY 时，同样拦截默认纵向滚动，避免页面跟着抖动
 * - 放行 Ctrl/Meta 缩放手势（pinch-to-zoom）
 */
export function attachHorizontalWheel(el: HTMLElement): () => void {
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey)
      return
    if (el.scrollWidth <= el.clientWidth + 1)
      return

    const dx = normalizeWheelDelta(event.deltaX, event.deltaMode, el.clientWidth)
    const dy = normalizeWheelDelta(event.deltaY, event.deltaMode, el.clientHeight)
    if (dx === 0 && dy === 0)
      return

    event.preventDefault()
    event.stopPropagation()

    // 优先使用幅值更大的轴向：鼠标滚轮走 dy，触控板横向滑走 dx
    el.scrollLeft += Math.abs(dy) > Math.abs(dx) ? dy : dx
  }

  el.addEventListener('wheel', onWheel, { passive: false })
  return () => el.removeEventListener('wheel', onWheel)
}

/**
 * 返回可直接传给 ref 的回调，自动随元素挂载/卸载绑定或清理非被动横向滚轮监听。
 * 若元素已有其他 ref，可传入外部 ref 一并同步。
 */
export function useHorizontalWheel<T extends HTMLElement = HTMLElement>(
  enabled = true,
  externalRef?: React.Ref<T>,
): React.RefCallback<T> {
  const cleanupRef = React.useRef<(() => void) | null>(null)
  const nodeRef = React.useRef<T | null>(null)

  const bind = React.useCallback((node: T | null) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    if (node && enabled)
      cleanupRef.current = attachHorizontalWheel(node)
  }, [enabled])

  React.useEffect(() => {
    bind(nodeRef.current)
    return () => {
      cleanupRef.current?.()
      cleanupRef.current = null
    }
  }, [bind])

  return React.useCallback((node: T | null) => {
    nodeRef.current = node
    bind(node)
    if (typeof externalRef === 'function')
      externalRef(node)
    else if (externalRef && typeof externalRef === 'object')
      (externalRef as React.MutableRefObject<T | null>).current = node
  }, [bind, externalRef])
}

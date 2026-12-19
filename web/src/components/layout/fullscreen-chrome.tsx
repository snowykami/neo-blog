'use client'

import { useLayoutEffect, useSyncExternalStore } from 'react'
import { useNav } from '@/contexts/nav-context'

const subscribe = () => () => {}
const clientSnapshot = () => false
const serverSnapshot = () => true

/** 全屏页收起顶栏、隐藏页脚。Activity 隐藏和恢复页面时也同步释放和重建。 */
export function FullscreenChrome() {
  const { setFullscreen } = useNav()
  const hydrating = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot)
  useLayoutEffect(() => {
    setFullscreen(true)
    return () => setFullscreen(false)
  }, [setFullscreen])

  // 只在服务端首屏防闪烁。Activity 隐藏的 style 仍作用于整份文档，水合后必须移除。
  return hydrating ? <style>{'[data-site-header="sticky"],[data-site-footer]{display:none}'}</style> : null
}

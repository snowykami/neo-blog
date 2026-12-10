'use client'

import type { ComponentType } from 'react'
import type { ContentViewProps } from './content-component-view'
import type { ComponentHeight } from './layout'
import { Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useContentTranslationState } from '@/components/blog-post/content-translation-context'
import { getVisibleElementById } from '@/utils/client/dom'
import { COMPONENT_FALLBACK_ATTR, COMPONENT_ROOT_ATTR } from './constants'

interface Island {
  id: number
  root: HTMLElement
  fallback: HTMLElement
  component: ComponentType<any>
  props: Record<string, unknown>
  height: ComponentHeight | null
  View: ComponentType<ContentViewProps>
}

let nextIslandId = 0

// 与组件同处一个 Suspense 边界：组件代码加载完、随组件一起提交时才隐藏降级内容，两者在同一帧替换
function HideOnCommit({ el }: { el: HTMLElement }) {
  useLayoutEffect(() => {
    el.hidden = true
  }, [el])
  return null
}

// 已处理的占位元素，避免重复挂载（开发模式下 effect 会执行两次）
const mounted = new WeakSet<Element>()

/**
 * 组件岛：扫描正文中的 [data-component] 占位，按运行时注册表懒加载纯展示组件并通过 portal 挂载（0 Zod）
 * - 正文不含 [data-component] 时直接返回，0 字节额外下载（连 runtime 与 ContentView 都不加载）
 * - 正文含 [data-component] 时也只动态加载轻量的 `./runtime` + `ContentView` 与命中的纯展示视图组件，
 *   严禁改回加载 `./props` 或 `./registry`（否则文章页会重新打包整套 zod 与全部 17 个组件 schema，约 144 KiB raw）
 * - 未知组件、版本过高或坏 JSON 直接保留降级内容；字段内容异常由视图抛错触发 ComponentErrorBoundary 恢复降级显示
 * - 降级内容移入单独的容器，组件代码加载完、组件挂上后才隐藏；组件渲染出错时恢复显示
 */
export function ComponentIslands({ containerId }: { containerId: string }) {
  const [islands, setIslands] = useState<Island[]>([])
  const revision = useContentTranslationState()?.state?.revision ?? 0

  useEffect(() => {
    // 正文被译文替换后，先回收已脱离文档的旧 portal，避免内存泄漏与幽灵节点
    setIslands((prev) => {
      const connected = prev.filter(item => item.root.isConnected)
      return connected.length === prev.length ? prev : connected
    })

    const container = getVisibleElementById(containerId)
    if (!container)
      return
    const placeholders = Array.from(container.querySelectorAll('[data-component]')).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !mounted.has(el),
    )
    if (placeholders.length === 0)
      return

    let cancelled = false
    void Promise.all([
      import('./runtime'),
      import('./layout'),
      import('./content-component-view'),
    ]).then(([{ resolveRuntimeComponentElement }, { parseComponentHeight }, { ContentView }]) => {
      if (cancelled)
        return
      const found: Island[] = []
      for (const el of placeholders) {
        if (mounted.has(el) || !el.isConnected)
          continue
        const resolved = resolveRuntimeComponentElement(el)
        if (!resolved.ok)
          continue
        mounted.add(el)
        const fallback = document.createElement('div')
        fallback.setAttribute(COMPONENT_FALLBACK_ATTR, '')
        fallback.append(...el.childNodes)
        const root = document.createElement('div')
        root.setAttribute(COMPONENT_ROOT_ATTR, '')
        el.append(fallback, root)
        // 只采用组件支持的高度档位，其余按自动高度渲染
        const height = parseComponentHeight(el.getAttribute('data-height'), resolved.entry.heights ?? [])
        found.push({
          id: nextIslandId++,
          root,
          fallback,
          component: resolved.entry.component,
          props: resolved.props,
          height,
          View: ContentView,
        })
      }
      if (found.length)
        setIslands(prev => [...prev.filter(item => item.root.isConnected), ...found])
    }).catch(() => {
      // 弱网或发版 chunk 404 时静默保留静态降级 HTML
    })

    return () => {
      cancelled = true
    }
  }, [containerId, revision])

  // 组件本体是 React.lazy 按需加载的（默认不带 Suspense 边界）：这里不接住的话，加载中的挂起会穿过 portal 冒泡到路由的
  // loading 边界，整篇正文被隐藏（display:none）、换回 loading 骨架，等组件代码下载完才恢复（首屏水合后、客户端跳转后都会这样）。
  // 每个组件岛自己一个边界，加载期间保留降级内容。HideOnCommit 放在组件前面：渲染出错时 onError（错误边界的 componentDidCatch）
  // 在它之后执行，恢复显示降级内容
  return islands.map(({ id, root, fallback, component, props, height, View }) => createPortal(
    <Suspense fallback={null}>
      <HideOnCommit el={fallback} />
      <View
        component={component}
        props={props}
        height={height}
        onError={() => {
          fallback.hidden = false
        }}
      />
    </Suspense>,
    root,
    id,
  ))
}

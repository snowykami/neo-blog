'use client'

import type { ViewerImage } from './content-image-viewer'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { COMPONENT_FALLBACK_ATTR, COMPONENT_ROOT_SELECTOR } from '@/components/content-components/constants'
import { getVisibleElementById } from '@/utils/client/dom'
import { useContentTranslationState } from './content-translation-context'

const LazyImageViewer = dynamic(() => import('./content-image-viewer').then(m => m.ImageViewer), {
  ssr: false,
})

function isPreviewableImage(img: HTMLImageElement): boolean {
  if (!img.currentSrc && !img.getAttribute('src'))
    return false
  if (img.closest('a'))
    return false
  // 排除已隐藏的组件静态降级 DOM（避免 imageGrid 等含图组件在灯箱中出现 2× 重复条目）
  if (img.closest(`[${COMPONENT_FALLBACK_ATTR}][hidden], [hidden]`))
    return false
  // 组件岛内的封面/头像默认不参与正文灯箱；显式声明 data-previewable-image（如 imageGrid 图集）的组件图片允许接入灯箱
  if (img.closest(COMPONENT_ROOT_SELECTOR) && !img.hasAttribute('data-previewable-image'))
    return false
  return true
}

function collectPreviewableImages(container: HTMLElement): HTMLImageElement[] {
  return Array.from(container.querySelectorAll('img')).filter(isPreviewableImage)
}

/**
 * 正文图片预览的入口：点击正文图片全屏查看，全文图片作为列表（预览本身见 content-image-viewer.tsx）。
 * 预览器（手势、缩放、过渡动画，约 60 KB 源码）不进首屏包：仅当正文内存在可预览图片时才在空闲时预加载或点击后挂载
 */
export function ContentImageViewer({ containerId }: { containerId: string }) {
  const revision = useContentTranslationState()?.state?.revision ?? 0
  const [images, setImages] = useState<ViewerImage[]>([])
  const [index, setIndex] = useState<number | null>(null)
  const [mounted, setMounted] = useState(false)
  const originElementsRef = useRef<HTMLImageElement[]>([])

  // Activity 隐藏文章、路由离开或切换译文前同步关闭图片预览并清空对正文 <img> 元素的引用数组，避免驻留已脱离文档的大图 DOM 引用
  useLayoutEffect(() => {
    return () => {
      originElementsRef.current = []
      setIndex(null)
      setImages([])
    }
  }, [revision])

  // 仅当正文容器内存在可预览 <img> 或组件岛（如异步水合的 imageGrid 图集）时才绑定预览监听，纯文字文章不加载预览器分包
  useEffect(() => {
    const container = getVisibleElementById(containerId)
    if (!container)
      return
    const hasInitialImages = collectPreviewableImages(container).length > 0
    // SSR 阶段占位节点带 [data-component]，组件岛水合后才生成 [data-component-root]，两者均需识别
    const hasComponentIslands = Boolean(container.querySelector(`[data-component], ${COMPONENT_ROOT_SELECTOR}`))
    if (!hasInitialImages && !hasComponentIslands)
      return

    let cancelIdle: (() => void) | undefined
    const schedulePreload = () => {
      const start = () => setMounted(true)
      if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(start, { timeout: 5000 })
        cancelIdle = () => window.cancelIdleCallback(id)
      }
      else {
        const timer = window.setTimeout(start, 2000)
        cancelIdle = () => window.clearTimeout(timer)
      }
    }
    if (hasInitialImages)
      schedulePreload()

    const onClick = (event: MouseEvent) => {
      const img = (event.target as Element | null)?.closest?.('img')
      if (!(img instanceof HTMLImageElement) || !container.contains(img) || !isPreviewableImage(img))
        return
      // 懒加载尚未加载的图片 currentSrc 为空，回退到 src 属性；组件岛内的图片（封面、头像）不参与预览
      const list = collectPreviewableImages(container)
      const clicked = list.indexOf(img)
      if (clicked < 0)
        return
      event.preventDefault()
      originElementsRef.current = list
      setImages(list.map(item => ({
        src: item.currentSrc || item.src,
        alt: item.alt,
        caption: item.closest('figure')?.querySelector('figcaption')?.textContent?.trim() || item.alt,
      })))
      setMounted(true)
      setIndex(clicked)
    }
    container.addEventListener('click', onClick)
    return () => {
      cancelIdle?.()
      container.removeEventListener('click', onClick)
    }
  }, [containerId, revision])

  const getOriginElement = useCallback((i: number) => originElementsRef.current[i] ?? null, [])

  if (!mounted)
    return null
  return (
    <LazyImageViewer
      images={images}
      index={index}
      onIndexChange={setIndex}
      getOriginElement={getOriginElement}
    />
  )
}

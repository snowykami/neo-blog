// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COMMENT_LOCATE_ALREADY_VISIBLE_DELAY_MS,
  COMMENT_LOCATE_FLASH_DURATION_MS,
  COMMENT_LOCATE_LAYOUT_SETTLE_MS,
  COMMENT_LOCATE_MAX_SCROLL_WAIT_MS,
  COMMENT_LOCATE_SCROLL_SETTLE_MS,
  hasCommentDeepLinkInLocation,
  parsePositiveCommentId,
  scrollAndFlashComment,
  takeCommentParamFromLocation,
} from './comment-locate'

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = []
  readonly callback: IntersectionObserverCallback
  disconnected = false

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
    MockIntersectionObserver.instances.push(this)
  }

  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn(() => {
    this.disconnected = true
  })

  takeRecords = () => []

  trigger(isIntersecting: boolean) {
    if (this.disconnected)
      return
    this.callback(
      [{ isIntersecting } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    )
  }
}

describe('comment-locate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    MockIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 })
    vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('parses and strips ?comment= and #comment- from location cleanly', () => {
    expect(parsePositiveCommentId('42')).toBe(42)
    expect(parsePositiveCommentId('0')).toBe(0)
    expect(parsePositiveCommentId('-5')).toBe(0)
    expect(parsePositiveCommentId('3.14')).toBe(0)
    expect(parsePositiveCommentId(null)).toBe(0)

    window.history.replaceState(null, '', '/p/hello?utm=1&comment=128#top')
    expect(hasCommentDeepLinkInLocation()).toBe(true)
    expect(takeCommentParamFromLocation()).toBe(128)
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/p/hello?utm=1#top')
    expect(takeCommentParamFromLocation()).toBe(0)

    // 同页再次点击同一条评论的通知时，地址重新带上 ?comment=128，可被再次消费并重新触发定位闪烁
    window.history.replaceState(null, '', '/p/hello?comment=128')
    expect(takeCommentParamFromLocation()).toBe(128)
    expect(window.location.pathname + window.location.search).toBe('/p/hello')

    // 支持 #comment-<id> 锚点深链
    window.history.replaceState(null, '', '/p/hello#comment-77')
    expect(hasCommentDeepLinkInLocation()).toBe(true)
    expect(takeCommentParamFromLocation()).toBe(77)
    expect(window.location.pathname + window.location.hash).toBe('/p/hello')
  })

  it('waits until an off-screen comment scrolls into viewport before firing highlight flash', () => {
    const node = document.createElement('div')
    node.scrollIntoView = vi.fn()
    node.getBoundingClientRect = () => ({ top: 2400, bottom: 2520 }) as DOMRect
    document.body.appendChild(node)

    const onFlash = vi.fn()
    const onFinish = vi.fn()
    scrollAndFlashComment({
      getNode: () => ({ node, commentId: 99 }),
      onFlash,
      onFinish,
    })

    vi.advanceTimersByTime(COMMENT_LOCATE_LAYOUT_SETTLE_MS)
    expect(node.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
    // 滚动尚未到达视口时不能提前消耗闪烁动画
    expect(onFlash).not.toHaveBeenCalled()
    expect(MockIntersectionObserver.instances).toHaveLength(1)

    // 滚入视口后等待短暂减速停稳即点亮
    vi.advanceTimersByTime(300)
    expect(onFlash).not.toHaveBeenCalled()
    MockIntersectionObserver.instances[0].trigger(true)
    expect(MockIntersectionObserver.instances[0].disconnected).toBe(true)

    vi.advanceTimersByTime(COMMENT_LOCATE_SCROLL_SETTLE_MS - 1)
    expect(onFlash).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onFlash).toHaveBeenCalledTimes(1)
    expect(onFlash).toHaveBeenCalledWith(99)
    expect(onFinish).not.toHaveBeenCalled()

    // 闪烁周期结束后自动清理状态，避免 Activity 隐藏再恢复时重复重播动画
    vi.advanceTimersByTime(COMMENT_LOCATE_FLASH_DURATION_MS)
    expect(onFinish).toHaveBeenCalledTimes(1)
  })

  it('flashes via safety timeout if smooth scroll has not intersected yet, and flashes promptly when already visible', () => {
    const offscreen = document.createElement('div')
    offscreen.scrollIntoView = vi.fn()
    offscreen.getBoundingClientRect = () => ({ top: 4000, bottom: 4100 }) as DOMRect
    document.body.appendChild(offscreen)

    const onFlashOffscreen = vi.fn()
    scrollAndFlashComment({
      getNode: () => ({ node: offscreen, commentId: 1 }),
      onFlash: onFlashOffscreen,
      onFinish: vi.fn(),
    })
    vi.advanceTimersByTime(COMMENT_LOCATE_LAYOUT_SETTLE_MS + COMMENT_LOCATE_MAX_SCROLL_WAIT_MS)
    expect(onFlashOffscreen).toHaveBeenCalledWith(1)

    const visible = document.createElement('div')
    visible.scrollIntoView = vi.fn()
    visible.getBoundingClientRect = () => ({ top: 220, bottom: 320 }) as DOMRect
    document.body.appendChild(visible)

    const onFlashVisible = vi.fn()
    scrollAndFlashComment({
      getNode: () => ({ node: visible, commentId: 2 }),
      onFlash: onFlashVisible,
      onFinish: vi.fn(),
    })
    vi.advanceTimersByTime(COMMENT_LOCATE_LAYOUT_SETTLE_MS + COMMENT_LOCATE_ALREADY_VISIBLE_DELAY_MS)
    expect(onFlashVisible).toHaveBeenCalledWith(2)
  })

  it('respects prefers-reduced-motion with instant scroll and immediate highlight', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))

    const node = document.createElement('div')
    node.scrollIntoView = vi.fn()
    node.getBoundingClientRect = () => ({ top: 1800, bottom: 1900 }) as DOMRect
    document.body.appendChild(node)

    const onFlash = vi.fn()
    const cleanup = scrollAndFlashComment({
      getNode: () => ({ node, commentId: 55 }),
      onFlash,
      onFinish: vi.fn(),
    })

    vi.advanceTimersByTime(COMMENT_LOCATE_LAYOUT_SETTLE_MS)
    expect(node.scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'center' })
    expect(onFlash).toHaveBeenCalledWith(55)
    cleanup()
  })
})

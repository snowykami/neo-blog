import { describe, expect, it } from 'vitest'
import { attachHorizontalWheel } from './use-horizontal-wheel'

function createScrollableEl(scrollWidth: number, clientWidth: number): HTMLDivElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true })
  Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: 36, configurable: true })
  el.scrollLeft = 0
  return el
}

describe('attachHorizontalWheel', () => {
  it('将纵向滚轮转为横向滚动并阻止页面上下滚动', () => {
    const el = createScrollableEl(600, 300)
    const cleanup = attachHorizontalWheel(el)

    const event = new WheelEvent('wheel', { deltaY: 120, deltaX: 0, cancelable: true, bubbles: true })
    el.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(el.scrollLeft).toBe(120)
    cleanup()
  })

  it('无横向溢出时不拦截页面正常纵向滚动', () => {
    const el = createScrollableEl(300, 300)
    const cleanup = attachHorizontalWheel(el)

    const event = new WheelEvent('wheel', { deltaY: 120, deltaX: 0, cancelable: true, bubbles: true })
    el.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(el.scrollLeft).toBe(0)
    cleanup()
  })

  it('放行 Ctrl/Meta 缩放手势', () => {
    const el = createScrollableEl(600, 300)
    const cleanup = attachHorizontalWheel(el)

    const event = new WheelEvent('wheel', { deltaY: -40, cancelable: true, bubbles: true })
    Object.defineProperty(event, 'ctrlKey', { value: true })
    el.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(el.scrollLeft).toBe(0)
    cleanup()
  })
})

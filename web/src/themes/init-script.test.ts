import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { themeInitScript } from './init-script'

/**
 * 首帧脚本是内联字符串，没法按常规 import 断言，直接执行一遍看它对 DOM / 存储做了什么。
 * 这层测试的价值在于：它和水合后的 DeviceProvider 是同一套规则的两个实现，容易漂移。
 */

const realMatchMedia = window.matchMedia

function setSystemDark(dark: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('prefers-color-scheme: dark') ? dark : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

function runScript() {
  // eslint-disable-next-line no-new-func
  new Function(themeInitScript)()
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.className = ''
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-theme-effect')
  document.documentElement.removeAttribute('data-theme-mode')
  setSystemDark(false)
})

afterEach(() => {
  window.matchMedia = realMatchMedia
})

describe('首帧脚本：明暗解析', () => {
  it('没有节日主题时跟随用户偏好', () => {
    localStorage.setItem('theme', 'dark')
    runScript()
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('没有节日主题且偏好是跟随系统时看系统', () => {
    setSystemDark(true)
    runScript()
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('旧节日属性和覆盖值不再改变明暗', () => {
    document.documentElement.setAttribute('data-theme-mode', 'dark')
    localStorage.setItem('theme-mode-override', '{"id":"new-year","mode":"dark"}')
    localStorage.setItem('theme', 'light')
    setSystemDark(true)
    runScript()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('本地存储不可用时也能跟随系统深色', () => {
    setSystemDark(true)
    const storage = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    try {
      runScript()
      expect(document.documentElement.style.colorScheme).toBe('dark')
    }
    finally {
      storage.mockRestore()
    }
  })

  it('本地配色方案仍然被应用', () => {
    localStorage.setItem('color-scheme', 'violet')
    runScript()
    expect(document.documentElement.getAttribute('data-user-color')).toBe('violet')
  })
})

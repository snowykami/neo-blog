import type { ThemeDefinition } from '@/themes/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let authLoading = false
let mockActiveTheme: ThemeDefinition | null = null

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ user: { role: 'admin' }, loading: authLoading }),
}))

vi.mock('@/contexts/site-info-context', () => ({
  useSiteInfo: () => ({ siteInfo: { sceneParticles: { mode: 'rain' } } }),
}))
vi.mock('@/lib/visitor-weather', () => ({ readCachedVisitorWeather: () => null }))
vi.mock('next-intl', () => ({
  useLocale: () => 'zh-CN',
  useTranslations: (scope: string) => Object.assign(
    (key: string, args?: { name: string }) => `${scope}.${key} ${args?.name ?? ''}`,
    { has: () => true },
  ),
}))

vi.mock('@/themes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/themes')>()
  return {
    ...actual,
    resolveActiveTheme: () => mockActiveTheme,
  }
})

describe('节日与用户外观相互独立', () => {
  let host: HTMLDivElement
  let unmountCurrent: (() => void) | null = null

  beforeEach(() => {
    authLoading = false
    mockActiveTheme = null
    localStorage.clear()
    document.cookie = ''
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-theme-effect')
    document.documentElement.removeAttribute('data-theme-mode')
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (unmountCurrent) {
      unmountCurrent()
      unmountCurrent = null
    }
    host.remove()
  })

  async function mountProvider() {
    if (unmountCurrent) {
      unmountCurrent()
      unmountCurrent = null
    }
    const [React, { createRoot }, { ThemeProvider, useTheme }] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('./theme-context'),
    ])
    let api: ReturnType<typeof useTheme> | null = null
    function Probe() {
      api = useTheme()
      return null
    }
    const root = createRoot(host)
    unmountCurrent = () => {
      React.act(() => {
        root.unmount()
      })
    }
    await React.act(async () => {
      root.render(
        React.createElement(ThemeProvider, {
          children: React.createElement(Probe),
        }),
      )
    })
    await vi.dynamicImportSettled()
    return {
      act: React.act,
      getApi: () => api!,
    }
  }

  it('登录确认前不展示常驻雨，确认圣诞后直接展示雪，关闭节日才恢复雨', async () => {
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { ThemeProvider, useTheme } = await import('./theme-context')
    const { SceneParticlesProvider, useSceneParticles } = await import('./scene-particles-context')
    const { BUILTIN_THEME_MAP } = await import('@/themes')
    mockActiveTheme = BUILTIN_THEME_MAP.get('christmas')!
    authLoading = true
    const history: Array<string | null> = []
    let toggle: ReturnType<typeof useTheme>['setEnabled']
    function Probe() {
      toggle = useTheme().setEnabled
      history.push(useSceneParticles().kind)
      return null
    }
    const root = createRoot(host)
    unmountCurrent = () => React.act(() => root.unmount())
    const render = () => root.render(React.createElement(ThemeProvider, {
      children: React.createElement(SceneParticlesProvider, { children: React.createElement(Probe) }),
    }))
    await React.act(render)
    expect(history.at(-1)).toBeNull()
    authLoading = false
    await React.act(render)
    expect(history).not.toContain('rain')
    expect(history.at(-1)).toBe('snow')
    await React.act(() => toggle(false))
    expect(history.at(-1)).toBe('rain')
  })

  it('后台可预览仅有问候的教师节，清明保持静默', async () => {
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { ThemeProvider } = await import('./theme-context')
    const { ThemePackPreviewField } = await import('@/components/console/theme-pack-preview')
    const { writePreviewCookie } = await import('@/themes/preview')
    const root = createRoot(host)
    unmountCurrent = () => React.act(() => root.unmount())
    for (const id of ['teachers-day', 'qingming']) {
      writePreviewCookie(id)
      await React.act(() => root.render(React.createElement(ThemeProvider, {
        key: id,
        children: React.createElement(ThemePackPreviewField),
      })))
      if (id === 'teachers-day')
        expect(host.textContent).toContain('TopbarIsland.holiday ThemePack.names.teachers-day')
      else
        expect(host.textContent).not.toContain('TopbarIsland.holiday')
    }
    writePreviewCookie(null)
  })

  it('跨年、管理员预览和节日开关都不改根节点外观', async () => {
    const { BUILTIN_THEME_MAP } = await import('@/themes')
    const { writePreviewCookie } = await import('@/themes/preview')
    mockActiveTheme = BUILTIN_THEME_MAP.get('new-year')!
    const root = document.documentElement
    root.className = 'h-full dark'
    root.style.colorScheme = 'dark'
    root.dataset.userColor = 'violet'
    localStorage.setItem('theme-pack', 'off')
    const { act, getApi } = await mountProvider()
    expect(getApi().enabled).toBe(false)
    await act(async () => getApi().setEnabled(true))
    expect(getApi().enabled).toBe(true)
    expect(getApi().theme?.id).toBe('new-year')
    writePreviewCookie('never')
    await act(async () => getApi().refreshTheme())
    expect(getApi().theme).toBeNull()
    writePreviewCookie('christmas')
    await act(async () => getApi().refreshTheme())
    expect(getApi().theme?.particle).toBe('snow')
    writePreviewCookie(null)
    expect(root.className).toBe('h-full dark')
    expect(root.style.colorScheme).toBe('dark')
    expect(root.dataset.userColor).toBe('violet')
    expect(root.hasAttribute('data-theme')).toBe(false)
  })
})

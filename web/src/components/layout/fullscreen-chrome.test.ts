import { Activity, createElement } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { expect, it } from 'vitest'
import { NavProvider, useNav } from '@/contexts/nav-context'
import { FullscreenChrome } from './fullscreen-chrome'

function Header() {
  return createElement('header', null, useNav().fullscreen ? 'immersive' : 'sticky')
}

it('全屏防闪样式只用于首屏，缓存的星图 Portal 不隐藏其他路由的顶栏和页脚', () => {
  const chrome = createElement(FullscreenChrome)
  expect(renderToString(createElement(NavProvider, { children: chrome }))).toContain('data-site-footer')
  const container = document.createElement('div')
  const portal = document.createElement('div')
  const root = createRoot(container)
  function render(mode: 'visible' | 'hidden') {
    flushSync(() => root.render(createElement(NavProvider, {
      children: [
        createElement(Header, { key: 'header' }),
        createElement(Activity, { key: 'page', mode, children: createPortal(chrome, portal) }),
      ],
    })))
    expect(container.textContent).toBe(mode === 'visible' ? 'immersive' : 'sticky')
    expect(portal.querySelector('style')).toBeNull()
  }
  try {
    render('visible')
    render('hidden')
    render('visible')
  }
  finally {
    root.unmount()
  }
})

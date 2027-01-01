import type { FriendTechItem } from '@/models/friend'
import { NextIntlClientProvider } from 'next-intl'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import zhMessages from '@/locales/zh.json'
import { FriendCard, pickFriendAvatarTech } from './friend-card'
import { FriendTechIcon } from './friend-tech-icon'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('friend-card 技术栈展示与双端悬浮窗', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('techStack 为空时不渲染 info 按钮，且完整保留 cf-friends-* 爬虫结构', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            item: {
              name: '测试友链',
              url: 'https://blog.example.com',
              avatar: 'https://blog.example.com/avatar.png',
              description: '这是一个测试描述',
              colorKey: 'sky',
              healthStatus: 'healthy',
              latencyMs: 120,
              techStack: [],
            },
          }),
        }),
      )
    })

    const linkEl = container.querySelector('a.cf-friends-link')
    expect(linkEl).not.toBeNull()
    expect(linkEl?.getAttribute('href')).toBe('https://blog.example.com')
    expect(linkEl?.querySelector('.cf-friends-avatar')?.getAttribute('data-src')).toBe('https://blog.example.com/avatar.png')
    expect(linkEl?.querySelector('.cf-friends-name')?.textContent).toBe('测试友链')
    expect(container.querySelector('button')).toBeNull()
    // 信号状态使用显式 role="img" 承接 aria-label，避免裸 <span> 触发 aria-prohibited-attr
    const signalEl = container.querySelector('[role="img"]')
    expect(signalEl).not.toBeNull()
    expect(signalEl?.getAttribute('aria-label')).toContain('120')
    expect(container.querySelector('span:not([role])[aria-label]')).toBeNull()

    // 不可达状态的 ✕ 图标同样具备 role="img" 且无违规裸 span[aria-label]
    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            item: {
              name: '不可达友链',
              url: 'https://down.example.com',
              avatar: 'https://down.example.com/avatar.png',
              description: '离线测试',
              colorKey: 'rose',
              healthStatus: 'unreachable',
              techStack: [],
            },
          }),
        }),
      )
    })
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBeTruthy()
    expect(container.querySelector('span:not([role])[aria-label]')).toBeNull()

    // 非交互预览卡片（interactive=false）不应输出 cf-friends-* 爬虫类名，避免污染外部朋友圈抓取
    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            interactive: false,
            item: {
              name: '本站友链名片',
              url: 'https://self.example.com',
              avatar: 'https://self.example.com/avatar.png',
              description: '预览描述',
              colorKey: 'sky',
            },
          }),
        }),
      )
    })
    expect(container.querySelector('.cf-friends-link')).toBeNull()
    expect(container.querySelector('.cf-friends-name')).toBeNull()
    expect(container.querySelector('.cf-friends-avatar')).toBeNull()

    await act(async () => {
      root.unmount()
    })
  })

  it('techStack 非空时 info 按钮与 <a> 同级不嵌套，鼠标悬停展开/延迟收起，且点击不触发友链跳转', async () => {
    vi.useFakeTimers()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    const techStack: FriendTechItem[] = [
      { id: 'cloudflare', name: 'Cloudflare', category: 'cdn' },
      { id: 'caddy', name: 'Caddy', category: 'server' },
      { id: 'neo-blog', name: 'neo-blog', category: 'cms' },
      { id: 'nextjs', name: 'Next.js', category: 'framework' },
      { id: 'react', name: 'React', category: 'framework' },
    ]

    const onAnchorClick = vi.fn((e: Event) => e.preventDefault())

    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            item: {
              name: '雪神的博客',
              url: 'https://blog.sfkm.me',
              avatar: 'https://blog.sfkm.me/avatar.png',
              description: '技术与生活随笔',
              colorKey: 'ocean',
              healthStatus: 'healthy',
              latencyMs: 86,
              techStack,
            },
          }),
        }),
      )
    })

    const linkEl = container.querySelector('a.cf-friends-link')!
    expect(linkEl).not.toBeNull()
    linkEl.addEventListener('click', onAnchorClick)

    // 严禁 <a> 内部嵌套 <button>
    expect(linkEl.querySelector('button')).toBeNull()

    const infoBtn = container.querySelector('button[aria-label*="雪神的博客"]') as HTMLButtonElement
    expect(infoBtn).not.toBeNull()
    expect(infoBtn.className).toContain('size-7')

    // 桌面鼠标移入触发延迟开启（React 的 onPointerEnter 基于底层冒泡的 pointerover 合成）
    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      vi.advanceTimersByTime(80)
    })

    const popover = document.body.querySelector('[data-slot="popover-content"]') as HTMLElement
    expect(popover).not.toBeNull()
    expect(popover.textContent).toContain('站点技术栈')
    expect(popover.textContent).toContain('86 ms')
    expect(popover.textContent).toContain('Cloudflare')
    expect(popover.textContent).toContain('Caddy')
    expect(popover.textContent).toContain('neo-blog')
    expect(popover.textContent).toContain('Next.js')
    expect(popover.textContent).toContain('React')

    // 鼠标从按钮移向浮层内容期间（<150ms）保持打开
    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }))
      vi.advanceTimersByTime(80)
      popover.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      vi.advanceTimersByTime(200)
    })
    expect(document.body.querySelector('[data-slot="popover-content"]')).not.toBeNull()

    // 纯悬停展开态下，鼠标离开浮层超过 150ms 后自动收起
    await act(async () => {
      popover.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }))
      vi.advanceTimersByTime(180)
    })
    expect(document.body.querySelector('[data-slot="popover-content"]')).toBeNull()

    // 悬停展开后单击 info 按钮应将其固定：鼠标移出超过 150ms 仍保持打开，再次点击才关闭，且全程不触发 <a> 跳转
    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      vi.advanceTimersByTime(80)
    })
    expect(document.body.querySelector('[data-slot="popover-content"]')).not.toBeNull()

    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
      infoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      infoBtn.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }))
      vi.advanceTimersByTime(300)
    })
    expect(onAnchorClick).not.toHaveBeenCalled()
    expect(document.body.querySelector('[data-slot="popover-content"]')).not.toBeNull()

    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
      infoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('[data-slot="popover-content"]')).toBeNull()

    // 移动端触屏轻点展开、再次轻点收起，且全程不触发 <a> 跳转
    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      infoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onAnchorClick).not.toHaveBeenCalled()
    expect(document.body.querySelector('[data-slot="popover-content"]')).not.toBeNull()

    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      infoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onAnchorClick).not.toHaveBeenCalled()
    expect(document.body.querySelector('[data-slot="popover-content"]')).toBeNull()

    await act(async () => {
      root.unmount()
    })
  })

  it('friendTechIcon 覆盖常见指纹与分类兜底图标', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    const ids = [
      ['cloudflare', 'cdn'],
      ['liteyuki', 'cdn'],
      ['github-pages', 'cdn'],
      ['vercel', 'cdn'],
      ['edgeone', 'cdn'],
      ['nginx', 'server'],
      ['tengine', 'server'],
      ['caddy', 'server'],
      ['hexo', 'cms'],
      ['astro', 'cms'],
      ['wordpress', 'cms'],
      ['halo', 'cms'],
      ['rspress', 'cms'],
      ['fumadocs', 'cms'],
      ['nextra', 'cms'],
      ['mintlify', 'cms'],
      ['starlight', 'cms'],
      ['zensical', 'cms'],
      ['mkdocs', 'cms'],
      ['docsify', 'cms'],
      ['valaxy', 'cms'],
      ['zola', 'cms'],
      ['eleventy', 'cms'],
      ['vanblog', 'cms'],
      ['clarity', 'cms'],
      ['misskey', 'cms'],
      ['uptime-kuma', 'cms'],
      ['nextjs', 'framework'],
      ['sveltekit', 'framework'],
      ['remix', 'framework'],
      ['gatsby', 'framework'],
      ['solidjs', 'framework'],
      ['angular', 'framework'],
      ['vue', 'framework'],
      ['vite', 'framework'],
      ['unknown-cdn', 'cdn'],
      ['unknown-cms', 'cms'],
    ] as const

    await act(async () => {
      root.render(
        React.createElement(
          'div',
          null,
          ids.map(([id, category]) => React.createElement(FriendTechIcon, { key: id, id, category })),
        ),
      )
    })

    expect(container.querySelectorAll('svg, img').length).toBe(ids.length)

    await act(async () => {
      root.unmount()
    })
  })

  it('存在 lastPostAt 时保持统一 h-[80px] 卡片高度，支持悬停紧凑角标、按最近更新常驻角标及无技术栈时的 ⓘ 浮窗详情', async () => {
    vi.useFakeTimers()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          timeZone: 'UTC',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            referenceTime: Date.parse('2027-01-01T00:00:00Z'),
            item: {
              name: 'Alice 博客',
              url: 'https://alice.example.com',
              avatar: 'https://alice.example.com/avatar.png',
              description: '技术与随笔',
              colorKey: 'sky',
              lastPostAt: '2025-03-16T16:30:00Z',
            },
          }),
        }),
      )
    })

    const cardEl = container.querySelector('.friend-card-adaptive')!
    expect(cardEl.className).toContain('h-[80px]')
    const linkEl = container.querySelector('a.cf-friends-link')!
    expect(linkEl.querySelector('.cf-friends-name')?.textContent).toBe('Alice 博客')
    // 正文流内不渲染第 3 行日期，避免不同卡片行高不一致或污染外部爬虫节点
    expect(linkEl.querySelector('time')).toBeNull()
    // 默认模式下提供悬停渐显的紧凑日期微胶囊
    expect(container.querySelector('.friend-card-hover-date')?.textContent).toBe('2025-03 更新')

    // 即使 techStack 为空，只要存在 lastPostAt 也会渲染 ⓘ 按钮以供桌面/移动端查看完整日期
    const infoBtn = container.querySelector('button[aria-label*="Alice 博客"]') as HTMLButtonElement
    expect(infoBtn).not.toBeNull()
    await act(async () => {
      infoBtn.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      vi.advanceTimersByTime(80)
    })
    const popover = document.body.querySelector('[data-slot="popover-content"]') as HTMLElement
    expect(popover).not.toBeNull()
    expect(popover.textContent).toContain('2025-03-16')

    // 切换到「按最近更新」模式（showActivityBadge=true）时右上角常驻紧凑日期角标，且卡片高度依然为 h-[80px]
    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          timeZone: 'Asia/Shanghai',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            showActivityBadge: true,
            referenceTime: Date.parse('2026-12-31T16:01:00Z'),
            item: {
              name: 'Alice 博客',
              url: 'https://alice.example.com',
              avatar: 'https://alice.example.com/avatar.png',
              description: '技术与随笔',
              colorKey: 'sky',
              lastPostAt: '2026-12-31T15:59:00Z',
            },
          }),
        }),
      )
    })
    expect(container.querySelector('.friend-card-adaptive')?.className).toContain('h-[80px]')
    expect(container.querySelector('.friend-card-hover-date')).toBeNull()
    expect(container.querySelector('.friend-card-meta time')?.textContent).toBe('昨天 更新')
    expect(container.querySelector('.friend-card-meta time')?.parentElement?.title).toBe('最近更新 2026-12-31 23:59:00')

    await act(async () => {
      root.unmount()
    })
  })

  it('头像右下角徽标优先展示博客 CMS，无 CMS 时回退前端框架并强制使用官方方形图标', async () => {
    expect(pickFriendAvatarTech([
      { id: 'cloudflare', name: 'Cloudflare', category: 'cdn' },
      { id: 'hugo', name: 'Hugo', category: 'cms' },
      { id: 'react', name: 'React', category: 'framework' },
    ])?.id).toBe('hugo')

    expect(pickFriendAvatarTech([
      { id: 'vercel', name: 'Vercel', category: 'cdn' },
      { id: 'nextjs', name: 'Next.js', category: 'framework' },
      { id: 'react', name: 'React', category: 'framework' },
    ])?.id).toBe('nextjs')

    expect(pickFriendAvatarTech([
      { id: 'cloudflare', name: 'Cloudflare', category: 'cdn' },
      { id: 'nginx', name: 'Nginx', category: 'server' },
    ])).toBeNull()

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    // 场景 1：无 CMS 时回退 Next.js 前端框架，头像徽标使用官方圆形矢量图标 nextjs-official.svg（非 VTuber 贴纸）
    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            item: {
              name: 'Next 博客',
              url: 'https://next.example.com',
              avatar: 'https://next.example.com/avatar.png',
              description: 'Next.js 驱动',
              colorKey: 'sky',
              techStack: [
                { id: 'vercel', name: 'Vercel', category: 'cdn' },
                { id: 'nextjs', name: 'Next.js', category: 'framework' },
                { id: 'react', name: 'React', category: 'framework' },
              ],
            },
          }),
        }),
      )
    })

    const nextBadge = container.querySelector('[data-friend-avatar-tech="nextjs"]') as HTMLElement
    expect(nextBadge).not.toBeNull()
    expect(nextBadge.getAttribute('title')).toBe('Next.js')
    const nextImg = nextBadge.querySelector('img')
    expect(nextImg?.getAttribute('src')).toBe('/tech-logos/nextjs-official.svg')

    // 场景 2：同时存在 CMS（Hugo）与框架（Vue）时优先展示 Hugo 官方图标
    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            item: {
              name: 'Hugo 博客',
              url: 'https://hugo.example.com',
              avatar: 'https://hugo.example.com/avatar.png',
              description: 'Hugo 驱动',
              colorKey: 'rose',
              techStack: [
                { id: 'cloudflare', name: 'Cloudflare', category: 'cdn' },
                { id: 'hugo', name: 'Hugo', category: 'cms' },
                { id: 'vue', name: 'Vue', category: 'framework' },
              ],
            },
          }),
        }),
      )
    })

    const hugoBadge = container.querySelector('[data-friend-avatar-tech="hugo"]') as HTMLElement
    expect(hugoBadge).not.toBeNull()
    expect(hugoBadge.querySelector('img')?.getAttribute('src')).toBe('/tech-logos/hugo.svg')

    // 场景 3：仅有 CDN/服务器时不渲染头像右下角徽标
    await act(async () => {
      root.render(
        React.createElement(NextIntlClientProvider, {
          locale: 'zh',
          messages: zhMessages,
          children: React.createElement(FriendCard, {
            item: {
              name: '静态站',
              url: 'https://static.example.com',
              avatar: 'https://static.example.com/avatar.png',
              description: '纯静态',
              colorKey: 'mint',
              techStack: [
                { id: 'cloudflare', name: 'Cloudflare', category: 'cdn' },
                { id: 'nginx', name: 'Nginx', category: 'server' },
              ],
            },
          }),
        }),
      )
    })

    expect(container.querySelector('[data-friend-avatar-tech]')).toBeNull()

    await act(async () => {
      root.unmount()
    })
  })

  it('长名称溢出时悬停启用跑马灯，离开恢复省略，且 .cf-friends-name 始终仅保留单份文本', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    const cancelMock = vi.fn()
    const animateMock = vi.fn(() => ({ cancel: cancelMock }))
    const origAnimate = Element.prototype.animate
    Element.prototype.animate = animateMock as unknown as typeof Element.prototype.animate

    try {
      await act(async () => {
        root.render(
          React.createElement(NextIntlClientProvider, {
            locale: 'zh',
            messages: zhMessages,
            children: React.createElement(FriendCard, {
              showActivityBadge: true,
              item: {
                name: 'Wcowin\'s Very Long Blog Title',
                url: 'https://wcowin.work',
                avatar: 'https://wcowin.work/avatar.png',
                description: '知足且上进',
                colorKey: 'lavender',
                lastPostAt: '2026-11-19T00:00:00Z',
                techStack: [{ id: 'zensical', name: 'Zensical', category: 'cms' }],
              },
            }),
          }),
        )
      })

      const link = container.querySelector('.cf-friends-link') as HTMLAnchorElement
      const viewport = container.querySelector('[data-friend-title-marquee]') as HTMLElement
      const titleEl = container.querySelector('.cf-friends-name') as HTMLElement
      expect(viewport.getAttribute('data-friend-title-marquee')).toBe('idle')

      // 模拟名称溢出：可视宽 100px，文本自然宽 220px
      Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 100 })
      Object.defineProperty(titleEl, 'scrollWidth', { configurable: true, value: 220 })

      await act(async () => {
        link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })

      expect(viewport.getAttribute('data-friend-title-marquee')).toBe('running')
      // 爬虫读取 .cf-friends-name 仍为单份完整名称，不会被跑马灯副本污染
      expect(container.querySelectorAll('.cf-friends-name').length).toBe(1)
      expect(container.querySelector('.cf-friends-name')?.textContent).toBe('Wcowin\'s Very Long Blog Title')
      expect(animateMock).toHaveBeenCalledTimes(2)

      // 鼠标移出后取消动画并恢复省略态
      await act(async () => {
        link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      })

      expect(viewport.getAttribute('data-friend-title-marquee')).toBe('idle')
      expect(cancelMock).toHaveBeenCalledTimes(2)

      // 模拟未溢出（自然宽 80px <= 可视宽 100px）：悬停不启动跑马灯
      animateMock.mockClear()
      Object.defineProperty(container.querySelector('.cf-friends-name') as HTMLElement, 'scrollWidth', { configurable: true, value: 80 })
      await act(async () => {
        link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(viewport.getAttribute('data-friend-title-marquee')).toBe('idle')
      expect(animateMock).not.toHaveBeenCalled()

      await act(async () => {
        root.unmount()
      })
    }
    finally {
      Element.prototype.animate = origAnimate
    }
  })
})

import { imageConfigDefault } from 'next/dist/shared/lib/image-config'
import { ImageConfigContext } from 'next/dist/shared/lib/image-config-context.shared-runtime'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ImageOptimizeProvider } from '@/contexts/image-optimize-context'
import { IMAGE_QUALITIES } from '@/utils/common/image'
import { ImageAvatar } from './image-avatar'

describe('image-avatar 服务端直出 <img>', () => {
  it('传入固定像素 sizes 时，SSR 输出精简 1x/2x srcSet（不膨胀 16 档响应式宽图），并根据 eager 控制加载时机', () => {
    const lazyHtml = renderToStaticMarkup(
      React.createElement(ImageAvatar, {
        src: '/uploads/avatar.png',
        alt: 'Alice',
        fallback: 'A',
        sizes: '48px',
      }),
    )
    expect(lazyHtml).toContain('<img')
    expect(lazyHtml).toContain('data-slot="avatar-image"')
    expect(lazyHtml).toContain('srcSet="/_next/image?')
    expect(lazyHtml).toContain('width="48"')
    expect(lazyHtml).toContain('height="48"')
    expect(lazyHtml).toContain('1x')
    expect(lazyHtml).toContain('2x')
    expect(lazyHtml).not.toContain('3840w')
    expect(lazyHtml).toContain('loading="lazy"')

    const eagerHtml = renderToStaticMarkup(
      React.createElement(ImageAvatar, {
        src: '/uploads/avatar.png',
        alt: 'Alice',
        fallback: 'A',
        sizes: '80px',
        eager: true,
      }),
    )
    expect(eagerHtml).toContain('loading="eager"')
    expect(eagerHtml).toContain('width="80"')
    expect(eagerHtml).toContain('height="80"')

    // 传入响应式 sizes 时仍回退 fill + sizes 保证兼容
    const responsiveHtml = renderToStaticMarkup(
      React.createElement(ImageAvatar, {
        src: '/uploads/avatar.png',
        alt: 'Alice',
        fallback: 'A',
        sizes: '(min-width: 768px) 80px, 48px',
      }),
    )
    expect(responsiveHtml).toContain('sizes="(min-width: 768px) 80px, 48px"')
  })

  it('设置 fallbackDelayMs 时 SSR 不先渲染兜底文字；无图片时直接输出兜底内容', () => {
    const delayedHtml = renderToStaticMarkup(
      React.createElement(ImageAvatar, {
        src: '/uploads/avatar.png',
        alt: 'Alice',
        fallback: 'A',
        fallbackDelayMs: 600,
      }),
    )
    expect(delayedHtml).toContain('<img')
    expect(delayedHtml).not.toContain('data-slot="avatar-fallback"')

    const emptyHtml = renderToStaticMarkup(
      React.createElement(ImageAvatar, {
        src: '',
        alt: 'Alice',
        fallback: 'A',
        fallbackDelayMs: 600,
      }),
    )
    expect(emptyHtml).not.toContain('<img')
    expect(emptyHtml).toContain('data-slot="avatar-fallback"')
    expect(emptyHtml).toContain('>A<')

    const nullHtml = renderToStaticMarkup(
      React.createElement(ImageAvatar, {
        src: null,
        alt: 'Alice',
        fallback: 'A',
      }),
    )
    expect(nullHtml).not.toContain('<img')
    expect(nullHtml).toContain('data-slot="avatar-fallback"')
  })

  it('经 ImageOptimizeProvider 下发运行时白名单时，SSR 为白名单远程头像生成 /_next/image 优化链接', () => {
    const optimizedHtml = renderToStaticMarkup(
      React.createElement(ImageOptimizeProvider, {
        hosts: ['sfkm-blog.r2.liteyuki.org'],
        children: React.createElement(ImageAvatar, {
          src: 'https://sfkm-blog.r2.liteyuki.org/snowykami-blog/avatar.png',
          alt: 'Owner',
          fallback: 'O',
          sizes: '80px',
          eager: true,
        }),
      }),
    )
    expect(optimizedHtml).toContain('<img')
    expect(optimizedHtml).toContain('srcSet="/_next/image?url=https%3A%2F%2Fsfkm-blog.r2.liteyuki.org%2Fsnowykami-blog%2Favatar.png')

    const unoptimizedHtml = renderToStaticMarkup(
      React.createElement(ImageOptimizeProvider, {
        hosts: [],
        children: React.createElement(ImageAvatar, {
          src: 'https://sfkm-blog.r2.liteyuki.org/snowykami-blog/avatar.png',
          alt: 'Owner',
          fallback: 'O',
          sizes: '80px',
          eager: true,
        }),
      }),
    )
    expect(unoptimizedHtml).toContain('src="https://sfkm-blog.r2.liteyuki.org/snowykami-blog/avatar.png"')
    expect(unoptimizedHtml).not.toContain('/_next/image')
  })

  it('在配置 45/60/75 档位后按头像尺寸自动选择 q=45/60/75，并允许显式覆盖', () => {
    const config = { ...imageConfigDefault, qualities: [...IMAGE_QUALITIES] }
    const renderWithSizes = (sizes: string, quality?: 45 | 60 | 75) => renderToStaticMarkup(
      React.createElement(ImageConfigContext.Provider, {
        value: config,
        children: React.createElement(ImageAvatar, {
          src: '/uploads/avatar.png',
          alt: 'Alice',
          fallback: 'A',
          sizes,
          quality,
        }),
      }),
    )

    expect(renderWithSizes('48px')).toContain('q=45')
    expect(renderWithSizes('80px')).toContain('q=60')
    expect(renderWithSizes('128px')).toContain('q=75')
    expect(renderWithSizes('48px', 75)).toContain('q=75')
  })

  it('友链缩略图接口 /api/v1/friends/avatar/ 保持直连，避免被 /_next/image 二次代理或拦截 .ico/.svg', () => {
    const html = renderToStaticMarkup(
      React.createElement(ImageAvatar, {
        src: '/api/v1/friends/avatar/12/a1b2c3d4e5f60708',
        fallbackSrc: 'https://nextjs.org/favicon.ico',
        alt: 'Next.js',
        fallback: 'N',
        sizes: '48px',
      }),
    )
    expect(html).toContain('src="/api/v1/friends/avatar/12/a1b2c3d4e5f60708"')
    expect(html).not.toContain('/_next/image')
  })
})

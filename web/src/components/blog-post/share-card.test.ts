// @vitest-environment node
import { Buffer } from 'node:buffer'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { ImageResponse } from 'next/og'
import QRCode from 'qrcode'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SHARE_CARD_SIZE, ShareCard } from './share-card'

const FONT_FILE = path.resolve(process.cwd(), 'src/assets/fonts/NotoSansSC-Medium.subset.ttf')

// 1x1 蓝色 PNG，用于测试有封面图时的 Satori 渲染路径
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function renderPng(props: Parameters<typeof ShareCard>[0], previewName?: string) {
  const font = await readFile(FONT_FILE)
  const res = new ImageResponse(ShareCard(props), {
    ...SHARE_CARD_SIZE,
    fonts: [{ name: 'Noto Sans SC', data: font, weight: 500, style: 'normal' }],
  })
  const buf = Buffer.from(await res.arrayBuffer())
  if (previewName && process.env.SHARE_CARD_PREVIEW_DIR) {
    await mkdir(process.env.SHARE_CARD_PREVIEW_DIR, { recursive: true })
    await writeFile(path.join(process.env.SHARE_CARD_PREVIEW_DIR, previewName), buf)
  }
  return buf
}

describe('share-card (Satori ImageResponse)', () => {
  it.each(['blue', 'green', 'orange', 'pink', 'red', 'rose', 'violet', 'yellow', 'unknown', undefined])(
    '分享图与网页浅色主题使用同一主色（%s）',
    async (colorScheme) => {
      const scheme = !colorScheme || colorScheme === 'unknown' ? 'blue' : colorScheme
      const css = await readFile(path.resolve(process.cwd(), 'src/app/styles', `${scheme}.css`), 'utf8')
      const primary = css.match(/--radix-11:\s*(#[a-f0-9]{6});/i)?.[1]
      expect(primary).toBeDefined()
      for (const cover of [null, TINY_PNG]) {
        const html = renderToStaticMarkup(ShareCard({
          colorScheme,
          cover,
          siteName: 'Blog',
          siteHost: 'example.org',
          title: '标题',
          description: '摘要',
          labels: ['技术'],
          author: '作者',
          date: '2026-12-19',
          logo: null,
          avatar: null,
          qr: null,
          scanText: '扫码阅读全文',
        }))
        expect(html).toContain(`background-color:${primary}`)
      }
    },
  )

  it('无封面时可正常渲染为 PNG', async () => {
    const qrBuf = await QRCode.toBuffer('https://blog.sfkm.me/p/geodns-cdn', { type: 'png', margin: 2, width: 300 })
    const qr = `data:image/png;base64,${qrBuf.toString('base64')}`

    const png = await renderPng({
      siteName: 'Snowykami\'s Blog',
      siteHost: 'blog.sfkm.me',
      colorScheme: 'blue',
      title: '使用 GeoDNS 实现自建 CDN 节点分流',
      description: '博客备案后换用大陆 CDN 节点，速度明显变快，但机房屏蔽海外 IP，Google、Bing 等搜索引擎抓取和海外访客访问都受影响。',
      category: '技术',
      labels: ['技术', '博客', '自托管'],
      author: '远野千束(snowykami)',
      date: '2026-12-02',
      cover: null,
      logo: null,
      avatar: null,
      qr,
      scanText: '扫码阅读全文',
    }, 'no-cover.png')

    // 校验 PNG 文件头魔数
    expect(png.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]))).toBe(true)
    expect(png.byteLength).toBeGreaterThan(10_000)
  })

  it('有封面时可正常渲染为 PNG', async () => {
    const png = await renderPng({
      siteName: 'Snowykami\'s Blog',
      siteHost: 'blog.sfkm.me',
      colorScheme: 'violet',
      title: '带封面的文章分享图测试',
      description: '验证顶部全宽封面、悬浮站点胶囊与底部作者信息在 Satori 下正常渲染。',
      category: '随笔',
      labels: ['设计', '前端'],
      author: 'snowykami',
      date: '2026-12-02',
      cover: TINY_PNG,
      logo: TINY_PNG,
      avatar: TINY_PNG,
      qr: TINY_PNG,
      scanText: '扫码阅读全文',
    }, 'with-cover.png')

    expect(png.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]))).toBe(true)
    expect(png.byteLength).toBeGreaterThan(10_000)
  })
})

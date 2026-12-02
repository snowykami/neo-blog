import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { getTranslations } from 'next-intl/server'
import { ImageResponse } from 'next/og'
import QRCode from 'qrcode'
import { getCachedSiteInfoOrFallback } from '@/api/misc.server'
import { getPostByIdServer } from '@/api/post.server'
import { getSharp, IMAGE_RESPONSE_SAFE_MIMES, MAX_INPUT_PIXELS, sniffImageMime } from '@/app/api/site-icon/icon-render'
import { SHARE_CARD_SIZE, ShareCard } from '@/components/blog-post/share-card'
import { localizePath, routing } from '@/i18n/routing'
import { stripInlineMarkdown } from '@/utils/common/inline-markdown'
import { getPostUrl } from '@/utils/common/route'
import { formatDisplayName } from '@/utils/common/username'

/*
 * 文章分享图（Open Graph / Twitter Card），同时用于站内「分享」弹窗的预览：
 * - 访问路径 /p/{slug 或 id}/share-image，排版见 components/blog-post/share-card.tsx
 * - 用 route handler 而不是 opengraph-image 文件约定：约定文件放在 (main) 路由组里不生效（Next 16.4 + Turbopack），
 *   改由 page.tsx 的 generateMetadata 显式写入 og:image / twitter:image
 * - 惰性生成：没人请求就不生成，首次请求时才渲染；结果在内存里缓存 10 分钟，
 *   文章更新后前端会把更新时间作为 v 拼进地址（见 getPostShareImageUrl），地址一变即重新渲染
 * - 标题摘要按字符数截断；封面抓取失败、文章不存在时仍然出图，不让爬虫拿到错误页
 * - 字体为 Noto Sans SC 子集（satori 只支持 ttf / otf / woff），生成方式见 src/assets/fonts/README.md
 */

const FONT_FILE = new URL('../../../../../../assets/fonts/NotoSansSC-Medium.subset.ttf', import.meta.url)
// 字体只读取一次，后续请求复用同一个 Promise
const fontData = readFile(FONT_FILE)

// 截断长度按竖版卡片估算：无封面时有充足书摘区，标题最多 4 行、摘要最多 ~5 行
const TITLE_MAX = 54
const DESC_MAX = 156
// 带封面时下方给标题与摘要保留紧凑空间：标题 3 行、摘要 2–3 行
const TITLE_MAX_COVER = 42
const DESC_MAX_COVER = 72
const LABEL_MAX = 3
const LABEL_MAX_CHARS = 12
const CATEGORY_MAX_CHARS = 12
const SITE_NAME_MAX = 18
// 抓图（封面 / 站点图标）的最长等待，慢图直接跳过，避免分享图接口变慢
const IMAGE_TIMEOUT_MS = 4000
const IMAGE_MAX_BYTES = 6_000_000
// 生成结果的有效期：同一地址超过 10 分钟就重新渲染，浏览器 / CDN 端保持一致
const IMAGE_TTL_MS = 10 * 60 * 1000
const CACHE_CONTROL = 'public, max-age=600, s-maxage=600'
// 同时缓存的图片数量上限，长期运行也不会无限占用内存
const IMAGE_CACHE_MAX = 64

// 已生成图片的内存缓存：key 为「文章 key + 地址里的版本号」，命中就不必再请求后端与渲染
const imageCache = new Map<string, { body: ArrayBuffer, generatedAt: number }>()

function readImageCache(key: string): ArrayBuffer | null {
  const entry = imageCache.get(key)
  if (!entry)
    return null
  if (Date.now() - entry.generatedAt > IMAGE_TTL_MS) {
    imageCache.delete(key)
    return null
  }
  return entry.body
}

function writeImageCache(key: string, body: ArrayBuffer) {
  const now = Date.now()
  // 先清掉过期项，再看数量上限
  for (const [cachedKey, entry] of imageCache) {
    if (now - entry.generatedAt > IMAGE_TTL_MS)
      imageCache.delete(cachedKey)
  }
  imageCache.set(key, { body, generatedAt: now })
  // Map 按插入顺序遍历，超限时从最早写入的开始淘汰
  for (const cachedKey of imageCache.keys()) {
    if (imageCache.size <= IMAGE_CACHE_MAX)
      break
    imageCache.delete(cachedKey)
  }
}

function pngResponse(body: ArrayBuffer, cacheState: 'hit' | 'miss') {
  return new Response(body, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': CACHE_CONTROL,
      // 便于排查命中情况：命中内存缓存时不渲染、不访问后端
      'X-Share-Image-Cache': cacheState,
    },
  })
}

export async function GET(request: Request, { params }: { params: Promise<{ locale: string, id: string }> }) {
  const { locale: rawLocale, id } = await params
  // Route Handler 里取不到根参数（next/root-params），语言从路由参数显式传下去
  const locale = routing.locales.includes(rawLocale) ? rawLocale : routing.defaultLocale
  // 版本号由前端按文章更新时间生成，文章一改动地址就变，旧缓存自然失效
  const version = new URL(request.url).searchParams.get('v') ?? ''
  const cacheKey = `${locale}\u0000${id}\u0000${version}`

  const cached = readImageCache(cacheKey)
  if (cached)
    return pngResponse(cached, 'hit')

  const body = await renderShareImage({ id, locale, request })
  writeImageCache(cacheKey, body)
  return pngResponse(body, 'miss')
}

async function renderShareImage({ id, locale, request }: { id: string, locale: string, request: Request }): Promise<ArrayBuffer> {
  const [post, siteInfo, font, scanText] = await Promise.all([
    getPostByIdServer({ id }).then(res => res.data).catch(() => null),
    getCachedSiteInfoOrFallback(),
    fontData,
    scanTextOf(locale),
  ])

  // 二维码打开的是同一种语言的文章页
  const postPath = localizePath(post ? getPostUrl({ post }) : `/p/${encodeURIComponent(id)}`, locale)
  // 二维码必须是绝对地址：优先站点配置，没配置时退回本次请求的域名
  const origin = siteInfo.baseUrl?.replace(/\/+$/, '') || new URL(request.url).origin
  const absoluteUrl = `${origin}${postPath}`

  const [cover, logo, avatar, qr] = await Promise.all([
    toDataUrl(post?.cover, origin, { maxWidth: 1080, maxHeight: 540 }),
    toDataUrl(siteInfo.metadata.icon, origin, { maxWidth: 128, maxHeight: 128 }),
    toDataUrl(post?.user?.avatarUrl, origin, { maxWidth: 128, maxHeight: 128 }),
    toQrDataUrl(absoluteUrl),
  ])

  // 分类、标签、站点名过长时截断，避免整行超出画布宽度
  const category = post?.category?.name ? clip(post.category.name, CATEGORY_MAX_CHARS) : undefined
  const labels = (post?.labels ?? []).map(label => clip(label.name, LABEL_MAX_CHARS)).filter(Boolean).slice(0, LABEL_MAX)
  const author = post?.user ? formatDisplayName(post.user) : ''
  const date = post?.createdAt ? post.createdAt.slice(0, 10) : ''
  const rawDescription = plainText(post?.description) || plainText(post?.excerpt) || plainText(siteInfo.metadata.description)

  const image = new ImageResponse(
    (
      <ShareCard
        siteName={clip(siteInfo.metadata.name, SITE_NAME_MAX)}
        siteHost={hostOf(origin)}
        colorScheme={siteInfo.defaultColorScheme}
        title={clip(plainText(post?.title) || siteInfo.metadata.name, cover ? TITLE_MAX_COVER : TITLE_MAX)}
        description={clip(rawDescription, cover ? DESC_MAX_COVER : DESC_MAX)}
        category={category}
        labels={labels}
        author={author}
        date={date}
        cover={cover}
        logo={logo}
        avatar={avatar}
        qr={qr}
        scanText={scanText}
      />
    ),
    {
      ...SHARE_CARD_SIZE,
      fonts: [{ name: 'Noto Sans SC', data: font, weight: 500, style: 'normal' }],
    },
  )

  return image.arrayBuffer()
}

/** 二维码下方提示语跟随界面语言（地址里的语言前缀），取不到时退回中文 */
async function scanTextOf(locale: string) {
  try {
    return await getTranslations({ locale, namespace: 'Share' }).then(t => t('card_scan'))
  }
  catch {
    return '扫码阅读全文'
  }
}

function plainText(value?: string | null) {
  return value ? stripInlineMarkdown(value).replace(/\s+/g, ' ').trim() : ''
}

function clip(text: string, max: number) {
  if (text.length <= max)
    return text
  return `${text.slice(0, max - 1).trimEnd()}…`
}

function hostOf(origin?: string) {
  if (!origin)
    return ''
  try {
    return new URL(origin).host
  }
  catch {
    return ''
  }
}

/** 二维码：转成 data URL 交给 satori 绘制，容错率取 M，够扫但不至于太密 */
async function toQrDataUrl(url: string) {
  try {
    const buffer = await QRCode.toBuffer(url, {
      type: 'png',
      // 留出 2 个模块的白边，配合圆角与卡片背景保证可扫
      margin: 2,
      width: 300,
      errorCorrectionLevel: 'M',
      color: { dark: '#16181dff', light: '#ffffffff' },
    })
    return `data:image/png;base64,${buffer.toString('base64')}`
  }
  catch {
    return null
  }
}

/**
 * 图片转成 Satori 兼容的 data URL：
 * - 站内相对路径统一按当前站点 origin 补全
 * - Satori 仅原生支持 PNG/JPEG/GIF/SVG；WebP/AVIF/ICO 等格式通过 sharp 转为 PNG，
 *   转换不可用或失败时返回 null（交由卡片渲染兜底徽章，避免 Satori 静默输出透明白洞）
 */
async function toDataUrl(
  src: string | null | undefined,
  origin: string,
  bounds?: { maxWidth: number, maxHeight: number },
): Promise<string | null> {
  if (!src)
    return null
  const url = /^https?:\/\//i.test(src) ? src : `${origin}${src.startsWith('/') ? '' : '/'}${src}`
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) })
    const headerType = res.headers.get('content-type') ?? ''
    if (!res.ok)
      return null
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > IMAGE_MAX_BYTES)
      return null
    const mime = sniffImageMime(bytes, headerType)
    if (!mime)
      return null
    if (IMAGE_RESPONSE_SAFE_MIMES.has(mime))
      return `data:${mime};base64,${bytes.toString('base64')}`

    // WebP / AVIF 等非原生支持格式：用 sharp 转为 PNG 再交给 Satori
    const sharp = getSharp()
    if (!sharp)
      return null
    let pipeline = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate()
    if (bounds)
      pipeline = pipeline.resize(bounds.maxWidth, bounds.maxHeight, { fit: 'cover' })
    const png = await pipeline.png({ compressionLevel: 6 }).toBuffer()
    return `data:image/png;base64,${png.toString('base64')}`
  }
  catch {
    return null
  }
}

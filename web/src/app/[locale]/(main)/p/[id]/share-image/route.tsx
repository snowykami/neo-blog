import type { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { getTranslations } from 'next-intl/server'
import { ImageResponse } from 'next/og'
import QRCode from 'qrcode'
import { getCachedSiteInfoOrFallback } from '@/api/misc.server'
import { getPostByIdServer } from '@/api/post.server'
import { getPublicContentTranslation } from '@/api/translation'
import { getSharp, IMAGE_RESPONSE_SAFE_MIMES, loadSafeIconSource, MAX_INPUT_PIXELS } from '@/app/api/site-icon/icon-render'
import { SHARE_CARD_SIZE, ShareCard } from '@/components/blog-post/share-card'
import { localizePath, routing } from '@/i18n/routing'
import { localeToTranslationLang } from '@/models/translation'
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
// 惰性加载字体，失败时清空缓存允许后续请求自愈重试
let fontDataPromise: Promise<Buffer> | null = null
function loadFontData(): Promise<Buffer> {
  if (!fontDataPromise) {
    fontDataPromise = readFile(FONT_FILE).catch((err) => {
      fontDataPromise = null
      throw err
    })
  }
  return fontDataPromise
}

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
// 生成结果的有效期：同一地址超过 10 分钟就重新渲染，浏览器 / CDN 端保持一致
const IMAGE_TTL_MS = 10 * 60 * 1000
const CACHE_CONTROL = 'public, max-age=600, s-maxage=600'
// 同时缓存的图片数量上限，长期运行也不会无限占用内存
const IMAGE_CACHE_MAX = 64

interface CachedShareImage {
  body: ArrayBuffer
  generatedAt: number
  // 服务端真实文章更新时间指纹，用于抵御任意 ?v= 缓存穿透与驱逐
  actualVersion: string
  // 最近一次命中的查询参数 v
  queryVersion: string
}

// 已生成图片的内存缓存：key 固定为「locale + id」，避免任意 ?v= 参数驱逐正常缓存
const imageCache = new Map<string, CachedShareImage>()
const inflightRenders = new Map<string, Promise<ArrayBuffer>>()

function readImageCache(key: string): CachedShareImage | null {
  const entry = imageCache.get(key)
  if (!entry)
    return null
  if (Date.now() - entry.generatedAt > IMAGE_TTL_MS) {
    imageCache.delete(key)
    return null
  }
  return entry
}

function writeImageCache(key: string, entry: CachedShareImage) {
  const now = Date.now()
  // 先清掉过期项，再看数量上限
  for (const [cachedKey, cached] of imageCache) {
    if (now - cached.generatedAt > IMAGE_TTL_MS)
      imageCache.delete(cachedKey)
  }
  imageCache.set(key, entry)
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
  const queryVersion = new URL(request.url).searchParams.get('v') ?? ''
  const cacheKey = `${locale}\u0000${id}`

  const cached = readImageCache(cacheKey)
  if (cached && (!queryVersion || queryVersion === cached.queryVersion || queryVersion === cached.actualVersion))
    return pngResponse(cached.body, 'hit')

  let pending = inflightRenders.get(cacheKey)
  if (!pending) {
    pending = (async () => {
      const rawPost = await getPostByIdServer({ id }).then(res => res.data).catch(() => null)
      const targetLang = localeToTranslationLang(locale)
      // 内嵌字体 NotoSansSC 完整支持简/繁/英，不含韩文谚文与部分日文字形；ja/ko 暂回退原文避免渲染豆腐块
      const shareCardFontSupported = targetLang === 'zh' || targetLang === 'zh-tw' || targetLang === 'en'
      const translation = rawPost && shareCardFontSupported
        ? await getPublicContentTranslation('post', rawPost.id, targetLang)
            .then(res => res.data?.translation ?? null)
            .catch(() => null)
        : null
      const post = rawPost && translation
        ? {
            ...rawPost,
            title: translation.title || rawPost.title,
            description: translation.description || rawPost.description,
            excerpt: translation.content ? stripHtmlTags(translation.content) : rawPost.excerpt,
          }
        : rawPost
      const actualVersion = `${rawPost?.updatedAt ?? ''}:${translation?.updatedAt ?? ''}`
      // 外部传入任意 ?v= 但文章与译文实际未更新时直接复用既有缓存，不重复执行 Satori / Sharp 与外链抓取
      if (cached && actualVersion === cached.actualVersion)
        return cached.body
      const body = await renderShareImage({ id, locale, request, post })
      writeImageCache(cacheKey, {
        body,
        generatedAt: Date.now(),
        actualVersion,
        queryVersion: queryVersion && queryVersion.length <= 64 ? queryVersion : actualVersion,
      })
      return body
    })().finally(() => {
      inflightRenders.delete(cacheKey)
    })
    inflightRenders.set(cacheKey, pending)
  }

  const body = await pending
  return pngResponse(body, cached && body === cached.body ? 'hit' : 'miss')
}

async function renderShareImage({
  id,
  locale,
  request,
  post,
}: {
  id: string
  locale: string
  request: Request
  post: Awaited<ReturnType<typeof getPostByIdServer>>['data']
}): Promise<ArrayBuffer> {
  const [siteInfo, font, scanText] = await Promise.all([
    getCachedSiteInfoOrFallback(),
    loadFontData(),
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

function stripHtmlTags(html: string): string {
  const withoutBlocks = html
    .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, ' ')
    .replace(/<code\b[^>]*>[\s\S]*?<\/code>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
  const plain = withoutBlocks.replace(/<[^>]+>/g, ' ')
  return decodeBasicHtmlEntities(plain).replace(/\s+/g, ' ').trim()
}

function decodeBasicHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (match, name: string) => {
      switch (name.toLowerCase()) {
        case 'amp': return '&'
        case 'lt': return '<'
        case 'gt': return '>'
        case 'quot': return '"'
        case 'apos': return '\''
        case 'nbsp': return ' '
        default: return match
      }
    })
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
  try {
    // 复用站点图标的安全拉取管线：每跳拦截私网/元数据 IP 与 DNS、限流式字节上限（保持 6MB / 4s 封面图配置），并直连内部安全文件路由
    const loaded = await loadSafeIconSource(src, origin, { maxBytes: 6_000_000, timeoutMs: 4_000 })
    if (!loaded)
      return null
    const { decoded } = loaded
    if (decoded.kind === 'encoded') {
      if (IMAGE_RESPONSE_SAFE_MIMES.has(decoded.mime))
        return `data:${decoded.mime};base64,${decoded.bytes.toString('base64')}`

      // WebP / AVIF 等非原生支持格式：用 sharp 转为 PNG 再交给 Satori
      const sharp = getSharp()
      if (!sharp)
        return null
      let pipeline = sharp(decoded.bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate()
      if (bounds)
        pipeline = pipeline.resize(bounds.maxWidth, bounds.maxHeight, { fit: 'cover' })
      const png = await pipeline.png({ compressionLevel: 6 }).toBuffer()
      return `data:image/png;base64,${png.toString('base64')}`
    }

    const sharp = getSharp()
    if (!sharp)
      return null
    let pipeline = sharp(decoded.rgba, {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
      limitInputPixels: MAX_INPUT_PIXELS,
    })
    if (bounds)
      pipeline = pipeline.resize(bounds.maxWidth, bounds.maxHeight, { fit: 'cover' })
    const png = await pipeline.png({ compressionLevel: 6 }).toBuffer()
    return `data:image/png;base64,${png.toString('base64')}`
  }
  catch {
    return null
  }
}

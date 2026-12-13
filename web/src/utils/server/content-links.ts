import type * as cheerio from 'cheerio'

export interface ContentReferenceLink {
  /** 可访问的原始链接地址（已做协议安全过滤） */
  href: string
  /** 显示标题（优先有意义的锚文本，退化为精简域名/路径） */
  label: string
  /** 精简域名或站内路径（用于右侧副文案展示） */
  hostDisplay: string
  /** 是否为外部 http(s) 链接 */
  external: boolean
}

const SKIP_LINK_ANCESTOR_SELECTOR = 'pre, code'
// 带子路径参数的站内内容前缀（要求后面必须跟具体 ID / slug）
const INTERNAL_SUBPATH_PREFIXES = ['/p/', '/page/']
// 独立功能页路径（精确匹配或后接 / 子路径，避免误匹配 /music.mp3、/linksfoo）
const INTERNAL_PAGE_SEGMENTS = ['/links', '/moments', '/music']
const GENERIC_LABELS = new Set([
  'link',
  'here',
  'click here',
  'source',
  'url',
  '链接',
  '連結',
  '这里',
  '這裡',
  '点这里',
  '點這裡',
  '点击查看',
  '點擊查看',
  '查看',
  '详情',
  '詳情',
  'こちら',
  'ここ',
  '링크',
  '여기',
])

/** 线性 O(N) 去除末尾连续 '/'，避免正则 /\/+$/ 在超长连续斜杠上触发二次回溯（ReDoS） */
function trimTrailingSlashes(value: string): string {
  let end = value.length
  while (end > 0 && value.charCodeAt(end - 1) === 47)
    end--
  return end === value.length ? value : value.slice(0, end)
}

function stripProtocolAndTrailingSlash(raw: string): string {
  return trimTrailingSlashes(
    raw
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, ''),
  )
}

function formatHostDisplay(url: URL): string {
  const host = url.hostname.replace(/^www\./i, '')
  const path = trimTrailingSlashes(url.pathname)
  const hashSuffix = url.hash.startsWith('#/') ? url.hash : ''
  const combined = !path || path === '/'
    ? `${host}${hashSuffix}`
    : `${host}${path}${hashSuffix}`
  return combined.length > 48 ? `${combined.slice(0, 45)}…` : combined
}

function isAllowedInternalPathname(pathname: string): boolean {
  if (INTERNAL_SUBPATH_PREFIXES.some(prefix => pathname.startsWith(prefix) && pathname.length > prefix.length))
    return true
  return INTERNAL_PAGE_SEGMENTS.some(seg => pathname === seg || pathname.startsWith(`${seg}/`))
}

function normalizeLink(rawHref: string): { key: string, href: string, hostDisplay: string, external: boolean } | null {
  const trimmed = rawHref.trim()
  if (!trimmed || trimmed.startsWith('#'))
    return null

  // 站内内容路径（排除 // 与 /\ 协议相对地址、静态文件下载路径及非法前缀）
  if (/^\/(?![/\\])/.test(trimmed)) {
    const pathname = trimmed.split(/[?#]/, 1)[0]
    if (!isAllowedInternalPathname(pathname))
      return null
    const cleanPath = pathname.length > 1 ? trimTrailingSlashes(pathname) : pathname
    const queryPart = trimmed.includes('?') ? `?${trimmed.split('?', 2)[1].split('#', 1)[0]}` : ''
    const key = `${cleanPath}${queryPart}`
    const hostDisplay = cleanPath.length > 48 ? `${cleanPath.slice(0, 45)}…` : cleanPath
    return { key, href: trimmed, hostDisplay, external: false }
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return null
    // 规范化去重键：保留 query 与 SPA 哈希路由（如 #/song?id=123），去掉末尾多余斜杠与普通页内锚点
    const normalizedPath = parsed.pathname.length > 1 ? trimTrailingSlashes(parsed.pathname) : ''
    const hashRoute = parsed.hash.startsWith('#/') ? parsed.hash : ''
    const key = `${parsed.protocol}//${parsed.host.toLowerCase()}${normalizedPath}${parsed.search}${hashRoute}`
    return {
      key,
      href: trimmed,
      hostDisplay: formatHostDisplay(parsed),
      external: true,
    }
  }
  catch {
    return null
  }
}

function isMeaningfulAnchorText(text: string, href: string): boolean {
  if (!text)
    return false
  if (GENERIC_LABELS.has(text.toLowerCase()))
    return false
  // 锚文本本身就是裸 URL 时不视为独立标题，避免和 hostDisplay 重复展示两遍网址
  if (/^https?:\/\//i.test(text))
    return false
  if (stripProtocolAndTrailingSlash(text).toLowerCase() === stripProtocolAndTrailingSlash(href).toLowerCase())
    return false
  return true
}

/**
 * 从已净化的正文 Cheerio AST 中提取去重后的参考链接列表：
 * - 跳过代码块内的 <a>、页内锚点、非 http(s) 协议及静态文件下载链接
 * - 按规范化 URL 去重，优先保留有意义的锚文本
 */
export function extractReferenceLinksFromRoot($: cheerio.CheerioAPI): ContentReferenceLink[] {
  const byKey = new Map<string, { link: ContentReferenceLink, hasCustomLabel: boolean }>()

  $('a[href]').each((_, el) => {
    const $a = $(el)
    if ($a.closest(SKIP_LINK_ANCESTOR_SELECTOR).length > 0)
      return
    const rawHref = $a.attr('href') || ''
    const normalized = normalizeLink(rawHref)
    if (!normalized)
      return

    const rawText = $a.text().replace(/\s+/g, ' ').trim()
    const cleanText = rawText.length > 80 ? `${rawText.slice(0, 77)}…` : rawText
    const hasCustomLabel = isMeaningfulAnchorText(cleanText, normalized.href)
    const label = hasCustomLabel ? cleanText : normalized.hostDisplay

    const existing = byKey.get(normalized.key)
    if (!existing) {
      byKey.set(normalized.key, {
        link: {
          href: normalized.href,
          label,
          hostDisplay: normalized.hostDisplay,
          external: normalized.external,
        },
        hasCustomLabel,
      })
    }
    else if (!existing.hasCustomLabel && hasCustomLabel) {
      // 首次出现是裸链或泛指词时，用后续更有信息量的锚文本补强标题
      existing.link.label = label
      existing.hasCustomLabel = true
    }
  })

  return Array.from(byKey.values(), entry => entry.link)
}

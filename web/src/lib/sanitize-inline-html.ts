const INLINE_ALLOWED_TAGS = new Set([
  'a',
  'strong',
  'b',
  'em',
  'i',
  'span',
  'code',
  'small',
  'sup',
  'sub',
])

// 这些危险标签连同其内部内容整体剥离，避免脚本/样式正文泄漏到页面
const STRIP_CONTENT_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template'])

const EXTERNAL_HTTP_RE = /^https?:\/\//i
const MAILTO_RE = /^mailto:[^\s<>"']+$/i

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  copy: '©',
  reg: '®',
  trade: '™',
  nbsp: '\u00A0',
  middot: '·',
  mdash: '—',
  ndash: '–',
  hellip: '…',
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, dec?: string, hex?: string, named?: string) => {
    if (dec) {
      const cp = Number.parseInt(dec, 10)
      return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : ''
    }
    if (hex) {
      const cp = Number.parseInt(hex, 16)
      return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : ''
    }
    if (named) {
      const hit = NAMED_ENTITIES[named.toLowerCase()]
      if (hit !== undefined)
        return hit
    }
    return match
  })
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value)
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isInternalRelativeHref(href: string): boolean {
  if (href.startsWith('#'))
    return href.length > 1
  return href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')
}

function hasUnsafeHrefChar(href: string): boolean {
  for (let i = 0; i < href.length; i++) {
    const code = href.charCodeAt(i)
    if (code <= 0x20 || code === 0x7F || (code >= 0x80 && /\s/.test(href[i]!)))
      return true
  }
  return false
}

function parseAttributes(attrSource: string): Map<string, string> {
  const attrs = new Map<string, string>()
  const attrRe = /([a-z][a-z0-9:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi
  for (const match of attrSource.matchAll(attrRe)) {
    const name = match[1]!.toLowerCase()
    const rawVal = match[2] ?? match[3] ?? match[4] ?? ''
    if (!attrs.has(name))
      attrs.set(name, decodeHtmlEntities(rawVal))
  }
  return attrs
}

function buildSafeOpenTag(tag: string, attrSource: string): string {
  const attrs = parseAttributes(attrSource)
  const parts: string[] = []

  if (tag === 'a') {
    const rawHref = (attrs.get('href') ?? '').trim()
    if (rawHref && !hasUnsafeHrefChar(rawHref)) {
      const isExternal = EXTERNAL_HTTP_RE.test(rawHref)
      const isSafe = isExternal || MAILTO_RE.test(rawHref) || isInternalRelativeHref(rawHref)
      if (isSafe) {
        parts.push(`href="${escapeHtmlAttr(rawHref)}"`)
        if (isExternal) {
          parts.push('target="_blank"')
          parts.push('rel="noopener noreferrer"')
        }
      }
    }
  }

  const title = attrs.get('title')?.trim()
  if (title)
    parts.push(`title="${escapeHtmlAttr(title)}"`)

  return parts.length > 0 ? `<${tag} ${parts.join(' ')}>` : `<${tag}>`
}

/**
 * 纯函数行内 HTML 净化器（零外部依赖、不依赖 JSDOM / `new Date()`，兼容 Next.js Cache Components 静态预渲染且不污染首屏包体）：
 * - 仅保留 `<a>`、`<strong>`、`<em>`、`<span>`、`<code>` 等基础行内标签；
 * - 剥离 `<script>`、`<iframe>`、`<style>` 等危险标签及其内容，拦截 `javascript:` / `//` / `on*` / `style` / `class`；
 * - 外链自动补全 `target="_blank" rel="noopener noreferrer"`，并自动闭合未配对标签。
 */
export function sanitizeInlineHtml(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed)
    return ''

  // 先剥离 HTML 注释，避免畸形注释绕过
  const withoutComments = trimmed.replace(/<!--[\s\S]*?-->/g, '')

  const out: string[] = []
  const openStack: string[] = []
  let stripDepthTag: string | null = null
  let cursor = 0

  const tagRe = /<(\/?)([a-z][a-z0-9-]*)(?:(\s(?:"[^"]*"|'[^']*'|[^>"'])*)|(\/))?>/gi
  for (const match of withoutComments.matchAll(tagRe)) {
    const index = match.index ?? 0
    if (index > cursor && !stripDepthTag) {
      const textChunk = decodeHtmlEntities(withoutComments.slice(cursor, index))
      out.push(escapeHtmlText(textChunk))
    }
    cursor = index + match[0].length

    const isClosing = match[1] === '/'
    const tag = match[2]!.toLowerCase()
    const rawAttrSource = match[3] ?? ''
    const trimmedAttr = rawAttrSource.trimEnd()
    const isSelfClosing = Boolean(match[4]) || trimmedAttr.endsWith('/')
    const attrSource = trimmedAttr.endsWith('/') ? trimmedAttr.slice(0, -1) : rawAttrSource

    if (stripDepthTag) {
      if (isClosing && tag === stripDepthTag)
        stripDepthTag = null
      continue
    }

    if (STRIP_CONTENT_TAGS.has(tag)) {
      if (!isClosing && !isSelfClosing)
        stripDepthTag = tag
      continue
    }

    if (!INLINE_ALLOWED_TAGS.has(tag))
      continue

    if (isClosing) {
      const stackIdx = openStack.lastIndexOf(tag)
      if (stackIdx !== -1) {
        while (openStack.length > stackIdx)
          out.push(`</${openStack.pop()!}>`)
      }
      continue
    }

    if (isSelfClosing)
      continue

    // 不允许 <a> 嵌套 <a>
    if (tag === 'a' && openStack.includes('a'))
      continue

    out.push(buildSafeOpenTag(tag, attrSource))
    openStack.push(tag)
  }

  if (cursor < withoutComments.length && !stripDepthTag) {
    const tail = decodeHtmlEntities(withoutComments.slice(cursor))
    out.push(escapeHtmlText(tail))
  }

  while (openStack.length > 0)
    out.push(`</${openStack.pop()!}>`)

  return out.join('')
}

/**
 * 判断自定义版权文字是否已经自带版权符号（© 或 &copy;），避免重复拼出「© 2026 © ...」
 */
export function hasLeadingCopyrightSymbol(raw: string): boolean {
  return /^(?:©|&copy;)/i.test(raw.trim())
}

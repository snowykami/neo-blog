import DOMPurify from 'isomorphic-dompurify'

const INLINE_ALLOWED_TAGS = ['a', 'strong', 'b', 'em', 'i', 'span', 'code', 'small', 'sup', 'sub']
const INLINE_ALLOWED_ATTR = ['href', 'title', 'target', 'rel']

const EXTERNAL_HTTP_RE = /^https?:\/\//i
const MAILTO_RE = /^mailto:[^\s<>"']+$/i

let inlineHookInstalled = false
let sanitizingInlineHtml = false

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

function ensureInlineSanitizerHook() {
  if (inlineHookInstalled)
    return
  inlineHookInstalled = true

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (!sanitizingInlineHtml || node.tagName?.toUpperCase() !== 'A')
      return

    const rawHref = node.getAttribute('href')?.trim() ?? ''
    if (!rawHref || hasUnsafeHrefChar(rawHref)) {
      node.removeAttribute('href')
      node.removeAttribute('target')
      node.removeAttribute('rel')
      return
    }

    const isExternal = EXTERNAL_HTTP_RE.test(rawHref)
    const isSafe = isExternal || MAILTO_RE.test(rawHref) || isInternalRelativeHref(rawHref)
    if (!isSafe) {
      node.removeAttribute('href')
      node.removeAttribute('target')
      node.removeAttribute('rel')
      return
    }

    node.setAttribute('href', rawHref)
    if (isExternal) {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }
    else {
      node.removeAttribute('target')
      node.removeAttribute('rel')
    }
  })
}

/**
 * 净化页脚等位置的简短行内 HTML（仅保留 <a>、<strong> 等基础行内标签），
 * 拦截脚本、危险协议与任意样式注入，并自动为外链补全 target="_blank" rel="noopener noreferrer"。
 */
export function sanitizeInlineHtml(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed)
    return ''

  ensureInlineSanitizerHook()
  sanitizingInlineHtml = true
  try {
    return DOMPurify.sanitize(trimmed, {
      ALLOWED_TAGS: INLINE_ALLOWED_TAGS,
      ALLOWED_ATTR: INLINE_ALLOWED_ATTR,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    })
  }
  finally {
    sanitizingInlineHtml = false
  }
}

/**
 * 判断自定义版权文字是否已经自带版权符号（© 或 &copy;），避免重复拼出「© 2026 © ...」
 */
export function hasLeadingCopyrightSymbol(raw: string): boolean {
  return /^(?:©|&copy;)/i.test(raw.trim())
}

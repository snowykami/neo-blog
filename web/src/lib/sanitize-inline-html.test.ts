import { describe, expect, it } from 'vitest'
import { hasLeadingCopyrightSymbol, sanitizeInlineHtml } from './sanitize-inline-html'

describe('sanitizeInlineHtml', () => {
  it('preserves safe external links and enforces target and rel', () => {
    const out = sanitizeInlineHtml('Powered by <a href="https://liteyuki.org">Liteyuki</a>')
    expect(out).toBe('Powered by <a href="https://liteyuki.org" target="_blank" rel="noopener noreferrer">Liteyuki</a>')
  })

  it('allows safe internal and mailto links without forcing target="_blank"', () => {
    const out = sanitizeInlineHtml('<a href="/about" target="_blank">About</a> · <a href="mailto:hi@example.com">Mail</a>')
    expect(out).toBe('<a href="/about">About</a> · <a href="mailto:hi@example.com">Mail</a>')
  })

  it('strips dangerous protocols, scripts, event handlers, and style/class attributes', () => {
    const out = sanitizeInlineHtml(
      '<a href="javascript:alert(1)" onclick="alert(2)" style="color:red" class="evil">Click</a><script>alert(3)</script><iframe src="https://evil.test"></iframe>',
    )
    expect(out).toBe('<a>Click</a>')
  })

  it('blocks entity-encoded javascript protocols and protocol-relative URLs', () => {
    expect(sanitizeInlineHtml('<a href="&#106;avascript:alert(1)">XSS</a>')).toBe('<a>XSS</a>')
    expect(sanitizeInlineHtml('<a href="//evil.example/phish">Bad</a>')).toBe('<a>Bad</a>')
  })

  it('auto-closes unclosed tags and prevents nested anchors', () => {
    expect(sanitizeInlineHtml('<a href="https://example.com"><strong>Hi')).toBe(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer"><strong>Hi</strong></a>',
    )
    expect(sanitizeInlineHtml('<a href="https://a.test">A<a href="https://b.test">B</a></a>')).toBe(
      '<a href="https://a.test" target="_blank" rel="noopener noreferrer">AB</a>',
    )
  })

  it('detects leading copyright symbol accurately', () => {
    expect(hasLeadingCopyrightSymbol('© 2020-2026 Liteyuki')).toBe(true)
    expect(hasLeadingCopyrightSymbol('&copy; 2026 <a href="https://example.com">Blog</a>')).toBe(true)
    expect(hasLeadingCopyrightSymbol('<a href="https://example.com">Liteyuki</a>')).toBe(false)
  })
})

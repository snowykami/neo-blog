import { describe, expect, it } from 'vitest'
import { renderSafeContentAction } from '@/actions/render-content'
import { applyContentAutoMatch } from '@/utils/server/content-auto-match'
import { syncDocumentTitle } from '../content-translation-bar.client'

describe('syncDocumentTitle', () => {
  it('replaces matching prefix while preserving site suffix', () => {
    document.title = 'Original Title - Neo Blog'
    syncDocumentTitle('Original Title', 'Translated Title', 'Neo Blog')
    expect(document.title).toBe('Translated Title - Neo Blog')
  })

  it('falls back to site name suffix when document.title does not start with previous title', () => {
    document.title = 'Other Title'
    syncDocumentTitle('Missing Prefix', 'Translated Title', 'Neo Blog')
    expect(document.title).toBe('Translated Title - Neo Blog')
  })

  it('does nothing when nextTitle is empty', () => {
    document.title = 'Keep Me'
    syncDocumentTitle('Keep Me', '', 'Neo Blog')
    expect(document.title).toBe('Keep Me')
  })
})

describe('renderSafeContentAction hardening', () => {
  it('sanitizes HTML and extracts headings', async () => {
    const res = await renderSafeContentAction('<h2>Intro</h2><script>alert(1)</script><h2>Details</h2>', 'Copy')
    expect(res.html).not.toContain('<script')
    expect(res.headings).toHaveLength(2)
    expect(res.headings[0]?.text).toBe('Intro')
    expect(res.headings[1]?.text).toBe('Details')
  })

  it('rejects oversized or non-string inputs safely', async () => {
    const oversized = await renderSafeContentAction('a'.repeat(600_000), 'Copy')
    expect(oversized).toEqual({ html: '', headings: [], links: [] })

    const invalid = await renderSafeContentAction(null as unknown as string, 'Copy')
    expect(invalid).toEqual({ html: '', headings: [], links: [] })
  })

  it('caps auto-match expansion to prevent memory amplification', () => {
    const hugeNote = 'x'.repeat(10_000)
    const body = 'a'.repeat(5_000)
    const html = `<span data-annotation="${hugeNote}" data-auto-match="true">a</span><p>${body}</p>`
    const out = applyContentAutoMatch(html)
    expect(out.length).toBeLessThan(400_000)
  })
})

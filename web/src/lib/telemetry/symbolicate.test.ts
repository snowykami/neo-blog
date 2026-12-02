import { describe, expect, it } from 'vitest'
import { symbolicateEnvelope, toStaticPath } from './symbolicate'

describe('toStaticPath', () => {
  it('extracts /_next/static/ path from same-origin and CDN root URLs', () => {
    expect(toStaticPath('/_next/static/chunks/main-abc123.js')).toBe('/_next/static/chunks/main-abc123.js')
    expect(toStaticPath('https://cdn.example.com/_next/static/chunks/main-abc123.js?v=1')).toBe('/_next/static/chunks/main-abc123.js')
  })

  it('strips CDN subpath assetPrefix before /_next/static/', () => {
    expect(toStaticPath('https://cdn.example.com/neo-blog/v2/_next/static/chunks/app-xyz.js')).toBe('/_next/static/chunks/app-xyz.js')
  })

  it('returns null for non-static URLs', () => {
    expect(toStaticPath('https://blog.example.com/p/hello')).toBeNull()
    expect(toStaticPath('webpack-internal:///./src/index.ts')).toBeNull()
  })
})

describe('symbolicateEnvelope', () => {
  it('safely returns original body on negative, fractional, or out-of-bounds length', async () => {
    const negative = '{}\n{"type":"session","length":-32}\n{}'
    expect(await symbolicateEnvelope(negative)).toBe(negative)

    const fractional = '{}\n{"type":"session","length":1.5}\n{}'
    expect(await symbolicateEnvelope(fractional)).toBe(fractional)

    const overflow = '{}\n{"type":"session","length":999999}\n{}'
    expect(await symbolicateEnvelope(overflow)).toBe(overflow)
  })

  it('aborts safely when envelope exceeds max item count', async () => {
    const items = Array.from<string>({ length: 70 }).fill('{"type":"session","length":2}\n{}').join('\n')
    const body = `{}\n${items}`
    expect(await symbolicateEnvelope(body)).toBe(body)
  })
})

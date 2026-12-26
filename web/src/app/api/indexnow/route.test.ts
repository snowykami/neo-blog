// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

vi.mock('next/server', async (importOriginal) => {
  const original = await importOriginal<typeof import('next/server')>()
  return { ...original, connection: vi.fn() }
})

const KEY = 'test-indexnow-key-123456'

afterEach(() => vi.unstubAllGlobals())

describe('indexnow 密钥文件', () => {
  it.each([`/${KEY}.txt`, `/api/indexnow?key=${KEY}`])('验证入口 %s', async (path) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(KEY))
    vi.stubGlobal('fetch', fetchMock)

    const response = await GET(new NextRequest(`https://blog.example.com${path}`))

    expect(response.status).toBe(200)
    expect(await response.text()).toBe(KEY)
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(fetchMock.mock.calls[0][0]).toContain(`/api/v1/misc/indexnow-key?key=${KEY}`)
  })

  it('根路径文件名优先于 query，并拒绝后端不认可的 key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Not Found', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    const response = await GET(new NextRequest(`https://blog.example.com/wrong-key-123.txt?key=${KEY}`))

    expect(response.status).toBe(404)
    expect(fetchMock.mock.calls[0][0]).toContain('key=wrong-key-123')
  })

  it('无效 key 不请求后端', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    expect((await GET(new NextRequest('https://blog.example.com/api/indexnow?key=short'))).status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('后端异常返回不可缓存的 503', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unavailable')))

    const response = await GET(new NextRequest(`https://blog.example.com/${KEY}.txt`))

    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })
})

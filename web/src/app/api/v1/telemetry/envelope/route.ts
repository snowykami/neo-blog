import type { NextRequest } from 'next/server'
import { Buffer } from 'node:buffer'
import { BACKEND_URL } from '@/api/client'
import { backendRequestHeaders, backendResponse, REQUEST_ID_HEADER } from '@/lib/backend-proxy'
import { createRateBudget } from '@/lib/rate-budget'
import { symbolicateEnvelope } from '@/lib/telemetry/symbolicate'

// 错误报告的上报入口（Sentry SDK 的 tunnel）：先在这里把浏览器调用栈还原到源码位置（source map 只在服务端），再转给后端；
// 比 /api/v1/[...path] 的通用转发优先匹配；只有 POST，按请求处理

// 与后端 service.MaxErrorEnvelopeSize 一致
const MAX_BODY_SIZE = 256 << 10
const UPSTREAM_TIMEOUT_MS = 10_000

// 调用栈还原要读 source map、拆源码，比较耗 CPU，而这里在后端按 IP 限流之前：本进程每分钟最多还原这么多次，
// 超出时原样转发（后端照常限流与保存，只是调用栈停留在压缩后的位置）
const takeSymbolicateBudget = createRateBudget(60, 60_000)

async function readBoundedText(request: NextRequest, maxBytes: number): Promise<string | null> {
  const declared = Number.parseInt(request.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(declared) && declared > maxBytes)
    return null
  if (!request.body)
    return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (value && value.byteLength > 0) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          return null
        }
        chunks.push(value)
      }
    }
  }
  catch {
    await reader.cancel().catch(() => undefined)
    return null
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

export async function POST(request: NextRequest) {
  let body = await readBoundedText(request, MAX_BODY_SIZE)
  if (body === null)
    return new Response(null, { status: 413 })
  if (takeSymbolicateBudget()) {
    try {
      body = await symbolicateEnvelope(body)
    }
    catch {
      // 格式不对时原样转发，由后端拒绝
    }
  }
  const headers = backendRequestHeaders(request)
  headers.delete('content-length')
  try {
    const upstream = await fetch(`${BACKEND_URL}/api/v1/telemetry/envelope`, {
      method: 'POST',
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
    })
    return backendResponse(upstream, headers.get(REQUEST_ID_HEADER) ?? undefined)
  }
  catch {
    return new Response('Bad Gateway', { status: 502 })
  }
}

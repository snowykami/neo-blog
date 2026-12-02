import { isAxiosError } from 'axios'
import { snakeToCamelObj } from 'field-conv'
import axiosClient from './client'

export interface RawSseFrame {
  event: string
  dataText: string
  payload: unknown
}

/**
 * 解析单条 SSE 帧（event + data 行）：
 * - 纯注释心跳帧（无 event 且无 data）返回 null
 * - data 为合法 JSON 时自动转为 camelCase；空 data 或非 JSON 时保留原始 dataText 并返回空对象 payload
 */
export function parseRawSseFrame(raw: string, { strictJson = true }: { strictJson?: boolean } = {}): RawSseFrame | null {
  let event = 'message'
  let hasExplicitEvent = false
  const dataLines: string[] = []
  for (const line of raw.split('\n')) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trim()
      hasExplicitEvent = true
    }
    else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  if (dataLines.length === 0 && !hasExplicitEvent)
    return null
  const dataText = dataLines.join('\n')
  if (!dataText)
    return { event, dataText, payload: {} }
  try {
    const parsed: unknown = JSON.parse(dataText)
    return {
      event,
      dataText,
      payload: parsed != null ? snakeToCamelObj(parsed) : {},
    }
  }
  catch {
    if (strictJson)
      return null
    return { event, dataText, payload: {} }
  }
}

const MAX_ERROR_BODY_BYTES = 64 * 1024
const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024

/** 按字节上限读取流式文本，防止异常上游返回超大错误体撑爆内存或挂起错误处理 */
async function readStreamTextBounded(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let total = 0
  let finished = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        finished = true
        break
      }
      if (value && value.byteLength > 0) {
        const remaining = maxBytes - total
        if (remaining <= 0)
          break
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value
        total += slice.byteLength
        text += decoder.decode(slice, { stream: true })
        if (total >= maxBytes)
          break
      }
    }
    text += decoder.decode()
  }
  catch {
    // 读取异常时返回已读部分
  }
  finally {
    if (!finished)
      await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return text
}

/** 将流式错误响应体解码为 camelCase JSON 对象，便于复用全局错误提示处理 */
export async function hydrateStreamAxiosError(error: unknown): Promise<void> {
  const response = isAxiosError(error) ? error.response : undefined
  if (response && response.data instanceof ReadableStream) {
    const text = await readStreamTextBounded(response.data as ReadableStream<Uint8Array>, MAX_ERROR_BODY_BYTES)
    try {
      response.data = snakeToCamelObj(JSON.parse(text))
    }
    catch {
      response.data = { message: text }
    }
  }
}

/**
 * 通用 SSE 流消费管线（基于 axios fetch adapter）：
 * 统一处理 UTF-8 流式分帧、`\r\n` 规范化、camelCase 转换与流式错误体解析。
 */
export async function consumeSseStream<T>({
  method = 'GET',
  url,
  data,
  params,
  withCredentials,
  signal,
  strictJson = true,
  parse,
  onEvent,
}: {
  method?: 'GET' | 'POST'
  url: string
  data?: unknown
  params?: Record<string, unknown>
  withCredentials?: boolean
  signal?: AbortSignal
  strictJson?: boolean
  parse: (frame: RawSseFrame) => T | null
  onEvent: (event: T) => void
}): Promise<void> {
  let stream: unknown
  try {
    const config: Record<string, unknown> = {
      adapter: 'fetch',
      responseType: 'stream',
      // 长连接 / 流式生成不使用默认超时
      timeout: 0,
    }
    if (params !== undefined)
      config.params = params
    if (withCredentials !== undefined)
      config.withCredentials = withCredentials
    if (signal !== undefined)
      config.signal = signal
    const res = method === 'POST'
      ? await axiosClient.post(url, data, config)
      : await axiosClient.get(url, config)
    stream = res.data
  }
  catch (error) {
    await hydrateStreamAxiosError(error)
    throw error
  }
  if (!(stream instanceof ReadableStream))
    return

  const reader = (stream as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        finished = true
        break
      }
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n')
      if (buffer.length > MAX_SSE_BUFFER_CHARS)
        throw new Error('SSE frame buffer exceeded maximum size')
      let index = buffer.indexOf('\n\n')
      while (index >= 0) {
        const frame = parseRawSseFrame(buffer.slice(0, index), { strictJson })
        buffer = buffer.slice(index + 2)
        if (frame) {
          const parsed = parse(frame)
          if (parsed !== null)
            onEvent(parsed)
        }
        index = buffer.indexOf('\n\n')
      }
    }
  }
  finally {
    if (!finished)
      await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

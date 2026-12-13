import type { FileTypeFilter } from '@/api/file'
import type { FileModel } from '@/models/file'
import { getFileUri } from '@/utils/client/file'

/** 选择结果：文件地址与元信息 */
export interface PickedAsset {
  id: number
  url: string
  name: string
  mimeType: string
  size: number
}

export function toPickedAsset(file: Pick<FileModel, 'id' | 'name' | 'mimeType' | 'size'>): PickedAsset {
  return { id: file.id, url: getFileUri(file.id), name: file.name, mimeType: file.mimeType, size: file.size }
}

function acceptTokens(accept?: string) {
  return (accept ?? '').split(',').map(token => token.trim().toLowerCase()).filter(token => token && token !== '*' && token !== '*/*')
}

/** 与 <input accept> 相同的匹配规则：MIME（含 image/* 通配）或扩展名，未限制时全部通过 */
export function matchAccept(file: { name: string, mimeType: string }, accept?: string) {
  const tokens = acceptTokens(accept)
  if (tokens.length === 0)
    return true
  const mimeType = file.mimeType.toLowerCase().split(';')[0]
  const name = file.name.toLowerCase()
  return tokens.some((token) => {
    if (token.startsWith('.'))
      return name.endsWith(token)
    if (token.endsWith('/*'))
      return mimeType.startsWith(token.slice(0, -1))
    return mimeType === token
  })
}

/** accept 只涉及一种媒体大类时，资产库固定按该类型筛选 */
export function lockedTypeOf(accept?: string): FileTypeFilter | undefined {
  const tokens = acceptTokens(accept)
  if (tokens.length === 0 || tokens.some(token => token.startsWith('.')))
    return undefined
  const kinds = new Set(tokens.map(token => token.split('/')[0]))
  const [kind] = kinds
  return kinds.size === 1 && (kind === 'image' || kind === 'video' || kind === 'audio') ? kind : undefined
}

export function isImageAsset(file: { mimeType: string }) {
  return file.mimeType.startsWith('image/')
}

const ASSET_NAME_CACHE_LIMIT = 500
const assetNameCache = new Map<string, string>()
const assetNameInflight = new Map<string, Promise<string | null>>()

/** 记录文件地址对应的展示文件名，供 AssetField 在全站复用时零请求回显 */
export function rememberAssetName(url: string, name: string) {
  const key = url.trim()
  const cleanName = name.trim()
  if (!key || !cleanName)
    return
  if (assetNameCache.has(key))
    assetNameCache.delete(key)
  assetNameCache.set(key, cleanName)
  if (assetNameCache.size > ASSET_NAME_CACHE_LIMIT) {
    const oldest = assetNameCache.keys().next().value
    if (oldest !== undefined)
      assetNameCache.delete(oldest)
  }
}

function parseFilenameFromContentDisposition(header: string | null): string | null {
  if (!header)
    return null
  // 优先解析 RFC 5987 filename*=UTF-8''...
  const starMatch = /filename\*\s*=\s*utf-8''([^;\s]+)/i.exec(header)
  if (starMatch?.[1]) {
    try {
      return decodeURIComponent(starMatch[1]).trim() || null
    }
    catch {
      return starMatch[1].trim() || null
    }
  }
  const plainMatch = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;"\s]+)/i.exec(header)
  const raw = plainMatch?.[1] ?? plainMatch?.[2]
  return raw ? raw.trim() || null : null
}

/** 同步提取已知文件名：优先缓存，其次从带文件名的路径段（外链或 /api/v1/file/f/:id/:name）解析 */
export function getCachedAssetName(url: string): string | null {
  const key = url.trim()
  if (!key)
    return null
  const cached = assetNameCache.get(key)
  if (cached)
    return cached

  // 纯 /api/v1/file/f/<id> 没有文件名后缀，留给异步 HEAD 解析
  const pathOnly = key.split(/[?#]/, 1)[0]
  if (/^\/api\/v1\/file\/f\/\d+\/?$/.test(pathOnly))
    return null

  const lastSegment = pathOnly.split('/').filter(Boolean).at(-1)
  if (!lastSegment || !lastSegment.includes('.'))
    return null
  try {
    return decodeURIComponent(lastSegment).trim() || null
  }
  catch {
    return lastSegment.trim() || null
  }
}

/** 异步解析站内文件（/api/v1/file/f/:id）的原始文件名，按 URL 去重并写入内存缓存 */
export async function resolveAssetFilename(url: string): Promise<string | null> {
  const key = url.trim()
  if (!key)
    return null
  const syncName = getCachedAssetName(key)
  if (syncName)
    return syncName

  const pathOnly = key.split(/[?#]/, 1)[0]
  if (!/^\/api\/v1\/file\/f\/\d+\/?$/.test(pathOnly))
    return null

  const existing = assetNameInflight.get(key)
  if (existing)
    return existing

  const promise = fetch(`${pathOnly}?proxy=1`, { method: 'HEAD', credentials: 'same-origin' })
    .then((res) => {
      if (!res.ok)
        return null
      const name = parseFilenameFromContentDisposition(res.headers.get('content-disposition'))
      if (name)
        rememberAssetName(key, name)
      return name
    })
    .catch(() => null)
    .finally(() => {
      assetNameInflight.delete(key)
    })

  assetNameInflight.set(key, promise)
  return promise
}

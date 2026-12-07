'use client'

import type { Weather } from '@/models/weather'
import { getWeather, locateWeatherByIP } from '@/api/weather'
import { WEATHER_CONDITIONS } from '@/models/weather'

/**
 * 访客本地天气共享缓存（按 IP 粗略定位城市后查询天气，不存库）：
 * - 顶栏灵动岛（AmbientIsland）与场景粒子（SceneParticlesProvider）共用此入口，避免重复请求；
 * - 成功结果在 sessionStorage 缓存 30 分钟，同会话切页 / 刷新 0 额外请求；
 * - 失败或超时记入 3 分钟冷却，避免上游不可用时反复打接口。
 */

const WEATHER_CACHE_KEY = 'visitor-weather-v1'
const SUCCESS_TTL_MS = 30 * 60 * 1000
const FAILURE_TTL_MS = 3 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 3500

interface CachedWeatherEntry {
  weather: Weather | null
  expiresAt: number
}

let memoryCache: CachedWeatherEntry | null = null
let inflight: Promise<Weather | null> | null = null

const VALID_WEATHER_CONDITIONS = new Set<string>(WEATHER_CONDITIONS)

function isValidWeather(value: unknown): value is Weather {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const w = value as Partial<Weather>
  return (
    typeof w.condition === 'string'
    && VALID_WEATHER_CONDITIONS.has(w.condition)
    && typeof w.temperature === 'number'
    && Number.isFinite(w.temperature)
    && typeof w.windLevel === 'number'
    && Number.isFinite(w.windLevel)
    && typeof w.isDay === 'boolean'
  )
}

function safeRemoveSessionCache() {
  try {
    sessionStorage.removeItem(WEATHER_CACHE_KEY)
  }
  catch {}
}

function readSessionCache(): CachedWeatherEntry | null {
  if (typeof window === 'undefined')
    return null
  try {
    const raw = sessionStorage.getItem(WEATHER_CACHE_KEY)
    if (!raw)
      return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      safeRemoveSessionCache()
      return null
    }
    const { expiresAt, weather } = parsed as Partial<CachedWeatherEntry>
    const now = Date.now()
    // 严格校验有限时间戳与最大 TTL 上限，防止 Infinity 或伪造远期时间戳永久锁定缓存
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + SUCCESS_TTL_MS) {
      safeRemoveSessionCache()
      return null
    }
    if (weather !== null && !isValidWeather(weather)) {
      safeRemoveSessionCache()
      return null
    }
    return {
      weather: weather ?? null,
      expiresAt,
    }
  }
  catch {
    safeRemoveSessionCache()
    return null
  }
}

function writeSessionCache(entry: CachedWeatherEntry) {
  if (typeof window === 'undefined')
    return
  try {
    sessionStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(entry))
  }
  catch {
    // 隐私模式写入失败时仅依赖内存缓存
  }
}

/** 同步读取当前仍然有效的天气缓存（命中时无需等待异步请求） */
export function readCachedVisitorWeather(): Weather | null {
  if (memoryCache && memoryCache.expiresAt > Date.now())
    return memoryCache.weather
  const stored = readSessionCache()
  if (stored) {
    memoryCache = stored
    return stored.weather
  }
  return null
}

/**
 * 获取访客所在城市的实时天气：
 * - 命中缓存直接返回；
 * - 并发调用复用同一个进行中的 Promise；
 * - 超时或出错安全返回 null。
 */
export async function getVisitorWeather(
  lang: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<Weather | null> {
  if (typeof window === 'undefined')
    return null

  const now = Date.now()
  if (memoryCache && memoryCache.expiresAt > now)
    return memoryCache.weather

  const stored = readSessionCache()
  if (stored) {
    memoryCache = stored
    return stored.weather
  }

  if (!inflight) {
    inflight = (async () => {
      try {
        const place = await locateWeatherByIP(lang)
        const weather = await getWeather(place.latitude, place.longitude)
        const entry: CachedWeatherEntry = {
          weather,
          expiresAt: Date.now() + SUCCESS_TTL_MS,
        }
        memoryCache = entry
        writeSessionCache(entry)
        return weather
      }
      catch {
        const entry: CachedWeatherEntry = {
          weather: null,
          expiresAt: Date.now() + FAILURE_TTL_MS,
        }
        memoryCache = entry
        writeSessionCache(entry)
        return null
      }
      finally {
        inflight = null
      }
    })()
  }

  if (timeoutMs <= 0)
    return inflight

  return Promise.race([
    inflight,
    new Promise<null>(resolve => window.setTimeout(resolve, timeoutMs, null)),
  ])
}

/** 测试辅助：清空内存缓存 */
export function resetVisitorWeatherCacheForTest() {
  memoryCache = null
  inflight = null
}

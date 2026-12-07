import { beforeEach, describe, expect, it } from 'vitest'
import { readCachedVisitorWeather, resetVisitorWeatherCacheForTest } from './visitor-weather'

const KEY = 'visitor-weather-v1'

beforeEach(() => {
  sessionStorage.clear()
  resetVisitorWeatherCacheForTest()
})

describe('readCachedVisitorWeather 缓存安全校验', () => {
  it('命中合法缓存并返回天气对象', () => {
    const weather = {
      condition: 'rain',
      temperature: 14,
      humidity: 80,
      windSpeed: 12,
      windLevel: 3,
      isDay: true,
      observedAt: '2026-12-08T10:00',
      timezone: 'Asia/Shanghai',
      latitude: 30,
      longitude: 106,
    }
    sessionStorage.setItem(KEY, JSON.stringify({
      weather,
      expiresAt: Date.now() + 60_000,
    }))
    expect(readCachedVisitorWeather()).toEqual(weather)
  })

  it('拒绝非法 JSON、无穷/超长 TTL 以及非法或原型键 condition，并自动清除脏缓存', () => {
    // 1. 损坏 JSON
    sessionStorage.setItem(KEY, '{bad json')
    expect(readCachedVisitorWeather()).toBeNull()
    expect(sessionStorage.getItem(KEY)).toBeNull()

    // 2. 超出 30 分钟 TTL 上限的远期时间戳
    sessionStorage.setItem(KEY, JSON.stringify({
      weather: null,
      expiresAt: Date.now() + 1000 * 60 * 60 * 24,
    }))
    expect(readCachedVisitorWeather()).toBeNull()
    expect(sessionStorage.getItem(KEY)).toBeNull()

    // 3. 原型属性名 condition（如 toString）与 NaN 字段
    sessionStorage.setItem(KEY, JSON.stringify({
      weather: { condition: 'toString', temperature: 10, windLevel: 2, isDay: true },
      expiresAt: Date.now() + 60_000,
    }))
    expect(readCachedVisitorWeather()).toBeNull()
    expect(sessionStorage.getItem(KEY)).toBeNull()
  })
})

import type { Weather } from '@/models/weather'
import { beforeEach, describe, expect, it } from 'vitest'
import { Role } from '@/models/user'
import {
  canPreviewSceneParticles,
  mapWeatherToParticle,
  readSceneParticlesPreviewCookie,
  resolveSceneParticle,
  SCENE_PARTICLES_PREVIEW_AUTO,
  SCENE_PARTICLES_PREVIEW_COOKIE,
  SCENE_PARTICLES_PREVIEW_NEVER,
  writeSceneParticlesPreviewCookie,
} from './resolve'

function makeWeather(condition: Weather['condition'], temperature = 12, windLevel = 3): Weather {
  return {
    condition,
    temperature,
    humidity: 70,
    windSpeed: windLevel * 4,
    windLevel,
    isDay: true,
    observedAt: '2026-12-08T10:00',
    timezone: 'Asia/Shanghai',
    latitude: 30,
    longitude: 106,
  }
}

beforeEach(() => {
  document.cookie = `${SCENE_PARTICLES_PREVIEW_COOKIE}=; path=/; max-age=0`
})

describe('mapWeatherToParticle', () => {
  it('将雨雪天气映射为对应粒子，晴阴雾返回 null', () => {
    expect(mapWeatherToParticle('drizzle')).toEqual({ kind: 'rain', thunderstorm: false })
    expect(mapWeatherToParticle('rain')).toEqual({ kind: 'rain', thunderstorm: false })
    expect(mapWeatherToParticle('thunderstorm')).toEqual({ kind: 'rain', thunderstorm: true })
    expect(mapWeatherToParticle('snow')).toEqual({ kind: 'snow', thunderstorm: false })
    expect(mapWeatherToParticle('sleet')).toEqual({ kind: 'sleet', thunderstorm: false })
    expect(mapWeatherToParticle('clear')).toBeNull()
    expect(mapWeatherToParticle('cloudy')).toBeNull()
    expect(mapWeatherToParticle('fog')).toBeNull()
  })
})

describe('resolveSceneParticle 双开关与优先级规则', () => {
  it('默认关闭且无节日粒子时不展示开关且不请求天气', () => {
    const res = resolveSceneParticle({
      enabled: true,
      configMode: 'off',
      themeEnabled: false,
      themeParticle: null,
    })
    expect(res.available).toBe(false)
    expect(res.kind).toBeNull()
    expect(res.needsWeather).toBe(false)
  })

  it('节日自带粒子优先于访客实时天气', () => {
    const res = resolveSceneParticle({
      enabled: true,
      configMode: 'weather',
      themeEnabled: true,
      themeParticle: 'snow',
      weather: makeWeather('rain'),
    })
    expect(res.available).toBe(true)
    expect(res.source).toBe('theme')
    expect(res.kind).toBe('snow')
    expect(res.needsWeather).toBe(false)
  })

  it('关闭节日主题后，场景粒子自动回落到访客实时天气', () => {
    const res = resolveSceneParticle({
      enabled: true,
      configMode: 'weather',
      themeEnabled: false,
      themeParticle: 'snow',
      weather: makeWeather('thunderstorm', 18, 5),
    })
    expect(res.available).toBe(true)
    expect(res.source).toBe('weather')
    expect(res.kind).toBe('rain')
    expect(res.thunderstorm).toBe(true)
    expect(res.windLevel).toBe(5)
    expect(res.needsWeather).toBe(true)
  })

  it('关闭场景粒子总开关后，连节日自带粒子也一并关闭且不再请求天气', () => {
    const holidayOff = resolveSceneParticle({
      enabled: false,
      configMode: 'weather',
      themeEnabled: true,
      themeParticle: 'snow',
    })
    expect(holidayOff.available).toBe(true)
    expect(holidayOff.kind).toBeNull()
    expect(holidayOff.needsWeather).toBe(false)

    const weatherOff = resolveSceneParticle({
      enabled: false,
      configMode: 'weather',
      themeEnabled: false,
      weather: makeWeather('rain'),
    })
    expect(weatherOff.available).toBe(true)
    expect(weatherOff.kind).toBeNull()
    expect(weatherOff.needsWeather).toBe(false)
  })

  it('晴天天气模式下保持开关可用但 kind 为 null（0 Canvas 开销）', () => {
    const res = resolveSceneParticle({
      enabled: true,
      configMode: 'weather',
      themeEnabled: false,
      weather: makeWeather('clear'),
    })
    expect(res.available).toBe(true)
    expect(res.source).toBe('weather')
    expect(res.kind).toBeNull()
    expect(res.needsWeather).toBe(true)
  })

  it('管理员预览 Cookie 仅对管理员生效，支持指定粒子与从不使用', () => {
    expect(canPreviewSceneParticles({ role: Role.ADMIN })).toBe(true)
    expect(canPreviewSceneParticles({ role: Role.USER })).toBe(false)

    writeSceneParticlesPreviewCookie('leaves')
    expect(readSceneParticlesPreviewCookie()).toBe('leaves')

    const adminRes = resolveSceneParticle({
      enabled: true,
      configMode: 'off',
      themeEnabled: false,
      previewChoice: readSceneParticlesPreviewCookie(),
      canPreview: true,
    })
    expect(adminRes.source).toBe('preview')
    expect(adminRes.kind).toBe('leaves')

    const guestRes = resolveSceneParticle({
      enabled: true,
      configMode: 'off',
      themeEnabled: false,
      previewChoice: readSceneParticlesPreviewCookie(),
      canPreview: false,
    })
    expect(guestRes.kind).toBeNull()
    expect(guestRes.available).toBe(false)

    writeSceneParticlesPreviewCookie(SCENE_PARTICLES_PREVIEW_NEVER)
    const neverRes = resolveSceneParticle({
      enabled: true,
      configMode: 'snow',
      themeEnabled: true,
      themeParticle: 'snow',
      previewChoice: readSceneParticlesPreviewCookie(),
      canPreview: true,
    })
    expect(neverRes.available).toBe(false)
    expect(neverRes.kind).toBeNull()

    writeSceneParticlesPreviewCookie(null)
    expect(readSceneParticlesPreviewCookie()).toBe(SCENE_PARTICLES_PREVIEW_AUTO)

    // 畸形百分号编码 Cookie 不应抛出 URIError，安全回退为 auto
    document.cookie = `${SCENE_PARTICLES_PREVIEW_COOKIE}=%E0%A4%A; path=/`
    expect(() => readSceneParticlesPreviewCookie()).not.toThrow()
    expect(readSceneParticlesPreviewCookie()).toBe(SCENE_PARTICLES_PREVIEW_AUTO)
  })
})

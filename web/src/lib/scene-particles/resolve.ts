import type { User } from '@/models/user'
import type { Weather, WeatherCondition } from '@/models/weather'
import type { SceneParticleKind } from '@/themes/types'
import type { SceneParticlesMode } from '@/utils/common/siteinfo'
import { Role } from '@/models/user'
import { SCENE_PARTICLE_KINDS } from '@/themes/types'

/**
 * 场景粒子（Scene Particles）的纯解析逻辑与管理员预览 Cookie。
 *
 * 与节日主题解耦并协同：
 * - 访客「场景粒子」总开关控制所有 Canvas 粒子（关闭时全停，保留节日问候与首页风景细节）；
 * - 开启时优先级：管理员预览 Cookie > 生效中的节日主题自带粒子 > 后台常驻粒子 > 访客实时天气映射；
 * - 关闭「节日主题」开关时，场景粒子自动回落到后台配置或访客实时天气。
 */

/** 访客本地开关：值为 'off' 表示用户关闭场景粒子；缺省表示跟随开启 */
export const SCENE_PARTICLES_STORAGE_KEY = 'scene-particles'
export const SCENE_PARTICLES_DISABLED_VALUE = 'off'

/** 管理员预览 Cookie（与主题包预览同机制，仅管理员生效，不影响其他访客） */
export const SCENE_PARTICLES_PREVIEW_COOKIE = 'scene-particles-preview'
export const SCENE_PARTICLES_PREVIEW_MAX_AGE = 60 * 60 * 24 * 30
export const SCENE_PARTICLES_PREVIEW_AUTO = 'auto'
export const SCENE_PARTICLES_PREVIEW_NEVER = 'never'

export type SceneParticleSource = 'preview' | 'theme' | 'config' | 'weather'

export interface ResolvedSceneParticle {
  /** 顶栏弹出框是否应展示「场景粒子」开关（无任何粒子来源时隐藏，保持界面简洁） */
  available: boolean
  /** 访客总开关是否开启 */
  enabled: boolean
  /** 最终应当渲染的粒子类型；null 表示不加载 Canvas 引擎（0 开销） */
  kind: SceneParticleKind | null
  /** 当前粒子由哪一层提供 */
  source: SceneParticleSource | null
  /** 雷雨标记（用于极克制的远景微光） */
  thunderstorm: boolean
  /** 供引擎参考的实时风级（0-12） */
  windLevel: number
  /** 供积雪冰冻参考的实时气温（未提供时按寒冷处理以展示完整节日冰冻感） */
  temperature: number | null
  /** 是否需要请求访客实时天气（只有真正进入 weather 分支且总开关开启时才请求） */
  needsWeather: boolean
}

const VALID_KINDS = new Set<string>(SCENE_PARTICLE_KINDS)

export function isSceneParticleKind(value?: string | null): value is SceneParticleKind {
  return Boolean(value) && VALID_KINDS.has(value as string)
}

export function canPreviewSceneParticles(user?: Pick<User, 'role'> | null): boolean {
  return user?.role === Role.ADMIN
}

export function readSceneParticlesPreviewCookie(): string {
  if (typeof document === 'undefined')
    return SCENE_PARTICLES_PREVIEW_AUTO
  const raw = document.cookie
    .split(';')
    .map(part => part.trim())
    .find(part => part.startsWith(`${SCENE_PARTICLES_PREVIEW_COOKIE}=`))
  if (!raw)
    return SCENE_PARTICLES_PREVIEW_AUTO
  let value = ''
  try {
    value = decodeURIComponent(raw.slice(SCENE_PARTICLES_PREVIEW_COOKIE.length + 1))
  }
  catch {
    // 畸形百分号编码 Cookie 回退默认，避免抛出 URIError 击穿根布局
    return SCENE_PARTICLES_PREVIEW_AUTO
  }
  if (value === SCENE_PARTICLES_PREVIEW_NEVER || isSceneParticleKind(value))
    return value
  return SCENE_PARTICLES_PREVIEW_AUTO
}

export function writeSceneParticlesPreviewCookie(value: string | null) {
  if (typeof document === 'undefined')
    return
  if (value === SCENE_PARTICLES_PREVIEW_NEVER) {
    document.cookie = `${SCENE_PARTICLES_PREVIEW_COOKIE}=${SCENE_PARTICLES_PREVIEW_NEVER}; path=/; max-age=${SCENE_PARTICLES_PREVIEW_MAX_AGE}; samesite=lax`
    return
  }
  if (!isSceneParticleKind(value)) {
    document.cookie = `${SCENE_PARTICLES_PREVIEW_COOKIE}=; path=/; max-age=0; samesite=lax`
    return
  }
  document.cookie = `${SCENE_PARTICLES_PREVIEW_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=${SCENE_PARTICLES_PREVIEW_MAX_AGE}; samesite=lax`
}

/** 后端 WeatherCondition → 场景粒子映射；晴/阴/多云/雾返回 null（不加载 Canvas） */
export function mapWeatherToParticle(
  condition?: WeatherCondition | null,
): { kind: SceneParticleKind, thunderstorm: boolean } | null {
  switch (condition) {
    case 'drizzle':
    case 'rain':
      return { kind: 'rain', thunderstorm: false }
    case 'thunderstorm':
      return { kind: 'rain', thunderstorm: true }
    case 'snow':
      return { kind: 'snow', thunderstorm: false }
    case 'sleet':
      return { kind: 'sleet', thunderstorm: false }
    default:
      return null
  }
}

export interface ResolveSceneParticleInput {
  /** 访客本地开关是否开启 */
  enabled: boolean
  /** 站点后台配置的模式 */
  configMode: SceneParticlesMode
  /** 当前节日主题是否开启 */
  themeEnabled: boolean
  /** 当前节日主题自带的粒子类型（若有） */
  themeParticle?: SceneParticleKind | null
  /** 管理员预览值（仅当 canPreview 为 true 时生效） */
  previewChoice?: string | null
  canPreview?: boolean
  /** 访客实时天气（若已获取） */
  weather?: Weather | null
}

/** 解析当前最终生效的场景粒子状态 */
export function resolveSceneParticle(input: ResolveSceneParticleInput): ResolvedSceneParticle {
  const effectivePreview = input.canPreview ? (input.previewChoice ?? SCENE_PARTICLES_PREVIEW_AUTO) : SCENE_PARTICLES_PREVIEW_AUTO

  // 1. 管理员强制预览「从不使用」
  if (effectivePreview === SCENE_PARTICLES_PREVIEW_NEVER) {
    return {
      available: false,
      enabled: input.enabled,
      kind: null,
      source: null,
      thunderstorm: false,
      windLevel: 2,
      temperature: null,
      needsWeather: false,
    }
  }

  // 2. 管理员预览指定粒子
  if (isSceneParticleKind(effectivePreview)) {
    return {
      available: true,
      enabled: input.enabled,
      kind: input.enabled ? effectivePreview : null,
      source: 'preview',
      thunderstorm: false,
      windLevel: 3,
      temperature: effectivePreview === 'snow' ? -3 : null,
      needsWeather: false,
    }
  }

  // 3. 节日主题自带粒子优先（仅当节日主题处于开启状态）
  if (input.themeEnabled && isSceneParticleKind(input.themeParticle)) {
    return {
      available: true,
      enabled: input.enabled,
      kind: input.enabled ? input.themeParticle : null,
      source: 'theme',
      thunderstorm: false,
      windLevel: 2,
      temperature: input.themeParticle === 'snow' ? -3 : null,
      needsWeather: false,
    }
  }

  // 4. 后台指定常驻粒子
  if (isSceneParticleKind(input.configMode)) {
    return {
      available: true,
      enabled: input.enabled,
      kind: input.enabled ? input.configMode : null,
      source: 'config',
      thunderstorm: false,
      windLevel: 2,
      temperature: input.configMode === 'snow' ? -3 : null,
      needsWeather: false,
    }
  }

  // 5. 跟随访客实时天气
  if (input.configMode === 'weather') {
    const mapped = mapWeatherToParticle(input.weather?.condition)
    return {
      available: true,
      enabled: input.enabled,
      kind: input.enabled && mapped ? mapped.kind : null,
      source: 'weather',
      thunderstorm: Boolean(input.enabled && mapped?.thunderstorm),
      windLevel: input.weather?.windLevel ?? 2,
      temperature: input.weather ? input.weather.temperature : null,
      needsWeather: input.enabled,
    }
  }

  // 6. 未启用
  return {
    available: false,
    enabled: input.enabled,
    kind: null,
    source: null,
    thunderstorm: false,
    windLevel: 2,
    temperature: null,
    needsWeather: false,
  }
}

import type { HomeHeroSettings } from '@/utils/common/siteinfo'

// 配置变化时切换资源地址，不把场景正文写进 URL。版本号仅用于缓存分区。
export function sceneUrl(hero: HomeHeroSettings, time?: number) {
  const input = JSON.stringify([hero.height, hero.scene])
  let version = 2166136261
  for (let i = 0; i < input.length; i++)
    version = Math.imul(version ^ input.charCodeAt(i), 16777619)
  const url = `/home-hero.svg?v=1-${(version >>> 0).toString(36)}`
  return time === undefined ? url : `${url}&time=${time}`
}

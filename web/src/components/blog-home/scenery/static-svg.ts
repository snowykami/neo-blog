import type { HomeHeroHeight } from '@/utils/common/siteinfo'
import { illustrate } from './illustrate'
import { parseScene } from './scene'

export function renderStaticScene(source: string, height?: HomeHeroHeight, id = 'hero-', time?: number) {
  const scene = parseScene(source)
  if (!scene)
    return null
  if (time !== undefined && scene.times[time])
    scene.time = time
  // 保留上下出血区，SVG 文档在不同宽高比的容器里等比裁切。
  const top = height === 'immersive' ? 330 : height === 'standard' ? 245 : 178
  const layers = illustrate(scene, top, id)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 -552 1600 1080" preserveAspectRatio="xMidYMid slice" data-focus="${scene.focusX}" fill="none" stroke="none">${layers}</svg>`
}

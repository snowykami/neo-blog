import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { sceneUrl } from './resource'
import { parseScene, sceneSchema } from './scene'
import { renderStaticScene } from './static-svg'

it('keeps the server schema in sync with uploads', () => {
  const schema = readFileSync(resolve(process.cwd(), '../internal/config/hero_scene.schema.json'), 'utf8')
  expect(JSON.parse(schema)).toEqual(z.toJSONSchema(sceneSchema, { io: 'input' }))
})

it('only renders allowlisted primitives and keeps labels out of markup', () => {
  const colors = (n: number) => Array.from({ length: n }).fill('ffffff').join(' ')
  const sky = { type: 'sky', x: 0, y: 0 }
  const data = {
    version: 'svg-1',
    name: '<script>',
    seed: 1,
    time: 0,
    focusX: 800,
    times: [{ name: 't', sky: colors(3), sea: colors(3), cloud: colors(4), hill: colors(3), leaf: colors(5), ink: colors(1), sunX: 0, sunY: 0, lights: false, night: false }],
    layers: [sky],
  }
  const parse = (overrides: object) => parseScene(JSON.stringify({ ...data, ...overrides }))
  const source = JSON.stringify({ ...data, layers: [sky, { type: 'train', x: 800, y: 78, cars: 3 }] })
  const svg = renderStaticScene(source)
  expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
  expect(svg).toContain('transform="translate(-295.5 0)" data-motion=')
  expect(svg).not.toMatch(/<script|<animate|NaN/)
  expect(renderStaticScene('{}')).toBeNull()

  // 共享的 SVG 资源不带用户节日状态，夜景和桥梁只提供默认隐藏的细节。
  expect(svg).not.toContain('data-holiday=')
  const night = renderStaticScene(JSON.stringify({
    ...data,
    times: [{ ...data.times[0], night: true }],
    layers: [sky, { type: 'viaduct', x: 0, y: 0 }],
  }))
  for (const detail of ['new-year', 'mid-autumn', 'lantern'])
    expect(night).toContain(`data-holiday="${detail}" display="none"`)

  const url = sceneUrl({ scene: source })
  expect(url).not.toContain('script')
  expect(sceneUrl({ scene: source, height: 'immersive' })).not.toBe(url)
  expect(sceneUrl({ scene: JSON.stringify(data) })).not.toBe(url)
  expect(parse({ name: '  ' })).toBeNull()
  expect(parse({ times: [{ ...data.times[0], name: '  ' }] })).toBeNull()
  expect(parse({ name: '🌙'.repeat(32) })).toBeTruthy()
  expect(parse({ name: '🌙'.repeat(33) })).toBeNull()
  expect(parse({ layers: [sky, { ...sky, type: 'skyline', scale: 0.1 }] })).toBeNull()
  expect(parse({ layers: [sky, ...Array.from({ length: 11 }, () => ({ ...sky, type: 'tree' }))] })).toBeNull()
  expect(parse({ time: 1 })).toBeNull()
  for (const layer of [{ type: 'script' }, { onclick: 'alert(1)' }, { type: 'path', d: 'M0 0" onload="x', fill: 'ffffff' }, { type: 'path', d: 'M0 0', fill: 'url(x)' }])
    expect(parse({ layers: [sky, { ...sky, ...layer }] })).toBeNull()
})

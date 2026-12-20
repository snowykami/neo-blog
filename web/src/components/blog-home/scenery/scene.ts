import { z } from 'zod'

export const MAX_SCENE_BYTES = 64 * 1024
const name = z.string().min(1).refine(value => value.trim() !== '' && Array.from(value).length <= 32).meta({ maxLength: 32 })
const unit = z.number().min(0).max(1)
function colors(count: number) {
  return z.string().regex(new RegExp(`^[0-9a-fA-F]{6}( [0-9a-fA-F]{6}){${count - 1}}$`))
}

const time = z.strictObject({
  name,
  sky: colors(3),
  cloud: colors(4),
  sea: colors(3),
  hill: colors(3),
  leaf: colors(5),
  ink: colors(1),
  sunX: unit,
  sunY: unit,
  lights: z.boolean(),
  night: z.boolean(),
})

// JSON Schema 不保留 RegExp 的 i 标志，显式列出绝对与相对路径指令。
const commands = Array.from('MZLHVCSQTA', command => command + command.toLowerCase()).join('')
const layer = z.strictObject({
  type: z.enum(['sky', 'cloud', 'hills', 'water', 'village', 'birds', 'viaduct', 'train', 'tree', 'garden', 'boat', 'cape', 'lighthouse', 'fuji', 'stairs', 'gate', 'lamp', 'petals', 'skyline', 'tower', 'rail', 'path', 'headland', 'bough']),
  x: z.number().min(-2000).max(3000),
  y: z.number().min(-1200).max(1200),
  scale: z.number().min(0.1).max(3).default(1),
  speed: z.number().min(0).max(190).optional(),
  cars: z.int().min(1).max(8).optional(),
  bloom: z.boolean().optional(),
  d: z.string().regex(new RegExp(`^[Mm][${commands}0-9 ,.+-]+$`)).max(5000).optional(),
  fill: colors(1).optional(),
  opacity: unit.optional(),
  depth: unit.optional(),
})

export const sceneSchema = z.strictObject({
  version: z.literal('svg-1'),
  name,
  focusX: z.number().min(0).max(1600),
  seed: z.int().min(0).max(999999),
  time: z.int().min(0).max(5),
  times: z.array(time).min(1).max(6),
  layers: z.array(layer).min(1).max(36),
})

export type Scene = z.infer<typeof sceneSchema>
export type Layer = Scene['layers'][number]

// 与 Go 端 sceneLayerCost 一致，按每百个 SVG 节点估算展开开销。
function layerCost(layer: Layer) {
  switch (layer.type) {
    case 'skyline': return Math.ceil(36 / layer.scale)
    case 'stairs': return 60
    case 'garden': return 46
    case 'tree': return 31
    case 'cape': return 14
    default: return 6
  }
}

// 上传和公开渲染都经过同一白名单，拒绝原始 SVG、外部资源与可执行属性。
export function parseScene(source: string): Scene | null {
  if (!source || new TextEncoder().encode(source).length > MAX_SCENE_BYTES)
    return null
  try {
    const scene = sceneSchema.parse(JSON.parse(source))
    if (!scene.times[scene.time] || scene.layers[0].type !== 'sky')
      return null
    if (scene.layers.some(item => item.type === 'path' && (!item.d || !item.fill)))
      return null
    if (scene.layers.reduce((sum, item) => sum + layerCost(item), 0) > 320)
      return null
    return scene
  }
  catch {
    return null
  }
}

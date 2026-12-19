import type { FriendLinkPublic } from '@/models/friend'
import { describe, expect, it } from 'vitest'
import { dominantTint, mixStarTints, paletteTint } from './graph-color'
import { buildGraph } from './graph-engine'

const site = { name: 'S', url: 'https://s.example.org', avatar: '', description: '' }
function friend(id: number): FriendLinkPublic {
  return {
    ...site,
    id,
    name: String(id),
    url: `https://f${id}.example.org`,
    groupId: 1,
    sortOrder: id,
    colorKey: 'sky',
    healthStatus: 'unknown',
    latencyMs: 0,
    techStack: [],
  }
}

describe('友链星图', () => {
  const a = friend(1)
  const b = friend(2)
  const c = friend(3)
  const sources = [
    { ...a, targets: [site.url, a.url, b.url, c.url] },
    { ...b, targets: [a.url, `${c.url}/`] },
    { ...c, targets: [friend(4).url] },
  ]

  it('合并回边和共同邻居，二跳节点不再展开', () => {
    const graph = buildGraph(site, [a, b], sources, true)
    expect(graph.visible.map(n => n.hop)).toEqual([0, 1, 1, 2])
    expect(graph.edges).toHaveLength(5)
    expect(graph.visible[3].adj.size).toBe(2)
    expect(graph.visible.every(n => Number.isFinite(n.x + n.y) && n.mass > 0)).toBe(true)
    expect(buildGraph(site, [a, b], sources, false).edges).toHaveLength(2)
  })

  it('忽略改址前的快照、非网页地址与未选中的来源', () => {
    const graph = buildGraph(site, [a, b], [
      { ...a, url: 'https://old.example.org', targets: [c.url] },
      { ...b, targets: ['javascript:void(0)', 'not a url'] },
      sources[2],
    ], true)
    expect(graph.visible).toHaveLength(3)
  })
})

describe('二跳星点颜色', () => {
  it('忽略透明和灰白背景，提取占优势的色相', () => {
    const pixels = new Uint8ClampedArray([
      255,
      255,
      255,
      255,
      0,
      0,
      255,
      0,
      44,
      44,
      44,
      255,
      255,
      0,
      0,
      255,
      255,
      0,
      0,
      255,
      0,
      0,
      255,
      255,
    ])
    expect(dominantTint(pixels)).toEqual(paletteTint('#ff0000'))
    expect(dominantTint(pixels.slice(0, 12))).toBeUndefined()
  })

  it('单来源继承配色，共同邻居的混色与来源顺序无关', () => {
    const a = friend(1)
    const b = friend(2)
    b.colorKey = 'rose'
    const shared = friend(3).url
    const solo = friend(4).url
    const sources = [{ ...a, targets: [shared, solo] }, { ...b, targets: [shared] }]
    const graph = buildGraph(site, [a, b], sources, true)
    const [root, first, second] = graph.visible
    const single = graph.visible.find(n => n.url === solo)!
    const mixed = graph.visible.find(n => n.url === shared)!
    expect(single.color).toBe(mixStarTints([first.tint!]))
    expect(mixed.color).toBe(mixStarTints([second.tint!, first.tint!]))
    expect(mixed.color).not.toBe(single.color)
    expect([root.color, first.color]).toEqual(['#ffce89', '#77dfef'])
  })
})

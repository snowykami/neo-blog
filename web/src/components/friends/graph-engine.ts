import type { StarTint } from './graph-color'
import type { FriendGraphSource, FriendLinkPublic, FriendSiteCard } from '@/models/friend'

import { resolveFriendPalette } from '@/models/friend'
import { mixStarTints, paletteTint, sampleAvatar } from './graph-color'

interface Point {
  x: number
  y: number
}
export interface GraphNode extends Point {
  id: number
  name: string
  url: string
  avatar?: string
  description?: string
  linksBack?: boolean
  image?: HTMLImageElement
  tint?: StarTint
  hop: number
  count: number
  adj: Set<GraphNode>
  ax: number
  ay: number
  sx: number
  sy: number
  vx: number
  vy: number
  fx: number
  fy: number
  size: number
  mass: number
  r: number
  color: string
  angle: number
}

function colorStar(star: GraphNode) {
  const colors: StarTint[] = []
  for (const source of star.adj) {
    if (source.tint)
      colors.push(source.tint)
  }
  star.color = mixStarTints(colors)
}

function siteKey(raw: string) {
  const url = new URL(raw)
  return url.host + url.pathname.replace(/\/+$/, '')
}

export function buildGraph(
  site: FriendSiteCard,
  friends: FriendLinkPublic[],
  sources: FriendGraphSource[],
  expand: boolean,
) {
  const index = new Map<string, GraphNode>()
  const edges: { a: GraphNode, b: GraphNode, rest: number, stiffness: number }[] = []
  function add(url: string, hop: number, name: string, avatar?: string) {
    const key = siteKey(url)
    const existing = index.get(key)
    if (existing)
      return existing
    const n: GraphNode = {
      id: index.size,
      name,
      url,
      avatar,
      hop,
      count: 0,
      adj: new Set(),
      x: 0,
      y: 0,
      ax: 0,
      ay: 0,
      sx: 0,
      sy: 0,
      vx: 0,
      vy: 0,
      fx: 0,
      fy: 0,
      size: 0,
      mass: 1,
      r: 0,
      angle: 0,
      color: ['#ffce89', '#77dfef', '#b4adff'][hop],
    }
    index.set(key, n)
    return n
  }
  function link(a: GraphNode, b: GraphNode) {
    if (a === b || a.adj.has(b))
      return
    a.adj.add(b)
    b.adj.add(a)
    edges.push({ a, b, rest: 0, stiffness: 0 })
  }
  const root = add(URL.canParse(site.url) && /^https?:\/\//i.test(site.url) ? site.url : window.location.origin, 0, site.name, site.avatar)
  root.description = site.description
  const cards = new Map<string, FriendSiteCard>()
  const byID = new Map(sources.map(s => [s.id, s]))
  const lists = new Map<GraphNode, string[]>()
  for (const friend of friends) {
    if (!URL.canParse(friend.url) || !/^https?:\/\//i.test(friend.url))
      continue
    const n = add(friend.url, 1, friend.name, friend.avatarUrl || friend.avatar)
    if (n === root)
      continue
    n.description = friend.description
    n.tint = paletteTint(resolveFriendPalette(friend.colorKey).hex)
    link(root, n)
    const source = byID.get(friend.id)
    if (source?.url === friend.url) {
      n.linksBack = source.targets.some(url => URL.canParse(url) && /^https?:/i.test(url) && siteKey(url) === siteKey(root.url))
      for (const card of source.cards ?? []) {
        if (!URL.canParse(card.url))
          continue
        const key = siteKey(card.url)
        const known = cards.get(key)
        cards.set(key, {
          url: card.url,
          name: known?.name || card.name,
          description: known?.description || card.description,
          avatar: known?.avatar || card.avatar,
        })
      }
      n.count = source.targets.length
      lists.set(n, source.targets)
    }
  }
  const direct = [...root.adj].sort((a, b) => b.count - a.count)
  // 轮流展开各来源，限制稠密图的绘制成本。共享节点和回边只画一次。
  let limited = false
  if (expand) {
    const max = Math.max(0, ...direct.map(n => n.count))
    for (let i = 0; i < max && !limited; i++) {
      for (const [n, targets] of lists) {
        const url = targets[i]
        if (!url || !URL.canParse(url) || !/^https?:\/\//i.test(url))
          continue
        if (index.size >= 1800 || edges.length >= 3600) {
          limited = true
          break
        }
        const parsed = new URL(url)
        const card = cards.get(siteKey(url))
        const peer = add(url, 2, card?.name || parsed.hostname + parsed.pathname.replace(/\/+$/, ''))
        if (peer.hop === 2 && card) {
          peer.description = card.description
          if (card.avatar?.startsWith('https://'))
            peer.avatar = card.avatar
        }
        link(n, peer)
      }
    }
  }
  const visible = [...index.values()]
  function place(n: GraphNode, a: number, r: number) {
    n.ax = n.x = 610 * Math.cos(a) * r
    n.ay = n.y = 350 * Math.sin(a) * r
    n.vx = n.vy = 0
    n.angle = a % (2 * Math.PI)

    n.r = [
      40,
      n.count ? 21 + Math.sqrt(n.count) * 0.92 : 16 + Math.sqrt(n.adj.size) * 2,
      2.5 + Math.sqrt(n.adj.size) * 1.5,
    ][n.hop]
  }
  place(root, 0, 0)
  // 头像沿椭圆均匀排布，避开已经占用的空间。
  const placed = [root, { x: 0, y: 57, r: 43 }, { x: -52, y: 57, r: 19 }, { x: 52, y: 57, r: 19 }]
  const clearance = Array.from({ length: Math.max(420, direct.length * 3) }, (_, i) => {
    const a = (i + 1) * 2.399963
    const r = 0.68 * Math.sqrt((i + 1) / Math.max(420, direct.length * 3))
    return { a, r, x: 610 * Math.cos(a) * r, y: 350 * Math.sin(a) * r, dist: Infinity }
  })
  const reserve = (b: Point & { r: number }) => {
    for (const pt of clearance) pt.dist = Math.min(pt.dist, Math.hypot(pt.x - b.x, pt.y - b.y) - b.r)
  }
  placed.forEach(reserve)
  for (const n of direct) {
    const best = clearance.reduce((a, b) => (a.dist > b.dist ? a : b))
    place(n, best.a, best.r)
    best.dist = -Infinity
    reserve(n)
  }
  const outer = visible.slice(1 + direct.length)
  outer.forEach(colorStar)
  outer.sort((a, b) => [...a.adj][0].angle - [...b.adj][0].angle)
  // 交错的外圈使同一来源的星点聚集，位置可复现。
  outer.forEach((n, i) =>
    place(
      n,
      (2 * Math.PI * (i + 0.27 * Math.sin(i * 13))) / outer.length,
      0.76 + 0.25 * ((i * 0.618034) % 1),
    ),
  )
  // 归一化圆面积，缩放画布不会改变质量。
  for (const n of visible) n.mass = (n.r / 18) ** 2
  for (const edge of edges) {
    const { a, b } = edge
    edge.rest = Math.hypot(a.x - b.x, a.y - b.y)
    // 分摊高连接数节点的负载，避免数百根绳子同时拉死一个头像。
    edge.stiffness = (52 * Math.min(a.mass, b.mass)) / Math.max(1, Math.max(a.adj.size, b.adj.size) / 65)
  }

  return { visible, edges, limited, sampled: lists.size }
}

// 仅重排显示坐标，保留物理锚点和速度。少量邻居排成环，密集时按黄金角铺开。
export function neighborhood(center: GraphNode) {
  const positions = new Map<GraphNode, Point>([[center, { x: 0, y: 0 }]])
  const count = center.adj.size
  let i = 0
  for (const n of center.adj) {
    const angle = Math.PI + i * (count < 12 ? 2 * Math.PI / count : 2.399963)
    const radius = count < 12 ? 0.64 : Math.sqrt(0.09 + 0.82 * i / count)
    positions.set(n, { x: 610 * radius * Math.cos(angle), y: 350 * radius * Math.sin(angle) })
    i++
  }
  return positions
}

export function mountGraph(
  canvas: HTMLCanvasElement,
  graph: ReturnType<typeof buildGraph>,
  select: (node: GraphNode | null, center: GraphNode | null) => void,
  expand = true,
) {
  const c = canvas.getContext('2d')!
  const { visible, edges } = graph
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  let w = 0
  let h = 0
  let k = 1
  let fit = 1
  let x = 0
  let y = 0
  let frame = 0
  // 切换站内全屏会重挂载画布，沿用节点速度继续回弹。
  let lastTick: number | null = null
  if (reduced)
    settle()
  else if (visible.some(n => n.x !== n.ax || n.y !== n.ay || n.vx || n.vy))
    lastTick = performance.now()
  let hover: GraphNode | undefined
  let pendingHover: GraphNode | undefined
  let hoverTimer: number | undefined
  // 快速扫过小星点时不切换焦点，经过节点间的短空隙时保留高亮。
  function setHover(next?: GraphNode, immediate = false) {
    if (!immediate && next === pendingHover)
      return
    pendingHover = next
    window.clearTimeout(hoverTimer)
    if (next === hover)
      return
    if (immediate || reduced) {
      hover = next
      schedule()
      return
    }
    hoverTimer = window.setTimeout(() => {
      hover = next
      schedule()
    }, next ? 35 : 90)
  }
  let selected: GraphNode | null = null
  let drag: { id: number, node?: GraphNode, a: number, b: number, moved: boolean, distance: number } | null
    = null
  let center: GraphNode | null = null
  let layout: ReturnType<typeof neighborhood> | null = null
  let camera: { x: number, y: number, k: number } | null = null
  const hasOuter = expand && visible.some(n => n.hop === 2)
  const view = visible.map(n => ({
    dx: 0,
    dy: 0,
    opacity: expand || n.hop !== 2 ? 1 : 0,
    radius: n.r,
  }))
  function resize() {
    w = canvas.clientWidth
    h = canvas.clientHeight
    const ratio = Math.min(devicePixelRatio, 2)
    canvas.width = w * ratio
    canvas.height = h * ratio
    c.scale(ratio, ratio)
    fit = Math.max(0.05, Math.min((w - 18) / (w < h ? 740 : 1280), (h - 18) / (w < h ? 1280 : 740)))
    camera = null
    k = center || hasOuter ? fit : fit * 1.32
    x = w / 2
    y = h / 2
    select(selected, center)
    schedule()
  }
  function focusNode(n: GraphNode | null, locate = false) {
    selected = n
    setHover(undefined, true)
    if (!n || n.hop !== 2 || !center?.adj.has(n)) {
      center = n?.hop === 1 ? n : null
      layout = center ? neighborhood(center) : null
      if (center || !n || locate || n.hop === 0)
        camera = { x: w / 2, y: h / 2, k: center || hasOuter ? fit : fit * 1.32 }
      if (locate && n?.hop === 2) {
        const scale = Math.max(fit, 1.35)
        camera = { k: scale, x: w / 2 - scale * (w < h ? -n.y : n.x), y: h / 2 - scale * (w < h ? n.x : n.y) }
      }
    }
    select(n, center)
    schedule()
  }
  function schedule() {
    if (!frame)
      frame = requestAnimationFrame(draw)
  }
  // 固定步长积分。鼠标抓住的节点只传力，不积分自身运动。
  const dt = 1 / 120
  function step() {
    const held = drag?.node
    // 让布局锚点随质心偏移，保留整体摆动，同时缓慢回到画布中心。
    let mx = 0
    let my = 0
    let mass = 0
    for (const n of visible) {
      mx += (n.x - n.ax) * n.mass
      my += (n.y - n.ay) * n.mass
      mass += n.mass
    }
    mx *= 0.68 / mass
    my *= 0.68 / mass
    for (const n of visible) {
      const spring = 30 * n.mass ** 0.72
      const damping = 0.7 * Math.sqrt(spring * n.mass)
      n.fx = (n.ax + mx - n.x) * spring - n.vx * damping
      n.fy = (n.ay + my - n.y) * spring - n.vy * damping
    }
    for (const { a, b, rest, stiffness } of edges) {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const length = Math.hypot(dx, dy)
      if (length <= rest)
        continue
      const speed = ((b.vx - a.vx) * dx + (b.vy - a.vy) * dy) / length
      const force = (stiffness * Math.max(0, length - rest + speed * 0.035)) / length
      a.fx += dx * force
      a.fy += dy * force
      b.fx -= dx * force
      b.fy -= dy * force
    }
    let moving = false
    for (const n of visible) {
      if (n === held)
        continue
      n.vx += (dt * n.fx) / n.mass
      n.vy += (dt * n.fy) / n.mass
      const limit = Math.max(1, Math.hypot(n.vx, n.vy) / 1700)
      n.vx /= limit
      n.vy /= limit
      n.x += dt * n.vx
      n.y += dt * n.vy
      if (Math.hypot(n.vx, n.vy) > 0.45 || (!held && Math.hypot(n.x - n.ax, n.y - n.ay) > 0.1))
        moving = true
    }
    return moving
  }
  function tick(now: number) {
    lastTick = Math.max(lastTick ?? now, now - 50)
    let moving = true
    while (now - lastTick >= dt * 1000) {
      moving = step()
      lastTick += dt * 1000
    }
    if (moving) {
      schedule()
    }
    else {
      lastTick = null
      if (!drag?.node)
        settle()
    }
  }
  function settle() {
    for (const n of visible) {
      n.x = n.ax
      n.y = n.ay
      n.vx = n.vy = 0
    }
  }
  function circle(a: number, b: number, r: number) {
    c.beginPath()
    c.arc(a, b, r, 0, Math.PI * 2)
  }
  // 视觉状态独立于物理积分，打断过渡时从当前帧继续。
  const edgeOpacity: number[] = edges.map(({ a }) => expand || !a.id ? 1 : 0)
  const emphasis = visible.map(() => ({ hot: 0, dim: 0, label: 0 }))
  let lastDraw = 0
  let focus = 0
  function draw(now: number) {
    frame = 0
    if (lastTick !== null)
      tick(now)
    c.clearRect(0, 0, w, h)
    const active = drag?.node || hover || selected
    // 静止后首帧只推进约一帧，避免把空闲时长算入渐变。
    const elapsed = now - lastDraw > 50 ? 16 : Math.max(0, now - lastDraw)
    lastDraw = now
    const blend = reduced ? 1 : 1 - Math.exp(-elapsed / (active ? 52 : 70))
    function fade(value: number, on: boolean) {
      const target = on ? 1 : 0
      const next = value + (target - value) * blend
      if (Math.abs(target - next) < 0.01)
        return target
      schedule()
      return next
    }
    focus = fade(focus, !!active)
    const motion = reduced ? 1 : 1 - Math.exp(-elapsed / 95)
    function approach(from: number, to: number, tolerance = 0.1) {
      const next = from + (to - from) * motion
      if (Math.abs(next - to) < tolerance)
        return to
      schedule()
      return next
    }
    if (camera) {
      x = approach(x, camera.x)
      y = approach(y, camera.y)
      k = approach(k, camera.k, 0.001)
      if (x === camera.x && y === camera.y && k === camera.k)
        camera = null
    }

    c.save()
    c.translate(x, y)
    c.scale(k, k)
    if (w < h)
      c.rotate(Math.PI / 2)
    for (const n of visible) {
      const state = emphasis[n.id]
      const bright = !active || active === n || active.adj.has(n)
      state.hot = fade(state.hot, active === n)
      state.dim = fade(state.dim, !bright)
      const showLabel = !n.id || n.count >= 60 || n === active || n === center
        || (n.hop === 1 && (k > 1.45 || !!active))
        || (center && center.adj.size <= 18 && center.adj.has(n))
      state.label = fade(state.label, bright && !!showLabel)
      const v = view[n.id]
      const pos = layout?.get(n)
      v.opacity = fade(v.opacity, layout ? !!pos : expand || n.hop !== 2)
      v.dx = approach(v.dx, pos ? pos.x - n.ax : 0)
      v.dy = approach(v.dy, pos ? pos.y - n.ay : 0)
      const px = n.x + v.dx
      const py = n.y + v.dy
      n.sx = x + k * (w < h ? -py : px)
      n.sy = y + k * (w < h ? px : py)
      const radius = !center ? n.r : n === center ? 44 : n.hop === 2 ? Math.min(16, 150 / Math.sqrt(center.adj.size)) : 19
      v.radius = approach(v.radius, radius)
      n.size = n.hop === 2 ? Math.min(22, v.radius * k) : Math.max(n.id ? 7 : 17, v.radius * k ** 0.74)
    }
    for (const r of [0.74, 1.05]) {
      c.beginPath()
      c.ellipse(0, 0, 610 * r, 350 * r, 0, 0, Math.PI * 2)
      c.strokeStyle = '#98bfff22'
      c.setLineDash([2, 7])
      c.stroke()
    }
    c.restore()
    for (let i = 0; i < edges.length; i++) {
      const { a, b, rest } = edges[i]
      const shown = center ? a === center || b === center : expand || !a.id
      const opacity = fade(edgeOpacity[i], shown)
      edgeOpacity[i] = opacity
      if (!opacity)
        continue
      const hot = Math.min(1, emphasis[a.id].hot + emphasis[b.id].hot)
      c.strokeStyle = a.id ? '#a9afff' : '#75ccfa'
      c.globalAlpha = ((a.id ? 0.1 : 0.33) * (1 - focus) + 0.07 * focus) * (1 - hot) * opacity
      c.lineWidth = 0.85
      c.beginPath()
      c.moveTo(a.sx, a.sy)
      // 松绳下垂，拉紧时绷直。横向运动让绳腹稍滞后于两端。
      const slack = rest - Math.hypot(b.x - a.x, b.y - a.y)
      if (slack > 0.1) {
        const bend = Math.min(62, slack * 0.85) * k
        const vx = w < h ? -a.vy - b.vy : a.vx + b.vx
        const vy = w < h ? a.vx + b.vx : a.vy + b.vy
        c.quadraticCurveTo(
          (a.sx + b.sx) / 2 - bend * Math.tanh(vx / 600),
          (a.sy + b.sy) / 2 + bend * (0.75 - Math.tanh(vy / 600)),
          b.sx,
          b.sy,
        )
      }
      else {
        c.lineTo(b.sx, b.sy)
      }
      c.stroke()
      if (hot > 0) {
        c.globalAlpha = 0.68 * hot * opacity
        c.strokeStyle = '#8fe8ff'
        c.lineWidth = 0.85 + hot * 0.5
        c.stroke()
      }
    }
    // 回链单独绘制，不加入邻接表和物理弹簧。
    const root = visible[0]
    for (const n of root.adj) {
      const alpha = emphasis[n.id].hot * view[n.id].opacity
      if (!n.linksBack || !alpha)
        continue
      const dx = root.sx - n.sx
      const dy = root.sy - n.sy
      const length = Math.hypot(dx, dy)
      if (length < root.size + n.size + 8)
        continue
      const bend = Math.min(55, length * 0.26)
      const end = length - root.size - 4
      c.save()
      c.translate(n.sx, n.sy)
      c.rotate(Math.atan2(dy, dx))
      c.globalAlpha = alpha
      c.strokeStyle = c.fillStyle = '#ffc673'
      c.lineWidth = 1.8
      c.beginPath()
      c.moveTo(0, 0)
      c.quadraticCurveTo(end / 2, -bend, end, 0)
      c.stroke()
      c.translate(end, 0)
      c.rotate(Math.atan2(bend, end / 2))
      c.beginPath()
      c.moveTo(0, 0)
      c.lineTo(-9, -4)
      c.lineTo(-9, 4)
      c.fill()
      c.restore()
    }
    const labels: GraphNode[] = []
    for (const n of [...visible].reverse()) {
      if (!view[n.id].opacity)
        continue
      const a = n.sx
      const b = n.sy
      const state = emphasis[n.id]
      const r = n.size + 3 * state.hot
      if (a < -r || a > w + r || b < -r || b > h + r)
        continue
      c.globalAlpha = view[n.id].opacity * (1 - 0.77 * state.dim)
      const glow = !n.id || n.count >= 60 ? 1 : state.hot
      if (glow > 0) {
        const g = c.createRadialGradient(a, b, r, a, b, r * 1.85)
        g.addColorStop(0, n.color)
        g.addColorStop(1, 'transparent')
        c.save()
        c.globalAlpha *= 0.27 * glow
        c.fillStyle = g
        circle(a, b, r * 1.85)
        c.fill()
        c.restore()
      }
      c.fillStyle = n.color
      circle(a, b, r)
      c.fill()
      if (n.hop !== 2 || n.size >= 10) {
        circle(a, b, r - 1.5)
        c.fillStyle = '#213655'
        c.fill()
        if (n.image?.naturalWidth) {
          c.save()
          c.clip()
          c.drawImage(n.image, a - r, b - r, r * 2, r * 2)
          c.restore()
        }
        else {
          c.fillStyle = '#eef5ff'
          c.font = `600 ${r}px system-ui`
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillText([...n.name][0], a, b)
        }
      }
      if (state.label > 0)
        labels.unshift(n)
    }
    c.globalAlpha = 1
    const used: number[][] = []
    for (const n of labels) {
      const name = n.name.length > 18 ? `${n.name.slice(0, 17)}…` : n.name
      c.font = `${n.id ? '12' : 'bold 14'}px system-ui`
      const a = n.sx
      const l = c.measureText(name).width / 2 + 6
      let b = n.sy + n.size + 15
      const overlaps = () =>
        visible.some(
          m =>
            m !== n && view[m.id].opacity > 0.5 && m.hop !== 2 && Math.abs(m.sx - a) < l + m.size && Math.abs(m.sy - b) < 10 + m.size,
        )
      if (overlaps())
        b = n.sy - n.size - 15
      if (overlaps() && n.id && !emphasis[n.id].hot)
        continue
      if (used.some(([u, v, t]) => Math.abs(a - u) < t + l && Math.abs(b - v) < 22))
        continue
      used.push([a, b, l])
      c.globalAlpha = emphasis[n.id].label * view[n.id].opacity
      c.fillStyle = '#091428e8'
      c.beginPath()
      c.roundRect(a - l, b - 10, l * 2, 21, 6)
      c.fill()
      c.fillStyle = n.id ? '#e4eeff' : n.color
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(name, a, b)
    }
    c.globalAlpha = 1
  }
  function hit(e: PointerEvent) {
    let best: GraphNode | undefined
    let dist = Infinity
    for (const n of visible) {
      if (view[n.id].opacity < 0.5)
        continue
      const d = Math.hypot(n.sx - e.offsetX, n.sy - e.offsetY)
      if (d < Math.max(n.size + 3, 9) && d < dist) {
        best = n
        dist = d
      }
    }
    return best
  }
  function zoom(f: number, a = w / 2, b = h / 2) {
    camera = null
    const next = Math.min(6, Math.max(fit * 0.5, k * f))
    x = a + ((x - a) * next) / k
    y = b + ((y - b) * next) / k
    k = next
    schedule()
  }
  canvas.onwheel = (e) => {
    if (!canvas.dataset.immersive && !e.ctrlKey && !canvas.matches(':focus'))
      return
    e.preventDefault()
    zoom(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY)
    setHover(undefined, true)
  }
  canvas.onpointerdown = (e) => {
    if (drag)
      return
    camera = null
    canvas.setPointerCapture(e.pointerId)
    drag = { id: e.pointerId, node: hit(e), a: e.offsetX, b: e.offsetY, moved: false, distance: 0 }
    if (drag.node)
      drag.node.vx = drag.node.vy = 0
    setHover(undefined, true)

    canvas.style.cursor = 'grabbing'
  }
  canvas.onpointermove = (e) => {
    const a = e.offsetX
    const b = e.offsetY
    if (!drag) {
      if (e.pointerType === 'touch')
        return
      const n = hit(e)
      setHover(n)
      canvas.style.cursor = n ? 'pointer' : 'grab'
      return
    }
    if (e.pointerId !== drag.id)
      return
    const dx = a - drag.a
    const dy = b - drag.b
    const n = drag.node
    if (!drag.moved && !n && Math.hypot(dx, dy) < 4)
      return
    drag.distance += Math.hypot(dx, dy)
    drag.moved = drag.distance >= 4
    drag.a = a
    drag.b = b
    if (n) {
      n.x += (w < h ? dy : dx) / k
      n.y += (w < h ? -dx : dy) / k
      if (!reduced)
        lastTick ??= performance.now() - dt * 1000
    }
    else {
      x += dx
      y += dy
    }
    schedule()
  }
  canvas.onpointerleave = () => setHover()
  canvas.onpointerup = canvas.onpointercancel = (e) => {
    if (e.pointerId !== drag?.id)
      return
    const n = drag.node
    if (!drag.moved && e.type === 'pointerup') {
      const next = n === selected ? null : (n ?? null)
      focusNode(next)
    }
    if (n && reduced) {
      n.x = n.ax
      n.y = n.ay
    }
    if (n && !reduced)
      lastTick = performance.now()
    drag = null
    canvas.style.cursor = 'grab'
    schedule()
  }

  const hasStars = visible.some(n => n.hop === 2)
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  for (const n of visible) {
    if (n.hop === 2 || !n.avatar)
      continue
    const img = new Image()
    img.referrerPolicy = 'no-referrer'
    img.onload = () => {
      if (hasStars && n.hop === 1 && n.count) {
        const sampled = sampleAvatar(img)
        if (sampled) {
          n.tint = sampled
          for (const neighbor of n.adj) {
            if (neighbor.hop === 2)
              colorStar(neighbor)
          }
        }
      }
      schedule()
    }
    img.src = n.avatar
    n.image = img
  }
  return {
    zoom,
    reset: () => focusNode(null),
    focus: (n: GraphNode | null) => focusNode(n, true),
    destroy() {
      window.clearTimeout(hoverTimer)
      observer.disconnect()
      cancelAnimationFrame(frame)
      for (const n of visible) {
        if (n.image)
          n.image.onload = null
      }
      canvas.onpointerdown = null
      canvas.onpointerup = null
      canvas.onpointerleave = null
      canvas.onpointermove = null
      canvas.onpointercancel = null
      canvas.onwheel = null
    },
  }
}

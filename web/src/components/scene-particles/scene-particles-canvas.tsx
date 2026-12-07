'use client'

import type { SceneParticleKind } from '@/themes/types'
import { useEffect, useRef } from 'react'
import { useDevice } from '@/contexts/device-context'
import { usePathname } from '@/i18n/navigation'

export interface SceneParticlesCanvasProps {
  kind: SceneParticleKind
  accumulation: boolean
  thunderstorm: boolean
  windLevel: number
  temperature: number | null
}

interface Icicle {
  rx: number
  baseW: number
  maxLen: number
  growth: number
  phase: number
  skew: number
}

interface FrostCrystal {
  rx: number
  yOff: number
  size: number
  angle: number
  branches: number
  threshold: number
}

interface PiledLeaf {
  rx: number
  stackY: number
  size: number
  rot: number
  color: string
  shape: 'maple' | 'ginkgo'
}

interface RimDroplet {
  rx: number
  y: number
  vy: number
  r: number
  dwell: number
}

interface CardSurface {
  el: HTMLElement
  left: number
  docTop: number
  /** 仅 isSticky 为 true 时有效：由批量采样维护的当前视口纵坐标 */
  viewTop: number
  isSticky: boolean
  scrollContainer: HTMLElement | null
  clippedByContainer: boolean
  width: number
  height: number
  radius: number
  usableW: number
  step: number
  cols: number
  heights: Float32Array
  frostLevel: number
  wetness: number
  maxSnow: number
  icicles: Icicle[]
  crystals: FrostCrystal[]
  leaves: PiledLeaf[]
  droplets: RimDroplet[]
  settled: boolean
}

interface FallingParticle {
  ptype: 'snow' | 'rain' | 'leaf'
  x: number
  y: number
  vx: number
  vy: number
  depth: number
  r: number
  len: number
  size: number
  phase: number
  freq: number
  rot: number
  vRot: number
  flipPhase: number
  flipSpeed: number
  color: string
  shape: 'maple' | 'ginkgo'
  canLand: boolean
  spriteIdx: number
}

interface DisturbedParticle {
  kind: 'snow' | 'ice' | 'splash' | 'leaf'
  x: number
  y: number
  vx: number
  vy: number
  r: number
  size: number
  rot: number
  vRot: number
  color: string
  shape: 'maple' | 'ginkgo'
  life: number
}

const LEAF_PALETTE = ['#ea580c', '#f59e0b', '#d97706', '#dc2626', '#eab308'] as const

function seededRand(seed: number) {
  let h = (seed ^ 2166136261) >>> 0
  return () => {
    h = (h + 0x6D2B79F5) >>> 0
    let t = Math.imul(h ^ (h >>> 15), 1 | h)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function generateIcicles(seed: number, usableW: number, compact: boolean): Icicle[] {
  const rand = seededRand(seed ^ 0x51A1)
  const list: Icicle[] = []
  let cursor = 12 + rand() * 14
  while (cursor < usableW - 12) {
    const isCluster = rand() < 0.62
    const count = isCluster ? 2 + Math.floor(rand() * 2) : 1
    for (let k = 0; k < count && cursor < usableW - 12; k++) {
      const maxLen = compact
        ? 5 + rand() * 6
        : (k === 0 ? 10 + rand() * 12 : 5 + rand() * 8)
      list.push({
        rx: cursor / usableW,
        baseW: compact ? 2.6 + rand() * 1.8 : 3 + rand() * 3,
        maxLen,
        growth: 0,
        phase: rand() * Math.PI * 2,
        skew: (rand() - 0.5) * 1.2,
      })
      cursor += 6 + rand() * 7
    }
    cursor += (compact ? 22 : 30) + rand() * 48
  }
  return list
}

function generateFrostCrystals(seed: number, width: number, compact: boolean): FrostCrystal[] {
  const rand = seededRand(seed ^ 0x9E37)
  const list: FrostCrystal[] = []
  const count = compact ? 4 : Math.min(14, Math.max(6, Math.floor(width / 58)))
  for (let i = 0; i < count; i++) {
    const u = (i + 0.25 + rand() * 0.5) / count
    const cornerWeight = 1 - Math.sin(u * Math.PI) * 0.55
    list.push({
      rx: u,
      yOff: 2 + rand() * (compact ? 5 : 9) * cornerWeight,
      size: (compact ? 6.5 : 9 + rand() * 11) * cornerWeight,
      angle: (rand() - 0.5) * 0.5,
      branches: 5 + Math.floor(rand() * 2),
      threshold: 0.16 + rand() * 0.45,
    })
  }
  return list
}

/** 预渲染离屏雪花精灵，避免主循环每帧对每颗雪花调用昂贵的实时 shadowBlur */
function buildSnowSprites(isDark: boolean): HTMLCanvasElement[] {
  const radii = [1.8, 2.8, 3.9]
  return radii.map((r) => {
    const pad = 6
    const size = Math.ceil((r + pad) * 2)
    const c = document.createElement('canvas')
    c.width = size
    c.height = size
    const g = c.getContext('2d')
    if (!g)
      return c
    const cx = size * 0.5
    const grad = g.createRadialGradient(cx, cx, r * 0.15, cx, cx, r + pad * 0.7)
    if (isDark) {
      grad.addColorStop(0, 'rgba(248, 252, 255, 0.96)')
      grad.addColorStop(0.45, 'rgba(226, 240, 255, 0.7)')
      grad.addColorStop(1, 'rgba(200, 228, 255, 0)')
    }
    else {
      // 浅色模式：洁白雪芯 + 柔和冰蓝光环，在浅底清晰不发脏
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.98)')
      grad.addColorStop(0.45, 'rgba(235, 246, 255, 0.85)')
      grad.addColorStop(0.72, 'rgba(130, 178, 218, 0.34)')
      grad.addColorStop(1, 'rgba(130, 178, 218, 0)')
    }
    g.fillStyle = grad
    g.beginPath()
    g.arc(cx, cx, r + pad * 0.7, 0, Math.PI * 2)
    g.fill()
    return c
  })
}

function traceRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w * 0.5, h * 0.5)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

function drawFrostCrystal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  angle: number,
  branches: number,
  isDark: boolean,
  alpha: number,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.strokeStyle = isDark
    ? `rgba(210, 240, 255, ${(alpha * 0.4).toFixed(3)})`
    : `rgba(108, 172, 218, ${(alpha * 0.42).toFixed(3)})`
  ctx.lineWidth = 0.85
  ctx.lineCap = 'round'

  const step = (Math.PI * 2) / branches
  for (let i = 0; i < branches; i++) {
    const a = i * step
    const cos = Math.cos(a)
    const sin = Math.sin(a)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(cos * size, sin * size)
    const mid = size * 0.55
    const twig = size * 0.32
    const mx = cos * mid
    const my = sin * mid
    ctx.moveTo(mx, my)
    ctx.lineTo(mx + Math.cos(a + 0.65) * twig, my + Math.sin(a + 0.65) * twig)
    ctx.moveTo(mx, my)
    ctx.lineTo(mx + Math.cos(a - 0.65) * twig, my + Math.sin(a - 0.65) * twig)
    ctx.stroke()
  }
  ctx.restore()
}

function drawLeafShape(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rot: number,
  scaleY: number,
  color: string,
  shape: 'maple' | 'ginkgo',
  alpha: number,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(rot)
  ctx.scale(1, Math.max(0.24, Math.abs(scaleY)))
  ctx.globalAlpha = alpha
  ctx.fillStyle = color

  ctx.beginPath()
  if (shape === 'maple') {
    ctx.moveTo(0, -size)
    ctx.lineTo(size * 0.28, -size * 0.32)
    ctx.lineTo(size * 0.92, -size * 0.42)
    ctx.lineTo(size * 0.48, size * 0.08)
    ctx.lineTo(size * 0.78, size * 0.56)
    ctx.lineTo(size * 0.16, size * 0.45)
    ctx.lineTo(0, size * 0.85)
    ctx.lineTo(-size * 0.16, size * 0.45)
    ctx.lineTo(-size * 0.78, size * 0.56)
    ctx.lineTo(-size * 0.48, size * 0.08)
    ctx.lineTo(-size * 0.92, -size * 0.42)
    ctx.lineTo(-size * 0.28, -size * 0.32)
    ctx.closePath()
  }
  else {
    ctx.moveTo(0, size * 0.75)
    ctx.quadraticCurveTo(-size * 0.95, size * 0.1, -size * 0.75, -size * 0.65)
    ctx.quadraticCurveTo(-size * 0.2, -size * 0.85, 0, -size * 0.35)
    ctx.quadraticCurveTo(size * 0.2, -size * 0.85, size * 0.75, -size * 0.65)
    ctx.quadraticCurveTo(size * 0.95, size * 0.1, 0, size * 0.75)
    ctx.closePath()
  }
  ctx.fill()
  ctx.restore()
}

/**
 * 生产级场景粒子 Canvas 引擎：
 * - 离屏雪花 Sprite 贴图消灭实时 shadowBlur；
 * - 限制 DPR <= 1.5，飘雪/落叶按 ~40fps 节流绘制，移动端自动减半粒子密度；
 * - 缓存卡片文档绝对坐标，滚动期间仅读 window.scrollY 做纯减法与视口裁剪（0 Reflow）；
 * - 后台标签页自动暂停 rAF，组件卸载时彻底释放资源。
 */
export function SceneParticlesCanvas({
  kind,
  accumulation,
  thunderstorm,
  windLevel,
  temperature,
}: SceneParticlesCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const { isDark } = useDevice()
  const pathname = usePathname()

  const isDarkRef = useRef(isDark)
  const spritesRef = useRef<HTMLCanvasElement[]>([])

  useEffect(() => {
    isDarkRef.current = isDark
    if (typeof document !== 'undefined')
      spritesRef.current = buildSnowSprites(isDark)
  }, [isDark])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas)
      return
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return

    spritesRef.current = buildSnowSprites(isDarkRef.current)

    // 气温 <= 2℃（或未提供气温的节日降雪）开启完整冰冻结霜与冰棱
    const enableFrost = accumulation && kind === 'snow' && (temperature === null || temperature <= 2)
    const windStrength = Math.max(0.5, Math.min(4.5, 0.8 + windLevel * 0.45))

    let width = 0
    let height = 0
    let isCompactViewport = false
    let rafId = 0
    let lastTs = 0
    let lastRenderTs = 0
    let lastScrollY = window.scrollY
    let stickyDirty = false
    let elapsedSec = 0
    let lightningAlpha = 0
    let nextLightningIn = 7 + Math.random() * 10
    let measureTimer: number | undefined
    let seedCounter = 1

    const elementIds = new WeakMap<HTMLElement, number>()
    const surfaces = new Map<HTMLElement, CardSurface>()
    const scrollContainers = new Set<HTMLElement>()
    const particles: FallingParticle[] = []
    const disturbed: DisturbedParticle[] = []
    const pointer = { x: -9999, y: -9999, vx: 0, vy: 0 }

    const minFrameIntervalMs = kind === 'rain' || kind === 'sleet' ? 16 : 25

    const onContainerScroll = () => {
      stickyDirty = true
    }

    const syncScrollContainerListeners = (nextContainers: Set<HTMLElement>) => {
      for (const el of scrollContainers) {
        if (!nextContainers.has(el)) {
          el.removeEventListener('scroll', onContainerScroll)
          scrollContainers.delete(el)
        }
      }
      for (const el of nextContainers) {
        if (!scrollContainers.has(el)) {
          el.addEventListener('scroll', onContainerScroll, { passive: true })
          scrollContainers.add(el)
        }
      }
    }

    /** 沿祖先链至 mainEl 检测卡片自身或父级是否为 sticky/fixed，及是否位于独立滚动容器内 */
    const inspectAncestors = (el: HTMLElement, mainEl: HTMLElement) => {
      let isSticky = false
      let scrollContainer: HTMLElement | null = null
      let cur: HTMLElement | null = el
      while (cur && cur !== mainEl) {
        const style = window.getComputedStyle(cur)
        if (style.position === 'sticky' || style.position === 'fixed')
          isSticky = true
        if (!scrollContainer && cur !== el && (style.overflowY === 'auto' || style.overflowY === 'scroll'))
          scrollContainer = cur
        cur = cur.parentElement
      }
      return { isSticky, scrollContainer }
    }

    const getSurfaceViewTop = (s: CardSurface, scrollY: number) =>
      s.isSticky || s.scrollContainer ? s.viewTop : s.docTop - scrollY

    /** 滚动时仅对页面中极少数 sticky/独立滚容器卡片（通常 1~4 张）批量读取 rect，普通流卡片零 Reflow */
    const syncDynamicSurfaces = () => {
      const containerRects = new Map<HTMLElement, DOMRect>()
      for (const s of surfaces.values()) {
        if (!s.isSticky && !s.scrollContainer)
          continue
        const rect = s.el.getBoundingClientRect()
        s.left = rect.left
        s.viewTop = rect.top
        if (s.scrollContainer) {
          let cRect = containerRects.get(s.scrollContainer)
          if (!cRect) {
            cRect = s.scrollContainer.getBoundingClientRect()
            containerRects.set(s.scrollContainer, cRect)
          }
          // 卡片顶边滚出独立滚容器可视区时隐藏，避免雪层越界悬空
          s.clippedByContainer = rect.top < cRect.top - 4 || rect.top > cRect.bottom
        }
        else {
          s.clippedByContainer = false
        }
      }
      stickyDirty = false
    }

    const createParticle = (randomY: boolean): FallingParticle => {
      const effectiveKind: 'snow' | 'rain' | 'leaf' = kind === 'sleet'
        ? (Math.random() < 0.58 ? 'rain' : 'snow')
        : kind === 'leaves'
          ? 'leaf'
          : kind

      if (effectiveKind === 'snow') {
        const depth = Math.random()
        const spriteIdx = depth < 0.35 ? 0 : depth < 0.72 ? 1 : 2
        return {
          ptype: 'snow',
          x: Math.random() * width,
          y: randomY ? Math.random() * height : -12 - Math.random() * 48,
          vx: (Math.random() - 0.5) * 12,
          vy: 24 + depth * 36,
          depth,
          r: 1.5 + depth * 2.2,
          len: 0,
          size: 0,
          phase: Math.random() * Math.PI * 2,
          freq: 0.65 + Math.random() * 1.05,
          rot: 0,
          vRot: 0,
          flipPhase: 0,
          flipSpeed: 0,
          color: '',
          shape: 'maple',
          canLand: accumulation && depth > 0.28,
          spriteIdx,
        }
      }
      if (effectiveKind === 'rain') {
        const depth = Math.random()
        return {
          ptype: 'rain',
          x: Math.random() * (width + 180) - 90,
          y: randomY ? Math.random() * height : -28 - Math.random() * 90,
          vx: (-32 - depth * 24) * windStrength * 0.75,
          vy: 380 + depth * 260,
          depth,
          r: 0,
          len: 10 + depth * 14,
          size: 0,
          phase: 0,
          freq: 0,
          rot: 0,
          vRot: 0,
          flipPhase: 0,
          flipSpeed: 0,
          color: '',
          shape: 'maple',
          canLand: accumulation && depth > 0.3,
          spriteIdx: 0,
        }
      }
      const shape = Math.random() > 0.45 ? 'maple' : 'ginkgo'
      return {
        ptype: 'leaf',
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -22 - Math.random() * 64,
        vx: 8 + Math.random() * 16,
        vy: 28 + Math.random() * 24,
        depth: Math.random(),
        r: 0,
        len: 0,
        size: 6 + Math.random() * 5,
        phase: 0,
        freq: 0,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 2.2,
        flipPhase: Math.random() * Math.PI * 2,
        flipSpeed: 1.4 + Math.random() * 1.8,
        color: LEAF_PALETTE[Math.floor(Math.random() * LEAF_PALETTE.length)],
        shape,
        canLand: accumulation && Math.random() > 0.25,
        spriteIdx: 0,
      }
    }

    const resizeCanvas = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      width = Math.max(1, window.innerWidth)
      height = Math.max(1, window.innerHeight)
      isCompactViewport = width < 768
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const seedParticles = () => {
      particles.length = 0
      const baseCount = kind === 'snow'
        ? 84
        : kind === 'rain'
          ? 105
          : kind === 'sleet'
            ? 94
            : 28
      const count = isCompactViewport ? Math.round(baseCount * 0.52) : baseCount
      for (let i = 0; i < count; i++)
        particles.push(createParticle(true))
    }

    /** 仅在挂载、Resize、路由变化或 DOM 变更时采集一次文档绝对坐标；滚动全程不调用 */
    const measureSurfaces = () => {
      if (!accumulation) {
        surfaces.clear()
        return
      }
      const mainEl = document.querySelector('main')
      if (!mainEl) {
        surfaces.clear()
        return
      }
      const scrollY = window.scrollY
      const nodes = mainEl.querySelectorAll<HTMLElement>('.surface-card')
      const seen = new Set<HTMLElement>()
      const nextContainers = new Set<HTMLElement>()

      for (const el of nodes) {
        // 排除加载骨架（含挂在列表父容器上的 aria-busy="true"）与路由过渡期间隐藏的旧页子树
        if (el.closest('[aria-busy="true"], [aria-hidden="true"], [inert], [data-site-shell="skeleton"], [data-client-route-skeleton]'))
          continue
        // 跳过嵌套在其他卡片内部的卡片，避免重复叠雪
        if (el.parentElement?.closest('.surface-card'))
          continue
        const rect = el.getBoundingClientRect()
        if (rect.width < 110 || rect.height < 36)
          continue
        seen.add(el)

        const { isSticky, scrollContainer } = inspectAncestors(el, mainEl)
        if (scrollContainer)
          nextContainers.add(scrollContainer)

        const radius = Math.min(16, rect.width * 0.15)
        const usableW = Math.max(12, rect.width - radius * 2)
        const step = 4
        const cols = Math.max(4, Math.ceil(usableW / step) + 1)
        const docTop = rect.top + scrollY

        const prev = surfaces.get(el)
        if (prev && prev.cols === cols) {
          prev.left = rect.left
          prev.docTop = docTop
          prev.viewTop = rect.top
          prev.isSticky = isSticky
          prev.scrollContainer = scrollContainer
          prev.width = rect.width
          prev.height = rect.height
          prev.radius = radius
          prev.usableW = usableW
        }
        else {
          let seed = elementIds.get(el)
          if (!seed) {
            seed = seedCounter++
            elementIds.set(el, seed)
          }
          const heights = new Float32Array(cols)
          if (prev && prev.heights.length > 0) {
            for (let i = 0; i < cols; i++) {
              const srcIdx = Math.min(prev.heights.length - 1, Math.floor((i / cols) * prev.heights.length))
              heights[i] = prev.heights[srcIdx]
            }
          }
          else if (kind === 'snow') {
            // 进站自带一层极轻柔的薄霜底色，随后挂机 2-4 分钟慢慢堆厚
            for (let i = 1; i < cols - 1; i++) {
              const t = i / (cols - 1)
              heights[i] = 1.4 * Math.sin(t * Math.PI) ** 0.65
            }
          }

          const compactCard = rect.width < 240
          surfaces.set(el, {
            el,
            left: rect.left,
            docTop,
            viewTop: rect.top,
            isSticky,
            scrollContainer,
            clippedByContainer: false,
            width: rect.width,
            height: rect.height,
            radius,
            usableW,
            step,
            cols,
            heights,
            frostLevel: prev ? prev.frostLevel : (kind === 'snow' ? 0.1 : 0),
            wetness: prev ? prev.wetness : 0,
            maxSnow: compactCard ? 9 : 14,
            icicles: prev ? prev.icicles : generateIcicles(seed, usableW, compactCard),
            crystals: prev ? prev.crystals : generateFrostCrystals(seed, rect.width, compactCard),
            leaves: prev ? prev.leaves : [],
            droplets: prev ? prev.droplets : [],
            settled: false,
          })
        }
      }

      for (const el of surfaces.keys()) {
        if (!seen.has(el))
          surfaces.delete(el)
      }
      syncScrollContainerListeners(nextContainers)
      syncDynamicSurfaces()
    }

    const scheduleMeasure = () => {
      if (!accumulation || measureTimer !== undefined)
        return
      measureTimer = window.setTimeout(() => {
        measureTimer = undefined
        measureSurfaces()
      }, 180)
    }

    const relaxSnow = (s: CardSurface) => {
      const h = s.heights
      const len = h.length
      for (let i = 1; i < len - 1; i++) {
        const avg = (h[i - 1] + h[i] * 2 + h[i + 1]) * 0.25
        h[i] = h[i] * 0.65 + avg * 0.35
      }
      h[0] *= 0.4
      h[len - 1] *= 0.4
    }

    const depositSnow = (s: CardSurface, x: number, amount: number) => {
      if (s.settled)
        return
      const col = Math.round((x - (s.left + s.radius)) / s.step)
      if (col < 1 || col >= s.cols - 1)
        return
      const spread = [0.22, 0.55, 1.0, 0.55, 0.22]
      let cappedCount = 0
      for (let k = -2; k <= 2; k++) {
        const idx = col + k
        if (idx <= 0 || idx >= s.cols - 1)
          continue
        const edgeRatio = Math.min(idx, s.cols - 1 - idx) / Math.min(6, s.cols * 0.2)
        const cap = s.maxSnow * Math.min(1, edgeRatio)
        s.heights[idx] = Math.min(cap, s.heights[idx] + amount * spread[k + 2])
      }
      relaxSnow(s)
      for (let i = 2; i < s.cols - 2; i++) {
        if (s.heights[i] >= s.maxSnow * 0.82)
          cappedCount++
      }
      if (s.cols > 6 && cappedCount / (s.cols - 4) > 0.85)
        s.settled = true
    }

    const depositLeaf = (s: CardSurface, p: FallingParticle) => {
      const maxLeaves = Math.min(30, Math.max(6, Math.floor(s.usableW / 18)))
      if (s.leaves.length >= maxLeaves)
        s.leaves.shift()
      const rx = Math.max(0.02, Math.min(0.98, (p.x - (s.left + s.radius)) / s.usableW))
      let nearby = 0
      for (const lf of s.leaves) {
        if (Math.abs((lf.rx - rx) * s.usableW) < 16)
          nearby++
      }
      s.leaves.push({
        rx,
        stackY: Math.min(7, 1 + nearby * 1.5 + Math.random() * 1.2),
        size: p.size * 0.9,
        rot: (Math.random() - 0.5) * 1.05,
        color: p.color,
        shape: p.shape,
      })
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!accumulation || isCompactViewport)
        return
      const nx = e.clientX
      const ny = e.clientY
      pointer.vx = nx - pointer.x
      pointer.vy = ny - pointer.y
      pointer.x = nx
      pointer.y = ny

      const speedMag = Math.min(24, Math.hypot(pointer.vx, pointer.vy))
      if (speedMag < 2.5)
        return

      const scrollY = window.scrollY
      for (const s of surfaces.values()) {
        if (s.clippedByContainer)
          continue
        const viewTop = getSurfaceViewTop(s, scrollY)
        // 避免光标经过吸顶顶栏（z-40）时误扰动底层被遮挡卡片的积雪或落叶
        if (viewTop < 72 || Math.abs(ny - viewTop) > 24 || nx < s.left || nx > s.left + s.width)
          continue

        if (kind === 'snow' || kind === 'sleet') {
          const centerCol = Math.round((nx - (s.left + s.radius)) / s.step)
          for (let dc = -5; dc <= 5; dc++) {
            const c = centerCol + dc
            if (c < 0 || c >= s.cols)
              continue
            const factor = 1 - Math.abs(dc) / 6
            const removed = Math.min(s.heights[c], factor * (0.55 + speedMag * 0.12))
            if (removed > 0.15) {
              s.heights[c] -= removed
              s.settled = false
              if (Math.random() < 0.35 && disturbed.length < 110) {
                disturbed.push({
                  kind: 'snow',
                  x: s.left + s.radius + c * s.step,
                  y: viewTop - s.heights[c] - 1,
                  vx: pointer.vx * 3 + (Math.random() - 0.5) * 42,
                  vy: -24 - Math.random() * 48,
                  r: 1.5 + Math.random() * 1.8,
                  size: 0,
                  rot: 0,
                  vRot: 0,
                  color: '',
                  shape: 'maple',
                  life: 1,
                })
              }
            }
          }
          // 鼠标快速划过冰棱时脆断迸溅碎冰晶
          if (enableFrost && speedMag > 5.5) {
            s.frostLevel = Math.max(0, s.frostLevel - 0.01)
            for (const ic of s.icicles) {
              const ix = s.left + s.radius + ic.rx * s.usableW
              if (Math.abs(ix - nx) < 26 && ic.growth > 0.35 && Math.random() < 0.45) {
                const brokenLen = ic.maxLen * ic.growth
                ic.growth *= 0.22
                for (let k = 0; k < 2 && disturbed.length < 130; k++) {
                  disturbed.push({
                    kind: 'ice',
                    x: ix + (Math.random() - 0.5) * 4,
                    y: viewTop + brokenLen * (0.35 + k * 0.35),
                    vx: pointer.vx * 2.2 + (Math.random() - 0.5) * 50,
                    vy: -14 - Math.random() * 36,
                    r: 0,
                    size: 2.2 + Math.random() * 2.4,
                    rot: Math.random() * Math.PI * 2,
                    vRot: (Math.random() - 0.5) * 14,
                    color: '',
                    shape: 'maple',
                    life: 1,
                  })
                }
              }
            }
          }
        }
        else if (kind === 'rain') {
          if (s.wetness > 0.15 && Math.random() < 0.4 && disturbed.length < 120) {
            disturbed.push({
              kind: 'splash',
              x: nx,
              y: viewTop + 1,
              vx: pointer.vx * 2.2 + (Math.random() - 0.5) * 45,
              vy: -30 - Math.random() * 48,
              r: 1.3 + Math.random() * 1.2,
              size: 0,
              rot: 0,
              vRot: 0,
              color: '',
              shape: 'maple',
              life: 0.85,
            })
          }
        }
        else {
          for (let i = s.leaves.length - 1; i >= 0; i--) {
            const lf = s.leaves[i]
            const lx = s.left + s.radius + lf.rx * s.usableW
            if (Math.abs(lx - nx) < 32 && Math.random() < 0.45) {
              s.leaves.splice(i, 1)
              disturbed.push({
                kind: 'leaf',
                x: lx,
                y: viewTop - lf.stackY,
                vx: pointer.vx * 3.6 + (Math.random() - 0.5) * 60,
                vy: -38 - Math.random() * 58,
                r: 0,
                size: lf.size,
                rot: lf.rot,
                vRot: (Math.random() - 0.5) * 8,
                color: lf.color,
                shape: lf.shape,
                life: 1,
              })
            }
          }
        }
      }
    }

    const step = (dt: number, scrollY: number) => {
      elapsedSec += dt
      const wind = Math.sin(elapsedSec * 0.22) * 10 * windStrength

      // 雷雨偶发极克制的远景云层微光
      if (thunderstorm) {
        nextLightningIn -= dt
        if (nextLightningIn <= 0) {
          lightningAlpha = 0.085
          nextLightningIn = 9 + Math.random() * 12
        }
        if (lightningAlpha > 0)
          lightningAlpha = Math.max(0, lightningAlpha - dt * 0.26)
      }

      // 仅对落在视口附近的卡片做碰撞与动画更新（视口裁剪）
      const visibleSurfaces: Array<{ s: CardSurface, viewTop: number }> = []
      if (accumulation) {
        for (const s of surfaces.values()) {
          if (s.clippedByContainer)
            continue
          const viewTop = getSurfaceViewTop(s, scrollY)
          if (viewTop > height + 36 || viewTop + s.height < -36)
            continue
          visibleSurfaces.push({ s, viewTop })
        }
      }

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]
        const prevY = p.y

        if (p.ptype === 'snow') {
          p.phase += dt * p.freq
          p.x += (p.vx + wind * (0.35 + p.depth * 0.5) + Math.sin(p.phase) * 12) * dt
          p.y += p.vy * dt
        }
        else if (p.ptype === 'rain') {
          p.x += (p.vx + wind * 1.1) * dt
          p.y += p.vy * dt
        }
        else {
          p.flipPhase += dt * p.flipSpeed
          p.rot += p.vRot * dt
          p.x += (p.vx + wind * 0.65 + Math.sin(p.flipPhase) * 20) * dt
          p.y += p.vy * dt
        }

        let landed = false
        if (p.canLand && visibleSurfaces.length > 0) {
          for (const { s, viewTop } of visibleSurfaces) {
            // 跳过被吸顶顶栏盖住的区域（约 72px 以内）
            if (viewTop < 72)
              continue
            const xMin = s.left + s.radius
            const xMax = s.left + s.width - s.radius
            if (p.x < xMin || p.x > xMax)
              continue

            const targetY = p.ptype === 'snow'
              ? viewTop - (s.heights[Math.min(s.cols - 1, Math.max(0, Math.round((p.x - xMin) / s.step)))] || 0) * 0.55
              : viewTop

            if (prevY <= targetY + 12 && p.y >= targetY) {
              if (p.ptype === 'snow') {
                if (Math.random() < (kind === 'sleet' ? 0.3 : 0.55)) {
                  depositSnow(s, p.x, kind === 'sleet' ? 0.16 : 0.28 + p.depth * 0.28)
                  landed = true
                  break
                }
              }
              else if (p.ptype === 'rain') {
                if (Math.random() < 0.45) {
                  s.wetness = Math.min(1, s.wetness + 0.01)
                  if (disturbed.length < 130) {
                    const count = Math.random() < 0.5 ? 2 : 1
                    for (let k = 0; k < count; k++) {
                      disturbed.push({
                        kind: 'splash',
                        x: p.x,
                        y: viewTop,
                        vx: (Math.random() - 0.5) * 58,
                        vy: -28 - Math.random() * 52,
                        r: 1 + Math.random() * 1,
                        size: 0,
                        rot: 0,
                        vRot: 0,
                        color: '',
                        shape: 'maple',
                        life: 0.42 + Math.random() * 0.22,
                      })
                    }
                  }
                  if (s.wetness > 0.28 && s.droplets.length < 7 && Math.random() < 0.05) {
                    s.droplets.push({
                      rx: Math.max(0.03, Math.min(0.97, (p.x - xMin) / s.usableW)),
                      y: 1,
                      vy: 10 + Math.random() * 16,
                      r: 1.5 + Math.random() * 1.3,
                      dwell: 0.5 + Math.random() * 0.9,
                    })
                  }
                  landed = true
                  break
                }
              }
              else if (Math.random() < 0.38) {
                depositLeaf(s, p)
                landed = true
                break
              }
            }
          }
        }

        if (landed || p.y > height + 24 || p.x < -100 || p.x > width + 100) {
          particles[i] = createParticle(false)
          if (wind > 18 && Math.random() < 0.3) {
            particles[i].x = -12
            particles[i].y = Math.random() * height * 0.7
          }
        }
      }

      // 更新卡片冰冻生长与雨珠滑落
      for (const { s } of visibleSurfaces) {
        if (enableFrost) {
          let avgH = 0
          for (let i = 0; i < s.cols; i++)
            avgH += s.heights[i]
          avgH /= s.cols
          const snowRatio = Math.min(1, avgH / (s.maxSnow * 0.55))
          const targetFrost = snowRatio > 0.04 ? Math.min(1, snowRatio * 1.12) : 0
          if (s.frostLevel < targetFrost)
            s.frostLevel = Math.min(targetFrost, s.frostLevel + dt * 0.015)
          else
            s.frostLevel = Math.max(targetFrost, s.frostLevel - dt * 0.05)

          for (const ic of s.icicles) {
            const col = Math.min(s.cols - 1, Math.max(0, Math.round(ic.rx * (s.cols - 1))))
            const localRatio = Math.min(1, s.heights[col] / (s.maxSnow * 0.6))
            const targetGrowth = s.frostLevel > 0.25 && localRatio > 0.22 ? Math.min(1, (localRatio - 0.14) * 1.15) : 0
            if (ic.growth < targetGrowth)
              ic.growth = Math.min(targetGrowth, ic.growth + dt * 0.018)
            else
              ic.growth = Math.max(targetGrowth, ic.growth - dt * 0.06)
          }
        }

        if (kind === 'rain' || kind === 'sleet') {
          const maxDropY = Math.min(44, s.height * 0.42)
          for (let i = s.droplets.length - 1; i >= 0; i--) {
            const d = s.droplets[i]
            if (d.dwell > 0) {
              d.dwell -= dt
              d.r = Math.min(2.6, d.r + dt * 0.3)
            }
            else {
              d.vy += 42 * dt
              d.y += d.vy * dt
              if (d.y > maxDropY)
                s.droplets.splice(i, 1)
            }
          }
        }
      }

      for (let i = disturbed.length - 1; i >= 0; i--) {
        const dp = disturbed[i]
        const grav = dp.kind === 'ice' ? 280 : dp.kind === 'splash' ? 320 : 120
        dp.vy += grav * dt
        dp.vx += wind * (dp.kind === 'ice' || dp.kind === 'splash' ? 0.12 : 0.35) * dt
        dp.x += dp.vx * dt
        dp.y += dp.vy * dt
        if (dp.vRot)
          dp.rot += dp.vRot * dt
        dp.life -= dt * (dp.kind === 'splash' ? 1.9 : dp.kind === 'ice' ? 1.35 : 1.15)
        if (dp.life <= 0)
          disturbed.splice(i, 1)
      }
    }

    const render = (scrollY: number, nowMs: number) => {
      const isDarkNow = isDarkRef.current
      ctx.clearRect(0, 0, width, height)

      // 雷雨远景微光
      if (lightningAlpha > 0.002) {
        ctx.fillStyle = isDarkNow
          ? `rgba(195, 224, 255, ${lightningAlpha.toFixed(3)})`
          : `rgba(225, 240, 255, ${(lightningAlpha * 0.85).toFixed(3)})`
        ctx.fillRect(0, 0, width, height)
      }

      // 1. 卡片表面堆叠层（仅画视口内卡片）
      if (accumulation) {
        const glintClock = nowMs * 0.0018
        for (const s of surfaces.values()) {
          if (s.clippedByContainer)
            continue
          const viewTop = getSurfaceViewTop(s, scrollY)
          if (viewTop > height + 36 || viewTop + s.height < -36)
            continue

          // 1a. 卡片顶部往下冰冻霜层 + 枝状冰晶
          if (enableFrost && s.frostLevel >= 0.03) {
            const f = s.frostLevel
            const maxDepth = Math.min(s.height * 0.4, 40 * (0.35 + 0.65 * f))
            ctx.save()
            traceRoundedRect(ctx, s.left, viewTop, s.width, s.height, s.radius)
            ctx.clip()

            const frostGrad = ctx.createLinearGradient(0, viewTop, 0, viewTop + maxDepth)
            if (isDarkNow) {
              frostGrad.addColorStop(0, `rgba(186, 232, 255, ${(0.24 * f).toFixed(3)})`)
              frostGrad.addColorStop(0.45, `rgba(138, 206, 250, ${(0.11 * f).toFixed(3)})`)
              frostGrad.addColorStop(1, 'rgba(120, 195, 245, 0)')
            }
            else {
              frostGrad.addColorStop(0, `rgba(165, 216, 248, ${(0.38 * f).toFixed(3)})`)
              frostGrad.addColorStop(0.42, `rgba(205, 234, 252, ${(0.18 * f).toFixed(3)})`)
              frostGrad.addColorStop(1, 'rgba(224, 242, 254, 0)')
            }
            ctx.fillStyle = frostGrad
            ctx.beginPath()
            ctx.moveTo(s.left, viewTop)
            ctx.lineTo(s.left + s.width, viewTop)
            ctx.lineTo(s.left + s.width, viewTop + maxDepth * 1.1)
            ctx.quadraticCurveTo(
              s.left + s.width * 0.5,
              viewTop + maxDepth * 0.48,
              s.left,
              viewTop + maxDepth * 1.1,
            )
            ctx.closePath()
            ctx.fill()

            // 左右上角窗霜加强
            const cornerR = Math.min(s.width * 0.26, 66) * (0.45 + 0.55 * f)
            const cTop = isDarkNow
              ? `rgba(215, 242, 255, ${(0.2 * f).toFixed(3)})`
              : `rgba(147, 205, 242, ${(0.32 * f).toFixed(3)})`
            const leftCorner = ctx.createRadialGradient(s.left + 4, viewTop + 4, 2, s.left + 4, viewTop + 4, cornerR)
            leftCorner.addColorStop(0, cTop)
            leftCorner.addColorStop(1, 'rgba(180, 225, 255, 0)')
            ctx.fillStyle = leftCorner
            ctx.fillRect(s.left, viewTop, cornerR, cornerR)

            const rightCorner = ctx.createRadialGradient(s.left + s.width - 4, viewTop + 4, 2, s.left + s.width - 4, viewTop + 4, cornerR)
            rightCorner.addColorStop(0, cTop)
            rightCorner.addColorStop(1, 'rgba(180, 225, 255, 0)')
            ctx.fillStyle = rightCorner
            ctx.fillRect(s.left + s.width - cornerR, viewTop, cornerR, cornerR)

            // 枝状霜花（移动端跳过细微枝杈进一步省电）
            if (!isCompactViewport) {
              for (const c of s.crystals) {
                if (f <= c.threshold)
                  continue
                const localAlpha = Math.min(1, (f - c.threshold) / 0.45)
                drawFrostCrystal(
                  ctx,
                  s.left + c.rx * s.width,
                  viewTop + c.yOff,
                  c.size * (0.55 + 0.45 * localAlpha),
                  c.angle,
                  c.branches,
                  isDarkNow,
                  localAlpha,
                )
              }
            }

            // 顶沿冰壳反光描边
            ctx.strokeStyle = isDarkNow
              ? `rgba(210, 242, 255, ${(0.38 * f).toFixed(3)})`
              : `rgba(120, 186, 232, ${(0.5 * f).toFixed(3)})`
            ctx.lineWidth = 1.3
            ctx.beginPath()
            ctx.moveTo(s.left + 1, viewTop + s.radius + 9 * f)
            ctx.arcTo(s.left + 1, viewTop + 1, s.left + s.radius, viewTop + 1, s.radius)
            ctx.lineTo(s.left + s.width - s.radius, viewTop + 1)
            ctx.arcTo(s.left + s.width - 1, viewTop + 1, s.left + s.width - 1, viewTop + s.radius + 9 * f, s.radius)
            ctx.stroke()
            ctx.restore()
          }

          // 1b. 垂挂玻璃冰棱
          if (enableFrost && s.frostLevel >= 0.2) {
            const startX = s.left + s.radius
            const topY = viewTop + 1
            for (const ic of s.icicles) {
              const len = ic.maxLen * ic.growth
              if (len < 2.2)
                continue
              const x = startX + ic.rx * s.usableW
              const halfW = ic.baseW * 0.5 * (0.65 + 0.35 * ic.growth)
              const tipX = x + ic.skew

              ctx.beginPath()
              ctx.moveTo(x - halfW, topY)
              ctx.quadraticCurveTo(x - halfW * 0.45, topY + len * 0.52, tipX, topY + len)
              ctx.quadraticCurveTo(x + halfW * 0.45, topY + len * 0.52, x + halfW, topY)
              ctx.closePath()

              const grad = ctx.createLinearGradient(x, topY, tipX, topY + len)
              if (isDarkNow) {
                grad.addColorStop(0, 'rgba(232, 248, 255, 0.9)')
                grad.addColorStop(0.55, 'rgba(165, 224, 255, 0.7)')
                grad.addColorStop(1, 'rgba(120, 200, 250, 0.3)')
              }
              else {
                grad.addColorStop(0, 'rgba(244, 251, 255, 0.94)')
                grad.addColorStop(0.5, 'rgba(182, 224, 248, 0.84)')
                grad.addColorStop(1, 'rgba(130, 192, 232, 0.5)')
              }
              ctx.fillStyle = grad
              ctx.fill()

              ctx.strokeStyle = isDarkNow ? 'rgba(220, 245, 255, 0.48)' : 'rgba(125, 185, 226, 0.62)'
              ctx.lineWidth = 0.65
              ctx.stroke()

              ctx.beginPath()
              ctx.moveTo(x - halfW * 0.35, topY + 1.5)
              ctx.lineTo(tipX - halfW * 0.08, topY + len * 0.72)
              ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
              ctx.lineWidth = 0.85
              ctx.stroke()

              const glint = Math.sin(glintClock + ic.phase)
              if (glint > 0.94 && len > 9) {
                const ga = (glint - 0.94) / 0.06
                ctx.fillStyle = `rgba(255, 255, 255, ${(0.8 * ga).toFixed(2)})`
                ctx.beginPath()
                ctx.arc(tipX, topY + len * 0.78, 1.3, 0, Math.PI * 2)
                ctx.fill()
              }
            }
          }

          // 1c. 卡片顶边湿润水膜 + 滑落水珠（雨 / 雨夹雪）
          if ((kind === 'rain' || kind === 'sleet') && (s.wetness >= 0.04 || s.droplets.length > 0)) {
            ctx.save()
            traceRoundedRect(ctx, s.left, viewTop, s.width, s.height, s.radius)
            ctx.clip()

            if (s.wetness >= 0.04) {
              const w = s.wetness
              const sheenH = 13 * w
              const grad = ctx.createLinearGradient(0, viewTop, 0, viewTop + sheenH)
              grad.addColorStop(0, isDarkNow ? `rgba(147, 197, 253, ${(0.2 * w).toFixed(3)})` : `rgba(125, 180, 235, ${(0.24 * w).toFixed(3)})`)
              grad.addColorStop(1, 'rgba(147, 197, 253, 0)')
              ctx.fillStyle = grad
              ctx.fillRect(s.left, viewTop, s.width, sheenH)

              ctx.strokeStyle = isDarkNow
                ? `rgba(186, 230, 253, ${(0.4 * w).toFixed(3)})`
                : `rgba(96, 165, 224, ${(0.42 * w).toFixed(3)})`
              ctx.lineWidth = 1.15
              ctx.beginPath()
              ctx.moveTo(s.left + s.radius, viewTop + 0.8)
              ctx.lineTo(s.left + s.width - s.radius, viewTop + 0.8)
              ctx.stroke()
            }

            const maxDropY = Math.min(44, s.height * 0.42)
            for (const d of s.droplets) {
              const dx = s.left + s.radius + d.rx * s.usableW
              const dy = viewTop + d.y
              const fade = Math.max(0, 1 - d.y / maxDropY)

              if (d.y > 4) {
                const trailGrad = ctx.createLinearGradient(dx, viewTop, dx, dy)
                trailGrad.addColorStop(0, 'rgba(147, 197, 253, 0)')
                trailGrad.addColorStop(1, isDarkNow ? `rgba(186, 230, 253, ${(0.26 * fade).toFixed(3)})` : `rgba(100, 165, 225, ${(0.26 * fade).toFixed(3)})`)
                ctx.strokeStyle = trailGrad
                ctx.lineWidth = d.r * 0.72
                ctx.beginPath()
                ctx.moveTo(dx, Math.max(viewTop, dy - 14))
                ctx.lineTo(dx, dy)
                ctx.stroke()
              }

              ctx.beginPath()
              ctx.ellipse(dx, dy, d.r * 0.85, d.r * 1.15, 0, 0, Math.PI * 2)
              ctx.fillStyle = isDarkNow ? `rgba(205, 235, 255, ${(0.6 * fade).toFixed(3)})` : `rgba(120, 182, 236, ${(0.5 * fade).toFixed(3)})`
              ctx.fill()
              ctx.fillStyle = `rgba(255, 255, 255, ${(0.82 * fade).toFixed(3)})`
              ctx.beginPath()
              ctx.arc(dx - d.r * 0.25, dy - d.r * 0.3, d.r * 0.3, 0, Math.PI * 2)
              ctx.fill()
            }
            ctx.restore()
          }

          // 1d. 卡片顶边积雪（雪 / 雨夹雪）
          if (kind === 'snow' || kind === 'sleet') {
            const h = s.heights
            let maxH = 0
            for (let i = 0; i < s.cols; i++) {
              if (h[i] > maxH)
                maxH = h[i]
            }
            if (maxH >= 0.35) {
              const startX = s.left + s.radius
              const baseY = viewTop + 1.4
              ctx.beginPath()
              ctx.moveTo(startX, baseY)
              for (let i = 0; i < s.cols; i++) {
                const x = startX + i * s.step
                const y = baseY - h[i]
                if (i === 0) {
                  ctx.lineTo(x, y)
                }
                else {
                  const prevX = startX + (i - 1) * s.step
                  const prevY = baseY - h[i - 1]
                  ctx.quadraticCurveTo(prevX, prevY, (prevX + x) * 0.5, (prevY + y) * 0.5)
                }
              }
              const endX = startX + (s.cols - 1) * s.step
              ctx.lineTo(endX, baseY)
              for (let i = s.cols - 1; i >= 0; i--) {
                const x = startX + i * s.step
                const drip = h[i] > 5 ? Math.min(2.4, (h[i] - 4.5) * 0.2 * (0.6 + 0.4 * Math.sin(i * 0.9))) : 0
                ctx.lineTo(x, baseY + drip)
              }
              ctx.closePath()

              const grad = ctx.createLinearGradient(0, baseY - maxH, 0, baseY + 3)
              if (isDarkNow) {
                grad.addColorStop(0, 'rgba(248, 252, 255, 0.95)')
                grad.addColorStop(0.65, 'rgba(226, 238, 250, 0.9)')
                grad.addColorStop(1, 'rgba(186, 210, 235, 0.84)')
              }
              else {
                grad.addColorStop(0, 'rgba(255, 255, 255, 0.98)')
                grad.addColorStop(0.7, 'rgba(241, 248, 255, 0.96)')
                grad.addColorStop(1, 'rgba(214, 231, 246, 0.92)')
              }
              ctx.fillStyle = grad
              ctx.fill()
              ctx.strokeStyle = isDarkNow ? 'rgba(255, 255, 255, 0.5)' : 'rgba(165, 200, 228, 0.65)'
              ctx.lineWidth = 0.9
              ctx.stroke()
            }
          }

          // 1e. 卡片顶边落叶堆
          if (kind === 'leaves' && s.leaves.length > 0) {
            for (const lf of s.leaves) {
              const x = s.left + s.radius + lf.rx * s.usableW
              const y = viewTop - lf.stackY + 2
              drawLeafShape(ctx, x, y, lf.size, lf.rot, 0.72, lf.color, lf.shape, 0.94)
            }
          }
        }
      }

      // 2. 空中飘落粒子（雪花使用离屏 Sprite 贴图，0 shadowBlur）
      const sprites = spritesRef.current
      for (const p of particles) {
        if (p.ptype === 'snow') {
          const sp = sprites[p.spriteIdx]
          if (sp) {
            ctx.globalAlpha = 0.45 + p.depth * 0.5
            ctx.drawImage(sp, p.x - sp.width * 0.5, p.y - sp.height * 0.5)
          }
        }
        else if (p.ptype === 'rain') {
          const dx = (p.vx / p.vy) * p.len
          ctx.globalAlpha = 1
          ctx.strokeStyle = isDarkNow
            ? `rgba(186, 224, 255, ${(0.2 + p.depth * 0.36).toFixed(3)})`
            : `rgba(82, 138, 195, ${(0.22 + p.depth * 0.32).toFixed(3)})`
          ctx.lineWidth = 0.8 + p.depth * 0.65
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(p.x + dx, p.y + p.len)
          ctx.stroke()
        }
        else {
          drawLeafShape(ctx, p.x, p.y, p.size, p.rot, Math.cos(p.flipPhase), p.color, p.shape, 0.86)
        }
      }
      ctx.globalAlpha = 1

      // 3. 交互飞溅 / 碎冰 / 吹散粒子
      for (const dp of disturbed) {
        const a = Math.max(0, dp.life)
        if (dp.kind === 'snow') {
          const sp = sprites[0]
          if (sp) {
            ctx.globalAlpha = a
            ctx.drawImage(sp, dp.x - sp.width * 0.5, dp.y - sp.height * 0.5)
          }
        }
        else if (dp.kind === 'splash') {
          ctx.globalAlpha = a
          ctx.beginPath()
          ctx.arc(dp.x, dp.y, dp.r, 0, Math.PI * 2)
          ctx.fillStyle = isDarkNow ? 'rgba(196, 232, 255, 0.82)' : 'rgba(92, 156, 218, 0.7)'
          ctx.fill()
        }
        else if (dp.kind === 'ice') {
          ctx.save()
          ctx.translate(dp.x, dp.y)
          ctx.rotate(dp.rot)
          ctx.globalAlpha = a
          ctx.beginPath()
          ctx.moveTo(0, -dp.size)
          ctx.lineTo(dp.size * 0.55, 0)
          ctx.lineTo(0, dp.size)
          ctx.lineTo(-dp.size * 0.55, 0)
          ctx.closePath()
          ctx.fillStyle = isDarkNow ? 'rgba(215, 245, 255, 0.9)' : 'rgba(165, 220, 250, 0.94)'
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)'
          ctx.lineWidth = 0.7
          ctx.fill()
          ctx.stroke()
          ctx.restore()
        }
        else {
          drawLeafShape(ctx, dp.x, dp.y, dp.size, dp.rot, 0.8, dp.color, dp.shape, a)
        }
      }
      ctx.globalAlpha = 1
    }

    const loop = (ts: number) => {
      rafId = window.requestAnimationFrame(loop)
      if (document.hidden) {
        lastTs = 0
        return
      }
      const scrollY = window.scrollY
      const scrolled = scrollY !== lastScrollY || stickyDirty
      // 静止阅读时按 minFrameIntervalMs 节流省电；滚动帧立即放行重绘，避免积雪滞后跳动
      if (!scrolled && lastRenderTs && ts - lastRenderTs < minFrameIntervalMs)
        return
      lastRenderTs = ts
      lastScrollY = scrollY

      if (accumulation && scrolled)
        syncDynamicSurfaces()

      if (!lastTs)
        lastTs = ts
      const dt = Math.min(0.05, (ts - lastTs) / 1000)
      lastTs = ts

      step(dt, scrollY)
      render(scrollY, ts)
    }

    const onResize = () => {
      resizeCanvas()
      if (accumulation)
        scheduleMeasure()
    }
    const onVisibility = () => {
      if (document.hidden)
        lastTs = 0
    }

    resizeCanvas()
    seedParticles()

    const mainEl = accumulation ? document.querySelector('main') : null
    let resizeObserver: ResizeObserver | null = null
    let mutationObserver: MutationObserver | null = null

    if (accumulation) {
      measureSurfaces()
      if (mainEl) {
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(scheduleMeasure)
          resizeObserver.observe(mainEl)
        }
        if (typeof MutationObserver !== 'undefined') {
          mutationObserver = new MutationObserver(scheduleMeasure)
          mutationObserver.observe(mainEl, { childList: true, subtree: true })
        }
        // 入场 .enter-fade-up 动画结束后校正一次卡片 docTop，消除 translateY 残留偏移
        mainEl.addEventListener('animationend', scheduleMeasure, { passive: true })
      }
      window.addEventListener('pointermove', onPointerMove, { passive: true })
    }

    window.addEventListener('resize', onResize, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)

    rafId = window.requestAnimationFrame(loop)

    return () => {
      window.cancelAnimationFrame(rafId)
      if (measureTimer !== undefined)
        window.clearTimeout(measureTimer)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      syncScrollContainerListeners(new Set())
      if (mainEl)
        mainEl.removeEventListener('animationend', scheduleMeasure)
      if (accumulation)
        window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [kind, accumulation, thunderstorm, windLevel, temperature, pathname])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-20 block size-full print:hidden"
    />
  )
}

export default SceneParticlesCanvas

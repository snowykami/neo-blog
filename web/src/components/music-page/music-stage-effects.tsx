'use client'

import type { HdrCanvasPresenter } from '@/lib/hdr-canvas'
import type { RhythmModel } from '@/lib/lyrics/rhythm/model'
import type { StageParticleRhythm } from '@/lib/lyrics/stage-particles'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useMusic, useMusicClockStore } from '@/contexts/music-context'
import { useHdrEnabled } from '@/hooks/use-hdr-highlight'
import { createHdrCanvasPresenter } from '@/lib/hdr-canvas'
import { HDR_BRIGHTNESS } from '@/lib/hdr-color'
import { LYRIC_COLORS } from '@/lib/lyrics/colors'
import { backgroundLevel, particleHeartLevel, particlePulses, particleRawPeriodMs, particleSway, particleTempoScale, periodOf, rhythmContext } from '@/lib/lyrics/rhythm/effects'
import { rhythmModelFor } from '@/lib/lyrics/rhythm/source'
import { getStageSignals } from '@/lib/lyrics/stage-effects'
import { StageParticles } from '@/lib/lyrics/stage-particles'
import { cn } from '@/lib/utils'

// 背景呼吸与染色的最大不透明度
const PULSE_MAX_OPACITY = 0.22
// 副歌爆发更亮
const BURST_MAX_OPACITY = 0.45
const TINT_MAX_OPACITY = 0.38
// 聚光灯：身后暖光与四周压暗的不透明度（柔和版，只压暗一点，不让画面变黑）
const SPOTLIGHT_WARM_OPACITY = 0.22
const SPOTLIGHT_DIM_OPACITY = 0.18
// 跟随节拍的呼吸：比歌词强调的呼吸更轻
const BEAT_MAX_OPACITY = 0.12
// 两帧之间的进度跳变超过它时视为拖动了进度，不补生成这段时间里的拍
const BEAT_SEEK_GAP_MS = 500
// 小窗（contained）：粒子缩小、数量减少，种类不变
const CONTAINED_PARTICLES = { scale: 0.7, maxParticles: 80 }
// HDR 粒子画布（float16 + WebGPU 输出）的分辨率比例：半分辨率、由 CSS 拉伸，像素数降到 1/4；粒子本身柔和，看不出差别
const HDR_PARTICLE_RESOLUTION = 0.5

// 镜头推近的层：data-stage-push 为推近到底时多放大的比例（背景、歌词区与本层，越靠前越大）
const STAGE_PUSH_SELECTOR = '[data-stage-push]'

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined')
    return false
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/** WebKit 内核（含全部 iOS 浏览器与 macOS Safari）：动态缩放文字祖先层会触发 RenderLayerBacking 重光栅化字形纹理 */
function isWebKitEngine(): boolean {
  if (typeof navigator === 'undefined')
    return false
  if (isIOSDevice())
    return true
  const ua = navigator.userAgent
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Android/i.test(ua)
}

function buildTintGradient(hex: string): string {
  return `radial-gradient(ellipse at 65% 45%, ${hex}, transparent 70%)`
}

function subscribeReducedMotion(listener: () => void) {
  const query = window.matchMedia(REDUCED_MOTION_QUERY)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

/**
 * 播放器的全屏特效（叠在动态背景之上、内容之下）：播放器页铺满视口；contained 时铺满最近的定位祖先（悬浮小窗），粒子缩小、数量减少，种类不变。
 * 背景呼吸（唱到 swell / shake 强调时亮起，每段副歌开唱时更强烈地爆发一次）、背景染色（唱到带颜色的强调时泛起该颜色）、粒子场景（歌词标注的 scene）、
 * 聚光灯（唱到全曲最点题的一句时歌词区中央亮起暖光，歌词引擎同时把这一句移到中央放大）。
 * 背景还会跟随节拍轻轻呼吸、离散事件类粒子在拍点成簇出现（节拍预先分析，见 rhythm/；不跟随节拍时背景不呼吸、粒子均匀生成）；
 * 呼吸的颜色取封面主色（--lyric-accent）。播放器页（非 contained）在副歌开唱时还会「镜头推近」：推近程度（0 ~ 1）乘以各层 data-stage-push 的比例后
 * 直接写入这些层的 scale（背景、歌词区与本层，越靠前放大越多，有景深感），见 music-player-page.tsx。
 * 不写成父元素上的 CSS 变量：变量会被整页继承，每帧都要重算整页样式（实测副歌推近期间约 9 ms / 帧）。
 * HDR 高光生效时（只在播放器页），粒子画在不显示的 float16 画布上、亮过 SDR 白，逐帧拷到页面上的 WebGPU canvas 以 HDR 显示（见 lib/hdr-canvas.ts）；
 * 浏览器不支持或 GPU 设备丢失时退回普通 2D canvas。
 * 关闭歌词特效或系统要求减少动态效果时不渲染；逐帧更新直接写 DOM / canvas，不触发 React 渲染。
 * paused 时停在此刻的画面、不再逐帧运行（如顶栏灵动岛的胶囊藏在悬浮播放器后面时），恢复后接着演出
 */
export function MusicStageEffects({
  contained = false,
  paused = false,
  maxParticles,
  onFrame,
}: {
  contained?: boolean
  paused?: boolean
  maxParticles?: number
  onFrame?: (timeMs: number | null, model: RhythmModel | null) => void
}) {
  const { lyrics, isPlaying: playing, buffering, getAudio, showLyricEffects, currentTrack } = useMusic()
  const isPlaying = playing && !buffering
  const clock = useMusicClockStore()
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION_QUERY).matches, () => true)
  const enabled = showLyricEffects && !reducedMotion
  // 不支持 WebGPU 的 HDR 输出或设备丢失后，本次会话退回 2D；iOS WebKit 不支持 extended WebGPU，直接跳过异步探测避免二次挂载
  const [gpuFailed, setGpuFailed] = useState(() => isIOSDevice())
  const hdr = useHdrEnabled() && !contained && !gpuFailed
  const pulseRef = useRef<HTMLDivElement>(null)
  const tintARef = useRef<HTMLDivElement>(null)
  const tintBRef = useRef<HTMLDivElement>(null)
  const spotlightRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // 逐帧循环通过 ref 读取，不随渲染重启
  const stateRef = useRef({ lyrics, isPlaying, trackId: currentTrack?.id ?? null })
  const pausedRef = useRef(paused)
  const onFrameRef = useRef(onFrame)
  // 恢复逐帧循环（由下面的循环在启动时写入）
  const resumeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    onFrameRef.current = onFrame
  }, [onFrame])

  useEffect(() => {
    stateRef.current = { lyrics, isPlaying, trackId: currentTrack?.id ?? null }
    if (!pausedRef.current)
      resumeRef.current?.()
  }, [currentTrack?.id, isPlaying, lyrics])

  useEffect(() => {
    pausedRef.current = paused
    if (!paused)
      resumeRef.current?.()
  }, [paused])

  useEffect(() => {
    const canvas = canvasRef.current
    const pulseEl = pulseRef.current
    const tintAEl = tintARef.current
    const tintBEl = tintBRef.current
    const spotlightEl = spotlightRef.current
    if (!enabled || !canvas || !pulseEl || !tintAEl || !tintBEl || !spotlightEl)
      return
    // HDR：粒子画在不显示的画布上，WebGPU 输出就绪后逐帧拷到页面上的 canvas；就绪前不显示粒子
    const drawCanvas = hdr ? document.createElement('canvas') : canvas
    let presenter: HdrCanvasPresenter | null = null
    const abort = new AbortController()
    const particles = new StageParticles(drawCanvas, {
      ...(contained ? CONTAINED_PARTICLES : {}),
      ...(maxParticles != null ? { maxParticles } : {}),
      ...(hdr ? { hdrGain: HDR_BRIGHTNESS.particles, resolution: HDR_PARTICLE_RESOLUTION } : {}),
    })
    // 粒子画布空闲释放时 HDR 输出一并释放，恢复时重新配置（见 StageParticles.suspended）
    let outputSuspended = false
    const syncOutput = () => {
      if (!presenter || particles.suspended === outputSuspended)
        return
      outputSuspended = particles.suspended
      presenter.setSuspended(outputSuspended)
      if (!outputSuspended)
        presenter.resize(drawCanvas.width, drawCanvas.height)
    }
    if (hdr) {
      void createHdrCanvasPresenter(canvas, () => setGpuFailed(true), abort.signal).then((created) => {
        if (abort.signal.aborted)
          return
        if (!created) {
          setGpuFailed(true)
          return
        }
        presenter = created
        presenter.resize(drawCanvas.width, drawCanvas.height)
      })
    }
    const observer = new ResizeObserver(([entry]) => {
      particles.resize(entry.contentRect.width, entry.contentRect.height)
      if (!outputSuspended)
        presenter?.resize(drawCanvas.width, drawCanvas.height)
    })
    observer.observe(canvas)

    let frame = 0
    let last = performance.now()
    let lastRender = Number.NEGATIVE_INFINITY
    let slowMs = 0
    let stableMs = 0
    let lastTimeMs: number | null = null
    let prevSettledTimeMs: number | null = null
    let wasSettled = false
    let pulseOpacity = ''
    let tintShift = ''
    let curShiftPct = 0
    let wasTintVisible = false
    let activeTintSlot = 0
    const tintSlots = [
      { el: tintAEl, colorKey: '', weight: 0, opacity: '' },
      { el: tintBEl, colorKey: '', weight: 0, opacity: '' },
    ]
    let push = 0
    let spotlight = ''
    const skipTextPush = isWebKitEngine()
    // 镜头推近作用于页面中标了 data-stage-push 的层（小窗不推近，WebKit 下豁免文字层以避免子层字形纹理重光栅化）；每次推近开始时重新查找，推近期间复用
    const pushRoot = contained ? null : rootRef.current?.parentElement ?? null
    let pushTargets: HTMLElement[] = []
    const writePush = (value: number) => {
      if (push === 0) {
        pushTargets = pushRoot
          ? Array.from(pushRoot.querySelectorAll<HTMLElement>(STAGE_PUSH_SELECTOR)).filter(
              el => !(skipTextPush && el.hasAttribute('data-stage-push-text')),
            )
          : []
      }
      push = value
      for (const el of pushTargets)
        el.style.scale = value > 0 ? (1 + value * (Number(el.dataset.stagePush) || 0)).toFixed(4) : ''
    }
    const tick = (now: number) => {
      frame = 0
      if (pausedRef.current || document.hidden)
        return
      // 高刷屏将背景粒子与混色氛围限频至约 60fps（歌词逐帧仍维持原生高刷）
      if (now - lastRender < 11.5) {
        frame = requestAnimationFrame(tick)
        return
      }
      // 持续掉帧时只降低装饰粒子发射量，恢复需稳定数秒，切后台的长间隔不计。
      const elapsed = now - lastRender
      if (stateRef.current.isPlaying && elapsed < 250) {
        slowMs = elapsed > 27 ? slowMs + elapsed : Math.max(0, slowMs - elapsed)
        stableMs = elapsed < 22 ? stableMs + elapsed : 0
        if (slowMs >= 650)
          particles.emissionScale = 0.35
        else if (stableMs >= 4500)
          particles.emissionScale = 1
      }
      else {
        slowMs = stableMs = 0
      }
      lastRender = now
      // 切到后台再回来时不一次推进太久
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const { lyrics, isPlaying, trackId } = stateRef.current
      const time = getAudio()?.currentTime
      const timeMs = time == null ? null : time * 1000
      const model = rhythmModelFor(trackId)
      onFrameRef.current?.(timeMs, model)
      const signals = timeMs == null ? null : getStageSignals(lyrics, timeMs, model)

      // 跟随节拍：背景随拍呼吸；粒子取上一帧到这一帧之间经过的拍（两帧落在同一 audio 硬件时间片时保持节拍上下文为空脉冲，避免退回无节拍均匀撒点或随拍信号闪烁）
      const rhythm = rhythmContext(model)
      const beat = timeMs == null ? 0 : backgroundLevel(rhythm, timeMs)
      const since = lastTimeMs
      const sameAudioTick = timeMs != null && since != null && timeMs === since
      const validBeatStep = timeMs != null && since != null && timeMs > since && timeMs - since <= BEAT_SEEK_GAP_MS
      if (!sameAudioTick)
        lastTimeMs = timeMs
      const particleRhythm: StageParticleRhythm | null = timeMs == null || !rhythm.model
        ? null
        : {
            pulses: (octave) => {
              const pulses = validBeatStep ? particlePulses(rhythm, octave, since, timeMs) : []
              return pulses && { pulses, periodMs: periodOf(rhythm, rhythm.params.particles.octave + octave) }
            },
            heart: particleHeartLevel(rhythm, timeMs),
            breath: beat,
            sway: particleSway(rhythm, timeMs),
            tempoScale: particleTempoScale(rhythm),
            rawPeriodMs: particleRawPeriodMs(rhythm),
            basePeriodMs: rhythm.base,
          }
      const nextPulse = Math.max((signals?.pulse ?? 0) * PULSE_MAX_OPACITY, (signals?.burst ?? 0) * BURST_MAX_OPACITY, beat * BEAT_MAX_OPACITY).toFixed(3)
      if (nextPulse !== pulseOpacity) {
        pulseOpacity = nextPulse
        pulseEl.style.opacity = nextPulse
        pulseEl.style.visibility = Number(nextPulse) > 0 ? '' : 'hidden'
      }
      const phraseTint = signals?.tint ?? null
      const vocal = signals?.vocal ?? null
      const activeTint = phraseTint && (!vocal || phraseTint.strength >= vocal.strength) ? phraseTint : vocal
      const rawTintStrength = activeTint?.strength ?? 0
      const baseTintOpacity = rawTintStrength * TINT_MAX_OPACITY
      const tintVisibleNow = baseTintOpacity >= 0.002

      // 双槽位乒乓交叉淡入淡出：仅在新颜色名首次进入槽位时写一次静态 radial-gradient，
      // 逐帧只改 GPU 合成层 opacity 与 translate，彻底杜绝每帧修改渐变色值触发整屏 500 万像素重光栅化
      if (activeTint && tintSlots[activeTintSlot].colorKey !== activeTint.color) {
        const otherSlot = 1 - activeTintSlot
        if (!wasTintVisible || tintSlots[activeTintSlot].weight < 0.01) {
          tintSlots[activeTintSlot].colorKey = activeTint.color
          tintSlots[activeTintSlot].el.style.background = buildTintGradient(LYRIC_COLORS[activeTint.color])
        }
        else if (tintSlots[otherSlot].colorKey === activeTint.color) {
          activeTintSlot = otherSlot
        }
        else {
          activeTintSlot = otherSlot
          tintSlots[activeTintSlot].colorKey = activeTint.color
          tintSlots[activeTintSlot].weight = 0
          tintSlots[activeTintSlot].el.style.background = buildTintGradient(LYRIC_COLORS[activeTint.color])
        }
      }
      const tintBlend = !wasTintVisible ? 1 : (1 - Math.exp(-dt / 0.28))
      if (tintVisibleNow && tintSlots[activeTintSlot].colorKey) {
        const nextActiveW = tintSlots[activeTintSlot].weight + (1 - tintSlots[activeTintSlot].weight) * tintBlend
        tintSlots[activeTintSlot].weight = nextActiveW > 0.995 ? 1 : nextActiveW
        const nextIdleW = tintSlots[1 - activeTintSlot].weight * (1 - tintBlend)
        tintSlots[1 - activeTintSlot].weight = nextIdleW < 0.005 ? 0 : nextIdleW
      }
      else if (!tintVisibleNow) {
        tintSlots[0].weight = 0
        tintSlots[1].weight = 0
      }

      const targetShiftPct = vocal
        ? (vocal.align === 'left' ? -7 : vocal.align === 'right' ? 7 : 0)
        : (!phraseTint ? 0 : curShiftPct)
      curShiftPct = !wasTintVisible || Math.abs(targetShiftPct - curShiftPct) < 0.02
        ? targetShiftPct
        : curShiftPct + (targetShiftPct - curShiftPct) * tintBlend
      const nextShift = Math.abs(curShiftPct) < 0.02 ? '0 0' : `${curShiftPct.toFixed(2)}% 0`
      if (nextShift !== tintShift) {
        tintShift = nextShift
        tintAEl.style.translate = nextShift
        tintBEl.style.translate = nextShift
      }

      for (const slot of tintSlots) {
        const slotVal = tintVisibleNow ? baseTintOpacity * slot.weight : 0
        const nextOp = slotVal >= 0.002 ? slotVal.toFixed(3) : '0'
        if (nextOp !== slot.opacity) {
          slot.opacity = nextOp
          slot.el.style.opacity = nextOp
          slot.el.style.visibility = slotVal >= 0.002 ? '' : 'hidden'
        }
      }

      const tintSettling = tintVisibleNow && (
        tintSlots[1 - activeTintSlot].weight > 0.005
        || Math.abs(targetShiftPct - curShiftPct) > 0.04
      )
      wasTintVisible = tintVisibleNow
      const nextSpotlight = (signals?.spotlight ?? 0).toFixed(3)
      if (nextSpotlight !== spotlight) {
        spotlight = nextSpotlight
        spotlightEl.style.opacity = nextSpotlight
        spotlightEl.style.visibility = Number(nextSpotlight) > 0 ? '' : 'hidden'
      }
      const nextPush = Math.round((signals?.push ?? 0) * 1000) / 1000
      if (pushRoot && nextPush !== push)
        writePush(nextPush)
      const drew = particles.update(dt, signals?.scene ?? null, isPlaying, particleRhythm)
      syncOutput()
      if (drew)
        presenter?.present(drawCanvas)
      const idleNow = !isPlaying && !drew && !tintSettling
      const shouldSleep = document.hidden || (idleNow && wasSettled && prevSettledTimeMs === timeMs)
      prevSettledTimeMs = timeMs
      wasSettled = idleNow
      if (!shouldSleep && !pausedRef.current)
        frame = requestAnimationFrame(tick)
    }
    const resume = () => {
      if (frame || pausedRef.current || document.hidden)
        return
      wasSettled = false
      lastRender = Number.NEGATIVE_INFINITY
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
    const onVisibility = () => {
      if (document.hidden) {
        if (frame) {
          cancelAnimationFrame(frame)
          frame = 0
        }
      }
      else {
        resume()
      }
    }
    const unsubClock = clock.subscribe(() => resume())
    document.addEventListener('visibilitychange', onVisibility)
    resumeRef.current = resume
    resume()
    return () => {
      resumeRef.current = null
      unsubClock()
      document.removeEventListener('visibilitychange', onVisibility)
      cancelAnimationFrame(frame)
      observer.disconnect()
      particles.clear()
      abort.abort()
      presenter?.dispose()
      pulseEl.style.opacity = '0'
      pulseEl.style.visibility = 'hidden'
      for (const el of [tintAEl, tintBEl]) {
        el.style.opacity = '0'
        el.style.visibility = 'hidden'
        el.style.removeProperty('translate')
      }
      spotlightEl.style.opacity = '0'
      spotlightEl.style.visibility = 'hidden'
      pushTargets.forEach(el => el.style.removeProperty('scale'))
    }
  }, [clock, contained, enabled, getAudio, hdr, maxParticles])

  if (!enabled)
    return null
  const particleCanvas = <canvas key={hdr ? 'hdr' : '2d'} ref={canvasRef} className="absolute inset-0 size-full" />
  return (
    <>
      <div
        ref={rootRef}
        aria-hidden
        data-stage-push={contained ? undefined : 0.08}
        className={cn('pointer-events-none inset-0 overflow-hidden', contained ? 'absolute' : 'fixed will-change-[scale]')}
      >
        {/* 全部氛围层采用纯 GPU source-over 透明度合成（不使用会触发移动端 Tile GPU 帧缓冲回读的 mix-blend-*），且渐变纹理静态缓存不随帧重绘 */}
        <div
          ref={tintARef}
          className="absolute -inset-[16%] opacity-0 will-change-[opacity,translate]"
          style={{ visibility: 'hidden' }}
        />
        <div
          ref={tintBRef}
          className="absolute -inset-[16%] opacity-0 will-change-[opacity,translate]"
          style={{ visibility: 'hidden' }}
        />
        <div
          ref={pulseRef}
          className="absolute inset-0 opacity-0 will-change-[opacity]"
          style={{ background: 'radial-gradient(ellipse at 50% 50%, var(--lyric-accent, #fff), transparent 75%)', visibility: 'hidden' }}
        />
        {/* 聚光灯：歌词区中央一团暖光（播放器页宽屏时歌词在右侧），四周略微压暗 */}
        <div
          ref={spotlightRef}
          className="absolute inset-0 opacity-0 will-change-[opacity] [--spot-x:50%] lg:[--spot-x:62%]"
          style={{ background: `radial-gradient(42% 30% at ${contained ? '50%' : 'var(--spot-x)'} 50%, rgb(255 236 200 / ${SPOTLIGHT_WARM_OPACITY}), transparent 70%), radial-gradient(75% 60% at 50% 50%, transparent 40%, rgb(0 0 0 / ${SPOTLIGHT_DIM_OPACITY}) 100%)`, visibility: 'hidden' }}
        />
        {contained && particleCanvas}
      </div>
      {/* 全屏播放器页（!contained）将粒子画布单独置于 z-[15]，盖过 z-10 的封面/MV 视频层，同时保持氛围染色与暗角在视频后方、歌词与控件在 z-20 前景 */}
      {!contained && (
        <div
          aria-hidden
          data-stage-push={0.08}
          className="pointer-events-none fixed inset-0 z-[15] overflow-hidden will-change-[scale]"
        >
          {particleCanvas}
        </div>
      )}
    </>
  )
}

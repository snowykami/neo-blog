import type { DebrisMeasured } from './lyric-debris'
import type { LyricMarqueeKnot, LyricMarqueeWordBox } from './marquee'
import type { RhythmModel } from './rhythm/model'
import type { RubyMetrics } from './ruby-layout'
import type { StripLine, StripSlot } from './strip-slots'
import type { TimelineItem, TimelineState } from './timeline'
import type { LyricAgent, LyricEmphasis, LyricLine, LyricRomanWord, LyricRuby, LyricWord, ResolvedLyrics } from './types'
import { HDR_BRIGHTNESS, hdrColorUrl, hdrShimmerUrl, shimmerPosition } from '@/lib/hdr-color'
import { LYRIC_COLORS, MOOD_GLOW, resolveAgentHex } from './colors'
import {
  LYRIC_ALIGN_POSITION,
  LYRIC_ANIMATION_HEADSTART_MS,
  LYRIC_BG_COLLAPSED_SCALE,
  LYRIC_BG_EXPAND_SPRING,
  LYRIC_BLUR_MAX_PX,
  LYRIC_BLUR_NARROW_FACTOR,
  LYRIC_BLUR_PAST_PX,
  LYRIC_DETAIL_FRAME_MS,
  LYRIC_EMPHASIS_MIN_MS,
  LYRIC_FEATHER_EM,
  LYRIC_FOOTER_ALPHA,
  LYRIC_FOOTER_FOCUSED_ALPHA,
  LYRIC_INACTIVE_ALPHA,
  LYRIC_INACTIVE_ALPHA_LINE_TIMED,
  LYRIC_INERTIA_DECAY_PER_S,
  LYRIC_MAX_FRAME_S,
  LYRIC_OVERSCAN_PX,
  LYRIC_PRESS_SCALE,
  LYRIC_SCROLL_INACTIVE_ALPHA,
  LYRIC_SCROLL_INACTIVE_ALPHA_LINE_TIMED,
  LYRIC_SEEK_THRESHOLD_MS,
  LYRIC_STAGGER_DECAY,
  LYRIC_USER_SCROLL_HOLD_MS,
  LYRIC_WORD_FLOAT_EM,
  resolveMotionSprings,
} from './config'
import { swellCurve } from './easing'
import { interludeDots } from './interlude'
import { getBackgroundOwnerMap, getLyricLineAlign } from './line-utils'
import { LyricDebris } from './lyric-debris'
import { evaluateMarqueeKnots, getLyricMarqueeOffset, getWordMarqueeKnots } from './marquee'
import { PACE } from './pace'
import { dissolveFadeMs, envelopeScale, glowLevel, heartbeatLevel, nearestFixedPace, rhythmContext, shakeCarrierMs, shakeLevel, shimmerCenter, swellAccent, waveLevels } from './rhythm/effects'
import { placeRuby, romanJoins, rubyGroups, rubyText } from './ruby-layout'
import { Spring } from './spring'
import { spotlightAt } from './stage-effects'
import { placeStripLines } from './strip-slots'
import { buildTimeline, getTimelineState, getWordProgress, mainLineStepIntervalMs } from './timeline'
import { EMPTY_LYRICS } from './types'
import { holdVibrato, vibratoWave } from './vibrato'
import { dissolveState, shatterState } from './word-effects'

export interface LyricPlayerOptions {
  // 当前播放进度（秒），每帧读取；没有音频时返回 null
  getTime: () => number | null
  isPlaying: () => boolean
  // 点击某一行：跳转到该行（毫秒）
  onSeek: (timeMs: number) => void
  // 紧凑模式（悬浮播放器）：字号、间距更小（见 lyric-player.css），间奏更矮、模糊更轻，焦点更靠近中间
  compact?: boolean
  // 单行条（导航栏标题、文章内单曲卡收起时）：容器只有一行高，每个条目铺满容器（字号跟随容器），一次只显示一行；
  // 行不换行，超出宽度时跟随演唱位置横向滚动（见 marquee.ts 的 getLyricMarqueeOffset）。
  // 对唱行右对齐；容器足够高时，背景和声或与焦点句同时在唱的另一句放在下层，两位歌手同时唱三句及以上时分成四格（见 strip-slots.ts、STRIP_TIER_*）。
  // 不显示翻译与音译，没有聚光灯，不响应点击与滚动
  strip?: boolean
  // 这首歌的节拍模型，每帧读取；分析完成前或不可用时返回 null，动效回退到固定快慢（见 rhythm/effects.ts）
  getRhythm?: () => RhythmModel | null
}

export interface LyricPlayerDisplay {
  showTranslation: boolean
  showRomanization: boolean
  footerText: string
  // 无名合唱胶囊的兜底文案（多语言「合唱」 / Together）
  togetherLabel?: string
  // 强调特效（放大、辉光、波浪）；减少动态效果时始终关闭
  effects: boolean
  // HDR 高光：正在唱的字亮过 SDR 白（只在深色界面、屏幕支持 HDR 时开启，见 lib/hdr-color.ts）
  hdr: boolean
}

interface WordView {
  word: LyricWord
  el: HTMLElement
  width: number
  // 强调词四周留出的内边距（px）：放大的字与辉光不被擦除遮罩裁掉
  pad: number
  // 仅主文音节允许普通词上浮；振假名与逐字音译行只擦除不上浮（同 StarryPlayer liftsSyllables 规则）
  lifts: boolean
  // 是否已拆分为 .lyric-char 单字节点（即携带 .lyric-word--emphasis）
  split: boolean
  // 是否携带非零强度的强调动效（开启歌词特效时由 .lyric-char 自行上浮，不再叠加外层词上浮）
  emphasized: boolean
  mask: string
  maskPos: string
  // 高亮行中还没唱到的词：整体压暗（见 paintWords）
  opacity: string
  transform: string
}

/** 注音单元（底字上方可选振假名、下方可选逐字音译）：排版见 layoutRubyUnits 与 ruby-layout.ts 的 placeRuby */
interface RubyUnitView {
  joined: boolean
  el: HTMLElement
  wordIndex: number
  furigana: HTMLElement | null
  furiganaParts: { el: HTMLElement, text: string }[]
  ruby: HTMLElement | null
  word: HTMLElement
  wordText: string
  // 音译各段的元素与显示的文字（一个字有多个音拍时为多段）
  parts: { el: HTMLElement, text: string }[]
}

interface CharView {
  el: HTMLElement
  transform: string
  shadow: string
  color: string
  filter: string
  // 下划线画出的进度（--lyric-line）
  line: string
  // 这个字的演唱时段：所在音节的时间（一个音节有多个字时平分），下划线据此与逐字擦除同步画出
  start: number
  end: number
  // 流光的背景（光带 + 底色，裁剪到字形）与消散的不透明度
  background: string
  bgColor: string
  opacity: string
  // HDR 高光下流光横条的位置（lyric-char--shine 的 --lyric-shine-x，见 lyric-player.css）；不在扫光时为空
  shine: string
  // 消散 / 破碎：已为这个时刻生成过颗粒或碎片（往回拖动进度后重新生成）
  debrisAt: number | null
}

/** 单行条中一行歌词的横向滚动：时间与各词位置（相对滚动容器左边缘，测量时写入）及上次写入的位移与两侧渐隐 */
interface StripMarquee {
  scrollEl: HTMLElement
  main: HTMLElement
  line: LyricLine
  nextStart?: number
  boxes: LyricMarqueeWordBox[]
  // 按当前 containerWidth 缓存的逐字拉紧弦折点，避免逐帧重复构图；重测或宽度变化时失效
  knots: LyricMarqueeKnot[] | null
  knotsWidth: number
  // 行的左右内边距之和；可视宽度按此刻占整行还是半行（四格）计算
  padding: number
  contentWidth: number
  transform: string
  mask: string
}

/** 一组强调的词拆成的单字 */
interface EmphasisView {
  group: LyricEmphasis
  chars: CharView[]
  isRuby?: boolean
  wasHidden?: boolean
}

interface ItemView {
  parked?: DocumentFragment
  item: TimelineItem
  el: HTMLElement
  main: HTMLElement | null
  height: number
  spotFitScale: number | null
  y: Spring
  x: Spring
  rot: Spring
  scale: Spring
  // 间奏展开程度（0 收起，1 展开）
  expand?: Spring
  words: WordView[]
  wordsIdle?: boolean
  paintedPose?: { x: number, y: number, scale: number, rot: number }
  emphasis: EmphasisView[]
  extras: HTMLElement[]
  rubyUnits: RubyUnitView[]
  dots: HTMLElement[]
  // 单行条的横向滚动（只有歌词行有）
  marquee: StripMarquee | null
  // 背景和声所附着的主唱行（条目下标），其余条目为 -1
  owner: number
  // 单行条四格时占半行
  half: boolean
  // 新段落（TTML <div>）首行组在此条目之前留出额外间距
  gapBefore: boolean
  // 非单行条下的背景人声是否处于折叠不可点击态
  collapsed: boolean
  // 上次写入的样式，未变化时不重复写 DOM
  transform: string
  filter: string
  color: string
  opacity: string
  visible: boolean
  willChange: boolean
  // 是否正在唱（lyric-line--active）、是否是聚光灯下的点题句（lyric-line--spot）：HDR 高光据此给字上色，见 lyric-player.css
  active: boolean
  spotlit: boolean
  // HDR 跨行退场：在 HDR_EXIT_MS 内保持静态已解码 HDR 素材不变，通过合成层 opacity 平滑过渡到非激活 SDR 亮度，避免瞬间熄灭与 WebKit 闪烁
  hdrExitStart: number | null
  hdrExitFromSpot: boolean
  hdrExiting: boolean
  // 普通词与强调词上浮退场：脱离激活态后在 220ms 内平滑回落，避免行刚唱完时字瞬间向下跳回基线
  liftExitStart: number | null
  liftExiting: boolean
  mainOpacity: string
  // 多声部胶囊与色条的外层紧贴容器（包裹胶囊、竖条与正文），按需展开上方空间；竖条聚光灯下淡出，胶囊按 1/s 反向缩放
  vocal: HTMLElement | null
  edge: HTMLElement | null
  edgeOpacity: string
  singerPill: HTMLElement | null
  singerTransform: string
  pillHeight: number
  pillExpand?: Spring
  pillVisible: boolean
}

// 字与字的错开比例；演出时长下限见 config.ts 的 LYRIC_EMPHASIS_MIN_MS
const EMPHASIS_STAGGER_RATIO = 1 / 2.5

// focus 单字显影前导提前量（ms，早于扫词前缘开始由虚对焦，在单字唱中即完全清晰并切入 HDR）
const EMPHASIS_FOCUS_LEAD_MS = 180
// 上色的峰值与唱过后保留的比例（高亮行内）
const EMPHASIS_TINT_PEAK = 0.85
const EMPHASIS_TINT_HOLD = 0.6

// HDR 高光的亮度见 lib/hdr-color.ts 的 HDR_BRIGHTNESS
// 聚光灯亮到这个程度时点题句换成更亮的一档（背景素材不能渐变，只能换档）
const HDR_SPOT_THRESHOLD = 0.5
// HDR 跨行切换时的平滑退场时长（ms，与 .lyric-line 的 color 0.4s ease-out 对齐）
const HDR_EXIT_MS = 400
// 流光光带在 HDR 高光下的颜色（同 SDR 下光带的暖白）
const HDR_SHINE_COLOR = '#fffae6'

/**
 * HDR 素材（线性亮度 gain 倍 SDR 白）在扩展 sRGB 合成层中的等效通道值：
 * 跨行退场期间保持已解码的静态 HDR 素材不变（避免逐帧生成 16 位 cICP PNG 触发 WebKit ImageIO 异步解码空帧闪烁），
 * 仅通过合成层 opacity 衰减；退场终点将不透明度压到 targetAlpha / esrgb(gain)，使切换回 SDR 文字的瞬间亮度连续无跳变
 */
function hdrExitEndAlpha(targetAlpha: number, gain: number): number {
  if (gain <= 1)
    return targetAlpha
  return targetAlpha / (1.055 * gain ** (1 / 2.4) - 0.055)
}

/**
 * 强调短语在 HDR 高光下的颜色：开始上色后固定为峰值的上色程度（色板颜色与白色混合，同 color-mix in srgb），不随演出或退场逐帧变化——
 * 每换一次颜色就换一张 16 位 PNG 素材，WebKit 异步解码未完成时透明文字会短暂消失闪烁；上色的起落与退场分别交给辉光与合成层不透明度表现
 */
function hdrTint(tintColor: string | null, tint: number) {
  if (!tintColor || tint <= 0.005)
    return '#fff'
  const t = EMPHASIS_TINT_PEAK
  const hex = /^#([0-9a-f]{6})$/i.exec(tintColor)?.[1]
  if (!hex)
    return tintColor
  return `#${[0, 2, 4].map(i => Math.round(255 * (1 - t) + Number.parseInt(hex.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')}`
}

// 间奏条目展开后的高度：默认 / 紧凑模式
const INTERLUDE_HEIGHT_PX = 56
const INTERLUDE_HEIGHT_COMPACT_PX = 28
// 紧凑模式下焦点条目的对齐位置与模糊系数：歌词区很矮，焦点放在中间附近，模糊减半以免远处的行完全糊掉
const COMPACT_ALIGN_POSITION = 0.4
const COMPACT_BLUR_FACTOR = 0.5
// 紧凑模式下多行同时高亮时的折中对齐参数（与 macOS StageSpringEngine 严格 1:1 对齐）：
// 单行时锚定在 0.40；两行及以上同时开唱时，向活跃行组几何中心折中 0.72，并将视口基准温和下移至 0.47（上下遮罩安全区中心），同时保护首行顶部不越过 0.12 安全线
const COMPACT_MULTI_SYNC_TARGET = 0.47
const COMPACT_MULTI_GROUP_BLEND = 0.72
const COMPACT_MULTI_SPAN_REF_RATIO = 0.45
const COMPACT_MIN_TOP_SAFE_RATIO = 0.12
// 聚光灯（点题句，可以有多句、每次出现都演出，见 stage-effects.ts 的 spotlightAt）：唱到的这一句移到歌词区垂直中央、放大（不超出右侧，见 spotlightFit），
// 暖光由舞台层（MusicStageEffects）在身后打出；其余行向两侧让开、变淡（不透明度降到 SPOTLIGHT_OTHERS_ALPHA）、略微变虚。紧凑模式放大与让开都更小。
// 点题句通常也带着强调短语，整行放大后字的辉光会连成一片显得发虚，因此聚光灯亮起时收敛这一句的字词特效：
// 辉光降到 SPOTLIGHT_EMPHASIS_GLOW、字的放大幅度降到 SPOTLIGHT_EMPHASIS_SCALE（颜色、字体与字形不变）
const SPOTLIGHT_SCALE = 1.25
const SPOTLIGHT_SCALE_COMPACT = 1.1
const SPOTLIGHT_SPREAD_EM = 0.75
const SPOTLIGHT_SPREAD_COMPACT_EM = 0.35
const SPOTLIGHT_OTHERS_ALPHA = 0.24
const SPOTLIGHT_BLUR_PX = 2.5
const SPOTLIGHT_EMPHASIS_GLOW = 0.3
const SPOTLIGHT_EMPHASIS_SCALE = 0.5
// 拖动超过此距离视为滚动，不再触发点击
const DRAG_CLICK_TOLERANCE_PX = 6
// 惯性速度低于此值（px/s）时停止
const INERTIA_MIN_VELOCITY = 20
// TTML <div> 段落之间的额外间距（主字号倍数）
const PARAGRAPH_GAP_EM = 0.45
const PARAGRAPH_GAP_COMPACT_EM = 0.35

/**
 * 聚光灯放大倍数：不超过 max，且放大后文字不超出整行（缩放默认以行首为原点，对唱行以行尾为原点，合唱行以中心为原点）。
 * 直接测量 .lyric-main 整体内容包围盒（自动排除外层 .lyric-singer 胶囊），避免逐文本节点循环调用 getBoundingClientRect 触发多次回流
 */
function spotlightFit(el: HTMLElement, main: HTMLElement | null, max: number): number {
  const box = el.getBoundingClientRect()
  if (box.width <= 0 || el.offsetWidth <= 0)
    return max
  const fromRight = el.classList.contains('lyric-line--duet')
  const centered = el.classList.contains('lyric-line--center')
  const centerX = (box.left + box.right) / 2
  const range = el.ownerDocument.createRange()
  range.selectNodeContents(main ?? el)
  const rect = range.getBoundingClientRect()
  const extent = rect.width > 0
    ? (centered
        ? 2 * Math.max(centerX - rect.left, rect.right - centerX)
        : fromRight
          ? box.right - rect.left
          : rect.right - box.left)
    : 0
  // 留出行尾（合唱行留出两侧）的内边距
  const style = getComputedStyle(el)
  const padRight = (Number.parseFloat(style.paddingRight) || 0) * box.width / el.offsetWidth
  const padLeft = (Number.parseFloat(style.paddingLeft) || 0) * box.width / el.offsetWidth
  const avail = centered ? box.width - padLeft - padRight : fromRight ? box.width - padLeft : box.width - padRight
  return extent > 0 ? Math.max(1, Math.min(max, avail / extent)) : max
}

/** 群组/合唱多色解析：优先取成员色（≥2 位，最多 6 色），否则取曲目前两位独唱色，不足两位时退回群组自身颜色 */
function resolveGroupColors(agent: LyricAgent, agents: Record<string, LyricAgent>, soloAgents: LyricAgent[]): string[] {
  const seenIds = new Set<string>()
  const memberHexes: string[] = []
  for (const id of agent.members ?? []) {
    if (seenIds.has(id))
      continue
    seenIds.add(id)
    const member = agents[id]
    if (member)
      memberHexes.push(resolveAgentHex(member))
  }
  if (memberHexes.length >= 2)
    return memberHexes.slice(0, 6)
  const c1 = soloAgents[0] ? resolveAgentHex(soloAgents[0]) : resolveAgentHex(agent)
  const c2 = soloAgents[1] ? resolveAgentHex(soloAgents[1]) : resolveAgentHex(agent)
  return [c1, c2]
}

/** 将多人合唱的成员颜色构建为边界分明的等分色块竖条背景（硬切 stop，避免红绿互补色过渡混成发灰泥色） */
function buildSegmentedEdgeGradient(colors: string[]): string {
  if (colors.length <= 1)
    return colors[0] ?? '#fff'
  const n = colors.length
  const stops: string[] = []
  for (let i = 0; i < n; i++) {
    const start = Math.round((i / n) * 10000) / 100
    const end = Math.round(((i + 1) / n) * 10000) / 100
    stops.push(`${colors[i]} ${start}%`, `${colors[i]} ${end}%`)
  }
  return `linear-gradient(180deg, ${stops.join(', ')})`
}

/**
 * 构建演唱者胶囊（参考 StarryPlayer）：
 * - 群组/合唱：多圆点 + 群组名 / 成员名拼接 / 本地化合唱文案
 * - 有名独唱：单圆点 + 歌手名
 * - 无名独唱：≤2 位独唱完全省略（零占位文字）；≥3 位独唱仅渲染颜色圆点
 */
function buildSingerPill(
  doc: Document,
  agent: LyricAgent,
  agents: Record<string, LyricAgent>,
  soloAgents: LyricAgent[],
  soloCount: number,
  togetherLabel?: string,
): HTMLElement | null {
  const pill = doc.createElement('span')
  pill.className = 'lyric-singer'
  pill.setAttribute('aria-hidden', 'true')

  if (agent.isGroup) {
    const colors = resolveGroupColors(agent, agents, soloAgents)
    const dots = doc.createElement('span')
    dots.className = 'lyric-singer__dots'
    for (const hex of colors) {
      const dot = doc.createElement('span')
      dot.className = 'lyric-singer__dot'
      dot.style.backgroundColor = hex
      dot.style.setProperty('--dot-color', hex)
      dots.append(dot)
    }
    pill.append(dots)

    let text = agent.name
    let isTogetherFallback = false
    if (!text) {
      const members = agent.members ?? []
      if (members.length >= 2 && members.every(id => Boolean(agents[id]?.name))) {
        text = members.map(id => agents[id]!.name!).join(' · ')
      }
      else {
        text = togetherLabel || 'Together'
        isTogetherFallback = true
      }
    }
    const label = doc.createElement('span')
    label.className = 'lyric-singer__label'
    if (isTogetherFallback)
      label.dataset.together = '1'
    label.textContent = text
    pill.append(label)
    return pill
  }

  const dot = doc.createElement('span')
  dot.className = 'lyric-singer__dot'
  const hex = resolveAgentHex(agent)
  dot.style.backgroundColor = hex
  dot.style.setProperty('--dot-color', hex)

  if (agent.name) {
    const label = doc.createElement('span')
    label.className = 'lyric-singer__label'
    label.textContent = agent.name
    pill.append(dot, label)
    return pill
  }

  if (soloCount <= 2)
    return null

  pill.classList.add('lyric-singer--dot-only')
  pill.append(dot)
  return pill
}

/**
 * 一行歌词的不透明度与模糊（px）：
 * - 焦点行、正在唱的行与鼠标悬停行清晰（0px）
 * - 前后行按距离柔化，邻行保留可读性，不随剩余演唱时间提前解模糊
 * - 聚光灯亮起时（spot 为强度 0 ~ 1，spotted 为点题句本身）其余行变淡、变虚，但正在唱与焦点行保持原样（见 spec 7.2k）
 * - noBlur（减少动态效果、手动滚动）时不模糊；blurFactor 为窄视口与紧凑模式的模糊系数
 */
export function lineAppearance({ active, distance, past = false, hovered = false, spotted, spot, inactiveAlpha, blurFactor, noBlur }: {
  active: boolean
  distance: number
  past?: boolean
  hovered?: boolean
  spotted: boolean
  spot: number
  inactiveAlpha: number
  blurFactor: number
  noBlur: boolean
}): { alpha: number, blur: number } {
  const alpha = active ? 1 : inactiveAlpha
  const clear = active || distance === 0
  // 聚光灯只压低不在唱的其余行
  const dimmed = spot > 0 && !spotted && !clear
  const baseBlur = Math.min(past ? LYRIC_BLUR_PAST_PX : LYRIC_BLUR_MAX_PX, 0.25 + 0.6 * distance)
  return {
    alpha: dimmed ? alpha + (Math.min(alpha, SPOTLIGHT_OTHERS_ALPHA) - alpha) * spot : alpha,
    blur: noBlur || clear || hovered ? 0 : Math.max(baseBlur, dimmed ? SPOTLIGHT_BLUR_PX * spot : 0) * blurFactor,
  }
}

/**
 * 歌词文字颜色：容器上的 --lyric-color（默认白色，播放器页与悬浮播放器为深色界面）按不透明度混合，
 * 文章内的单曲卡跟随站点亮暗主题时设为前景色
 */
function lyricColor(alpha: number) {
  return alpha >= 1 ? 'var(--lyric-color, #fff)' : `color-mix(in srgb, var(--lyric-color, #fff) ${(alpha * 100).toFixed(1)}%, transparent)`
}

// 单行条两侧的渐隐宽度：行的内边距之内开始渐隐
const STRIP_FADE = '1.25em'

// 单行条的上下两层：背景和声或与焦点句同时在唱的另一句（重叠的对唱等）放在下层，两位歌手同时唱三句及以上时分成四格（见 strip-slots.ts）。
// 容器至少这么高才分层（导航栏 36px 可以，单曲卡 20px 不分层）；
// 上层句上移、缩小，下层句下移（按容器高度的比例）；背景和声的字号见 lyric-player.css（0.72em），重叠的主唱句与焦点句同样缩小
const STRIP_TIER_MIN_HEIGHT_PX = 32
const STRIP_TIER_TOP = -0.21
const STRIP_TIER_BOTTOM = 0.24
const STRIP_TIER_SCALE = 0.9

/** 单行条超出宽度的行两侧的渐隐遮罩：滚动到头 / 尾时去掉对应一侧 */
function stripFadeMask(fadeStart: boolean, fadeEnd: boolean) {
  if (!fadeStart && !fadeEnd)
    return ''
  return `linear-gradient(to right, ${fadeStart ? 'transparent' : 'black'}, black ${STRIP_FADE}, black calc(100% - ${STRIP_FADE}), ${fadeEnd ? 'transparent' : 'black'})`
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 按字形（grapheme）拆分，避免把组合字符、表情拆开 */
function splitGraphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl)
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(part => part.segment)
  return Array.from(text)
}

/** 把词首尾的空格换成不换行空格：词为 inline-block，普通空格会被折叠，拉丁文字的单词会粘连 */
let measureContext: CanvasRenderingContext2D | null | undefined

/** 文字按元素的字体排出的宽度（px）：用 canvas 测量，不受行的缩放与字的特效变换影响；trim=false 时保留 white-space:pre 渲染的词间空格 */
function textWidth(cache: Map<string, number>, el: HTMLElement, text: string, trim = true): number | null {
  measureContext ??= el.ownerDocument.createElement('canvas').getContext('2d')
  const sample = trim ? text.trim() : text
  if (!measureContext || !sample)
    return null
  const style = getComputedStyle(el)
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  const key = `${font}\n${sample}`
  const cached = cache.get(key)
  if (cached != null)
    return cached
  measureContext.font = font
  const width = measureContext.measureText(sample).width
  if (cache.size < 2048)
    cache.set(key, width)
  return width
}

// 同一排相邻两段音译的最小间距（音译字号的倍数，兼顾紧凑节奏与防粘连）
const RUBY_GAP_EM = 0.22
const CJK_SYLLABLE_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

function isIntraWordJoin(prevText: string, curText: string): boolean {
  if (!prevText || !curText)
    return false
  // 逐字节点是独立盒子，浏览器无法自动对它们执行行首禁则。
  if (/^[，。！？、：；…）》」』】〕〉”’!?.,:;%)\]]/u.test(curText))
    return true
  if (/\s$/.test(prevText) || /^\s/.test(curText))
    return false
  return !CJK_SYLLABLE_RE.test(prevText) && !CJK_SYLLABLE_RE.test(curText)
}

/**
 * 排版一行的注音单元（上方日文振假名 + 下方逐字音译）：
 * - 先清除上次的外边距再测量宽度；
 * - 振假名比底字宽时，两侧按超出宽度的一半撑开（spec 8.5），并居中于底字上方；
 * - 逐字音译可见时，调用 placeRuby（整段居中 + 左右边界钳制 + 双向借位优先不推正文）；
 * - 若写完 marginLeft 后有单元被挤到下一行（L1 折行缩进），清零新行行首外边距后再重排一轮
 */
function resetRubyUnits(units: RubyUnitView[]) {
  for (const unit of units) {
    unit.el.style.marginLeft = ''
    unit.el.style.marginRight = ''
    if (unit.furigana)
      unit.furigana.style.marginLeft = ''
    if (unit.ruby)
      unit.ruby.style.marginLeft = ''
  }
}

// 第一轮读写按整首批处理，只有确实发生折行的单元才单独复测。
function layoutRubyUnits(widths: Map<string, number>, units: RubyUnitView[], showRomanization: boolean, mainEl?: HTMLElement | null) {
  if (units.length === 0)
    return
  const furiPads = units.map((unit) => {
    if (!unit.furigana || unit.furiganaParts.length === 0)
      return 0
    const charWidth = textWidth(widths, unit.word, unit.wordText) ?? unit.word.offsetWidth
    const furiWidth = unit.furiganaParts.reduce((sum, part) => sum + (textWidth(widths, part.el, part.text) ?? 0), 0)
    const pad = Math.max(0, (furiWidth - charWidth) / 2)
    if (pad > 0) {
      unit.el.style.marginLeft = `${pad.toFixed(1)}px`
      unit.el.style.marginRight = `${pad.toFixed(1)}px`
    }
    unit.furigana.style.marginLeft = `${((charWidth - furiWidth) / 2).toFixed(1)}px`
    return pad
  })
  if (!showRomanization)
    return
  const romanItems = units
    .map((unit, index) => ({ unit, index }))
    .filter((item): item is { unit: RubyUnitView & { ruby: HTMLElement }, index: number } => item.unit.ruby != null && item.unit.parts.length > 0)
  if (romanItems.length === 0)
    return

  const gap = RUBY_GAP_EM * (Number.parseFloat(getComputedStyle(romanItems[0].unit.ruby).fontSize) || 10)
  const contentLeft = mainEl ? mainEl.offsetLeft : undefined
  // 多歌手行下 .lyric-vocal 为 width: fit-content，需按外层 .lyric-line 内容右边界换算到同一坐标系，避免短句末字被误判溢出左拉
  let contentRight: number | undefined
  if (mainEl && mainEl.clientWidth > 0) {
    const offsetParent = mainEl.offsetParent as HTMLElement | null
    const lineEl = offsetParent?.classList.contains('lyric-vocal')
      ? offsetParent.parentElement
      : null
    if (offsetParent && lineEl && lineEl.clientWidth > 0) {
      const padRight = Number.parseFloat(getComputedStyle(lineEl).paddingRight) || 0
      contentRight = lineEl.clientWidth - padRight - offsetParent.offsetLeft
    }
    else {
      contentRight = mainEl.offsetLeft + mainEl.clientWidth
    }
  }

  const readMetrics = (fromIndex: number): RubyMetrics[] => {
    const slice = romanItems.slice(fromIndex)
    const metrics: RubyMetrics[] = slice.map(({ unit }, localIdx) => {
      const k = fromIndex + localIdx
      const firstWidth = textWidth(widths, unit.parts[0].el, unit.parts[0].text, false) ?? 0
      const prevUnit = k > 0 ? romanItems[k - 1].unit : null
      const intraWord = prevUnit != null
        && unit.wordIndex === prevUnit.wordIndex + 1
        && (unit.joined || isIntraWordJoin(prevUnit.wordText, unit.wordText))
      return {
        left: unit.el.offsetLeft,
        top: unit.el.offsetTop,
        charWidth: textWidth(widths, unit.word, unit.wordText) ?? unit.word.offsetWidth,
        firstWidth,
        rubyWidth: unit.parts.reduce((sum, part, i) => sum + (i === 0 ? firstWidth : textWidth(widths, part.el, part.text, false) ?? 0), 0),
        intraWord,
        joined: unit.joined,
        rowLeft: contentLeft,
        maxRight: contentRight,
      }
    })
    return metrics
  }
  const applyMetrics = (metrics: RubyMetrics[], fromIndex: number) => {
    placeRuby(metrics, gap).forEach(({ shift, offset }, localIdx) => {
      const { unit, index } = romanItems[fromIndex + localIdx]
      const totalLeft = furiPads[index] + shift
      unit.el.style.marginLeft = totalLeft > 0 ? `${totalLeft.toFixed(1)}px` : ''
      unit.ruby.style.marginLeft = `${offset.toFixed(1)}px`
    })
  }
  const initial = readMetrics(0)
  return {
    apply: () => applyMetrics(initial, 0),
    verify,
  }

  function verify() {
    // L1 折行有界多轮校验：若某轮写入 marginLeft 后有单元被挤到新行，清除该单元及后续的额外 shift；
    // 若清零后该单元因自身 shift 消失又弹回上一行，则通过给前邻单元补 marginRight 将其无缩进推至新行行首再重排
    let startIndex = 0
    let prevMetrics = initial
    for (let round = 0; round < 4; round++) {
      let firstWrapped = -1
      for (let k = startIndex; k < romanItems.length; k++) {
        if (romanItems[k].unit.el.offsetTop > prevMetrics[k - startIndex].top + 2) {
          firstWrapped = k
          break
        }
      }
      if (firstWrapped < 0)
        break
      const prevTop = prevMetrics[firstWrapped - startIndex].top
      for (let k = firstWrapped; k < romanItems.length; k++) {
        const { unit, index } = romanItems[k]
        unit.el.style.marginLeft = furiPads[index] > 0 ? `${furiPads[index].toFixed(1)}px` : ''
      }
      if (firstWrapped > 0 && romanItems[firstWrapped].unit.el.offsetTop <= prevTop + 2 && contentRight != null) {
        const prevEl = romanItems[firstWrapped - 1].unit.el
        const filler = Math.max(0, contentRight - (prevEl.offsetLeft + prevEl.offsetWidth) + 1)
        const prevPad = furiPads[romanItems[firstWrapped - 1].index]
        prevEl.style.marginRight = `${(prevPad + filler).toFixed(1)}px`
      }
      startIndex = firstWrapped
      prevMetrics = readMetrics(startIndex)
      applyMetrics(prevMetrics, startIndex)
    }
  }
}

function preserveEdgeSpaces(text: string) {
  return text.replace(/^ +| +$/g, match => '\u00A0'.repeat(match.length))
}

const easeOut = (t: number) => 1 - (1 - t) ** 2
const WORD_MASK_SOLID_PX = 1024
const WORD_MASK_WIDTH_PX = 2048
const wordMaskCache = new Map<string, string>()
const SDR_SHIMMER_IMAGE = 'linear-gradient(105deg, transparent 36.67%, rgb(255 250 230 / 0.95) 50%, transparent 63.33%)'

function getStaticWordMask(dimAlpha: number, feather: number): string {
  const key = `${dimAlpha}|${feather.toFixed(1)}`
  let cached = wordMaskCache.get(key)
  if (!cached) {
    cached = `linear-gradient(90deg, #000 0, #000 ${WORD_MASK_SOLID_PX}px, rgb(0 0 0 / ${dimAlpha}) ${(WORD_MASK_SOLID_PX + feather).toFixed(1)}px, rgb(0 0 0 / ${dimAlpha}) 100%)`
    wordMaskCache.set(key, cached)
  }
  return cached
}

/**
 * 歌词引擎（第二期，见 spec 8.2 ~ 8.7、8.12）：直接操作 DOM，逐帧由 requestAnimationFrame 驱动，不经过 React 渲染。
 * - 每个条目（歌词行 / 间奏 / 底栏）绝对定位，位置与缩放各由一个弹簧驱动；焦点变化时阶梯入场
 * - 逐字歌词用带羽化边缘的遮罩从左到右擦除，演唱中的词轻微上浮；行级歌词只做整行高亮
 * - 按距焦点的行距模糊；视口外（含 overscan）的条目隐藏且不更新样式
 * - 滚轮 / 触摸拖动（带惯性）进入手动滚动，冻结焦点，停手一段时间后回到自动对齐
 * - 进度突变（跳转）时瞬移到位；暂停且动画静止时停止逐帧循环，由 wake() 唤醒
 */
/**
 * 是否允许下载歌词的网页字体：读者开了省流量模式，或网络为 2G 及以下时不下载。
 * 3G 不排除：effectiveType 是按近期往返时间估算的，Wi-Fi 下也常被判为 3G；网页字体加载期间文字先用系统字体显示（font-display: swap）
 */
function allowLyricWebFonts() {
  const connection = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { saveData?: boolean, effectiveType?: string } }).connection
  return !connection?.saveData && !['slow-2g', '2g'].includes(connection?.effectiveType ?? '')
}

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
  if (a === b)
    return true
  if (!a || !b || a.length !== b.length)
    return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i])
      return false
  }
  return true
}

function sameSpotlights(a?: readonly number[], b?: readonly number[]): boolean {
  if (a === b)
    return true
  const la = a?.length ?? 0
  const lb = b?.length ?? 0
  if (la !== lb)
    return false
  for (let i = 0; i < la; i++) {
    if (a![i] !== b![i])
      return false
  }
  return true
}

function sameAgentLayout(a?: Record<string, LyricAgent>, b?: Record<string, LyricAgent>): boolean {
  if (a === b)
    return true
  const keysA = a ? Object.keys(a) : []
  const keysB = b ? Object.keys(b) : []
  if (keysA.length !== keysB.length)
    return false
  for (const key of keysA) {
    const va = a![key]
    const vb = b?.[key]
    if (!vb || va.id !== vb.id || Boolean(va.name) !== Boolean(vb.name) || va.color !== vb.color || va.colorHex !== vb.colorHex || Boolean(va.isGroup) !== Boolean(vb.isGroup) || !sameStringArray(va.members, vb.members))
      return false
  }
  return true
}

function sameWordRuby(a?: readonly LyricRuby[], b?: readonly LyricRuby[]): boolean {
  if (a === b)
    return true
  const la = a?.length ?? 0
  const lb = b?.length ?? 0
  if (la !== lb)
    return false
  for (let i = 0; i < la; i++) {
    if (a![i].text !== b![i].text || a![i].start !== b![i].start || a![i].end !== b![i].end)
      return false
  }
  return true
}

function sameWords(a: readonly LyricWord[], b: readonly LyricWord[]): boolean {
  if (a === b)
    return true
  if (a.length !== b.length)
    return false
  for (let i = 0; i < a.length; i++) {
    const wa = a[i]
    const wb = b[i]
    if (wa === wb)
      continue
    if (wa.text !== wb.text || wa.start !== wb.start || wa.end !== wb.end || !sameWordRuby(wa.ruby, wb.ruby))
      return false
  }
  return true
}

function sameEmphasisList(a?: readonly LyricEmphasis[], b?: readonly LyricEmphasis[]): boolean {
  if (a === b)
    return true
  const la = a?.length ?? 0
  const lb = b?.length ?? 0
  if (la !== lb)
    return false
  for (let i = 0; i < la; i++) {
    const ea = a![i]
    const eb = b![i]
    if (ea === eb)
      continue
    if (
      ea.from !== eb.from
      || ea.to !== eb.to
      || ea.start !== eb.start
      || ea.end !== eb.end
      || ea.factor !== eb.factor
      || ea.effect !== eb.effect
      || ea.color !== eb.color
      || ea.font !== eb.font
      || ea.hold?.start !== eb.hold?.start
      || ea.hold?.end !== eb.hold?.end
      || !sameStringArray(ea.styles, eb.styles)
    ) {
      return false
    }
  }
  return true
}

function sameRomanizationWords(a?: readonly LyricRomanWord[], b?: readonly LyricRomanWord[]): boolean {
  if (a === b)
    return true
  const la = a?.length ?? 0
  const lb = b?.length ?? 0
  if (la !== lb)
    return false
  for (let i = 0; i < la; i++) {
    const ra = a![i]
    const rb = b![i]
    if (ra === rb)
      continue
    if (ra.text !== rb.text || ra.start !== rb.start || ra.end !== rb.end || ra.word !== rb.word)
      return false
  }
  return true
}

function isTranslationExtraKind(kind: string | undefined): boolean {
  return kind === 'translation' || kind === 'secondary-translation'
}

/** 把强调的词拆成单字放进 wordEl，非空白的字加入 chars 逐字演出；同时带上该组的字体与字形。timing 为这个音节的演唱时段 */
function fillEmphasisChars(wordEl: HTMLElement, text: string, chars: CharView[], group: LyricEmphasis, timing: { start: number, end: number }) {
  const doc = wordEl.ownerDocument
  wordEl.classList.add('lyric-word--emphasis', `lyric-word--fx-${group.effect}`, ...(group.styles ?? []).map(style => `lyric-word--${style}`))
  if (group.font)
    wordEl.dataset.font = group.font
  const graphemes = splitGraphemes(preserveEdgeSpaces(text))
  const visible = Math.max(1, graphemes.filter(char => char.trim()).length)
  const step = (timing.end - timing.start) / visible
  let k = 0
  for (const char of graphemes) {
    const charEl = doc.createElement('span')
    charEl.className = 'lyric-char'
    charEl.textContent = char
    wordEl.append(charEl)
    if (char.trim()) {
      chars.push({ el: charEl, transform: '', shadow: '', color: '', filter: '', line: '', background: '', bgColor: '', opacity: '', shine: '', debrisAt: null, start: timing.start + step * k, end: timing.start + step * (k + 1) })
      k++
    }
    else {
      charEl.classList.add('lyric-char--space')
    }
  }
}

export class LyricPlayer {
  private lyrics: ResolvedLyrics = EMPTY_LYRICS
  private items: TimelineItem[] = []
  private views: ItemView[] = []
  private display: LyricPlayerDisplay = { showTranslation: true, showRomanization: true, footerText: '', effects: true, hdr: false }
  private state: TimelineState = { active: [], focus: 0, interlude: null }
  private activeLines = new Set<number>()
  // 聚光灯：点题句的行号到条目的映射、此刻演出的条目（没有时为 -1）、当前强度与放大倍数上限（开始亮起时按文字宽度测量）
  private spotViews = new Map<number, number>()
  private spotView = -1
  private spot = 0
  // HDR 高光下按点题句亮度显示的条目（没有时为 -1）：聚光灯亮过一半时的那一句；单行条不演出聚光灯，只按聚光灯的时段换亮度
  private hdrSpotView = -1
  private spotScale: number | null = null
  // 行号到条目的映射；单行条此刻分层（或分成四格）显示的条目与位置，焦点句单独在唱时为空
  private lineViews = new Map<number, number>()
  private stripSlots = new Map<number, StripSlot>()

  private containerWidth = 0
  private containerHeight = 0
  private narrow = false
  private fontSize = 16
  // 只缓存同一首歌同一字体的字宽。折行、可用宽度与注音避让仍按当前布局计算。
  private textWidths = new Map<string, number>()
  private wordMotion: ReturnType<typeof resolveMotionSprings> | null = null
  private layoutDirty = true
  private heightsDirty = false
  private teleport = true
  private reducedMotion = prefersReducedMotion()

  private rafId = 0
  private lastFrame = 0
  // 暂停期间不跑逐帧循环（见 setPaused）
  private paused = false
  // 上一次重绘逐字效果的时间（见 LYRIC_DETAIL_FRAME_MS）
  private lastDetail = Number.NEGATIVE_INFINITY
  private lastTimeMs: number | null = null
  private currentStepIntervalMs: number | null = null
  // 最近一次跳转（拖动进度、打开页面、换歌）的落点：消散特效在它之前就该消散的字直接显示
  private seekAt = Number.NEGATIVE_INFINITY
  // 这一帧的节拍模型（见 LyricPlayerOptions.getRhythm）
  private rhythm: RhythmModel | null = null

  // 手动滚动：offset 为手动设定的滚动位置；touching 为正在拖动
  private manual: { offset: number, velocity: number, until: number, touching: boolean } | null = null
  private drag: { pointerId: number, lastY: number, lastAt: number, moved: number } | null = null
  private suppressClick = false
  // 鼠标悬停与指针按压中的条目下标（没有为 -1）
  private hoveredView = -1
  private pressedView = -1

  private resizeObserver: ResizeObserver | null = null
  // 消散特效的颗粒层（第一次有字消散时才创建 canvas）
  private readonly debris: LyricDebris
  private readonly listeners: [string, EventListener, AddEventListenerOptions?][]

  // 间奏展开后的高度；单行条为容器高度，测量时写入
  private interludeHeight: number
  private readonly alignPosition: number

  constructor(private readonly container: HTMLElement, private readonly options: LyricPlayerOptions) {
    container.classList.add('lyric-player')
    // 省流量模式或慢速网络时不下载歌词的网页字体（见 lyric-player.css）
    if (!allowLyricWebFonts())
      container.classList.add('lyric-player--no-webfonts')
    if (options.compact)
      container.classList.add('lyric-player--compact')
    if (options.strip)
      container.classList.add('lyric-player--strip')
    this.debris = new LyricDebris(container)
    this.interludeHeight = options.compact ? INTERLUDE_HEIGHT_COMPACT_PX : INTERLUDE_HEIGHT_PX
    // 单行条：焦点条目与容器重合
    this.alignPosition = options.strip ? 0.5 : options.compact ? COMPACT_ALIGN_POSITION : LYRIC_ALIGN_POSITION
    // 单行条不响应滚动与点击（导航栏标题本身是链接）
    this.listeners = options.strip
      ? []
      : [
          ['wheel', this.onWheel as EventListener, { passive: false }],
          ['pointerdown', this.onPointerDown as EventListener],
          ['pointermove', this.onPointerMove as EventListener],
          ['pointerup', this.onPointerUp as EventListener],
          ['pointercancel', this.onPointerUp as EventListener],
          ['pointerleave', this.onPointerLeave as EventListener],
          ['click', this.onClick as EventListener, { capture: true }],
        ]
    this.listeners.forEach(([type, listener, opts]) => container.addEventListener(type, listener, opts))
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.layoutDirty = true
        this.teleport = true
        this.wake()
      })
      this.resizeObserver.observe(container)
    }
    // 网页字体加载完成后字宽与行高会变，重新测量（含注音单元的对齐）
    container.ownerDocument.fonts?.addEventListener('loadingdone', this.onFontsLoaded)
  }

  private onFontsLoaded = () => {
    this.textWidths.clear()
    this.layoutDirty = true
    this.wake()
  }

  dispose() {
    cancelAnimationFrame(this.rafId)
    this.rafId = 0
    this.resizeObserver?.disconnect()
    this.container.ownerDocument.fonts?.removeEventListener('loadingdone', this.onFontsLoaded)
    this.listeners.forEach(([type, listener, opts]) => this.container.removeEventListener(type, listener, opts))
    // 只移除引擎自己创建的节点，不碰容器里可能由其他代码（如 React）管理的内容
    this.views.forEach(view => view.el.remove())
    this.views = []
    this.debris.dispose()
    this.container.classList.remove('lyric-player', 'lyric-player--compact', 'lyric-player--strip', 'lyric-player--no-roman', 'lyric-player--no-webfonts', 'lyric-player--hdr', 'lyric-player--multi-vocal')
    this.container.style.removeProperty('--lyric-hdr')
    this.container.style.removeProperty('--lyric-hdr-spot')
    delete this.container.dataset.lyricFont
  }

  setLyrics(lyrics: ResolvedLyrics) {
    if (lyrics === this.lyrics)
      return
    if (this.lyrics.motion !== lyrics.motion)
      this.wordMotion = lyrics.motion ? resolveMotionSprings(lyrics.motion) : null
    if (this.canPatchSecondaryLyrics(this.lyrics, lyrics)) {
      this.patchSecondaryLyrics(lyrics)
      return
    }
    this.textWidths.clear()
    this.lyrics = lyrics
    // 全曲字体（来自歌词标注），字体栈见 lyric-player.css
    if (lyrics.font)
      this.container.dataset.lyricFont = lyrics.font
    else
      delete this.container.dataset.lyricFont
    const multiVocal = Boolean(lyrics.agents && Object.keys(lyrics.agents).length > 0) || lyrics.lines.some(line => getLyricLineAlign(line) !== 'left')
    this.container.classList.toggle('lyric-player--multi-vocal', multiVocal)
    this.items = buildTimeline(lyrics.lines)
    this.debris.clear()
    this.manual = null
    this.hoveredView = -1
    this.pressedView = -1
    this.lastTimeMs = null
    this.currentStepIntervalMs = null
    this.build()
  }

  /**
   * 当仅流式译文 / 音译 / 逐字音译更新、主歌词时间轴与词元完全一致时，走原地增量修补，
   * 保留既有 .lyric-item DOM 与弹簧位置（不触发 build 与 teleport 瞬移）。
   */
  private canPatchSecondaryLyrics(prev: ResolvedLyrics, next: ResolvedLyrics): boolean {
    if (this.views.length === 0)
      return false
    if (
      prev.lang !== next.lang
      || prev.source !== next.source
      || prev.wordTimed !== next.wordTimed
      || prev.instrumental !== next.instrumental
      || prev.font !== next.font
      || prev.lines.length !== next.lines.length
      || !sameSpotlights(prev.spotlights, next.spotlights)
      || !sameAgentLayout(prev.agents, next.agents)
    ) {
      return false
    }
    for (let i = 0; i < prev.lines.length; i++) {
      const a = prev.lines[i]
      const b = next.lines[i]
      if (a === b)
        continue
      if (
        a.start !== b.start
        || a.end !== b.end
        || a.isBackground !== b.isBackground
        || a.isDuet !== b.isDuet
        || a.align !== b.align
        || a.agent !== b.agent
        || a.paragraphStart !== b.paragraphStart
        || a.mood !== b.mood
        || !sameEmphasisList(a.emphasis, b.emphasis)
        || !sameWords(a.words, b.words)
      ) {
        return false
      }
    }
    return true
  }

  private patchSecondaryLyrics(next: ResolvedLyrics) {
    const prev = this.lyrics
    this.lyrics = next
    if (prev.motion !== next.motion) {
      this.syncMotionSprings()
      this.wake()
    }
    const doc = this.container.ownerDocument
    let changed = false

    for (const view of this.views) {
      if (view.item.kind !== 'line')
        continue
      const prevLine = prev.lines[view.item.line]
      const nextLine = next.lines[view.item.line]
      if (view.marquee)
        view.marquee.line = nextLine
      // 切换译名只修改现有标签，避免重建整首歌的逐字节点。
      if (prev.agents !== next.agents && nextLine.agent && next.agents && view.singerPill) {
        const agent = next.agents[nextLine.agent]
        const label = view.singerPill.querySelector<HTMLElement>('.lyric-singer__label:not([data-together])')
        const name = agent?.name || agent?.members?.map(id => next.agents?.[id]?.name).join(' · ')
        if (label && name && label.textContent !== name) {
          label.textContent = name
          changed = true
        }
      }
      if (prevLine === nextLine)
        continue

      if (next.wordTimed && view.main && !sameRomanizationWords(prevLine.romanizationWords, nextLine.romanizationWords)) {
        changed = true
        const isNarrow = this.container.ownerDocument.defaultView?.matchMedia('(max-width: 1024px)').matches ?? false
        const mainWords = view.words.slice(0, nextLine.words.length)
        const baseEmphasisCount = nextLine.emphasis?.length ?? 0
        view.emphasis.length = baseEmphasisCount
        const rubyEmphasis: EmphasisView[] = isNarrow ? [] : (nextLine.emphasis ?? []).map(group => ({ group, chars: [], isRuby: true }))
        const groupOf = (index: number) => nextLine.emphasis?.findIndex(group => index >= group.from && index < group.to) ?? -1
        this.layoutDirty = true
        view.parked = undefined
        view.main.replaceChildren()
        view.rubyUnits = []
        const extraWords = this.buildWords(view.main, nextLine, mainWords, view.rubyUnits, (index) => {
          if (isNarrow)
            return null
          const group = groupOf(index)
          return group >= 0 ? rubyEmphasis[group] : null
        })
        view.words = [...mainWords, ...extraWords]
        view.emphasis.push(...rubyEmphasis.filter(item => item.chars.length > 0))
        if (!(prevLine.romanizationWords?.length) && (nextLine.romanizationWords?.length ?? 0) > 0 && !this.reducedMotion) {
          for (const unit of view.rubyUnits)
            unit.ruby?.classList.add('lyric-ruby--enter')
        }
      }

      const byKind = new Map<string, HTMLElement>()
      for (const el of view.extras) {
        if (el.dataset.kind)
          byKind.set(el.dataset.kind, el)
      }
      const nextRomText = nextLine.romanizationWords ? undefined : nextLine.romanization
      const prevRomText = prevLine.romanizationWords ? undefined : prevLine.romanization
      const desired = [
        ['romanization', nextRomText],
        ['translation', nextLine.translation],
        ['secondary-translation', nextLine.secondaryTranslation],
      ] as const
      const prevTexts = {
        'romanization': prevRomText,
        'translation': prevLine.translation,
        'secondary-translation': prevLine.secondaryTranslation,
      }
      const nextExtras: HTMLElement[] = []

      for (let dIdx = 0; dIdx < desired.length; dIdx++) {
        const [kind, text] = desired[dIdx]
        const existing = byKind.get(kind)
        if (!text) {
          if (existing) {
            existing.remove()
            changed = true
          }
          continue
        }
        const hidden = isTranslationExtraKind(kind) ? !this.display.showTranslation : !this.display.showRomanization
        if (existing) {
          if (existing.textContent !== text) {
            existing.textContent = text
            changed = true
          }
          if (existing.hidden !== hidden) {
            existing.hidden = hidden
            changed = true
          }
          nextExtras.push(existing)
          continue
        }
        const extra = doc.createElement('span')
        extra.className = 'lyric-extra'
        extra.dataset.kind = kind
        extra.textContent = text
        extra.hidden = hidden
        if (!prevTexts[kind] && !this.reducedMotion)
          extra.classList.add('lyric-extra--enter')
        let beforeEl: HTMLElement | undefined
        for (let nextIdx = dIdx + 1; nextIdx < desired.length; nextIdx++) {
          const candidate = byKind.get(desired[nextIdx][0])
          if (candidate && candidate.isConnected) {
            beforeEl = candidate
            break
          }
        }
        if (beforeEl)
          view.el.insertBefore(extra, beforeEl)
        else
          view.el.append(extra)
        byKind.set(kind, extra)
        changed = true
        nextExtras.push(extra)
      }
      view.extras = nextExtras
    }

    if (changed) {
      this.heightsDirty = true
      this.lastDetail = Number.NEGATIVE_INFINITY
      this.wake()
    }
  }

  setDisplay(display: LyricPlayerDisplay) {
    const { showTranslation, showRomanization, footerText, togetherLabel, effects, hdr } = this.display
    this.display = display
    // HDR 高光开关时强调词的字从头重写样式（背景、辉光的画法不同）
    if ((effects && !display.effects) || display.hdr !== hdr)
      this.views.forEach(view => this.resetEmphasis(view))
    // 碎屑（消散、破碎）刚出现时亮过 SDR 白、随时间熄灭（见 lyric-debris.ts）
    this.debris.setHdr(display.hdr ? HDR_BRIGHTNESS.debris : 1)
    if (display.hdr !== hdr) {
      if (!display.hdr)
        this.views.forEach(view => this.clearHdrExit(view))
      this.container.classList.toggle('lyric-player--hdr', display.hdr)
      for (const [name, gain] of [['--lyric-hdr', HDR_BRIGHTNESS.lyric], ['--lyric-hdr-spot', this.spotGain()]] as const) {
        const url = display.hdr ? hdrColorUrl('#fff', gain) : null
        if (url)
          this.container.style.setProperty(name, `url("${url}")`)
        else
          this.container.style.removeProperty(name)
      }
    }
    if (display.footerText !== footerText) {
      const footer = this.views.at(-1)
      if (footer?.item.kind === 'footer')
        footer.el.textContent = display.footerText
    }
    if (display.togetherLabel !== togetherLabel) {
      const nextTogether = display.togetherLabel || 'Together'
      this.views.forEach((view) => {
        view.el.querySelectorAll<HTMLElement>('.lyric-singer__label[data-together="1"]').forEach((label) => {
          label.textContent = nextTogether
        })
      })
    }
    // 逐字音译（注音行）随音译开关显示 / 隐藏
    this.container.classList.toggle('lyric-player--no-roman', !display.showRomanization)
    if (display.showTranslation !== showTranslation || display.showRomanization !== showRomanization) {
      this.views.forEach(view => view.extras.forEach((el) => {
        el.hidden = isTranslationExtraKind(el.dataset.kind) ? !display.showTranslation : !display.showRomanization
      }))
    }
    // 译文在正文之外，只影响行高。保留正文和逐字注音的测量结果。
    if (display.showRomanization === showRomanization
      && display.hdr === hdr && display.footerText === footerText && display.togetherLabel === togetherLabel) {
      this.heightsDirty = true
    }
    else {
      this.layoutDirty = true
    }
    this.wake()
  }

  /**
   * 暂停 / 恢复逐帧循环：暂停时画面停在此刻，期间的唤醒都不生效；恢复时直接跳到此刻的进度（不补播期间的换行动画）。
   * 用于同一首歌的另一套歌词引擎正在显示时（如顶栏灵动岛的胶囊藏在悬浮播放器后面），不让两套同时逐帧运行
   */
  setPaused(paused: boolean) {
    if (paused === this.paused)
      return
    this.paused = paused
    if (paused) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
      return
    }
    this.teleport = true
    this.wake()
  }

  /** 唤醒逐帧循环：播放状态、进度、尺寸变化时调用 */
  wake() {
    if (this.rafId || this.paused)
      return
    this.lastFrame = performance.now()
    this.rafId = requestAnimationFrame(this.frame)
  }

  private syncMotionSprings() {
    const springs = resolveMotionSprings(this.lyrics.motion, this.currentStepIntervalMs, this.options.strip)
    this.container.style.setProperty('--lyric-blur-in', `${Math.round(springs.blurInTau * 1600)}ms`)
    this.container.style.setProperty('--lyric-blur-out', `${Math.round(springs.blurOutTau * 1600)}ms`)
    for (const view of this.views) {
      view.y.setParams(springs.position)
      view.x.setParams(springs.position)
      view.rot.setParams(springs.position)
      view.scale.setParams(springs.scale)
      view.pillExpand?.setParams(springs.position)
      if (view.item.kind === 'interlude')
        view.expand?.setParams(springs.scale)
    }
    return springs
  }

  // ---------- 构建 ----------

  private build() {
    const doc = this.container.ownerDocument
    const isNarrow = doc.defaultView?.matchMedia('(max-width: 1024px)').matches ?? false
    const lineTimed = !this.lyrics.wordTimed
    const agents = this.lyrics.agents
    const soloAgents = agents ? Object.values(agents).filter(agent => !agent.isGroup) : []
    const soloCount = soloAgents.length
    const bgOwners = getBackgroundOwnerMap(this.lyrics.lines)
    const initSprings = resolveMotionSprings(this.lyrics.motion)
    this.container.style.setProperty('--lyric-blur-in', `${Math.round(initSprings.blurInTau * 1600)}ms`)
    this.container.style.setProperty('--lyric-blur-out', `${Math.round(initSprings.blurOutTau * 1600)}ms`)
    this.views = this.items.map((item, itemIndex) => {
      const view: ItemView = {
        item,
        el: doc.createElement(item.kind === 'line' && !this.options.strip ? 'button' : 'div'),
        main: null,
        height: 0,
        spotFitScale: null,
        y: new Spring(0, initSprings.position),
        x: new Spring(0, initSprings.position),
        rot: new Spring(0, initSprings.position),
        scale: new Spring(initSprings.inactiveScale, initSprings.scale),
        words: [],
        emphasis: [],
        extras: [],
        rubyUnits: [],
        dots: [],
        marquee: null,
        owner: -1,
        half: false,
        gapBefore: false,
        collapsed: false,
        transform: '',
        filter: '',
        color: '',
        opacity: '',
        visible: false,
        willChange: false,
        active: false,
        spotlit: false,
        hdrExitStart: null,
        hdrExitFromSpot: false,
        hdrExiting: false,
        liftExitStart: null,
        liftExiting: false,
        mainOpacity: '',
        vocal: null,
        edge: null,
        edgeOpacity: '',
        singerPill: null,
        singerTransform: '',
        pillHeight: 0,
        pillVisible: false,
      }
      const { el } = view
      el.classList.add('lyric-item')
      el.style.visibility = 'hidden'
      if (item.kind === 'line') {
        const line = this.lyrics.lines[item.line]
        const ownerLine = line.isBackground ? bgOwners.get(item.line) : undefined
        const align = line.isBackground && line.align == null && !line.isDuet && ownerLine != null
          ? getLyricLineAlign(this.lyrics.lines[ownerLine])
          : getLyricLineAlign(line)
        if (!this.options.strip)
          el.setAttribute('type', 'button')
        el.classList.add('lyric-line')
        if (align === 'right')
          el.classList.add('lyric-line--duet')
        else if (align === 'center')
          el.classList.add('lyric-line--center')
        if (line.paragraphStart)
          el.classList.add('lyric-line--para')
        if (line.isBackground) {
          el.classList.add('lyric-line--bg')
          if (!this.options.strip) {
            view.expand = new Spring(0, LYRIC_BG_EXPAND_SPRING)
            view.scale.jump(LYRIC_BG_COLLAPSED_SCALE)
            view.collapsed = true
            el.classList.add('lyric-line--collapsed')
            el.setAttribute('aria-hidden', 'true')
            view.opacity = '0'
            el.style.opacity = '0'
          }
        }
        el.dataset.start = String(line.start)
        el.dataset.lineIndex = String(item.line)
        const main = doc.createElement('span')
        main.className = 'lyric-main'
        view.main = main
        if (lineTimed) {
          main.textContent = line.words.map(word => word.text).join('')
        }
        else {
          // 强调的词拆成单字，逐字演出；桌面宽屏下逐字音译跟随所注音节演出，移动端窄屏保持整词擦除免除 3～4 倍单字重绘开销
          const groupOf = (index: number) => line.emphasis?.findIndex(group => index >= group.from && index < group.to) ?? -1
          view.emphasis = (line.emphasis ?? []).map(group => ({ group, chars: [] }))
          const rubyEmphasis: EmphasisView[] = isNarrow ? [] : (line.emphasis ?? []).map(group => ({ group, chars: [], isRuby: true }))
          const mainWords: WordView[] = line.words.map((word, index) => {
            const wordEl = doc.createElement('span')
            wordEl.className = 'lyric-word'
            const group = groupOf(index)
            if (group >= 0)
              fillEmphasisChars(wordEl, word.text, view.emphasis[group].chars, view.emphasis[group].group, word)
            else
              wordEl.textContent = preserveEdgeSpaces(word.text)
            const emphasized = group >= 0 && view.emphasis[group].group.factor > 0
            return { word, el: wordEl, width: 0, pad: 0, lifts: true, split: group >= 0, emphasized, mask: '', maskPos: '', opacity: '', transform: '' }
          })
          view.words = [...mainWords, ...this.buildWords(main, line, mainWords, view.rubyUnits, (index) => {
            if (isNarrow)
              return null
            const group = groupOf(index)
            return group >= 0 ? rubyEmphasis[group] : null
          })]
          view.emphasis.push(...rubyEmphasis.filter(item => item.chars.length > 0))
        }
        if (line.mood)
          el.style.setProperty('--lyric-glow', MOOD_GLOW[line.mood])
        let vocal: HTMLElement | null = null
        const agent = agents && line.agent ? agents[line.agent] : undefined
        if (agent && agents) {
          const colors = agent.isGroup ? resolveGroupColors(agent, agents, soloAgents) : [resolveAgentHex(agent)]
          const hex1 = colors[0]
          el.style.setProperty('--singer-color', hex1)
          if (agent.isGroup)
            el.style.setProperty('--singer-edge-gradient', buildSegmentedEdgeGradient(colors))
          // 色道隔离：不染字色；无情绪标注时把默认微光淡淡拉向歌手色温度
          if (!line.mood)
            el.style.setProperty('--lyric-glow', `color-mix(in srgb, ${hex1} 38%, #ffffff)`)
          vocal = doc.createElement('span')
          vocal.className = 'lyric-vocal'
          view.vocal = vocal
          const edge = doc.createElement('span')
          edge.className = 'lyric-edge'
          edge.setAttribute('aria-hidden', 'true')
          view.edge = edge
          // 灵动岛单行条（strip）仅展示歌手颜色指示条，不展示歌手名称胶囊（双端同步维护约定：与 Swift CompactIslandView 一致）
          if (!this.options.strip && !line.isBackground) {
            const pill = buildSingerPill(doc, agent, agents, soloAgents, soloCount, this.display.togetherLabel)
            if (pill) {
              vocal.append(pill)
              view.singerPill = pill
              view.pillExpand = new Spring(0, initSprings.position)
            }
          }
          vocal.append(edge, main)
          el.append(vocal)
        }
        if (!vocal)
          el.append(main)
        if (this.options.strip)
          view.marquee = this.buildMarquee(vocal ?? main, main, item.line)
        // 主次顺序：原文（含注音行）、音译、第一翻译、第二对比翻译；已逐字对齐的音译显示在注音行，不再单独成行
        for (const [kind, text] of [
          ['romanization', line.romanizationWords ? undefined : line.romanization],
          ['translation', line.translation],
          ['secondary-translation', line.secondaryTranslation],
        ] as const) {
          if (!text)
            continue
          const extra = doc.createElement('span')
          extra.className = 'lyric-extra'
          extra.dataset.kind = kind
          extra.textContent = text
          extra.hidden = isTranslationExtraKind(kind) ? !this.display.showTranslation : !this.display.showRomanization
          view.extras.push(extra)
          el.append(extra)
        }
      }
      else if (item.kind === 'interlude') {
        el.classList.add('lyric-interlude')
        const nextMain = this.items.slice(itemIndex + 1).find(candidate => candidate.kind === 'line' && !this.lyrics.lines[candidate.line]?.isBackground)
        if (nextMain?.kind === 'line') {
          const nextAlign = getLyricLineAlign(this.lyrics.lines[nextMain.line])
          if (nextAlign === 'right')
            el.classList.add('lyric-interlude--duet')
          else if (nextAlign === 'center')
            el.classList.add('lyric-interlude--center')
        }
        el.setAttribute('aria-hidden', 'true')
        view.expand = new Spring(0, initSprings.scale)
        for (let i = 0; i < 3; i++) {
          const dot = doc.createElement('span')
          view.dots.push(dot)
          el.append(dot)
        }
      }
      else {
        el.classList.add('lyric-footer')
        el.textContent = this.display.footerText
      }
      return view
    })
    // 行号到条目的映射，支持前置（above）与后置（below）背景人声附着到所属主唱行
    this.lineViews = new Map()
    this.views.forEach((view, index) => {
      if (view.item.kind === 'line')
        this.lineViews.set(view.item.line, index)
    })
    this.views.forEach((view) => {
      if (view.item.kind !== 'line' || !this.lyrics.lines[view.item.line]?.isBackground)
        return
      const ownerLine = bgOwners.get(view.item.line)
      if (ownerLine != null)
        view.owner = this.lineViews.get(ownerLine) ?? -1
    })
    // TTML <div> 段落首行额外间距标记在所属行组的最早条目上（避免插在前置背景行与主唱行之间；首句行组不加段落间距）
    const firstLineView = this.views.findIndex(view => view.item.kind === 'line')
    const groupFirstView = new Map<number, number>()
    this.views.forEach((view, index) => {
      if (view.item.kind !== 'line')
        return
      const groupMainView = view.owner >= 0 ? view.owner : index
      const prev = groupFirstView.get(groupMainView)
      if (prev == null || index < prev)
        groupFirstView.set(groupMainView, index)
    })
    this.views.forEach((view, index) => {
      if (view.item.kind === 'line' && this.lyrics.lines[view.item.line]?.paragraphStart) {
        const startView = groupFirstView.get(index) ?? index
        if (startView > firstLineView)
          this.views[startView].gapBefore = true
        else
          view.el.classList.remove('lyric-line--para')
      }
    })
    this.stripSlots = new Map()
    const spotlights = new Set(this.lyrics.spotlights)
    this.spotViews = new Map()
    this.views.forEach((view, index) => {
      if (view.item.kind === 'line' && spotlights.has(view.item.line))
        this.spotViews.set(view.item.line, index)
    })
    this.spotView = -1
    this.hdrSpotView = -1
    this.container.querySelectorAll(':scope > .lyric-item').forEach(el => el.remove())
    this.container.append(...this.views.map(view => view.el))
    this.layoutDirty = true
    this.teleport = true
    this.wake()
  }

  /**
   * 把原文的词放进主行；有上方振假名（word.ruby，非 strip 模式）或下方逐字音译（line.romanizationWords）时，
   * 组成注音单元（单元记入 units，测量时排版，见 layoutRubyUnits），振假名各假名与音译各分段均作为可擦除的词返回，按各自时间逐段擦除。
   * emphasisOf 返回某个音节所在强调组的音译部分（不强调时为 null），注在强调音节下的音译段拆成单字放入其中，并带上该组的字体与字形
   */
  private appendGroupedWordNodes(main: HTMLElement, nodes: HTMLElement[], wordTexts: string[], joins?: Set<number>) {
    const doc = this.container.ownerDocument
    let i = 0
    while (i < nodes.length) {
      let end = i + 1
      while (end < nodes.length && (joins?.has(end) || isIntraWordJoin(wordTexts[end - 1], wordTexts[end])))
        end++
      if (end - i >= 2) {
        const groupEl = doc.createElement('span')
        groupEl.className = 'lyric-word-group'
        groupEl.append(...nodes.slice(i, end))
        main.append(groupEl)
      }
      else {
        main.append(nodes[i])
      }
      i = end
    }
  }

  private buildWords(main: HTMLElement, line: ResolvedLyrics['lines'][number], mainWords: WordView[], units: RubyUnitView[], emphasisOf: (index: number) => EmphasisView | null): WordView[] {
    const doc = this.container.ownerDocument
    const parts = line.romanizationWords ?? []
    const hasFurigana = !this.options.strip && line.words.some(word => (word.ruby?.length ?? 0) > 0)
    const wordTexts = mainWords.map(w => w.word.text)
    if (parts.length === 0 && !hasFurigana) {
      this.appendGroupedWordNodes(main, mainWords.map(word => word.el), wordTexts)
      return []
    }
    // 每个字一个注音单元：上方可选振假名、下方可选逐字音译（音译显示时去掉标点与空白，见 ruby-layout.ts）
    const joins = romanJoins(wordTexts, parts, this.lyrics.lang)
    const groups = new Map(rubyGroups(parts).map(group => [group.word, group.parts]))
    const extraWords: WordView[] = []
    const topLevelNodes: HTMLElement[] = []
    mainWords.forEach((mainWord, index) => {
      const furiganaList = !this.options.strip ? mainWord.word.ruby : undefined
      const group = groups.get(index)
      if ((!furiganaList || furiganaList.length === 0) && !group) {
        topLevelNodes.push(mainWord.el)
        return
      }
      const unitEl = doc.createElement('span')
      unitEl.className = 'lyric-unit'
      let furiganaEl: HTMLElement | null = null
      const furiganaParts: RubyUnitView['furiganaParts'] = []
      if (furiganaList && furiganaList.length > 0) {
        unitEl.classList.add('lyric-unit--furigana')
        furiganaEl = doc.createElement('span')
        furiganaEl.className = 'lyric-furigana'
        for (const item of furiganaList) {
          const el = doc.createElement('span')
          el.className = 'lyric-word'
          el.textContent = item.text
          furiganaEl.append(el)
          furiganaParts.push({ el, text: item.text })
          extraWords.push({ word: { text: item.text, start: item.start, end: item.end }, el, width: 0, pad: 0, lifts: false, split: false, emphasized: false, mask: '', maskPos: '', opacity: '', transform: '' })
        }
        unitEl.append(furiganaEl)
      }
      unitEl.append(mainWord.el)
      let ruby: HTMLElement | null = null
      const unitParts: RubyUnitView['parts'] = []
      if (group) {
        ruby = doc.createElement('span')
        ruby.className = 'lyric-ruby'
        // L5：仅对不含假名的多汉字词元（如中文「我爱你」按字拆出 3 段拼音）补空格防粘连；日文混合词元（豹変する）与单汉字多音拍保持无缝拼接
        const hanChars = mainWord.word.text.trim().match(/\p{Script=Han}/gu)?.length ?? 0
        const hasKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(mainWord.word.text)
        const joinWithSpace = group.length > 1 && hanChars >= 2 && group.length <= hanChars && !hasKana
        for (let pIdx = 0; pIdx < group.length; pIdx++) {
          const part = group[pIdx]
          const baseText = rubyText(part.text)
          const text = joinWithSpace && pIdx < group.length - 1 ? `${baseText} ` : baseText
          const el = doc.createElement('span')
          el.className = 'lyric-word'
          const emphasis = emphasisOf(part.word)
          if (emphasis)
            fillEmphasisChars(el, text, emphasis.chars, emphasis.group, part)
          else
            el.textContent = text
          ruby.append(el)
          unitParts.push({ el, text })
          extraWords.push({ word: { text, start: part.start, end: part.end }, el, width: 0, pad: 0, lifts: false, split: Boolean(emphasis), emphasized: false, mask: '', maskPos: '', opacity: '', transform: '' })
        }
        unitEl.append(ruby)
      }
      topLevelNodes.push(unitEl)
      units.push({ joined: joins.has(index), el: unitEl, wordIndex: index, furigana: furiganaEl, furiganaParts, ruby, word: mainWord.el, wordText: mainWord.word.text, parts: unitParts })
    })
    this.appendGroupedWordNodes(main, topLevelNodes, wordTexts, joins)
    return extraWords
  }

  /** 单行条一行歌词的横向滚动数据：直接引用当前 LyricLine，下一行为之后最近的主唱行 */
  private buildMarquee(scrollEl: HTMLElement, main: HTMLElement, index: number): StripMarquee {
    return {
      scrollEl,
      main,
      line: this.lyrics.lines[index],
      nextStart: this.lyrics.lines.slice(index + 1).find(next => !next.isBackground)?.start,
      boxes: [],
      knots: null,
      knotsWidth: -1,
      padding: 0,
      contentWidth: 0,
      transform: '',
      mask: '',
    }
  }

  private restoreWords(view: ItemView) {
    if (view.parked && view.main) {
      view.main.append(view.parked)
      view.parked = undefined
    }
  }

  private measureHeights() {
    const centered: [HTMLElement, boolean][] = []
    for (const view of this.views) {
      view.height = view.item.kind === 'interlude' ? this.interludeHeight : view.el.offsetHeight
      if (view.singerPill) {
        const rawPillH = view.singerPill.offsetHeight
        view.pillHeight = rawPillH > 0 ? rawPillH + (this.options.compact ? 4 : 6) : 0
        const vocalW = view.vocal?.offsetWidth ?? 0
        const pillW = view.singerPill.offsetWidth
        const widerThanText = vocalW > 0 && pillW > vocalW
        if (view.el.classList.contains('lyric-line--center'))
          centered.push([view.singerPill, widerThanText])
      }
    }
    for (const [pill, clamp] of centered)
      pill.classList.toggle('lyric-singer--clamp-center', clamp)
  }

  private measure() {
    this.containerWidth = this.container.clientWidth
    this.containerHeight = this.container.clientHeight
    if (this.options.strip)
      this.interludeHeight = this.containerHeight
    this.narrow = this.container.ownerDocument.defaultView?.matchMedia('(max-width: 1024px)').matches ?? false
    const firstMain = this.container.querySelector<HTMLElement>('.lyric-line:not(.lyric-line--bg) .lyric-main')
      ?? this.container.querySelector<HTMLElement>('.lyric-main')
    if (firstMain)
      this.fontSize = Number.parseFloat(getComputedStyle(firstMain).fontSize) || 16
    // 注音单元的排版会改变行宽与换行，先于测量高度
    for (const view of this.views)
      resetRubyUnits(view.rubyUnits)
    const layouts = this.views.map(view => layoutRubyUnits(this.textWidths, view.rubyUnits, this.display.showRomanization, view.main))
    for (const layout of layouts)
      layout?.apply()
    for (const layout of layouts)
      layout?.verify()
    // 先统一读取可用宽度，再批量写入，避免每个胶囊都强制重新布局。
    const widths = this.views.map(({ el, singerPill }) => {
      if (!singerPill || !el.clientWidth)
        return ''
      const style = getComputedStyle(el)
      const pad = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
      return `${Math.max(0, el.clientWidth - pad)}px`
    })
    this.views.forEach(({ singerPill }, i) => {
      if (singerPill)
        singerPill.style.maxWidth = widths[i]
    })
    this.measureHeights()
    for (const view of this.views) {
      // 上方振假名会把正文往下推，首字的排版中心不受逐字动画或整行缩放影响。
      if (view.edge && view.vocal && view.rubyUnits.length > 0) {
        const first = view.rubyUnits[0].word
        let center = first.offsetTop + first.offsetHeight / 2
        for (let parent = first.offsetParent; parent instanceof HTMLElement && parent !== view.vocal; parent = parent.offsetParent)
          center += parent.offsetTop
        view.edge.style.setProperty('--lyric-edge-center', `${center}px`)
      }
      for (const word of view.words) {
        word.width = word.el.offsetWidth
        // 强调词四周、HDR 高光下所有词左右留有内边距（见 lyric-player.css）
        word.pad = view.emphasis.length > 0 || this.display.hdr ? Number.parseFloat(getComputedStyle(word.el).paddingLeft) || 0 : 0
      }
      const marquee = view.marquee
      if (marquee) {
        // 可视宽度为行的内容区（见 paintMarquee）；若有歌手指示条包裹层（.lyric-vocal），连同左侧指示条一并计入滚动总宽与词偏移
        const style = getComputedStyle(view.el)
        marquee.padding = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
        marquee.contentWidth = marquee.scrollEl.offsetWidth
        const edgeLead = marquee.scrollEl !== marquee.main ? marquee.main.offsetLeft : 0
        marquee.boxes = view.words.slice(0, marquee.line.words.length).map(word => ({
          left: edgeLead + (word.el.offsetLeft - marquee.main.offsetLeft) + word.pad,
          width: Math.max(0, word.width - word.pad * 2),
        }))
        marquee.knots = null
        marquee.knotsWidth = -1
      }
      view.spotFitScale = null
    }
    if (!this.options.strip && this.spotViews.size > 0) {
      const maxSpot = this.options.compact ? SPOTLIGHT_SCALE_COMPACT : SPOTLIGHT_SCALE
      for (const idx of this.spotViews.values()) {
        const spotItem = this.views[idx]
        if (spotItem)
          spotItem.spotFitScale = spotlightFit(spotItem.el, spotItem.main, maxSpot)
      }
    }
    this.spotScale = null
    this.layoutDirty = false
  }

  // ---------- 逐帧 ----------

  private frame = (now: number) => {
    this.rafId = 0
    const dt = Math.min(LYRIC_MAX_FRAME_S, Math.max(0, (now - this.lastFrame) / 1000))
    this.lastFrame = now
    if (this.layoutDirty || this.heightsDirty) {
      for (const view of this.views)
        this.restoreWords(view)
      if (this.layoutDirty)
        this.measure()
      else
        this.measureHeights()
      this.heightsDirty = false
    }
    if (this.containerHeight <= 0 || this.views.length === 0)
      return

    const playing = this.options.isPlaying()
    const timeMs = (this.options.getTime() ?? 0) * 1000
    this.rhythm = this.options.getRhythm?.() ?? null
    // 跳转检测：进度与按经过时间推算的进度相差过大
    if (this.lastTimeMs != null) {
      const expected = this.lastTimeMs + (playing ? dt * 1000 : 0)
      if (Math.abs(timeMs - expected) > LYRIC_SEEK_THRESHOLD_MS) {
        this.teleport = true
        this.seekAt = timeMs
      }
    }
    else {
      this.seekAt = timeMs
    }
    this.lastTimeMs = timeMs

    const previousFocus = this.state.focus
    this.state = getTimelineState(this.lyrics.lines, this.items, timeMs)
    if (this.options.strip)
      this.state.focus = this.stripFocus(this.state.focus)
    this.activeLines = new Set(this.state.active)
    const focusChanged = this.state.focus !== previousFocus
    if (focusChanged || this.teleport) {
      const item = this.items[this.state.focus]
      this.currentStepIntervalMs = item?.kind === 'line' ? mainLineStepIntervalMs(this.lyrics.lines, item.line) : null
      this.syncMotionSprings()
    }
    // 单行条只把此刻显示的一行交给读屏（它是导航栏链接的文字）
    if (this.options.strip && (focusChanged || this.teleport)) {
      this.views.forEach((view, i) => {
        if (i === this.state.focus && view.item.kind !== 'interlude')
          view.el.removeAttribute('aria-hidden')
        else
          view.el.setAttribute('aria-hidden', 'true')
      })
    }

    // 跳转后旧的消散颗粒与破碎碎片不再对应当前歌词
    if (this.teleport)
      this.debris.clear()
    // 聚光灯随特效开关；减少动态效果与手动滚动时不演出
    const spotlight = this.spotViews.size > 0 && this.display.effects && !this.reducedMotion && !this.manual && !this.options.strip ? spotlightAt(this.lyrics, timeMs) : null
    const spotView = spotlight ? this.spotViews.get(spotlight.line) ?? -1 : -1
    this.spot = spotView >= 0 && spotlight ? spotlight.level : 0
    // 换到另一句（或熄灭）时重新测量放大倍数
    if (spotView !== this.spotView)
      this.spotScale = null
    this.spotView = spotView
    if (this.options.strip) {
      const lit = this.display.hdr && this.spotViews.size > 0 && this.display.effects ? spotlightAt(this.lyrics, timeMs) : null
      this.hdrSpotView = lit && lit.level >= HDR_SPOT_THRESHOLD ? this.spotViews.get(lit.line) ?? -1 : -1
    }
    else {
      this.hdrSpotView = this.spot >= HDR_SPOT_THRESHOLD ? spotView : -1
    }
    const animating = this.layout(dt, now, focusChanged)
    const teleported = this.teleport
    this.teleport = false
    const hdrExitingAny = this.updateHdrExits(now, teleported)
    // 逐字效果隔帧重绘；跳转、换行、HDR 跨行退场或循环即将停下时（最后一帧）必须画
    const continuing = playing || animating || hdrExitingAny || this.manual != null || teleported
    const detail = !continuing || teleported || focusChanged || now - this.lastDetail >= LYRIC_DETAIL_FRAME_MS
    if (detail)
      this.lastDetail = now
    this.paint(timeMs, now, detail)
    const debris = this.debris.step(playing ? dt : 0)

    if (continuing || (debris && playing))
      this.wake()
  }

  /** 非单行条下背景人声是否处于展开窗口（自身或所属主唱行正在唱） */
  private isBgExpanded(index: number): boolean {
    const view = this.views[index]
    if (!view || view.item.kind !== 'line' || view.owner < 0)
      return false
    if (this.activeLines.has(view.item.line))
      return true
    const ownerView = this.views[view.owner]
    return ownerView?.item.kind === 'line' && this.activeLines.has(ownerView.item.line)
  }

  /** 行是否按高亮态渲染（正在唱，或非单行条下随所属主行展开的背景人声） */
  private isLineRenderActive(index: number): boolean {
    const view = this.views[index]
    if (!view || view.item.kind !== 'line')
      return false
    return this.activeLines.has(view.item.line) || (!this.options.strip && view.owner >= 0 && this.isBgExpanded(index))
  }

  /** 从指定条目起向后查找第一条非背景主唱行视图下标，不存在时返回 -1 */
  private findNextMainLineView(fromIndex: number): number {
    for (let i = Math.max(0, fromIndex); i < this.views.length; i++) {
      const view = this.views[i]
      if (view.item.kind === 'line' && !this.lyrics.lines[view.item.line]?.isBackground)
        return i
    }
    return -1
  }

  /**
   * 演唱者胶囊是否可见（参考 StarryPlayer）：
   * - 有激活行（含句间短空隙保留的高亮）时仅显示在当前激活的主唱行上方，随演唱逐行移动
   * - 开唱前或间奏期间（无激活行）预先显示在即将开唱的主唱起始行上方；曲末聚焦底栏时不显示
   */
  private isSingerPillVisible(index: number): boolean {
    const view = this.views[index]
    if (!view?.singerPill || view.item.kind !== 'line')
      return false
    if (this.activeLines.has(view.item.line))
      return true
    if (this.activeLines.size > 0)
      return false
    if (this.state.interlude != null)
      return index === this.findNextMainLineView(this.state.interlude + 1)
    return index === this.state.focus
  }

  /** 计算各条目的当前高度、纵向起点（含段落间距）与总高度 */
  private computeTops(): { heights: number[], tops: number[], total: number } {
    const heights = this.views.map(view => view.expand ? view.height * view.expand.position : this.options.strip && view.owner >= 0 ? 0 : view.height)
    const paraGap = this.options.strip
      ? 0
      : (this.options.compact ? PARAGRAPH_GAP_COMPACT_EM : PARAGRAPH_GAP_EM) * this.fontSize
    const tops: number[] = []
    let total = 0
    for (let i = 0; i < this.views.length; i++) {
      const view = this.views[i]
      const pillOpen = view.pillExpand?.position ?? 0
      if (view.gapBefore && paraGap > 0) {
        const prev = this.views[i - 1]
        const interludeRatio = prev?.item.kind === 'interlude' ? 1 - (prev.expand?.position ?? 0) : 1
        // 该行展开胶囊时胶囊自身已留出上方呼吸空间，按展开度平滑折减段落间距
        const pillScale = 1 - 0.65 * pillOpen
        total += paraGap * interludeRatio * pillScale
      }
      // 胶囊展开空间记在正文顶部之前，确保焦点行正文中心依然对齐视口锚点
      total += view.pillHeight * pillOpen
      tops.push(total)
      total += heights[i]
    }
    return { heights, tops, total }
  }

  /** 更新各行的 HDR 跨行退场与普通词上浮平滑退场计时，返回是否有行仍处于退场窗口内 */
  private updateHdrExits(now: number, teleported: boolean): boolean {
    let any = false
    for (let i = 0; i < this.views.length; i++) {
      const view = this.views[i]
      if (view.item.kind !== 'line')
        continue
      const active = this.isLineRenderActive(i)
      if (teleported || this.reducedMotion || active) {
        view.liftExitStart = null
      }
      else if (view.active && view.liftExitStart == null) {
        view.liftExitStart = now
      }
      else if (view.liftExitStart != null && now - view.liftExitStart >= 220) {
        view.liftExitStart = null
      }
      if (!this.display.hdr || teleported || this.reducedMotion || active) {
        view.hdrExitStart = null
      }
      else if (view.active && view.hdrExitStart == null) {
        view.hdrExitStart = now
        view.hdrExitFromSpot = view.spotlit
      }
      else if (view.hdrExitStart != null && now - view.hdrExitStart >= HDR_EXIT_MS) {
        view.hdrExitStart = null
      }
      if (view.hdrExitStart != null || view.liftExitStart != null)
        any = true
    }
    return any
  }

  private clearHdrExit(view: ItemView) {
    view.hdrExitStart = null
    view.hdrExitFromSpot = false
    view.liftExitStart = null
    view.liftExiting = false
    if (view.hdrExiting) {
      view.hdrExiting = false
      view.el.classList.remove('lyric-line--hdr-exit')
    }
    if (view.spotlit && !view.active) {
      view.spotlit = false
      view.el.classList.remove('lyric-line--spot')
    }
    if (view.mainOpacity && view.main) {
      view.mainOpacity = ''
      view.main.style.opacity = ''
    }
  }

  /**
   * 单行条的焦点始终是主唱行：优先此刻在唱的第一句主唱行（上一句的和声还没唱完、下一句已经开唱时跟到下一句）；
   * 只有背景和声在唱时为它所附着的主唱行
   */
  private stripFocus(focus: number): number {
    const main = this.state.active.find(line => !this.lyrics.lines[line]?.isBackground)
    if (main != null)
      return this.lineViews.get(main) ?? focus
    const owner = this.views[focus]?.owner ?? -1
    return owner >= 0 ? owner : focus
  }

  /** 单行条此刻分层（或分成四格）显示的条目与位置（见 strip-slots.ts）；容器太矮或焦点不是歌词行时为空 */
  private stripSlotsOf(focus: number): Map<number, StripSlot> {
    if (this.containerHeight < STRIP_TIER_MIN_HEIGHT_PX || this.items[focus]?.kind !== 'line')
      return new Map()
    const stripLine = (index: number): StripLine => {
      const item = this.items[index]
      const line = item.kind === 'line' ? this.lyrics.lines[item.line] : undefined
      return { index, duet: !!line?.isDuet, background: !!line?.isBackground, ownedByFocus: this.views[index].owner === focus }
    }
    const others: StripLine[] = []
    for (const line of this.state.active) {
      const index = this.lineViews.get(line)
      if (index != null && index !== focus)
        others.push(stripLine(index))
    }
    return placeStripLines(stripLine(focus), others)
  }

  /** 计算各条目的目标位置并推进弹簧；返回是否仍有动画在进行 */
  private layout(dt: number, now: number, focusChanged: boolean): boolean {
    const jump = this.teleport || this.reducedMotion
    let animating = false

    // 间奏与非单行条背景人声展开 / 收起（影响后续条目的位置）
    for (let i = 0; i < this.views.length; i++) {
      const view = this.views[i]
      const { expand } = view
      if (!expand)
        continue
      const target = view.item.kind === 'interlude'
        ? (this.state.interlude === i ? 1 : 0)
        : (this.isBgExpanded(i) ? 1 : 0)
      if (jump)
        expand.jump(target)
      else
        expand.setTarget(target)
      expand.step(dt)
      animating ||= !expand.resting
      if (view.item.kind === 'line') {
        const collapsed = target === 0 && expand.position < 0.02
        if (collapsed !== view.collapsed) {
          view.collapsed = collapsed
          view.el.classList.toggle('lyric-line--collapsed', collapsed)
          if (collapsed)
            view.el.setAttribute('aria-hidden', 'true')
          else
            view.el.removeAttribute('aria-hidden')
        }
      }
    }

    // 演唱者胶囊展开 / 收起（同步推进上下留白弹簧与显隐类名，避免相邻行此消彼长时抖动）
    for (let i = 0; i < this.views.length; i++) {
      const view = this.views[i]
      if (!view.pillExpand || !view.singerPill)
        continue
      const visible = this.isSingerPillVisible(i)
      const target = visible ? 1 : 0
      if (jump)
        view.pillExpand.jump(target)
      else
        view.pillExpand.setTarget(target)
      view.pillExpand.step(dt)
      animating ||= !view.pillExpand.resting
      if (visible !== view.pillVisible) {
        view.pillVisible = visible
        view.singerPill.classList.toggle('lyric-singer--visible', visible)
      }
    }

    const { heights, tops, total } = this.computeTops()

    // 自动对齐：单行时焦点条目中心对齐到固定位置；紧凑小窗模式下若存在多行同时演唱（对唱/和声/叠句），向活跃行组中心平滑折中并做顶部防裁切保护
    const focus = this.state.focus
    const focusHeight = this.views[focus]?.item.kind === 'interlude' ? this.interludeHeight : heights[focus] ?? 0
    const focusTop = tops[focus] ?? 0
    const focusCenter = focusTop + focusHeight / 2
    const singleScroll = focusCenter - this.containerHeight * this.alignPosition
    let effectiveAlignRatio = this.alignPosition
    let autoScroll = singleScroll

    if (this.options.compact && !this.options.strip && this.state.interlude == null && this.views[focus]?.item.kind === 'line' && this.containerHeight > 0) {
      let groupTop = focusTop
      let groupBottom = focusTop + focusHeight
      let firstIdx = focus
      const lo = Math.max(0, focus - 4)
      const hi = Math.min(this.views.length - 1, focus + 4)
      for (let i = lo; i <= hi; i++) {
        if (i !== focus && (!this.isLineRenderActive(i) || heights[i] <= 1))
          continue
        if (tops[i] < groupTop) {
          groupTop = tops[i]
          firstIdx = i
        }
        if (tops[i] + heights[i] > groupBottom)
          groupBottom = tops[i] + heights[i]
      }
      const extraSpan = Math.max(0, (groupBottom - groupTop) - focusHeight)
      if (extraSpan > 0.5) {
        const extraRatio = Math.min(1, extraSpan / (this.containerHeight * COMPACT_MULTI_SPAN_REF_RATIO))
        effectiveAlignRatio = this.alignPosition + (COMPACT_MULTI_SYNC_TARGET - this.alignPosition) * extraRatio
        const groupCenter = (groupTop + groupBottom) * 0.5
        const anchorDocY = focusCenter + (groupCenter - focusCenter) * COMPACT_MULTI_GROUP_BLEND
        const rawScroll = anchorDocY - this.containerHeight * effectiveAlignRatio
        const firstView = this.views[firstIdx]
        const firstPill = (firstView?.pillHeight ?? 0) * (firstView?.pillExpand?.position ?? 0)
        const firstVisualTop = (tops[firstIdx] ?? focusTop) - firstPill
        const maxAllowedScroll = Math.max(singleScroll, firstVisualTop - this.containerHeight * COMPACT_MIN_TOP_SAFE_RATIO)
        autoScroll = Math.min(rawScroll, maxAllowedScroll)
      }
    }

    const scroll = this.updateManual(dt, now, autoScroll, total) ?? autoScroll
    const dragging = this.manual?.touching ?? false

    // 聚光灯：整体平移使点题句移到垂直中央，其余行再向两侧让开；
    // 采用相对视口对齐比例的固定偏移 (0.5 - effectiveAlignRatio) * H * spot，避免焦点切到下一句瞬间因 scroll 跳变反向把全舞台往下拽
    const spot = this.spot
    const spotView = spot > 0 ? this.spotView : -1
    let spotShift = 0
    let spotSpread = 0
    let spotScale = 1
    if (spotView >= 0) {
      spotShift = (0.5 - effectiveAlignRatio) * this.containerHeight * spot
      spotSpread = (this.options.compact ? SPOTLIGHT_SPREAD_COMPACT_EM : SPOTLIGHT_SPREAD_EM) * this.fontSize * spot
      const targetView = this.views[spotView]
      this.spotScale ??= targetView.spotFitScale ?? spotlightFit(targetView.el, targetView.main, this.options.compact ? SPOTLIGHT_SCALE_COMPACT : SPOTLIGHT_SCALE)
      spotScale = this.spotScale
    }

    // 单行条的上下两层：焦点句上移、缩小，同时在唱的另一句放在下层；两位歌手同时唱三句及以上时分成四格，每句占半行
    const strip = this.options.strip ?? false
    const slots = strip ? this.stripSlotsOf(focus) : this.stripSlots
    this.stripSlots = slots
    const center = (tops[focus] ?? 0) - scroll

    // 阶梯入场与空间弧线：仅对真实可视区内的条目计阶梯（不含 300px 离屏缓冲区）；
    // 出局句零延迟立即上移，新焦点句按 focusDelayMul 轻微蓄力错拍，待唱句按阶梯延迟波浪递进
    const motionSprings = resolveMotionSprings(this.lyrics.motion, this.currentStepIntervalMs, this.options.strip)
    const focusDelay = motionSprings.staggerBaseS * motionSprings.focusDelayMul
    let delay = focusDelay
    let step = motionSprings.staggerBaseS
    const stagger = focusChanged && !jump && !this.manual
    const fastCut = this.currentStepIntervalMs != null && this.currentStepIntervalMs > 0 && this.currentStepIntervalMs < 420
    const spatialActive = !strip && !this.manual && !dragging && !this.reducedMotion && Boolean(this.lyrics.motion)
    const arcScale = spatialActive ? (this.options.compact ? 0.5 : 1) : 0
    const tiltScale = spatialActive ? (this.options.compact ? 0.65 : 1) : 0

    for (let i = 0; i < this.views.length; i++) {
      const view = this.views[i]
      let target = tops[i] - scroll + spotShift + (spotView >= 0 && i !== spotView ? Math.sign(i - spotView) * spotSpread : 0)
      const slot = slots.get(i)
      if (strip) {
        if (slot)
          target = center + (slot.row === 'top' ? STRIP_TIER_TOP : STRIP_TIER_BOTTOM) * this.containerHeight
        // 没轮到的背景和声跟着所附着的主唱行（隐藏），唱到时原地淡入
        else if (view.owner >= 0)
          target = (tops[view.owner] ?? 0) - scroll + STRIP_TIER_BOTTOM * this.containerHeight
        // 四格时占半行：主唱在左、对唱在右（见 lyric-player.css），宽度不做过渡
        const half = slot?.half ?? false
        if (half !== view.half) {
          view.half = half
          view.el.classList.toggle('lyric-line--half', half)
        }
      }

      const rel = i - focus
      let alignSign = 1
      if (view.item.kind === 'line') {
        const align = getLyricLineAlign(this.lyrics.lines[view.item.line])
        alignSign = align === 'right' ? -1 : (align === 'center' ? 0 : 1)
      }
      const highlighted = view.item.kind === 'line' ? this.activeLines.has(view.item.line) || i === focus : false
      const targetX = (arcScale === 0 || highlighted)
        ? 0
        : (rel > 0 ? Math.min(3, rel) * motionSprings.arcPx : (rel < 0 ? -motionSprings.arcPx * 0.25 : 0)) * arcScale * alignSign
      const targetRot = (tiltScale === 0 || highlighted)
        ? 0
        : (rel > 0 ? Math.min(2.5, rel * 0.8) * motionSprings.tiltDeg : 0) * tiltScale * alignSign

      // 单行条按容器本身判断：移出的上一行不排队，新行立即移入；多行舞台只对真实可视区条目施加波浪阶梯
      const inStaggerViewport = !strip && (
        (target + heights[i] > 4 && target < this.containerHeight - 4)
        || (view.y.position + heights[i] > 4 && view.y.position < this.containerHeight - 4)
      )
      if (jump || dragging) {
        view.y.jump(target)
        view.x.jump(targetX)
        view.rot.jump(targetRot)
      }
      else if (stagger && inStaggerViewport) {
        let itemDelay = 0
        if (rel === 0) {
          itemDelay = focusDelay
        }
        else if (rel > 0) {
          delay += step
          step /= LYRIC_STAGGER_DECAY
          itemDelay = delay
        }
        if (fastCut && itemDelay > 0 && Math.abs(view.y.velocity) > 120 && (target - view.y.position) * view.y.velocity > 0)
          itemDelay = Math.min(itemDelay * 0.35, 0.018)
        view.y.setTarget(target, itemDelay)
        view.x.setTarget(targetX, itemDelay)
        view.rot.setTarget(targetRot, itemDelay)
      }
      else {
        view.y.setTarget(target, 0)
        view.x.setTarget(targetX, 0)
        view.rot.setTarget(targetRot, 0)
      }
      view.y.step(dt)
      view.x.step(dt)
      view.rot.step(dt)

      const bgLine = !strip && view.owner >= 0 && view.expand != null
      const baseScale = bgLine
        ? (this.isBgExpanded(i) ? 1 : LYRIC_BG_COLLAPSED_SCALE)
        : view.item.kind === 'line' && !highlighted
          ? motionSprings.inactiveScale
          : 1
      // 分层时上下两层的主唱句缩小（背景和声本身字号更小，不再缩放）
      const tiered = slot != null && view.owner < 0
      let scaleTarget = tiered ? STRIP_TIER_SCALE : i === spotView ? baseScale + (spotScale - baseScale) * spot : baseScale
      if (!strip && i === this.pressedView)
        scaleTarget *= LYRIC_PRESS_SCALE
      if (jump)
        view.scale.jump(scaleTarget)
      else
        view.scale.setTarget(scaleTarget, stagger && inStaggerViewport && rel === 0 ? focusDelay * 0.5 : 0)
      view.scale.step(dt)
      animating ||= !view.y.resting || !view.x.resting || !view.rot.resting || !view.scale.resting
    }
    return animating
  }

  /** 手动滚动的位置：惯性、边界与超时回到自动对齐；不在手动滚动时返回 null */
  private updateManual(dt: number, now: number, autoScroll: number, total: number): number | null {
    const manual = this.manual
    if (!manual)
      return null
    const min = -this.containerHeight * this.alignPosition
    const max = Math.max(min, total - this.containerHeight * this.alignPosition)
    if (!manual.touching && manual.velocity !== 0) {
      manual.offset += manual.velocity * dt
      manual.velocity *= LYRIC_INERTIA_DECAY_PER_S ** dt
      if (Math.abs(manual.velocity) < INERTIA_MIN_VELOCITY)
        manual.velocity = 0
      manual.until = now + LYRIC_USER_SCROLL_HOLD_MS
    }
    manual.offset = Math.min(max, Math.max(min, manual.offset))
    if (!manual.touching && manual.velocity === 0 && now >= manual.until) {
      this.manual = null
      return autoScroll
    }
    return manual.offset
  }

  /** 在 paint 写入任何样式前集中读取即将触发消散/破碎的字符几何，避免读写交错强迫同步布局 */
  private collectDebrisReads(timeMs: number): Map<HTMLElement, DebrisMeasured> | null {
    const rhythm = rhythmContext(this.rhythm)
    const fadeMs = dissolveFadeMs(rhythm)
    let box: DOMRect | null = null
    let reads: Map<HTMLElement, DebrisMeasured> | null = null
    for (const view of this.views) {
      const y = view.y.position
      const visible = y + view.height > -LYRIC_OVERSCAN_PX && y < this.containerHeight + LYRIC_OVERSCAN_PX
      if (!visible || view.emphasis.length === 0 || view.item.kind !== 'line')
        continue
      for (const { group, chars } of view.emphasis) {
        if (group.factor <= 0 || (group.effect !== 'dissolve' && group.effect !== 'shatter'))
          continue
        for (let ci = 0; ci < chars.length; ci++) {
          const ch = chars[ci]
          const at = group.effect === 'dissolve'
            ? dissolveState(group.start, group.end, ci, chars.length, timeMs, this.seekAt, fadeMs).at
            : shatterState(group.end, timeMs, this.seekAt).at
          if (timeMs < at || ch.debrisAt === at || timeMs - at >= 300)
            continue
          box ??= this.container.getBoundingClientRect()
          const st = getComputedStyle(ch.el)
          const colorStr = st.color !== 'rgba(0, 0, 0, 0)' ? st.color : (st.getPropertyValue('--lyric-color').trim() || '#fff')
          reads ??= new Map()
          reads.set(ch.el, {
            box,
            rect: ch.el.getBoundingClientRect(),
            offsetHeight: ch.el.offsetHeight,
            fontStyle: st.fontStyle,
            fontWeight: st.fontWeight,
            fontSize: st.fontSize,
            fontFamily: st.fontFamily,
            colorStr,
          })
        }
      }
    }
    return reads
  }

  private paint(timeMs: number, now: number, detail: boolean) {
    const focus = this.state.focus
    const spot = this.spot
    const hdrDim = this.display.hdr ? HDR_BRIGHTNESS.dim : 1
    const scrolling = this.manual != null && !this.options.strip
    // 高亮行内未唱词保持基础对比度；手动滚动期间非激活行整体提亮便于浏览
    const wordDimAlpha = (this.lyrics.wordTimed ? LYRIC_INACTIVE_ALPHA : LYRIC_INACTIVE_ALPHA_LINE_TIMED) * hdrDim
    const inactiveAlpha = (scrolling
      ? (this.lyrics.wordTimed ? LYRIC_SCROLL_INACTIVE_ALPHA : LYRIC_SCROLL_INACTIVE_ALPHA_LINE_TIMED)
      : (this.lyrics.wordTimed ? LYRIC_INACTIVE_ALPHA : LYRIC_INACTIVE_ALPHA_LINE_TIMED)) * hdrDim
    const blurFactor = (this.narrow ? LYRIC_BLUR_NARROW_FACTOR : 1) * (this.options.compact ? COMPACT_BLUR_FACTOR : 1)
    const noBlur = this.reducedMotion || this.manual != null
    const feather = LYRIC_FEATHER_EM * this.fontSize

    // 视觉行号：跳过折叠隐藏中的间奏与背景人声，避免虚拟高度为 0 的条目拉大行距模糊档位
    const visualIndex: number[] = []
    let visibleIdx = 0
    for (let i = 0; i < this.views.length; i++) {
      visualIndex.push(visibleIdx)
      const view = this.views[i]
      const hiddenCollapsed = view.item.kind === 'interlude'
        ? this.state.interlude !== i
        : (!this.options.strip && view.owner >= 0 && !this.isBgExpanded(i) && (view.expand?.position ?? 0) < 0.02)
      if (!hiddenCollapsed)
        visibleIdx++
    }
    const focusVisual = visualIndex[focus] ?? 0
    const debrisReads = detail && this.display.effects && !this.reducedMotion ? this.collectDebrisReads(timeMs) : null

    for (let i = 0; i < this.views.length; i++) {
      const view = this.views[i]
      const y = view.y.position
      const visible = y + view.height > -LYRIC_OVERSCAN_PX && y < this.containerHeight + LYRIC_OVERSCAN_PX
      // 保留已测高度、时间轴与节点身份，长曲仅挂载视口及预滚区的逐字内容。
      if (visible) {
        this.restoreWords(view)
      }
      else if (!view.parked && this.views.length > 40 && view.main && view.words.length && view.height > 0 && this.containerWidth > 0) {
        view.parked = view.el.ownerDocument.createDocumentFragment()
        while (view.main.firstChild)
          view.parked.append(view.main.firstChild)
      }
      if (visible !== view.visible) {
        view.visible = visible
        view.el.style.visibility = visible ? '' : 'hidden'
      }
      if (!this.options.strip && visible !== view.willChange) {
        view.willChange = visible
        view.el.style.willChange = visible ? 'transform' : ''
      }
      if (!visible)
        continue

      const scale = view.scale.position
      const x = view.x.position
      const rot = view.rot.position
      // 弹簧停稳后跳过数值格式化，仍保留亚像素变化时的字符串比较。
      const pose = view.paintedPose ??= { x, y, scale, rot }
      if (!view.transform || pose.x !== x || pose.y !== y || pose.scale !== scale || pose.rot !== rot) {
        pose.x = x
        pose.y = y
        pose.scale = scale
        pose.rot = rot
        const xStr = Math.abs(x) < 0.02 ? '0' : `${x.toFixed(2)}px`
        const rotStr = Math.abs(rot) < 0.02 ? '' : ` rotate(${rot.toFixed(2)}deg)`
        const transform = `translate3d(${xStr}, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})${rotStr}`
        if (transform !== view.transform) {
          view.transform = transform
          view.el.style.transform = transform
        }
      }

      const item = view.item
      if (item.kind === 'line') {
        const active = this.isLineRenderActive(i)
        const hdrExiting = view.hdrExitStart != null
        const hdrExitWeight = hdrExiting ? (1 - Math.min(1, Math.max(0, (now - view.hdrExitStart!) / HDR_EXIT_MS))) ** 2 : 0
        const liftExiting = view.liftExitStart != null
        const liftExitWeight = liftExiting ? (1 - Math.min(1, Math.max(0, (now - view.liftExitStart!) / 220))) ** 2 : 0
        const offset = visualIndex[i] - focusVisual
        const hovered = !this.options.strip && i === this.hoveredView
        // 稳态字色与模糊（spot=0）：仅在激活态、行距档位、悬停或手动滚动切换时更新，
        // 聚光灯渐入/渐出期间通过合成层 opacity 压暗其余行，避免逐帧改写 8～12 行模糊文字的 color/filter 引发移动端全屏重光栅化
        const steady = lineAppearance({
          active,
          distance: Math.abs(offset),
          past: offset < 0,
          hovered,
          spotted: i === this.spotView,
          spot: 0,
          inactiveAlpha,
          blurFactor,
          noBlur,
        })
        const { alpha } = spot > 0
          ? lineAppearance({
              active,
              distance: Math.abs(offset),
              past: offset < 0,
              hovered,
              spotted: i === this.spotView,
              spot,
              inactiveAlpha,
              blurFactor,
              noBlur,
            })
          : steady
        const spotDimFactor = spot > 0 && steady.alpha > 0 && alpha < steady.alpha - 0.001
          ? alpha / steady.alpha
          : 1
        let lineOpacity = ''
        if (this.options.strip && view.owner >= 0) {
          lineOpacity = this.stripSlots.has(i) ? '' : '0'
        }
        else if (!this.options.strip && view.owner >= 0) {
          lineOpacity = (0.75 * (view.expand?.position ?? 0) * spotDimFactor).toFixed(3)
        }
        else if (spotDimFactor < 0.999) {
          lineOpacity = spotDimFactor.toFixed(3)
        }
        if (lineOpacity !== view.opacity) {
          view.opacity = lineOpacity
          view.el.style.opacity = lineOpacity
        }
        const color = lyricColor(Math.round(steady.alpha * 100) / 100)
        if (color !== view.color) {
          view.color = color
          view.el.style.color = color
        }
        // HDR 高光下在唱或处于 0.4s 退场窗口内的行不加模糊：background-clip: text 与 filter: blur 叠加在离屏纹理上会闪出白色矩形
        const filter = steady.blur > 0 && !(this.display.hdr && (active || view.active || hdrExiting)) ? `blur(${steady.blur.toFixed(1)}px)` : ''
        if (filter !== view.filter) {
          view.filter = filter
          view.el.style.filter = filter
        }
        // 横向滚动只改合成层，逐帧更新；只算此刻在容器内的行
        if (view.marquee && y + view.height > 0 && y < this.containerHeight)
          this.paintMarquee(view.marquee, view.el, (view.half ? this.containerWidth / 2 : this.containerWidth) - view.marquee.padding, timeMs)
        // 聚光灯亮起时，仅边缘光丝淡出让路；切换胶囊不消失，通过反向缩放保持 1x 视觉尺寸并跟随行位置移动
        if (view.edge) {
          const edgeAlpha = i === this.spotView && spot > 0 ? Math.max(0, 1 - spot * 1.25) : 1
          const nextEdgeOpacity = edgeAlpha < 0.999 ? edgeAlpha.toFixed(3) : ''
          if (nextEdgeOpacity !== view.edgeOpacity) {
            view.edgeOpacity = nextEdgeOpacity
            view.edge.style.opacity = nextEdgeOpacity
          }
        }
        if (view.singerPill) {
          const clampCenter = view.singerPill.classList.contains('lyric-singer--clamp-center')
          const invScale = scale > 1.0005 ? `scale(${(1 / scale).toFixed(4)})` : ''
          const nextSingerTransform = clampCenter
            ? (invScale ? `translateX(-50%) ${invScale}` : '')
            : invScale
          if (nextSingerTransform !== view.singerTransform) {
            view.singerTransform = nextSingerTransform
            view.singerPill.style.transform = nextSingerTransform
          }
        }
        const lineNeedsDetail = detail || active !== view.active || hdrExiting || view.hdrExiting || liftExiting || view.liftExiting
        if (!lineNeedsDetail)
          continue
        // 与下面的逐字样式在同一帧切换（HDR 高光的字色由类名决定，见 lyric-player.css）
        if (active !== view.active) {
          view.active = active
          view.el.classList.toggle('lyric-line--active', active)
        }
        if (hdrExiting !== view.hdrExiting) {
          view.hdrExiting = hdrExiting
          view.el.classList.toggle('lyric-line--hdr-exit', hdrExiting)
        }
        view.liftExiting = liftExiting
        const linePeakGain = view.hdrExitFromSpot ? this.spotGain() : HDR_BRIGHTNESS.lyric
        if (!this.lyrics.wordTimed && view.main) {
          const endAlpha = hdrExitEndAlpha(alpha, linePeakGain)
          const nextAlpha = endAlpha + (1 - endAlpha) * hdrExitWeight
          const mainOpacity = hdrExiting && nextAlpha < 0.9995 ? nextAlpha.toFixed(3) : ''
          if (mainOpacity !== view.mainOpacity) {
            view.mainOpacity = mainOpacity
            view.main.style.opacity = mainOpacity
          }
        }
        // 在唱或处于 0.4s HDR 退场窗口内的点题句保持聚光灯档位素材（脱离这两个类名时必须撤下，见 lyric-player.css）
        const spotlit = (active && i === this.hdrSpotView) || (hdrExiting && view.hdrExitFromSpot)
        if (spotlit !== view.spotlit) {
          view.spotlit = spotlit
          view.el.classList.toggle('lyric-line--spot', spotlit)
        }
        const hdrExit = hdrExiting ? { weight: hdrExitWeight, targetAlpha: alpha, dimAlpha: wordDimAlpha, lineGain: linePeakGain } : null
        // 退场最后一帧仍需清除遮罩和位移。强调特效有独立时间轴，不能随普通词休眠。
        const wordsIdle = !active && !hdrExit && !liftExiting
        if (view.words.length && (!wordsIdle || !view.wordsIdle))
          this.paintWords(view, active, timeMs + LYRIC_ANIMATION_HEADSTART_MS, feather, wordDimAlpha, hdrExit, liftExitWeight)
        view.wordsIdle = wordsIdle
        if (view.emphasis.length > 0) {
          if (this.display.effects && !this.reducedMotion)
            this.paintEmphasis(view, active, timeMs, hdrExit, liftExitWeight, debrisReads)
          else
            this.resetEmphasis(view)
        }
      }
      else if (item.kind === 'interlude') {
        const expand = view.expand?.position ?? 0
        const opacity = expand.toFixed(3)
        if (opacity !== view.opacity) {
          view.opacity = opacity
          view.el.style.opacity = opacity
        }
        // 间奏圆点：依次淡入、按拍倒计时点亮、呼吸，结束前放大后收拢在人声进入的那一拍（见 interlude.ts）；减少动态效果时只保留透明度
        const dots = interludeDots(item.start, item.end, timeMs, view.dots.length, rhythmContext(this.rhythm))
        view.dots.forEach((dot, index) => {
          const state = dots[index]
          const opacity = state.opacity.toFixed(3)
          const transform = this.reducedMotion ? '' : `scale(${state.scale.toFixed(3)})`
          if (dot.style.opacity !== opacity)
            dot.style.opacity = opacity
          if (dot.style.transform !== transform)
            dot.style.transform = transform
        })
      }
      else {
        const color = lyricColor(i === focus ? LYRIC_FOOTER_FOCUSED_ALPHA : LYRIC_FOOTER_ALPHA)
        if (color !== view.color) {
          view.color = color
          view.el.style.color = color
        }
      }
    }
  }

  /**
   * 单行条的横向滚动：超出宽度的行跟随演唱位置（逐行歌词按行进度，逐字歌词沿舒适走廊拉紧弦并做 C² 平滑）滚动，
   * 两侧按是否还有内容渐隐；唱完的行停在末尾，随弹簧移出时仍露出结尾。减少动态效果时不滚动，只渐隐右侧
   */
  private paintMarquee(marquee: StripMarquee, el: HTMLElement, containerWidth: number, timeMs: number) {
    const overflow = marquee.contentWidth - containerWidth
    let offset = 0
    if (overflow > 0 && !this.reducedMotion) {
      const words = marquee.line.words
      const useWordTiming = this.lyrics.wordTimed
        && marquee.boxes.length === words.length
        && words.length > 0
        && words.some(word => word.end > word.start)
      if (useWordTiming) {
        if (marquee.knots == null || marquee.knotsWidth !== containerWidth) {
          marquee.knots = getWordMarqueeKnots(words, marquee.boxes, containerWidth, overflow)
          marquee.knotsWidth = containerWidth
        }
        offset = evaluateMarqueeKnots(marquee.knots, timeMs)
      }
      else {
        offset = getLyricMarqueeOffset({
          line: marquee.line,
          nextLineStartTime: marquee.nextStart,
          currentTimeMs: timeMs,
          containerWidth,
          contentWidth: marquee.contentWidth,
        })
      }
    }
    const transform = offset > 0 ? `translate3d(${(-offset).toFixed(2)}px, 0, 0)` : ''
    if (transform !== marquee.transform) {
      marquee.transform = transform
      marquee.scrollEl.style.transform = transform
    }
    const mask = overflow > 0 ? stripFadeMask(offset > 0.5, offset < overflow - 0.5) : ''
    if (mask !== marquee.mask) {
      marquee.mask = mask
      el.style.maskImage = mask
      el.style.setProperty('-webkit-mask-image', mask)
    }
  }

  /**
   * 逐字擦除：高亮行的每个词按演唱进度用带羽化边缘的遮罩揭示，演唱中的词轻微上浮；不高亮时清除。
   * 只有正在唱的词用遮罩，还没唱到的词改用等效的整体不透明度压暗：每个遮罩都要单独离屏绘制，
   * 整行都挂着遮罩时，正在唱的词每帧重绘都会连带重绘这些遮罩（实测去掉遮罩后 GPU 进程主线程约少 3.4 个百分点）
   */
  private paintWords(
    view: ItemView,
    active: boolean,
    timeMs: number,
    feather: number,
    dimAlpha: number,
    hdrExit: { weight: number, targetAlpha: number, dimAlpha: number, lineGain: number } | null = null,
    liftExitWeight = 0,
  ) {
    const bg = view.item.kind === 'line' && Boolean(this.lyrics.lines[view.item.line]?.isBackground)
    const motionSpec = this.wordMotion
    const wordFloatEm = motionSpec ? motionSpec.wordFloatEm : LYRIC_WORD_FLOAT_EM
    const bounceBell = motionSpec ? motionSpec.bounceBell : 0
    const floatPx = wordFloatEm * this.fontSize * (bg ? 2 : 1)
    const liftCurve = (p: number) => easeOut(p) + (bounceBell > 0 ? Math.sin(p * Math.PI) * bounceBell : 0)
    const effectsOn = this.display.effects && !this.reducedMotion
    const wordEndAlpha = hdrExit ? hdrExitEndAlpha(hdrExit.targetAlpha, hdrExit.lineGain) : 0
    const exitWeight = hdrExit ? hdrExit.weight : liftExitWeight
    const dimOpacity = String(dimAlpha)
    let finalLift: string | undefined
    for (const word of view.words) {
      let mask = ''
      let maskPos = ''
      let opacity = ''
      let transform = ''
      const width = word.width - word.pad * 2
      const outerLifts = !this.reducedMotion && word.lifts && (!word.emphasized || !effectsOn)
      if (active && width > 0) {
        const progress = getWordProgress(word.word.start, word.word.end, timeMs)
        if (progress <= 0) {
          if (word.opacity === dimOpacity && !word.mask && !word.transform)
            continue
          opacity = dimOpacity
        }
        else if (progress < 1) {
          // 遮罩按像素定位：强调词四周有内边距，揭示位置从内边距之后算起；静态渐变图只写一次，每帧仅更新 maskPosition
          const x = word.pad + progress * (width + feather)
          if (word.width <= 960) {
            mask = getStaticWordMask(dimAlpha, feather)
            maskPos = `${(Math.round((x - feather - WORD_MASK_SOLID_PX) * 2) / 2).toFixed(1)}px 0px`
          }
          else {
            mask = `linear-gradient(90deg, #000 ${(x - feather).toFixed(1)}px, rgb(0 0 0 / ${dimAlpha}) ${x.toFixed(1)}px)`
          }
        }
        if (outerLifts && progress > 0) {
          if (progress === 1) {
            finalLift ??= `translateY(${(-floatPx * liftCurve(1)).toFixed(2)}px)`
            transform = finalLift
          }
          else {
            transform = `translateY(${(-floatPx * liftCurve(progress)).toFixed(2)}px)`
          }
        }
      }
      else {
        const progress = (hdrExit && !word.split) || (outerLifts && exitWeight > 0)
          ? getWordProgress(word.word.start, word.word.end, timeMs)
          : 0
        if (hdrExit && !word.split) {
          const startAlpha = dimAlpha + (1 - dimAlpha) * progress
          const nextAlpha = wordEndAlpha + (startAlpha - wordEndAlpha) * hdrExit.weight
          opacity = nextAlpha < 0.9995 ? nextAlpha.toFixed(3) : ''
        }
        if (outerLifts && exitWeight > 0 && progress > 0) {
          const dy = -floatPx * liftCurve(progress) * exitWeight
          if (Math.abs(dy) >= 0.02)
            transform = `translateY(${dy.toFixed(2)}px)`
        }
      }
      if (mask !== word.mask) {
        word.mask = mask
        word.el.style.maskImage = mask
        word.el.style.setProperty('-webkit-mask-image', mask)
        const sized = maskPos ? `${WORD_MASK_WIDTH_PX}px 100%` : ''
        const repeat = maskPos ? 'no-repeat' : ''
        word.el.style.maskSize = sized
        word.el.style.setProperty('-webkit-mask-size', sized)
        word.el.style.maskRepeat = repeat
        word.el.style.setProperty('-webkit-mask-repeat', repeat)
      }
      if (maskPos !== word.maskPos) {
        word.maskPos = maskPos
        word.el.style.maskPosition = maskPos
        word.el.style.setProperty('-webkit-mask-position', maskPos)
      }
      if (opacity !== word.opacity) {
        word.opacity = opacity
        word.el.style.opacity = opacity
      }
      if (transform !== word.transform) {
        word.transform = transform
        word.el.style.transform = transform
      }
    }
  }

  /**
   * 强调特效（参考 AMLL 与 StarryPlayer）：组内的字依次错开，按起落曲线放大、发光并上浮；
   * swell 放大 + 辉光 + 上浮，glow 只发光（几乎不放大），wave 不发光、逐字波浪上浮，
   * shake 演唱时快速细微地抖动（带长音时为颤音：先放大，唱了一会儿后整个词起伏颤动，见 vibrato.ts），
   * focus 在高亮行内先模糊、唱到时变清晰。强度 factor 决定幅度，为 0 时不做动效。
   * 带下划线字形的组：每个字在自己所在音节的演唱时段内从左到右画出下划线（与逐字擦除同步）
   * 指定了颜色的组：字随演出逐渐上色（辉光也用该颜色），唱过后在高亮行内保留部分颜色
   */
  /** 点题句的 HDR 亮度：单行条（灵动岛）与播放器页、悬浮小窗分开配置 */
  private spotGain() {
    return this.options.strip ? HDR_BRIGHTNESS.stripSpotlight : HDR_BRIGHTNESS.spotlight
  }

  private paintEmphasis(
    view: ItemView,
    active: boolean,
    timeMs: number,
    hdrExit: { weight: number, targetAlpha: number, dimAlpha: number } | null = null,
    liftExitWeight = 0,
    debrisReads: Map<HTMLElement, DebrisMeasured> | null = null,
  ) {
    const bg = view.item.kind === 'line' && Boolean(this.lyrics.lines[view.item.line]?.isBackground)
    const motionSpec = this.wordMotion
    const wordFloatEm = motionSpec ? motionSpec.wordFloatEm : LYRIC_WORD_FLOAT_EM
    const bounceBell = motionSpec ? motionSpec.bounceBell : 0
    // 强调词单字共享与普通词完全一致的演唱上浮基线（唱完后保持在同一上浮高度，直到整行结束随 liftExitWeight / hdrExit 平滑回落）
    const floatPx = wordFloatEm * this.fontSize * (bg ? 2 : 1)
    const charEmPx = this.fontSize * (bg ? 0.7 : 1)
    const liftCurve = (p: number) => easeOut(p) + (bounceBell > 0 ? Math.sin(p * Math.PI) * bounceBell : 0)
    const baseLiftWeight = active ? 1 : (hdrExit ? hdrExit.weight : liftExitWeight)
    // 聚光灯下的点题句：辉光与字的放大随聚光灯强度收敛（见 SPOTLIGHT_EMPHASIS_GLOW）
    const spot = this.views[this.spotView] === view ? this.spot : 0
    // HDR 高光：正在唱或处于 0.4s 退场窗口内的行里强调词的字由静态 HDR 素材绘制，退场期间不换素材、仅通过单字 opacity 平滑降到 SDR 亮度
    const hdrExiting = !active && hdrExit != null
    const hdr = this.display.hdr && (active || hdrExiting)
    const hdrGain = (active ? this.views[this.hdrSpotView] === view : view.hdrExitFromSpot) ? this.spotGain() : HDR_BRIGHTNESS.emphasis
    const charEndAlpha = hdrExit ? hdrExitEndAlpha(hdrExit.targetAlpha, hdrGain) : 0
    const glowScale = 1 - (1 - SPOTLIGHT_EMPHASIS_GLOW) * spot
    const growScale = 1 - (1 - SPOTLIGHT_EMPHASIS_SCALE) * spot
    // 柔光持续到这一行结束
    const lineEnd = view.item.kind === 'line' ? this.lyrics.lines[view.item.line]?.end ?? 0 : 0
    for (const emphasisItem of view.emphasis) {
      const { group, chars, isRuby } = emphasisItem
      if (isRuby && !this.display.showRomanization) {
        if (!emphasisItem.wasHidden) {
          emphasisItem.wasHidden = true
          this.resetEmphasisChars(chars)
        }
        continue
      }
      emphasisItem.wasHidden = false
      // 特效节奏：跟随节拍时由拍点驱动（心跳、重音、柔光呼吸、波浪、抖动的调幅、流光），固定快慢时按固定周期；
      // 起落曲线、消散的时长按基准周期 T_b 换算（见 rhythm/effects.ts）
      const rhythm = rhythmContext(this.rhythm)
      const pace = nearestFixedPace(rhythm)
      const duration = Math.max(LYRIC_EMPHASIS_MIN_MS, group.end - group.start) * envelopeScale(rhythm)
      const f = group.factor
      const count = chars.length
      const wave = group.effect === 'wave'
      const tintColor = group.color ? LYRIC_COLORS[group.color] : null
      // 下划线：每个字在自己所在音节的演唱时段内从左到右画出，与逐字擦除同步
      const lined = group.styles?.includes('underline')
      // 波浪的字间错开更明显
      const stagger = (duration * (wave ? 1 / 1.5 : EMPHASIS_STAGGER_RATIO)) / Math.max(1, count)
      // 长音：放大到峰值后保持到长音唱完再收住；颤音从延迟后渐强，随长音结束收住
      const hold = group.effect === 'shake' && group.hold ? holdVibrato(group.hold, timeMs, pace) : null
      // 流光的光带位置、心跳的强度、放大的拍上重音、柔光的门控与呼吸、抖动的调幅（整个词同步）；波浪每个字一个上浮
      const shine = group.effect === 'shimmer' && (active || hdrExiting || !view.filter) ? shimmerCenter(rhythm, group.start, timeMs, count) : null
      const beat = group.effect === 'heartbeat' ? heartbeatLevel(rhythm, group.start, group.end, timeMs) : 0
      const accent = group.effect === 'swell' ? swellAccent(rhythm, group.start, timeMs) : 0
      const breath = group.effect === 'glow' ? glowLevel(rhythm, group.start, lineEnd || group.end, timeMs) : null
      const waves = wave ? waveLevels(rhythm, group.start, group.end, count, timeMs) : null
      const kick = group.effect === 'shake' && !hold ? shakeLevel(rhythm, group.start, group.start + duration, timeMs) : 0
      chars.forEach((char, i) => {
        const begin = group.start + stagger * i
        let v = swellCurve((timeMs - begin) / duration)
        if (hold && timeMs >= begin + duration / 2)
          v = Math.max(v, hold.release)
        const vibrato = hold?.amount ?? 0
        const charProgress = getWordProgress(char.start, char.end, timeMs + LYRIC_ANIMATION_HEADSTART_MS)
        const baseLiftPx = !isRuby && !this.reducedMotion && charProgress > 0 && baseLiftWeight > 0
          ? -floatPx * liftCurve(charProgress) * baseLiftWeight
          : 0
        let transform = ''
        let shadow = ''
        let color = ''
        let filter = ''
        let line = ''
        let background = ''
        let bgColor = ''
        let opacity = ''
        let drift = 0
        let crack = 0
        let tint = 0
        let shineX = ''
        if (group.effect === 'dissolve' && f > 0) {
          // 消散：字唱完后淡出、变虚并向右飘，同时生成颗粒；过一会儿慢慢恢复
          const dissolve = dissolveState(group.start, group.end, i, count, timeMs, this.seekAt, dissolveFadeMs(rhythm))
          if (timeMs < dissolve.at) {
            char.debrisAt = null
          }
          else if (char.debrisAt !== dissolve.at && timeMs - dissolve.at < 300) {
            char.debrisAt = dissolve.at
            this.debris.spawn(char.el, debrisReads?.get(char.el))
          }
          if (dissolve.amount > 0.002) {
            opacity = (1 - dissolve.amount).toFixed(3)
            const blurPx = Math.round(dissolve.amount * 0.08 * this.fontSize * 2.5) / 2.5
            if (blurPx > 0)
              filter = `blur(${blurPx.toFixed(1)}px)`
            drift = dissolve.amount * 0.15
          }
        }
        if (group.effect === 'shatter' && f > 0) {
          // 破碎：整个词唱完的一瞬间一起碎掉，字隐去、由碎屑层画出碎片；碎之前字细微地颤；过一会儿慢慢恢复
          const shatter = shatterState(group.end, timeMs, this.seekAt)
          if (timeMs < shatter.at) {
            char.debrisAt = null
          }
          else if (char.debrisAt !== shatter.at && timeMs - shatter.at < 300) {
            char.debrisAt = shatter.at
            this.debris.shatter(char.el, count > 1 ? (i / (count - 1)) * 2 - 1 : 0, debrisReads?.get(char.el))
          }
          if (shatter.amount > 0.002)
            opacity = (1 - shatter.amount).toFixed(3)
          crack = shatter.crack
        }
        if (lined)
          line = Math.min(1, Math.max(0, (timeMs - char.start) / Math.max(1, char.end - char.start))).toFixed(2)
        if (group.effect === 'focus' && active && f > 0) {
          // 对焦窗口锚定单字自身演唱时段：开唱前 180ms 起由虚对焦，在单字唱中即完全清晰并切入 HDR，杜绝唱完后才逐字滞后蹦出 HDR
          const focusStart = char.start - EMPHASIS_FOCUS_LEAD_MS
          const focusRatio = hdr ? 0.45 : 0.7
          const focusSpan = Math.max(
            150,
            Math.min(
              Math.max(150, char.end - focusStart),
              EMPHASIS_FOCUS_LEAD_MS + Math.max(40, (char.end - char.start) * focusRatio),
            ),
          )
          const clear = Math.min(1, Math.max(0, (timeMs - focusStart) / focusSpan))
          const blurPx = Math.round((1 - clear) * (0.05 + 0.07 * f) * this.fontSize * 2.5) / 2.5
          if (blurPx > 0)
            filter = `blur(${blurPx.toFixed(1)}px)`
        }
        if (tintColor) {
          tint = Math.max(v * EMPHASIS_TINT_PEAK, (active || hdrExiting) && timeMs >= begin ? EMPHASIS_TINT_HOLD : 0)
          if (tint > 0.005) {
            const tintPct = Math.round(tint * 20) * 5
            color = `color-mix(in srgb, ${tintColor} ${tintPct}%, currentColor)`
          }
        }
        // factor 为 0 的组（唱得太快的标注短语）只保留颜色、字体与字形（上浮已由 paintWords 统一驱动）；
        // 非零强度强调组在已唱词基础高度 baseLiftPx 之上叠加各自的放大/波浪/抖动增量，唱完后平稳停留在同一上浮基线
        const rise = waves?.[i] ?? 0
        const hasBaseLift = Math.abs(baseLiftPx) >= 0.02
        if (f > 0 && (hasBaseLift || v > 0 || (breath?.gate ?? 0) > 0 || rise > 0)) {
          let scale = 1
          let x = 0
          let yEm = 0
          let glow = 0
          let radius = 0.3
          if (group.effect === 'swell') {
            // 起落曲线上叠加拍上的重音；左右两侧的字向外轻推
            const k = v * (1 + rhythm.params.swell.gain * accent)
            scale = 1 + k * 0.14 * f
            x = -k * 0.03 * f * (count / 2 - i - 0.5)
            yEm -= k * 0.025 * f
            glow = v * (0.25 + 0.45 * f) * (1 + 0.4 * accent)
          }
          else if (group.effect === 'glow' && breath) {
            // 从开唱到行尾随拍呼吸
            scale = 1 + breath.gate * breath.y * 0.04 * f
            glow = breath.gate * (0.35 + 0.5 * f) * (0.3 + 0.7 * breath.y)
            radius = 0.45
          }
          else if (group.effect === 'shake' && hold) {
            // 长音：同 swell 放大；颤音时整个词同步起伏（字间略有相位差），像音高的起伏
            const wobble = vibratoWave(timeMs, hold.onset, i, pace)
            scale = 1 + v * 0.14 * f + wobble * vibrato * 0.02 * f
            x = -v * 0.03 * f * (count / 2 - i - 0.5) + Math.cos(2 * Math.PI * PACE.vibratoHz[pace] * 2 * (timeMs - hold.onset) / 1000 + i) * vibrato * 0.008 * f
            yEm -= v * 0.025 * f + wobble * vibrato * 0.035 * f
            glow = v * (0.25 + 0.45 * f) + vibrato * 0.12 * f
          }
          else if (group.effect === 'shake') {
            // 每个字的相位不同；幅度随起落曲线，并在拍上「踢」一下再衰减
            const amp = v * (0.35 + 0.65 * kick)
            const phase = (timeMs - begin) / shakeCarrierMs(rhythm)
            x = Math.sin(phase * 2.3 + i * 1.7) * 0.035 * f * amp
            yEm += Math.cos(phase * 1.9 + i * 1.3) * 0.025 * f * amp
            scale = 1 + amp * 0.06 * f
            glow = amp * (0.15 + 0.25 * f)
          }
          else if (group.effect === 'focus') {
            scale = 1 + v * 0.05 * f
            yEm -= v * 0.015 * f
            glow = v * (0.2 + 0.3 * f)
            radius = 0.4
          }
          else if (group.effect === 'heartbeat') {
            // 心跳：整个词随双拍放大，左右的字向外轻推，辉光随拍闪
            scale = 1 + v * 0.04 * f + beat * 0.16 * f
            x = (i - (count - 1) / 2) * beat * 0.06 * f
            yEm -= beat * 0.018 * f
            glow = v * (0.2 + 0.2 * f) + beat * (0.3 + 0.35 * f)
          }
          else if (group.effect === 'shimmer' || group.effect === 'dissolve' || group.effect === 'shatter') {
            scale = 1 + v * 0.04 * f
            yEm -= v * 0.015 * f
            glow = shine == null ? v * (0.25 + 0.3 * f) : 0
          }
          else {
            // 波浪：在演唱上浮基线上叠加一拍内从首字走到末字的波峰，波峰过后平稳停留在已唱上浮基线
            yEm -= rise * (0.06 + 0.12 * f)
            scale = 1 + rise * 0.05 * f
          }
          scale = 1 + (scale - 1) * growScale
          glow *= glowScale
          const totalYPx = baseLiftPx + yEm * charEmPx
          if (Math.abs(x) >= 0.001 || Math.abs(totalYPx) >= 0.02 || Math.abs(scale - 1) >= 0.001)
            transform = `translate(${x.toFixed(3)}em, ${totalYPx.toFixed(2)}px) scale(${scale.toFixed(3)})`
          // 辉光强度按 4% 阶梯量化：减少不可见的细微变化触发移动端逐字高斯阴影重绘
          const glowPercent = Math.round(glow * 25) * 4
          if (glowPercent > 0)
            shadow = `0 0 ${radius}em color-mix(in srgb, ${tintColor ?? 'var(--lyric-glow, var(--lyric-accent, var(--lyric-color, #fff)))'} ${glowPercent}%, transparent)`
        }
        if (drift > 0)
          transform = `${transform} translateX(${drift.toFixed(3)}em)`.trim()
        if (crack > 0) {
          // 碎之前的颤：每个字相位不同，越接近碎越明显
          transform = `${transform} translate(${(Math.sin(timeMs * 0.09 + i * 1.7) * 0.03 * crack).toFixed(3)}em, ${(Math.cos(timeMs * 0.11 + i) * 0.02 * crack).toFixed(3)}em)`.trim()
        }
        // 流光光带半宽为 0.4 字宽（含 105deg 倾角余量仅覆盖 pos ∈ [-65, 165]），仅在光带实际扫过当前字时启用双层背景与位移，消除其余 80% 单字的 WebKit 字形裁剪重绘
        const rawPos = shine != null ? (shine - i) * 100 : -999
        const bandOverlapsChar = rawPos > -65 && rawPos < 165
        const canShine = shine != null && bandOverlapsChar && !(hdr && hdrExiting && !char.shine)
        let usedHdrBg = false
        if (canShine) {
          const pos = Math.round(rawPos / 2) * 2
          if (hdr && hdrExiting && char.shine && char.background) {
            background = char.background
            shineX = shimmerPosition(pos)
            usedHdrBg = true
          }
          else {
            const hdrBase = hdr ? hdrTint(tintColor, tint) : null
            const strip = hdrBase ? hdrShimmerUrl(hdrBase, hdrGain, HDR_SHINE_COLOR, Math.max(HDR_BRIGHTNESS.shimmer, hdrGain)) : null
            const baseUrl = hdrBase ? hdrColorUrl(hdrBase, hdrGain) : null
            if (strip && baseUrl) {
              background = `url("${strip}"), url("${baseUrl}")`
              shineX = shimmerPosition(pos)
              usedHdrBg = true
            }
            else {
              const base = color ? color.replace('currentColor', 'var(--lyric-color, #fff)') : 'var(--lyric-color, #fff)'
              background = SDR_SHIMMER_IMAGE
              bgColor = base
              shineX = shimmerPosition(pos)
            }
          }
          color = 'transparent'
          shadow = ''
        }
        else if (hdr && !filter) {
          // 字的颜色改由 HDR 素材绘制、裁剪到字形（见 lyric-player.css）。模糊期间（消散淡出或 focus 显影前段）走轻量 SDR 字色，
          // 显影清晰后切入 HDR，避免在十几个单字上同时叠加 filter: blur() 与 16 位 cICP background-clip: text 造成 iOS WebKit 掉帧。
          // 跨行退场期间直接复用激活态已解码的素材（若流光刚扫完则取已在第二层解码的底色素材），杜绝 WebKit 异步解码空帧闪烁
          if (hdrExiting && char.background) {
            const commaIdx = char.shine ? char.background.indexOf(', url(') : -1
            background = commaIdx >= 0 ? char.background.slice(commaIdx + 2) : char.background
            color = 'transparent'
            shadow = ''
            usedHdrBg = true
          }
          else {
            const url = hdrColorUrl(hdrTint(tintColor, tint), hdrGain)
            if (url) {
              background = `url("${url}")`
              color = 'transparent'
              shadow = ''
              usedHdrBg = true
            }
          }
        }
        if (hdrExit && usedHdrBg) {
          const startAlpha = hdrExit.dimAlpha + (1 - hdrExit.dimAlpha) * charProgress
          const exitAlpha = charEndAlpha + (startAlpha - charEndAlpha) * hdrExit.weight
          const combined = (opacity ? Number.parseFloat(opacity) : 1) * exitAlpha
          opacity = combined < 0.9995 ? combined.toFixed(3) : ''
        }
        if (transform !== char.transform) {
          char.transform = transform
          char.el.style.transform = transform
        }
        if (shadow !== char.shadow) {
          char.shadow = shadow
          char.el.style.textShadow = shadow
        }
        if (color !== char.color) {
          char.color = color
          char.el.style.color = color
        }
        if (filter !== char.filter) {
          char.filter = filter
          char.el.style.filter = filter
        }
        if (line !== char.line) {
          char.line = line
          char.el.style.setProperty('--lyric-line', line)
        }
        if (background !== char.background) {
          char.background = background
          char.el.style.backgroundImage = background
        }
        if (bgColor !== char.bgColor) {
          char.bgColor = bgColor
          char.el.style.backgroundColor = bgColor
        }
        if (shineX !== char.shine) {
          if (!shineX !== !char.shine)
            char.el.classList.toggle('lyric-char--shine', !!shineX)
          char.shine = shineX
          if (shineX)
            char.el.style.setProperty('--lyric-shine-x', shineX)
          else
            char.el.style.removeProperty('--lyric-shine-x')
        }
        if (opacity !== char.opacity) {
          char.opacity = opacity
          char.el.style.opacity = opacity
        }
      })
    }
  }

  private resetEmphasisChars(chars: CharView[]) {
    for (const char of chars) {
      if (char.transform) {
        char.transform = ''
        char.el.style.transform = ''
      }
      if (char.shadow) {
        char.shadow = ''
        char.el.style.textShadow = ''
      }
      if (char.color) {
        char.color = ''
        char.el.style.color = ''
      }
      if (char.filter) {
        char.filter = ''
        char.el.style.filter = ''
      }
      if (char.background) {
        char.background = ''
        char.el.style.backgroundImage = ''
      }
      if (char.bgColor) {
        char.bgColor = ''
        char.el.style.backgroundColor = ''
      }
      if (char.shine) {
        char.shine = ''
        char.el.classList.remove('lyric-char--shine')
        char.el.style.removeProperty('--lyric-shine-x')
      }
      if (char.opacity) {
        char.opacity = ''
        char.el.style.opacity = ''
      }
      // 不演出时下划线完整显示（CSS 默认值）
      if (char.line) {
        char.line = ''
        char.el.style.removeProperty('--lyric-line')
      }
    }
  }

  private resetEmphasis(view: ItemView) {
    for (const item of view.emphasis) {
      item.wasHidden = false
      this.resetEmphasisChars(item.chars)
    }
  }

  // ---------- 交互 ----------

  private startManual() {
    if (!this.manual) {
      const focusView = this.views[this.state.focus]
      // 从当前显示的位置开始，避免进入手动滚动时跳动
      const currentScroll = focusView ? -focusView.y.position + this.topOf(this.state.focus) : 0
      this.manual = { offset: currentScroll, velocity: 0, until: 0, touching: false }
    }
    this.manual.until = performance.now() + LYRIC_USER_SCROLL_HOLD_MS
    return this.manual
  }

  private topOf(index: number) {
    return this.computeTops().tops[index] ?? 0
  }

  private viewIndexFromTarget(target: EventTarget | null): number {
    const lineEl = (target as Element | null)?.closest?.<HTMLElement>('.lyric-line')
    if (!lineEl || !this.container.contains(lineEl))
      return -1
    return this.views.findIndex(view => view.el === lineEl && !view.collapsed)
  }

  private onWheel = (event: WheelEvent) => {
    event.preventDefault()
    const manual = this.startManual()
    const delta = event.deltaMode === 1 ? event.deltaY * 32 : event.deltaMode === 2 ? event.deltaY * this.containerHeight : event.deltaY
    manual.offset += delta
    manual.velocity = 0
    this.wake()
  }

  private onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0)
      return
    const pressed = this.viewIndexFromTarget(event.target)
    if (pressed !== this.pressedView) {
      this.pressedView = pressed
      this.wake()
    }
    // 鼠标点击用于选择歌词行；触摸与触控笔拖动滚动
    if (event.pointerType === 'mouse')
      return
    this.drag = { pointerId: event.pointerId, lastY: event.clientY, lastAt: performance.now(), moved: 0 }
    this.suppressClick = false
  }

  private onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') {
      const hovered = this.viewIndexFromTarget(event.target)
      if (hovered !== this.hoveredView) {
        this.hoveredView = hovered
        this.wake()
      }
      return
    }
    const drag = this.drag
    if (!drag || drag.pointerId !== event.pointerId)
      return
    const now = performance.now()
    const dy = event.clientY - drag.lastY
    drag.moved += Math.abs(dy)
    if (drag.moved < DRAG_CLICK_TOLERANCE_PX)
      return
    if (this.pressedView >= 0)
      this.pressedView = -1
    if (!this.manual?.touching)
      this.container.setPointerCapture?.(event.pointerId)
    const manual = this.startManual()
    manual.touching = true
    manual.offset -= dy
    const elapsed = Math.max(1, now - drag.lastAt) / 1000
    manual.velocity = -dy / elapsed
    drag.lastY = event.clientY
    drag.lastAt = now
    this.suppressClick = true
    this.wake()
  }

  private onPointerUp = (event: PointerEvent) => {
    if (this.pressedView >= 0) {
      this.pressedView = -1
      this.wake()
    }
    const drag = this.drag
    if (!drag || drag.pointerId !== event.pointerId)
      return
    this.drag = null
    if (this.manual?.touching) {
      this.manual.touching = false
      // 停顿后再松手不触发惯性
      if (performance.now() - drag.lastAt > 80)
        this.manual.velocity = 0
      this.manual.until = performance.now() + LYRIC_USER_SCROLL_HOLD_MS
      this.wake()
    }
  }

  private onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse')
      return
    let changed = false
    if (this.hoveredView >= 0) {
      this.hoveredView = -1
      changed = true
    }
    if (this.pressedView >= 0) {
      this.pressedView = -1
      changed = true
    }
    if (changed)
      this.wake()
  }

  private onClick = (event: MouseEvent) => {
    if (this.suppressClick) {
      this.suppressClick = false
      event.stopPropagation()
      event.preventDefault()
      return
    }
    const line = (event.target as Element | null)?.closest<HTMLElement>('.lyric-line')
    if (!line || !this.container.contains(line))
      return
    // 点击跳转后立即回到自动对齐
    this.manual = null
    this.options.onSeek(Number(line.dataset.start))
  }
}

import type { LyricAgent, LyricColor, LyricEffect, LyricEmphasis, LyricFont, LyricLine, LyricMood, LyricMotion, LyricNote, LyricOutro, LyricSceneName, LyricSprite, LyricTextStyle, ResolvedLyrics } from './types'
import { normalizeForMatch } from './strip-credits'

/**
 * 歌词强调特效（见 spec 8.2）：
 * - 规则（同 StarryPlayer）：按词判断，一个词唱满 1 秒、且少于 8 个字（拉丁文字还须多于 1 个字母）时强调，
 *   强度 = (min(时长, 2 秒) − 1 秒) / 1 秒。中日文用浏览器的分词（Intl.Segmenter）切词，词由若干逐字音节组成
 * - 歌词标注（后端用大模型对歌词文本做的一次性标注，见 7.2b）：挑出的短语按文本匹配到行内，只要唱满 0.6 秒即演出，
 *   并可指定特效类型、颜色、字体与字形；唱不满 0.6 秒的短语不做动效，但保留颜色、字体与字形；与标注短语重叠的规则词让位给标注。标注只引用文本，时间一律取自歌词本身
 * - 一行最后一组强调的词加强（同 AMLL），副歌行加强，副歌起点行更强；只处理逐字歌词
 * - shake 短语中唱满 1 秒的最长音节记为长音（hold），演出时先放大、唱了一会儿后整个词开始颤音
 */

export interface LyricAnnotationPhrase {
  text: string
  effect: LyricEffect
  color?: LyricColor
  font?: LyricFont
  styles?: LyricTextStyle[]
}

export interface LyricAnnotationLine {
  text: string
  /** 从 0 开始，旧版缺省时整首歌共用 */
  occurrence?: number
  mood?: LyricMood
  chorus?: boolean
  chorusStart?: boolean
  scene?: LyricSceneName
  sceneColor?: LyricColor
  // 场景持续的行数（含这一行），没有时按 SCENE_MAX_LINES
  sceneLines?: number
  phrases: LyricAnnotationPhrase[]
}

/** 关键节点的「时刻」：在 text 的第 occurrence 次出现（从 0 开始）开唱时显示 */
export interface LyricAnnotationMoment {
  text: string
  occurrence: number
  content: string
  source: 'comment' | 'ai'
  liked?: number
}

/** 聚光灯的一处：text 的第 occurrence 次出现（从 0 开始；同一句重复时只放大选中的那几次） */
export interface LyricAnnotationSpotlight {
  text: string
  occurrence: number
}

export interface LyricAnnotationSinger {
  id: string
  name?: string
  color?: LyricColor
}

export interface LyricAnnotations {
  songLang?: string
  font?: LyricFont
  motion?: LyricMotion
  intro?: string
  outro?: LyricOutro
  moments?: LyricAnnotationMoment[]
  // 聚光灯的各处（不同的句子最多 3 句，合计最多 6 处）
  spotlights?: LyricAnnotationSpotlight[]
  // 主题色 #rrggbb（模型按歌曲自由选择）
  accent?: string
  lines: LyricAnnotationLine[]
  sprites?: LyricSprite[]
  singers?: LyricAnnotationSinger[]
  // 管理员在后台手动编辑过（重新生成会覆盖编辑）
  edited?: boolean
}

const RULE_MIN_MS = 1000
const FULL_MS = 2000
const RULE_MAX_CHARS = 7
const ANNOTATED_MIN_MS = 600
const ANNOTATED_MIN_FACTOR = 0.3
const LAST_GROUP_BOOST = 1.3
const CHORUS_BOOST = 1.2
const CHORUS_START_BOOST = 1.4
const TEXT_STYLES = new Set<string>(['bold', 'italic', 'underline'] satisfies LyricTextStyle[])
// 强度过低时看不出效果，不演出
const MIN_FACTOR = 0.03
// shake 短语中的音节唱满这么久（毫秒）才算长音，演出颤音
const HOLD_MIN_MS = 1000

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const IGNORED_RE = /[\s\p{P}\p{S}]/u

let segmenter: Intl.Segmenter | null | undefined

function getSegmenter(): Intl.Segmenter | null {
  if (segmenter === undefined)
    segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null
  return segmenter
}

/** 行内每个 UTF-16 位置所属的词（音节）下标 */
function wordIndexByChar(line: LyricLine): number[] {
  const result: number[] = []
  line.words.forEach((word, index) => {
    for (let i = 0; i < word.text.length; i++)
      result.push(index)
  })
  return result
}

/** 文本区间 [startChar, endChar) 覆盖的词（忽略首尾空白）；没有词时为 null */
function wordRange(text: string, wordAt: number[], startChar: number, endChar: number): { from: number, to: number } | null {
  let first = startChar
  let last = endChar - 1
  while (first <= last && /\s/.test(text[first]))
    first++
  while (last >= first && /\s/.test(text[last]))
    last--
  if (first > last)
    return null
  return { from: wordAt[first], to: wordAt[last] + 1 }
}

function rangeDuration(line: LyricLine, from: number, to: number) {
  return line.words[to - 1].end - line.words[from].start
}

/** 把时长换算为强度：minMs 时为 0，FULL_MS 及以上为 1 */
function factorOf(duration: number, minMs: number) {
  return (Math.min(duration, FULL_MS) - minMs) / (FULL_MS - minMs)
}

/** 行内的词：有分词器时按词切分，否则拉丁文字按空白、中日文按单字 */
function segmentWords(text: string): { index: number, segment: string }[] {
  const seg = getSegmenter()
  if (seg)
    return [...seg.segment(text)].filter(part => part.isWordLike).map(({ index, segment }) => ({ index, segment }))
  const result: { index: number, segment: string }[] = []
  for (const match of text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu))
    result.push({ index: match.index ?? 0, segment: match[0] })
  return result
}

function ruleGroups(line: LyricLine, text: string, wordAt: number[]): LyricEmphasis[] {
  const groups: LyricEmphasis[] = []
  for (const { index, segment } of segmentWords(text)) {
    const chars = [...segment.trim()].length
    const cjk = CJK_RE.test(segment)
    if (chars === 0 || chars > RULE_MAX_CHARS || (!cjk && chars < 2))
      continue
    const range = wordRange(text, wordAt, index, index + segment.length)
    if (!range)
      continue
    const duration = rangeDuration(line, range.from, range.to)
    if (duration <= RULE_MIN_MS)
      continue
    groups.push({ ...range, start: line.words[range.from].start, end: line.words[range.to - 1].end, factor: factorOf(duration, RULE_MIN_MS), effect: 'swell' })
  }
  return groups
}

/** 按归一化文本（忽略空白、标点、大小写）在行内查找短语，返回原文中的区间 */
function findPhrase(text: string, phrase: string): [number, number][] {
  const wanted = normalizeForMatch(phrase)
  if (!wanted)
    return []
  let normalized = ''
  const rawStart: number[] = []
  const rawEnd: number[] = []
  let offset = 0
  for (const char of text) {
    if (!IGNORED_RE.test(char)) {
      for (const lower of char.toLowerCase()) {
        normalized += lower
        rawStart.push(offset)
        rawEnd.push(offset + char.length)
      }
    }
    offset += char.length
  }
  const ranges: [number, number][] = []
  for (let at = normalized.indexOf(wanted); at >= 0; at = normalized.indexOf(wanted, at + wanted.length))
    ranges.push([rawStart[at], rawEnd[at + wanted.length - 1]])
  return ranges
}

/** words[from, to) 中唱得最长、且唱满 HOLD_MIN_MS 的音节的时段（长音），没有时为 undefined */
function holdOf(line: LyricLine, from: number, to: number): LyricEmphasis['hold'] {
  let hold: LyricEmphasis['hold']
  for (const word of line.words.slice(from, to)) {
    if (word.text.trim() && word.end - word.start >= HOLD_MIN_MS && (!hold || word.end - word.start > hold.end - hold.start))
      hold = { start: word.start, end: word.end }
  }
  return hold
}

function annotatedGroups(line: LyricLine, text: string, wordAt: number[], annotation: LyricAnnotationLine): LyricEmphasis[] {
  const groups: LyricEmphasis[] = []
  for (const phrase of annotation.phrases) {
    for (const [startChar, endChar] of findPhrase(text, phrase.text)) {
      const range = wordRange(text, wordAt, startChar, endChar)
      if (!range)
        continue
      const duration = rangeDuration(line, range.from, range.to)
      // 旧标注中可能有已去掉的字形（如删除线），只保留认识的
      const styles = phrase.styles?.filter(style => TEXT_STYLES.has(style))
      const styled = !!(phrase.color || phrase.font || styles?.length)
      if (duration < ANNOTATED_MIN_MS && !styled)
        continue
      // 唱得太快的短语不做动效（factor 为 0），只保留颜色、字体与字形
      const factor = duration < ANNOTATED_MIN_MS ? 0 : Math.max(ANNOTATED_MIN_FACTOR, factorOf(duration, ANNOTATED_MIN_MS))
      const hold = phrase.effect === 'shake' ? holdOf(line, range.from, range.to) : undefined
      groups.push({ ...range, start: line.words[range.from].start, end: line.words[range.to - 1].end, factor, effect: phrase.effect, color: phrase.color, font: phrase.font, styles: styles?.length ? styles : undefined, ...(hold && { hold }) })
    }
  }
  return groups
}

const overlaps = (a: LyricEmphasis, b: LyricEmphasis) => a.from < b.to && b.from < a.to

/** 计算一行的强调分组（按词的顺序，互不重叠） */
export function lineEmphasis(line: LyricLine, annotation?: LyricAnnotationLine | null): LyricEmphasis[] {
  if (line.words.length === 0)
    return []
  const text = line.words.map(word => word.text).join('')
  const wordAt = wordIndexByChar(line)
  const chosen: LyricEmphasis[] = []
  for (const group of [...(annotation ? annotatedGroups(line, text, wordAt, annotation) : []), ...ruleGroups(line, text, wordAt)]) {
    if (!chosen.some(other => overlaps(group, other)))
      chosen.push(group)
  }
  chosen.sort((a, b) => a.from - b.from)

  // 最后一个有文字的词所在的组为行尾组
  let lastWord = line.words.length - 1
  while (lastWord > 0 && !line.words[lastWord].text.trim())
    lastWord--
  const boost = annotation?.chorusStart ? CHORUS_START_BOOST : annotation?.chorus ? CHORUS_BOOST : 1
  return chosen
    .map(group => ({ ...group, factor: Math.min(1, group.factor * boost * (group.to > lastWord ? LAST_GROUP_BOOST : 1)) }))
    // 强度过低的不演出；只有样式（颜色、字体、字形）的保留，不做动效
    .map(group => group.factor < MIN_FACTOR ? { ...group, factor: 0 } : group)
    .filter(group => group.factor > 0 || group.color || group.font || group.styles)
}

function mergeLyricAgents(
  base?: Record<string, LyricAgent>,
  singers?: LyricAnnotationSinger[],
): Record<string, LyricAgent> | undefined {
  if (!base)
    return undefined
  if (!singers?.length)
    return base
  const aiById = new Map(singers.map(s => [s.id, s]))
  const merged: Record<string, LyricAgent> = {}
  for (const [id, agent] of Object.entries(base)) {
    const ai = aiById.get(id)
    merged[id] = {
      ...agent,
      // 仅允许 AI 歌词特效调色盘在未声明原生 ttv:color 时协调声部颜色，绝不自动注入或覆盖歌手标识名称
      color: agent.colorHex ? agent.color : (ai?.color ?? agent.color),
    }
  }
  return merged
}

/** 精确匹配原文与出现次序，旧版没有次序的标注沿用整句共享。 */
export function annotationLookup(lines: LyricAnnotationLine[]) {
  const byText = new Map<string, Map<number | undefined, LyricAnnotationLine>>()
  for (const line of lines) {
    const entries = byText.get(line.text) ?? new Map<number | undefined, LyricAnnotationLine>()
    entries.set(line.occurrence, line)
    byText.set(line.text, entries)
  }
  return (text: string, occurrence: number) => {
    const entries = byText.get(text)
    return entries?.get(occurrence) ?? entries?.get(undefined)
  }
}

/** 逐字歌词按主唱行计数，背景人声不占用副歌的出现次序。 */
export function applyEmphasis(lyrics: ResolvedLyrics, annotations?: LyricAnnotations | null): ResolvedLyrics {
  if (!lyrics.wordTimed || lyrics.lines.length === 0)
    return lyrics
  const agents = mergeLyricAgents(lyrics.agents, annotations?.singers)
  const annotationsByLine = annotations?.lines ?? []
  const lookup = annotationLookup(annotationsByLine)
  const counts = new Map<string, number>()
  // 时间轴和标注的标点、空白可能不同。优先对齐原文，避免归一化后串到另一句。
  const texts = lyrics.lines.map(line => line.words.map(word => word.text).join('').trim())
  const originals = new Set(texts)
  const annotatedTexts = new Set(annotationsByLine.map(line => line.text))
  const aliases = new Map<string, string>()
  const legacy = new Map<string, LyricAnnotationLine>()
  for (const line of annotationsByLine) {
    const { text } = line
    const key = normalizeForMatch(text)
    if (line.occurrence == null && key && !legacy.has(key))
      legacy.set(key, line)
    if (key && !aliases.has(key))
      aliases.set(key, text)
  }
  // 全曲节奏不再随标注变化：动效的快慢只由节拍决定（见 rhythm/effects.ts 的 rhythmContext）
  return {
    ...lyrics,
    font: annotations?.font,
    motion: annotations?.motion,
    intro: annotations?.intro,
    outro: annotations?.outro,
    notes: resolveNotes(lyrics.lines, annotations?.moments),
    spotlights: resolveSpotlights(lyrics.lines, annotations?.spotlights),
    accent: annotations?.accent,
    sprites: annotations?.sprites?.length ? Object.fromEntries(annotations.sprites.map(sprite => [sprite.name, sprite])) : undefined,
    ...(agents ? { agents } : {}),
    lines: lyrics.lines.map((line, index) => {
      const text = texts[index]
      const key = normalizeForMatch(text)
      const alias = aliases.get(key)
      const source = alias && !originals.has(alias) && !annotatedTexts.has(text) ? alias : text
      const occurrence = counts.get(source) ?? 0
      if (!line.isBackground)
        counts.set(source, occurrence + 1)
      const annotation = lookup(source, line.isBackground ? -1 : occurrence) ?? legacy.get(key) ?? null
      const emphasis = lineEmphasis(line, annotation)
      return { ...line, emphasis: emphasis.length > 0 ? emphasis : undefined, mood: annotation?.mood, scene: annotation?.scene, sceneColor: annotation?.scene ? annotation.sceneColor : undefined, sceneLines: annotation?.scene ? annotation.sceneLines : undefined, chorusStart: annotation?.chorusStart }
    }),
  }
}

/** 按行文字（归一化后）找歌词行：取该文字第 occurrence 次出现的主唱行（不够时取最后一次）的行号，找不到时为 -1 */
export function findLyricLine(lines: LyricLine[], text: string, occurrence: number): number {
  const key = normalizeForMatch(text)
  if (!key)
    return -1
  const matches: number[] = []
  lines.forEach((line, index) => {
    if (!line.isBackground && normalizeForMatch(line.words.map(word => word.text).join('')) === key)
      matches.push(index)
  })
  return matches[Math.min(Math.max(0, occurrence), matches.length - 1)] ?? -1
}

/** 把关键节点的「时刻」匹配到歌词行（见 findLyricLine），找不到时丢弃；结果按开唱时间排序 */
export function resolveNotes(lines: LyricLine[], moments?: LyricAnnotationMoment[]): LyricNote[] | undefined {
  if (!moments?.length)
    return undefined
  const notes: LyricNote[] = []
  for (const moment of moments) {
    const line = lines[findLyricLine(lines, moment.text, moment.occurrence)]
    if (line)
      notes.push({ start: line.start, content: moment.content, source: moment.source, liked: moment.liked })
  }
  return notes.length > 0 ? notes.sort((a, b) => a.start - b.start) : undefined
}

/** 把聚光灯的各处匹配到歌词行（见 findLyricLine），返回去重、升序的行号；没有或找不到时为 undefined */
export function resolveSpotlights(lines: LyricLine[], spots?: LyricAnnotationSpotlight[]): number[] | undefined {
  const indices = new Set<number>()
  for (const spot of spots ?? []) {
    const index = findLyricLine(lines, spot.text, spot.occurrence)
    if (index >= 0)
      indices.add(index)
  }
  return indices.size > 0 ? [...indices].sort((a, b) => a - b) : undefined
}

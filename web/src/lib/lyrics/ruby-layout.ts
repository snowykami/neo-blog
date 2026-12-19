import type { LyricRomanWord } from './types'

/**
 * 逐字音译（注音行）的分组与排版（纯函数，DOM 的读写在 lyric-player.ts）：
 * - 按原文的字分组：每个字的音译段放在这个字下面，一个字有多个音拍时连在一起（暖 → atata）。
 *   上游音译的空格不能当词的边界：网易云的整行音译、QQ 音乐的逐字音译都在每个音拍后加空格
 * - 音译里的标点与空白不显示（原文里已经有），只剩标点的段丢弃
 * - 排版：整段音译居中于底字，严格钳制在行首左边界（rowLeft）与行尾右边界（maxRight）内；
 *   与前一段重叠时优先双向借位（先微向左借前邻空白，再微向右偏当前音译），仅极端超宽时才推开正文单元
 */

// 豁免注音符号轻声点 ˙ (\u02D9，Unicode 分类 Sk)，避免把台湾注音 "˙ㄉㄜ" 的轻声号剥掉
const EDGE_RE = /^(?:[\s\p{P}]|(?!\u02D9)\p{S})+|(?:[\s\p{P}]|(?!\u02D9)\p{S})+$/gu

/** 音译段显示的文字：去掉首尾的空白与标点 */
export function rubyText(text: string): string {
  return text.replace(EDGE_RE, '')
}

let japaneseWords: Intl.Segmenter | undefined

/** 只连接落在短日语词内部的逐字边界，尊重原有空白、时间片和非日文注音。 */
export function romanJoins(texts: string[], parts: LyricRomanWord[], lang?: string): Set<number> {
  const joins = new Set<number>()
  if (!parts.length || typeof Intl.Segmenter !== 'function')
    return joins
  const text = texts.join('')
  if ((!lang?.toLowerCase().startsWith('ja') && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) || !parts.some(p => /[a-z]/i.test(p.text)))
    return joins
  japaneseWords ??= new Intl.Segmenter('ja', { granularity: 'word' })
  const aligned = new Set(parts.filter(p => rubyText(p.text)).map(p => p.word))
  let offset = 0
  const segments = japaneseWords.segment(text)
  for (let i = 1; i < texts.length; i++) {
    offset += texts[i - 1].length
    if (!aligned.has(i - 1) || !aligned.has(i) || /\s$/u.test(texts[i - 1]))
      continue
    const token = segments.containing(offset)
    if (token && token.isWordLike && token.index < offset && token.segment.length <= 6)
      joins.add(i)
  }
  return joins
}

export interface RubyGroup<T extends LyricRomanWord = LyricRomanWord> {
  // 原文的字（音节）下标
  word: number
  parts: T[]
}

/** 按原文的字分组（按字的顺序），去掉显示为空的段 */
export function rubyGroups<T extends LyricRomanWord>(parts: T[]): RubyGroup<T>[] {
  const byWord = new Map<number, T[]>()
  for (const part of parts) {
    if (!rubyText(part.text))
      continue
    const list = byWord.get(part.word)
    if (list)
      list.push(part)
    else
      byWord.set(part.word, [part])
  }
  return [...byWord.entries()].sort(([a], [b]) => a - b).map(([word, list]) => ({ word, parts: list }))
}

export interface RubyMetrics {
  // 单元（字）在行内的左边缘与所在行的顶部（px，未加推移时）
  left: number
  top: number
  // 字、第一个音拍、整段音译的宽度（px）
  charWidth: number
  firstWidth: number
  rubyWidth: number
  // 是否与前一个注音单元同属一个未断开的外语多音节单词内部（词内采用紧凑防撞间距，避免把单词撑裂）
  intraWord?: boolean
  joined?: boolean
  // 本行正文基准左缘（px，同一 offsetParent 坐标系）；缺省取本排首单元 left，防止首字宽音译向左越界裁切
  rowLeft?: number
  // 本行容器右边界（px，同一 offsetParent 坐标系）；提供时对行尾溢出音译向左钳制防裁切
  maxRight?: number
}

export interface RubyPlacement {
  // 单元的左外边距（与前一个字的音译双向借位仍重叠时往后推的距离，≥ 0）
  shift: number
  // 音译相对字左边缘的偏移（可为负，伸到前一个字下面，但不越过 rowLeft）
  offset: number
}

interface PlacedRowItem {
  index: number
  unit: RubyMetrics
  shift: number
  offset: number
  // 当前音译相对初始居中位置的左移/右移累计量（限制漂移不脱离底字）
  leftDrift: number
  start: number
  end: number
  gap: number
}

/**
 * 依次排版一行中的注音单元：
 * 1. 整段音译居中于底字（(charWidth - rubyWidth) / 2），不再按首音拍右偏
 * 2. 严格钳制 start >= rowLeft，防止行首多音拍汉字（命→inochi、信→shin）左溢被裁切或压歌手竖条
 * 3. 与前一段重叠时优先双向借位（先微向左借前邻空白，再微向右偏当前音译），仅极端宽词才推开正文单元
 * 4. 若提供 maxRight，行尾溢出时在不撞前段的前提下向左钳回，防止行尾被 overflow:hidden 裁切
 */
export function placeRuby(units: RubyMetrics[], gap: number): RubyPlacement[] {
  if (units.length === 0)
    return []

  const results: RubyPlacement[] = Array.from({ length: units.length }, () => ({ shift: 0, offset: 0 }))
  let rowItems: PlacedRowItem[] = []
  let row: number | null = null
  let rowLeft = 0
  let rowMaxRight: number | undefined
  let pushed = 0

  const flushRow = () => {
    if (rowItems.length === 0)
      return
    // L3：行尾右边界钳制，在不撞前一段的前提下将溢出右边界的末段向左拉回
    if (rowMaxRight != null) {
      const last = rowItems[rowItems.length - 1]
      const overflow = last.end - rowMaxRight
      if (overflow > 0) {
        const minStart = rowItems.length >= 2
          ? rowItems[rowItems.length - 2].end + last.gap
          : rowLeft
        const pull = Math.min(overflow, Math.max(0, last.start - minStart))
        if (pull > 0) {
          last.offset -= pull
          last.start -= pull
          last.end -= pull
        }
      }
    }
    for (const item of rowItems)
      results[item.index] = { shift: item.shift, offset: item.offset }
    rowItems = []
  }

  units.forEach((unit, index) => {
    if (row == null || Math.abs(unit.top - row) > 1) {
      flushRow()
      row = unit.top
      rowLeft = unit.rowLeft ?? unit.left
      rowMaxRight = unit.maxRight
      pushed = 0
    }
    else if (unit.maxRight != null) {
      rowMaxRight = unit.maxRight
    }

    const effectiveGap = unit.intraWord ? gap * 0.15 : gap
    // 整段居中于底字
    let offset = (unit.charWidth - unit.rubyWidth) / 2
    let start = unit.left + pushed + offset
    let shift = 0

    // L6：首字或任意字不得越过本行正文左边缘 rowLeft
    if (start < rowLeft) {
      const clamp = rowLeft - start
      offset += clamp
      start = rowLeft
    }

    if (rowItems.length > 0) {
      const prev = rowItems[rowItems.length - 1]
      const overlap = prev.end + effectiveGap - start
      if (overlap > 0) {
        // 第一步：尝试把前一段向左微借空白（下界为前前段右缘或 rowLeft，且前段左漂移不超过 0.45 * charWidth）
        const prevFloor = rowItems.length >= 2
          ? rowItems[rowItems.length - 2].end + prev.gap
          : rowLeft
        const maxPrevLeftDrift = Math.max(0, prev.unit.charWidth * 0.45 - prev.leftDrift)
        const canBorrowLeft = Math.min(Math.max(0, prev.start - prevFloor), maxPrevLeftDrift)
        const borrow = Math.min(canBorrowLeft, overlap * 0.65)
        if (borrow > 0) {
          prev.offset -= borrow
          prev.leftDrift += borrow
          prev.start -= borrow
          prev.end -= borrow
        }

        // 第二步：若仍有重叠，优先通过当前音译轻微右偏吸收（不超过 0.45 * charWidth），避免硬推正文产生裂隙
        let remain = prev.end + effectiveGap - start
        if (remain > 0) {
          const maxRightAbsorb = Math.max(0, unit.charWidth * 0.45)
          const absorb = Math.min(remain, maxRightAbsorb)
          if (absorb > 0) {
            offset += absorb
            start += absorb
            remain -= absorb
          }
        }

        // 第三步：双向借位仍吸不完的极端宽词，才施加最小正文推移 shift
        if (remain > 0) {
          shift = remain
          pushed += shift
          start += shift
        }
      }
    }

    rowItems.push({
      index,
      unit,
      shift,
      offset,
      leftDrift: 0,
      start,
      end: start + unit.rubyWidth,
      gap: effectiveGap,
    })
  })

  flushRow()
  // 在已预留的注音区间内把词内音拍收拢，保持每个音拍的擦除时间不变。
  for (let first = 0; first < units.length;) {
    let end = first + 1
    while (end < units.length && units[end].joined && units[end].top === units[first].top)
      end++
    if (end > first + 1) {
      const left = units[first].left + results[first].offset
      const last = end - 1
      let extra = units[last].left + results[last].offset + units[last].rubyWidth - left
      for (let i = first; i < end; i++)
        extra += (i === first ? 0 : results[i].shift) - units[i].rubyWidth
      let x = left + Math.max(0, extra) / 2
      for (let i = first; i < end; i++) {
        if (i !== first)
          x -= results[i].shift
        results[i].offset = x - units[i].left
        x += units[i].rubyWidth
      }
    }
    first = end
  }
  return results
}

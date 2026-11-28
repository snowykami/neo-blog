import type { Mark, Node as PMNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import { resolveComponent } from '@/components/content-components/props'
import { matchMathAt } from '@/lib/math/latex'

const HAN_CHAR_RE = /\p{Script=Han}/u
const ASCII_ALNUM_RE = /[a-z0-9]/i
const ASCII_LETTER_RE = /[a-z]/i
const IDENT_CONT_RE = /[\w.-]/

/**
 * 常见「单字母（或 AA）+ 汉字」中文日常高频词组合：
 * 满足左侧不紧邻字母/数字时视为完整中文词汇，不在字母前后强行拆出空格（如 `逛B站`、`插U盘`、`穿T恤`、`看A股`）。
 */
export const SINGLE_LETTER_HAN_COMPOUNDS = new Set([
  'A股',
  'B股',
  'H股',
  'N股',
  'S股',
  'B站',
  'P站',
  'A站',
  'M站',
  'C盘',
  'D盘',
  'E盘',
  'F盘',
  'G盘',
  'U盘',
  'T恤',
  'V领',
  'T台',
  'C位',
  'Q版',
  'K歌',
  'X光',
  'B超',
  'A卡',
  'N卡',
  'I卡',
  'A轮',
  'B轮',
  'C轮',
  'D轮',
  'A面',
  'B面',
  'A座',
  'B座',
  'C座',
  'D座',
  'AA制',
])

const MULTI_CHAR_NUMBER_UNITS = [
  '毫秒',
  '微秒',
  '纳秒',
  '小时',
  '分钟',
  '秒钟',
  '星期',
  '礼拜',
  '世纪',
  '年代',
  '季度',
  '周年',
  '°C',
  '°F',
]

const SINGLE_CHAR_NUMBER_UNITS = new Set(
  Array.from('年月日号天周时分秒章节楼层室栋次回遍趟倍成折个位名条项款种类样件台张篇首部集季期版卷册本步列段句字词届批元块角毛岁人口家户座颗粒滴双对套组份包盒瓶杯碗盘道场局轮帧%‰℃℉°'),
)

/**
 * 匹配数字右侧紧邻的常见中文量词 / 时间 / 单位后缀长度（不匹配返回 0）：
 * 对容易与双字名词混淆的单字量词（如 `404页面`、`360行业`、`0代码`、`1键点击`）做后缀消歧。
 */
function matchNumberUnitLength(rest: string): number {
  if (!rest)
    return 0
  for (const unit of MULTI_CHAR_NUMBER_UNITS) {
    if (rest.startsWith(unit))
      return unit.length
  }
  const first = charAtPoint(rest, 0)
  const second = charAtPoint(rest, first.length)
  if (first === '页')
    return second === '面' ? 0 : 1
  if (first === '行')
    return second === '业' || second === '为' ? 0 : 1
  if (first === '代')
    return second === '码' || second === '理' || second === '表' ? 0 : 1
  if (first === '点')
    return second === '击' || second === '赞' || second === '评' ? 0 : 1
  return SINGLE_CHAR_NUMBER_UNITS.has(first) ? first.length : 0
}

type ComponentFieldKind = 'plain' | 'rich'

interface ComponentFieldSchema {
  fields?: Record<string, ComponentFieldKind>
  arrayFields?: Record<string, Record<string, ComponentFieldKind>>
}

/**
 * 自定义组件自然语言 / 富文本字段白名单：
 * 仅处理明确承载自然语言说明的字段，严格跳过 `codeTabs` 代码、`githubRepo` 仓库名、`neteaseSong` ID、`shortcut.keys` 等标识符字段。
 */
const COMPONENT_PANGU_SCHEMAS: Record<string, ComponentFieldSchema> = {
  callout: {
    fields: { title: 'plain', content: 'rich' },
  },
  alert: {
    fields: { title: 'plain', description: 'rich' },
  },
  card: {
    fields: { title: 'plain', description: 'plain', content: 'rich' },
  },
  collapsible: {
    fields: { title: 'plain', content: 'rich' },
  },
  textTabs: {
    arrayFields: {
      tabs: { label: 'plain', content: 'rich' },
    },
  },
  badges: {
    arrayFields: {
      items: { text: 'plain' },
    },
  },
  linkButton: {
    fields: { text: 'plain' },
  },
  chart: {
    fields: { title: 'plain' },
    arrayFields: {
      data: { label: 'plain' },
    },
  },
  shortcut: {
    fields: { description: 'plain' },
  },
  progress: {
    arrayFields: {
      items: { label: 'plain' },
    },
  },
}

const SKIPPED_BLOCK_NODES = new Set(['codeBlock', 'blockMath'])
const BARRIER_INLINE_NODES = new Set(['inlineMath', 'inlineIcon', 'hardBreak'])

interface SpanRange {
  start: number
  end: number
}

function charAtPoint(text: string, index: number): string {
  const cp = text.codePointAt(index)
  return cp === undefined ? '' : String.fromCodePoint(cp)
}

function prevCharPoint(text: string, index: number): { ch: string, start: number } {
  if (index <= 0)
    return { ch: '', start: 0 }
  const low = text.charCodeAt(index - 1)
  if (low >= 0xDC00 && low <= 0xDFFF && index >= 2) {
    const high = text.charCodeAt(index - 2)
    if (high >= 0xD800 && high <= 0xDBFF)
      return { ch: text.slice(index - 2, index), start: index - 2 }
  }
  return { ch: text[index - 1]!, start: index - 1 }
}

function isHan(ch: string): boolean {
  return Boolean(ch) && HAN_CHAR_RE.test(ch)
}

function isAsciiAlnum(ch: string): boolean {
  return ch.length === 1 && ASCII_ALNUM_RE.test(ch)
}

function isUrlBodyChar(code: number): boolean {
  // RFC 3986 允许的 ASCII 可见字符（排除空白、< > " ' `）
  if (code <= 0x20 || code >= 0x7F)
    return false
  return code !== 0x3C && code !== 0x3E && code !== 0x22 && code !== 0x27 && code !== 0x60
}

function isEmailLocalChar(code: number): boolean {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 46 // .
    || code === 95 // _
    || code === 37 // %
    || code === 43 // +
    || code === 45 // -
}

function isDomainLabelChar(code: number): boolean {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 45 // -
}

function isPathSegmentChar(code: number): boolean {
  return isEmailLocalChar(code) || code === 64 || code === 126 // @ ~
}

/**
 * 线性 O(n) 剥离 URL 末尾粘连的英文句读标点与未配平右括号。
 */
function trimTrailingUrlPunct(raw: string): string {
  let openParens = 0
  let closeParens = 0
  let openBrackets = 0
  let closeBrackets = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === '(')
      openParens++
    else if (ch === ')')
      closeParens++
    else if (ch === '[')
      openBrackets++
    else if (ch === ']')
      closeBrackets++
  }

  let end = raw.length
  while (end > 0) {
    const ch = raw[end - 1]!
    if ('.!?,;:'.includes(ch)) {
      end--
      continue
    }
    if (ch === ')' && closeParens > openParens) {
      closeParens--
      end--
      continue
    }
    if (ch === ']' && closeBrackets > openBrackets) {
      closeBrackets--
      end--
      continue
    }
    break
  }
  return raw.slice(0, end)
}

function mergeRanges(ranges: SpanRange[]): SpanRange[] {
  if (ranges.length <= 1)
    return ranges
  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: SpanRange[] = [ranges[0]!]
  for (let i = 1; i < ranges.length; i++) {
    const cur = ranges[i]!
    const last = merged[merged.length - 1]!
    if (cur.start <= last.end)
      last.end = Math.max(last.end, cur.end)
    else
      merged.push(cur)
  }
  return merged
}

/**
 * 纯线性 O(n) 扫描裸 URL、www 域名、邮箱与 Unix/相对文件路径，彻底杜绝长串回溯卡死。
 */
function scanProtectedPlainRanges(text: string): SpanRange[] {
  const ranges: SpanRange[] = []
  const len = text.length

  // 1. http://、https://、www.
  let i = 0
  while (i < len) {
    const isHttp = (text[i] === 'h' || text[i] === 'H')
      && (text.slice(i, i + 7).toLowerCase() === 'http://' || text.slice(i, i + 8).toLowerCase() === 'https://')
    const isWww = !isHttp
      && (text[i] === 'w' || text[i] === 'W')
      && text.slice(i, i + 4).toLowerCase() === 'www.'
      && (i === 0 || !ASCII_ALNUM_RE.test(text[i - 1]!))

    if (isHttp || isWww) {
      let end = i + (isWww ? 4 : text[i + 4] === ':' ? 7 : 8)
      while (end < len && isUrlBodyChar(text.charCodeAt(end)))
        end++
      const cleaned = trimTrailingUrlPunct(text.slice(i, end))
      if (cleaned.length > (isWww ? 4 : 8)) {
        ranges.push({ start: i, end: i + cleaned.length })
        i += cleaned.length
        continue
      }
    }
    i++
  }

  // 2. 邮箱 local@domain.tld：仅在命中 `@` 时向左右各做一次有界线性扩展
  let atPos = text.indexOf('@')
  while (atPos !== -1) {
    let left = atPos
    while (left > 0 && atPos - left < 64 && isEmailLocalChar(text.charCodeAt(left - 1)))
      left--

    let right = atPos + 1
    let dotCount = 0
    let lastLabelLen = 0
    let lastLabelAlpha = true
    const hasLocalPart = left < atPos

    if (hasLocalPart) {
      while (right < len) {
        let labelEnd = right
        let alphaOnly = true
        while (labelEnd < len && isDomainLabelChar(text.charCodeAt(labelEnd))) {
          const c = text.charCodeAt(labelEnd)
          if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122)))
            alphaOnly = false
          labelEnd++
        }
        const labelLen = labelEnd - right
        if (labelLen === 0 || labelLen > 63 || text[right] === '-' || text[labelEnd - 1] === '-') {
          break
        }
        lastLabelLen = labelLen
        lastLabelAlpha = alphaOnly
        right = labelEnd
        if (right < len && text[right] === '.' && right + 1 < len && isDomainLabelChar(text.charCodeAt(right + 1))) {
          dotCount++
          right++
        }
        else {
          break
        }
      }
    }

    if (hasLocalPart && dotCount >= 1 && lastLabelLen >= 2 && lastLabelAlpha) {
      ranges.push({ start: left, end: right })
      atPos = text.indexOf('@', right)
    }
    else {
      atPos = text.indexOf('@', atPos + 1)
    }
  }

  // 3. 文件路径（如 /etc/nginx/nginx.conf、./scripts/build.sh、~/config/app.yaml）
  let p = 0
  while (p < len) {
    const prevCode = p > 0 ? text.charCodeAt(p - 1) : 0
    const prevIsBoundary = p === 0 || (!isPathSegmentChar(prevCode) && prevCode !== 47 && prevCode !== 58)
    if (prevIsBoundary) {
      let cursor = -1
      let slashCount = 0
      if (text[p] === '~' && text[p + 1] === '/') {
        cursor = p + 2
        slashCount = 1
      }
      else if (text[p] === '.' && text[p + 1] === '/') {
        cursor = p + 2
        slashCount = 1
      }
      else if (text[p] === '.' && text[p + 1] === '.' && text[p + 2] === '/') {
        cursor = p + 3
        slashCount = 1
      }
      else if (text[p] === '/' && p + 1 < len && isPathSegmentChar(text.charCodeAt(p + 1))) {
        cursor = p + 1
        slashCount = 1
      }

      if (cursor !== -1) {
        let validSeg = false
        while (cursor < len) {
          const segStart = cursor
          while (cursor < len && isPathSegmentChar(text.charCodeAt(cursor)))
            cursor++
          if (cursor === segStart)
            break
          validSeg = true
          if (cursor < len && text[cursor] === '/') {
            slashCount++
            cursor++
            // 允许末尾单个 `/`
            if (cursor >= len || !isPathSegmentChar(text.charCodeAt(cursor)))
              break
          }
          else {
            break
          }
        }
        // `/a/b` 至少含 2 个斜杠（或 `~/a`、`./a`、`../a` 明确前缀），避免误把普通 `/word` 当路径
        if (validSeg && (slashCount >= 2 || text[p] !== '/')) {
          ranges.push({ start: p, end: cursor })
          p = cursor
          continue
        }
        // 即使未构成多段路径，也直接跳过已扫描段，保证严格 O(n)
        if (cursor > p) {
          p = cursor
          continue
        }
      }
    }
    p++
  }

  return mergeRanges(ranges)
}

/**
 * 判断数字起点左侧是否紧邻英文标识符（如 `Vue3`、`v1.2`、`UTF-8`、`GPT-4`）：
 * 连字符 `-` 仅在其左侧是英文字母时才视为标识符连接符，从而放行 `2020年-2026年`、`3-5天` 等中文日期与数值区间。
 */
function isPrecededByAsciiIdentifier(text: string, numStart: number): boolean {
  if (numStart <= 0)
    return false
  const prev = text[numStart - 1]!
  if (ASCII_ALNUM_RE.test(prev) || prev === '_')
    return true
  if (prev === '.' && numStart >= 2 && ASCII_ALNUM_RE.test(text[numStart - 2]!))
    return true
  if (prev === '-' && numStart >= 2 && ASCII_LETTER_RE.test(text[numStart - 2]!))
    return true
  return false
}

function scanSpecialSpans(text: string): {
  internalProtected: SpanRange[]
  exemptCompounds: SpanRange[]
} {
  const internalProtected = scanProtectedPlainRanges(text)
  const exemptCompounds: SpanRange[] = []

  let protIdx = 0
  const isInsideInternal = (pos: number) => {
    while (protIdx < internalProtected.length && internalProtected[protIdx]!.end <= pos)
      protIdx++
    const cur = internalProtected[protIdx]
    return Boolean(cur && pos >= cur.start && pos < cur.end)
  }

  // 单字母（及 AA制）+ 汉字习惯词
  let i = 0
  while (i < text.length) {
    const ch = charAtPoint(text, i)
    const step = ch.length || 1
    if (!isInsideInternal(i) && ASCII_LETTER_RE.test(ch)) {
      const prev = prevCharPoint(text, i).ch
      if (!prev || !IDENT_CONT_RE.test(prev)) {
        if (text.startsWith('AA制', i)) {
          exemptCompounds.push({ start: i, end: i + 3 })
          i += 3
          continue
        }
        const next = charAtPoint(text, i + 1)
        if (next && isHan(next) && SINGLE_LETTER_HAN_COMPOUNDS.has(`${ch}${next}`)) {
          exemptCompounds.push({ start: i, end: i + 1 + next.length })
          i += 1 + next.length
          continue
        }
      }
    }
    i += step
  }

  // 独立数字（支持千分位 `1,000` 与同行区间 `3-5`，不跨换行吞并列表项 `- `）+ 中文单位 / 量词
  protIdx = 0
  const numberRe = /\d+(?:,\d{3})*(?:\.\d+)?(?:[ \t]*[-~～][ \t]*\d+(?:,\d{3})*(?:\.\d+)?)?/g
  for (const match of text.matchAll(numberRe)) {
    const start = match.index!
    const end = start + match[0].length
    if (isInsideInternal(start) || isPrecededByAsciiIdentifier(text, start))
      continue
    const unitLen = matchNumberUnitLength(text.slice(end))
    if (unitLen > 0)
      exemptCompounds.push({ start, end: end + unitLen })
  }

  return {
    internalProtected,
    exemptCompounds: mergeRanges(exemptCompounds),
  }
}

/**
 * 计算纯文本中需要插入单个半角空格的 UTF-16 偏移位置（严格递增）。
 * 导出供 ProseMirror 跨 Mark 文本段与纯文本格式化共用。
 */
export function computePanguInsertions(text: string): number[] {
  if (!text || text.length < 2)
    return []

  const { internalProtected, exemptCompounds } = scanSpecialSpans(text)

  let protCursor = 0
  const isStrictlyInsideProtected = (pos: number) => {
    while (protCursor < internalProtected.length && internalProtected[protCursor]!.end <= pos)
      protCursor++
    const cur = internalProtected[protCursor]
    return Boolean(cur && pos > cur.start && pos < cur.end)
  }

  let exemptCursor = 0
  const touchesExemptCompound = (leftStart: number, rightEnd: number, boundaryPos: number) => {
    while (exemptCursor < exemptCompounds.length && exemptCompounds[exemptCursor]!.end < boundaryPos)
      exemptCursor++
    for (let idx = exemptCursor; idx < exemptCompounds.length; idx++) {
      const r = exemptCompounds[idx]!
      if (r.start > boundaryPos)
        break
      if (boundaryPos > r.start && boundaryPos < r.end)
        return true
      if (boundaryPos === r.start && isHan(prevCharPoint(text, boundaryPos).ch))
        return true
      if (boundaryPos === r.end && isHan(charAtPoint(text, boundaryPos)) && !isHan(prevCharPoint(text, boundaryPos).ch))
        return true
      if (leftStart >= r.start && rightEnd <= r.end)
        return true
    }
    return false
  }

  const insertions: number[] = []
  let offset = 0
  while (offset < text.length) {
    const left = charAtPoint(text, offset)
    const nextOffset = offset + (left.length || 1)
    if (nextOffset >= text.length)
      break

    const right = charAtPoint(text, nextOffset)
    const boundary = nextOffset

    if (!isStrictlyInsideProtected(boundary) && !touchesExemptCompound(offset, boundary + right.length, boundary)) {
      let shouldInsert = false

      // 情况 1：汉字 + 半角字母/数字，或汉字 + `.NET` / `$10` 类前缀词
      if (isHan(left)) {
        if (isAsciiAlnum(right)) {
          shouldInsert = true
        }
        else if (right === '.' && ASCII_LETTER_RE.test(charAtPoint(text, boundary + 1))) {
          shouldInsert = true
        }
        else if (right === '$' && /\d/.test(charAtPoint(text, boundary + 1))) {
          shouldInsert = true
        }
      }
      // 情况 2：半角字母/数字 + 汉字
      else if (isAsciiAlnum(left) && isHan(right)) {
        shouldInsert = true
      }
      // 情况 3：`C++` / `clang++` / `Notepad++` / `C#` / `F#` + 汉字
      else if (isHan(right)) {
        if (left === '+' && offset >= 2 && text[offset - 1] === '+' && ASCII_LETTER_RE.test(text[offset - 2]!)) {
          shouldInsert = true
        }
        else if (left === '#' && offset >= 1 && (text[offset - 1] === 'C' || text[offset - 1] === 'F' || text[offset - 1] === 'c' || text[offset - 1] === 'f')) {
          const beforeLetter = prevCharPoint(text, offset - 1).ch
          if (!beforeLetter || !ASCII_ALNUM_RE.test(beforeLetter))
            shouldInsert = true
        }
      }

      if (shouldInsert)
        insertions.push(boundary)
    }

    offset = nextOffset
  }

  return insertions.filter((pos, idx) => {
    if (idx > 0 && insertions[idx - 1] === pos)
      return false
    const before = prevCharPoint(text, pos).ch
    const after = charAtPoint(text, pos)
    return !/\s/.test(before) && !/\s/.test(after)
  })
}

/**
 * 纯文本盘古之白格式化：在汉字与半角英文/数字间补单个半角空格，幂等无副作用。
 */
export function formatPanguText(text: string): string {
  if (!text)
    return text
  const insertions = computePanguInsertions(text)
  if (insertions.length === 0)
    return text

  let out = ''
  let last = 0
  for (const pos of insertions) {
    out += `${text.slice(last, pos)} `
    last = pos
  }
  out += text.slice(last)
  return out
}

interface RichSegment {
  kind: 'text' | 'openTag' | 'closeTag' | 'atomic' | 'linkOpen' | 'linkClose'
  raw: string
}

const BLOCK_ATOMIC_HTML_TAGS = new Set([
  'article',
  'blockquote',
  'br',
  'details',
  'div',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'img',
  'input',
  'li',
  'ol',
  'p',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
])

function isAsciiTagChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 45
}

/**
 * 按段落（以空行 `\n[ \t]*\n` 为界）单趟线性预计算所有合法行内反引号代码段 `openIdx -> closeEnd`（纯只读无状态表）。
 */
function buildInlineCodeEndMap(input: string): ReadonlyMap<number, number> {
  const codeEndMap = new Map<number, number>()
  const len = input.length
  let paraStart = 0

  while (paraStart < len) {
    // 找当前段落结束位置（下一个空行起点或文本末尾）
    let paraEnd = len
    let scan = paraStart
    while (scan < len) {
      const nl = input.indexOf('\n', scan)
      if (nl === -1)
        break
      let p = nl + 1
      while (p < len && (input[p] === ' ' || input[p] === '\t'))
        p++
      if (p < len && input[p] === '\n') {
        paraEnd = nl
        break
      }
      scan = nl + 1
    }

    // 收集段落内全部连续反引号串（记录串首前是否有奇数个反斜杠：外侧反斜杠转义首反引号，代码段内部反斜杠不转义闭合反引号）
    const runs: { start: number, ticks: number, escapedFirst: boolean }[] = []
    let p = paraStart
    while (p < paraEnd) {
      if (input[p] !== '`') {
        p++
        continue
      }
      let slashes = 0
      while (p - 1 - slashes >= paraStart && input[p - 1 - slashes] === '\\')
        slashes++
      let ticks = 1
      while (p + ticks < paraEnd && input[p + ticks] === '`')
        ticks++
      runs.push({ start: p, ticks, escapedFirst: slashes % 2 === 1 })
      p += ticks
    }

    const deadTicks = new Set<number>()
    let r = 0
    while (r < runs.length) {
      const cur = runs[r]!
      const openStart = cur.escapedFirst ? cur.start + 1 : cur.start
      const openTicks = cur.escapedFirst ? cur.ticks - 1 : cur.ticks
      if (openTicks <= 0 || deadTicks.has(openTicks)) {
        r++
        continue
      }
      let matchIdx = -1
      for (let m = r + 1; m < runs.length; m++) {
        if (runs[m]!.ticks === openTicks) {
          matchIdx = m
          break
        }
      }
      if (matchIdx !== -1) {
        const closeRun = runs[matchIdx]!
        codeEndMap.set(openStart, closeRun.start + closeRun.ticks)
        r = matchIdx + 1
      }
      else {
        deadTicks.add(openTicks)
        r++
      }
    }

    // 跳过空行进入下一段
    let nextStart = paraEnd
    while (nextStart < len && (input[nextStart] === '\n' || input[nextStart] === ' ' || input[nextStart] === '\t'))
      nextStart++
    paraStart = nextStart > paraStart ? nextStart : paraEnd + 1
  }

  return codeEndMap
}

interface MarkdownSyntaxMaps {
  bracketCloseMap: ReadonlyMap<number, number>
  inlineCodeEndMap: ReadonlyMap<number, number>
  resolveDestEnd: (openParenIdx: number) => number
}

const MAX_LINK_NESTING_DEPTH = 16

/**
 * 单趟线性 O(n) 预计算整块文本内的行内代码、圆括号配平、尖括号链接目标与方括号配平只读映射表，
 * 无任何跨趟可变状态，彻底杜绝病态输入卡死与跨段落状态污染。
 */
function buildMarkdownSyntaxMaps(input: string): MarkdownSyntaxMaps {
  const inlineCodeEndMap = buildInlineCodeEndMap(input)

  // 1. 单趟预计算每行未转义圆括号配平 `openParen -> closeParen + 1` 与 `<...>` 首个闭合 `>` 位置
  const parenCloseMap = new Map<number, number>()
  const angleCloseMap = new Map<number, number>()
  const parenStack: number[] = []
  const pendingAngles: number[] = []

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (ch === '\n') {
      parenStack.length = 0
      pendingAngles.length = 0
      continue
    }
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '(') {
      parenStack.push(i)
    }
    else if (ch === ')' && parenStack.length > 0) {
      const open = parenStack.pop()!
      parenCloseMap.set(open, i + 1)
    }
    else if (ch === '<') {
      pendingAngles.push(i)
    }
    else if (ch === '>' && pendingAngles.length > 0) {
      for (const openAngle of pendingAngles)
        angleCloseMap.set(openAngle, i)
      pendingAngles.length = 0
    }
  }

  const resolveDestEnd = (openParenIdx: number): number => {
    if (input[openParenIdx] !== '(')
      return -1
    let p = openParenIdx + 1
    while (p < input.length && (input[p] === ' ' || input[p] === '\t'))
      p++
    if (input[p] === '<') {
      const closeAngle = angleCloseMap.get(p) ?? -1
      if (closeAngle === -1)
        return -1
      let q = closeAngle + 1
      while (q < input.length && (input[q] === ' ' || input[q] === '\t'))
        q++
      return input[q] === ')' ? q + 1 : -1
    }
    return parenCloseMap.get(openParenIdx) ?? -1
  }

  // 2. 单趟栈预计算每行方括号配平 `openBracket -> closeBracket`
  const bracketCloseMap = new Map<number, number>()
  const bracketStack: number[] = []
  let i = 0
  while (i < input.length) {
    const ch = input[i]!
    if (ch === '\n') {
      bracketStack.length = 0
      i++
      continue
    }
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '`') {
      const codeEnd = inlineCodeEndMap.get(i) ?? -1
      if (codeEnd !== -1) {
        i = codeEnd
        continue
      }
      while (input[i] === '`')
        i++
      continue
    }
    if (ch === '[') {
      bracketStack.push(i)
      i++
      continue
    }
    if (ch === ']' && bracketStack.length > 0) {
      const open = bracketStack.pop()!
      bracketCloseMap.set(open, i)
      // 若刚闭合的链接或图片后紧跟合法 `(dest)`，直接跳过其 `(dest)` 避免 URL 内含 `[` `]` 干扰外层方括号栈
      if (input[i + 1] === '(') {
        const destEnd = resolveDestEnd(i + 1)
        if (destEnd !== -1) {
          i = destEnd
          continue
        }
      }
    }
    i++
  }

  return { bracketCloseMap, inlineCodeEndMap, resolveDestEnd }
}

/**
 * 将一段富文本（可含换行）拆分为可感知跨标签边界的片段流：
 * - 严格保护行内代码、跨行 `<pre>`/`<code>`/`<kbd>`、`matchMathAt` 识别的行内 `$...$` 与跨行 `$$...$$` 公式
 * - 保护 HTML 标签属性与 Markdown 链接目标 `(url)` 原样不变，同时支持跨标签在普通文本外侧补空格
 */
function tokenizeRichChunk(
  input: string,
  maps = buildMarkdownSyntaxMaps(input),
  rangeStart = 0,
  rangeEnd = input.length,
  segments: RichSegment[] = [],
  depth = 0,
): RichSegment[] {
  let textBuf = ''
  const flushText = () => {
    if (textBuf) {
      segments.push({ kind: 'text', raw: textBuf })
      textBuf = ''
    }
  }

  let i = rangeStart
  while (i < rangeEnd) {
    // 1. 反斜杠转义（如 \$、\[）：两个字符一并归入普通文本，避免触发公式或链接起点
    if (input[i] === '\\' && i + 1 < rangeEnd && input[i + 1] !== '\n') {
      textBuf += input.slice(i, i + 2)
      i += 2
      continue
    }

    // 2. 行内反引号代码（无状态只读表查询）
    if (input[i] === '`') {
      const codeEnd = maps.inlineCodeEndMap.get(i) ?? -1
      if (codeEnd !== -1 && codeEnd <= rangeEnd) {
        flushText()
        segments.push({ kind: 'atomic', raw: input.slice(i, codeEnd) })
        i = codeEnd
        continue
      }
      let ticks = 1
      while (i + ticks < rangeEnd && input[i + ticks] === '`')
        ticks++
      textBuf += input.slice(i, i + ticks)
      i += ticks
      continue
    }

    // 3. LaTeX 公式 $$...$$ 或 $...$：直接复用 matchMathAt（Pandoc 规则，线性 O(n)，自动放过 $10 / $20 金额）
    if (input[i] === '$') {
      const math = matchMathAt(input, i)
      if (math && math.to <= rangeEnd) {
        flushText()
        segments.push({ kind: 'atomic', raw: input.slice(math.from, math.to) })
        i = math.to
        continue
      }
      if (i + 1 < rangeEnd && input[i + 1] === '$') {
        textBuf += '$$'
        i += 2
        continue
      }
    }

    // 4. Markdown 图片 ![alt](url) 与链接 [label](url)（限制最大嵌套深度防极端构造爆栈）
    if (input[i] === '!' && i + 1 < rangeEnd && input[i + 1] === '[') {
      const closeBracket = maps.bracketCloseMap.get(i + 1) ?? -1
      if (closeBracket !== -1 && closeBracket + 1 < rangeEnd && input[closeBracket + 1] === '(') {
        const destEnd = maps.resolveDestEnd(closeBracket + 1)
        if (destEnd !== -1 && destEnd <= rangeEnd) {
          flushText()
          segments.push({ kind: 'atomic', raw: input.slice(i, destEnd) })
          i = destEnd
          continue
        }
      }
    }
    if (input[i] === '[' && depth < MAX_LINK_NESTING_DEPTH) {
      const closeBracket = maps.bracketCloseMap.get(i) ?? -1
      if (closeBracket !== -1 && closeBracket + 1 < rangeEnd && input[closeBracket + 1] === '(') {
        const destEnd = maps.resolveDestEnd(closeBracket + 1)
        if (destEnd !== -1 && destEnd <= rangeEnd) {
          flushText()
          const dest = input.slice(closeBracket, destEnd)
          segments.push({ kind: 'linkOpen', raw: '[' })
          tokenizeRichChunk(input, maps, i + 1, closeBracket, segments, depth + 1)
          segments.push({ kind: 'linkClose', raw: dest })
          i = destEnd
          continue
        }
      }
    }

    // 5. HTML 标签（含跨行 <pre>...</pre> / <code>...</code> 及块级标签阻断边界）
    if (input[i] === '<') {
      let cursor = i + 1
      let isClosing = false
      if (cursor < rangeEnd && input[cursor] === '/') {
        isClosing = true
        cursor++
      }
      const nameStart = cursor
      while (cursor < rangeEnd && isAsciiTagChar(input.charCodeAt(cursor)))
        cursor++
      const tagName = input.slice(nameStart, cursor).toLowerCase()
      const boundary = cursor < rangeEnd ? input[cursor] : ''
      const validBoundary = Boolean(tagName) && (boundary === '>' || boundary === '/' || boundary === ' ' || boundary === '\t' || boundary === '\n' || boundary === '\r')
      if (validBoundary) {
        let quote = ''
        let end = -1
        for (let j = cursor; j < rangeEnd; j++) {
          const ch = input[j]!
          if (quote) {
            if (ch === quote)
              quote = ''
          }
          else if (ch === '"' || ch === '\'') {
            quote = ch
          }
          else if (ch === '>') {
            end = j
            break
          }
        }
        if (end !== -1) {
          const rawTag = input.slice(i, end + 1)
          if (!isClosing && (tagName === 'code' || tagName === 'kbd' || tagName === 'pre' || tagName === 'script' || tagName === 'style')) {
            const closeRe = new RegExp(`</${tagName}\\s*>`, 'i')
            const closeMatch = closeRe.exec(input.slice(end + 1, rangeEnd))
            if (closeMatch) {
              const totalEnd = end + 1 + closeMatch.index + closeMatch[0].length
              flushText()
              segments.push({ kind: 'atomic', raw: input.slice(i, totalEnd) })
              i = totalEnd
              continue
            }
          }
          if (!isClosing && tagName === 'span' && /\bdata-icon\s*=/.test(rawTag)) {
            const closeSpan = /^<\/span\s*>/i.exec(input.slice(end + 1, rangeEnd))
            const totalEnd = closeSpan ? end + 1 + closeSpan[0].length : end + 1
            flushText()
            segments.push({ kind: 'atomic', raw: input.slice(i, totalEnd) })
            i = totalEnd
            continue
          }
          if (BLOCK_ATOMIC_HTML_TAGS.has(tagName)) {
            flushText()
            segments.push({ kind: 'atomic', raw: rawTag })
            i = end + 1
            continue
          }

          flushText()
          segments.push({
            kind: isClosing ? 'closeTag' : 'openTag',
            raw: rawTag,
          })
          i = end + 1
          continue
        }
      }
    }

    textBuf += input[i]
    i++
  }

  flushText()
  return segments
}

function formatRichChunk(chunk: string): string {
  const segments = tokenizeRichChunk(chunk)
  if (segments.length === 0)
    return chunk

  const result = segments.map(s => s.raw)

  let idx = 0
  while (idx < segments.length) {
    if (segments[idx]!.kind === 'atomic') {
      idx++
      continue
    }
    const runStart = idx
    while (idx < segments.length && segments[idx]!.kind !== 'atomic')
      idx++
    const runEnd = idx

    const textSlices: { segIndex: number, start: number, end: number }[] = []
    let combined = ''
    for (let s = runStart; s < runEnd; s++) {
      if (segments[s]!.kind === 'text' && segments[s]!.raw.length > 0) {
        const start = combined.length
        combined += segments[s]!.raw
        textSlices.push({ segIndex: s, start, end: combined.length })
      }
    }
    if (!combined)
      continue

    const insertions = computePanguInsertions(combined)
    if (insertions.length === 0)
      continue

    for (let k = insertions.length - 1; k >= 0; k--) {
      const pos = insertions[k]!
      const interior = textSlices.find(ts => pos > ts.start && pos < ts.end)
      if (interior) {
        const localOffset = pos - interior.start
        const cur = result[interior.segIndex]!
        result[interior.segIndex] = `${cur.slice(0, localOffset)} ${cur.slice(localOffset)}`
        continue
      }

      const leftSliceIdx = textSlices.findIndex(ts => ts.end === pos)
      if (leftSliceIdx === -1 || leftSliceIdx + 1 >= textSlices.length)
        continue
      const leftSegIdx = textSlices[leftSliceIdx]!.segIndex
      const rightSegIdx = textSlices[leftSliceIdx + 1]!.segIndex

      let hasCloseBetween = false
      let hasOpenBetween = false
      for (let m = leftSegIdx + 1; m < rightSegIdx; m++) {
        const kind = segments[m]!.kind
        if (kind === 'closeTag' || kind === 'linkClose')
          hasCloseBetween = true
        if (kind === 'openTag' || kind === 'linkOpen')
          hasOpenBetween = true
      }

      if (hasOpenBetween && !hasCloseBetween) {
        result[leftSegIdx] = `${result[leftSegIdx]} `
      }
      else {
        let lastCloseIdx = leftSegIdx
        for (let m = leftSegIdx + 1; m < rightSegIdx; m++) {
          if (segments[m]!.kind === 'closeTag' || segments[m]!.kind === 'linkClose')
            lastCloseIdx = m
        }
        result[lastCloseIdx] = `${result[lastCloseIdx]} `
      }
    }
  }

  return result.join('')
}

/**
 * 提取行首可选引用前缀（如 `> `、`>> `）后的围栏标记（```` ``` ```` 或 `~~~`）。
 */
function parseFenceLine(line: string): { marker: string, rest: string } | null {
  let cursor = 0
  while (cursor < line.length) {
    if (line[cursor] === ' ' || line[cursor] === '\t') {
      cursor++
      continue
    }
    if (line[cursor] === '>') {
      cursor++
      continue
    }
    break
  }
  const ch = line[cursor]
  if (ch !== '`' && ch !== '~')
    return null
  let count = 0
  while (line[cursor + count] === ch)
    count++
  if (count < 3)
    return null
  return {
    marker: ch.repeat(count),
    rest: line.slice(cursor + count).trim(),
  }
}

/**
 * 富文本 / Markdown 字符串盘古之白格式化（供 `callout.content` 等组件字段使用）：
 * 严格跳过围栏代码块（含引用内围栏）、跨行 `<pre>`/`<code>`、行内代码、LaTeX 公式、HTML 标签属性与 Markdown 链接目标地址。
 */
export function formatPanguRichText(markdown: string): string {
  if (!markdown)
    return markdown

  const hasCrLf = markdown.includes('\r\n')
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let proseBuf: string[] = []
  let inFence = false
  let fenceMarker = ''

  const flushProse = () => {
    if (proseBuf.length === 0)
      return
    out.push(formatRichChunk(proseBuf.join('\n')))
    proseBuf = []
  }

  for (const line of lines) {
    const fence = parseFenceLine(line)
    if (fence) {
      if (!inFence) {
        flushProse()
        inFence = true
        fenceMarker = fence.marker
        out.push(line)
        continue
      }
      if (fence.marker[0] === fenceMarker[0] && fence.marker.length >= fenceMarker.length && fence.rest === '') {
        inFence = false
        fenceMarker = ''
        out.push(line)
        continue
      }
    }

    if (inFence)
      out.push(line)
    else
      proseBuf.push(line)
  }

  flushProse()
  return out.join(hasCrLf ? '\r\n' : '\n')
}

function formatFieldByKind(value: string, kind: ComponentFieldKind): string {
  return kind === 'rich' ? formatPanguRichText(value) : formatPanguText(value)
}

/**
 * 对 `componentBlock` 的自然语言与富文本字段执行盘古之白格式化；无实质变更时返回原引用。
 */
export function formatComponentBlockProps(
  name: string | null | undefined,
  props: Record<string, unknown> | null | undefined,
  version?: number | null,
): Record<string, unknown> | null | undefined {
  if (!name || !props || typeof props !== 'object')
    return props
  const schema = COMPONENT_PANGU_SCHEMAS[name]
  if (!schema)
    return props

  let changed = false
  const nextProps: Record<string, unknown> = { ...props }

  if (schema.fields) {
    for (const [key, kind] of Object.entries(schema.fields)) {
      const raw = nextProps[key]
      if (typeof raw === 'string' && raw) {
        const formatted = formatFieldByKind(raw, kind)
        if (formatted !== raw) {
          nextProps[key] = formatted
          changed = true
        }
      }
    }
  }

  if (schema.arrayFields) {
    for (const [arrayKey, itemFields] of Object.entries(schema.arrayFields)) {
      const list = nextProps[arrayKey]
      if (!Array.isArray(list))
        continue
      let listChanged = false
      const nextList = list.map((item) => {
        if (!item || typeof item !== 'object')
          return item
        let itemChanged = false
        const nextItem: Record<string, unknown> = { ...(item as Record<string, unknown>) }
        for (const [fieldKey, kind] of Object.entries(itemFields)) {
          const raw = nextItem[fieldKey]
          if (typeof raw === 'string' && raw) {
            const formatted = formatFieldByKind(raw, kind)
            if (formatted !== raw) {
              nextItem[fieldKey] = formatted
              itemChanged = true
            }
          }
        }
        if (itemChanged) {
          listChanged = true
          return nextItem
        }
        return item
      })
      if (listChanged) {
        nextProps[arrayKey] = nextList
        changed = true
      }
    }
  }

  if (!changed)
    return props

  if (resolveComponent(name, props, version ?? null).ok && !resolveComponent(name, nextProps, version ?? null).ok)
    return props

  return nextProps
}

interface TextSliceNode {
  from: number
  to: number
  text: string
  marks: readonly Mark[]
  startInRun: number
  endInRun: number
}

type DocEdit
  = | { kind: 'insertSpace', pos: number, marks: readonly Mark[] }
    | { kind: 'updateComponent', pos: number, attrs: Record<string, unknown> }

function sharedBoundaryMarks(leftMarks: readonly Mark[], rightMarks: readonly Mark[]): readonly Mark[] {
  if (leftMarks.length === 0 || rightMarks.length === 0)
    return []
  return leftMarks.filter(mark => mark.isInSet(rightMarks))
}

function collectTextblockRunEdits(run: TextSliceNode[], edits: DocEdit[]) {
  if (run.length === 0)
    return
  const combined = run.map(item => item.text).join('')
  if (combined.length < 2)
    return

  const insertions = computePanguInsertions(combined)
  for (const offset of insertions) {
    const interior = run.find(seg => offset > seg.startInRun && offset < seg.endInRun)
    if (interior) {
      edits.push({
        kind: 'insertSpace',
        pos: interior.from + (offset - interior.startInRun),
        marks: interior.marks,
      })
      continue
    }

    const leftIdx = run.findIndex(seg => seg.endInRun === offset)
    if (leftIdx !== -1 && leftIdx + 1 < run.length) {
      const leftSeg = run[leftIdx]!
      const rightSeg = run[leftIdx + 1]!
      edits.push({
        kind: 'insertSpace',
        pos: leftSeg.to,
        marks: sharedBoundaryMarks(leftSeg.marks, rightSeg.marks),
      })
    }
  }
}

function collectDocPanguEdits(doc: PMNode): DocEdit[] {
  const edits: DocEdit[] = []

  doc.descendants((node, pos) => {
    if (SKIPPED_BLOCK_NODES.has(node.type.name) || node.type.spec.code)
      return false

    if (node.type.name === 'componentBlock') {
      const { name, props, version } = node.attrs as {
        name?: string | null
        props?: Record<string, unknown> | null
        version?: number | null
      }
      const nextProps = formatComponentBlockProps(name, props, version)
      if (nextProps !== props) {
        edits.push({
          kind: 'updateComponent',
          pos,
          attrs: { ...node.attrs, props: nextProps },
        })
      }
      return false
    }

    if (node.isTextblock) {
      let run: TextSliceNode[] = []
      let runLen = 0
      const flushRun = () => {
        if (run.length > 0) {
          collectTextblockRunEdits(run, edits)
          run = []
          runLen = 0
        }
      }

      node.forEach((child, childOffset) => {
        const childPos = pos + 1 + childOffset
        if (child.isText) {
          const text = child.text ?? ''
          const hasCodeMark = child.marks.some(mark => mark.type.name === 'code')
          if (!text || hasCodeMark) {
            flushRun()
            return
          }
          run.push({
            from: childPos,
            to: childPos + child.nodeSize,
            text,
            marks: child.marks,
            startInRun: runLen,
            endInRun: runLen + text.length,
          })
          runLen += text.length
          return
        }

        if (BARRIER_INLINE_NODES.has(child.type.name) || !child.isText) {
          flushRun()
        }
      })

      flushRun()
      return false
    }

    return true
  })

  return edits
}

/**
 * 基于当前 `EditorState` 构建单次可 `Ctrl+Z` 撤销的盘古之白 Transaction；
 * 若文档无任何实质改动，返回 `null`（不产生空 Transaction）。
 */
export function buildPanguTransaction(state: EditorState): Transaction | null {
  const edits = collectDocPanguEdits(state.doc)
  if (edits.length === 0)
    return null

  const tr = state.tr
  edits.sort((a, b) => b.pos - a.pos)
  for (const edit of edits) {
    if (edit.kind === 'insertSpace') {
      tr.insert(edit.pos, state.schema.text(' ', edit.marks))
    }
    else {
      tr.setNodeMarkup(edit.pos, undefined, edit.attrs)
    }
  }

  return tr.docChanged ? tr : null
}

/**
 * 在 Tiptap `Editor` 当前文档上执行盘古之白格式化（单步可撤销）；
 * 返回 `true` 表示有实际变更并已派发事务，`false` 表示无需调整或当前不可编辑。
 */
export function formatEditorPangu(editor: Editor | null | undefined): boolean {
  if (!editor || editor.isDestroyed || editor.view?.composing)
    return false
  const tr = buildPanguTransaction(editor.state)
  if (!tr)
    return false
  editor.view.dispatch(tr)
  return true
}

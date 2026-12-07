import type { LyricLine, LyricRomanWord, LyricWord, ResolvedLyrics } from './types'
import { isKana, toRomaji } from 'wanakana'

/**
 * 逐字音译（见 spec 8.5）：把整行音译切分到原文的音节上，使音译能显示在对应的字下方并随演唱擦除。
 * 对不齐时返回 null（宁缺勿错，只显示整行音译）：
 * 1. 纯汉字行（不含假名）：音译词数与有内容的音节数相同、且每个音节只有一个字时一一配对（拼音、粤拼）；
 *    若全为单块连写日文汉字（如 永遠 → eien），按音拍分配
 * 2. 含假名的行（日文）：通过全局最优动态规划（DP）将假名锚点、可选长音符（ー）、可选跳过拉丁词与
 *    待分配汉字块（含叠字 々）联合对齐，避免贪心前向查找在「命の / 笑顔が / 世界か」等处产生假阳性错位；
 *    严格模式无解时允许连续片假名外来词块通配回退（如 ラブ → love）
 * 3. 其他（纯拉丁文字、韩文等）不对齐
 * 来源本身带分段时间的音译（TTML 的 transliteration 分段、QQ 音乐 / 酷狗的音译 QRC）结合时间窗与假名读音校验归属，
 * 并对孤立单辅音促音段（如 だ/っ/て → da/t/te）做后处理合并为 da + tte。
 */

const MACRONS: Record<string, string> = { ā: 'aa', â: 'aa', ī: 'ii', î: 'ii', ū: 'uu', û: 'uu', ē: 'ee', ê: 'ee', ō: 'ou', ô: 'ou' }
const HAN_RE = /\p{Script=Han}/u
const SMALL_KANA_RE = /^[ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ]$/
const SOKUON_RE = /^[っッ]+$/
const TRAILING_SOKUON_RE = /[っッ]$/
const LONG_MARK_RE = /^[ー〜~]+$/
const KATAKANA_CHAR_RE = /^[\p{Script=Katakana}ー]+$/u
const ASCII_ALNUM_RE = /[a-z0-9]/
const SINGLE_CONSONANT_RE = /^[b-df-hj-np-tv-z]$/i
// 清洗词元中的空白与标点/符号（保留字母、汉字、假名、数字与日文长音符 ー/〜/~）
const NON_WORD_CHAR_RE = /(?![ー〜~])[\s\p{P}\p{S}]/gu
const VOWELS = new Set(['a', 'i', 'u', 'e', 'o'])
// 日文单音拍形态（用于 pairPerCharacter 逐音拍纯汉字行放行，拒绝中文声调/粤拼数字/复韵母）
const JAPANESE_MORA_TOKEN_RE = /^(?:[b-df-hj-np-tv-z]{0,2}[aeiou]|[nm])$/
const PURE_ASCII_LETTERS_RE = /^[a-z]+$/i
const EDGE_PUNCT_RE = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu
// 外来语二合假名标准合读表（与 Swift kanaDigraphs 对齐，弥补 wanakana 输出拆读的差异）
const LOANWORD_DIGRAPH_READINGS: Record<string, string> = {
  てぃ: 'ti',
  ティ: 'ti',
  てゅ: 'tyu',
  テュ: 'tyu',
  でぃ: 'di',
  ディ: 'di',
  でゅ: 'dyu',
  デュ: 'dyu',
  とぅ: 'tu',
  トゥ: 'tu',
  どぅ: 'du',
  ドゥ: 'du',
  うぃ: 'wi',
  ウィ: 'wi',
  うぇ: 'we',
  ウェ: 'we',
  うぉ: 'wo',
  ウォ: 'wo',
  ふぁ: 'fa',
  ファ: 'fa',
  ふぃ: 'fi',
  フィ: 'fi',
  ふぇ: 'fe',
  フェ: 'fe',
  ふぉ: 'fo',
  フォ: 'fo',
  ゔぁ: 'va',
  ヴァ: 'va',
  ゔぃ: 'vi',
  ヴィ: 'vi',
  ゔぇ: 've',
  ヴェ: 've',
  ゔぉ: 'vo',
  ヴォ: 'vo',
  つぁ: 'tsa',
  ツァ: 'tsa',
  つぃ: 'tsi',
  ツィ: 'tsi',
  つぇ: 'tse',
  ツェ: 'tse',
  つぉ: 'tso',
  ツォ: 'tso',
}
// 锚点前没有待分配的汉字时，允许跳过的字母数（促音重复的辅音等）
const MAX_STRAY_LETTERS = 2
// 每个待分配的汉字最多对应的字母数
const MAX_LETTERS_PER_HAN = 8
// DP 状态表与步数上限（防止超长畸形单行占用过多内存或深递归栈溢出）
const MAX_DP_STATES = 80_000
const MAX_DP_STEPS = 512
// 定时音译读音窗纠偏范围（±150ms）
const TIMED_MATCH_WINDOW_MS = 150

/** 折叠为小写 ASCII 字母、数字与注音符号：去掉声调符号，长音符号展开（ō → ou） */
function foldChar(char: string): string {
  const lower = char.toLowerCase()
  return MACRONS[lower] ?? lower.normalize('NFKD').replace(/[^a-z0-9\u3100-\u312F\u31A0-\u31BF]/g, '')
}

const fold = (text: string) => [...text].map(foldChar).join('')

interface TokenChar {
  raw: string
  folded: string[]
}

interface Token {
  text: string
  chars: TokenChar[]
  letters: string[]
}

function toToken(text: string): Token {
  const chars: TokenChar[] = []
  const letters: string[] = []
  for (const char of text) {
    const folded = [...foldChar(char)]
    chars.push({ raw: char, folded })
    for (const letter of folded)
      letters.push(letter)
  }
  return { text, chars, letters }
}

/** 按音拍切分字母（元音结尾为一拍；单独的 n/m、重复辅音的前一个各为一拍） */
function splitMorae(letters: string[]): string[][] {
  const result: string[][] = []
  let current: string[] = []
  letters.forEach((letter, i) => {
    const next = letters[i + 1]
    current.push(letter)
    if (
      VOWELS.has(letter)
      || ((letter === 'n' || letter === 'm') && current.length === 1 && (next == null || (!VOWELS.has(next) && next !== 'y')))
      || (next === letter && !VOWELS.has(letter))
    ) {
      result.push(current)
      current = []
    }
  })
  if (current.length > 0)
    result.push(current)
  return result
}

/** 合并孤立促音辅音后的有效音拍列表 */
function compactMorae(letters: string[]): string[][] {
  const morae: string[][] = []
  for (const mora of splitMorae(letters)) {
    if (morae.length > 0 && mora.length === 1 && !/[aeiounm]/.test(mora[0]))
      morae[morae.length - 1] = [...morae[morae.length - 1], ...mora]
    else
      morae.push(mora)
  }
  return morae
}

/** 把字母按音拍尽量平均地分成 count 份；音拍不够时返回 null（allowLetterSplit 时允许按字母兜底，供片假名外来词使用） */
function shareMorae(letters: string[], count: number, allowLetterSplit = false): string[][] | null {
  const morae = compactMorae(letters)
  if (morae.length >= count) {
    const result: string[][] = []
    let index = 0
    for (let k = 0; k < count; k++) {
      const take = Math.ceil((morae.length - index) / (count - k))
      result.push(morae.slice(index, index + take).flat())
      index += take
    }
    return result
  }
  if (!allowLetterSplit || letters.length < count)
    return null
  const result: string[][] = []
  let index = 0
  for (let k = 0; k < count; k++) {
    const take = Math.ceil((letters.length - index) / (count - k))
    result.push(letters.slice(index, index + take))
    index += take
  }
  return result
}

/** 剥离词元内的空白与标点/符号，仅保留可对齐的文字与长音符（如 "じゃん…" → "じゃん"、"とぅ とぅ とぅる" → "とぅとぅとぅる"） */
function stripNonWordChars(text: string): string {
  return text.replace(NON_WORD_CHAR_RE, '')
}

function isKanaOrLongMark(text: string): boolean {
  return Boolean(text) && [...text].every(ch => isKana(ch) || LONG_MARK_RE.test(ch))
}

/** 单假名/拗音的常见罗马音拼写变体（Hepburn / 训令式 / 唇音 m / 助词读音 / 外来语二合假名合读+拆读） */
function kanaUnitVariants(unit: string, isTrailingOrSingle: boolean): string[] {
  const loanword = LOANWORD_DIGRAPH_READINGS[unit]
  const base = loanword ?? fold(toRomaji(unit))
  if (!base)
    return []
  const set = new Set<string>([base])
  const unitChars = [...unit]
  if (unitChars.length === 2 && SMALL_KANA_RE.test(unitChars[1])) {
    const splitReading = fold(toRomaji(unitChars[0])) + fold(toRomaji(unitChars[1]))
    if (splitReading)
      set.add(splitReading)
    // 外来语二合假名（如 でぃ/ディ、とぅ/トゥ）仅保留自身合读与拆读，不经 extraMap["di"] 误派生 ji/zi
    if (loanword) {
      if (loanword === 'wo')
        set.add('o')
      return [...set]
    }
  }
  if (isTrailingOrSingle) {
    if (unit === 'は')
      set.add('wa')
    if (unit === 'へ')
      set.add('e')
    if (unit === 'を')
      set.add('o')
  }
  if (unit === 'ん' || unit === 'ン') {
    set.add('n')
    set.add('m')
  }
  const extraMap: Record<string, string[]> = {
    shi: ['si'],
    chi: ['ti'],
    tsu: ['tu'],
    fu: ['hu'],
    ji: ['zi', 'di'],
    zu: ['du', 'dzu'],
    di: ['ji', 'zi'],
    du: ['zu', 'dzu'],
    wo: ['o'],
    sha: ['sya'],
    shu: ['syu'],
    sho: ['syo'],
    cha: ['tya', 'cya'],
    chu: ['tyu', 'cyu'],
    cho: ['tyo', 'cyo'],
    ja: ['jya', 'zya'],
    ju: ['jyu', 'zyu'],
    jo: ['jyo', 'zyo'],
  }
  for (const v of [...set]) {
    const extras = extraMap[v]
    if (extras) {
      for (const e of extras)
        set.add(e)
    }
  }
  return [...set]
}

/** 为假名词元（单假名、拗音或多假名串，含词内促音 っ/ッ 与长音 ー）生成所有常见罗马音写法变体（上限 24 个防止组合爆炸） */
function buildKanaVariants(text: string): string[] {
  const chars = [...text]
  const units: { text: string, sokuonBefore: boolean }[] = []
  let pendingSokuon = false
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (SOKUON_RE.test(ch)) {
      pendingSokuon = true
      continue
    }
    if (LONG_MARK_RE.test(ch)) {
      if (units.length > 0)
        units.push({ text: ch, sokuonBefore: false })
      pendingSokuon = false
      continue
    }
    if (i + 1 < chars.length && SMALL_KANA_RE.test(chars[i + 1]) && isKana(ch)) {
      units.push({ text: ch + chars[i + 1], sokuonBefore: pendingSokuon })
      pendingSokuon = false
      i++
      continue
    }
    units.push({ text: ch, sokuonBefore: pendingSokuon })
    pendingSokuon = false
  }
  if (units.length === 0)
    return []

  let combos: string[] = ['']
  for (let u = 0; u < units.length; u++) {
    const { text: unit, sokuonBefore } = units[u]
    if (LONG_MARK_RE.test(unit)) {
      // 词元内部包含长音符 ー：取前一音节末尾元音作为可选拖长
      const nextCombos: string[] = []
      const seen = new Set<string>()
      for (const prefix of combos) {
        if (!seen.has(prefix)) {
          seen.add(prefix)
          nextCombos.push(prefix)
        }
        const lastChar = prefix[prefix.length - 1]
        if (lastChar && VOWELS.has(lastChar)) {
          const elongated = prefix + lastChar
          if (!seen.has(elongated)) {
            seen.add(elongated)
            nextCombos.push(elongated)
          }
        }
        if (nextCombos.length >= 24)
          break
      }
      combos = nextCombos
      continue
    }
    const rawOptions = kanaUnitVariants(unit, u === units.length - 1)
    if (rawOptions.length === 0)
      continue
    const options: string[] = []
    const optSeen = new Set<string>()
    for (const opt of rawOptions) {
      if (sokuonBefore && opt.length > 0 && !VOWELS.has(opt[0])) {
        const doubled = opt[0] + opt
        if (!optSeen.has(doubled)) {
          optSeen.add(doubled)
          options.push(doubled)
        }
        if (opt[0] === 'c') {
          const tch = `t${opt}`
          if (!optSeen.has(tch)) {
            optSeen.add(tch)
            options.push(tch)
          }
        }
      }
      else if (!optSeen.has(opt)) {
        optSeen.add(opt)
        options.push(opt)
      }
    }
    const nextCombos: string[] = []
    for (const prefix of combos) {
      for (const opt of options) {
        nextCombos.push(prefix + opt)
        if (nextCombos.length >= 24)
          break
      }
      if (nextCombos.length >= 24)
        break
    }
    combos = nextCombos
  }

  const expanded = new Set<string>(combos)
  for (const variant of combos) {
    if (variant.includes('ou')) {
      expanded.add(variant.replace(/ou/g, 'o'))
      expanded.add(variant.replace(/ou/g, 'oo'))
    }
    if (variant.includes('oo')) {
      expanded.add(variant.replace(/oo/g, 'ou'))
      expanded.add(variant.replace(/oo/g, 'o'))
    }
    if (variant.includes('ei')) {
      expanded.add(variant.replace(/ei/g, 'ee'))
      expanded.add(variant.replace(/ei/g, 'e'))
    }
    if (variant.includes('uu'))
      expanded.add(variant.replace(/uu/g, 'u'))
  }
  return [...expanded].filter(Boolean).sort((a, b) => (b.length !== a.length ? b.length - a.length : a.localeCompare(b)))
}

function matchesAt(letters: string[], at: number, reading: string): boolean {
  if (at + reading.length > letters.length)
    return false
  for (let i = 0; i < reading.length; i++) {
    if (letters[at + i] !== reading[i])
      return false
  }
  return true
}

interface RawSpec {
  kind: 'skip' | 'wild' | 'anchor' | 'optional_long' | 'optional_latin'
  variants: string[]
  precededBySokuon: boolean
  allowLetterSplit: boolean
  charWeight: number
}

/** 构造逐词元的对齐规格（剥离标点空格、合并独立小假名、推导长音符 ー 的期望元音、标记可选拉丁词与片假名外来词通配） */
function buildWordSpecs(words: LyricWord[], allowKatakanaWildcard: boolean): RawSpec[] {
  const texts = words.map(word => stripNonWordChars(word.text))
  const specs: RawSpec[] = texts.map((text, i) => {
    const prev = i > 0 ? texts[i - 1] : ''
    const precededBySokuon = Boolean(prev) && (SOKUON_RE.test(prev) || TRAILING_SOKUON_RE.test(prev))
    const charWeight = Math.max(1, [...text].length)
    if (!text || SOKUON_RE.test(text))
      return { kind: 'skip', variants: [], precededBySokuon, allowLetterSplit: false, charWeight: 1 }
    if (LONG_MARK_RE.test(text))
      return { kind: 'optional_long', variants: [], precededBySokuon, allowLetterSplit: false, charWeight: 1 }
    if (HAN_RE.test(text))
      return { kind: 'wild', variants: [], precededBySokuon, allowLetterSplit: false, charWeight }
    if (isKanaOrLongMark(text)) {
      const variants = buildKanaVariants(text)
      return variants.length > 0
        ? { kind: 'anchor', variants, precededBySokuon, allowLetterSplit: false, charWeight }
        : { kind: 'skip', variants: [], precededBySokuon, allowLetterSplit: false, charWeight: 1 }
    }
    const folded = fold(text)
    if (ASCII_ALNUM_RE.test(folded)) {
      return { kind: 'optional_latin', variants: [folded], precededBySokuon, allowLetterSplit: false, charWeight }
    }
    return { kind: 'skip', variants: [], precededBySokuon, allowLetterSplit: false, charWeight: 1 }
  })

  // 单独成音节的小假名（きゃ 中的 ゃ）与前一个假名合读
  for (let i = 1; i < texts.length; i++) {
    if (SMALL_KANA_RE.test(texts[i]) && isKana(texts[i - 1])) {
      specs[i - 1] = {
        kind: 'anchor',
        variants: buildKanaVariants(texts[i - 1] + texts[i]),
        precededBySokuon: specs[i - 1].precededBySokuon,
        allowLetterSplit: false,
        charWeight: specs[i - 1].charWeight,
      }
      specs[i] = { kind: 'skip', variants: [], precededBySokuon: false, allowLetterSplit: false, charWeight: 1 }
    }
  }

  // 为长音符 ー 推导前一个假名的末尾元音作为可选锚点
  for (let i = 0; i < specs.length; i++) {
    if (specs[i].kind !== 'optional_long')
      continue
    let vowel = ''
    for (let j = i - 1; j >= 0; j--) {
      if (specs[j].kind === 'skip')
        continue
      if (specs[j].kind === 'anchor' && specs[j].variants.length > 0) {
        const last = specs[j].variants[0].slice(-1)
        if (VOWELS.has(last))
          vowel = last
      }
      break
    }
    if (vowel) {
      specs[i].variants = [vowel]
    }
    else {
      specs[i].kind = 'skip'
    }
  }

  // 宽松回退模式：仅把连续片假名外来词块（≥2 字符，如 ラブ / スター / ソング）视作可按字母切分的通配块，汉字块恒不允许按字母拆拍
  if (allowKatakanaWildcard) {
    let i = 0
    while (i < texts.length) {
      if (!texts[i] || !KATAKANA_CHAR_RE.test(texts[i])) {
        i++
        continue
      }
      let j = i
      let charLen = 0
      while (j < texts.length && texts[j] && KATAKANA_CHAR_RE.test(texts[j])) {
        charLen += [...texts[j]].length
        j++
      }
      if (charLen >= 2) {
        for (let k = i; k < j; k++) {
          if (!SOKUON_RE.test(texts[k]))
            specs[k] = { kind: 'wild', variants: [], precededBySokuon: specs[k].precededBySokuon, allowLetterSplit: true, charWeight: specs[k].charWeight }
        }
      }
      i = j
    }
  }

  return specs
}

type DPStep
  = | { kind: 'wild', wordIndices: number[], allowLetterSplit: boolean, charWeight: number }
    | { kind: 'anchor', wordIndex: number, variants: string[], precededBySokuon: boolean }
    | { kind: 'optional', wordIndex: number, variants: string[], skipCost: number }

interface DPTransition {
  nextPos: number
  cost: number
  matchStart: number
  matchLen: number
  skipped: boolean
}

function isSokuonDoubleConsonant(prevLetter: string, nextLetter: string): boolean {
  if (VOWELS.has(prevLetter))
    return false
  return prevLetter === nextLetter || (prevLetter === 't' && nextLetter === 'c')
}

/**
 * 全局最优动态规划对齐：将音译字母数组 letters 分配给对应的词元下标。
 * 相比贪心前向查找，能彻底避免「命の (inochi no)」「笑顔が (egao ga)」「世界か (sekai ka)」中的假阳性截断。
 */
function assignLettersDP(
  letters: string[],
  words: LyricWord[],
  tokenEnds: Set<number>,
  allowKatakanaWildcard: boolean,
): number[] | null {
  const specs = buildWordSpecs(words, allowKatakanaWildcard)
  const steps: DPStep[] = []
  let pendingWild: number[] = []
  let pendingWildLetterSplit = false
  let pendingWildCharWeight = 0
  const flushWild = () => {
    if (pendingWild.length > 0) {
      steps.push({ kind: 'wild', wordIndices: pendingWild, allowLetterSplit: pendingWildLetterSplit, charWeight: pendingWildCharWeight })
      pendingWild = []
      pendingWildLetterSplit = false
      pendingWildCharWeight = 0
    }
  }

  specs.forEach((spec, idx) => {
    if (spec.kind === 'skip')
      return
    if (spec.kind === 'wild') {
      if (pendingWild.length > 0 && pendingWildLetterSplit !== spec.allowLetterSplit)
        flushWild()
      pendingWildLetterSplit = spec.allowLetterSplit
      pendingWildCharWeight += spec.charWeight
      pendingWild.push(idx)
      return
    }
    flushWild()
    if (spec.kind === 'anchor') {
      steps.push({ kind: 'anchor', wordIndex: idx, variants: spec.variants, precededBySokuon: spec.precededBySokuon })
    }
    else {
      steps.push({
        kind: 'optional',
        wordIndex: idx,
        variants: spec.variants,
        skipCost: spec.kind === 'optional_long' ? 1.2 : 2.5,
      })
    }
  })
  flushWild()

  if (steps.length === 0)
    return null

  const S = steps.length
  const L = letters.length
  if (S > MAX_DP_STEPS || (S + 1) * (L + 1) > MAX_DP_STATES)
    return null
  const INF = 1e9
  // 使用 NaN 作为未计算哨兵，避免合法负代价（boundaryBonus < 0）导致缓存未命中退化为指数搜索
  const memo = new Float64Array((S + 1) * (L + 1)).fill(Number.NaN)
  const choice = Array.from<DPTransition | null>({ length: (S + 1) * (L + 1) }).fill(null)

  const idxOf = (si: number, pos: number) => si * (L + 1) + pos

  const solve = (si: number, pos: number): number => {
    const key = idxOf(si, pos)
    if (!Number.isNaN(memo[key]))
      return memo[key]

    if (si === S) {
      const remain = L - pos
      // 末尾允许最多 MAX_STRAY_LETTERS 个尾随辅音/余音归并给最后一个已分配音节
      const res = remain <= MAX_STRAY_LETTERS ? remain * 4 : INF
      memo[key] = res
      return res
    }

    const step = steps[si]
    let bestCost = INF
    let bestTrans: DPTransition | null = null

    if (step.kind === 'wild') {
      const count = step.wordIndices.length
      // 多字混合词元（如 邪心ぽいな / 豹変する）按词元内字符数缩放上限，单汉字仍保持 MAX_LETTERS_PER_HAN
      const maxLen = Math.min(L - pos, Math.max(count * MAX_LETTERS_PER_HAN, step.charWeight * 5))
      for (let len = count; len <= maxLen; len++) {
        const slice = letters.slice(pos, pos + len)
        const morae = compactMorae(slice)
        if (!step.allowLetterSplit && morae.length < count)
          continue
        if (step.allowLetterSplit && slice.length < count)
          continue
        const tailCost = solve(si + 1, pos + len)
        if (tailCost >= INF)
          continue
        // 代价：偏好每个字符约 1.5~2 音拍，避免汉字吞掉紧随其后的促音重复辅音，并在音译空格边界给予显著加分
        const idealMora = Math.max(count * 2, Math.round(step.charWeight * 1.6))
        const moraPenalty = Math.abs(morae.length - idealMora) * 0.6
        const rawMorae = splitMorae(slice)
        const trailingGeminatePenalty = rawMorae.length > 0 && rawMorae[rawMorae.length - 1].length === 1 && !/[aeiounm]/.test(rawMorae[rawMorae.length - 1][0]) ? 1.0 : 0
        const boundaryBonus = tokenEnds.has(pos + len) ? -1.2 : 0
        const total = tailCost + moraPenalty + trailingGeminatePenalty + boundaryBonus
        if (total < bestCost) {
          bestCost = total
          bestTrans = { nextPos: pos + len, cost: total, matchStart: pos, matchLen: len, skipped: false }
        }
      }
    }
    else if (step.kind === 'anchor') {
      for (let stray = 0; stray <= MAX_STRAY_LETTERS && pos + stray < L; stray++) {
        for (const variant of step.variants) {
          if (!matchesAt(letters, pos + stray, variant))
            continue
          const nextPos = pos + stray + variant.length
          const tailCost = solve(si + 1, nextPos)
          if (tailCost >= INF)
            continue
          // 若 stray 恰好是促音重复辅音，代价较低；普通 stray 代价更高
          const isGeminate = stray === 1
            && step.precededBySokuon
            && isSokuonDoubleConsonant(letters[pos], variant[0])
          const strayCost = isGeminate ? 0.2 : stray * 3.5
          const boundaryBonus = tokenEnds.has(nextPos) ? -0.2 : 0
          const total = tailCost + strayCost + boundaryBonus
          if (total < bestCost) {
            bestCost = total
            bestTrans = { nextPos, cost: total, matchStart: pos + stray, matchLen: variant.length, skipped: false }
          }
        }
      }
    }
    else {
      // optional（长音符 ー 或可选英文词）：先尝试匹配，再允许 0 字母跳过
      for (const variant of step.variants) {
        if (!matchesAt(letters, pos, variant))
          continue
        const nextPos = pos + variant.length
        const tailCost = solve(si + 1, nextPos)
        if (tailCost >= INF)
          continue
        const boundaryBonus = tokenEnds.has(nextPos) ? -0.2 : 0
        const total = tailCost + boundaryBonus
        if (total < bestCost) {
          bestCost = total
          bestTrans = { nextPos, cost: total, matchStart: pos, matchLen: variant.length, skipped: false }
        }
      }
      const skipTail = solve(si + 1, pos)
      if (skipTail < INF) {
        const total = skipTail + step.skipCost
        if (total < bestCost) {
          bestCost = total
          bestTrans = { nextPos: pos, cost: total, matchStart: pos, matchLen: 0, skipped: true }
        }
      }
    }

    memo[key] = bestCost
    choice[key] = bestTrans
    return bestCost
  }

  const finalCost = solve(0, 0)
  if (finalCost >= INF)
    return null

  // 回溯最优路径，写入 owner[]
  const owner = Array.from<number>({ length: L }).fill(-1)
  let pos = 0
  let lastOwner = -1

  for (let si = 0; si < S; si++) {
    const trans = choice[idxOf(si, pos)]
    if (!trans)
      return null
    const step = steps[si]

    if (step.kind === 'wild') {
      const shares = shareMorae(letters.slice(pos, trans.nextPos), step.wordIndices.length, step.allowLetterSplit)
      if (!shares)
        return null
      let at = pos
      shares.forEach((share, k) => {
        for (let i = 0; i < share.length; i++)
          owner[at + i] = step.wordIndices[k]
        at += share.length
      })
      lastOwner = step.wordIndices[step.wordIndices.length - 1]
    }
    else if (step.kind === 'anchor') {
      // 处理锚点之前的 stray 字母：促音重复辅音归入当前假名（って → tte），避免把前字变成 dat 或拆出孤立 t
      for (let i = pos; i < trans.matchStart; i++) {
        const isGeminate = i === trans.matchStart - 1
          && step.precededBySokuon
          && trans.matchStart < L
          && isSokuonDoubleConsonant(letters[i], letters[trans.matchStart])
        owner[i] = isGeminate ? step.wordIndex : lastOwner
      }
      for (let i = trans.matchStart; i < trans.nextPos; i++)
        owner[i] = step.wordIndex
      lastOwner = step.wordIndex
    }
    else if (!trans.skipped) {
      for (let i = trans.matchStart; i < trans.nextPos; i++)
        owner[i] = step.wordIndex
      lastOwner = step.wordIndex
    }
    pos = trans.nextPos
  }

  // 行尾余留字母归最后一个已分配词元
  for (let i = pos; i < L; i++)
    owner[i] = lastOwner

  const first = owner.find(index => index >= 0)
  if (first == null)
    return null
  return owner.map(index => (index >= 0 ? index : first))
}

/** 音译段的长度权重：字母与数字的个数（至少为 1） */
const letterWeight = (text: string) => Math.max(1, fold(text).length)

/** 把一个时间段按各段的字母数依次分给这些段（同一个音节的多个音拍按顺序擦除，而不是同时擦除） */
function splitTime<T extends { text: string }>(items: T[], start: number, end: number): (T & { start: number, end: number })[] {
  const total = items.reduce((sum, item) => sum + letterWeight(item.text), 0)
  let at = start
  let used = 0
  return items.map((item) => {
    used += letterWeight(item.text)
    const next = start + Math.round((end - start) * used / total)
    const piece = { ...item, start: at, end: next }
    at = next
    return piece
  })
}

function build(tokens: Token[], ownerOfLetter: number[], words: LyricWord[]): LyricRomanWord[] {
  const result: LyricRomanWord[] = []
  let letter = 0
  tokens.forEach((token, t) => {
    if (token.letters.length === 0) {
      // 没有字母的词（标点）接在前一段后面
      if (result.length > 0)
        result[result.length - 1].text += ` ${token.text}`
      return
    }
    const runs: { word: number, text: string }[] = []
    let leadingNonLetters = ''
    const appendToRun = (owner: number, piece: string) => {
      if (runs.length > 0 && runs[runs.length - 1].word === owner) {
        runs[runs.length - 1].text += piece
      }
      else {
        runs.push({ word: owner, text: leadingNonLetters + piece })
        leadingNonLetters = ''
      }
    }
    for (const tc of token.chars) {
      if (tc.folded.length === 0) {
        if (runs.length > 0)
          runs[runs.length - 1].text += tc.raw
        else
          leadingNonLetters += tc.raw
        continue
      }
      const charOwners = tc.folded.map((_, k) => ownerOfLetter[letter + k])
      letter += tc.folded.length
      const firstOwner = charOwners[0]
      if (charOwners.every(o => o === firstOwner)) {
        // 同一字符展开的全部音素归属同一词元时保留原字符（声调/长音符如 gù / ō）
        appendToRun(firstOwner, tc.raw)
      }
      else {
        // 宏长音字符（如 ī -> ii、ō -> ou）跨词元切分时按展开后的单字母分别归入各自词元（ストーリー + sutōrī -> ri + i）
        tc.folded.forEach((ch, k) => appendToRun(charOwners[k], ch))
      }
    }
    if (t < tokens.length - 1 && runs.length > 0)
      runs[runs.length - 1].text += ' '
    for (const run of runs)
      result.push({ text: run.text, start: words[run.word].start, end: words[run.word].end, word: run.word })
  })
  // 同一个音节分到的多段依次分配它的时长
  return words.flatMap((word, index) => {
    const parts = result.filter(part => part.word === index)
    return parts.length > 1 ? splitTime(parts, word.start, word.end) : parts
  })
}

/** 拼音、粤拼等：纯汉字行的有内容音节与音译词一一配对；也兼容单块连写的日文纯汉字（如 永遠 → eien） */
function pairPerCharacter(tokens: Token[], words: LyricWord[]): LyricRomanWord[] | null {
  const text = words.map(word => word.text).join('')
  if ([...text].some(char => isKana(char)) || !HAN_RE.test(text))
    return null
  const content = words.flatMap((word, index) => (fold(word.text) || HAN_RE.test(word.text) ? [index] : []))
  const lettered = tokens.filter(token => token.letters.length > 0)
  if (content.length === lettered.length && content.every(index => [...stripNonWordChars(words[index].text)].length === 1 || !HAN_RE.test(words[index].text))) {
    return content.map((index, k) => ({
      text: lettered[k].text + (k < content.length - 1 ? ' ' : ''),
      start: words[index].start,
      end: words[index].end,
      word: index,
    }))
  }
  // 纯汉字日文短句（2~4 个单汉字词元）：兼容单块连写（永遠 → eien）与严格日文单音拍空格切分（人 生 → ji n se i），拒绝中文拼音/粤拼错配
  const isAllSingleHan = content.length >= 2 && content.length <= 4
    && content.every(index => [...stripNonWordChars(words[index].text)].length === 1 && HAN_RE.test(words[index].text))
  const allLetters = lettered.flatMap(t => t.letters)
  const isJapaneseMoraTokens = lettered.length > content.length
    && lettered.length <= content.length * 4
    && allLetters.length <= content.length * MAX_LETTERS_PER_HAN
    && lettered.every((t) => {
      const bare = t.text.replace(EDGE_PUNCT_RE, '')
      return PURE_ASCII_LETTERS_RE.test(bare) && JAPANESE_MORA_TOKEN_RE.test(bare.toLowerCase())
    })
  const isSingleBlockOrMoraSplit = (lettered.length === 1 && allLetters.length <= content.length * MAX_LETTERS_PER_HAN)
    || isJapaneseMoraTokens
  if (isAllSingleHan && isSingleBlockOrMoraSplit) {
    const shares = shareMorae(allLetters, content.length)
    if (shares) {
      const owners: number[] = []
      shares.forEach((share, k) => {
        for (let i = 0; i < share.length; i++)
          owners.push(content[k])
      })
      return build(tokens, owners, words)
    }
  }
  return null
}

/**
 * 促音后处理：若定时音译（如 QQ QRC / 酷狗 KRC）把单个辅音（t/k/p/s）独立挂在促音 っ/ッ 上，
 * 且紧随其后的假名音译以同辅音（或 t+ch）开头，则将该促音段归入后一个假名词元（だ/っ/て → da / "" / tte），
 * 保留其原始起止时间以实现平滑连续擦除，不再在 っ 下悬空孤立的 t。
 */
function normalizeSokuonParts(parts: LyricRomanWord[], words: LyricWord[]): LyricRomanWord[] {
  if (parts.length < 2)
    return parts
  const out = parts.map(item => ({ ...item }))
  for (let i = 0; i < out.length - 1; i++) {
    const cur = out[i]
    const next = out[i + 1]
    const curWordText = words[cur.word]?.text.trim() ?? ''
    if (!SOKUON_RE.test(curWordText))
      continue
    const curClean = fold(cur.text)
    const nextClean = fold(next.text)
    if (!SINGLE_CONSONANT_RE.test(curClean) || !nextClean)
      continue
    if (next.word === cur.word + 1 && isSokuonDoubleConsonant(curClean[0], nextClean[0])) {
      cur.word = next.word
      cur.text = cur.text.trim()
    }
  }
  return out
}

/** 把整行音译对齐到原文的音节上；对不齐时返回 null */
export function alignRomanization(romanization: string, words: LyricWord[]): LyricRomanWord[] | null {
  const tokens = romanization.split(/\s+/).filter(Boolean).map(toToken)
  if (words.length === 0 || !tokens.some(token => token.letters.length > 0))
    return null
  const paired = pairPerCharacter(tokens, words)
  if (paired)
    return paired
  if (![...words.map(word => word.text).join('')].some(char => isKana(char)))
    return null

  const letters: string[] = []
  const tokenEnds = new Set<number>()
  for (const token of tokens) {
    for (const l of token.letters)
      letters.push(l)
    if (token.letters.length > 0)
      tokenEnds.add(letters.length)
  }

  const hasKatakana = words.some(w => KATAKANA_CHAR_RE.test(stripNonWordChars(w.text)))
  const owners = assignLettersDP(letters, words, tokenEnds, false)
    ?? (hasKatakana ? assignLettersDP(letters, words, tokenEnds, true) : null)
  return owners ? build(tokens, owners, words) : null
}

/** 来源本身带逐字时间的音译（QQ 音乐的音译 QRC / 酷狗 KRC）：时间窗 + 假名读音纠偏归属，再合并孤立促音段 */
export function romanWordsFromTimed(items: { text: string, start: number, end: number }[], words: LyricWord[]): LyricRomanWord[] | null {
  const timed = items.filter(item => item.text.trim() && item.end > item.start)
  if (timed.length === 0 || words.length === 0)
    return null

  const specs = buildWordSpecs(words, false)
  const matchedAnchorWords = new Set<number>()
  let lastMatchedWord = -1

  const mapped = timed.map((item, itemIdx) => {
    let defaultWord = 0
    for (let i = 0; i < words.length && words[i].start <= item.start + 20; i++)
      defaultWord = i

    const itemFolded = fold(item.text)
    // 在 ±150ms 窗口内尝试对未占用的假名锚点纠偏；若 item 已完全落在默认汉字词元内部且更贴近默认词元，则不跨词劫持
    if (itemFolded) {
      let bestIdx = -1
      let bestDist = Infinity
      for (let i = Math.max(0, lastMatchedWord); i < words.length; i++) {
        if (matchedAnchorWords.has(i))
          continue
        const dist = Math.abs(words[i].start - item.start)
        if (dist > TIMED_MATCH_WINDOW_MS)
          continue
        const spec = specs[i]
        if (spec.kind !== 'anchor' || !spec.variants.includes(itemFolded))
          continue
        if (i > defaultWord) {
          const defWord = words[defaultWord]
          const insideDefault = item.start >= defWord.start - 20 && item.end <= Math.min(defWord.end, words[i].start) + 20
          if (insideDefault && !matchedAnchorWords.has(defaultWord))
            continue
          // 若紧随其后的音译项更贴近该锚点且读音也匹配，则把该锚点留给后续项
          const nextItem = timed[itemIdx + 1]
          if (nextItem) {
            const nextFolded = fold(nextItem.text)
            if (nextFolded && spec.variants.includes(nextFolded) && Math.abs(words[i].start - nextItem.start) < dist)
              continue
          }
        }
        if (dist < bestDist) {
          bestIdx = i
          bestDist = dist
        }
      }
      if (bestIdx >= 0) {
        lastMatchedWord = bestIdx
        matchedAnchorWords.add(bestIdx)
        return { text: item.text, start: item.start, end: item.end, word: bestIdx }
      }
    }

    let word = defaultWord
    // 若当前落点是已精确匹配过的假名锚点，且紧邻的下一词元在 ±150ms 窗口内且更接近，则顺延给下一词元避免挤在同一假名下
    if (
      matchedAnchorWords.has(word)
      && word + 1 < words.length
      && Math.abs(words[word + 1].start - item.start) <= TIMED_MATCH_WINDOW_MS
      && Math.abs(words[word + 1].start - item.start) < Math.abs(words[word].start - item.start)
    ) {
      word = word + 1
    }
    if (word > lastMatchedWord)
      lastMatchedWord = word
    return { text: item.text, start: item.start, end: item.end, word }
  })

  return normalizeSokuonParts(mapped, words)
}

/**
 * 带时间的音译分段（TTML 的 transliteration）：按开始时间对到原文音节（开始时间相同的那个，否则为在它之前开始的最后一个），
 * 一段里有多个音拍（以空格分开，如 hi ka ri）时拆开并按字母数依次分配这一段的时长
 */
export function romanWordsFromSpans(spans: { text: string, start: number, end: number }[], words: LyricWord[]): LyricRomanWord[] | null {
  if (spans.length === 0 || words.length === 0)
    return null
  const result: LyricRomanWord[] = []
  for (const span of spans) {
    let word = 0
    for (let i = 0; i < words.length && words[i].start <= span.start + 20; i++)
      word = i
    const morae = span.text.split(/\s+/).filter(Boolean).map(text => ({ text, word }))
    result.push(...splitTime(morae, span.start, span.end))
  }
  return result.length > 0 ? normalizeSokuonParts(result, words) : null
}

/** 给逐字歌词中还没有逐字音译的行对齐音译 */
export function withRomanizationWords(lyrics: ResolvedLyrics): ResolvedLyrics {
  if (!lyrics.wordTimed)
    return lyrics
  let changed = false
  const lines = lyrics.lines.map((line): LyricLine => {
    if (!line.romanization || line.romanizationWords)
      return line
    const aligned = alignRomanization(line.romanization, line.words)
    if (!aligned)
      return line
    changed = true
    return { ...line, romanizationWords: aligned }
  })
  return changed ? { ...lyrics, lines } : lyrics
}

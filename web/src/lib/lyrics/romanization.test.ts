import type { LyricWord } from './types'
import { describe, expect, it } from 'vitest'
import { alignRomanization, romanWordsFromSpans, romanWordsFromTimed } from './romanization'

/** 每个字一个音节，依次 500ms */
function syllables(text: string): LyricWord[] {
  return [...text].map((char, i) => ({ text: char, start: i * 500, end: i * 500 + 500 }))
}

/** 每个音节显示的音译（按音节拼接） */
function byWord(words: LyricWord[], romanization: string) {
  const aligned = alignRomanization(romanization, words)
  if (!aligned)
    return null
  return words.map((_, i) => aligned.filter(part => part.word === i).map(part => part.text).join(''))
}

describe('逐字音译', () => {
  it('日文：假名作为锚点，汉字分到其间的音拍；助词は读作 wa，长音符 ー 精准分配拖长元音', () => {
    expect(byWord(syllables('初めてのルーブルは'), 'hajimete no ruuburu wa')).toEqual(['haji', 'me', 'te ', 'no ', 'ru', 'u', 'bu', 'ru ', 'wa'])
    expect(byWord(syllables('スーパー'), 'su u pa a')).toEqual(['su ', 'u ', 'pa ', 'a'])
  })

  it('日文：促音的辅音并入后一个假名、拗音的小假名并入前一个假名', () => {
    expect(byWord(syllables('きっと'), 'kitto')).toEqual(['ki', '', 'tto'])
    expect(byWord(syllables('きゃく'), 'kyaku')).toEqual(['kya', '', 'ku'])
    expect(byWord(syllables('出会って'), 'deatte')).toEqual(['de', 'a', '', 'tte'])
  })

  it('日文：多个汉字按音拍平均分配，音拍不够时对不齐', () => {
    expect(byWord(syllables('私だけ'), 'watashi dake')).toEqual(['watashi ', 'da', 'ke'])
    expect(alignRomanization('a ke', syllables('出会け'))).toBeNull()
  })

  it('a1：DP 全局最优对齐避免贪心假阳性（命の / 笑顔が / 世界か）', () => {
    expect(byWord(syllables('命の'), 'i no chi no')).toEqual(['i no chi ', 'no'])
    expect(byWord(syllables('笑顔が'), 'e ga o ga')).toEqual(['e ga ', 'o ', 'ga'])
    expect(byWord(syllables('世界か'), 'se ka i ka')).toEqual(['se ka ', 'i ', 'ka'])
    expect(byWord(syllables('命の笑顔が咲く世界'), 'inochi no egao ga saku sekai')).toEqual([
      'inochi ',
      'no ',
      'ega',
      'o ',
      'ga ',
      'sa',
      'ku ',
      'seka',
      'i',
    ])
  })

  it('a3/A9：覆盖训令式、唇音 m、长音与多字词元内助词变体', () => {
    expect(byWord(syllables('がんばって'), 'gambatte')).toEqual(['ga', 'm', 'ba', '', 'tte'])
    expect(byWord(syllables('しい'), 'sii')).toEqual(['si', 'i'])
    expect(byWord([{ text: 'では', start: 0, end: 500 }, { text: 'また', start: 500, end: 1000 }], 'dewa mata')).toEqual(['dewa ', 'mata'])
  })

  it('a4：叠字符号 々 纳入汉字音拍分配，不再被当标点跳过', () => {
    expect(byWord(syllables('日々の'), 'hi bi no')).toEqual(['hi ', 'bi ', 'no'])
    expect(byWord(syllables('人々よ'), 'hi to bi to yo')).toEqual(['hi to ', 'bi to ', 'yo'])
  })

  it('a6/A7/A8：片假名外来词还原英文、纯汉字日文连写、日英混排省略英文词', () => {
    const katakanaAligned = byWord(syllables('ラブソングを'), 'love song o')
    expect(katakanaAligned).not.toBeNull()
    expect(katakanaAligned![5]).toBe('o')
    expect(katakanaAligned!.slice(0, 5).join('').replace(/\s+/g, '')).toBe('lovesong')
    expect(byWord(syllables('永遠'), 'eien')).toEqual(['ei', 'en'])
    const mixed: LyricWord[] = [
      { text: 'My ', start: 0, end: 300 },
      { text: 'Love ', start: 300, end: 600 },
      { text: '君', start: 600, end: 1000 },
      { text: 'だ', start: 1000, end: 1300 },
      { text: 'け', start: 1300, end: 1600 },
    ]
    expect(byWord(mixed, 'kimi dake')).toEqual(['', '', 'kimi ', 'da', 'ke'])
  })

  it('音译与原文对不上时不对齐（宁缺勿错）', () => {
    expect(alignRomanization('sayonara', syllables('初めての'))).toBeNull()
  })

  it('纯汉字行：音译词与字一一配对（拼音），数量对不上时不对齐', () => {
    expect(byWord(syllables('故事的小黄花'), 'gù shì de xiǎo huáng huā')).toEqual(['gù ', 'shì ', 'de ', 'xiǎo ', 'huáng ', 'huā'])
    expect(alignRomanization('gushi de xiao huanghua', syllables('故事的小黄花'))).toBeNull()
  })

  it('纯拉丁文字与韩文不对齐', () => {
    expect(alignRomanization('hello', [{ text: 'hello', start: 0, end: 500 }])).toBeNull()
    expect(alignRomanization('sa rang', syllables('사랑'))).toBeNull()
  })

  it('来源自带逐字时间的音译按时间窗与读音校验归属，并合并孤立促音段', () => {
    const words = [{ text: '初', start: 20699, end: 21133 }, { text: 'め', start: 21133, end: 21302 }]
    const parts = romanWordsFromTimed([{ text: 'ha ', start: 20699, end: 20718 }, { text: 'ji ', start: 20718, end: 21133 }, { text: 'me ', start: 21133, end: 21302 }], words)
    expect(parts?.map(part => [part.text, part.word])).toEqual([['ha ', 0], ['ji ', 0], ['me ', 1]])

    // T1：音译时间戳比原文早 60ms 抖动时，通过假名读音窗纠偏不串位
    const jitterWords = [
      { text: '君', start: 1000, end: 1300 },
      { text: 'の', start: 1300, end: 1500 },
      { text: '名', start: 1500, end: 1800 },
    ]
    const jitterParts = romanWordsFromTimed([
      { text: 'ki ', start: 1000, end: 1150 },
      { text: 'mi ', start: 1150, end: 1240 },
      { text: 'no ', start: 1240, end: 1460 },
      { text: 'na ', start: 1460, end: 1780 },
    ], jitterWords)
    expect(jitterParts?.map(p => [p.text.trim(), p.word])).toEqual([['ki', 0], ['mi', 0], ['no', 1], ['na', 2]])

    // T2：孤立促音段 da / t / te 归并到后一个假名 → da / tte
    const sokuonWords = [
      { text: 'だ', start: 1000, end: 1200 },
      { text: 'っ', start: 1200, end: 1300 },
      { text: 'て', start: 1300, end: 1600 },
    ]
    const sokuonParts = romanWordsFromTimed([
      { text: 'da ', start: 1000, end: 1200 },
      { text: 't ', start: 1200, end: 1300 },
      { text: 'te ', start: 1300, end: 1600 },
    ], sokuonWords)
    expect(sokuonParts?.map(p => [p.text.trim(), p.word])).toEqual([['da', 0], ['t', 2], ['te', 2]])

    // P1 回归：0ms 完美时间戳下汉字音拍（花=ha+na）不得被后续假名锚点（は）劫持
    const perfectWords = [
      { text: '花', start: 1000, end: 1150 },
      { text: 'は', start: 1150, end: 1300 },
    ]
    const perfectParts = romanWordsFromTimed([
      { text: 'ha', start: 1000, end: 1075 },
      { text: 'na', start: 1075, end: 1150 },
      { text: 'wa', start: 1150, end: 1300 },
    ], perfectWords)
    expect(perfectParts?.map(p => [p.text.trim(), p.word])).toEqual([['ha', 0], ['na', 0], ['wa', 1]])
  })

  it('cR 回归：DP 负代价大行不退化、词内促音、宏长音跨词切分、全角拉丁与多字符长音', () => {
    // P0：25 组含负 boundaryBonus 的重复行必须瞬间命中记忆化
    const longWords = syllables('愛と'.repeat(25))
    const longRoma = 'ai to '.repeat(25).trim()
    const longAligned = alignRomanization(longRoma, longWords)
    expect(longAligned).not.toBeNull()
    expect(longAligned?.length).toBeGreaterThanOrEqual(50)

    // P1：多假名合词内部促音（きっと）不丢失
    expect(byWord([{ text: 'きっと', start: 0, end: 500 }], 'kitto')).toEqual(['kitto'])

    // P1：宏长音字符（ī/ū/ā）跨词元切分展开为单字母而非误切原字
    expect(byWord(syllables('ストーリー'), 'sutōrī')).toEqual(['su', 'tō', '', 'ri', 'i'])
    expect(byWord(syllables('スーパー'), 'sūpā')).toEqual(['su', 'u', 'pa', 'a'])

    // P2：全角拉丁词与多字符长音符不导致对齐失败
    const fullwidth: LyricWord[] = [
      { text: 'ＬＯＶＥ', start: 0, end: 500 },
      { text: '君', start: 500, end: 1000 },
      { text: 'へ', start: 1000, end: 1500 },
    ]
    expect(byWord(fullwidth, 'love kimi e')).toEqual(['love ', 'kimi ', 'e'])
    expect(byWord([{ text: 'あ', start: 0, end: 300 }, { text: 'ーー', start: 300, end: 600 }, { text: 'ね', start: 600, end: 900 }], 'aa ne')).toEqual(['a', 'a ', 'ne'])

    // R2 回归：纯汉字音拍不足时严守宁缺勿错（不得被片假名通配误放开按字母拆拍）
    expect(alignRomanization('ko no', syllables('世界の'))).toBeNull()
    expect(alignRomanization('ka ke', syllables('出会け'))).toBeNull()

    // R2 回归：多音拍汉字靠后音拍（命=i+no+chi）0ms 完美时间戳不得被后续假名锚点 の 劫持
    const inochiWords = [
      { text: '命', start: 1000, end: 1240 },
      { text: 'の', start: 1240, end: 1400 },
    ]
    const inochiParts = romanWordsFromTimed([
      { text: 'i', start: 1000, end: 1130 },
      { text: 'no', start: 1130, end: 1185 },
      { text: 'chi', start: 1185, end: 1240 },
      { text: 'no', start: 1240, end: 1400 },
    ], inochiWords)
    expect(inochiParts?.map(p => [p.text.trim(), p.word])).toEqual([['i', 0], ['no', 0], ['chi', 0], ['no', 1]])

    // AMLL 实曲回归（《神っぽいな》）：带标点/空格的假名词元、小假名拆读、多字混合词元、ディ/ティ与纯汉字逐音拍空格
    expect(byWord([{ text: 'とぅ とぅ とぅる', start: 0, end: 1000 }, { text: '「風」', start: 1000, end: 1500 }], 'to u to u to u ru "fuu"')).toEqual(['to u to u to u ru ', '"fuu"'])
    expect(byWord([{ text: 'かっこ', start: 0, end: 300 }, { text: 'いい', start: 300, end: 600 }, { text: 'じゃん…', start: 600, end: 900 }], 'ka kko i i ja n ...')).toEqual(['ka kko ', 'i i ', 'ja n  ...'])
    expect(byWord([{ text: 'その歌', start: 0, end: 500 }, { text: 'そのメロディ', start: 500, end: 1000 }], 'so no u ta so no me ro di')).toEqual(['so no u ta ', 'so no me ro di'])
    expect(byWord([{ text: '玉座で', start: 0, end: 400 }, { text: '豹変する', start: 400, end: 800 }, { text: '小物達', start: 800, end: 1200 }], 'gyo ku za de hyo u he n su ru ko mo no ta chi')).not.toBeNull()
    expect(byWord(syllables('人生'), 'ji n se i')).toEqual(['ji n ', 'se i'])

    // AMLL CR 回归：词内波浪长音、带标点纯汉字 1:1、外来语二合假名合读与不串扰、拒绝中文/粤拼错配
    expect(byWord([{ text: 'ありがとう〜', start: 0, end: 1000 }], 'arigatou')).toEqual(['arigatou'])
    expect(byWord([{ text: '「風」', start: 0, end: 500 }], 'fuu')).toEqual(['fuu'])
    expect(byWord([{ text: 'とぅ', start: 0, end: 300 }, { text: 'る', start: 300, end: 600 }], 'tu ru')).toEqual(['tu ', 'ru'])
    expect(alignRomanization('ji su', [{ text: 'でぃ', start: 0, end: 300 }, { text: 'す', start: 300, end: 600 }])).toBeNull()
    expect(alignRomanization('nǐ hǎo ma', syllables('你好'))).toBeNull()
    expect(alignRomanization('m4 ho2 aa3', syllables('唔好'))).toBeNull()
  })

  it('同一个音节分到多段时按字母数依次分配时长，从左到右擦除', () => {
    // 光散：没有假名作锚点时平均分音拍（光 → hi ka，散 → ri chi），每段在所属音节的时间内依次占用
    const words = syllables('が光散ら')
    const aligned = alignRomanization('ga hi ka ri chi ra', words)!
    const light = aligned.filter(part => part.word === 1).map(part => [part.text.trim(), part.start, part.end])
    expect(light).toEqual([['hi', 500, 750], ['ka', 750, 1000]])
  })

  it('带时间的音译分段（TTML）按开始时间对到音节，一段里的多个音拍依次分配时长', () => {
    // 光 [1000, 1600)、散 [1600, 1900)：分段 hi ka ri 对光、chi 对散
    const words: LyricWord[] = [{ text: '光', start: 1000, end: 1600 }, { text: '散', start: 1600, end: 1900 }]
    const parts = romanWordsFromSpans([{ text: 'hi ka ri', start: 1000, end: 1600 }, { text: 'chi', start: 1600, end: 1900 }], words)!
    expect(parts.map(part => [part.text, part.word, part.start, part.end])).toEqual([
      ['hi', 0, 1000, 1200],
      ['ka', 0, 1200, 1400],
      ['ri', 0, 1400, 1600],
      ['chi', 1, 1600, 1900],
    ])
    expect(romanWordsFromSpans([], words)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { placeRuby, romanJoins, rubyGroups, rubyText } from './ruby-layout'

const part = (text: string, word: number) => ({ text, start: 0, end: 0, word })

describe('注音行', () => {
  it('日文词内逐字连排，保留空白及非日语边界', () => {
    const parts = [part('se', 0), part('kai', 1), part('he', 2)]
    expect([...romanJoins(['世', '界', 'へ'], parts)]).toEqual([1])
    expect(romanJoins(['世 ', '界', 'へ'], parts).size).toBe(0)
    expect(romanJoins(['世', '界'], parts).size).toBe(0)
  })

  it('词组读音在防碰撞后的区间中连排，保留相邻词间距', () => {
    const metrics = [0, 30, 60].map(left => ({
      left,
      top: 0,
      charWidth: 30,
      rubyWidth: 12,
      firstWidth: 12,
      joined: left === 30,
    }))
    const [a, b, c] = placeRuby(metrics, 3)
    expect(a.offset + 12).toBe(30 + b.offset)
    expect(30 + b.offset + 12).toBeLessThan(60 + c.offset)
  })

  it('显示时去掉音译首尾的空白与标点', () => {
    expect(rubyText('i  、')).toBe('i')
    expect(rubyText('u  。')).toBe('u')
    expect(rubyText('ka ')).toBe('ka')
    expect(rubyText('、')).toBe('')
    // 台式注音轻声点 `˙`（U+02D9）不得当作边缘标点剥离
    expect(rubyText('˙ㄇㄣ')).toBe('˙ㄇㄣ')
    expect(rubyText('˙ㄇㄣ ，')).toBe('˙ㄇㄣ')
  })

  it('按字分组：网易云每个音拍后都有空格，同一个字的音拍连在一起；只剩标点的段丢弃', () => {
    // ただ暖かい、感情。 的网易云音译：ta da a ta ta ka i 、 ka n jo u 。
    const parts = [part('ta ', 0), part('da ', 1), part('a ', 2), part('ta ', 2), part('ta ', 2), part('ka ', 3), part('i  、', 4), part('ka ', 6), part('n ', 6), part('jo ', 7), part('u  。', 7)]
    const groups = rubyGroups(parts).map(group => [group.word, group.parts.map(item => rubyText(item.text)).join('')])
    expect(groups).toEqual([[0, 'ta'], [1, 'da'], [2, 'atata'], [3, 'ka'], [4, 'i'], [6, 'kan'], [7, 'jou']])
    expect(rubyGroups([part('、', 5)])).toEqual([])
  })

  it('整段音译居中于底字，适度宽音译优先通过双向借位吸收重叠而不推裂正文', () => {
    // 两个 30px 宽的字，音译 10px 宽：各自居中，不推移
    const placed = placeRuby([
      { left: 0, top: 0, charWidth: 30, firstWidth: 10, rubyWidth: 10 },
      { left: 30, top: 0, charWidth: 30, firstWidth: 10, rubyWidth: 10 },
    ], 4)
    expect(placed).toEqual([{ shift: 0, offset: 10 }, { shift: 0, offset: 10 }])

    // 类似「道(michi) し(shi)」：整段居中 + 双向借位吸收，不给「し」产生正文裂隙
    const michi = placeRuby([
      { left: 0, top: 0, charWidth: 26, firstWidth: 14, rubyWidth: 14 },
      { left: 26, top: 0, charWidth: 26, firstWidth: 16, rubyWidth: 38 },
      { left: 52, top: 0, charWidth: 26, firstWidth: 18, rubyWidth: 18 },
    ], 3.5)
    expect(michi.map(p => p.shift)).toEqual([0, 0, 0])
  })

  it('l6：行首宽音译严格钳制在 rowLeft 内，即使 offsetParent 偏移非 0 也不向左越界裁切', () => {
    // 模拟 offsetParent 带 16px 左 padding（rowLeft = 16），首字「命(inochi)」宽 44px > 字宽 26px
    const placed = placeRuby([
      { left: 16, top: 0, charWidth: 26, firstWidth: 6, rubyWidth: 44, rowLeft: 16 },
      { left: 42, top: 0, charWidth: 26, firstWidth: 14, rubyWidth: 14, rowLeft: 16 },
    ], 3.5)
    // 首字左缘必须 >= rowLeft (16)，即 offset >= 0
    expect(placed[0].offset).toBe(0)
    expect(16 + placed[0].offset).toBeGreaterThanOrEqual(16)
    // 第二段左缘必须在首段右缘 + gap (16 + 44 + 3.5 = 63.5) 之后
    const secondStart = 42 + placed[1].shift + placed[1].offset
    expect(secondStart).toBeGreaterThanOrEqual(16 + 44 + 3.5 - 0.01)
  })

  it('极端宽音译双向借位仍吸不完时施加最小推移，换排后重新开始', () => {
    const placed = placeRuby([
      { left: 0, top: 0, charWidth: 24, firstWidth: 6, rubyWidth: 60 },
      { left: 24, top: 0, charWidth: 24, firstWidth: 12, rubyWidth: 12 },
      { left: 48, top: 0, charWidth: 24, firstWidth: 12, rubyWidth: 12 },
      // 换排
      { left: 0, top: 40, charWidth: 24, firstWidth: 12, rubyWidth: 12 },
    ], 4)
    expect(placed[0].shift).toBe(0)
    expect(placed[1].shift).toBeGreaterThan(0)
    // 推移量应显著小于旧版单向右推，因为当前段先吸收了一部分右偏
    expect(placed[1].shift).toBeLessThan(36)
    expect(placed[3].shift).toBe(0)
  })

  it('l3：提供 maxRight 时，行尾溢出的宽音译在不撞前段的前提下向左钳回防裁切', () => {
    const placed = placeRuby([
      { left: 0, top: 0, charWidth: 24, firstWidth: 8, rubyWidth: 8, rowLeft: 0, maxRight: 60 },
      { left: 24, top: 0, charWidth: 24, firstWidth: 16, rubyWidth: 40, rowLeft: 0, maxRight: 60 },
    ], 3)
    const lastEnd = 24 + placed[1].shift + placed[1].offset + 40
    expect(lastEnd).toBeLessThanOrEqual(60 + 0.01)
  })

  it('词内连续子音节使用紧凑防撞间距，避免将同一个外语多音节词撑裂', () => {
    const intra = placeRuby([
      { left: 0, top: 0, charWidth: 16, firstWidth: 15, rubyWidth: 15 },
      { left: 16, top: 0, charWidth: 16, firstWidth: 12, rubyWidth: 12, intraWord: true },
    ], 6)
    expect(intra[1].shift).toBe(0)
  })
})

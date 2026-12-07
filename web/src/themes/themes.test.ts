import { describe, expect, it } from 'vitest'
import { themeAttributes, themeCssVars } from './apply'
import { getThemeDecor, THEME_DECOR } from './decor'
import { getThemeIcon, THEME_ICONS } from './icons'
import { BUILTIN_THEMES } from './index'
import { parseThemeDefinition } from './schema'
import { SCENE_PARTICLE_KINDS, THEME_ICON_NAMES, THEME_ICON_SLOTS } from './types'

describe('内置主题数据', () => {
  it('图标槽位与装饰数据都指向真实存在的图元', () => {
    for (const theme of BUILTIN_THEMES) {
      for (const [slot, name] of Object.entries(theme.icons ?? {})) {
        expect(THEME_ICON_SLOTS).toContain(slot)
        expect(THEME_ICON_NAMES).toContain(name)
        expect(getThemeIcon(name), `${theme.id} 的 ${slot} 图标`).toBeTruthy()
      }
      for (const item of [...(theme.decorLeft ?? []), ...(theme.decorRight ?? [])]) {
        expect(getThemeDecor(item.glyph), `${theme.id} 的 ${item.glyph} 装饰`).toBeTruthy()
        expect(item.size).toBeGreaterThanOrEqual(16)
        expect(item.size).toBeLessThanOrEqual(240)
        expect(item.x).toBeGreaterThanOrEqual(-20)
        expect(item.y).toBeGreaterThanOrEqual(-20)
      }
    }
  })

  it('每个主题都至少换了点赞图标', () => {
    for (const theme of BUILTIN_THEMES)
      expect(theme.icons?.like, theme.id).toBeTruthy()
  })

  it('点赞、评论、浏览三个并排显示的统计图标互不相同', () => {
    for (const theme of BUILTIN_THEMES) {
      const { like, comment, view } = theme.icons ?? {}
      const names = [like, comment, view].filter(Boolean)
      expect(new Set(names).size, theme.id).toBe(names.length)
    }
  })

  it('id 唯一', () => {
    const ids = BUILTIN_THEMES.map(t => t.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('装饰图元表与类型定义一致，且不再包含已移除的樱花季与毕业季', () => {
    expect(Object.keys(THEME_DECOR).length).toBeGreaterThan(10)
    expect(Object.keys(THEME_ICONS).length).toBe(THEME_ICON_NAMES.length)
    const ids = new Set(BUILTIN_THEMES.map(t => t.id))
    expect(ids.has('sakura')).toBe(false)
    expect(ids.has('graduation')).toBe(false)
    for (const theme of BUILTIN_THEMES) {
      if (theme.particle)
        expect(SCENE_PARTICLE_KINDS).toContain(theme.particle)
    }
  })

  it('仅万圣节、跨年与中秋绑定默认暗色模式', () => {
    const modeBound = BUILTIN_THEMES.filter(t => t.mode).map(t => `${t.id}:${t.mode}`).sort()
    expect(modeBound).toEqual(['halloween:dark', 'mid-autumn:dark', 'new-year:dark'])
  })

  it('圣诞、重阳与清明配置对应的场景粒子', () => {
    const byId = new Map(BUILTIN_THEMES.map(t => [t.id, t]))
    expect(byId.get('christmas')?.particle).toBe('snow')
    expect(byId.get('double-ninth')?.particle).toBe('leaves')
    expect(byId.get('qingming')?.particle).toBe('rain')
  })
})

describe('themeCssVars / themeAttributes', () => {
  const theme = BUILTIN_THEMES.find(t => t.id === 'halloween')!

  it('把色板映射成 --theme-* 变量', () => {
    const vars = themeCssVars(theme)
    expect(vars['--theme-hue']).toBe('45')
    expect(vars['--theme-overlay-light']).toContain('gradient')
  })

  it('有动效时输出与效应相关的属性', () => {
    expect(themeAttributes(theme)).toEqual({ 'data-theme': 'halloween', 'data-theme-effect': 'flicker', 'data-theme-mode': 'dark' })
    expect(themeAttributes(null)).toEqual({})
    expect(themeCssVars(null)).toEqual({})
  })
})

describe('parseThemeDefinition', () => {
  it('接受带图标、装饰与场景粒子的合法主题', () => {
    const parsed = parseThemeDefinition({
      id: 'my-theme',
      tokens: { hue: 200 },
      particle: 'snow',
      icons: { like: 'lantern', comment: 'star' },
      decorLeft: [{ glyph: 'moon', size: 96, x: 50, y: 20, rotate: -6, opacity: 0.8, flip: true }],
    })
    expect(parsed?.particle).toBe('snow')
    expect(parsed?.icons?.like).toBe('lantern')
    expect(parsed?.decorLeft?.[0].glyph).toBe('moon')
  })

  it('拒绝非法图元名与越界数值', () => {
    expect(parseThemeDefinition({ id: 'x', tokens: { hue: 200 }, icons: { like: 'not-a-glyph' } })).toBeNull()
    expect(parseThemeDefinition({ id: 'x', tokens: { hue: 200 }, decorLeft: [{ glyph: 'nope', size: 96, x: 50, y: 20 }] })).toBeNull()
    expect(parseThemeDefinition({ id: 'x', tokens: { hue: 200 }, decorLeft: [{ glyph: 'moon', size: 999, x: 50, y: 20 }] })).toBeNull()
    expect(parseThemeDefinition({ id: 'Bad Id', tokens: { hue: 200 } })).toBeNull()
  })
})

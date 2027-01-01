import { expect, it } from 'vitest'
import { getThemeIcon } from './icons'
import { BUILTIN_THEME_MAP, BUILTIN_THEMES } from './index'
import { SCENE_PARTICLE_KINDS } from './types'

it('节日只声明日程、问候图标与可选的自然粒子', () => {
  expect(BUILTIN_THEME_MAP.size).toBe(BUILTIN_THEMES.length)
  expect(BUILTIN_THEME_MAP.has('double-eleven')).toBe(false)
  for (const theme of BUILTIN_THEMES) {
    expect(Boolean(getThemeIcon(theme.icon)), theme.id).toBe(theme.id !== 'qingming')
    if (theme.particle)
      expect(SCENE_PARTICLE_KINDS).toContain(theme.particle)
    expect(Object.keys(theme).filter(key => !['id', 'priority', 'schedule', 'icon', 'particle'].includes(key))).toEqual([])
  }
})

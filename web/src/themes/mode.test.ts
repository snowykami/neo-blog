import { beforeEach, expect, it } from 'vitest'
import { readUserModePreference, writeUserModePreference } from './mode'

beforeEach(() => localStorage.clear())

it('长期偏好只由用户选择决定，忽略旧节日覆盖', () => {
  localStorage.setItem('theme-mode-override', '{"id":"new-year","mode":"dark"}')
  expect(readUserModePreference()).toBe('system')
  for (const mode of ['light', 'dark', 'system'] as const) {
    writeUserModePreference(mode)
    expect(readUserModePreference()).toBe(mode)
  }
  expect(localStorage.getItem('theme')).toBeNull()
  localStorage.setItem('theme', 'invalid')
  expect(readUserModePreference()).toBe('system')
})

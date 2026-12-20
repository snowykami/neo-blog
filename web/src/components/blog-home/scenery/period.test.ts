import { expect, it } from 'vitest'
import { periodIndex, scenePeriod } from './period'

it('keeps explicit theme choices independent of the clock', () => {
  for (let hour = 0; hour < 24; hour++) {
    expect(scenePeriod('light', hour, true)).toBe('day')
    expect(scenePeriod('dark', hour, false)).toBe('night')
  }
})

it.each([false, true])('follows system darkness (%s) except at dawn and dusk', (isDark) => {
  const base = isDark ? 'night' : 'day'
  const hours = [0, 4, 5, 7, 8, 12, 16, 17, 18, 19, 23]
  expect(hours.map(h => scenePeriod('system', h, isDark))).toEqual([
    base,
    base,
    'dawn',
    'dawn',
    base,
    base,
    base,
    'dusk',
    'dusk',
    base,
    base,
  ])
})

it('supports custom labels and missing periods', () => {
  const twilight = { night: false, lights: true }
  const day = { night: false, lights: false }
  const night = { night: true, lights: true }
  const times = [twilight, day, twilight, night]
  expect(periodIndex(times, 'dawn', false)).toBe(0)
  expect(periodIndex(times, 'day', false)).toBe(1)
  expect(periodIndex(times, 'dusk', false)).toBe(2)
  expect(periodIndex(times, 'night', true)).toBe(3)
  expect(periodIndex([night, day], 'dusk', false)).toBe(1)
  expect(periodIndex([night, day], 'dawn', true)).toBe(0)
  expect(periodIndex([day], 'night', true)).toBe(-1)
})

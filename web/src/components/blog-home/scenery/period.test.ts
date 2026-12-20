import { expect, it } from 'vitest'
import { periodIndex, scenePeriod } from './period'

it('keeps explicit theme choices independent of the clock', () => {
  for (let hour = 0; hour < 24; hour++) {
    expect(scenePeriod('light', hour)).toBe('day')
    expect(scenePeriod('dark', hour)).toBe('night')
  }
})

it('only changes automatic scenes at local boundaries', () => {
  const hours = [0, 4, 5, 7, 8, 16, 17, 18, 19, 23]
  expect(hours.map(h => scenePeriod('system', h))).toEqual([
    'night',
    'night',
    'dawn',
    'dawn',
    'day',
    'day',
    'dusk',
    'dusk',
    'night',
    'night',
  ])
})

it('supports custom labels and missing periods', () => {
  const twilight = { night: false, lights: true }
  const day = { night: false, lights: false }
  const night = { night: true, lights: true }
  const times = [twilight, day, twilight, night]
  expect(periodIndex(times, 'dawn')).toBe(0)
  expect(periodIndex(times, 'day')).toBe(1)
  expect(periodIndex(times, 'dusk')).toBe(2)
  expect(periodIndex(times, 'night')).toBe(3)
  expect(periodIndex([night, day], 'dusk')).toBe(1)
  expect(periodIndex([day], 'night')).toBe(-1)
})

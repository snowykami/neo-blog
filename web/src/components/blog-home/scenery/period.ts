import type { Scene } from './scene'
import type { ModePreference } from '@/themes/mode'

export const boundaries = [5, 8, 17, 19] as const

export function scenePeriod(mode: ModePreference, hour: number) {
  if (mode === 'light')
    return 'day'
  if (mode === 'dark')
    return 'night'
  const [dawn, day, dusk, night] = boundaries
  if (hour < dawn || hour >= night)
    return 'night'
  if (hour < day)
    return 'dawn'
  return hour < dusk ? 'day' : 'dusk'
}

export type Period = ReturnType<typeof scenePeriod>

// svg-1 的名称可以自定义。按夜景和亮灯标志区分，晨曦、晚霞按时间先后排列。
export function periodIndex(times: Pick<Scene['times'][number], 'night' | 'lights'>[], period: Period) {
  const day = times.findIndex(t => !t.night && !t.lights)
  const night = times.findIndex(t => t.night)
  if (period === 'night')
    return night
  if (period === 'day')
    return day
  const twilight = (t: typeof times[number]) => !t.night && t.lights
  const index = period === 'dawn' ? times.findIndex(twilight) : times.findLastIndex(twilight)
  return index < 0 ? day : index
}

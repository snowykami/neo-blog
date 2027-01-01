import type { ThemeDefinition } from './types'
import { CHINESE_FESTIVAL_THEMES } from './builtin/chinese'
import { INTERNATIONAL_THEMES } from './builtin/international'
import { resolveScheduledTheme } from './triggers'

export const BUILTIN_THEMES: ThemeDefinition[] = [
  ...CHINESE_FESTIVAL_THEMES,
  ...INTERNATIONAL_THEMES,
]

/** 内置主题表：按 id 索引，便于后台预览或按 id 指定主题 */
export const BUILTIN_THEME_MAP: ReadonlyMap<string, ThemeDefinition> = new Map(
  BUILTIN_THEMES.map(theme => [theme.id, theme]),
)

/** 当前时间生效的主题；没有节日时返回 null */
export function resolveActiveTheme(
  now: Date = new Date(),
  themes: readonly ThemeDefinition[] = BUILTIN_THEMES,
): ThemeDefinition | null {
  return resolveScheduledTheme(themes, now)
}

export { isWithinRange, matchesSchedule, resolveScheduledTheme } from './triggers'
export type { MonthDay, MonthDayRange, SceneParticleKind, ThemeDefinition, ThemeSchedule } from './types'

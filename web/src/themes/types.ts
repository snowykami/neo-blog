/** 农历或公历的 [月, 日] */
export type MonthDay = [number, number]

/** 触发区间：from > to 表示跨年（如 12-30 ~ 01-02、腊月廿八 ~ 正月初七） */
export type MonthDayRange = [MonthDay, MonthDay]

/** 什么时候生效。与配色解耦，便于后台 / 用户自定义 */
export interface ThemeSchedule {
  /** 公历区间 */
  solar?: MonthDayRange
  /** 农历区间（春节、中秋等传统节日） */
  lunar?: MonthDayRange
}

/** 场景粒子类型（Canvas 前景粒子 + 卡片边缘交互，见 components/scene-particles/） */
export const SCENE_PARTICLE_KINDS = ['snow', 'rain', 'sleet', 'leaves'] as const
export type SceneParticleKind = (typeof SCENE_PARTICLE_KINDS)[number]

/** 图标名（线性风格，配合 lucide 尺寸使用），映射表见 themes/icons.tsx */
export const THEME_ICON_NAMES = [
  'lantern',
  'mooncake',
  'zongzi',
  'pumpkin',
  'twin-stars',
  'chrysanthemum',
  'snowflake',
  'sparkles',
  'star',
  'terminal',
  'balloon',
  'heart',
  'flower',
] as const
export type ThemeIconName = (typeof THEME_ICON_NAMES)[number]

/** 节日只提供问候与场景信息，不参与全站外观。 */
export interface ThemeDefinition {
  id: string
  priority: number
  schedule: ThemeSchedule
  /** 缺省时不展示节日问候（如清明）。 */
  icon?: ThemeIconName
  particle?: SceneParticleKind
}

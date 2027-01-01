import type { ThemeDefinition } from '../types'

export const INTERNATIONAL_THEMES: ThemeDefinition[] = [
  {
    id: 'christmas',
    priority: 70,
    schedule: { solar: [[12, 20], [12, 26]] },
    particle: 'snow',
    icon: 'snowflake',
  },
  {
    id: 'new-year',
    priority: 75,
    schedule: { solar: [[12, 30], [1, 2]] },
    icon: 'sparkles',
  },
  {
    id: 'halloween',
    priority: 55,
    schedule: { solar: [[10, 28], [11, 1]] },
    icon: 'pumpkin',
  },
  {
    id: 'valentine',
    priority: 45,
    schedule: { solar: [[2, 10], [2, 15]] },
    icon: 'heart',
  },
  {
    id: 'childrens-day',
    priority: 45,
    schedule: { solar: [[5, 31], [6, 2]] },
    icon: 'balloon',
  },
  {
    id: 'national-day',
    priority: 65,
    schedule: { solar: [[10, 1], [10, 7]] },
    icon: 'star',
  },
  {
    id: 'teachers-day',
    priority: 40,
    schedule: { solar: [[9, 10], [9, 10]] },
    icon: 'flower',
  },
  {
    id: 'programmers-day',
    priority: 50,
    schedule: { solar: [[10, 24], [10, 24]] },
    icon: 'terminal',
  },
]

import type { ThemeDefinition } from '../types'

export const CHINESE_FESTIVAL_THEMES: ThemeDefinition[] = [
  {
    id: 'spring-festival',
    priority: 100,
    schedule: { lunar: [[12, 28], [1, 7]] },
    icon: 'lantern',
  },
  {
    id: 'lantern-festival',
    priority: 95,
    schedule: { lunar: [[1, 14], [1, 16]] },
    icon: 'lantern',
  },
  {
    id: 'dragon-boat',
    priority: 60,
    schedule: { lunar: [[5, 4], [5, 6]] },
    icon: 'zongzi',
  },
  {
    id: 'qixi',
    priority: 60,
    schedule: { lunar: [[7, 6], [7, 8]] },
    icon: 'twin-stars',
  },
  {
    id: 'mid-autumn',
    priority: 90,
    schedule: { lunar: [[8, 14], [8, 16]] },
    icon: 'mooncake',
  },
  {
    id: 'double-ninth',
    priority: 58,
    schedule: { lunar: [[9, 8], [9, 10]] },
    particle: 'leaves',
    icon: 'chrysanthemum',
  },
  {
    id: 'qingming',
    priority: 50,
    schedule: { solar: [[4, 4], [4, 6]] },
    particle: 'rain',
  },
]

import { z } from 'zod'
import { isSafeHref } from '../safe-url'

export const IMAGE_GRID_LAYOUTS = ['grid', 'row', 'masonry'] as const
export const IMAGE_GRID_COLUMNS = ['auto', '2', '3', '4'] as const
export const IMAGE_GRID_RATIOS = ['auto', '16:9', '4:3', '3:2', '1:1'] as const
export const IMAGE_GRID_GAPS = ['sm', 'md', 'lg'] as const

const imageGridItemSchema = z.object({
  src: z.string().trim().min(1).refine(v => isSafeHref(v, true)).default('').meta({ widget: 'image' }),
  caption: z.string().trim().max(120).default(''),
  alt: z.string().trim().max(120).default(''),
})

export const imageGridSchema = z.object({
  layout: z.enum(IMAGE_GRID_LAYOUTS).default('grid'),
  columns: z.enum(IMAGE_GRID_COLUMNS).default('auto'),
  ratio: z.enum(IMAGE_GRID_RATIOS).default('auto'),
  gap: z.enum(IMAGE_GRID_GAPS).default('md'),
  caption: z.string().trim().max(200).default(''),
  items: z.array(imageGridItemSchema).min(1).max(100).default([
    { src: '', caption: '', alt: '' },
    { src: '', caption: '', alt: '' },
  ]),
})

export type ImageGridProps = z.infer<typeof imageGridSchema>

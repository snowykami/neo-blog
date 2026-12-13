import type { ImageGridProps } from './schema'
import { LayoutGridIcon } from 'lucide-react'
import dynamic from 'next/dynamic'
import { textParagraphs } from '../content-helpers'
import { defineContentComponent } from '../define'
import { isSafeHref } from '../safe-url'
import { imageGridSchema } from './schema'

export default defineContentComponent({
  name: 'imageGrid',
  version: 1,
  schema: imageGridSchema,
  component: dynamic(() => import('./image-grid')),
  icon: LayoutGridIcon,
  keywords: ['image', 'gallery', 'grid', 'photo', 'masonry', 'tuji', 'tupian', 'bianpai', '图片编排', '图集', '画廊', '多图', '网格', '瀑布流', '拼图'],
  editor: {
    // 等高横排按每张图自然长宽比自动分配宽度，不需要列数；仅网格模式支持统一裁切比例
    isFieldVisible: (field, values) => {
      const layout = values.layout ?? 'grid'
      if (field === 'columns')
        return layout !== 'row'
      if (field === 'ratio')
        return layout === 'grid'
      return true
    },
  },
  // 静态降级（RSS / 无 JS）：依次输出带图注的图片与整组说明
  fallback: ({ items, caption }: ImageGridProps) => [
    ...items
      .filter(item => isSafeHref(item.src, true))
      .map((item) => {
        const alt = item.alt || item.caption || ''
        const img = ['img', { src: item.src, alt }] as const
        return item.caption
          ? (['figure', {}, img, ['figcaption', {}, item.caption]] as const)
          : (['p', {}, img] as const)
      }),
    ...(caption ? textParagraphs(caption) : []),
  ],
})

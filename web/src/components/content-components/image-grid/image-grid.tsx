'use client'

import { ImageIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import { isSafeHref } from '../safe-url'

type ImageGridLayout = 'grid' | 'row' | 'masonry'
type ImageGridColumns = 'auto' | '2' | '3' | '4'
type ImageGridRatio = 'auto' | '16:9' | '4:3' | '3:2' | '1:1'
type ImageGridGap = 'sm' | 'md' | 'lg'

interface ImageGridItem {
  src: string
  caption: string
  alt: string
}

interface ImageGridViewProps {
  layout: ImageGridLayout
  columns: ImageGridColumns
  ratio: ImageGridRatio
  gap: ImageGridGap
  caption: string
  items: ImageGridItem[]
}

const GAP_GRID_CLASS: Record<ImageGridGap, string> = {
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-4',
}

const GAP_MASONRY_CLASS: Record<ImageGridGap, string> = {
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-4',
}

const GAP_MASONRY_ITEM_CLASS: Record<ImageGridGap, string> = {
  sm: 'mb-2',
  md: 'mb-3',
  lg: 'mb-4',
}

const RATIO_CLASS: Record<Exclude<ImageGridRatio, 'auto'>, string> = {
  '16:9': 'aspect-video',
  '4:3': 'aspect-[4/3]',
  '3:2': 'aspect-[3/2]',
  '1:1': 'aspect-square',
}

function resolveGridColsClass(columns: ImageGridColumns, count: number): string {
  if (columns === '2')
    return count <= 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'
  if (columns === '3')
    return count <= 1 ? 'grid-cols-1' : count === 2 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'
  if (columns === '4')
    return count <= 1 ? 'grid-cols-1' : count === 2 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 md:grid-cols-4'
  // auto 智能列数：1 张单列，2 张并排，3 张三列，4 张 2×2，5+ 张三列网格
  if (count <= 1)
    return 'grid-cols-1'
  if (count === 2)
    return 'grid-cols-1 sm:grid-cols-2'
  if (count === 3)
    return 'grid-cols-1 sm:grid-cols-3'
  if (count === 4)
    return 'grid-cols-2'
  return 'grid-cols-2 sm:grid-cols-3'
}

function resolveMasonryColsClass(columns: ImageGridColumns, count: number): string {
  if (count <= 1)
    return 'columns-1'
  if (columns === '2')
    return 'columns-1 sm:columns-2'
  if (columns === '3')
    return count === 2 ? 'columns-1 sm:columns-2' : 'columns-2 sm:columns-3'
  if (columns === '4')
    return count === 2 ? 'columns-1 sm:columns-2' : 'columns-2 md:columns-4'
  return count === 2 || count === 4 ? 'columns-1 sm:columns-2' : 'columns-2 sm:columns-3'
}

// 等高横排按每行最多 3–4 张自动切分，避免多张图挤在同一行被压得过细
function chunkRowItems<T>(items: T[]): T[][] {
  if (items.length <= 4)
    return [items]
  const chunkSize = items.length % 4 === 0 ? 4 : 3
  const rows: T[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    rows.push(items.slice(i, i + chunkSize))
  }
  return rows
}

/**
 * 文章图片编排 / 图集组件：
 * - 支持网格并排（grid）、等高横排（row）、瀑布流（masonry）三种排版
 * - 每张图片标记 data-previewable-image="true"，点击自动接入全站灯箱（content-image-viewer-lazy.tsx）
 */
export default function ImageGrid({
  layout = 'grid',
  columns = 'auto',
  ratio = 'auto',
  gap = 'md',
  caption = '',
  items = [],
}: ImageGridViewProps) {
  const t = useTranslations('ContentComponents.imageGrid')
  const [ratios, setRatios] = useState<Record<string, number>>({})

  const validItems = useMemo(
    () => items.filter(item => item?.src && isSafeHref(item.src, true)),
    [items],
  )

  const recordNaturalRatio = useCallback((key: string, img: HTMLImageElement | null) => {
    if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0)
      return
    const nextRatio = Math.min(3, Math.max(0.4, img.naturalWidth / img.naturalHeight))
    setRatios(prev => (prev[key] === nextRatio ? prev : { ...prev, [key]: nextRatio }))
  }, [])

  if (validItems.length === 0) {
    return (
      <div className="my-4 flex items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/25 px-4 py-8 text-sm text-muted-foreground">
        <ImageIcon className="size-4 shrink-0" aria-hidden />
        <span>{t('empty')}</span>
      </div>
    )
  }

  const gapClass = GAP_GRID_CLASS[gap] ?? GAP_GRID_CLASS.md

  return (
    <div className="my-4 grid gap-2">
      {layout === 'row'
        ? (
            <div className={cn('grid', gapClass)}>
              {chunkRowItems(validItems).map((row, rowIndex) => (
                <div key={rowIndex} className={cn('flex flex-col sm:flex-row sm:items-start', gapClass)}>
                  {row.map((item, colIndex) => {
                    const itemKey = `${rowIndex}-${colIndex}-${item.src}`
                    const naturalRatio = ratios[itemKey] ?? 1.333
                    const altText = item.alt || item.caption || ''
                    return (
                      <figure
                        key={itemKey}
                        className="group m-0! flex min-w-0 flex-col sm:flex-[var(--item-ratio)_1_0%]"
                        style={{ '--item-ratio': naturalRatio } as React.CSSProperties}
                      >
                        <div
                          className="relative overflow-hidden rounded-xl border border-border/40 bg-muted/30"
                          style={{ aspectRatio: naturalRatio }}
                        >
                          {/* eslint-disable-next-line next/no-img-element */}
                          <img
                            ref={(el) => {
                              if (el?.complete)
                                recordNaturalRatio(itemKey, el)
                            }}
                            src={item.src}
                            alt={altText}
                            loading="lazy"
                            decoding="async"
                            data-previewable-image="true"
                            onLoad={e => recordNaturalRatio(itemKey, e.currentTarget)}
                            className="m-0! block h-full w-full cursor-zoom-in object-cover transition-transform duration-300 ease-out group-hover:scale-[1.02] motion-reduce:transition-none"
                          />
                        </div>
                        {item.caption && (
                          <figcaption className="mt-1.5! truncate text-center text-xs text-muted-foreground">
                            {item.caption}
                          </figcaption>
                        )}
                      </figure>
                    )
                  })}
                </div>
              ))}
            </div>
          )
        : layout === 'masonry'
          ? (
              <div className={cn(resolveMasonryColsClass(columns, validItems.length), GAP_MASONRY_CLASS[gap] ?? GAP_MASONRY_CLASS.md)}>
                {validItems.map((item, index) => {
                  const altText = item.alt || item.caption || ''
                  return (
                    <figure
                      key={`${index}-${item.src}`}
                      className={cn('group mx-0 mt-0 break-inside-avoid', GAP_MASONRY_ITEM_CLASS[gap] ?? GAP_MASONRY_ITEM_CLASS.md)}
                    >
                      <div className="overflow-hidden rounded-xl border border-border/40 bg-muted/30">
                        {/* eslint-disable-next-line next/no-img-element */}
                        <img
                          src={item.src}
                          alt={altText}
                          loading="lazy"
                          decoding="async"
                          data-previewable-image="true"
                          className="m-0! block h-auto w-full cursor-zoom-in transition-transform duration-300 ease-out group-hover:scale-[1.02] motion-reduce:transition-none"
                        />
                      </div>
                      {item.caption && (
                        <figcaption className="mt-1.5! text-center text-xs text-muted-foreground">
                          {item.caption}
                        </figcaption>
                      )}
                    </figure>
                  )
                })}
              </div>
            )
          : (
              <div className={cn('grid items-start', resolveGridColsClass(columns, validItems.length), gapClass)}>
                {validItems.map((item, index) => {
                  const altText = item.alt || item.caption || ''
                  const hasFixedRatio = ratio !== 'auto'
                  return (
                    <figure key={`${index}-${item.src}`} className="group m-0! min-w-0">
                      <div
                        className={cn(
                          'overflow-hidden rounded-xl border border-border/40 bg-muted/30',
                          hasFixedRatio && RATIO_CLASS[ratio],
                        )}
                      >
                        {/* eslint-disable-next-line next/no-img-element */}
                        <img
                          src={item.src}
                          alt={altText}
                          loading="lazy"
                          decoding="async"
                          data-previewable-image="true"
                          className={cn(
                            'm-0! block w-full cursor-zoom-in transition-transform duration-300 ease-out group-hover:scale-[1.02] motion-reduce:transition-none',
                            hasFixedRatio ? 'h-full object-cover' : 'h-auto',
                          )}
                        />
                      </div>
                      {item.caption && (
                        <figcaption className="mt-1.5! text-center text-xs text-muted-foreground">
                          {item.caption}
                        </figcaption>
                      )}
                    </figure>
                  )
                })}
              </div>
            )}

      {caption && (
        <p className="m-0! text-center text-xs text-muted-foreground">{caption}</p>
      )}
    </div>
  )
}

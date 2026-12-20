'use client'

import type { HomeHeroHeight } from '@/utils/common/siteinfo'
import { useEffect, useId, useRef } from 'react'
import { enhance } from './enhance'
import { renderStaticScene } from './static-svg'

// 未保存的配置只在控制台本地预览，不请求已发布的头图。
export default function HeroScene({ source, height }: { source: string, height?: HomeHeroHeight }) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    const host = ref.current
    if (!host)
      return
    host.innerHTML = renderStaticScene(source, height, `preview${id.replace(/\W/g, '')}-`) ?? ''
    const svg = host.querySelector('svg')
    if (svg)
      return enhance(host, svg)
  }, [source, height, id])
  return <div ref={ref} aria-hidden="true" className="size-full overflow-hidden [&>svg]:block" />
}

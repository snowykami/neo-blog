'use client'

import type { LucideIcon } from 'lucide-react'
import type { SVGProps } from 'react'
import type { ThemeIconName } from './types'
import {
  BalloonIcon,
  Flower2Icon,
  HeartIcon,
  SnowflakeIcon,
  SparklesIcon,
  StarIcon,
  TerminalIcon,
} from 'lucide-react'

/**
 * 主题图标表：lucide 没有的节日专属图形在这里手绘（保持与 lucide 一致的 24 线性描边风格），
 * 其余直接复用 lucide。主题只引用字符串 id，保证主题数据可 JSON 序列化。
 */

type ThemeIconComponent = (props: SVGProps<SVGSVGElement>) => React.ReactElement

/** 与 lucide 一致的默认描边参数 */
function Svg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    />
  )
}

/** 灯笼：春节 / 元宵 */
function LanternGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <Svg {...props}>
      <path d="M6.5 10.5a5.5 4.5 0 0 1 11 0 5.5 4.5 0 0 1-11 0Z" />
      <path d="M9 6.2v8.6M15 6.2v8.6" />
      <path d="M9.5 15.2h5" />
      <path d="M12 15.2V19" />
      <path d="M12 2.2v2.6" />
    </Svg>
  )
}

/** 月饼：中秋 */
function MooncakeGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.6" />
      <circle cx="12" cy="12" r="4.6" />
      <path d="M12 3.4v2.2M12 18.4v2.2M3.4 12h2.2M18.4 12h2.2" />
    </Svg>
  )
}

/** 粽子：端午 */
function ZongziGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <Svg {...props}>
      <path d="M12 3.6 19.8 17.4a1.2 1.2 0 0 1-1 1.8H5.2a1.2 1.2 0 0 1-1-1.8L12 3.6Z" />
      <path d="M7.4 11.4h9.2" />
      <path d="M6.2 16.4 18 9.6" />
    </Svg>
  )
}

/** 南瓜灯：万圣节 */
function PumpkinGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <Svg {...props}>
      <path d="M12 5.4c3.6 0 6.6 3 6.6 6.6s-3 6.6-6.6 6.6-6.6-3-6.6-6.6 3-6.6 6.6-6.6Z" />
      <path d="M12 5.4v13.2M8.4 6.8c-1.1 2.9-1.1 7.5 0 10.4M15.6 6.8c1.1 2.9 1.1 7.5 0 10.4" />
      <path d="M12 5.4V3.6a1.2 1.2 0 0 1 1.2-1.2" />
    </Svg>
  )
}

/** 双星：七夕 */
function TwinStarsGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <Svg {...props}>
      <path d="M8.2 3.4l1.3 3.4 3.4 1.3-3.4 1.3-1.3 3.4-1.3-3.4L3.5 8.1l3.4-1.3Z" />
      <path d="M16.4 12.2l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9Z" />
    </Svg>
  )
}

/** 菊花：重阳 */
function ChrysanthemumGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="2.2" />
      <path d="M12 9.8V5.6M12 14.2v4.2M9.8 12H5.6M14.2 12h4.2" />
      <path d="M10.4 10.4 7.8 7.8M13.6 13.6l2.6 2.6M13.6 10.4l2.6-2.6M10.4 13.6l-2.6 2.6" />
    </Svg>
  )
}

export const THEME_ICONS: Record<ThemeIconName, ThemeIconComponent | LucideIcon> = {
  'lantern': LanternGlyph,
  'mooncake': MooncakeGlyph,
  'zongzi': ZongziGlyph,
  'pumpkin': PumpkinGlyph,
  'twin-stars': TwinStarsGlyph,
  'chrysanthemum': ChrysanthemumGlyph,
  'snowflake': SnowflakeIcon,
  'sparkles': SparklesIcon,
  'star': StarIcon,
  'terminal': TerminalIcon,
  'balloon': BalloonIcon,
  'heart': HeartIcon,
  'flower': Flower2Icon,
}

/** 按名字取图标组件，名字非法时返回 undefined 由调用方回落 */
export function getThemeIcon(name?: ThemeIconName): (ThemeIconComponent | LucideIcon) | undefined {
  return name ? THEME_ICONS[name] : undefined
}

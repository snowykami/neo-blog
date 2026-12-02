/* eslint-disable next/no-img-element -- 友链技术栈静态 SVG / 预压缩 WebP 贴纸仅在浮层展开时按需加载，直接走同源静态缓存而不经 /_next/image 重编码 */
import type { FriendTechCategory } from '@/models/friend'
import { BookOpenIcon, CloudIcon, LayersIcon, ServerIcon } from 'lucide-react'
import { useId } from 'react'
import { cn } from '@/lib/utils'

/**
 * 友链技术栈图标资源与授权说明：
 * 1. VTuber 风格贴纸（来自 https://vtuber-style-logos.vercel.app/ 与 Liteyuki 官方）：
 *    - Cloudflare / GitHub / Next.js / React / Vue：作者 SAWARATSUKI（KawaiiLogos / ServiceLogos），仅限个人与非商业用途（禁止商品化及 AI 训练）
 *    - Svelte（用于 SvelteKit）：作者 mkpoli（VTuber-Styled-Logos），CC0 1.0 公共领域贡献
 *    - Liteyuki：轻雪工作室（Liteyuki Studio）官方贴纸标志
 * 2. 官方矢量图标（SVG）：各品牌 / 开源项目官方矢量徽标（部分暗色敏感单色徽标内联以适配 currentColor）
 * 3. 官方标量图标（预裁切压缩 WebP）：仅用于无官方方形矢量源的项目（EdgeOne、OpenResty、Tengine、LiteSpeed、Halo、VuePress、Gridea）
 */

export interface FriendTechVisualMeta {
  /** 是否为宽幅横版贴纸/字标（按固定高度自适应宽度，避免被压进 14x14 方框） */
  isWordmarkBadge: boolean
  /** 宽幅贴纸在胶囊内的推荐高度类名 */
  badgeHeightClass?: string
}

interface StaticTechLogoEntry {
  src: string
  width: number
  height: number
  imgClassName?: string
  meta?: FriendTechVisualMeta
}

const VTUBER_WIDE_META: FriendTechVisualMeta = {
  isWordmarkBadge: true,
  badgeHeightClass: 'h-4 w-auto',
}

const STATIC_TECH_LOGOS: Record<string, StaticTechLogoEntry> = {
  // ── Tier 1: VTuber 风格贴纸 ──
  'cloudflare': { src: '/tech-logos/cloudflare.webp', width: 192, height: 88, meta: VTUBER_WIDE_META },
  'github-pages': { src: '/tech-logos/github-pages.webp', width: 169, height: 88, meta: VTUBER_WIDE_META },
  'liteyuki': { src: '/tech-logos/liteyuki.webp', width: 136, height: 88, meta: VTUBER_WIDE_META },
  'nextjs': { src: '/tech-logos/nextjs.webp', width: 140, height: 88, meta: VTUBER_WIDE_META },
  'sveltekit': { src: '/tech-logos/sveltekit.svg', width: 390, height: 174, meta: VTUBER_WIDE_META },
  'react': { src: '/tech-logos/react.webp', width: 173, height: 88, meta: VTUBER_WIDE_META },
  'vue': { src: '/tech-logos/vue.webp', width: 170, height: 88, meta: VTUBER_WIDE_META },

  // ── Tier 2: 官方多色矢量 SVG ──
  'cloudfront': { src: '/tech-logos/cloudfront.svg', width: 16, height: 16 },
  'aliyun-cdn': { src: '/tech-logos/aliyun-cdn.svg', width: 16, height: 16 },
  'tencent-cdn': { src: '/tech-logos/tencent-cdn.svg', width: 16, height: 16 },
  'nginx': { src: '/tech-logos/nginx.svg', width: 16, height: 16 },
  'traefik': { src: '/tech-logos/traefik.svg', width: 16, height: 16 },
  'apache': { src: '/tech-logos/apache.svg', width: 16, height: 16 },
  'envoy': { src: '/tech-logos/envoy.svg', width: 16, height: 16 },
  'hexo': { src: '/tech-logos/hexo.svg', width: 16, height: 16 },
  'hugo': { src: '/tech-logos/hugo.svg', width: 16, height: 16 },
  'wordpress': { src: '/tech-logos/wordpress.svg', width: 16, height: 16 },
  'mix-space': { src: '/tech-logos/mix-space.svg', width: 16, height: 16 },
  'vitepress': { src: '/tech-logos/vitepress.svg', width: 16, height: 16 },
  'jekyll': { src: '/tech-logos/jekyll.svg', width: 16, height: 16 },
  'docusaurus': { src: '/tech-logos/docusaurus.svg', width: 16, height: 16 },
  'notion-next': { src: '/tech-logos/notion-next.svg', width: 16, height: 16 },
  'nuxt': { src: '/tech-logos/nuxt.svg', width: 16, height: 16 },
  'jquery': { src: '/tech-logos/jquery.svg', width: 16, height: 16 },

  // ── Tier 3: 官方预裁切压缩 WebP 标量图标 ──
  'edgeone': { src: '/tech-logos/edgeone.webp', width: 64, height: 64 },
  'openresty': {
    src: '/tech-logos/openresty.webp',
    width: 64,
    height: 64,
    // 原图标采用浅荧光绿（#b2f394），亮色胶囊底上加深明度与饱和度确保高可读性，暗色恢复原色
    imgClassName: 'brightness-[0.52] saturate-150 contrast-125 dark:brightness-100 dark:saturate-100 dark:contrast-100',
  },
  'tengine': {
    src: '/tech-logos/tengine.webp',
    width: 194,
    height: 48,
    meta: { isWordmarkBadge: true, badgeHeightClass: 'h-3.5 w-auto' },
  },
  'litespeed': { src: '/tech-logos/litespeed.webp', width: 64, height: 64 },
  'halo': { src: '/tech-logos/halo.webp', width: 64, height: 64 },
  'vuepress': { src: '/tech-logos/vuepress.webp', width: 64, height: 64 },
  'gridea': { src: '/tech-logos/gridea.webp', width: 64, height: 64 },
}

// 头像右下角徽标专用：全部强制使用官方近方形代表图标（不使用 VTuber 宽幅贴纸），确保小尺寸圆形徽章内辨识度与暗色对比度
const OFFICIAL_SQUARE_OVERRIDES: Record<string, StaticTechLogoEntry> = {
  nextjs: {
    src: '/tech-logos/nextjs-official.svg',
    width: 128,
    height: 128,
    imgClassName: 'rounded-full dark:invert',
  },
  sveltekit: {
    src: '/tech-logos/svelte-official.svg',
    width: 128,
    height: 128,
  },
  react: {
    src: '/tech-logos/react-official.svg',
    width: 128,
    height: 128,
    // 亮色白底徽章上略微压深明度，避免浅青色（#61DAFB）发白
    imgClassName: 'brightness-[0.82] saturate-125 dark:brightness-100 dark:saturate-100',
  },
  vue: {
    src: '/tech-logos/vue-official.svg',
    width: 128,
    height: 128,
  },
}

const DEFAULT_TECH_META: FriendTechVisualMeta = { isWordmarkBadge: false }

export function getFriendTechVisualMeta(id: string): FriendTechVisualMeta {
  const key = id.trim().toLowerCase()
  return STATIC_TECH_LOGOS[key]?.meta ?? DEFAULT_TECH_META
}

interface FriendTechIconProps {
  id: string
  category: FriendTechCategory | string
  className?: string
  /** default：浮层内优先展示 VTuber 贴纸；official：头像徽标强制使用官方近方形代表图标 */
  variant?: 'default' | 'official'
}

function AstroOfficialSvg({ className }: { className?: string }) {
  const gradId = useId()
  return (
    <svg
      viewBox="0 0 256 323"
      fill="none"
      aria-hidden="true"
      className={cn('size-3.5 shrink-0', className)}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="91.3%" x2="116.8%" y2="41.1%">
          <stop stopColor="#D83333" offset="0%" />
          <stop stopColor="#F041FF" offset="100%" />
        </linearGradient>
      </defs>
      <path
        d="M83.26 275.04c-14.59-13.34-18.85-41.36-12.77-61.65 10.54 12.8 25.14 16.85 40.27 19.13 23.35 3.54 46.28 2.22 67.97-8.46 2.48-1.22 4.77-2.84 7.48-4.49 2.04 5.9 2.57 11.87 1.86 17.93-1.73 14.78-9.08 26.2-20.78 34.85-4.68 3.46-9.63 6.55-14.46 9.82-14.83 10.02-18.85 21.78-13.27 38.89.13.42.25.83.55 1.85-7.58-3.39-13.11-8.33-17.33-14.82-4.45-6.85-6.57-14.43-6.68-22.63-.06-3.99-.06-8.02-.59-11.95-1.31-9.59-5.82-13.88-14.3-14.13-8.7-.25-15.59 5.13-17.41 13.6-.14.65-.35 1.3-.55 2.05l.01.01Z"
        fill={`url(#${gradId})`}
      />
      <path
        d="M0 210s43.2-21.04 86.52-21.04l32.66-101.08c1.22-4.89 4.79-8.21 8.82-8.21 4.03 0 7.6 3.32 8.82 8.21l32.66 101.08C220.79 188.96 256 210 256 210S182.62 10.12 182.48 9.72C180.38 3.81 176.82 0 172.03 0H83.98c-4.79 0-8.2 3.81-10.45 9.72C73.37 10.11 0 210 0 210Z"
        fill="currentColor"
      />
    </svg>
  )
}

function NeoBlogOfficialSvg({ className }: { className?: string }) {
  const gradId = useId()
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn('size-3.5 shrink-0', className)}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#0ea5e9" />
          <stop offset="100%" stopColor="#6366f1" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="20" height="20" rx="5" fill={`url(#${gradId})`} />
      <path
        d="M7.6 16.5v-9h2.3l4.2 5.7v-5.7h2.3v9h-2.3L9.9 10.8v5.7H7.6Z"
        fill="#ffffff"
      />
    </svg>
  )
}

export function FriendTechIcon({ id, category, className, variant = 'default' }: FriendTechIconProps) {
  const key = id.trim().toLowerCase()
  const staticEntry = variant === 'official'
    ? (OFFICIAL_SQUARE_OVERRIDES[key] ?? STATIC_TECH_LOGOS[key])
    : STATIC_TECH_LOGOS[key]

  if (staticEntry) {
    const defaultSizeClass = variant === 'official'
      ? 'size-3 object-contain'
      : staticEntry.meta?.isWordmarkBadge
        ? (staticEntry.meta.badgeHeightClass ?? 'h-4 w-auto')
        : 'size-3.5 object-contain'
    return (
      <img
        src={staticEntry.src}
        alt=""
        aria-hidden="true"
        width={staticEntry.width}
        height={staticEntry.height}
        loading="lazy"
        decoding="async"
        draggable={false}
        className={cn('shrink-0 select-none', defaultSizeClass, staticEntry.imgClassName, className)}
      />
    )
  }

  // ── 暗色自适应 currentColor 与精简官方单路径矢量图标 ──
  switch (key) {
    case 'netlify':
      return (
        <svg viewBox="0 0 256 226" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <polygon fill="#05BDBA" points="69.18 188.09 66.76 188.09 54.7 176.02 54.7 173.61 73.14 155.16 85.92 155.16 87.62 156.86 87.62 169.64" />
          <polygon fill="#05BDBA" points="54.7 51.63 54.7 49.21 66.76 37.15 69.18 37.15 87.62 55.59 87.62 68.37 85.92 70.07 73.14 70.07" />
          <path
            d="M160.91 149.2H143.35L141.89 147.73V106.64C141.89 99.33 139.01 93.67 130.2 93.47C125.66 93.35 120.47 93.47 114.92 93.69L114.09 94.54V147.71L112.63 149.18H95.07L93.61 147.71V77.52L95.07 76.06H134.58C149.93 76.06 162.37 88.5 162.37 103.85V147.73L160.91 149.2Z"
            className="fill-[#014847] dark:fill-white"
          />
          <polygon fill="#05BDBA" points="71.68 122.89 1.47 122.89 0 121.42 0 103.83 1.47 102.36 71.68 102.36 73.14 103.83 73.14 121.42" />
          <polygon fill="#05BDBA" points="254.53 122.89 184.32 122.89 182.86 121.42 182.86 103.83 184.32 102.36 254.53 102.36 256 103.83 256 121.42" />
          <polygon fill="#05BDBA" points="117.88 54.12 117.88 1.47 119.34 0 136.93 0 138.4 1.47 138.4 54.12 136.93 55.59 119.34 55.59" />
          <polygon fill="#05BDBA" points="117.88 223.79 117.88 171.13 119.34 169.66 136.93 169.66 138.4 171.13 138.4 223.79 136.93 225.25 119.34 225.25" />
        </svg>
      )
    case 'vercel':
      return (
        <svg viewBox="0 0 256 222" fill="currentColor" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <polygon points="128 0 256 221.705 0 221.705" />
        </svg>
      )
    case 'fastly':
      return (
        <svg viewBox="0 0 24 24" fill="#FF282D" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M13.919 3.036V1.3h.632V0H9.377v1.3h.631v1.749a10.572 10.572 0 00-8.575 10.384C1.433 19.275 6.17 24 12 24c5.842 0 10.567-4.737 10.567-10.567 0-5.186-3.729-9.486-8.648-10.397zm-1.628 15.826v-.607h-.619v.607c-2.757-.158-4.955-2.38-5.101-5.137h.607v-.62h-.607a5.436 5.436 0 015.101-5.089v.607h.62v-.607a5.435 5.435 0 015.137 5.114h-.607v.619h.607a5.444 5.444 0 01-5.138 5.113zm2.26-7.712l-.39-.389-1.979 1.725a.912.912 0 00-.316-.06c-.534 0-.971.448-.971.995 0 .547.437.996.971.996.535 0 .972-.45.972-.996a.839.839 0 00-.049-.304Z" />
        </svg>
      )
    case 'deno-deploy':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M12.69.002A7.5 7.5 0 0 0 9.814.51C6.69 1.69 4.064 5.018 3.41 9.627a4.6 4.6 0 0 1-.76-.499.216.216 0 0 0-.334.063c-.487 1.26-.94 4.988.287 8.195 1.012 2.644 4.302 5.957 8.503 6.487.572.08 1.234.127 1.98.127 3.88 0 9.124-.555 9.1-1.6-.01-.537-1.373-.868-3.173-1.046 2.956-2.66 3.519-6.732 2.9-10.13-.613-3.372-2.488-5.708-4.087-7.106C17.517 1.796 15.407.08 12.69.003M11.326 2.73a.793.993 0 0 1 .793.993.793.993 0 0 1-.793.994.793.993 0 0 1-.792-.994.793.993 0 0 1 .792-.993m3.66 0a.793.993 0 0 1 .793.993.793.993 0 0 1-.793.994.793.993 0 0 1-.794-.994.793.993 0 0 1 .794-.993m2.798 3.86a.1.1 0 0 1 .07.026c1.03 1.033 2.22 3.117 2.385 6.027.172 3.035-1.532 7.622-6.568 8.484-5.037.863-8.214-2.32-9.206-4.063-.957-1.676-1.111-3.929-1.001-5.173a.07.07 0 0 1 .045-.06.07.07 0 0 1 .074.017c.695.58 2.778 1.243 3.943 1.339a.17.17 0 0 0 .18-.172c.022-1.336.401-4.7 1.706-5.503a.1.1 0 0 1 .044-.014c1.956-.09 4.486 1.846 5.434 3.175a.17.17 0 0 0 .177.07c.993-.33 2.406-2.779 2.631-4.073a.09.09 0 0 1 .086-.08" />
        </svg>
      )
    case 'zeabur':
      return (
        <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M13.324 18.988H28v6.887H4v-6.887h6.747l9.288-4.976H4V7.125h24v6.887l-14.676 4.976Z" fill="currentColor" />
          <path d="M19.955 7.125H4v6.887h15.955V7.125Z" fill="#6300FF" />
          <path d="M27.998 18.988H13.398v6.887h14.6v-6.887Z" fill="#EE430E" />
        </svg>
      )
    case 'caddy':
      return (
        <svg viewBox="0 0 24 24" fill="#1F88C0" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M11.094.47c-.842 0-1.696.092-2.552.288a11.37 11.37 0 0 0-4.87 2.423 10.632 10.632 0 0 0-2.36 2.826A10.132 10.132 0 0 0 .305 8.582c-.398 1.62-.4 3.336-.043 5.048.085.405.183.809.31 1.212a11.85 11.85 0 0 0 1.662 3.729 3.273 3.273 0 0 0-.086.427 3.323 3.323 0 0 0 2.848 3.71 3.279 3.279 0 0 0 1.947-.346c1.045.51 2.17.864 3.339 1.04a11.66 11.66 0 0 0 4.285-.155 11.566 11.566 0 0 0 4.936-2.485 10.643 10.643 0 0 0 2.352-2.894 11.164 11.164 0 0 0 1.356-4.424 11.214 11.214 0 0 0-.498-4.335c.175-.077.338-.175.486-.293.402-.322.693-.794.777-1.342a2.146 2.146 0 0 0-1.79-2.434 2.115 2.115 0 0 0-1.205.171c-.038-.043-.078-.086-.113-.13a11.693 11.693 0 0 0-3.476-2.93 13.348 13.348 0 0 0-1.76-.81 13.55 13.55 0 0 0-2.06-.613A12.121 12.121 0 0 0 11.093.47Zm.714.328c.345-.004.688.01 1.028.042a9.892 9.892 0 0 1 2.743.639c.984.39 1.89.958 2.707 1.632.803.662 1.502 1.45 2.091 2.328.026.039.048.08.07.12a2.12 2.12 0 0 0-.435 2.646c-.158.114-.97.692-1.634 1.183-.414.308-.733.557-.733.557l.581.68s.296-.276.665-.638c.572-.562 1.229-1.233 1.395-1.403a2.122 2.122 0 0 0 1.907.677 11.229 11.229 0 0 1-.013 4.046 11.41 11.41 0 0 1-1.475 3.897 12.343 12.343 0 0 1-2.079 2.587c-1.19 1.125-2.633 2.022-4.306 2.531a10.826 10.826 0 0 1-3.973.484 11.04 11.04 0 0 1-3.057-.652 3.304 3.304 0 0 0 1.417-2.294 3.275 3.275 0 0 0-.294-1.842c.18-.162.403-.363.656-.6 1.015-.955 2.353-2.303 2.353-2.303l-.47-.599s-1.63.972-2.801 1.728c-.307.198-.573.378-.777.517a3.273 3.273 0 0 0-1.516-.611c-1.507-.198-2.927.672-3.487 2.017a10.323 10.323 0 0 1-.695-1.078A10.92 10.92 0 0 1 .728 14.8a10.35 10.35 0 0 1-.2-1.212c-.164-1.653.103-3.258.629-4.754a12.95 12.95 0 0 1 1.087-2.288c.57-.968 1.248-1.872 2.069-2.656A11.013 11.013 0 0 1 11.808.797Zm-.147 3.257a3.838 3.838 0 0 0-3.82 3.82v2.36h-.94c-.751 0-1.377.625-1.377 1.377v3.8h1.46v-3.718h9.354v6.264H10.02v1.46h6.4c.751 0 1.377-.625 1.377-1.377v-6.43c0-.751-.626-1.377-1.377-1.377h-.94v-2.36a3.838 3.838 0 0 0-3.82-3.819zm0 1.46a2.371 2.371 0 0 1 2.36 2.36v2.36H9.3v-2.36a2.372 2.372 0 0 1 2.36-2.36zm10.141.392a1.253 1.253 0 0 1 1.296 1.434c-.049.319-.217.59-.453.78-.266.213-.61.318-.968.264a1.253 1.253 0 0 1-1.045-1.42 1.255 1.255 0 0 1 1.17-1.058zM5.384 17.425a2.02 2.02 0 0 1 1.917 1.298c.116.3.159.628.114.967a2.015 2.015 0 0 1-2.249 1.728 2.016 2.016 0 0 1-1.727-2.25 2.017 2.017 0 0 1 1.945-1.743z" />
        </svg>
      )
    case 'neo-blog':
      return <NeoBlogOfficialSvg className={className} />
    case 'astro':
      return <AstroOfficialSvg className={className} />
    case 'typecho':
      return (
        <svg viewBox="0 0 26 26" fill="currentColor" fillRule="evenodd" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M13 26C3.368 26 0 22.631 0 13 0 3.369 3.368 0 13 0s13 3.369 13 13c0 9.631-3.368 13-13 13ZM6 9h14V7H6v2Zm0 5h10v-2H6v2Zm0 5h12v-2H6v2Z" />
        </svg>
      )
    case 'ghost':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm.256 2.313c2.47.005 5.116 2.008 5.898 2.962l.244.3c1.64 1.994 3.569 4.34 3.569 6.966 0 3.719-2.98 5.808-6.158 7.508-1.433.766-2.98 1.508-4.748 1.508-4.543 0-8.366-3.569-8.366-8.112 0-.706.17-1.425.342-2.15.122-.515.244-1.033.307-1.549.548-4.539 2.967-6.795 8.422-7.408a4.29 4.29 0 01.49-.026Z" />
        </svg>
      )
    case 'rspress':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H14a5.5 5.5 0 0 1 1.6 10.76L20 21h-4.4l-3.9-6.6H8.2V21H4V5.5Zm4.2 1.7v4h5.3a2 2 0 1 0 0-4H8.2Z" fill="#FF8B00" />
        </svg>
      )
    case 'fumadocs':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <circle cx="12" cy="12" r="10" fill="currentColor" />
          <circle cx="12" cy="12" r="5" fill="#fff" className="dark:fill-zinc-900" />
        </svg>
      )
    case 'nextra':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="currentColor" />
          <path d="M7.5 16.5v-9h2.2l4.6 5.9V7.5h2.2v9h-2.2l-4.6-5.9v5.9H7.5Z" className="fill-white dark:fill-zinc-900" />
        </svg>
      )
    case 'mintlify':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M20 4C11.5 4 5.5 8.8 4 20c9.5-.8 16-6.2 16-16Z" fill="#18E299" />
          <path d="M5.5 18.5C9.5 14 13.5 10.5 18.5 6.5" stroke="#0D9373" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      )
    case 'starlight':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M12 2l2.6 6.9L22 12l-7.4 3.1L12 22l-2.6-6.9L2 12l7.4-3.1L12 2Z" fill="#A855F7" />
        </svg>
      )
    case 'zensical':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#4051B5" />
          <path d="M7 8h10l-7.2 8H17" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'mkdocs':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13Z" fill="#526CFE" />
          <path d="M6.5 16V8h2.2l2.3 3.4L13.3 8h2.2v8h-2.1v-4.6L11 14.8l-2.4-3.4V16H6.5Zm10.7 0-1.6-2.2h1.1V8h1.8v5.8h1.1L17.2 16Z" fill="#fff" />
        </svg>
      )
    case 'docsify':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M4 5.5C4 4.1 5.1 3 6.5 3H12c5 0 8 3.6 8 9s-3 9-8 9H6.5C5.1 21 4 19.9 4 18.5v-13Z" fill="#42B983" />
          <path d="M8.5 8h3.3c2.4 0 4 1.6 4 4s-1.6 4-4 4H8.5V8Z" fill="#fff" />
        </svg>
      )
    case 'valaxy':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M3 5l9 15 9-15h-4.2L12 13.4 7.2 5H3Z" fill="#6366F1" />
          <path d="M8.8 5 12 10.6 15.2 5H8.8Z" fill="#EC4899" />
        </svg>
      )
    case 'zola':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="4" fill="#1F2937" className="dark:fill-zinc-100" />
          <path d="M7.5 8h9l-9 8h9" stroke="#F59E0B" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'eleventy':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <rect x="2" y="3" width="20" height="18" rx="3.5" fill="currentColor" />
          <path d="M6.8 16V8.5h1.8V16H6.8Zm4.2 0V8.5h1.8V16H11Zm4.4-5.4h2.8v1.5h-1v3.9h-1.8v-3.9h-.8v-1.5h.8V8.5h1.8v2.1Z" className="fill-white dark:fill-zinc-900" />
        </svg>
      )
    case 'vanblog':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <circle cx="12" cy="12" r="10" fill="#1677FF" />
          <path d="M7 8.5 12 17l5-8.5h-2.5L12 13l-2.5-4.5H7Z" fill="#fff" />
        </svg>
      )
    case 'clarity':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <circle cx="12" cy="12" r="9.5" stroke="#0EA5E9" strokeWidth="2.4" />
          <path d="M15.6 8.8A4.8 4.8 0 1 0 15.6 15.2" stroke="#0EA5E9" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      )
    case 'misskey':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M3.5 18.5V7.2c0-1.5 1.8-2.3 2.9-1.2l5.6 5.4 5.6-5.4c1.1-1.1 2.9-.3 2.9 1.2v11.3c0 1.1-.9 2-2 2s-2-.9-2-2v-6.2l-3.1 3a2 2 0 0 1-2.8 0l-3.1-3v6.2c0 1.1-.9 2-2 2s-2-.9-2-2Z" fill="#86B300" />
        </svg>
      )
    case 'uptime-kuma':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <circle cx="12" cy="12" r="10" fill="#5CDD8B" />
          <path d="M7.5 12.5 10.6 15.6 16.8 9" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'remix':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M18.3 15.2c.2 2.4.2 3.8.2 5.3h-4.7c0-1.1 0-2-.1-3.5-.1-2-.9-2.8-2.7-2.8H4.5v-3.7h6.6c2.2 0 3.3-.7 3.3-2.3 0-1.4-1-2.2-3.3-2.2H4.5V2.5h7.6c4.7 0 7.1 2.1 7.1 5.6 0 2.6-1.5 4.4-3.7 4.9 1.7.4 2.6 1.3 2.8 2.2ZM4.5 20.5v-3.8h5.2v3.8H4.5Z" />
        </svg>
      )
    case 'gatsby':
      return (
        <svg viewBox="0 0 24 24" fill="#663399" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm-6.9 9.8 7.1 7.1a7.2 7.2 0 0 1-7.1-7.1Zm9.1 6.7L5.5 9.8a7.2 7.2 0 0 1 12.4-2.3l-1.5 1.3a5.3 5.3 0 0 0-8.6.7l7.5 7.5a5.3 5.3 0 0 0 2.5-3.4H13v-1.8h6.8a7.2 7.2 0 0 1-5.6 6.7Z" />
        </svg>
      )
    case 'solidjs':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M21 7.5 15.5 4 5 7.5l5.5 3.5L21 7.5Z" fill="#76B3E1" />
          <path d="M19 12.5 13.5 9 3 12.5 8.5 16 19 12.5Z" fill="#4F88C6" />
          <path d="M19 16.5 13.5 13 3 16.5 8.5 20 19 16.5Z" fill="#2C4F7C" />
        </svg>
      )
    case 'angular':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M12 2 3 5.2l1.4 11.7L12 22l7.6-5.1L21 5.2 12 2Z" fill="#DD0031" />
          <path d="M12 5.4 7.3 16h1.9l.9-2.4h3.8l.9 2.4h1.9L12 5.4Zm1.2 6.5h-2.4L12 8.7l1.2 3.2Z" fill="#fff" />
        </svg>
      )
    case 'vite':
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-3.5 shrink-0', className)}>
          <path d="M21.5 4.8 12.6 20.8a.7.7 0 0 1-1.2 0L2.5 4.8a.7.7 0 0 1 .7-1l8.8 1.6 8.8-1.6a.7.7 0 0 1 .7 1Z" fill="#646CFF" />
          <path d="M16.2 3.2 9.9 4.5l-.4 6.7 2.8-.6-.8 3.9 5.5-7.4-2.8.5 2-4.4Z" fill="#FFCA28" />
        </svg>
      )
    default:
      switch (category) {
        case 'cdn':
          return <CloudIcon aria-hidden="true" className={cn('size-3.5 shrink-0', className)} />
        case 'server':
          return <ServerIcon aria-hidden="true" className={cn('size-3.5 shrink-0', className)} />
        case 'cms':
          return <BookOpenIcon aria-hidden="true" className={cn('size-3.5 shrink-0', className)} />
        default:
          return <LayersIcon aria-hidden="true" className={cn('size-3.5 shrink-0', className)} />
      }
  }
}

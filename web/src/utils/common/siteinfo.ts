import type { SidebarCardConfig } from '@/components/blog-sidebar/sidebar-cards'
import type { ResolvedIconSpec } from '@/lib/social-icons/types'

/**
 * 侧边栏「关于我」卡片中的站长社交 / 个人链接条目
 */
export interface OwnerLink {
  name?: string
  url: string
  icon: string
  /** 服务端 loadSiteInfo 预解析的图标节点树（前台直出，避免客户端下载图标目录） */
  resolvedIcon?: ResolvedIconSpec | null
  /** 服务端预解析的平台兜底名称（当 name 留空时用于气泡与无障碍说明） */
  resolvedLabel?: string
}

/**
 * 首页头图配置（后台「全局配置 → 外观 → 首页头图」）。
 * 留空 image 与 darkImage 时前台完全不渲染头图。
 */
export type HomeHeroHeight = 'compact' | 'standard' | 'immersive'
export type HomeHeroPosition = 'center' | 'top' | 'bottom'

export interface HomeHeroSettings {
  /** 优先展示的矢量场景 JSON */
  scene?: string
  /** 主头图地址 */
  image?: string
  /** 暗色模式专用头图（可选）；留空时深色模式复用主图并轻微压暗 */
  darkImage?: string
  /** 头图高度档位：紧凑 / 标准 / 沉浸 */
  height?: HomeHeroHeight
  /** 图片裁切焦点位置 */
  position?: HomeHeroPosition
}

/**
 * 全站背景（前台）。值都存在站点信息 KV 里，因此后端无需改动。
 * 具体渲染见 contexts/page-background-context.tsx 与 components/layout/page-background.tsx。
 */
export interface PageBackground {
  /** 是否启用自定义背景（后台不再暴露开关：填了背景图即生效；页面级可用它临时关掉） */
  enabled?: boolean
  /** 铺满视口的背景图；留空则只用底色 */
  image?: string
  /** 高斯模糊程度，0-40（px） */
  blur?: number
  /** 图片不透明度，0-1 */
  opacity?: number
  /** 蒙版（遮罩）不透明度，0-1：有背景图时越高正文越清晰；没有背景图时就是纯色背景的不透明度 */
  veil?: number
  /** 蒙版颜色，任意 CSS 颜色；留空则跟随主题底色。没有背景图时这个颜色本身就是纯色背景 */
  veilColor?: string
  /** 是否显示节日装饰（正文两侧留白处的插画） */
  decorations?: boolean
}

/**
 * 前台场景粒子配置（与节日主题解耦：节日自带粒子优先，其余可按访客实时天气或常驻模式触发）
 */
export type SceneParticlesMode = 'off' | 'weather' | 'snow' | 'rain' | 'sleet' | 'leaves'

export interface SceneParticlesSettings {
  mode: SceneParticlesMode
  /** 是否启用卡片顶边堆叠与结霜/冰棱/水珠等物理细节 */
  accumulation: boolean
}

/**
 * 顶栏灵动岛（实验性）的开关，后台「前台 → 顶栏灵动岛」配置；enabled 为总开关，关闭时标题区只显示站名。
 * 各项含义见 contexts/topbar-island.ts 的 IslandFeature
 */
export interface IslandSettings {
  enabled: boolean
  expand: boolean
  music: boolean
  musicPeek: boolean
  musicPaused: boolean
  musicBeat: boolean
  musicChorus: boolean
  reading: boolean
  readingFinish: boolean
  feedback: boolean
  upload: boolean
  update: boolean
  network: boolean
  holiday: boolean
  greeting: boolean
  weather: boolean
}

/**
 * 全站互动功能（评论与点赞）开关，后台「内容与展示 → 互动功能」配置；
 * enabled 为总开关，关闭时评论与点赞同时停用
 */
export interface InteractionSettings {
  enabled: boolean
  comment: boolean
  like: boolean
}

export type SeoTwitterCard = 'summary_large_image' | 'summary'
export type SeoSitemapLocaleMode = 'default_only' | 'all_locales'
export type SeoLocaleIndexMode = 'canonical_default' | 'noindex_follow' | 'independent'

/**
 * 全站 SEO 与订阅配置（后台「全局配置 → SEO」配置，留空项自动继承站点基础配置）
 */
export interface SeoSettings {
  alternateNames?: string[]
  homeTitle?: string
  homeDescription?: string
  ogImage?: string
  twitterHandle?: string
  twitterCard?: SeoTwitterCard
  googleVerification?: string
  bingVerification?: string
  baiduVerification?: string
  allowIndexing?: boolean
  robotsExtraRules?: string
  sitemapEnabled?: boolean
  sitemapLocaleMode?: SeoSitemapLocaleMode
  localeIndexMode?: SeoLocaleIndexMode
  rssEnabled?: boolean
}

export interface SiteInfo {
  colorSchemes: string[]
  defaultColorScheme: string
  contentTheme?: string // 站点默认的文章内容主题，文章未单独选择时使用
  baseUrl?: string
  metadata: {
    name: string
    icon: string
    iconRadius?: number
    description: string
  }
  keywords?: string[]
  defaultCover: string | string[]
  owner: {
    name: string
    description?: string
    motto?: string
    avatar?: string
    gravatarEmail?: string
    links?: OwnerLink[]
  }
  postsPerPage: number
  commentsPerPage: number
  commentMaxLength: number // 单条评论的字数上限（后台可配置）
  commentCollapsedLines: number // 评论正文超过多少行时先折叠
  verifyCodeCoolDown: number
  // 注册、找回密码是否需要邮箱验证码（后端环境变量 ENABLE_EMAIL_VERIFY）；缺省按需要处理
  emailVerifyEnabled?: boolean
  // 站点是否配置好了邮件服务（只有布尔值，见 controller/misc.go）；为 false 时发不出验证码，界面提示联系管理员
  emailAvailable?: boolean
  animationDurationSecond: number
  copyright?: string
  copyrightLink?: string
  footer: {
    text?: string
    copyright?: string
    poweredBy?: {
      enabled?: boolean
      text?: string
    }
    icp?: {
      number?: string
      url?: string
      onlyCnMainland?: boolean
    }
    links?: {
      text: string
      href: string
    }[]
  }
  // 以下为前台个性化资源，留空即隐藏对应组件
  aboutBackground?: string // 侧边栏「关于我」卡片背景图
  sidebarCards?: SidebarCardConfig[] // 文章列表页侧边栏卡片（按顺序），未配置时使用默认卡片
  sidebarIframeUrl?: string // 旧配置：侧边栏嵌入页面地址，仅在未配置 sidebarCards 时生效
  sidebarIframeTitle?: string // 旧配置：侧边栏嵌入卡片标题
  musicEnabled?: boolean // 后台已配置网易云歌单（API 地址与歌单），为 false 时不挂载音乐播放器（后端按配置算出，见 controller/misc.go）
  musicAiEnabled?: boolean // 后台已配置大模型（用于 AI 歌词特效与多语言歌词翻译）
  contentTranslationEnabled?: boolean // 是否启用文章 / 页面级 AI 多语言翻译
  contentTranslationAllowAnonymous?: boolean // 是否允许未登录访客在前台按需触发文章 / 页面 AI 翻译
  enableThirdPartyScript?: boolean // 是否在前台加载全局第三方脚本
  homeHero?: HomeHeroSettings // 首页顶部头图配置
  pageBackground?: PageBackground // 前台全站背景（底色 / 背景图 / 模糊 / 节日装饰）
  sceneParticles?: SceneParticlesSettings // 前台场景粒子（跟随实时天气或常驻环境粒子 + 卡片堆叠）
  island?: IslandSettings // 顶栏灵动岛（实验性）的开关
  interaction?: InteractionSettings // 全站互动功能（评论与点赞）总分开关
  seo?: SeoSettings // 全站 SEO 与订阅配置
}

// 取不到站点信息时的兜底，也用来补全站点信息里缺少的字段：取值与后端配置注册表（internal/config/items.go）的默认值一致。
// 开源默认值是中性占位，不放任何人的个人信息
export const fallbackSiteInfo: SiteInfo = {
  colorSchemes: ['blue', 'green', 'orange', 'red', 'rose', 'pink', 'violet', 'yellow'],
  defaultColorScheme: 'blue',
  contentTheme: 'default',
  metadata: {
    name: 'My Blog',
    icon: '',
    iconRadius: 22,
    description: 'A neo blog system',
  },
  keywords: [],
  defaultCover: [],
  owner: {
    name: 'Blogger',
    description: '',
    motto: '',
    avatar: '',
    gravatarEmail: '',
    links: [],
  },
  postsPerPage: 10,
  commentsPerPage: 10,
  commentMaxLength: 500,
  commentCollapsedLines: 6,
  verifyCodeCoolDown: 60,
  animationDurationSecond: 0.618,
  copyright: 'CC BY-NC-SA 4.0',
  // 链接不单独兜底：站点信息缺这个字段时（如只保存过协议名称）不能补上别的协议的链接，名称是兜底值时由版权卡片配上对应链接
  copyrightLink: '',
  footer: {
    text: '',
    copyright: '',
    poweredBy: {
      enabled: true,
      text: '',
    },
    icp: {
      number: '',
      url: 'https://beian.miit.gov.cn/',
      onlyCnMainland: false,
    },
    // 默认不展示额外链接，由后台「页脚链接」配置
    links: [],
  },
  aboutBackground: '',
  musicEnabled: false,
  musicAiEnabled: false,
  contentTranslationEnabled: false,
  contentTranslationAllowAnonymous: false,
  enableThirdPartyScript: true,
  homeHero: {
    image: '',
    darkImage: '',
    height: 'compact',
    position: 'center',
  },
  pageBackground: {
    // 有背景图（或自定义底色）即生效；没有图时这一层不会渲染
    enabled: true,
    blur: 0,
    opacity: 1,
    veil: 0.72,
    decorations: true,
  },
  // 与后端 internal/config/items.go 的默认值一致：后台还没保存过时站点信息里没有这些字段
  sceneParticles: {
    mode: 'off',
    accumulation: true,
  },
  island: {
    enabled: true,
    expand: true,
    music: true,
    musicPeek: true,
    musicPaused: true,
    musicBeat: true,
    musicChorus: true,
    reading: true,
    readingFinish: true,
    feedback: true,
    upload: true,
    update: true,
    network: true,
    holiday: true,
    greeting: true,
    weather: false,
  },
  interaction: {
    enabled: true,
    comment: true,
    like: true,
  },
  seo: {
    alternateNames: [],
    homeTitle: '',
    homeDescription: '',
    ogImage: '',
    twitterHandle: '',
    twitterCard: 'summary_large_image',
    googleVerification: '',
    bingVerification: '',
    baiduVerification: '',
    allowIndexing: true,
    robotsExtraRules: '',
    sitemapEnabled: true,
    sitemapLocaleMode: 'default_only',
    localeIndexMode: 'canonical_default',
    rssEnabled: true,
  },
}

/**
 * 评论功能是否实际生效（需同时开启互动总开关与评论开关；缺省字段按开启处理）
 */
export function isCommentEnabled(siteInfo?: Partial<SiteInfo> | null): boolean {
  const interaction = siteInfo?.interaction
  return (interaction?.enabled ?? true) && (interaction?.comment ?? true)
}

/**
 * 点赞功能是否实际生效（需同时开启互动总开关与点赞开关；缺省字段按开启处理）
 */
export function isLikeEnabled(siteInfo?: Partial<SiteInfo> | null): boolean {
  const interaction = siteInfo?.interaction
  return (interaction?.enabled ?? true) && (interaction?.like ?? true)
}

/**
 * 全站是否至少保留了一项互动能力（评论或点赞任一开启）
 */
export function isInteractionEnabled(siteInfo?: Partial<SiteInfo> | null): boolean {
  return isCommentEnabled(siteInfo) || isLikeEnabled(siteInfo)
}

/**
 * 安全地构造 metadataBase：baseUrl 为空或非法时返回 undefined，避免 new URL('') 抛异常导致页面 500
 */
export function safeMetadataBase(baseUrl?: string): URL | undefined {
  if (!baseUrl)
    return undefined
  try {
    return new URL(baseUrl)
  }
  catch {
    return undefined
  }
}

/**
 * 站内相对地址（如站点图标、封面的 /api/v1/file/f/1）按站点地址补成绝对地址，用于结构化数据、RSS 等不接受相对地址的地方；
 * 已是绝对地址、地址为空或站点地址无效时原样返回
 */
export function absoluteSiteUrl(url: string | null | undefined, baseUrl?: string): string {
  if (!url || /^[a-z][a-z\d+.-]*:/i.test(url))
    return url ?? ''
  const base = safeMetadataBase(baseUrl)
  return base ? new URL(url, base).toString() : url
}

// 正文 HTML 里以 / 开头（不含协议相对的 //）的 src / href / poster 属性
const ROOT_RELATIVE_ATTR = /(\s(?:src|href|poster)=)(["'])(\/(?!\/)[^"']*)\2/gi

/** 正文 HTML 中站内相对地址补成绝对地址：订阅源等离开本站显示的正文里，相对地址的图片与链接会失效 */
export function absolutizeHtmlUrls(html: string, baseUrl?: string): string {
  if (!safeMetadataBase(baseUrl))
    return html
  return html.replace(ROOT_RELATIVE_ATTR, (_, prefix: string, quote: string, url: string) => `${prefix}${quote}${absoluteSiteUrl(url, baseUrl)}${quote}`)
}

export const DEFAULT_SITE_ICON_RADIUS = 22

/** 归一化站点图标圆角百分比（0–50，0 为直角，50 为正圆） */
export function normalizeSiteIconRadius(radius?: number | null): number {
  if (typeof radius !== 'number' || !Number.isFinite(radius))
    return DEFAULT_SITE_ICON_RADIUS
  return Math.min(50, Math.max(0, Math.round(radius)))
}

/** 站点图标地址的轻量 FNV-1a 32 位指纹，用于构造不可变缓存 URL */
export function siteIconVersionHash(icon: string): string {
  let hash = 0x811C9DC5
  for (let i = 0; i < icon.length; i++) {
    hash ^= icon.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/**
 * 生成浏览器标签栏 Favicon 地址：
 * - 未配置图标时返回 undefined（浏览器回退至 /favicon.ico）
 * - 圆角为 0% 时直出原图标地址，不经过额外路由
 * - 圆角 > 0% 时指向 /api/site-icon 强缓存裁剪路由，附带圆角与源地址指纹，后台修改后自动换 URL 刷新
 */
export function getSiteFaviconUrl(siteInfo?: Pick<SiteInfo, 'metadata'> | null): string | undefined {
  const icon = siteInfo?.metadata?.icon?.trim()
  if (!icon)
    return undefined
  const radius = normalizeSiteIconRadius(siteInfo?.metadata?.iconRadius)
  if (radius <= 0)
    return icon
  return `/api/site-icon?r=${radius}&v=${siteIconVersionHash(icon)}`
}

/** 生成 Next.js Metadata 的 icons 字段 */
export function getSiteMetadataIcons(siteInfo?: Pick<SiteInfo, 'metadata'> | null) {
  const url = getSiteFaviconUrl(siteInfo)
  if (!url)
    return undefined
  return url.startsWith('/api/site-icon')
    ? [{ rel: 'icon', url, type: 'image/png', sizes: '64x64' }]
    : [{ rel: 'icon', url }]
}

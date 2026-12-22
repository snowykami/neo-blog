import type { PageModel } from '@/models/page'
import { consolePath, mainPath } from '@/utils/common/route'

export type BuiltinPageRouteKey = 'friends' | 'moments' | 'music' | 'privacy_policy'

export interface BuiltinPagePreset {
  /** 唯一标识 */
  key: 'friends' | 'moments' | 'music' | 'privacy'
  /** 标准站内路径 */
  linkUrl: string
  /** 兼容的历史或别名路径 */
  aliases?: readonly string[]
  /** 默认导航图标键（对应 lib/page-icons.ts） */
  icon: string
  /** Route 命名空间下的标题 i18n 键 */
  routeTitleKey: BuiltinPageRouteKey
  /** Console.pages 命名空间下的简介 i18n 键 */
  descKey: 'builtin_friends_desc' | 'builtin_moments_desc' | 'builtin_music_desc' | 'builtin_privacy_desc'
  /** 可选的后台管理快捷跳转路径 */
  manageHref?: string
  /** 后台管理快捷按钮文案键（Console.pages 下） */
  manageLabelKey?: 'manage_friends_data'
  /**
   * 各语言默认标题（小写归一化）：当数据库里的页面标题命中这些默认名称之一（或留空）时，
   * 前后台自动按当前界面语言输出多语言标题；若管理员改成了其他个性化名称，则尊重自定义标题。
   */
  defaultTitles: readonly string[]
}

export const BUILTIN_PAGES: readonly BuiltinPagePreset[] = [
  {
    key: 'friends',
    linkUrl: mainPath.friends,
    aliases: ['/friends'],
    icon: 'handshake',
    routeTitleKey: 'friends',
    descKey: 'builtin_friends_desc',
    manageHref: consolePath.friend,
    manageLabelKey: 'manage_friends_data',
    defaultTitles: ['友链', '友鏈', '友連', '友情链接', '友情連結', 'friends', 'links', 'リンク', 'リンク集', '친구', '친구 링크', '링크'],
  },
  {
    key: 'moments',
    linkUrl: mainPath.moments,
    icon: 'rss',
    routeTitleKey: 'moments',
    descKey: 'builtin_moments_desc',
    defaultTitles: ['朋友圈', '动态', '動態', 'moments', 'モーメント', '모멘트'],
  },
  {
    key: 'music',
    linkUrl: '/music',
    icon: 'music',
    routeTitleKey: 'music',
    descKey: 'builtin_music_desc',
    defaultTitles: ['音乐', '音樂', '音乐播放器', '音樂播放器', 'music', 'music player', '音楽', '음악'],
  },
  {
    key: 'privacy',
    linkUrl: mainPath.privacy,
    icon: 'shield',
    routeTitleKey: 'privacy_policy',
    descKey: 'builtin_privacy_desc',
    defaultTitles: ['隐私政策', '隱私政策', '私隱政策', 'privacy', 'privacy policy', 'プライバシーポリシー', '개인정보 처리방침', '개인정보 보호정책'],
  },
] as const

function normalizeInternalPath(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed)
    return ''
  const pathOnly = trimmed.split(/[?#]/, 1)[0]
  if (pathOnly.length > 1 && pathOnly.endsWith('/'))
    return pathOnly.slice(0, -1)
  return pathOnly
}

/**
 * 判断一个链接页面是否命中内置页面预设（支持带 query/hash 与历史别名路径）
 */
export function matchBuiltinPage(page: Pick<PageModel, 'kind' | 'linkUrl'>): BuiltinPagePreset | undefined {
  if (page.kind !== 'link' || !page.linkUrl)
    return undefined
  const normalized = normalizeInternalPath(page.linkUrl)
  if (!normalized)
    return undefined
  return BUILTIN_PAGES.find(
    preset => preset.linkUrl === normalized || preset.aliases?.includes(normalized),
  )
}

/**
 * 解析内置页面在前后台展示的标题：
 * - 若命中内置预设，且保存的标题为空或属于默认内置名称集合，则按当前语言返回 i18n 标题；
 * - 若管理员手动改为了个性化标题（如「左邻右舍」「雪风歌单」），则原样保留自定义标题。
 */
export function resolveBuiltinPageLabel(
  page: Pick<PageModel, 'kind' | 'linkUrl' | 'title' | 'titleTranslated'>,
  routeT: (key: BuiltinPageRouteKey) => string,
): string {
  const preset = matchBuiltinPage(page)
  const rawTitle = (page.title || '').trim()
  if (!preset || page.titleTranslated)
    return rawTitle
  if (!rawTitle || preset.defaultTitles.includes(rawTitle.toLowerCase()))
    return routeT(preset.routeTitleKey)
  return rawTitle
}

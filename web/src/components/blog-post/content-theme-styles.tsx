import type { ContentTheme } from '@/lib/content-theme'
import { CONTENT_THEME_STYLE_HREFS } from '@/lib/content-styles.generated'

/**
 * 按当前文章/页面选用的内容主题按需注入单套预编译 CSS（见 scripts/gen-content-styles.mjs）：
 * - 默认主题零额外 CSS；
 * - 文件名携带内容哈希，配合 /styles/* 的 immutable 强缓存确保改样式后立即生效；
 * - 使用 React 19 原生 <link rel="stylesheet" precedence="..." /> 提升至 <head> 并按地址去重，
 *   不经 Turbopack 模块图，确保不会将 14 套主题全部提升进路由 entryCSSFiles
 */
export function ContentThemeStyles({ theme }: { theme: ContentTheme }) {
  if (theme === 'default')
    return null
  const href = CONTENT_THEME_STYLE_HREFS[theme]
  if (!href)
    return null
  return <link rel="stylesheet" href={href} precedence="content-theme" />
}

import type { ContentTheme } from '@/lib/content-theme'

/**
 * 按当前文章/页面选用的内容主题按需注入单套预编译 CSS（见 scripts/gen-content-styles.mjs）：
 * - 默认主题零额外 CSS；
 * - 使用 React 19 原生 <link rel="stylesheet" precedence="..." /> 提升至 <head> 并按地址去重，
 *   不经 Turbopack 模块图，确保不会将 14 套主题全部提升进路由 entryCSSFiles
 */
export function ContentThemeStyles({ theme }: { theme: ContentTheme }) {
  if (theme === 'default')
    return null
  return <link rel="stylesheet" href={`/styles/content-themes/${theme}.css`} precedence="content-theme" />
}

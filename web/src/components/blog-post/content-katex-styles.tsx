import { KATEX_STYLE_HREF } from '@/lib/content-styles.generated'

const KATEX_CLASS_RE = /\bclass="[^"]*\bkatex(?:-[a-z]+)?\b/i

/** 判断渲染后的正文 HTML 是否包含 KaTeX 数学公式 */
export function hasKatexMath(html: string): boolean {
  return KATEX_CLASS_RE.test(html)
}

/**
 * 仅当正文存在 KaTeX 公式时才随 SSR 注入预编译的 /styles/katex/katex.<hash>.css（见 scripts/gen-content-styles.mjs），
 * 无公式文章/页面零额外阻塞样式，且不会被 Turbopack 提升进路由 entryCSSFiles
 */
export function ContentKatexStyles({ html }: { html: string }) {
  if (!hasKatexMath(html))
    return null
  return <link rel="stylesheet" href={KATEX_STYLE_HREF} precedence="katex" />
}

import { describe, expect, it } from 'vitest'
import { hasKatexMath } from './content-katex-styles'

describe('hasKatexMath', () => {
  it('detects inline, display, and error KaTeX markup', () => {
    expect(hasKatexMath('<p>能量 <span class="katex">E=mc^2</span></p>')).toBe(true)
    expect(hasKatexMath('<div class="foo katex-display"><span class="katex">x</span></div>')).toBe(true)
    expect(hasKatexMath('<span class="katex-error">\\frac{</span>')).toBe(true)
  })

  it('returns false for posts without math formulas (even when mentioning katex in text)', () => {
    expect(hasKatexMath('<p>这篇博客介绍 Next.js 性能优化和 katex 按需加载。</p>')).toBe(false)
    expect(hasKatexMath('<pre><code>import "katex/dist/katex.min.css"</code></pre>')).toBe(false)
    expect(hasKatexMath('')).toBe(false)
  })
})

/**
 * 预编译前台按需加载的正文内容主题 CSS 与 KaTeX 公式样式到 public/styles/：
 * - React 19 在服务端组件中直接输出 <link rel="stylesheet" href="/styles/..." precedence="..." />，
 *   彻底避免 Next.js / Turbopack 将 next/dynamic 引用的全部主题与 KaTeX 样式提升进路由 entryCSSFiles；
 * - 后台编辑器仍通过 content-themes/index.scss 与 katex.min.css 全量加载，保证实时预览零延迟。
 */
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as sass from 'sass'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const webDir = path.resolve(__dirname, '..')
const themesSrcDir = path.join(webDir, 'src/app/styles/content-themes')
const outRootDir = path.join(webDir, 'public/styles')
const outThemesDir = path.join(outRootDir, 'content-themes')
const outKatexDir = path.join(outRootDir, 'katex')
const outKatexFontsDir = path.join(outKatexDir, 'fonts')

const IGNORED_PARTIALS = new Set(['_base.scss', '_fonts.scss', '_shared.scss'])

rmSync(outRootDir, { recursive: true, force: true })
mkdirSync(outThemesDir, { recursive: true })
mkdirSync(outKatexFontsDir, { recursive: true })

// 1. 编译各套独立内容主题 SCSS → public/styles/content-themes/<theme>.css
for (const file of readdirSync(themesSrcDir).sort()) {
  if (!file.startsWith('_') || !file.endsWith('.scss') || IGNORED_PARTIALS.has(file))
    continue
  const themeName = file.slice(1, -'.scss'.length)
  const result = sass.compile(path.join(themesSrcDir, file), {
    style: 'compressed',
    loadPaths: [themesSrcDir],
  })
  writeFileSync(path.join(outThemesDir, `${themeName}.css`), result.css)
}

// 2. 复制 KaTeX 样式与现代 woff2 字体 → public/styles/katex/
const require = createRequire(path.join(webDir, 'package.json'))
const katexDistDir = path.dirname(require.resolve('katex/dist/katex.min.css'))
copyFileSync(path.join(katexDistDir, 'katex.min.css'), path.join(outKatexDir, 'katex.min.css'))

const katexFontsSrcDir = path.join(katexDistDir, 'fonts')
for (const fontFile of readdirSync(katexFontsSrcDir)) {
  if (fontFile.endsWith('.woff2'))
    copyFileSync(path.join(katexFontsSrcDir, fontFile), path.join(outKatexFontsDir, fontFile))
}

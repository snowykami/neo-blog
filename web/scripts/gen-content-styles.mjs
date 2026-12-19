/**
 * 预编译前台按需加载的正文内容主题 CSS 与 KaTeX 公式样式到 public/styles/：
 * - React 19 在服务端组件中直接输出 <link rel="stylesheet" href="/styles/..." precedence="..." />，
 *   彻底避免 Next.js / Turbopack 将 next/dynamic 引用的全部主题与 KaTeX 样式提升进路由 entryCSSFiles；
 * - 后台编辑器仍通过 content-themes/index.scss 与 katex.min.css 全量加载，保证实时预览零延迟。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const manifestOutFile = path.join(webDir, 'src/lib/content-styles.generated.ts')

const IGNORED_PARTIALS = new Set(['_base.scss', '_fonts.scss', '_shared.scss'])

function shortHash(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 8)
}

rmSync(outRootDir, { recursive: true, force: true })
mkdirSync(outThemesDir, { recursive: true })
mkdirSync(outKatexFontsDir, { recursive: true })

// 1. 编译各套独立内容主题 SCSS → public/styles/content-themes/<theme>.<hash>.css
const themeHrefs = {}
for (const file of readdirSync(themesSrcDir).sort()) {
  if (!file.startsWith('_') || !file.endsWith('.scss') || IGNORED_PARTIALS.has(file))
    continue
  const themeName = file.slice(1, -'.scss'.length)
  const result = sass.compile(path.join(themesSrcDir, file), {
    style: 'compressed',
    loadPaths: [themesSrcDir],
  })
  const hash = shortHash(result.css)
  const fileName = `${themeName}.${hash}.css`
  writeFileSync(path.join(outThemesDir, fileName), result.css)
  themeHrefs[themeName] = `/styles/content-themes/${fileName}`
}

// 2. 复制 KaTeX 样式（带内容哈希文件名）与现代 woff2 字体 → public/styles/katex/
const require = createRequire(path.join(webDir, 'package.json'))
const katexDistDir = path.dirname(require.resolve('katex/dist/katex.min.css'))
const katexCss = readFileSync(path.join(katexDistDir, 'katex.min.css'))
const katexHash = shortHash(katexCss)
const katexFileName = `katex.${katexHash}.css`
writeFileSync(path.join(outKatexDir, katexFileName), katexCss)
const katexHref = `/styles/katex/${katexFileName}`

const katexFontsSrcDir = path.join(katexDistDir, 'fonts')
for (const fontFile of readdirSync(katexFontsSrcDir)) {
  if (fontFile.endsWith('.woff2'))
    copyFileSync(path.join(katexFontsSrcDir, fontFile), path.join(outKatexFontsDir, fontFile))
}

// 3. 分享图使用白底，从各配色的浅色规则提取网页主色，供不支持 CSS 变量的 Satori 使用。
const stylesDir = path.dirname(themesSrcDir)
const accentLines = []
for (const file of readdirSync(stylesDir).sort()) {
  if (!file.endsWith('.css'))
    continue
  const css = readFileSync(path.join(stylesDir, file), 'utf8')
  const scheme = file.slice(0, -4)
  const light = css.match(/^\[data-user-color=['"]([a-z]+)['"]\]\s*\{([^}]*)\}/m)
  if (!light)
    continue
  const accent = light[2].match(/--radix-11:\s*(#[a-f0-9]{6});/i)?.[1]
  if (!accent || light[1] !== scheme)
    throw new Error(`无法从 ${file} 提取浅色主题主色`)
  accentLines.push(`  ${scheme}: '${accent}',`)
}

// 4. 输出带内容哈希的清单到 src/lib/content-styles.generated.ts（仅内容变化时落盘，避免 dev 无谓热更）
const themeLines = Object.entries(themeHrefs)
  .map(([name, href]) => `  ${name}: '${href}',`)
  .join('\n')
const manifestContent = `// 由 scripts/gen-content-styles.mjs 自动生成，请勿手改\nexport const CONTENT_THEME_STYLE_HREFS: Record<string, string> = {\n${themeLines}\n}\n\nexport const KATEX_STYLE_HREF = '${katexHref}'\n\nexport const LIGHT_THEME_ACCENTS = {\n${accentLines.join('\n')}\n}\n`
if (!existsSync(manifestOutFile) || readFileSync(manifestOutFile, 'utf8') !== manifestContent)
  writeFileSync(manifestOutFile, manifestContent)

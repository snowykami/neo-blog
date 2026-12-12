/**
 * 本地开发快速启动检查：
 * 仅在首次拉取仓库或缺少必需生成产物时补跑对应生成脚本，避免每次 `pnpm dev` 都全量重编 SCSS 与扫描全项目 i18n AST。
 * 修改了自定义组件、内容主题样式、网页字体或新增跨作用域文案时，可手动运行 `pnpm run gen:all` 或 `pnpm run dev:full`。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 校验内容主题与 KaTeX 样式产物：
 * src/lib/content-styles.generated.ts 受 git 追踪，而 public/styles/ 在 .gitignore 中；
 * 必须同时确认清单里引用的每一个 /styles/... 哈希文件都真实存在于 public/ 下，防止全新克隆或拉取新哈希后 404。
 */
function isContentStylesMissing() {
  const manifestPath = join(webDir, 'src/lib/content-styles.generated.ts')
  if (!existsSync(manifestPath))
    return true
  const content = readFileSync(manifestPath, 'utf8')
  const hrefs = [...content.matchAll(/['"](\/styles\/[^'"]+)['"]/g)].map(m => m[1])
  if (hrefs.length === 0)
    return true
  return hrefs.some(href => !existsSync(join(webDir, 'public', href.replace(/^\/+/, ''))))
}

const tasks = [
  {
    name: 'gen:content',
    isMissing: () => [
      'src/components/content-components/registry.generated.ts',
      'src/components/content-components/runtime-registry.generated.ts',
    ].some(rel => !existsSync(join(webDir, rel))),
  },
  {
    name: 'gen:fonts',
    isMissing: () => !existsSync(join(webDir, 'public/fonts/.stamp')),
  },
  {
    name: 'gen:styles',
    isMissing: isContentStylesMissing,
  },
  {
    name: 'i18n:scopes',
    isMissing: () => !existsSync(join(webDir, 'src/locales/scopes.generated.ts')),
  },
]

for (const task of tasks) {
  if (!task.isMissing())
    continue
  console.log(`[dev] 缺少 ${task.name} 生成产物，自动补跑...`)
  const result = spawnSync('bun', ['run', task.name], {
    cwd: webDir,
    stdio: 'inherit',
  })
  if (result.status !== 0)
    process.exit(result.status ?? 1)
}

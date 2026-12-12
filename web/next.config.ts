import type { NextConfig } from 'next'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import createNextIntlPlugin from 'next-intl/plugin'
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants'
import { HTML_LIMITED_BOTS_REGEX } from '@/lib/html-limited-bots'
import { IMAGE_QUALITIES } from '@/utils/common/image'
import { getServerImageOptimizeHosts } from '@/utils/common/image.server'

// motion/react 的入口写成 `import * as fm from 'framer-motion'` + `export *` + `const motion = fm.motion`：命名空间导入让 Turbopack
// 摇不掉任何导出，只用 LazyMotion + m 也会把 motion 组件连同全部动画特性（约 133 KB）打进首屏。它的导出与 framer-motion 完全相同，
// 这里把 motion/react 直接指到 motion 自己依赖的那份 framer-motion（同一份文件，不新增依赖），摇树后首屏只剩 m 组件，
// 动画特性由 LazyMotion 按需加载（见 src/lib/motion）。路径按 web 目录解析（同 cacheHandler），pnpm 下为 .pnpm 里的真实目录
const requireFromMotion = createRequire(createRequire(path.join(process.cwd(), 'package.json')).resolve('motion/package.json'))
const framerMotionDir = path.relative(process.cwd(), path.dirname(requireFromMotion.resolve('framer-motion/package.json')))

const withNextIntl = createNextIntlPlugin()

export default (phase: string): NextConfig => {
  const isDev = phase === PHASE_DEVELOPMENT_SERVER

  // 前端版本：构建参数 APP_VERSION（commit）注入的 NEXT_PUBLIC_APP_VERSION；没传时（如 Luna 构建）按构建时间生成一个，保证每次构建都不同。
  // 已打开的页面据此发现新部署（提示刷新、滚动更新期间版本错位时自动刷新，见 utils/client/chunk-error.ts），错误报告也按它区分版本。
  // 本地开发不自动生成（保持为空），避免重启或热重载配置后触发 AppUpdateChecker 误判有新部署而拦截站内跳转。
  // 写回环境变量：构建时配置会在多个工作进程里各加载一次，子进程继承这个值，各处拿到的是同一个版本
  const appVersion = process.env.NEXT_PUBLIC_APP_VERSION?.trim()
    || (isDev ? '' : `build-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`)
  if (appVersion)
    process.env.NEXT_PUBLIC_APP_VERSION = appVersion
  // 构建时间（毫秒）：已打开的页面据此判断服务器上的版本是不是更新的（滚动更新期间可能打到旧实例，只比「不同」会被刷回旧版本）
  const buildTime = process.env.NEXT_PUBLIC_BUILD_TIME?.trim()
    || (isDev ? '' : String(Date.now()))
  if (buildTime)
    process.env.NEXT_PUBLIC_BUILD_TIME = buildTime
  // 可选静态资源 CDN 前缀（去掉末尾 /）；未配置或留空时为 undefined，保持与同源部署完全一致
  const assetPrefix = process.env.NEXT_PUBLIC_ASSET_PREFIX?.trim().replace(/\/+$/, '') || undefined
  const imageOptimizeHosts = getServerImageOptimizeHosts()

  const nextConfig: NextConfig = {
    output: 'standalone',
    ...(assetPrefix ? { assetPrefix } : {}),
    // 完整保留 Next.js 默认爬虫列表并补充主流 AI / 搜索引擎 / CLI 抓取器，确保对爬虫阻塞直出完整 <head> 元信息与结构化数据
    htmlLimitedBots: HTML_LIMITED_BOTS_REGEX,
    // 支持环境变量 COMPRESS（或 NEXT_COMPRESS）控制；开发模式下默认关闭，生产环境默认启用（有外层 Nginx/CDN 压缩时可传 COMPRESS=false 关闭）
    compress: (() => {
      const env = process.env.COMPRESS ?? process.env.NEXT_COMPRESS
      if (env !== undefined)
        return env === 'true' || env === '1' || env === 'on'
      return !isDev
    })(),
    generateEtags: !isDev,
    env: {
      NEXT_PUBLIC_APP_VERSION: appVersion,
      NEXT_PUBLIC_BUILD_TIME: buildTime,
      NEXT_PUBLIC_ASSET_PREFIX: assetPrefix ?? '',
    },
    // Cache Components：页面默认按请求渲染，用 'use cache' + cacheLife + cacheTag 声明哪些数据 / 组件跨请求缓存（取代路由段的
    // dynamic、revalidate 与 unstable_cache），每个路由先预渲染出静态外壳（App Shell），读地址参数的部分在 Suspense 里流式补上。
    // 局部预取（partialPrefetching）：链接进入视口时只预取所在路由共用的 App Shell（同一个路由的所有链接共用一份），
    // 悬停 / 按下时升级为按链接预取（dynamicOnHover，见下），连同按地址参数缓存的正文一起取下来
    cacheComponents: true,
    partialPrefetching: true,
    // 'use cache' 的缓存时长（秒）。stale 是浏览器路由缓存的时长，至少 300 的内容才会进 App Shell（见 cacheLife 文档的 Prerendering behavior）；
    // expire 不小于 300 才会被预渲染，不超过 expireTime。revalidate 只是兜底：后端修改会按缓存标签版本号让条目立即失效（见 cache-handler.mjs）。
    // 开发模式下保留 stale 档位与不低于 300 秒的 expire（确保静态外壳与局部预取校验同生产完全一致），并将 revalidate 与 expire 对齐为 300 秒：
    // 规避 Next 16.4 开发态后台 stale-while-revalidate 重验证覆写当前请求 ResumeDataCache 未决流、导致静态外壳校验误报未缓存数据的问题
    // （开发时按住 Shift 刷新发送 Cache-Control: no-cache 仍会走前台同步重生成立即拿新数据）
    cacheLife: {
      // 站点配置、分类 / 标签列表、首页与归档的默认列表：所有页面的外壳都用到，生产环境 30 秒后按 stale-while-revalidate 在后台刷新
      site: { stale: 300, revalidate: isDev ? 300 : 30, expire: isDev ? 300 : 3600 },
      // 按地址取的单条内容（文章、页面、用户）：浏览器缓存 60 秒（同改前 staleTimes.static），不进 App Shell，悬停时按链接预取
      detail: { stale: 60, revalidate: isDev ? 300 : 60, expire: isDev ? 300 : 3600 },
      // 节日 / 季节主题：只按日期变化，生产环境 10 分钟算一次（浏览器挂载后按本机日期复核，见 themes/active-theme.server.ts）
      theme: { stale: 300, revalidate: isDev ? 300 : 600, expire: isDev ? 300 : 3600 },
    },
    // 开发模式下不挂载自定义 Redis / 文件缓存处理器，避免开发时连 Redis、轮询标签或被 Next 的 dev tiered 内存层挡住失效；
    // 注意：不在开发态设置 cacheMaxMemorySize: 0，否则 Next 16.4 的 use-cache 每次请求后台重验证会覆写当前请求的
    // ResumeDataCache 未决流，导致静态外壳与即时导航校验误报 RootLayout / MainLayout 未缓存数据
    // 'use cache' 的存储：配置 REDIS_URL 时存 Redis、多个副本共用，否则在进程内存里；失效同样按后端的缓存标签版本号（见 use-cache-handler.mjs）
    cacheHandlers: isDev
      ? undefined
      : {
          default: path.join(process.cwd(), 'use-cache-handler.mjs'),
        },
    turbopack: {
      resolveAlias: {
        'motion/react': `./${framerMotionDir}`,
      },
    },
    // 生成浏览器代码的 source map，供错误报告还原调用栈；默认关闭以加快构建，需要时可传 ENABLE_SOURCEMAPS=true 开启。
    // 构建后由 scripts/collect-sourcemaps.mjs 移出公开目录，不对外提供
    productionBrowserSourceMaps: ['true', '1', 'on'].includes((process.env.ENABLE_SOURCEMAPS ?? '').trim().toLowerCase()),
    // 页面缓存（ISR：每个地址生成一次的完整页面，以及各路由的 App Shell）：按后端的缓存标签版本号失效；配置 REDIS_URL 时存进 Redis、
    // 多个副本共用，否则沿用 Next 自带的文件系统缓存（见 cache-handler.mjs）。在 web 目录下构建与启动，路径按当前目录解析
    cacheHandler: isDev ? undefined : path.join(process.cwd(), 'cache-handler.mjs'),
    // 页面缓存过了 revalidate 之后最多再按旧内容提供多久（默认一年）：超过 1 小时没人访问的页面，下次访问先重新生成再返回，
    // 而不是先给旧页面；CDN 同样受这个上限约束。后端修改会按缓存标签让页面立即失效（见 cache-handler.mjs），
    // 这里兜住轮询失败、CDN 上存着的旧页面（如已改为私密的文章）
    expireTime: 3600,
    experimental: {
      // 不开启 inlineCss：Next 16.4 cacheComponents 下开启 inlineCss 会把整份 CSS 在 <style> 与多段 RSC Flight 脚本中重复内联 4–8 次
      // （每页 HTML 膨胀约 1.1 MB、难以被浏览器缓存且易触发搜索引擎抓取截断）；外链 /_next/static/css/*.css 可走 HTTP/2 并行预加载与 immutable 强缓存
      inlineCss: false,
      // 对跨页面高频引用的图标大包开启按需单文件解构（省约 20 KiB），避免 barrel 入口拖入未使用的图标模块。
      // 注意：请勿移除这些包名；前台组件必须保持具名导入（如 `import { Eye } from 'lucide-react'`），
      // 严禁在前台使用 `import * as Icons from 'lucide-react'`（全量图标包约 278 KiB，仅限后台图标选择器异步加载）
      optimizePackageImports: ['lucide-react', 'react-icons', '@radix-ui/react-icons'],
      // 根布局在 [locale] 段下，全站兜底的 404 由 app/global-not-found.tsx 提供（见该文件）
      globalNotFound: true,
      // 生产环境开启链接悬停 / 按下按链接预取（i18n/navigation.tsx 的 Link 默认开启 unstable_dynamicOnHover）：
      // 局部预取下等同于文档里「悬停时 prefetch={true}」的写法，连同按地址缓存的正文一起取下来，点击即开；
      // 开发态关闭，防止鼠标扫过导航栏或文章列表时同时触发多条未编译路由的并发冷编译把 CPU 堵死
      dynamicOnHover: !isDev,
      // 访问过的页面 300 秒（5 分钟，与 cacheLife.site.stale 对齐）内再点链接回去直接复用客户端 Router Cache（默认 0）。
      // 页面已对所有人一致，缓存不会串号；后台修改内容时由 hooks/use-public-content-refresh.ts 主动失效。
      // 开发态保留 30 秒短缓存：来回切页不必每次重跑服务端静态壳校验，修改代码 HMR 或刷新仍即时生效。
      // 预取内容的缓存时长由 cacheLife 的 stale 决定（见上），不再设 static（它会改写 default 配置的 stale）。
      // 注意：cacheComponents 开启后 Next 16.4 在每层路由段用 <Activity mode="hidden"> 固定保留最近 3 个子段（不受 staleTimes 控制），
      // 首页与文章段分属 (main) 兄弟槽位天然保活；文章详情页重子树由 components/blog-post/post-memory-lru.ts 按 LRU 窗口主动卸载，避免长会话内存累积
      staleTimes: {
        dynamic: isDev ? 30 : 300,
      },
      // 开发态保持关闭 ISR 磁盘落盘，开启 serverComponentsHmrCache（HMR 时复用 RSC fetch 响应，不必反复重拉后端）。
      // turbopackFileSystemCacheForDev 默认关闭：Next 16 的 Turbopack 持久化文件缓存缺乏自动 GC，长期开发易膨胀至数十 GB 反向拖慢 I/O 与内存；
      // 确需跨次启动持久化缓存时可通过环境变量 NEXT_TURBOPACK_DEV_CACHE=true 按需开启
      isrFlushToDisk: !isDev,
      serverComponentsHmrCache: true,
      turbopackFileSystemCacheForDev: ['true', '1', 'on'].includes((process.env.NEXT_TURBOPACK_DEV_CACHE ?? '').trim().toLowerCase()),
    },
    images: {
      // 开发态默认跳过 /_next/image 实时 AVIF/WebP 转码以加快本地加载；需要联调图片优化时可设 NEXT_DEV_IMAGE_OPTIMIZE=true
      unoptimized: isDev && !['true', '1', 'on'].includes((process.env.NEXT_DEV_IMAGE_OPTIMIZE ?? '').trim().toLowerCase()),
      formats: ['image/avif', 'image/webp'],
      qualities: [...IMAGE_QUALITIES],
      // 精简响应宽度档位（默认 16 档缩减为 9 档）：减小每张 <Image fill> 的 HTML srcSet 体积（近减半），
      // 同时减少 /_next/image 边缘缓存碎片，提升 Googlebot 与真实访客的图片缓存命中率
      deviceSizes: [640, 1080, 1440, 1920],
      imageSizes: [32, 64, 128, 256, 384],
      // 放行无 query 的本地图片，以及带 ?proxy=1 的站内文件（供 /_next/image 内部抓图跳过后端 302 重定向）
      localPatterns: [
        { pathname: '/**', search: '' },
        { pathname: '/api/v1/file/f/**', search: '?proxy=1' },
      ],
      // 只优化白名单内的 https 图床域名，保持 Next 默认的私网地址拦截，避免 /_next/image 被用作 SSRF 跳板
      // 站内文件使用相对路径（/api/v1/...），经 app/api/v1 路由转发到后端，不受此限制；其余外链由 SafeImage 交给浏览器直接加载
      // standalone 运行时会根据启动环境变量 IMAGE_OPTIMIZE_HOSTS 动态覆盖（见 scripts/collect-sourcemaps.mjs）
      remotePatterns: imageOptimizeHosts.map(hostname => ({ protocol: 'https', hostname, port: '', pathname: '/**' })),
    },
    async headers() {
      // 开发模式下不给静态字体加 immutable 长缓存头，避免重跑 gen:fonts 后浏览器继续复用旧分片
      if (isDev)
        return []
      return [
        // /_next/static 生产环境缓存头由 Next 自行设置（public, max-age=31536000, immutable），
        // 这里仅补充跨域字体与静态资源访问头，确保开启回源型 CDN assetPrefix 时 @font-face 不被 CORS 拦截
        {
          source: '/_next/static/:path*',
          headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
        },
        // 文章网页字体（scripts/gen-webfonts.mjs 生成）：分片目录带字体包版本号，可以长期缓存；字体 CSS 地址固定，缓存一天
        {
          source: '/fonts/:font/:version/:file',
          headers: [
            { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
            { key: 'Access-Control-Allow-Origin', value: '*' },
          ],
        },
        {
          source: '/fonts/:file',
          headers: [
            { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
            { key: 'Access-Control-Allow-Origin', value: '*' },
          ],
        },
        {
          source: '/fonts/:path*',
          headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
        },
        // 按需正文主题与 KaTeX 公式样式（scripts/gen-content-styles.mjs 生成，CSS 文件名含内容哈希）
        {
          source: '/styles/:path*',
          headers: [
            { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
            { key: 'Access-Control-Allow-Origin', value: '*' },
          ],
        },
      ]
    },
    async rewrites() {
      return [
        // IndexNow 根路径密钥验证文件（/<key>.txt -> /api/indexnow?key=<key>，8–128 位不与 robots.txt 冲突）
        {
          source: '/:key([a-zA-Z0-9-]{8,128}).txt',
          destination: '/api/indexnow?key=:key',
        },
        // MCP OAuth 2.1 自动发现元数据（App Router 忽略以点号开头的 .well-known 目录，内部改写至运行时 Route Handler 再转发后端）
        {
          source: '/.well-known/oauth-protected-resource',
          destination: '/api/well-known/oauth-protected-resource',
        },
        {
          source: '/.well-known/oauth-protected-resource/:path*',
          destination: '/api/well-known/oauth-protected-resource/:path*',
        },
        {
          source: '/.well-known/oauth-authorization-server',
          destination: '/api/well-known/oauth-authorization-server',
        },
        {
          source: '/.well-known/oauth-authorization-server/:path*',
          destination: '/api/well-known/oauth-authorization-server/:path*',
        },
      ]
    },
    async redirects() {
      return [
        {
          source: '/feed',
          destination: '/rss.xml',
          permanent: true,
        },
        {
          source: '/rss',
          destination: '/rss.xml',
          permanent: true,
        },
        {
          source: '/feed.xml',
          destination: '/rss.xml',
          permanent: true,
        },
      ]
    },
  }
  return withNextIntl(nextConfig)
}

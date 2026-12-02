import type { Post } from '@/models/post'
import { usePathname, useRouter } from '@/i18n/navigation'
import { splitLocalePrefix } from '@/i18n/routing'
import { getPostViewUrl, getUserUrl } from '@/utils/common/route'

/**
 * 用于跳转到登录页并自动带上 redirect_back 参数
 * 用法：const toLogin = useToLogin(); <Button onClick={toLogin}>去登录</Button>
 */
export const authPath = '/auth'
export const loginPath = `${authPath}/login`
export const registerPath = `${authPath}/register`
export const resetPasswordPath = `${authPath}/reset-password`

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function isSafeInternalPath(path: string): boolean {
  // 拦截协议相对地址、反斜杠绕过及所有 ASCII 控制字符（包括 WHATWG URL 解析会静默剥离的 \t / \r / \n）
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\') || hasAsciiControlChar(path))
    return false
  try {
    return new URL(path, 'http://localhost').origin === 'http://localhost'
  }
  catch {
    return false
  }
}

/**
 * 登录 / 注册后回到的地址（查询参数 redirect_back）：不带语言前缀的站内路径，跳转时由导航按当前语言补上前缀。
 * 万一带了前缀（/en/p/x）先去掉，避免跳到 /en/en/p/x
 */
export function readRedirectBack(searchParams: Pick<URLSearchParams, 'get'>): string {
  const value = (searchParams.get('redirect_back') || '/').trim()
  if (!isSafeInternalPath(value))
    return '/'
  const stripped = splitLocalePrefix(value).pathname
  // 剥离语言前缀后再次校验，防止 /en//evil.com 或 /en/\evil.com 变为协议相对跳转
  if (!isSafeInternalPath(stripped))
    return '/'
  return stripped
}

export function useToLogin() {
  const router = useRouter()
  const pathname = usePathname()
  return () => {
    router.push(`${loginPath}?redirect_back=${encodeURIComponent(pathname)}`)
  }
}

export function useToUserProfile() {
  const router = useRouter()
  return (username: string) => {
    router.push(getUserUrl({ username }))
  }
}

// 后台的「查看」：私密文章只在后台可见，打开后台预览；公开文章打开前台文章页
export function useToPost() {
  const router = useRouter()
  return ({ post }: { post: Post }) => {
    router.push(getPostViewUrl(post))
  }
}

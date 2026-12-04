/**
 * 浏览器端判断「要不要请求 /user/me」。
 *
 * 页面外壳对所有人一致，服务端不再读登录 Cookie、不再查当前用户，登录状态由浏览器自己取。
 * 登录凭据（token / refresh_token）是 HttpOnly 的，脚本读不到，所以后端在所有登录、注册、OIDC、
 * Passkey 及令牌续期路径通过 ctxutils.Set2Tokens 另写一个不含凭据的非 HttpOnly 标记 Cookie `logged_in`
 * （与刷新令牌同时到期，登出时由 ctxutils.Clear2Tokens 清掉）：
 *   - 有非空 `logged_in` 标记：可能已登录，请求 /user/me
 *   - 没有标记：判定为访客，直接跳过 /user/me，确保新访客、隐私窗口与搜索引擎爬虫首屏零 401 请求
 */

export const LOGGED_IN_COOKIE = 'logged_in'

export function hasLoggedInCookie(cookie: string): boolean {
  return cookie.split(';').some((part) => {
    const trimmed = part.trim()
    if (!trimmed.startsWith(`${LOGGED_IN_COOKIE}=`))
      return false
    return trimmed.slice(LOGGED_IN_COOKIE.length + 1).trim().length > 0
  })
}

/** 是否需要请求 /user/me；cookie 由调用方传入，便于单测 */
export function shouldFetchLoginUser(cookie: string): boolean {
  return hasLoggedInCookie(cookie)
}

/** 当前浏览器是否需要请求 /user/me（仅在浏览器里调用） */
export function needsLoginUserFetch(): boolean {
  if (typeof document === 'undefined')
    return false
  return shouldFetchLoginUser(document.cookie)
}

/**
 * 同步浏览器端登录标记：确认后端返回未登录（如会话已失效/被吊销）时清掉可能残留的 `logged_in` 标记，
 * 避免后续页面继续发出无意义的 /user/me 401 请求
 */
export function rememberLoginState(loggedIn: boolean) {
  if (loggedIn || typeof document === 'undefined')
    return
  if (hasLoggedInCookie(document.cookie)) {
    const secure = typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; secure' : ''
    document.cookie = `${LOGGED_IN_COOKIE}=; path=/; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT; samesite=lax${secure}`
  }
}

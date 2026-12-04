import { beforeEach, describe, expect, it } from 'vitest'
import { hasLoggedInCookie, needsLoginUserFetch, rememberLoginState, shouldFetchLoginUser } from './session-hint'

function clearCookies() {
  for (const part of document.cookie.split(';')) {
    const name = part.split('=')[0]?.trim()
    if (name)
      document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`
  }
}

beforeEach(() => {
  clearCookies()
})

describe('session hint', () => {
  it('detects the logged_in marker cookie by exact name and non-empty value', () => {
    expect(hasLoggedInCookie('logged_in=1')).toBe(true)
    expect(hasLoggedInCookie('a=b; logged_in=1; c=d')).toBe(true)
    expect(hasLoggedInCookie('')).toBe(false)
    expect(hasLoggedInCookie('logged_in=')).toBe(false)
    expect(hasLoggedInCookie('not_logged_in=1; logged_inx=1')).toBe(false)
  })

  it('fetches /user/me strictly when the logged_in marker cookie is present', () => {
    expect(shouldFetchLoginUser('logged_in=1')).toBe(true)
    expect(shouldFetchLoginUser('')).toBe(false)
    expect(shouldFetchLoginUser('theme=dark')).toBe(false)
  })

  it('skips /user/me for fresh anonymous visitors and bots without cookies', () => {
    expect(needsLoginUserFetch()).toBe(false)
    // 其他标签页 / 第三方登录跳转回来后后端写了标记：照常请求
    document.cookie = 'logged_in=1; path=/'
    expect(needsLoginUserFetch()).toBe(true)
  })

  it('drops a stale marker when the backend says the visitor is anonymous', () => {
    document.cookie = 'logged_in=1; path=/'
    rememberLoginState(false)
    expect(hasLoggedInCookie(document.cookie)).toBe(false)
    expect(needsLoginUserFetch()).toBe(false)
  })
})

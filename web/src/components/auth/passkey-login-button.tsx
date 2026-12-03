'use client'

import type { User } from '@/models/user'
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  WebAuthnAbortService,
} from '@simplewebauthn/browser'
import { KeyRoundIcon, Loader2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { beginPasskeyLogin, finishPasskeyLogin } from '@/api/passkey'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/contexts/auth-context'
import { useErrorMessageT } from '@/hooks/use-translations'

function isUserCancelledWebAuthn(err: unknown): boolean {
  if (!err || typeof err !== 'object')
    return false
  const name = 'name' in err ? String((err as { name?: unknown }).name) : ''
  return name === 'NotAllowedError' || name === 'AbortError'
}

function isSecurityWebAuthnError(err: unknown): boolean {
  if (!err || typeof err !== 'object')
    return false
  const name = 'name' in err ? String((err as { name?: unknown }).name) : ''
  return name === 'SecurityError'
}

function isPasskeySupportedInBrowser(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && browserSupportsWebAuthn()
}

/**
 * 一键通行密钥（Passkey）免密登录按钮，同时支持浏览器 Conditional UI（输入框自动填充 Passkey）。
 * - 首屏默认渲染按钮避免支持 WebAuthn 的主流浏览器出现 CLS 布局抖动，不支持时水合后隐藏；
 * - 组件卸载时主动取消挂起的 Conditional UI 请求；手动点击时阻塞晚返回的自动填充避免静默打断弹窗。
 */
export function PasskeyLoginButton({
  onSuccess,
  rememberMe = false,
  enableAutofill = true,
}: {
  onSuccess?: (user: User) => void
  rememberMe?: boolean
  enableAutofill?: boolean
}) {
  const t = useTranslations('Login')
  const errorMessageT = useErrorMessageT()
  const { setUser } = useAuth()
  const [supported, setSupported] = useState(true)
  const [loading, setLoading] = useState(false)

  const onSuccessRef = useRef(onSuccess)
  onSuccessRef.current = onSuccess
  const rememberMeRef = useRef(rememberMe)
  rememberMeRef.current = rememberMe
  const tRef = useRef(t)
  tRef.current = t
  const manualStartedRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      WebAuthnAbortService.cancelCeremony()
    }
  }, [])

  useEffect(() => {
    const ok = isPasskeySupportedInBrowser()
    setSupported(ok)
    if (!ok || !enableAutofill)
      return

    let cancelled = false
    void (async () => {
      try {
        const canAutofill = await browserSupportsWebAuthnAutofill()
        if (!canAutofill || cancelled || manualStartedRef.current)
          return
        const beginRes = await beginPasskeyLogin()
        if (cancelled || manualStartedRef.current)
          return
        const { sessionKey, options } = beginRes.data
        const assertion = await startAuthentication({ optionsJSON: options, useBrowserAutofill: true })
        if (cancelled || manualStartedRef.current)
          return
        const finishRes = await finishPasskeyLogin(sessionKey, assertion, rememberMeRef.current)
        if (cancelled)
          return
        const loggedUser = finishRes.data.user
        toast.success(`${tRef.current('login_success')} ${loggedUser.nickname || loggedUser.username}`)
        setUser(loggedUser)
        onSuccessRef.current?.(loggedUser)
      }
      catch {
        // 自动填充被用户忽略、取消或被手动按钮打断时静默处理
      }
    })()

    return () => {
      cancelled = true
      WebAuthnAbortService.cancelCeremony()
    }
  }, [enableAutofill, setUser])

  if (!supported)
    return null

  const handleClick = async () => {
    manualStartedRef.current = true
    setLoading(true)
    try {
      const beginRes = await beginPasskeyLogin()
      if (!mountedRef.current)
        return
      const { sessionKey, options } = beginRes.data
      const assertion = await startAuthentication({ optionsJSON: options })
      if (!mountedRef.current)
        return
      const finishRes = await finishPasskeyLogin(sessionKey, assertion, rememberMeRef.current)
      if (!mountedRef.current)
        return
      const loggedUser = finishRes.data.user
      toast.success(`${t('login_success')} ${loggedUser.nickname || loggedUser.username}`)
      setUser(loggedUser)
      onSuccess?.(loggedUser)
    }
    catch (err) {
      if (mountedRef.current && !isUserCancelledWebAuthn(err)) {
        if (isSecurityWebAuthnError(err)) {
          toast.error(t('passkey_security_error'))
        }
        else {
          const msg = errorMessageT(err)
          toast.error(msg ? `${t('passkey_login_failed')}: ${msg}` : t('passkey_login_failed'))
        }
      }
    }
    finally {
      manualStartedRef.current = false
      if (mountedRef.current)
        setLoading(false)
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      className="w-full gap-2"
      disabled={loading}
      onClick={() => void handleClick()}
    >
      {loading ? <Loader2Icon className="size-4 animate-spin" /> : <KeyRoundIcon className="size-4" />}
      {t('login_with_passkey')}
    </Button>
  )
}

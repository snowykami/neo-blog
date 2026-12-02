'use client'

import type { AbstractIntlMessages } from 'next-intl'
import { NextIntlClientProvider } from 'next-intl'
import { useEffect, useState } from 'react'
import { ErrorBoundaryPage } from '@/components/common/error-boundary-page'
import { isConsolePath, routing, splitLocalePrefix } from '@/i18n/routing'
import { DEFAULT_LOCALE, getFallbackChain, LOCALES, mergeLocaleMessages, resolveLocale } from '@/locales/registry'
import './globals.css'

// 根布局本身出错时使用，此时没有 NextIntlClientProvider，按需加载对应文案：
// 前台按地址里的语言（不带前缀就是默认语言），后台地址不带语言，按浏览器语言
function detectLocale(): string {
  const { locale, pathname } = splitLocalePrefix(window.location.pathname)
  if (locale)
    return locale
  if (!isConsolePath(pathname))
    return routing.defaultLocale
  for (const tag of navigator.languages ?? [navigator.language]) {
    const locale = resolveLocale(tag)
    if (locale)
      return locale
  }
  return DEFAULT_LOCALE
}

// 按回退链加载各语言的文案文件再合并，地区变体只含与上一级不同的 key
async function loadMessages(locale: string): Promise<AbstractIntlMessages> {
  const chain = await Promise.all(getFallbackChain(locale).map(code =>
    import(`@/locales/${LOCALES[code].file}.json`).then(mod => mod.default as AbstractIntlMessages),
  ))
  return mergeLocaleMessages(chain)
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const [intl, setIntl] = useState<{ locale: string, messages: AbstractIntlMessages } | null>(null)
  const [fallbackMode, setFallbackMode] = useState(false)

  useEffect(() => {
    let active = true
    const locale = detectLocale()
    loadMessages(locale)
      .then((messages) => {
        if (active)
          setIntl({ locale, messages })
      })
      .catch(() =>
        import('@/locales/en.json')
          .then((mod) => {
            if (active)
              setIntl({ locale: 'en', messages: mod.default as AbstractIntlMessages })
          })
          .catch(() => {
            // 断网或发版后 chunk 404 时语言包同样可能加载失败，回退至零动态依赖的内联兜底界面
            if (active)
              setFallbackMode(true)
          }),
      )
    return () => {
      active = false
    }
  }, [])

  return (
    <html lang={intl?.locale || 'en'} className="h-full">
      <body className="h-full">
        {intl
          ? (
              <NextIntlClientProvider locale={intl.locale} messages={intl.messages}>
                <ErrorBoundaryPage error={error} reset={reset} />
              </NextIntlClientProvider>
            )
          : fallbackMode
            ? (
                <div style={{ display: 'flex', minHeight: '100vh', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '16px', padding: '24px', fontFamily: 'system-ui, sans-serif', textAlign: 'center' }}>
                  <h1 style={{ fontSize: '20px', fontWeight: 600, margin: 0 }}>Something went wrong / 页面加载异常</h1>
                  <p style={{ fontSize: '14px', opacity: 0.72, margin: 0 }}>Please refresh the page to retry. / 请刷新页面重试。</p>
                  <div style={{ display: 'flex', gap: '12px' }}>
                    <button type="button" onClick={() => reset()} style={{ padding: '8px 16px', borderRadius: '8px', border: '1px solid #ccc', cursor: 'pointer', background: 'transparent' }}>
                      Retry / 重试
                    </button>
                    <button type="button" onClick={() => window.location.reload()} style={{ padding: '8px 16px', borderRadius: '8px', border: 'none', cursor: 'pointer', background: '#111', color: '#fff' }}>
                      Reload / 刷新
                    </button>
                  </div>
                </div>
              )
            : null}
      </body>
    </html>
  )
}

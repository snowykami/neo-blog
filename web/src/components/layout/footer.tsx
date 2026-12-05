'use client'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { getVisitorRegion } from '@/api/misc'
import { LocaleSwitcher } from '@/components/layout/locale-switcher'
import { useSiteInfo } from '@/contexts/site-info-context'
import { Link } from '@/i18n/navigation'
import { hasLeadingCopyrightSymbol, sanitizeInlineHtml } from '@/lib/sanitize-inline-html'
import { mainPath } from '@/utils/common/route'

// 手机上链接上下各加 8px 内边距（行内的「Neo Blog」改为行内块，内边距才算进排版），热区到 36px，不易点偏（桌面端不变）
const footerLinkClass = 'rounded-sm underline decoration-dashed underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:inline-block max-sm:py-2'
const footerInlineHtmlClass = '[&_a]:rounded-sm [&_a]:underline [&_a]:decoration-dashed [&_a]:underline-offset-4 [&_a]:hover:text-primary [&_a]:focus-visible:outline-none [&_a]:focus-visible:ring-2 [&_a]:focus-visible:ring-ring [&_a]:max-sm:inline-block [&_a]:max-sm:py-2'
const DEFAULT_ICP_URL = 'https://beian.miit.gov.cn/'

const subscribeNever = () => () => {}
const currentYear = () => new Date().getFullYear()
// 服务端渲染不取当前日期（页面对所有人、任何时候都一致）：年份在浏览器里补上，水合阶段先不显示
const serverYear = () => null

export default function Footer() {
  const { siteInfo } = useSiteInfo()
  const year = useSyncExternalStore(subscribeNever, currentYear, serverYear)
  const routeT = useTranslations('Route')
  const icpNumber = siteInfo?.footer?.icp?.number?.trim() ?? ''
  const icpUrl = siteInfo?.footer?.icp?.url?.trim() || DEFAULT_ICP_URL
  const icpOnlyCnMainland = Boolean(siteInfo?.footer?.icp?.onlyCnMainland)
  // 方案 B2：仅大陆展示开启时，SSR 与首帧不输出备案号以保持整站静态缓存；客户端挂载后按 IP 归属地判定再渲染
  const [isCnMainland, setIsCnMainland] = useState(false)

  useEffect(() => {
    if (!icpNumber || !icpOnlyCnMainland)
      return
    let active = true
    void getVisitorRegion().then((region) => {
      if (active)
        setIsCnMainland(region.isChinaMainland)
    })
    return () => {
      active = false
    }
  }, [icpNumber, icpOnlyCnMainland])

  const rawCustomCopyright = siteInfo?.footer?.copyright?.trim() ?? ''
  const customCopyrightHtml = useMemo(
    () => (rawCustomCopyright ? sanitizeInlineHtml(rawCustomCopyright) : ''),
    [rawCustomCopyright],
  )
  const customCopyrightHasSymbol = useMemo(
    () => (rawCustomCopyright ? hasLeadingCopyrightSymbol(rawCustomCopyright) : false),
    [rawCustomCopyright],
  )
  const poweredByEnabled = siteInfo?.footer?.poweredBy?.enabled !== false
  const rawCustomPoweredBy = siteInfo?.footer?.poweredBy?.text?.trim() ?? ''
  const customPoweredByHtml = useMemo(
    () => (poweredByEnabled && rawCustomPoweredBy ? sanitizeInlineHtml(rawCustomPoweredBy) : ''),
    [poweredByEnabled, rawCustomPoweredBy],
  )
  const rawFooterText = siteInfo?.footer?.text?.trim() ?? ''
  const footerTextHtml = useMemo(
    () => (rawFooterText ? sanitizeInlineHtml(rawFooterText) : ''),
    [rawFooterText],
  )

  if (!siteInfo)
    return null
  const footerLinks = (siteInfo.footer?.links ?? []).filter(link => link.text && link.href)
  const showIcp = Boolean(icpNumber) && (!icpOnlyCnMainland || isCnMainland)
  return (
    <footer className="mx-auto w-full max-w-[var(--page-w)] px-4 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-10">
      {/* 虚线分隔，与正文区隔开 */}
      <div className="mx-auto mb-8 w-full max-w-2xl border-t border-dashed border-foreground/10" />
      {/* 各段之间用间距分隔，不再用「·」拼接 */}
      <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          {customCopyrightHtml
            ? (
                <span className={footerInlineHtmlClass}>
                  {!customCopyrightHasSymbol && (
                    <>
                      ©
                      {' '}
                      {year !== null && `${year} `}
                    </>
                  )}
                  {/* 已通过 sanitizeInlineHtml 严格白名单净化 */}
                  <span dangerouslySetInnerHTML={{ __html: customCopyrightHtml }} />
                </span>
              )
            : (
                <span>
                  ©
                  {' '}
                  {year !== null && `${year} `}
                  {siteInfo?.metadata?.name}
                </span>
              )}
          {poweredByEnabled && (
            customPoweredByHtml
              ? (
                  /* 已通过 sanitizeInlineHtml 严格白名单净化 */
                  <span className={footerInlineHtmlClass} dangerouslySetInnerHTML={{ __html: customPoweredByHtml }} />
                )
              : (
                  <span>
                    Powered by
                    {' '}
                    <Link href="https://github.com/snowykami/neo-blog" target="_blank" rel="noopener noreferrer" className={footerLinkClass}>Neo Blog</Link>
                  </span>
                )
          )}
          {footerTextHtml && (
            /* 已通过 sanitizeInlineHtml 严格白名单净化 */
            <span className={footerInlineHtmlClass} dangerouslySetInnerHTML={{ __html: footerTextHtml }} />
          )}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          {showIcp && (
            <Link
              href={icpUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={footerLinkClass}
            >
              {icpNumber}
            </Link>
          )}
          {footerLinks.map((link, index) => {
            const external = /^https?:\/\//.test(link.href)
            return (
              <Link
                key={`link-${index}`}
                href={link.href}
                target={external ? '_blank' : undefined}
                rel={external ? 'noopener noreferrer' : undefined}
                className={footerLinkClass}
              >
                {link.text}
              </Link>
            )
          })}
          {/* RSS 是接口不是页面，预取只会白白让服务端生成一遍订阅内容 */}
          <Link href={mainPath.feed} prefetch={false} className={footerLinkClass}>RSS</Link>
          <Link href={mainPath.privacy} className={footerLinkClass}>{routeT('privacy_policy')}</Link>
          <LocaleSwitcher className={footerLinkClass} />
        </div>
      </div>
    </footer>
  )
}

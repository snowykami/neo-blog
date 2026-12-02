/* eslint-disable next/no-img-element -- satori 只认原生 img，不能换成 next/image */
import type { ReactElement } from 'react'

/*
 * 文章分享图的排版（供 p/[id]/share-image 路由使用）：
 * - 竖版海报卡片（4:5），外层为柔和主题浅底 + 顶部微光，内层为圆角纯白卡片
 * - 按是否有封面图分为两套布局：
 *   1. 有封面：顶部 full-bleed 封面图（左上角悬浮站点胶囊）+ 中间标题摘要 + 底部作者与二维码栏
 *   2. 无封面：顶部站点栏 + 居中舒展的杂志书摘区（主色竖条标题 + 浅底引用摘要块）+ 底部作者与二维码栏，避免中段大片死白
 * - 只依赖 satori 支持的样式子集，颜色统一用十六进制或 rgba，不用 oklch / CSS 变量
 * - 装饰图形使用纯 CSS / SVG，避免依赖子集字体中可能缺失的特殊符号
 */

export const SHARE_CARD_SIZE = { width: 1080, height: 1350 }

// 与 web/src/app/styles/*.css 中的 --hue 保持一致，用于给分享图取一点站点主题色
const SCHEME_HUES: Record<string, number> = {
  blue: 250,
  green: 150,
  orange: 50,
  pink: 350,
  red: 25,
  rose: 10,
  violet: 290,
  yellow: 85,
}

const TEXT_COLOR = '#111827'
const SECONDARY_TEXT = '#4b5563'
const MUTED_COLOR = '#6b7280'
const SUBTLE_BORDER = '#eceff4'
const CARD_BG = '#ffffff'
const FOOTER_BG = '#fafbfd'

export interface ShareCardData {
  siteName: string
  siteHost: string
  colorScheme?: string
  title: string
  description: string
  category?: string
  labels: string[]
  author: string
  date: string
  // 已转成 Satori 兼容 data URL 的封面、站点图标与作者头像，抓取或转码失败时为 null
  cover: string | null
  logo: string | null
  avatar: string | null
  // 已转成 data URL 的二维码（指向文章绝对地址），生成失败时为 null
  qr: string | null
  // 二维码下的一句提示，由调用方按语言传入
  scanText: string
}

export function ShareCard({
  siteName,
  siteHost,
  colorScheme,
  title,
  description,
  category,
  labels,
  author,
  date,
  cover,
  logo,
  avatar,
  qr,
  scanText,
}: ShareCardData): ReactElement {
  const accent = accentColor(colorScheme)
  const canvasBg = mixWithWhite(accent, 0.06)
  const softAccentBg = mixWithWhite(accent, 0.045)
  const cardBorder = withAlpha(accent, 0.14)
  const siteInitial = firstGrapheme(siteName)
  const authorInitial = firstGrapheme(author || siteName)
  const metaLine = [author, date].filter(Boolean).join(' · ')

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        padding: 44,
        backgroundColor: canvasBg,
        backgroundImage: `radial-gradient(circle at 14% 0%, ${withAlpha(accent, 0.16)} 0%, rgba(255, 255, 255, 0) 52%), radial-gradient(circle at 92% 100%, ${withAlpha(accent, 0.1)} 0%, rgba(255, 255, 255, 0) 48%)`,
        color: TEXT_COLOR,
        fontFamily: 'Noto Sans SC',
        fontWeight: 500,
      }}
    >
      {/* 主卡片容器 */}
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: CARD_BG,
          borderRadius: 36,
          border: `1.5px solid ${cardBorder}`,
          boxShadow: '0 24px 60px -24px rgba(15, 23, 42, 0.12), 0 4px 16px rgba(15, 23, 42, 0.04)',
          overflow: 'hidden',
        }}
      >
        {cover
          ? (
              /* ---------- 有封面布局：顶部大图 + 悬浮站点胶囊 ---------- */
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                <div style={{ display: 'flex', position: 'relative', width: '100%', height: 472, flexShrink: 0, overflow: 'hidden', backgroundColor: softAccentBg }}>
                  <img src={cover} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  {/* 顶部轻暗角与站点胶囊，确保浅色/深色封面上站点名都清晰可读 */}
                  <div
                    style={{
                      display: 'flex',
                      position: 'absolute',
                      top: 32,
                      left: 36,
                      alignItems: 'center',
                      gap: 14,
                      padding: '10px 22px 10px 12px',
                      borderRadius: 999,
                      backgroundColor: 'rgba(255, 255, 255, 0.92)',
                      boxShadow: '0 6px 20px rgba(15, 23, 42, 0.12)',
                    }}
                  >
                    <SiteBadge logo={logo} initial={siteInitial} accent={accent} size={38} radius={10} />
                    <div style={{ display: 'flex', fontSize: 24, color: TEXT_COLOR }}>{siteName}</div>
                  </div>
                  {category && (
                    <div
                      style={{
                        display: 'flex',
                        position: 'absolute',
                        top: 36,
                        right: 36,
                        padding: '10px 22px',
                        borderRadius: 999,
                        fontSize: 22,
                        color: '#ffffff',
                        backgroundColor: withAlpha(accent, 0.9),
                        boxShadow: '0 6px 18px rgba(15, 23, 42, 0.14)',
                      }}
                    >
                      {category}
                    </div>
                  )}
                </div>

                {/* 正文区：标题 + 标签 + 摘要垂直舒展居中 */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    flex: 1,
                    minHeight: 0,
                    padding: '40px 56px 36px',
                  }}
                >
                  {labels.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 24 }}>
                      {labels.map(label => (
                        <div
                          key={label}
                          style={{
                            display: 'flex',
                            padding: '6px 18px',
                            borderRadius: 999,
                            fontSize: 22,
                            color: accent,
                            backgroundColor: withAlpha(accent, 0.1),
                          }}
                        >
                          {`# ${label}`}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 标题：左侧主色竖条，与站内文章页风格一致 */}
                  <div style={{ display: 'flex', alignItems: 'stretch', gap: 22 }}>
                    <div style={{ display: 'flex', width: 8, borderRadius: 999, backgroundColor: accent, marginTop: 10, marginBottom: 10, flexShrink: 0 }} />
                    <div
                      style={{
                        display: 'flex',
                        flex: 1,
                        fontSize: 52,
                        lineHeight: 1.32,
                        letterSpacing: -0.5,
                        color: TEXT_COLOR,
                      }}
                    >
                      {title}
                    </div>
                  </div>

                  {description && (
                    <div
                      style={{
                        display: 'flex',
                        marginTop: 26,
                        fontSize: 27,
                        lineHeight: 1.62,
                        color: SECONDARY_TEXT,
                      }}
                    >
                      {description}
                    </div>
                  )}
                </div>
              </div>
            )
          : (
              /* ---------- 无封面布局：杂志书摘卡片，垂直居中舒展，消除空洞 ---------- */
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                {/* 顶部强调细线 */}
                <div
                  style={{
                    display: 'flex',
                    width: '100%',
                    height: 8,
                    backgroundImage: `linear-gradient(90deg, ${accent} 0%, ${withAlpha(accent, 0.35)} 100%)`,
                    flexShrink: 0,
                  }}
                />

                {/* 顶栏：左侧站点图标 + 站点名，右侧分类或日期胶囊 */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '44px 56px 32px',
                    borderBottom: `1.5px solid ${SUBTLE_BORDER}`,
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
                    <SiteBadge logo={logo} initial={siteInitial} accent={accent} size={52} radius={14} />
                    <div style={{ display: 'flex', fontSize: 30, letterSpacing: 0.3, color: TEXT_COLOR }}>{siteName}</div>
                  </div>
                  {(category || date) && (
                    <div
                      style={{
                        display: 'flex',
                        padding: '8px 20px',
                        borderRadius: 999,
                        fontSize: 22,
                        color: category ? accent : MUTED_COLOR,
                        backgroundColor: category ? withAlpha(accent, 0.1) : '#f3f4f6',
                      }}
                    >
                      {category || date}
                    </div>
                  )}
                </div>

                {/* 中间核心内容区：flex: 1 居中舒展，主标题 + 浅底书摘摘要框 */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    flex: 1,
                    minHeight: 0,
                    padding: '44px 56px',
                  }}
                >
                  {labels.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 30 }}>
                      {labels.map(label => (
                        <div
                          key={label}
                          style={{
                            display: 'flex',
                            padding: '8px 20px',
                            borderRadius: 999,
                            fontSize: 23,
                            color: accent,
                            backgroundColor: withAlpha(accent, 0.1),
                          }}
                        >
                          {`# ${label}`}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 标题：左侧主色竖条 */}
                  <div style={{ display: 'flex', alignItems: 'stretch', gap: 24 }}>
                    <div style={{ display: 'flex', width: 9, borderRadius: 999, backgroundColor: accent, marginTop: 12, marginBottom: 12, flexShrink: 0 }} />
                    <div
                      style={{
                        display: 'flex',
                        flex: 1,
                        fontSize: 62,
                        lineHeight: 1.34,
                        letterSpacing: -0.6,
                        color: TEXT_COLOR,
                      }}
                    >
                      {title}
                    </div>
                  </div>

                  {/* 书摘式摘要卡：浅主题底 + SVG 引号，让无封面卡片丰满有呼吸感 */}
                  {description && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 16,
                        marginTop: 42,
                        padding: '32px 36px',
                        borderRadius: 24,
                        backgroundColor: softAccentBg,
                        border: `1.5px solid ${withAlpha(accent, 0.1)}`,
                      }}
                    >
                      <svg width="34" height="24" viewBox="0 0 34 24" fill="none">
                        <path
                          d="M14.2 24H0.8V14.4C0.8 10.2 1.8 6.8 3.8 4.2C5.8 1.6 8.8 0.2 12.8 0V5.4C10.8 5.8 9.4 6.7 8.5 8.1C7.6 9.5 7.2 11.1 7.2 13H14.2V24ZM33.2 24H19.8V14.4C19.8 10.2 20.8 6.8 22.8 4.2C24.8 1.6 27.8 0.2 31.8 0V5.4C29.8 5.8 28.4 6.7 27.5 8.1C26.6 9.5 26.2 11.1 26.2 13H33.2V24Z"
                          fill={withAlpha(accent, 0.32)}
                        />
                      </svg>
                      <div
                        style={{
                          display: 'flex',
                          fontSize: 30,
                          lineHeight: 1.68,
                          color: SECONDARY_TEXT,
                        }}
                      >
                        {description}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

        {/* 底栏：柔和灰底 + 左侧作者头像与信息，右侧白框二维码 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '32px 56px',
            backgroundColor: FOOTER_BG,
            borderTop: `1.5px solid ${SUBTLE_BORDER}`,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 20, flex: 1, minWidth: 0, paddingRight: 32 }}>
            <AuthorBadge avatar={avatar} initial={authorInitial} accent={accent} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              {metaLine && <div style={{ display: 'flex', fontSize: 27, color: TEXT_COLOR }}>{metaLine}</div>}
              {siteHost && <div style={{ display: 'flex', fontSize: 24, color: MUTED_COLOR }}>{siteHost}</div>}
            </div>
          </div>

          {qr && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              <div
                style={{
                  display: 'flex',
                  padding: 10,
                  borderRadius: 18,
                  backgroundColor: '#ffffff',
                  border: `1.5px solid ${SUBTLE_BORDER}`,
                }}
              >
                <img src={qr} width={132} height={132} style={{ borderRadius: 8 }} />
              </div>
              <div style={{ display: 'flex', fontSize: 20, color: MUTED_COLOR }}>{scanText}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function SiteBadge({ logo, initial, accent, size, radius }: { logo: string | null, initial: string, accent: string, size: number, radius: number }) {
  if (logo) {
    return (
      <img
        src={logo}
        width={size}
        height={size}
        style={{ borderRadius: radius, objectFit: 'cover', flexShrink: 0 }}
      />
    )
  }
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        borderRadius: radius,
        backgroundImage: `linear-gradient(135deg, ${accent} 0%, ${withAlpha(accent, 0.72)} 100%)`,
        color: '#ffffff',
        fontSize: Math.round(size * 0.5),
        flexShrink: 0,
      }}
    >
      {initial}
    </div>
  )
}

function AuthorBadge({ avatar, initial, accent }: { avatar: string | null, initial: string, accent: string }) {
  if (avatar) {
    return (
      <img
        src={avatar}
        width={58}
        height={58}
        style={{
          borderRadius: 999,
          objectFit: 'cover',
          border: `2px solid ${withAlpha(accent, 0.2)}`,
          flexShrink: 0,
        }}
      />
    )
  }
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 58,
        height: 58,
        borderRadius: 999,
        backgroundColor: withAlpha(accent, 0.12),
        color: accent,
        fontSize: 26,
        flexShrink: 0,
      }}
    >
      {initial}
    </div>
  )
}

function firstGrapheme(text: string): string {
  const trimmed = text.trim()
  if (!trimmed)
    return 'B'
  return Array.from(trimmed)[0]?.toUpperCase() || 'B'
}

/** 主题名 → 强调色：色相取自 app/styles 里的 --hue，固定较高的饱和度和适中的明度，白底上依然清晰 */
function accentColor(scheme?: string) {
  const hue = SCHEME_HUES[scheme ?? ''] ?? SCHEME_HUES.blue
  return hslToHex(hue, 62, 48)
}

function hslToHex(h: number, s: number, l: number) {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const channel = (n: number) => {
    const k = (n + h / 30) % 12
    const value = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(value * 255).toString(16).padStart(2, '0')
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

// satori 对 8 位十六进制支持不稳定，半透明统一写成 rgba
function withAlpha(hex: string, alpha: number) {
  const value = Number.parseInt(hex.slice(1), 16)
  const r = (value >> 16) & 0xFF
  const g = (value >> 8) & 0xFF
  const b = value & 0xFF
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

// 与纯白按比例混合，得到柔和稳定的不透明浅底色
function mixWithWhite(hex: string, ratio: number) {
  const value = Number.parseInt(hex.slice(1), 16)
  const r = Math.round(((value >> 16) & 0xFF) * ratio + 255 * (1 - ratio))
  const g = Math.round(((value >> 8) & 0xFF) * ratio + 255 * (1 - ratio))
  const b = Math.round((value & 0xFF) * ratio + 255 * (1 - ratio))
  return `rgb(${r}, ${g}, ${b})`
}

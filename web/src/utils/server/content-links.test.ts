import * as cheerio from 'cheerio'
import { describe, expect, it } from 'vitest'
import { extractReferenceLinksFromRoot } from './content-links'

describe('extractReferenceLinksFromRoot', () => {
  it('跳过站内相对路径、页内锚点、代码块内链接与非 http(s) 协议，仅提取外部参考链接', () => {
    const $ = cheerio.load(`
      <article>
        <p><a href="/p/38">/p/38</a></p>
        <p><a href="/page/about">关于</a></p>
        <p><a href="/links">友链</a></p>
        <p><a href="#section-1">跳转</a></p>
        <p><a href="javascript:alert(1)">bad</a></p>
        <pre><code><a href="https://ignored.example.com">code link</a></code></pre>
        <p><a href="https://opentelemetry.io/docs/specs/semconv/gen-ai/">这里</a></p>
        <p><a href="https://opentelemetry.io/docs/specs/semconv/gen-ai">GenAI Semantic Conventions</a></p>
        <p><a href="https://github.com/TencentBlueKing/bk-monitor">腾讯蓝鲸监控</a></p>
      </article>
    `)

    const links = extractReferenceLinksFromRoot($)
    expect(links).toEqual([
      {
        href: 'https://opentelemetry.io/docs/specs/semconv/gen-ai/',
        label: 'GenAI Semantic Conventions',
        hostDisplay: 'opentelemetry.io/docs/specs/semconv/gen-ai',
        external: true,
      },
      {
        href: 'https://github.com/TencentBlueKing/bk-monitor',
        label: '腾讯蓝鲸监控',
        hostDisplay: 'github.com/TencentBlueKing/bk-monitor',
        external: true,
      },
    ])
  })
})

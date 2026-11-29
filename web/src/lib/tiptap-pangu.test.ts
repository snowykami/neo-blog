import { Editor } from '@tiptap/react'
import { describe, expect, it } from 'vitest'
import { serializePropsAttr } from '@/components/content-components/props'
import { createContentExtensions } from './tiptap-extensions'
import {
  buildPanguTransaction,
  formatComponentBlockProps,
  formatEditorPangu,
  formatPanguRichText,
  formatPanguText,
} from './tiptap-pangu'

function createTestEditor(content = '<p></p>') {
  return new Editor({
    extensions: createContentExtensions({
      upload: async () => '',
      placeholder: () => '',
      getSlashItems: () => [],
    }),
    content,
  })
}

describe('tiptap-pangu', () => {
  describe('formatPanguText 纯文本盘古之白', () => {
    it('在汉字与半角英文/数字之间插入单个半角空格，且对已有空格保持幂等', () => {
      expect(formatPanguText('在LeanCloud上，数据存储是围绕AVObject进行的。'))
        .toBe('在 LeanCloud 上，数据存储是围绕 AVObject 进行的。')
      expect(formatPanguText('今天发布了Next.js 16和React 19正式版，监听8080端口返回200状态'))
        .toBe('今天发布了 Next.js 16 和 React 19 正式版，监听 8080 端口返回 200 状态')
      expect(formatPanguText('支持C++、clang++、Notepad++和C#开发.NET应用'))
        .toBe('支持 C++、clang++、Notepad++ 和 C# 开发 .NET 应用')

      const once = formatPanguText('中文English混排123测试')
      expect(once).toBe('中文 English 混排 123 测试')
      expect(formatPanguText(once)).toBe(once)
      expect(formatPanguText('已有 空格 不重复')).toBe('已有 空格 不重复')
    })

    it('放过常见中文日期/时间/量词/单位（含千分位与区间）以及单字母高频词，避免过度格式化', () => {
      expect(formatPanguText('2026年11月29日19时30分05秒发布了新版本，涵盖2020年-2026年共90年代回顾'))
        .toBe('2026年11月29日19时30分05秒发布了新版本，涵盖2020年-2026年共90年代回顾')
      expect(formatPanguText('第1章第2节共15页，耗时3-5天或1,000毫秒，花费10,000元（约100块），年满18岁'))
        .toBe('第1章第2节共15页，耗时3-5天或1,000毫秒，花费10,000元（约100块），年满18岁')
      expect(formatPanguText('成功率99.9%以上，室温25℃左右（最高36°C正常）'))
        .toBe('成功率99.9%以上，室温25℃左右（最高36°C正常）')
      expect(formatPanguText('平时逛B站看视频，插上U盘备份到C盘，穿上T恤看A股，聚餐实行AA制'))
        .toBe('平时逛B站看视频，插上U盘备份到C盘，穿上T恤看A股，聚餐实行AA制')

      // 非单字母前缀与技术标识符（如 GitHub站、Vue3、UTF-8、404页面）仍正常插入空格
      expect(formatPanguText('访问GitHub站点，用Vue3与UTF-8重构404页面'))
        .toBe('访问 GitHub 站点，用 Vue3 与 UTF-8 重构 404 页面')
    })

    it('保护裸 URL、邮箱与文件路径内部不被拆开，并在超长异常串下保持线性耗时', () => {
      expect(formatPanguText('请访问https://blog.sfkm.me/api/v1/mcp?tab=1#top查看文档'))
        .toBe('请访问 https://blog.sfkm.me/api/v1/mcp?tab=1#top 查看文档')
      expect(formatPanguText('反馈请发至support@sfkm.me邮箱'))
        .toBe('反馈请发至 support@sfkm.me 邮箱')
      expect(formatPanguText('配置文件位于/etc/nginx/nginx.conf路径下'))
        .toBe('配置文件位于/etc/nginx/nginx.conf 路径下')

      // 先做短串预热以消除共享 CI Runner 首次 V8 JIT 编译抖动
      formatPanguRichText('预热[Link](/docs)与https://example.com测试')

      const start = performance.now()
      formatPanguText(`${'a'.repeat(40000)}!`)
      formatPanguText(`a@${'b-'.repeat(20000)}!`)
      formatPanguText(`/${'a'.repeat(20000)}!`)
      formatPanguRichText('!['.repeat(40))
      formatPanguRichText('['.repeat(20000))
      formatPanguRichText('[a]('.repeat(10000))
      formatPanguRichText(`${'['.repeat(6000)}中文English${'](/u)'.repeat(6000)}`)
      expect(performance.now() - start).toBeLessThan(1000)
    })
  })

  describe('formatPanguRichText 富文本组件字符串格式化', () => {
    it('保护代码块（含引用内围栏与跨行 pre）、行内代码、跨行公式、复杂 Markdown 链接目标与双金额符号', () => {
      const src = [
        '请先阅读[Docs](/docs/v2指南)与[Angle](</docs/v2指南>)、[`a[0]`说明](/docs/v2指南)、[![图标](/assets/v2(1)架构.png)](/docs/v2指南)，区间[0, 1)详见[API](/api)说明。',
        '检查<strong>English</strong>配置与<span data-annotation="预写式日志">WAL</span>机制，价格从$10涨到$20购买Vue3课程。',
        '升级到版本1',
        '- 2026年正式发布',
        '',
        '第一段正常`中文English123`代码段测试，转义\\`反引号后路径`C:\\`与`保持English123`不变',
        '',
        '第二段孤立`反引号段一English混排，以及未闭合![x](<尖括号',
        '',
        '第三段正常`pnpm dev`与中文React19测试，<p>第一段中文</p><p>English第二段</p>',
        '执行`pnpm build`命令，满足公式$a_1 + b_2 = c$以及：',
        '$$',
        'x_1 + 中文English = 0',
        '$$',
        '<pre><code>',
        'const raw = "跨行pre内中文English123不改"',
        '</code></pre>',
        '> ```ts',
        '> const tip = "引用代码块内中文English混排123保持原样"',
        '> ```',
      ].join('\n')

      const formatted = formatPanguRichText(src)
      expect(formatted).toBe([
        '请先阅读 [Docs](/docs/v2指南) 与 [Angle](</docs/v2指南>)、[`a[0]`说明](/docs/v2指南)、[![图标](/assets/v2(1)架构.png)](/docs/v2指南)，区间[0, 1)详见 [API](/api) 说明。',
        '检查 <strong>English</strong> 配置与 <span data-annotation="预写式日志">WAL</span> 机制，价格从 $10 涨到 $20 购买 Vue3 课程。',
        '升级到版本 1',
        '- 2026年正式发布',
        '',
        '第一段正常`中文English123`代码段测试，转义\\`反引号后路径`C:\\`与`保持English123`不变',
        '',
        '第二段孤立`反引号段一 English 混排，以及未闭合![x](<尖括号',
        '',
        '第三段正常`pnpm dev`与中文 React19 测试，<p>第一段中文</p><p>English 第二段</p>',
        '执行`pnpm build`命令，满足公式$a_1 + b_2 = c$以及：',
        '$$',
        'x_1 + 中文English = 0',
        '$$',
        '<pre><code>',
        'const raw = "跨行pre内中文English123不改"',
        '</code></pre>',
        '> ```ts',
        '> const tip = "引用代码块内中文English混排123保持原样"',
        '> ```',
      ].join('\n'))
    })
  })

  describe('proseMirror 文档树遍历、跨 Mark 边界与撤销支持', () => {
    it('处理跨 bold / link / annotation 边界，且空格优先落在未带 link 的普通文本侧', () => {
      const editor = createTestEditor(
        '<p>中文<strong>English</strong>中文，以及中文<a href="https://example.com">htmlLimitedBots</a>中文，术语<span data-annotation="说明">PKCE</span>校验</p>',
      )
      try {
        expect(formatEditorPangu(editor)).toBe(true)
        const html = editor.getHTML()
        expect(html).toContain('中文 <strong>English</strong> 中文')
        expect(html).toContain('中文 <a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com">htmlLimitedBots</a> 中文')
        expect(html).toContain('术语 <span data-annotation="说明">PKCE</span> 校验')

        // 再次执行无实质变化，不产生空 Transaction
        expect(buildPanguTransaction(editor.state)).toBeNull()
        expect(formatEditorPangu(editor)).toBe(false)

        // 单步 Ctrl+Z 完整撤销回初始文档
        expect(editor.commands.undo()).toBe(true)
        expect(editor.getHTML()).toContain('中文<strong>English</strong>中文')
        expect(editor.getHTML()).toContain('>htmlLimitedBots</a>中文')
      }
      finally {
        editor.destroy()
      }
    })

    it('严格跳过 codeBlock、code mark、inlineMath、blockMath 与 inlineIcon', () => {
      const initial = [
        '<p>调用<code>useState</code>钩子，公式<span data-type="inline-math" data-latex="x_1"></span>后接文字，图标<span data-icon="rocket"></span>发射</p>',
        '<pre><code class="language-ts">const msg = "代码块中文English不改"</code></pre>',
        '<div data-type="block-math" data-latex="E=mc^2"></div>',
      ].join('')
      const editor = createTestEditor(initial)
      try {
        expect(buildPanguTransaction(editor.state)).toBeNull()
        expect(formatEditorPangu(editor)).toBe(false)
      }
      finally {
        editor.destroy()
      }
    })

    it('格式化 componentBlock 自然语言与富文本字段（含 badges），严格跳过 codeTabs / githubRepo / neteaseSong 等代码与标识字段', () => {
      expect(formatComponentBlockProps('codeTabs', {
        tabs: [{ label: '方式A', language: 'bash', code: 'echo 中文English123' }],
      }, 1)).toEqual({
        tabs: [{ label: '方式A', language: 'bash', code: 'echo 中文English123' }],
      })

      expect(formatComponentBlockProps('githubRepo', { repo: 'snowykami/neo-blog' }, 1))
        .toEqual({ repo: 'snowykami/neo-blog' })

      expect(formatComponentBlockProps('badges', {
        items: [{ text: '基于React19构建', variant: 'default' }],
      }, 1)).toEqual({
        items: [{ text: '基于 React19 构建', variant: 'default' }],
      })

      const calloutProps = serializePropsAttr({
        type: 'tip',
        title: '升级Next.js提示',
        content: '备份`data.db`并阅读[Docs](/docs/v2指南)以支持React19特性',
      })
      const codeTabsProps = serializePropsAttr({
        tabs: [{ label: 'Bash', language: 'bash', code: 'echo 中文English不改' }],
      })
      const editor = createTestEditor(
        `<div data-component="callout" data-props='${calloutProps}' data-version="1"></div>`
        + `<div data-component="codeTabs" data-props='${codeTabsProps}' data-version="1"></div>`,
      )
      try {
        expect(formatEditorPangu(editor)).toBe(true)
        const calloutNode = editor.state.doc.child(0)
        expect(calloutNode.attrs.props).toEqual({
          type: 'tip',
          title: '升级 Next.js 提示',
          content: '备份`data.db`并阅读 [Docs](/docs/v2指南) 以支持 React19 特性',
        })
        const codeTabsNode = editor.state.doc.child(1)
        expect(codeTabsNode.attrs.props).toEqual({
          tabs: [{ label: 'Bash', language: 'bash', code: 'echo 中文English不改' }],
        })

        // 单步撤销同时还原自定义组件 props
        expect(editor.commands.undo()).toBe(true)
        expect(editor.state.doc.child(0).attrs.props.title).toBe('升级Next.js提示')
      }
      finally {
        editor.destroy()
      }
    })
  })
})

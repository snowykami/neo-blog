# 正文与侧栏自定义组件说明

本目录用于管理文章正文与侧栏中可插入的自定义组件及其共享渲染能力。

## 1. 富文本渲染与盘古之白（`RichTextContent`）

承担多句自然语言或正文段落的组件（`callout`、`alert`、`card`、`collapsible`、`textTabs`）统一通过 [rich-text-content.tsx](./rich-text-content.tsx) 渲染内容区：

- **Markdown 与平台行内格式**：基于 `marked` + `isomorphic-dompurify` 解析并做白名单 XSS 净化，支持常见 Markdown（链接、粗体、斜体、行内代码、代码块、列表、引用）及博客平台行内格式（`<span data-annotation="...">`、`<mark>`、`<span data-icon="...">` 等）。
- **盘古之白兼容（`pangu-autospace`）**：
  - 博客正文的盘古之白通过 [globals.css](../../app/globals.css) 中的纯 CSS `text-autospace: normal` 实现（不改动实际文本内容）。
  - `RichTextContent` 根节点默认自带 `neo-rich-text pangu-autospace` 类名，确保组件无论渲染在文章正文内，还是侧边栏、编辑器属性弹窗预览等独立上下文中，中英文/数字混排均自动保留间距。
  - 代码（`pre` / `code` / `kbd` / `samp`）与数学公式（`.katex`）会按全局 `.pangu-autospace` 规则保持 `no-autospace`；链接（`a`）与行内注释（`[data-annotation]`）无左右内间距，正常参与自动留白。

## 2. 包体隔离与清单同步

- **读写路径解耦**：`*.content.ts`（含 `zod` schema、`fallback`、`ai` 说明）仅供后台编辑器与写路径使用；展示视图通过 `dynamic(() => import(...))` 按需拆包，严禁反向导入 `*.content.ts` 或 `zod`。
- **代码生成**：新增组件或修改 `*.content.ts` 后，在 `web/` 下运行 `pnpm run gen:content` 同步注册清单（涉及 AI 组件时同步更新 `internal/mcpserver/ai-components.json`）。

import { SparklesIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { parseInlineMarkdown, renderInlineMarkdown } from '@/utils/common/inline-markdown'

/**
 * AI 摘要卡片（纯 Server Component，0 KB 客户端 JS）：
 * - 首帧直接完整渲染摘要文本，立即可读且不拖慢 LCP；
 * - 卡片表面由纯 CSS GPU 合成层单次掠过柔和流光（见 app/styles/prose.css），无 JS 定时器与重排
 */
export function AISummary({ text, label, textId, className }: { text: string, label: string, textId?: string, className?: string }) {
  const nodes = parseInlineMarkdown(text)

  return (
    <div className={cn('ai-summary-card relative overflow-hidden rounded-xl border border-primary/15 bg-primary/5 p-4', className)}>
      <div className="mb-2 flex items-center gap-1.5 text-sm font-medium text-primary">
        <SparklesIcon className="ai-summary-sparkle size-4 shrink-0" aria-hidden />
        {label}
      </div>
      <p id={textId} className="pangu-autospace leading-relaxed text-foreground/85">
        {renderInlineMarkdown(nodes)}
      </p>
    </div>
  )
}

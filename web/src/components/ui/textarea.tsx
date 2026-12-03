import * as React from 'react'

import { cn } from '@/lib/utils'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'border-(--control-line) bg-card placeholder:text-muted-foreground hover:border-(--control-line-hover) focus-visible:border-primary focus-visible:ring-ring/35 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/35 aria-invalid:border-destructive aria-invalid:ring-2 flex field-sizing-content min-h-16 w-full min-w-0 rounded-md border px-3 py-2 text-base shadow-[0_1px_2px_0_var(--control-shadow)] transition-[color,border-color,box-shadow] outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }

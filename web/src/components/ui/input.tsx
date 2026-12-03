import * as React from 'react'

import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground border-(--control-line) bg-card flex h-9 w-full min-w-0 rounded-md border px-3 py-1 text-base shadow-[0_1px_2px_0_var(--control-shadow)] transition-[color,border-color,box-shadow] outline-none hover:border-(--control-line-hover) file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        'focus-visible:border-primary focus-visible:ring-ring/35 focus-visible:ring-2',
        'aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/35 aria-invalid:border-destructive aria-invalid:ring-2',
        className,
      )}
      {...props}
    />
  )
}

export { Input }

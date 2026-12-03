import type { VariantProps } from 'class-variance-authority'
import { Slot } from '@radix-ui/react-slot'
import { cva } from 'class-variance-authority'
import * as React from 'react'

import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium cursor-pointer select-none transition-[color,background-color,border-color,box-shadow,opacity,transform,--tw-gradient-from] duration-150 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*=\'size-\'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive',
  {
    variants: {
      variant: {
        default:
          'kumo-btn-emphasis kumo-btn-primary border border-(--kumo-btn-ring) bg-(--kumo-btn-bg) bg-linear-to-b from-(--kumo-btn-grad-start) to-(--kumo-btn-grad-end) bg-origin-border text-primary-foreground dark:text-white shadow-[inset_0_1px_0_0_var(--kumo-btn-bg),0_1px_2px_0_var(--control-shadow)] hover:from-(--kumo-btn-bg) active:from-(--kumo-btn-grad-end) active:shadow-[inset_0_1px_1px_0_oklch(0%_0_0/0.14)]',
        destructive:
          'kumo-btn-emphasis kumo-btn-destructive border border-(--kumo-btn-ring) bg-(--kumo-btn-bg) bg-linear-to-b from-(--kumo-btn-grad-start) to-(--kumo-btn-grad-end) bg-origin-border text-white shadow-[inset_0_1px_0_0_var(--kumo-btn-bg),0_1px_2px_0_var(--control-shadow)] hover:from-(--kumo-btn-bg) active:from-(--kumo-btn-grad-end) active:shadow-[inset_0_1px_1px_0_oklch(0%_0_0/0.16)] focus-visible:ring-destructive/35',
        outline:
          'border border-(--control-line) bg-card text-foreground shadow-[0_1px_2px_0_var(--control-shadow)] hover:border-(--control-line-hover) hover:bg-muted/70 active:bg-muted data-[state=open]:border-(--control-line-hover) data-[state=open]:bg-muted/60 dark:hover:bg-accent/70',
        secondary:
          'border border-(--secondary-border) bg-secondary text-secondary-foreground shadow-[inset_0_1px_0_0_oklch(100%_0_0/0.35),0_1px_2px_0_var(--control-shadow)] hover:bg-(--secondary-hover) active:bg-(--secondary-active) dark:shadow-[inset_0_1px_0_0_oklch(100%_0_0/0.06),0_1px_2px_0_var(--control-shadow)]',
        ghost:
          'shadow-none hover:bg-accent hover:text-accent-foreground active:bg-accent/80 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground dark:hover:bg-accent/60',
        link: 'text-primary shadow-none underline-offset-4 hover:underline',
      },
      size: {
        'default': 'h-9 px-3.5 py-2 has-[>svg]:px-3',
        'sm': 'h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5',
        'lg': 'h-10 rounded-md gap-2 px-5 has-[>svg]:px-4',
        'icon': 'size-9',
        'icon-sm': 'size-8',
        'icon-lg': 'size-10',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'>
  & VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot : 'button'

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }

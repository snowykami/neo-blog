'use client'

import { useTranslations } from 'next-intl'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { closeRandomPostDialog, setRandomPostDialogOpen, useRandomPostDialogOpen } from '@/contexts/random-post-dialog'
import { RandomSlotMachine } from './random-slot-machine'

/**
 * 全局「随机漫游 · 三槽老虎机」居中弹层：
 * 复用 shadcn Dialog，不占灵动岛位置、不离开当前页面
 */
export function RandomPostDialog() {
  const t = useTranslations('Random')
  const open = useRandomPostDialogOpen()

  return (
    <Dialog open={open} onOpenChange={setRandomPostDialogOpen}>
      <DialogContent
        showCloseButton={false}
        className="w-[min(52rem,calc(100vw-1.5rem))] max-w-none! gap-0 overflow-hidden rounded-2xl p-0"
      >
        <DialogTitle className="sr-only">{t('slot_heading')}</DialogTitle>
        <DialogDescription className="sr-only">{t('title')}</DialogDescription>
        {open && (
          <RandomSlotMachine
            variant="dialog"
            onClose={closeRandomPostDialog}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

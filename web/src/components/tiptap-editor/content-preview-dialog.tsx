'use client'

import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { useOperationT } from '@/hooks/use-translations'

/**
 * 通用 iframe 草稿预览弹窗（文章与页面编辑器共享）：
 * 打开前先执行 onBeforePreview 保存草稿，完成后再挂载 iframe，避免预览到保存前的旧内容
 */
export function ContentPreviewDialog({
  src,
  open,
  onOpenChange,
  onBeforePreview,
}: {
  src: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onBeforePreview: () => Promise<unknown> | void
}) {
  const operationT = useOperationT()
  const [ready, setReady] = useState(false)
  const beforeRef = useRef(onBeforePreview)
  beforeRef.current = onBeforePreview

  useEffect(() => {
    if (!open)
      return
    let cancelled = false
    Promise.resolve(beforeRef.current()).finally(() => {
      if (!cancelled)
        setReady(true)
    })
    return () => {
      cancelled = true
      setReady(false)
    }
  }, [open])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[90vh] w-[90vw] !max-w-none overflow-hidden rounded-2xl border-0 p-0">
        <DialogTitle className="sr-only">{operationT('preview')}</DialogTitle>
        {ready
          ? <iframe src={src} title={operationT('preview')} className="size-full" />
          : <Skeleton className="size-full rounded-2xl" />}
      </DialogContent>
    </Dialog>
  )
}

import type { PageModel } from '@/models/page'
import { ContentPreviewDialog } from '@/components/tiptap-editor/content-preview-dialog'
import { getPagePreviewUrl } from '@/utils/common/route'

export function PagePreviewDialog({
  page,
  open,
  onOpenChange,
  onBeforePreview,
}: {
  page: PageModel
  open: boolean
  onOpenChange: (open: boolean) => void
  onBeforePreview: () => Promise<unknown> | void
}) {
  return (
    <ContentPreviewDialog
      src={getPagePreviewUrl(page)}
      open={open}
      onOpenChange={onOpenChange}
      onBeforePreview={onBeforePreview}
    />
  )
}

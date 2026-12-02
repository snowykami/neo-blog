import type { Post } from '@/models/post'
import { ContentPreviewDialog } from '@/components/tiptap-editor/content-preview-dialog'
import { getPostPreviewUrl } from '@/utils/common/route'

export function PostPreviewDialog({
  post,
  open,
  onOpenChange,
  onBeforePreview,
}: {
  post: Post
  open: boolean
  onOpenChange: (open: boolean) => void
  onBeforePreview: () => Promise<unknown> | void
}) {
  return (
    <ContentPreviewDialog
      src={getPostPreviewUrl(post)}
      open={open}
      onOpenChange={onOpenChange}
      onBeforePreview={onBeforePreview}
    />
  )
}

'use client'

import type { Editor } from '@tiptap/react'
import type { SaveState } from '@/hooks/use-content-editor'
import {
  ArrowLeftIcon,
  CopyIcon,
  EllipsisIcon,
  EyeIcon,
  FileXIcon,
  FocusIcon,
  FullscreenIcon,
  HistoryIcon,
  LanguagesIcon,
  LockIcon,
  MinimizeIcon,
  MoonIcon,
  SendIcon,
  Settings2Icon,
  SpaceIcon,
  SunIcon,
  Undo2Icon,
} from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import { useTheme } from 'next-themes'
import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { useOperationT } from '@/hooks/use-translations'
import { Link } from '@/i18n/navigation'
import { cn } from '@/lib/utils'
import { formatShortcut } from './editor-commands'
import { EditorTooltip } from './editor-toolbar-button'
import { SaveStatusPill } from './save-status-pill'
import { useEditorStats } from './use-editor-stats'

export interface PublishSummaryItem {
  label: string
  value: React.ReactNode
}

export interface EditorAppBarProps {
  backHref: string
  backLabel: string
  // 点返回时先保存再跳转（不传则按普通链接跳转）
  onBack?: (event: React.MouseEvent<HTMLAnchorElement>) => void
  // 点返回后正在等待保存：返回按钮显示加载中
  backPending?: boolean
  crumbRoot: string
  title: string
  isPrivate: boolean
  isUnpublished?: boolean
  hasUnpublishedChanges: boolean
  editor: Editor
  saveState: SaveState
  saveError: string | null
  lastSavedAt: Date | null
  readOnly: boolean
  // 编辑器内的 AI 写作进行中（正文锁定）：此时发布按钮不可用
  aiBusy?: boolean
  canSave: boolean
  publishing: boolean
  publishTitle: string
  publishSummary: PublishSummaryItem[]
  isFullScreen: boolean
  focusMode: boolean
  onSave: () => void
  onPublish: () => Promise<boolean>
  onPreview: () => void
  onOpenSettings: () => void
  onToggleFocusMode: () => void
  onToggleFullScreen: () => void
  onCopyHtml: () => void
  onFormatPangu: () => void
  autoFormatPanguOnSave: boolean
  onToggleAutoFormatPangu: (checked: boolean) => void
  // 版本：放弃本次修改 / 放弃未发布的修改 / 版本历史
  canRevertSession: boolean
  canDiscardUnpublished: boolean
  onRevertSession: () => void
  onDiscardUnpublished: () => void
  onOpenHistory: () => void
  onOpenTranslations: () => void
  settingsLabel: string
  className?: string
}

/**
 * 隔离顶栏字数显示叶子组件，避免打字防抖更新触发顶栏与发布弹窗重渲染
 */
function EditorAppBarWords({ editor }: { editor: Editor }) {
  const t = useTranslations('Console.editor')
  const format = useFormatter()
  const { words } = useEditorStats(editor)

  return (
    <span className="hidden px-1.5 text-[12.5px] whitespace-nowrap text-muted-foreground tabular-nums md:inline">
      {t('words', { count: format.number(words) })}
    </span>
  )
}

/**
 * 顶部应用栏（吸顶）：返回 | 面包屑与状态 | 保存状态、字数 | 预览、设置、更多、发布
 */
export function EditorAppBar(props: EditorAppBarProps) {
  const {
    backHref,
    backLabel,
    onBack,
    backPending = false,
    crumbRoot,
    title,
    isPrivate,
    isUnpublished = false,
    hasUnpublishedChanges,
    editor,
    saveState,
    saveError,
    lastSavedAt,
    readOnly,
    aiBusy,
    canSave,
    publishing,
    isFullScreen,
    focusMode,
    onSave,
    onPreview,
    onOpenSettings,
    onToggleFocusMode,
    onToggleFullScreen,
    onCopyHtml,
    onFormatPangu,
    autoFormatPanguOnSave,
    onToggleAutoFormatPangu,
    canRevertSession,
    canDiscardUnpublished,
    onRevertSession,
    onDiscardUnpublished,
    onOpenHistory,
    onOpenTranslations,
    settingsLabel,
    className,
  } = props
  const t = useTranslations('Console.editor')
  const postEditT = useTranslations('Console.post_edit')
  const operationT = useOperationT()
  const { resolvedTheme, setTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const restoreEditorFocusRef = React.useRef(false)

  const statusText = isUnpublished
    ? t('status_draft')
    : hasUnpublishedChanges
      ? t('status_unpublished_changes')
      : t('status_published')
  const fullStatusLabel = isPrivate ? `${statusText} · ${t('status_private')}` : statusText
  const statusToneClass = isUnpublished
    ? 'bg-amber-500/12 text-amber-700 dark:text-amber-400'
    : hasUnpublishedChanges
      ? 'bg-muted text-muted-foreground'
      : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
  const statusDotClass = isUnpublished
    ? 'bg-amber-500'
    : hasUnpublishedChanges
      ? 'bg-muted-foreground'
      : 'bg-emerald-500'

  return (
    <header
      className={cn(
        'sticky top-0 z-30 flex h-13 shrink-0 items-center gap-0.5 bg-background/80 px-2 backdrop-blur-md backdrop-saturate-150 md:h-14 md:gap-1.5 md:px-4',
        className,
      )}
    >
      <EditorTooltip label={backLabel}>
        <Button asChild variant="ghost" size="icon" className="size-9 text-foreground/75">
          <Link href={backHref} aria-label={backLabel} aria-busy={backPending || undefined} aria-disabled={backPending || undefined} onClick={onBack}>
            {backPending ? <Spinner className="size-[18px]" /> : <ArrowLeftIcon className="size-[18px]" />}
          </Link>
        </Button>
      </EditorTooltip>

      <nav aria-label={t('breadcrumb')} className="flex min-w-0 items-center gap-2 text-sm">
        <span aria-hidden="true" className="h-4 w-1 shrink-0 rounded-full bg-primary" />
        <span className="hidden shrink-0 text-muted-foreground md:inline">{crumbRoot}</span>
        <span className="hidden shrink-0 text-foreground/30 md:inline">/</span>
        <span className="min-w-0 truncate font-semibold text-foreground/90" title={title}>{title}</span>
        {/* 移动端保留紧凑状态点徽标，点击可查看完整发布/私密状态 */}
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={fullStatusLabel}
              title={fullStatusLabel}
              className={cn(
                'inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-1.5 font-medium transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:hidden',
                statusToneClass,
              )}
            >
              <span aria-hidden="true" className={cn('size-2 rounded-full', statusDotClass)} />
              {isPrivate && <LockIcon className="size-3" aria-hidden="true" />}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={6} className="w-auto rounded-lg px-2.5 py-1.5 text-xs font-medium">
            {fullStatusLabel}
          </PopoverContent>
        </Popover>
        <Badge
          variant="secondary"
          className={cn(
            'hidden h-[22px] shrink-0 rounded-full px-2 font-medium md:inline-flex',
            statusToneClass,
          )}
        >
          {isPrivate && <LockIcon className="size-3" />}
          {fullStatusLabel}
        </Badge>
      </nav>

      <span className="min-w-2 flex-1" />

      <SaveStatusPill state={saveState} lastSavedAt={lastSavedAt} error={saveError} readOnly={readOnly} onSave={onSave} />
      <EditorAppBarWords editor={editor} />
      <span aria-hidden="true" className="mx-1 hidden h-[18px] w-px bg-border md:block" />

      <EditorTooltip label={t('preview_tip')} shortcut="mod+shift+p">
        <Button variant="ghost" size="sm" className="h-9 gap-1.5 px-2.5 text-foreground/75 md:px-3" aria-label={operationT('preview')} onClick={onPreview}>
          <EyeIcon className="size-[18px]" />
          <span className="hidden md:inline">{operationT('preview')}</span>
        </Button>
      </EditorTooltip>
      <EditorTooltip label={settingsLabel}>
        <Button variant="ghost" size="sm" className="h-9 gap-1.5 px-2.5 text-foreground/75 md:px-3" aria-haspopup="dialog" aria-label={settingsLabel} onClick={onOpenSettings}>
          <Settings2Icon className="size-[18px]" />
          <span className="hidden md:inline">{operationT('setting')}</span>
        </Button>
      </EditorTooltip>

      <DropdownMenu modal={false}>
        <EditorTooltip label={operationT('more')}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-9 text-foreground/75" aria-label={operationT('more')}>
              <EllipsisIcon className="size-[18px]" />
            </Button>
          </DropdownMenuTrigger>
        </EditorTooltip>
        <DropdownMenuContent
          align="end"
          className="min-w-56 rounded-xl p-1"
          onCloseAutoFocus={(event) => {
            if (restoreEditorFocusRef.current) {
              restoreEditorFocusRef.current = false
              event.preventDefault()
              if (!editor.isDestroyed)
                editor.commands.focus()
            }
          }}
        >
          <DropdownMenuItem onSelect={onToggleFocusMode} className={cn(focusMode && 'text-primary')}>
            <FocusIcon />
            <span className="flex-1">
              {t('focus_mode')}
              <span className="ml-1.5 text-xs text-muted-foreground">{t('focus_mode_hint')}</span>
            </span>
            <DropdownMenuShortcut className="tracking-normal">{formatShortcut('mod+shift+.')}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onToggleFullScreen}>
            {isFullScreen ? <MinimizeIcon /> : <FullscreenIcon />}
            {isFullScreen ? postEditT('fullscreen_exit') : postEditT('fullscreen_enter')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setTheme(isDark ? 'light' : 'dark')}>
            {isDark ? <SunIcon /> : <MoonIcon />}
            {isDark ? t('theme_light') : t('theme_dark')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onOpenHistory}>
            <HistoryIcon />
            {t('revision.title')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onOpenTranslations}>
            <LanguagesIcon />
            {t('translation.title')}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!canRevertSession} onSelect={onRevertSession}>
            <Undo2Icon />
            {t('revision.revert_session')}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!canDiscardUnpublished} onSelect={onDiscardUnpublished}>
            <FileXIcon />
            {t('revision.discard_unpublished')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={readOnly || !!aiBusy}
            onSelect={() => {
              restoreEditorFocusRef.current = true
              onFormatPangu()
            }}
          >
            <SpaceIcon />
            {t('pangu_format')}
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem
            checked={autoFormatPanguOnSave}
            onCheckedChange={checked => onToggleAutoFormatPangu(Boolean(checked))}
            onSelect={e => e.preventDefault()}
          >
            {t('pangu_auto_on_save')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onCopyHtml}>
            <CopyIcon />
            {t('copy_html')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <PublishPopover {...props} disabled={!canSave || publishing || readOnly || !!aiBusy} />
    </header>
  )
}

function PublishPopover({
  publishTitle,
  publishSummary,
  publishing,
  disabled,
  onPublish,
  onOpenSettings,
}: EditorAppBarProps & { disabled: boolean }) {
  const t = useTranslations('Console.editor')
  const postEditT = useTranslations('Console.post_edit')
  const operationT = useOperationT()
  const [open, setOpen] = React.useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" className="ml-0.5 h-9 gap-1.5 px-3" disabled={disabled} aria-haspopup="dialog" aria-label={operationT('publish')}>
          <SendIcon className="size-4" />
          <span className="hidden sm:inline">{publishing ? postEditT('publishing') : operationT('publish')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="grid w-[300px] max-w-[calc(100vw-1rem)] gap-3 rounded-xl p-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground/80">
          <span aria-hidden="true" className="h-4 w-1 rounded-full bg-primary" />
          {publishTitle}
        </div>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1.5 text-[13px]">
          {publishSummary.map(item => (
            <React.Fragment key={item.label}>
              <dt className="text-muted-foreground">{item.label}</dt>
              <dd className="m-0 min-w-0 truncate text-foreground/90">{item.value}</dd>
            </React.Fragment>
          ))}
        </dl>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setOpen(false)
              onOpenSettings()
            }}
          >
            <Settings2Icon />
            {t('publish_adjust')}
          </Button>
          <span className="flex-1" />
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            onClick={async () => {
              if (await onPublish())
                setOpen(false)
            }}
          >
            {publishing ? postEditT('publishing') : t('publish_confirm')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

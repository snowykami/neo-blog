'use client'

import type { AssetPickerProps } from './asset-picker'
import { FolderOpenIcon, XIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { SafeImage } from '@/components/common/safe-image'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { AssetPicker } from './asset-picker'
import { getCachedAssetName, rememberAssetName, resolveAssetFilename } from './utils'

export type AssetFieldProps = Omit<React.ComponentProps<'input'>, 'value' | 'onChange' | 'type' | 'accept' | 'multiple'> & {
  value?: string | null
  onChange: (value: string) => void
  /** 默认 image/*，图片类型会显示预览 */
  accept?: string
  /**
   * inline：小缩略图 + 地址输入 + 按钮，适合设置表单；
   * cover：上方大图预览（默认 16:9），适合封面、背景图
   */
  variant?: 'inline' | 'cover'
  /** 是否显示预览，默认图片类型显示 */
  preview?: boolean
  previewClassName?: string
  /** 预览为空时的提示 */
  emptyText?: string
  /** 是否显示清除按钮，默认 true */
  clearable?: boolean
  /** 额外按钮（例如裁剪），显示在选择按钮之后 */
  actions?: React.ReactNode
  pickerProps?: Omit<AssetPickerProps, 'children' | 'onSelect' | 'accept' | 'multiple'>
}

/**
 * 文件地址字段：可手动粘贴地址，也可从资产库选择 / 本地上传；可直接展开 react-hook-form 的 field 使用
 */
export function AssetField({
  value,
  onChange,
  accept = 'image/*',
  variant = 'inline',
  preview = true,
  previewClassName,
  emptyText,
  clearable = true,
  actions,
  pickerProps,
  className,
  disabled,
  placeholder,
  ...inputProps
}: AssetFieldProps) {
  const t = useTranslations('AssetPicker')
  const showPreview = preview && accept.split(',').every(token => token.trim().startsWith('image/'))
  const url = value ?? ''
  const [focused, setFocused] = React.useState(false)
  const [resolvedName, setResolvedName] = React.useState<{ url: string, name: string | null }>(() => ({
    url,
    name: getCachedAssetName(url),
  }))

  const syncName = getCachedAssetName(url)
  const displayName = syncName ?? (resolvedName.url === url ? resolvedName.name : null)

  React.useEffect(() => {
    if (!url || getCachedAssetName(url))
      return
    let cancelled = false
    void resolveAssetFilename(url).then((name) => {
      if (!cancelled)
        setResolvedName({ url, name })
    })
    return () => {
      cancelled = true
    }
  }, [url])

  const picker = (
    <AssetPicker
      accept={accept}
      onSelect={(assets) => {
        const picked = assets[0]
        if (!picked)
          return
        rememberAssetName(picked.url, picked.name)
        setResolvedName({ url: picked.url, name: picked.name })
        onChange(picked.url)
      }}
      {...pickerProps}
    >
      <Button type="button" variant={variant === 'cover' ? 'secondary' : 'outline'} size={variant === 'cover' ? 'sm' : 'default'} disabled={disabled}>
        <FolderOpenIcon />
        {t('choose')}
      </Button>
    </AssetPicker>
  )
  const clearButton = clearable && !!url && (
    <Button
      type="button"
      variant="ghost"
      size={variant === 'cover' ? 'sm' : 'icon'}
      disabled={disabled}
      aria-label={t('clear')}
      className="text-destructive hover:text-destructive"
      onClick={() => onChange('')}
    >
      <XIcon />
      {variant === 'cover' && t('clear')}
    </Button>
  )
  const showNameOverlay = Boolean(!focused && url && displayName)
  const input = (
    <div
      className="relative min-w-0 flex-1"
      title={showNameOverlay ? `${displayName} (${url})` : inputProps.title}
    >
      <Input
        {...inputProps}
        type="text"
        inputMode="url"
        spellCheck={false}
        placeholder={placeholder ?? t('url_placeholder')}
        disabled={disabled}
        value={url}
        onChange={e => onChange(e.target.value)}
        onFocus={(e) => {
          setFocused(true)
          inputProps.onFocus?.(e)
        }}
        onBlur={(e) => {
          setFocused(false)
          inputProps.onBlur?.(e)
        }}
        className={cn(showNameOverlay && 'text-transparent caret-transparent selection:bg-transparent')}
      />
      {showNameOverlay && (
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-0 flex items-center gap-2 overflow-hidden rounded-md px-3 text-sm',
            disabled && 'opacity-50',
          )}
        >
          <span className="min-w-0 truncate font-medium text-foreground">{displayName}</span>
          <span className="max-w-[45%] shrink-0 truncate font-mono text-xs text-muted-foreground">{url}</span>
        </div>
      )}
    </div>
  )

  if (variant === 'cover') {
    return (
      <div className={cn('grid gap-2', className)}>
        {showPreview && (
          <div
            data-has-value={!!url}
            className={cn('relative grid aspect-video place-items-center overflow-hidden rounded-xl border border-dashed bg-muted/50 text-[13px] text-muted-foreground data-[has-value=true]:border-solid', previewClassName)}
          >
            {url
              ? <SafeImage src={url} alt="" fill quality={60} className="object-cover" sizes="420px" />
              : <span>{emptyText ?? t('preview_empty')}</span>}
          </div>
        )}
        {input}
        <div className="flex flex-wrap gap-1.5">
          {picker}
          {actions}
          {clearButton}
        </div>
      </div>
    )
  }

  return (
    <div className={cn('flex items-center gap-2', className)}>
      {showPreview && (
        <div className={cn('relative size-9 shrink-0 overflow-hidden rounded-md border', previewClassName)}>
          <SafeImage src={url || null} alt="" fill sizes="36px" quality={45} className="object-cover" fallback={<div className="size-full bg-muted" />} />
        </div>
      )}
      {input}
      {clearButton}
      {picker}
      {actions}
    </div>
  )
}

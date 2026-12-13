'use client'

import type { FieldValues, Resolver } from 'react-hook-form'
import type { FieldDescriptor } from './schema-fields'
import type { AnyContentComponentDef } from './types'
import type { PickedAsset } from '@/components/common/asset-picker'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowDownIcon, ArrowUpIcon, FolderOpenIcon, Loader2Icon, PlusIcon, Trash2Icon, UploadIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFieldArray, useForm, useFormContext, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { uploadFile } from '@/api/file'
import { AssetField, AssetPicker } from '@/components/common/asset-picker'
import { matchAccept, rememberAssetName } from '@/components/common/asset-picker/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { DEFAULT_COMPRESS_LEVEL, peekCompressedImage } from '@/utils/client/image-compress'
import { getDefaultProps } from './props'
import { createIssueMessage, describeFields } from './schema-fields'

type Translate = ReturnType<typeof useTranslations<'ContentComponents'>>

interface FieldProps {
  field: FieldDescriptor
  // 表单中的完整路径，列表项为 `tabs.0.label`
  path: string
  component: string
  t: Translate
}

/** 单个字段：文案取 ContentComponents.<组件>.fields / placeholders / descriptions / options */
function SchemaField({ field, path, component, t }: FieldProps) {
  const { control } = useFormContext()
  if (field.kind === 'list')
    return <SchemaListField field={field} path={path} component={component} t={t} />

  const key = (group: string) => `${component}.${group}.${field.name}`
  const label = t(key('fields'))
  const placeholder = t.has(key('placeholders')) ? t(key('placeholders')) : undefined
  const description = t.has(key('descriptions')) ? t(key('descriptions')) : undefined

  return (
    <FormField
      control={control}
      name={path}
      render={({ field: input }) => (
        <FormItem className={cn('grid gap-2', field.kind === 'switch' && 'flex items-center justify-between gap-3')}>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            {field.kind === 'select'
              ? (
                  <Select value={input.value ?? ''} onValueChange={input.onChange}>
                    <SelectTrigger className="w-full" onBlur={input.onBlur}>
                      <SelectValue placeholder={placeholder} />
                    </SelectTrigger>
                    <SelectContent>
                      {field.options.map(option => (
                        <SelectItem key={option} value={option}>
                          {t.has(`${key('options')}.${option}`) ? t(`${key('options')}.${option}`) : option}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )
              : field.kind === 'switch'
                ? <Switch checked={!!input.value} onCheckedChange={input.onChange} onBlur={input.onBlur} />
                : field.kind === 'number'
                  ? (
                      <Input
                        {...input}
                        type="number"
                        inputMode="decimal"
                        min={field.min}
                        max={field.max}
                        // 非整数字段不限制步长，否则浏览器会拦截小数
                        step={field.integer ? 1 : 'any'}
                        placeholder={placeholder}
                        value={Number.isFinite(input.value) && (field.allowZero || input.value !== 0) ? input.value : ''}
                        onChange={e => input.onChange(e.target.value === '' ? 0 : e.target.valueAsNumber)}
                      />
                    )
                  : field.kind === 'image' || field.kind === 'audio'
                    // 资产库选择或直接填写地址；音频不显示预览
                    ? <AssetField value={input.value ?? ''} onChange={input.onChange} accept={field.kind === 'image' ? 'image/*' : 'audio/*'} placeholder={placeholder} />
                    : field.kind === 'text' || field.kind === 'datetime'
                      ? <Input {...input} type={field.kind === 'datetime' ? 'datetime-local' : 'text'} value={input.value ?? ''} placeholder={placeholder} />
                      : (
                          <Textarea
                            {...input}
                            value={input.value ?? ''}
                            placeholder={placeholder}
                            spellCheck={field.kind !== 'code'}
                            className={cn(field.kind === 'code' ? 'min-h-44 font-mono text-[13px] leading-5' : 'min-h-24')}
                          />
                        )}
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

/** 对象数组：逐项编辑，支持添加、删除、调整顺序，以及含图片字段时的批量多图上传 */
const BATCH_UPLOAD_CONCURRENCY = 3

function SchemaListField({ field, path, component, t }: FieldProps & { field: Extract<FieldDescriptor, { kind: 'list' }> }) {
  const { control, formState, getValues, setValue } = useFormContext()
  const { fields, append, remove, move } = useFieldArray({ control, name: path })
  const rootError = formState.errors[path] as { root?: { message?: string }, message?: string } | undefined
  const errorMessage = rootError?.root?.message ?? rootError?.message
  const imageChild = useMemo(() => field.fields.find(child => child.kind === 'image'), [field.fields])
  const batchInputRef = useRef<HTMLInputElement>(null)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const [batchUploading, setBatchUploading] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerMax, setPickerMax] = useState<number>(field.max)

  // 弹窗关闭或组件卸载时中止进行中的批量上传，触发 uploadFile 自动清理孤儿文件并阻止卸载后写表/弹提示
  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort()
      uploadAbortRef.current = null
    }
  }, [])

  const getAvailableCapacity = useCallback(() => {
    if (!imageChild)
      return 0
    const currentItems = (getValues(path) as Record<string, unknown>[] | undefined) ?? []
    const emptyCount = currentItems.filter((item) => {
      const val = item?.[imageChild.name]
      return typeof val !== 'string' || !val.trim()
    }).length
    return emptyCount + Math.max(0, field.max - currentItems.length)
  }, [field.max, getValues, imageChild, path])

  // 将一批图片地址写入列表：重新读取最新表单值，优先填满空槽位，剩余再按上限追加
  const applyImageUrls = useCallback((urls: string[]) => {
    if (!imageChild || urls.length === 0)
      return 0
    const latestItems = (getValues(path) as Record<string, unknown>[] | undefined) ?? []
    const latestEmptySlots: number[] = []
    latestItems.forEach((item, idx) => {
      const val = item?.[imageChild.name]
      if (typeof val !== 'string' || !val.trim())
        latestEmptySlots.push(idx)
    })
    let latestRemainingAppend = Math.max(0, field.max - latestItems.length)
    let slotCursor = 0
    const toAppend: Record<string, unknown>[] = []
    let appliedCount = 0
    for (const url of urls) {
      if (slotCursor < latestEmptySlots.length) {
        const targetIdx = latestEmptySlots[slotCursor++]
        setValue(`${path}.${targetIdx}.${imageChild.name}`, url, { shouldDirty: true, shouldValidate: true })
        appliedCount += 1
      }
      else if (latestRemainingAppend > 0) {
        toAppend.push({ ...field.itemDefault, [imageChild.name]: url })
        latestRemainingAppend -= 1
        appliedCount += 1
      }
    }
    if (toAppend.length > 0)
      append(toAppend)
    return appliedCount
  }, [append, field.itemDefault, field.max, getValues, imageChild, path, setValue])

  const handleOpenAssetPicker = () => {
    const capacity = getAvailableCapacity()
    if (capacity <= 0) {
      toast.warning(t('batch_upload_limit', { max: field.max }))
      return
    }
    setPickerMax(capacity)
    setPickerOpen(true)
  }

  const handlePickAssets = (assets: PickedAsset[]) => {
    for (const asset of assets) {
      if (asset.url && asset.name)
        rememberAssetName(asset.url, asset.name)
    }
    const urls = assets.map(asset => asset.url).filter(Boolean)
    const appliedCount = applyImageUrls(urls)
    if (appliedCount > 0)
      toast.success(t('batch_pick_success', { count: appliedCount }))
  }

  const handleBatchUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!imageChild || selected.length === 0)
      return

    // 客户端过滤非图片文件（避免特权角色在文件选择器切到「所有文件」误传非图片到存储）
    const imageFiles = selected.filter(file => matchAccept({ name: file.name, mimeType: file.type }, 'image/*'))
    const skippedCount = selected.length - imageFiles.length
    if (skippedCount > 0)
      toast.error(t('batch_upload_failed', { count: skippedCount }))
    if (imageFiles.length === 0)
      return

    const maxAllowed = getAvailableCapacity()
    if (maxAllowed <= 0) {
      toast.warning(t('batch_upload_limit', { max: field.max }))
      return
    }

    const filesToUpload = imageFiles.slice(0, maxAllowed)
    if (imageFiles.length > maxAllowed)
      toast.info(t('batch_upload_trimmed', { count: maxAllowed }))

    const controller = new AbortController()
    uploadAbortRef.current = controller
    setBatchUploading(true)
    try {
      // 固定并发池（3 路），避免一次选择 24 张大图同时触发 canvas 压缩与上传造成内存峰值或 I/O 突发
      const results: Array<{ url?: string, failed?: boolean }> = Array.from({ length: filesToUpload.length })
      let nextIndex = 0
      const worker = async () => {
        while (!controller.signal.aborted) {
          const idx = nextIndex++
          if (idx >= filesToUpload.length)
            return
          try {
            const file = filesToUpload[idx]
            const res = await uploadFile({ file, signal: controller.signal })
            const uploadedName = peekCompressedImage(file, DEFAULT_COMPRESS_LEVEL)?.name || file.name
            if (res.data.url && uploadedName)
              rememberAssetName(res.data.url, uploadedName)
            results[idx] = { url: res.data.url }
          }
          catch {
            if (controller.signal.aborted)
              return
            results[idx] = { failed: true }
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(BATCH_UPLOAD_CONCURRENCY, filesToUpload.length) }, () => worker()),
      )
      if (controller.signal.aborted)
        return

      const uploadedUrls: string[] = []
      let failedCount = 0
      for (const result of results) {
        if (result?.url)
          uploadedUrls.push(result.url)
        else if (result?.failed)
          failedCount += 1
      }

      const appliedCount = applyImageUrls(uploadedUrls)
      if (appliedCount > 0)
        toast.success(t('batch_upload_success', { count: appliedCount }))
      if (failedCount > 0)
        toast.error(t('batch_upload_failed', { count: failedCount }))
    }
    finally {
      if (uploadAbortRef.current === controller)
        uploadAbortRef.current = null
      if (!controller.signal.aborted)
        setBatchUploading(false)
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{t(`${component}.fields.${field.name}`)}</span>
        <div className="flex flex-wrap items-center gap-2">
          {imageChild && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={batchUploading}
                onClick={handleOpenAssetPicker}
              >
                <FolderOpenIcon />
                {t('batch_pick_images')}
              </Button>
              <AssetPicker
                open={pickerOpen}
                onOpenChange={setPickerOpen}
                accept="image/*"
                multiple
                max={pickerMax}
                defaultTab="library"
                onSelect={handlePickAssets}
              />
              <input
                ref={batchInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={e => void handleBatchUpload(e)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={batchUploading}
                onClick={() => batchInputRef.current?.click()}
              >
                {batchUploading ? <Loader2Icon className="animate-spin" /> : <UploadIcon />}
                {t('batch_upload_images')}
              </Button>
            </>
          )}
          <Button type="button" variant="outline" size="sm" disabled={batchUploading || fields.length >= field.max} onClick={() => append({ ...field.itemDefault })}>
            <PlusIcon />
            {t('add_item')}
          </Button>
        </div>
      </div>
      {fields.map((item, index) => (
        <div key={item.id} className="grid gap-4 rounded-lg border p-3">
          <div className="flex items-center gap-1">
            <span className="mr-auto text-xs font-medium text-muted-foreground">{t('item_index', { index: index + 1 })}</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('move_up')} disabled={batchUploading || index === 0} onClick={() => move(index, index - 1)}>
              <ArrowUpIcon />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('move_down')} disabled={batchUploading || index === fields.length - 1} onClick={() => move(index, index + 1)}>
              <ArrowDownIcon />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('remove_item')}
              className="text-destructive hover:text-destructive"
              disabled={batchUploading || fields.length <= field.min}
              onClick={() => remove(index)}
            >
              <Trash2Icon />
            </Button>
          </div>
          {field.fields.map(child => (
            <SchemaField key={child.name} field={child} path={`${path}.${index}.${child.name}`} component={component} t={t} />
          ))}
        </div>
      ))}
      {errorMessage && <p className="text-sm text-destructive">{errorMessage}</p>}
    </div>
  )
}

/** 带编辑器扩展的字段列表：渲染自定义动作，并按当前表单值显示 / 隐藏字段 */
function EditorExtensionFields({ def, fields, t }: { def: AnyContentComponentDef, fields: FieldDescriptor[], t: Translate }) {
  const { control, setValue } = useFormContext()
  const values = useWatch({ control }) as Record<string, unknown>
  const { action: Action, isFieldVisible } = def.editor ?? {}
  const setValues = useCallback((next: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(next))
      setValue(name, value, { shouldDirty: true, shouldValidate: true })
  }, [setValue])

  return (
    <>
      {/* 自定义动作按需加载：就地接住挂起，不让整个编辑页退回 loading（见 component-block-view.tsx） */}
      {Action && (
        <Suspense fallback={<Skeleton className="h-9 w-full" />}>
          <Action values={values} setValues={setValues} />
        </Suspense>
      )}
      {fields.filter(field => !isFieldVisible || isFieldVisible(field.name, values)).map(field => (
        <SchemaField key={field.name} field={field} path={field.name} component={def.name} t={t} />
      ))}
    </>
  )
}

export interface ComponentPropsDialogProps {
  def: AnyContentComponentDef
  open: boolean
  onOpenChange: (open: boolean) => void
  // 当前 props；校验失败的旧数据也会作为初始值，由表单提示修正
  value: Record<string, unknown>
  onSubmit: (props: Record<string, unknown>) => void
}

/** 组件属性编辑弹窗：按组件 schema 生成 react-hook-form 表单，提交时按 schema 校验并补齐默认值 */
export function ComponentPropsDialog({ def, open, onOpenChange, value, onSubmit }: ComponentPropsDialogProps) {
  const t = useTranslations('ContentComponents')
  const fields = useMemo(() => describeFields(def.schema), [def])
  const resolver = useMemo(
    () => zodResolver(def.schema, { error: createIssueMessage(t) }) as unknown as Resolver<FieldValues>,
    [def, t],
  )
  // 旧数据缺少后来新增的字段（如音乐卡片的 mode）时补上默认值，避免下拉框等控件显示为空
  const initial = useMemo(() => ({ ...getDefaultProps(def), ...value }), [def, value])
  const form = useForm<FieldValues>({ resolver, defaultValues: initial })

  // 每次打开时以当前 props 重置
  useEffect(() => {
    if (open)
      form.reset(initial)
  }, [open, initial, form])

  const name = t(`${def.name}.name`)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('edit_title', { name })}</DialogTitle>
          <DialogDescription>{t(`${def.name}.description`)}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              // 弹窗渲染在编辑器之外，但 React 事件仍会沿组件树冒泡到节点视图，这里阻止
              event.stopPropagation()
              void form.handleSubmit((data) => {
                onSubmit(data)
                onOpenChange(false)
              })(event)
            }}
          >
            {/* 只有声明了编辑器扩展的组件才订阅表单值变化 */}
            {def.editor
              ? <EditorExtensionFields def={def} fields={fields} t={t} />
              : fields.map(field => (
                  <SchemaField key={field.name} field={field} path={field.name} component={def.name} t={t} />
                ))}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <Button type="submit">{t('save')}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

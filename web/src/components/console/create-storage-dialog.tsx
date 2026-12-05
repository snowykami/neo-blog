import type { SubmitHandler } from 'react-hook-form'
import type { StorageProviderConfig } from '@/models/file'
import { Check, ChevronsUpDown, PlugZap } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { FormProvider, useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { createStorageProvider, testStorageProvider, updateStorageProvider } from '@/api/file'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { useErrorMessageT, useOperationT } from '@/hooks/use-translations'
import { cn } from '@/lib/utils'
import { StorageType } from '@/models/types'
import { providerFormMap } from './storage-forms'

const DEFAULT_STORAGE_PROVIDER: StorageProviderConfig = {
  id: 0,
  name: '',
  type: StorageType.Local,
  isDefault: false,
  baseDir: '',
  s3Region: '',
  s3Bucket: '',
  s3Prefix: '',
  s3AccessKeyId: '',
  s3SecretAccessKey: '',
  s3Endpoint: '',
  s3PathStyle: false,
  s3BaseUrl: '',
  webdavEndpoint: '',
  webdavUsername: '',
  webdavPassword: '',
}

function toStorageFormValues(provider?: StorageProviderConfig): StorageProviderConfig {
  if (!provider)
    return DEFAULT_STORAGE_PROVIDER
  return {
    ...provider,
    s3SecretAccessKey: '',
    webdavPassword: '',
  }
}

export function CreateOrUpdateStorageDialog({
  initStorageProvider,
  onCreate,
  open: openProp,
  onOpenChange,
}: {
  initStorageProvider?: StorageProviderConfig
  onCreate: () => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const t = useTranslations('Console.storages')
  const operationT = useOperationT()
  const [innerOpen, setInnerOpen] = useState(false)
  const controlled = openProp !== undefined
  const open = openProp ?? innerOpen
  const setOpen = (next: boolean) => {
    if (!controlled)
      setInnerOpen(next)
    onOpenChange?.(next)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!controlled && (
        <DialogTrigger asChild>
          <Button size="sm" variant={initStorageProvider ? 'outline' : 'default'}>{operationT(initStorageProvider ? 'edit' : 'create')}</Button>
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{initStorageProvider ? operationT('edit') : t('create_storage')}</DialogTitle>
        </DialogHeader>
        {open && (
          <StorageDialogBody
            initStorageProvider={initStorageProvider}
            onClose={() => setOpen(false)}
            onCreate={onCreate}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function StorageDialogBody({
  initStorageProvider,
  onClose,
  onCreate,
}: {
  initStorageProvider?: StorageProviderConfig
  onClose: () => void
  onCreate: () => void
}) {
  const t = useTranslations('Console.storages')
  const errorMessageT = useErrorMessageT()
  const operationT = useOperationT()
  const form = useForm<StorageProviderConfig>({
    defaultValues: toStorageFormValues(initStorageProvider),
    mode: 'onChange',
  })
  const { handleSubmit, formState, control, getValues } = form
  const selectedType = useWatch({ control, name: 'type' })
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean, text: string } | null>(null)

  useEffect(() => {
    form.reset(toStorageFormValues(initStorageProvider))
    setTestResult(null)
  }, [initStorageProvider, form])

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await testStorageProvider({ provider: getValues() })
      const text = t('test_success', { latency: res.data.latencyMs })
      setTestResult({ ok: true, text })
      toast.success(text)
    }
    catch (err) {
      const detail = errorMessageT(err)
      const text = detail ? `${t('test_failed')}: ${detail}` : t('test_failed')
      setTestResult({ ok: false, text })
      toast.error(text)
    }
    finally {
      setTesting(false)
    }
  }

  const onSubmit: SubmitHandler<StorageProviderConfig> = async (data: StorageProviderConfig) => {
    if (initStorageProvider) {
      try {
        await updateStorageProvider({ provider: data })
        toast.success(operationT('update_success'))
        // 以新值作为表单基准，再次打开时显示最新配置
        form.reset(data)
        onClose()
        onCreate()
      }
      catch (err) {
        const message = errorMessageT(err)
        toast.error(operationT('update_failed') + (message ? `: ${message}` : ''))
      }
    }
    else {
      try {
        await createStorageProvider({ provider: data })
        toast.success(operationT('create_success'))
        form.reset(DEFAULT_STORAGE_PROVIDER)
        onClose()
        onCreate()
      }
      catch (err) {
        const message = errorMessageT(err)
        toast.error(operationT('create_failed') + (message ? `: ${message}` : ''))
      }
    }
  }

  const handleCancel = () => {
    form.reset(toStorageFormValues(initStorageProvider))
    onClose()
  }

  const StorageForm = selectedType ? providerFormMap[selectedType as StorageType] : null

  return (
    <FormProvider {...form}>
      <form className="grid gap-4" onSubmit={handleSubmit(onSubmit)}>
        <StorageTypeSelector value={selectedType as StorageType} onChange={v => form.setValue('type', v)} />
        <FormField
          control={control}
          name="isDefault"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('is_default')}</FormLabel>
              <FormControl>
                <Checkbox
                  checked={field.value as boolean}
                  onCheckedChange={checked => field.onChange(checked)}
                  onBlur={field.onBlur}
                  name={field.name}
                  ref={field.ref}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('name')}</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={control}
          name="baseDir"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('base_dir')}</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {StorageForm && <StorageForm />}
        {testResult && (
          <p
            className={cn(
              'rounded-md border px-3 py-2 text-xs break-all',
              testResult.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-destructive/30 bg-destructive/10 text-destructive',
            )}
          >
            {testResult.text}
          </p>
        )}
        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="outline"
            disabled={testing || formState.isSubmitting}
            onClick={handleTest}
          >
            {testing ? <Spinner /> : <PlugZap className="size-4" />}
            {testing ? t('testing') : t('test_connection')}
          </Button>
          <div className="flex gap-3">
            <Button onClick={handleCancel} variant="outline" type="button">
              {operationT('cancel')}
            </Button>
            {/* 只通过表单 submit 触发一次提交，成功后再关闭对话框 */}
            <Button disabled={!formState.isValid || formState.isSubmitting || testing} type="submit">
              {operationT('submit')}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </FormProvider>
  )
}

export function StorageTypeSelector({ value, onChange }: { value: StorageType, onChange: (value: StorageType) => void }) {
  const t = useTranslations('Console.storages')
  const [open, setOpen] = useState(false)
  const storageTypes = Object.values(StorageType)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-[200px] justify-between"
        >
          {value
            ? storageTypes.find(storageType => storageType.includes(value))
            : t('select_storage_type')}
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[200px] p-0">
        <Command>
          <CommandInput placeholder={t('search_storage_type')} className="h-9" />
          <CommandList>
            <CommandEmpty>{t('no_storage_type_found')}</CommandEmpty>
            <CommandGroup>
              {storageTypes.map(storageType => (
                <CommandItem
                  key={storageType}
                  value={storageType}
                  onSelect={(currentValue) => {
                    if (currentValue === value)
                      return
                    onChange(currentValue as StorageType)
                    setOpen(false)
                  }}
                >
                  {storageType}
                  <Check
                    className={cn(
                      'ml-auto',
                      value === storageType ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

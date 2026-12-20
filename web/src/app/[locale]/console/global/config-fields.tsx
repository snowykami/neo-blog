'use client'

import type { ConfigItem } from '@/models/config'
import type { NCMPlaylists } from '@/models/music'
import { ArrowDownIcon, ArrowUpIcon, EyeIcon, EyeOffIcon, ListMusicIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useFormContext, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { clearMusicTTMLCache, listNCMPlaylists } from '@/api/music'
import { AssetField } from '@/components/common/asset-picker'
import { LabelWithInfo } from '@/components/common/info-tooltip'
import { SafeImage } from '@/components/common/safe-image'
import { ColorField } from '@/components/console/common/color-field'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useColorSchemeName } from '@/hooks/use-color-scheme-name'
import { useErrorMessageT } from '@/hooks/use-translations'
import { cn } from '@/lib/utils'
import { MULTI_TENANT_HOST_SUFFIXES, TWO_PART_PUBLIC_SUFFIXES } from '@/models/friend'
import { DEFAULT_SITE_ICON_RADIUS, normalizeSiteIconRadius } from '@/utils/common/siteinfo'
import { OwnerLinksField } from './owner-links-field'
import { SidebarCardsField } from './sidebar-cards-field'

const HeroSceneField = dynamic(() => import('./hero-scene-field'), { ssr: false })

// 表单值：键为配置键（snake_case）
export type ConfigValues = Record<string, unknown>

interface FieldProps {
  item: ConfigItem
  label: string
  description?: string
}

// 这些类型的输入较宽，总是占满整行
const WIDE_TYPES = new Set(['image', 'image_list', 'string_list', 'link_list', 'bool', 'json'])

/** 注册表文案的 i18n 键 → 文本；缺少翻译时直接显示键名，便于发现漏写的文案 */
export function useConfigT() {
  const t = useTranslations('Console.global')
  return useCallback((key?: string) => (key ? (t.has(key) ? t(key) : key) : undefined), [t])
}

/**
 * 按配置项的类型渲染输入组件：开关、文本、数字、单选、列表等；有 widget 时使用专用组件。
 * 环境变量设置了该项时只读显示环境变量的值（后台的配置此时不生效）
 */
export function ConfigField({ item }: { item: ConfigItem }) {
  const tr = useConfigT()
  const props: FieldProps = { item, label: tr(item.label) ?? item.key, description: tr(item.description) }
  if (item.envValue || item.envSet)
    return <EnvValueItem {...props} />
  switch (item.widget) {
    case 'home_hero_scene':
      return <HeroSceneField name={item.key} label={props.label} description={props.description} />
    case 'color_schemes':
      return <ColorSchemesField {...props} />
    case 'color_scheme':
      return <ColorSchemeSelect {...props} />
    case 'sidebar_cards':
      return <SidebarCardsField name={item.key} label={props.label} description={props.description} />
    case 'owner_links':
      return <OwnerLinksField name={item.key} label={props.label} description={props.description} />
    case 'ncm_playlist':
      return <NCMPlaylistField {...props} />
    case 'ttml_sources':
      return <TTMLSourcesField {...props} />
    case 'site_icon_radius':
      return <SiteIconRadiusField {...props} />
  }
  switch (item.type) {
    case 'bool':
      return <SwitchField {...props} />
    case 'int':
    case 'float':
      return <NumberField {...props} />
    case 'enum':
      return <SelectField {...props} />
    case 'text':
      return <TextAreaField {...props} />
    case 'secret':
      return <SecretField {...props} />
    case 'image':
      return <ImageField {...props} />
    case 'color':
      return <ColorField<ConfigValues> name={item.key} label={props.label} description={props.description} />
    case 'string_list':
      return item.options?.length ? <MultiSelectField {...props} /> : <StringListField {...props} />
    case 'image_list':
      return <ImageListField {...props} />
    case 'link_list':
      return <LinkListField {...props} />
    case 'json':
      return null
  }
  return <TextField {...props} />
}

function itemClass(item: ConfigItem) {
  return item.wide || WIDE_TYPES.has(item.type) ? 'md:col-span-2' : undefined
}

function FieldLabel({ label, description }: { label: string, description?: string }) {
  return <LabelWithInfo info={description}><FormLabel>{label}</FormLabel></LabelWithInfo>
}

// 由环境变量设置的值：只读显示并说明；密钥不回传明文，仅提示已由环境变量设置；开关按环境变量的取值显示
function EnvValueItem({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const value = item.envValue ?? ''
  const note = <FormDescription>{t(item.envUnit === 'seconds' ? 'env_override_seconds_note' : 'env_override_note', { name: item.env ?? '' })}</FormDescription>
  if (item.type === 'bool') {
    return (
      <FormItem className="grid gap-2 rounded-lg border p-3 md:col-span-2">
        <div className="flex items-center justify-between gap-4">
          <FieldLabel label={label} description={description} />
          {/* 与后端 strconv.ParseBool 一致；无法解析的取值后端不会下发 */}
          <Switch checked={['1', 't', 'T', 'TRUE', 'true', 'True'].includes(value)} disabled />
        </div>
        {note}
      </FormItem>
    )
  }
  if (item.type === 'secret') {
    return (
      <FormItem className={itemClass(item)}>
        <FieldLabel label={label} description={description} />
        <Input type="text" value="" placeholder={t('env_secret_configured')} readOnly disabled />
        {note}
      </FormItem>
    )
  }
  return (
    <FormItem className={itemClass(item)}>
      <FieldLabel label={label} description={description} />
      <Input type="text" value={value} readOnly disabled />
      {note}
    </FormItem>
  )
}

// 密钥输入框右侧的显示 / 隐藏切换
function RevealButton({ visible, onToggle }: { visible: boolean, onToggle: () => void }) {
  const t = useTranslations('Console.global')
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
      aria-label={visible ? t('hide_secret') : t('show_secret')}
      title={visible ? t('hide_secret') : t('show_secret')}
      onClick={onToggle}
    >
      {visible ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
    </Button>
  )
}

function usePlaceholder(item: ConfigItem) {
  const tr = useConfigT()
  return tr(item.placeholderKey) ?? item.placeholder
}

// 单行文本；链接与邮箱只用于适配移动端键盘，不做浏览器原生校验（站内相对链接也允许）
function TextField({ item, label, description }: FieldProps) {
  const { control } = useFormContext<ConfigValues>()
  const placeholder = usePlaceholder(item) ?? (item.type === 'url' ? 'https://' : undefined)
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className={itemClass(item)}>
          <FieldLabel label={label} description={description} />
          <FormControl>
            <Input type={item.type === 'url' ? 'url' : item.type === 'email' ? 'email' : 'text'} placeholder={placeholder} {...field} value={(field.value as string) ?? ''} />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

function splitAllowlistTokens(raw: string): string[] {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .flatMap((line) => {
      const hashIdx = line.indexOf('#')
      const clean = hashIdx >= 0 ? line.slice(0, hashIdx) : line
      return clean.split(/[\s,，;；]+/)
    })
    .map(tok => tok.trim())
    .filter(Boolean)
}

function isStrictIPv4Octet(s: string): number | null {
  if (!/^(?:0|[1-9]\d{0,2})$/.test(s))
    return null
  const n = Number(s)
  return n >= 0 && n <= 255 ? n : null
}

function parseStrictIPv4(s: string): [number, number, number, number] | null {
  const parts = s.split('.')
  if (parts.length !== 4)
    return null
  const octets = parts.map(isStrictIPv4Octet)
  if (octets.includes(null))
    return null
  return octets as [number, number, number, number]
}

function parseStrictIPv6(s: string): { valid: boolean, isV4Mapped: boolean, isUnspecified: boolean, isMulticast: boolean } {
  if (!s || s.includes('[') || s.includes(']') || s.includes(':::'))
    return { valid: false, isV4Mapped: false, isUnspecified: false, isMulticast: false }
  const dblParts = s.split('::')
  if (dblParts.length > 2)
    return { valid: false, isV4Mapped: false, isUnspecified: false, isMulticast: false }

  const leftRaw = dblParts[0] ? dblParts[0].split(':') : []
  const rightRaw = dblParts.length === 2 && dblParts[1] ? dblParts[1].split(':') : []

  // 检查末尾是否内嵌点分十进制 IPv4（如 ::ffff:192.168.1.1）
  let trailingV4: [number, number, number, number] | null = null
  const tailList = dblParts.length === 2 ? rightRaw : leftRaw
  if (tailList.length > 0 && tailList[tailList.length - 1]!.includes('.')) {
    const v4Candidate = tailList.pop()!
    trailingV4 = parseStrictIPv4(v4Candidate)
    if (!trailingV4)
      return { valid: false, isV4Mapped: false, isUnspecified: false, isMulticast: false }
  }

  const isHexGroup = (g: string) => /^[0-9a-f]{1,4}$/i.test(g)
  if (!leftRaw.every(isHexGroup) || !rightRaw.every(isHexGroup))
    return { valid: false, isV4Mapped: false, isUnspecified: false, isMulticast: false }

  const groupSlots = leftRaw.length + rightRaw.length + (trailingV4 ? 2 : 0)
  if (dblParts.length === 2 ? groupSlots >= 8 : groupSlots !== 8)
    return { valid: false, isV4Mapped: false, isUnspecified: false, isMulticast: false }

  // 展开为 8 个 16-bit 段用于校验 :: 未指定、ff00::/8 组播与 ::ffff:0:0/96 映射
  const expanded: number[] = []
  for (const g of leftRaw)
    expanded.push(Number.parseInt(g, 16))
  if (dblParts.length === 2) {
    const zeros = 8 - groupSlots
    for (let i = 0; i < zeros; i++)
      expanded.push(0)
  }
  for (const g of rightRaw)
    expanded.push(Number.parseInt(g, 16))
  if (trailingV4) {
    expanded.push((trailingV4[0] << 8) | trailingV4[1])
    expanded.push((trailingV4[2] << 8) | trailingV4[3])
  }

  const isUnspecified = expanded.every(v => v === 0)
  const isMulticast = (expanded[0]! & 0xFF00) === 0xFF00
  const isV4Mapped = expanded[0] === 0 && expanded[1] === 0 && expanded[2] === 0 && expanded[3] === 0 && expanded[4] === 0 && expanded[5] === 0xFFFF
  return { valid: true, isV4Mapped, isUnspecified, isMulticast }
}

function isPlausibleDomainAllowlistEntry(token: string): boolean {
  if (token === '*' || token.length > 253 || token.includes('://') || /[/\\?#@:[\]%\s]/.test(token))
    return false
  // 统一转换全角句号以便拦截 127。0。0。1 等伪装
  let target = token.replace(/[\u3002\uFF0E\uFF61]/g, '.')
  let isWildcard = false
  if (target.startsWith('*.')) {
    isWildcard = true
    target = target.slice(2)
  }
  if (target.includes('*'))
    return false
  if (target.endsWith('.'))
    target = target.slice(0, -1)
  if (!target || target.startsWith('.') || target.endsWith('.') || target.includes('..'))
    return false
  if (parseStrictIPv4(target) !== null)
    return false

  let ascii = target.toLowerCase()
  try {
    const parsedHost = new URL(`http://${target}`).hostname.toLowerCase().replace(/\.$/, '')
    if (!parsedHost)
      return false
    ascii = parsedHost
  }
  catch {
    return false
  }
  if (ascii.length === 0 || ascii.length > 253 || parseStrictIPv4(ascii) !== null)
    return false

  const labels = ascii.split('.')
  if (isWildcard) {
    if (labels.length < 2 || ascii === 'arpa')
      return false
    if (ascii !== 'home.arpa' && (TWO_PART_PUBLIC_SUFFIXES.has(ascii) || (MULTI_TENANT_HOST_SUFFIXES as readonly string[]).includes(ascii)))
      return false
  }
  const lastLabel = labels[labels.length - 1] ?? ''
  if (/^\d+$/.test(lastLabel) || /^0x[0-9a-f]+$/i.test(lastLabel))
    return false
  return labels.every(lbl => lbl.length > 0 && lbl.length <= 63 && /^[a-z0-9-]+$/.test(lbl) && !lbl.startsWith('-') && !lbl.endsWith('-'))
}

function isPlausibleCIDRAllowlistEntry(token: string): boolean {
  if (token.includes('%') || token.includes('://') || token.startsWith('/') || /\s/.test(token))
    return false
  const slashParts = token.split('/')
  if (slashParts.length > 2)
    return false
  const addrPart = slashParts[0] ?? ''
  if (!addrPart)
    return false

  let prefixBits: number | null = null
  if (slashParts.length === 2) {
    const prefixStr = slashParts[1] ?? ''
    if (!/^(?:0|[1-9]\d{0,2})$/.test(prefixStr))
      return false
    prefixBits = Number(prefixStr)
    if (prefixBits <= 0)
      return false
  }

  if (addrPart.includes(':')) {
    const v6 = parseStrictIPv6(addrPart)
    if (!v6.valid || v6.isUnspecified || v6.isMulticast)
      return false
    if (prefixBits !== null) {
      if (prefixBits > 128)
        return false
      if (v6.isV4Mapped && prefixBits < 96)
        return false
    }
    return true
  }

  const v4 = parseStrictIPv4(addrPart)
  if (!v4)
    return false
  // 拒绝 0.0.0.0 未指定地址与 224.0.0.0/4 组播地址
  if ((v4[0] === 0 && v4[1] === 0 && v4[2] === 0 && v4[3] === 0) || (v4[0] >= 224 && v4[0] <= 239))
    return false
  if (prefixBits !== null && prefixBits > 32)
    return false
  return true
}

function TextAreaField({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const { control } = useFormContext<ConfigValues>()
  const placeholder = usePlaceholder(item)
  const isDomainAllowlist = item.key === 'outbound_ssrf_domain_whitelist'
  const isCIDRAllowlist = item.key === 'outbound_ssrf_cidr_whitelist'
  const isOutboundAllowlist = isDomainAllowlist || isCIDRAllowlist

  const validate = isOutboundAllowlist
    ? (value: unknown) => {
        const raw = typeof value === 'string' ? value : ''
        const tokens = splitAllowlistTokens(raw)
        if (tokens.length === 0)
          return true
        if (isDomainAllowlist && tokens.some(tok => !isPlausibleDomainAllowlistEntry(tok)))
          return t('invalid_outbound_domain_whitelist')
        if (isCIDRAllowlist && tokens.some(tok => !isPlausibleCIDRAllowlistEntry(tok)))
          return t('invalid_outbound_cidr_whitelist')
        return true
      }
    : undefined

  return (
    <FormField
      control={control}
      name={item.key}
      rules={validate ? { validate } : undefined}
      render={({ field }) => (
        <FormItem className={itemClass(item)}>
          <FieldLabel label={label} description={isOutboundAllowlist ? undefined : description} />
          <FormControl>
            <Textarea
              rows={item.rows || 3}
              spellCheck={isOutboundAllowlist ? false : undefined}
              placeholder={placeholder}
              className={cn(isOutboundAllowlist && 'font-mono text-xs leading-relaxed')}
              {...field}
              value={(field.value as string) ?? ''}
            />
          </FormControl>
          {isOutboundAllowlist && description && (
            <FormDescription className="text-xs leading-relaxed">
              {description}
            </FormDescription>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

function SecretField({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const { control } = useFormContext<ConfigValues>()
  const [visible, setVisible] = useState(false)
  const defaultPlaceholder = usePlaceholder(item)
  const placeholder = item.hasValue ? t('secret_configured_placeholder') : defaultPlaceholder
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className={itemClass(item)}>
          <FieldLabel label={label} description={description} />
          <div className="relative">
            <FormControl>
              <Input
                type={visible ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                placeholder={placeholder}
                className="pr-10"
                {...field}
                value={(field.value as string) ?? ''}
              />
            </FormControl>
            <RevealButton visible={visible} onToggle={() => setVisible(v => !v)} />
          </div>
        </FormItem>
      )}
    />
  )
}

// 数字：按声明的取值范围校验，整数不接受小数
function NumberField({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const { control } = useFormContext<ConfigValues>()
  const validate = (value: unknown) => {
    const n = typeof value === 'number' ? value : Number.NaN
    if (Number.isNaN(n) || (item.type === 'int' && !Number.isInteger(n)))
      return t('invalid_number')
    if ((item.min != null && n < item.min) || (item.max != null && n > item.max))
      return t('value_out_of_range', { min: item.min ?? '-∞', max: item.max ?? '∞' })
    return true
  }
  return (
    <FormField
      control={control}
      name={item.key}
      rules={{ validate }}
      render={({ field }) => (
        <FormItem className={itemClass(item)}>
          <FieldLabel label={label} description={description} />
          <FormControl>
            <Input
              type="number"
              min={item.min}
              max={item.max}
              step={item.step || (item.type === 'int' ? 1 : 'any')}
              value={(field.value as number) ?? ''}
              onChange={e => field.onChange(e.target.value === '' ? '' : Number(e.target.value))}
              onBlur={field.onBlur}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

function SwitchField({ item, label, description }: FieldProps) {
  const { control } = useFormContext<ConfigValues>()
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className="flex items-center justify-between gap-4 rounded-lg border p-3 md:col-span-2">
          <FieldLabel label={label} description={description} />
          <FormControl>
            <Switch checked={!!field.value} onCheckedChange={field.onChange} />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

const EMPTY_SELECT_VALUE = '__empty__'

function SelectField({ item, label, description }: FieldProps) {
  const tr = useConfigT()
  const { control } = useFormContext<ConfigValues>()
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => {
        const raw = typeof field.value === 'string' ? field.value : ''
        const selectValue = raw === '' ? EMPTY_SELECT_VALUE : raw
        return (
          <FormItem className={itemClass(item)}>
            <FieldLabel label={label} description={description} />
            <Select value={selectValue} onValueChange={next => field.onChange(next === EMPTY_SELECT_VALUE ? '' : next)}>
              <FormControl>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              </FormControl>
              <SelectContent>
                {item.options?.map((option) => {
                  const optionValue = option.value === '' ? EMPTY_SELECT_VALUE : option.value
                  return <SelectItem key={optionValue} value={optionValue}>{tr(option.label) ?? option.value}</SelectItem>
                })}
              </SelectContent>
            </Select>
          </FormItem>
        )
      }}
    />
  )
}

// 多选：勾选可选值，保持声明中的顺序
// renderOption：自定义选项内容（替换默认的选项文案）
function MultiSelectField({ item, label, description, renderOption }: FieldProps & { renderOption?: (value: string) => React.ReactNode }) {
  const tr = useConfigT()
  const { control } = useFormContext<ConfigValues>()
  const options = item.options ?? []
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => {
        const selected = (field.value as string[] | undefined) ?? []
        return (
          <FormItem className="md:col-span-2">
            <FieldLabel label={label} description={description} />
            <div className="flex flex-wrap gap-2">
              {options.map((option) => {
                const checked = selected.includes(option.value)
                return (
                  <label key={option.value} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm transition-colors', checked && 'border-primary')}>
                    <Checkbox
                      checked={checked}
                      onCheckedChange={next => field.onChange(options
                        .map(o => o.value)
                        .filter(value => (value === option.value ? next === true : selected.includes(value))))}
                    />
                    {renderOption ? renderOption(option.value) : (tr(option.label) ?? option.value)}
                  </label>
                )
              })}
            </div>
          </FormItem>
        )
      }}
    />
  )
}

function ImageField({ item, label, description }: FieldProps) {
  const { control } = useFormContext<ConfigValues>()
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className="md:col-span-2">
          <FieldLabel label={label} description={description} />
          <FormControl>
            <AssetField value={(field.value as string) ?? ''} onChange={field.onChange} clearable placeholder="https://" />
          </FormControl>
        </FormItem>
      )}
    />
  )
}

function SiteIconRadiusField({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const { control } = useFormContext<ConfigValues>()
  const siteIcon = (useWatch({ control, name: 'site_icon' }) as string | undefined)?.trim()
  const siteName = (useWatch({ control, name: 'site_name' }) as string | undefined)?.trim()
  const min = item.min ?? 0
  const max = item.max ?? 50
  const validate = (value: unknown) => {
    const n = typeof value === 'number' ? value : Number.NaN
    if (Number.isNaN(n) || !Number.isInteger(n))
      return t('invalid_number')
    if (n < min || n > max)
      return t('value_out_of_range', { min, max })
    return true
  }

  return (
    <FormField
      control={control}
      name={item.key}
      rules={{ validate }}
      render={({ field }) => {
        const current = typeof field.value === 'number' && Number.isFinite(field.value)
          ? normalizeSiteIconRadius(field.value)
          : DEFAULT_SITE_ICON_RADIUS
        return (
          <FormItem className="md:col-span-2">
            <FieldLabel label={label} description={description} />
            <div className="flex flex-wrap items-center gap-4">
              <Slider
                aria-label={label}
                min={min}
                max={max}
                step={1}
                value={[current]}
                onValueChange={vals => field.onChange(vals[0] ?? current)}
                className="min-w-40 flex-1"
              />
              <div className="relative w-24 shrink-0">
                <FormControl>
                  <Input
                    type="number"
                    min={min}
                    max={max}
                    step={1}
                    value={(field.value as number) ?? ''}
                    onChange={e => field.onChange(e.target.value === '' ? '' : Number(e.target.value))}
                    onBlur={field.onBlur}
                    className="pr-7 tabular-nums"
                  />
                </FormControl>
                <span aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">%</span>
              </div>
              {siteIcon && (
                <div aria-hidden className="flex shrink-0 items-center gap-2 rounded-lg border bg-muted/40 px-2.5 py-1.5 text-xs text-foreground/80">
                  <SafeImage
                    src={siteIcon}
                    alt=""
                    width={20}
                    height={20}
                    style={{ borderRadius: `${current}%` }}
                    className="size-4 shrink-0 object-cover"
                  />
                  <span className="max-w-28 truncate font-medium">{siteName || 'My Blog'}</span>
                </div>
              )}
            </div>
            <FormMessage />
          </FormItem>
        )
      }}
    />
  )
}

// 可增删的列表，renderItem 负责单项的输入控件；reorderable 时每项可以上移、下移
function ListEditor<T>({ items, onChange, createItem, renderItem, reorderable, extraAction }: {
  items: T[]
  onChange: (items: T[]) => void
  createItem: () => T
  renderItem: (item: T, update: (item: T) => void) => React.ReactNode
  reorderable?: boolean
  extraAction?: React.ReactNode
}) {
  const t = useTranslations('Console.global')
  const move = (from: number, to: number) => {
    const next = items.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    onChange(next)
  }
  return (
    <div className="grid gap-2">
      {items.map((item, index) => (
        // 列表项没有稳定 ID，按位置编辑
        <div key={index} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">{renderItem(item, next => onChange(items.map((old, i) => (i === index ? next : old))))}</div>
          {reorderable && (
            <div className="flex">
              <Button type="button" variant="ghost" size="icon" aria-label={t('move_up')} disabled={index === 0} onClick={() => move(index, index - 1)}>
                <ArrowUpIcon className="size-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon" aria-label={t('move_down')} disabled={index === items.length - 1} onClick={() => move(index, index + 1)}>
                <ArrowDownIcon className="size-4" />
              </Button>
            </div>
          )}
          <Button type="button" variant="ghost" size="icon" aria-label={t('remove')} onClick={() => onChange(items.filter((_, i) => i !== index))}>
            <Trash2Icon className="size-4" />
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...items, createItem()])}>
          <PlusIcon className="size-4" />
          {t('add')}
        </Button>
        {extraAction}
      </div>
    </div>
  )
}

function StringListField({ item, label, description }: FieldProps) {
  const { control } = useFormContext<ConfigValues>()
  const placeholder = usePlaceholder(item)
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className="md:col-span-2">
          <FieldLabel label={label} description={description} />
          <ListEditor<string>
            items={(field.value as string[] | undefined) ?? []}
            onChange={field.onChange}
            createItem={() => ''}
            renderItem={(value, update) => <Input placeholder={placeholder} value={value} onChange={e => update(e.target.value)} />}
          />
        </FormItem>
      )}
    />
  )
}

function ImageListField({ item, label, description }: FieldProps) {
  const { control } = useFormContext<ConfigValues>()
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className="md:col-span-2">
          <FieldLabel label={label} description={description} />
          <ListEditor<string>
            items={(field.value as string[] | undefined) ?? []}
            onChange={field.onChange}
            createItem={() => ''}
            renderItem={(value, update) => <AssetField value={value} onChange={update} placeholder="https://" />}
          />
        </FormItem>
      )}
    />
  )
}

function LinkListField({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const { control } = useFormContext<ConfigValues>()
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className="md:col-span-2">
          <FieldLabel label={label} description={description} />
          <ListEditor<{ text: string, href: string }>
            items={(field.value as { text: string, href: string }[] | undefined) ?? []}
            onChange={field.onChange}
            createItem={() => ({ text: '', href: '' })}
            renderItem={(link, update) => (
              <div className="grid grid-cols-[1fr_2fr] gap-2">
                <Input placeholder={t('link_text')} value={link.text} onChange={e => update({ ...link, text: e.target.value })} />
                <Input type="url" placeholder="https://" value={link.href} onChange={e => update({ ...link, href: e.target.value })} />
              </div>
            )}
          />
        </FormItem>
      )}
    />
  )
}

// ---- 专用组件 ----

interface TTMLSource {
  name: string
  url: string
}

// 与后端一致：只接受 http(s) 绝对地址
const HTTP_URL_RE = /^https?:\/\/[^/?#\s]+/i

// 自定义 TTML 歌词源：按列表顺序探测，先命中的采用；名称显示在播放器的歌词来源标签上。名称与地址都为空的项保存时去掉
function TTMLSourcesField({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const errorMessageT = useErrorMessageT()
  const { control } = useFormContext<ConfigValues>()
  const placeholder = usePlaceholder(item)
  const [clearing, setClearing] = useState(false)
  const validate = (value: unknown) => {
    const sources = (value as TTMLSource[] | undefined) ?? []
    const valid = sources.every(source => (!source.name.trim() && !source.url.trim()) || HTTP_URL_RE.test(source.url.trim()))
    return valid || t('ttml_source_url_invalid')
  }
  const handleClearCache = async () => {
    setClearing(true)
    try {
      await clearMusicTTMLCache()
      toast.success(t('ttml_cache_cleared'))
    }
    catch (err) {
      toast.error(errorMessageT(err, t('ttml_cache_clear_failed')))
    }
    finally {
      setClearing(false)
    }
  }
  return (
    <FormField
      control={control}
      name={item.key}
      rules={{ validate }}
      render={({ field }) => (
        <FormItem className="md:col-span-2">
          <FieldLabel label={label} description={description} />
          <ListEditor<TTMLSource>
            items={(field.value as TTMLSource[] | undefined) ?? []}
            onChange={field.onChange}
            createItem={() => ({ name: '', url: '' })}
            reorderable
            extraAction={(
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={clearing}
                title={t('ttml_cache_clear_hint')}
                onClick={() => void handleClearCache()}
              >
                {clearing ? <Spinner className="size-4" /> : <RefreshCwIcon className="size-4" />}
                {t('ttml_cache_clear')}
              </Button>
            )}
            renderItem={(source, update) => (
              <div className="grid grid-cols-[1fr_2fr] gap-2">
                <Input aria-label={t('ttml_source_name')} placeholder={t('ttml_source_name')} value={source.name} onChange={e => update({ ...source, name: e.target.value })} />
                <Input type="url" aria-label={t('ttml_source_url')} placeholder={placeholder} value={source.url} onChange={e => update({ ...source, url: e.target.value })} />
              </div>
            )}
          />
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

// 配色色块直接使用对应主题的主色
function ColorSwatch({ scheme }: { scheme: string }) {
  return <span data-user-color={scheme} className="inline-block size-4 shrink-0 rounded-full bg-primary ring-1 ring-border" />
}

// 允许用户切换的配色：多选，带色块与配色名
function ColorSchemesField(props: FieldProps) {
  const schemeName = useColorSchemeName()
  return (
    <MultiSelectField
      {...props}
      renderOption={scheme => (
        <>
          <ColorSwatch scheme={scheme} />
          {schemeName(scheme)}
        </>
      )}
    />
  )
}

// 默认配色：只能从已勾选的配色中选择（都没勾选时可选全部）
function ColorSchemeSelect({ item, label, description }: FieldProps) {
  const schemeName = useColorSchemeName()
  const { control } = useFormContext<ConfigValues>()
  const [rawEnabled] = useWatch<ConfigValues, ['color_schemes']>({ control, name: ['color_schemes'] })
  const enabled = (rawEnabled as string[] | undefined) ?? []
  const all = item.options?.map(option => option.value) ?? []
  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => (
        <FormItem className={itemClass(item)}>
          <FieldLabel label={label} description={description} />
          <Select value={field.value as string} onValueChange={field.onChange}>
            <FormControl>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            </FormControl>
            <SelectContent>
              {(enabled.length > 0 ? enabled : all).map(scheme => (
                <SelectItem key={scheme} value={scheme}>
                  <span className="flex items-center gap-2">
                    <ColorSwatch scheme={scheme} />
                    {schemeName(scheme)}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormItem>
      )}
    />
  )
}

// 网易云歌单：用当前填写的 API 地址与 Cookie 读取账号歌单（未保存也可以先读取），选择其一作为博客歌单
function NCMPlaylistField({ item, label, description }: FieldProps) {
  const t = useTranslations('Console.global')
  const errorMessageT = useErrorMessageT()
  const { control, getValues } = useFormContext<ConfigValues>()
  const [result, setResult] = useState<NCMPlaylists | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const credentials = useCallback(() => ({
    apiBaseUrl: String(getValues('ncm_api_base_url') ?? '').trim(),
    cookie: String(getValues('ncm_cookie') ?? '').trim(),
  }), [getValues])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await listNCMPlaylists(credentials())
      setResult(res.data)
    }
    catch (err) {
      setResult(null)
      setError(errorMessageT(err, t('ncm_load_failed')))
    }
    finally {
      setLoading(false)
    }
  }, [credentials, errorMessageT, t])

  // 已保存配置时自动读取一次，以显示当前所选歌单的名称
  const autoLoaded = useRef(false)
  useEffect(() => {
    if (autoLoaded.current)
      return
    autoLoaded.current = true
    const { apiBaseUrl, cookie } = credentials()
    if (apiBaseUrl && cookie)
      void load()
  }, [credentials, load])

  return (
    <FormField
      control={control}
      name={item.key}
      render={({ field }) => {
        const selectedId = Number(field.value) || 0
        const known = result?.playlists.some(playlist => playlist.id === selectedId)
        return (
          <FormItem className="md:col-span-2">
            <FieldLabel label={label} description={description} />
            <div className="flex gap-3">
              <Select value={selectedId ? String(selectedId) : ''} onValueChange={value => field.onChange(Number(value))} disabled={!result}>
                <FormControl>
                  <SelectTrigger className="min-w-0 flex-1">
                    <SelectValue placeholder={selectedId && !known ? t('ncm_playlist_id', { id: selectedId }) : t(result ? 'ncm_playlist_select' : 'ncm_playlist_placeholder')} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {result?.playlists.map(playlist => (
                    <SelectItem key={playlist.id} value={String(playlist.id)}>
                      <span className="flex min-w-0 items-center gap-2">
                        <Avatar className="size-6 rounded-md">
                          <AvatarImage src={playlist.cover} alt="" />
                          <AvatarFallback className="rounded-md"><ListMusicIcon className="size-3.5" /></AvatarFallback>
                        </Avatar>
                        <span className="truncate">{playlist.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{t('ncm_track_count', { count: playlist.trackCount })}</span>
                        {playlist.subscribed && <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[11px]">{t('ncm_subscribed')}</Badge>}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" disabled={loading} onClick={() => void load()}>
                {loading ? <Spinner /> : <RefreshCwIcon />}
                {t('ncm_load_playlists')}
              </Button>
            </div>
            {result && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Avatar className="size-5">
                  <AvatarImage src={result.account.avatar} alt="" />
                  <AvatarFallback>{result.account.nickname.slice(0, 1)}</AvatarFallback>
                </Avatar>
                {t('ncm_account', { name: result.account.nickname, count: result.playlists.length })}
              </p>
            )}
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          </FormItem>
        )
      }}
    />
  )
}

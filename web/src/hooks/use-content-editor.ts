'use client'

import type { Node as PMNode } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'
import type { AIWriterOpenOptions } from '@/components/tiptap-editor/use-ai-writer'
import type { Category } from '@/models/category'
import type { ContentSaveResult, EditEvent } from '@/models/edit-session'
import type { Label } from '@/models/label'
import type { PageLayout, PageModel } from '@/models/page'
import type { Post, PostBackground } from '@/models/post'
import type { BaseResponse } from '@/models/resp'
import { EditorState } from '@tiptap/pm/state'
import { getHTMLFromFragment, useEditor } from '@tiptap/react'
import { useFormatter, useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import axiosClient from '@/api/client'
import { editSessionHeaders, isDraftConflict, isEditSessionConflict } from '@/api/edit-session'
import { uploadFile } from '@/api/file'
import { getPageForEdit, updatePage } from '@/api/page'
import { getPostForEdit, updatePost } from '@/api/post'
import { batchDeleteRevisions, deleteRevision, discardDraft, restoreRevision } from '@/api/revision'
import { AI_PREVIEW_META } from '@/components/tiptap-extension/ai-write-extension'
import { REMOTE_SYNC_META } from '@/components/tiptap-extension/remote-change-extension'
import { stripUploadingPlaceholders } from '@/components/tiptap-node/upload-node/upload-queue'
import { buildSlashItems, filterSlashItems } from '@/components/tiptap-ui/slash-menu/slash-items'
import { useEditEvents } from '@/hooks/use-edit-events'
import { useEditSession } from '@/hooks/use-edit-session'
import { useUnsavedChangesWarning } from '@/hooks/use-editor-helpers'
import { useErrorMessageT, useOperationT } from '@/hooks/use-translations'
import { createContentExtensions } from '@/lib/tiptap-extensions'
import { formatEditorPangu, formatPanguRichText, formatPanguText } from '@/lib/tiptap-pangu'
import { mergeRemoteContent } from '@/lib/tiptap-remote-sync'
import { MAX_FILE_SIZE, MAX_VIDEO_FILE_SIZE } from '@/lib/tiptap-utils'
import { compressImage, DEFAULT_COMPRESS_LEVEL } from '@/utils/client/image-compress'
import { formatDataSize } from '@/utils/common/datasize'

/** 文章背景的默认值：全部留空即沿用全站背景 */
export const EMPTY_BACKGROUND: PostBackground = { image: '', blur: 0, opacity: 1, veil: 0.72, veilColor: '' }

const EMPTY_BACKGROUND_KEYS: (keyof PostBackground)[] = ['image', 'blur', 'opacity', 'veil', 'veilColor']

export type ContentKind = 'post' | 'page'

export type ContentDoc = Post | PageModel

/** 编辑器可编辑的元信息：文章与页面字段的并集，未用到的字段保持默认值 */
export interface ContentMeta {
  title: string
  description: string
  slug: string
  cover: string
  /** 文章专属背景（页面没有这个概念，仅文章设置里出现） */
  background: PostBackground
  /** 文章内容主题，空字符串表示跟随站点默认（页面固定跟随站点默认） */
  contentTheme: string
  isPrivate: boolean
  // 仅文章
  category: Category | null
  labels: Label[]
  // 仅页面
  showInNav: boolean
  openInNewTab: boolean
  navOrder: number
  icon: string
  layout: PageLayout
  fullscreen: boolean
}

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error'

/** 待保存的正文：HTML 与对应的文档（保存成功后作为合并基线） */
interface SavedContent {
  html: string
  doc: PMNode
}

/**
 * 编辑器当前要保存的正文：剔除正在上传的占位块（见 upload-node/upload-queue.ts）。
 * 离开编辑页时上传会被取消，不剔除的话草稿里会留下一个空的占位块；上传完成后插入图片 / 视频，随后的自动保存会把它们存进去
 */
function snapshotContent(ed: Editor): SavedContent {
  const stripped = stripUploadingPlaceholders(ed.state.doc)
  return stripped
    ? { html: getHTMLFromFragment(stripped.content, ed.schema), doc: stripped }
    : { html: ed.getHTML(), doc: ed.state.doc }
}

// 停止输入后自动保存的延迟；定时器作为兜底，同时用于检查编辑会话
const AUTOSAVE_DEBOUNCE_MS = 2000
const AUTOSAVE_INTERVAL_MS = 10_000
const AUTO_PANGU_STORAGE_KEY = 'neo-blog:editor:auto-pangu-on-save'

interface UpdateArgs {
  id: number
  draftContent?: string
  content?: string
  meta: Partial<ContentMeta>
  sessionId: string | null
  // 保存正文时所基于的草稿版本号，草稿在此之后被他人改动过则保存被拒绝（draft_conflict）
  baseDraftVersion?: number
  // 页面隐藏 / 关闭前的保存：用 keepalive 请求发出，标签页关闭后请求仍会送达（见 putContent）
  keepalive?: boolean
}

interface ContentAdapter {
  load: (id: string) => Promise<ContentDoc | null>
  toMeta: (doc: ContentDoc) => ContentMeta
  update: (args: UpdateArgs) => Promise<BaseResponse<ContentSaveResult>>
  // 把保存成功的元信息合并回文档对象（用于预览地址、标题等展示）
  mergeMeta: (doc: ContentDoc, meta: Partial<ContentMeta>) => ContentDoc
}

// 浏览器对进行中的 keepalive 请求合计限制 64KB 请求体，留出余量（请求层转成 snake_case 后略有变长）
const KEEPALIVE_BODY_LIMIT = 60 * 1024

/** 请求体能否用 keepalive 发出；超出时退回普通请求（标签页关闭时可能被取消，关闭前的提示由 beforeunload 负责） */
export function fitsKeepalive(body: unknown): boolean {
  return new TextEncoder().encode(JSON.stringify(body)).length <= KEEPALIVE_BODY_LIMIT
}

/**
 * 页面隐藏 / 关闭前的保存：与 updatePost / updatePage 相同的接口与请求头（编辑会话、草稿版本号），
 * 改用 fetch keepalive 发出。sendBeacon 不能带编辑会话请求头，也拿不到 draft_conflict 等响应，不适用；
 * axios 的 fetch 适配器默认不带 cookie，需要显式 withCredentials（同源）
 */
function putContent(path: string, body: object, sessionId: string | null): Promise<BaseResponse<ContentSaveResult>> {
  return axiosClient.put(path, body, {
    headers: editSessionHeaders(sessionId),
    adapter: 'fetch',
    withCredentials: true,
    fetchOptions: { keepalive: true },
  }).then(res => res.data)
}

const EMPTY_META: ContentMeta = {
  title: '',
  description: '',
  slug: '',
  cover: '',
  background: EMPTY_BACKGROUND,
  contentTheme: '',
  isPrivate: false,
  category: null,
  labels: [],
  showInNav: false,
  openInNewTab: false,
  navOrder: 0,
  icon: '',
  layout: 'reading',
  fullscreen: false,
}

const postAdapter: ContentAdapter = {
  load: id => getPostForEdit({ id }).then(res => res.data),
  toMeta: (doc) => {
    const post = doc as Post
    return {
      ...EMPTY_META,
      title: post.title || '',
      description: post.description || '',
      slug: post.slug || '',
      cover: post.cover || '',
      background: post.background ?? EMPTY_BACKGROUND,
      contentTheme: post.contentTheme || '',
      isPrivate: !!post.isPrivate,
      category: post.category ?? null,
      labels: post.labels ?? [],
    }
  },
  update: ({ id, draftContent, content, meta, sessionId, baseDraftVersion, keepalive }) => {
    const patch: Partial<Post> & Pick<Post, 'id'> & { baseDraftVersion?: number } = { id, baseDraftVersion }
    if (draftContent !== undefined)
      patch.draftContent = draftContent
    if (content !== undefined) {
      patch.content = content
      patch.type = 'html'
    }
    // 后端忽略空标题，这里不提交，避免误以为已清空
    if (meta.title !== undefined && meta.title.trim())
      patch.title = meta.title.trim()
    if (meta.description !== undefined)
      patch.description = meta.description
    if (meta.slug !== undefined)
      patch.slug = meta.slug.trim()
    if (meta.cover !== undefined)
      patch.cover = meta.cover
    if (meta.background !== undefined)
      patch.background = meta.background
    if (meta.contentTheme !== undefined)
      patch.contentTheme = meta.contentTheme
    if (meta.isPrivate !== undefined)
      patch.isPrivate = meta.isPrivate
    // 后端约定 categoryId 为 0 表示清空分类，未传表示不修改
    if (meta.category !== undefined)
      patch.categoryId = meta.category?.id ?? 0
    if (meta.labels !== undefined)
      patch.labelIds = meta.labels.map(label => label.id)
    if (keepalive && fitsKeepalive(patch))
      return putContent(`/post/p/${id}`, patch, sessionId)
    return updatePost({ post: patch, editSessionId: sessionId })
  },
  mergeMeta: (doc, meta) => {
    const { showInNav: _showInNav, openInNewTab: _openInNewTab, navOrder: _navOrder, icon: _icon, layout: _layout, fullscreen: _fullscreen, ...rest } = meta
    return { ...(doc as Post), ...rest, slug: meta.slug !== undefined ? meta.slug || null : (doc as Post).slug }
  },
}

const pageAdapter: ContentAdapter = {
  load: id => getPageForEdit({ id }).then(res => res.data),
  toMeta: (doc) => {
    const page = doc as PageModel
    return {
      ...EMPTY_META,
      title: page.title || '',
      description: page.description || '',
      slug: page.slug || '',
      cover: page.cover || '',
      isPrivate: !!page.isPrivate,
      showInNav: !!page.showInNav,
      openInNewTab: !!page.openInNewTab,
      navOrder: page.navOrder || 0,
      icon: page.icon || '',
      layout: page.layout === 'wide' ? 'wide' : 'reading',
      fullscreen: !!page.fullscreen,
    }
  },
  update: ({ id, draftContent, content, meta, sessionId, baseDraftVersion, keepalive }) => {
    const patch: Partial<PageModel> & Pick<PageModel, 'id'> & { baseDraftVersion?: number } = { id, baseDraftVersion }
    if (draftContent !== undefined)
      patch.draftContent = draftContent
    if (content !== undefined) {
      patch.content = content
      patch.type = 'html'
    }
    if (meta.title !== undefined && meta.title.trim())
      patch.title = meta.title.trim()
    if (meta.description !== undefined)
      patch.description = meta.description
    if (meta.slug !== undefined && meta.slug.trim())
      patch.slug = meta.slug.trim()
    if (meta.cover !== undefined)
      patch.cover = meta.cover
    if (meta.isPrivate !== undefined)
      patch.isPrivate = meta.isPrivate
    if (meta.showInNav !== undefined)
      patch.showInNav = meta.showInNav
    if (meta.openInNewTab !== undefined)
      patch.openInNewTab = meta.openInNewTab
    if (meta.navOrder !== undefined)
      patch.navOrder = Number(meta.navOrder) || 0
    if (meta.icon !== undefined)
      patch.icon = meta.icon
    if (meta.layout !== undefined)
      patch.layout = meta.layout
    if (meta.fullscreen !== undefined)
      patch.fullscreen = meta.fullscreen
    if (keepalive && fitsKeepalive(patch))
      return putContent(`/page/p/${id}`, patch, sessionId)
    return updatePage({ page: patch, editSessionId: sessionId })
  },
  mergeMeta: (doc, meta) => {
    const { category: _category, labels: _labels, contentTheme: _contentTheme, ...rest } = meta
    return { ...(doc as PageModel), ...rest }
  },
}

const ADAPTERS: Record<ContentKind, ContentAdapter> = { post: postAdapter, page: pageAdapter }

/**
 * 对元信息中的标题与摘要执行盘古之白排版（标题为纯文本，摘要保留行内代码/Markdown 链接等语法）；
 * 无变化时返回 null，避免触发不必要的状态更新与保存。
 */
export function formatMetaPangu(meta: ContentMeta): ContentMeta | null {
  const title = meta.title ? formatPanguText(meta.title) : meta.title
  const description = meta.description ? formatPanguRichText(meta.description) : meta.description
  if (title === meta.title && description === meta.description)
    return null
  return { ...meta, title, description }
}

/** 只保留与已保存值不同的字段（分类、标签按 id 比较） */
function diffMeta(next: ContentMeta, saved: ContentMeta): Partial<ContentMeta> | null {
  const patch: Partial<ContentMeta> = {}
  for (const key of Object.keys(next) as (keyof ContentMeta)[]) {
    const a = next[key]
    const b = saved[key]
    let same: boolean
    if (key === 'category')
      same = (next.category?.id ?? 0) === (saved.category?.id ?? 0)
    else if (key === 'labels')
      same = next.labels.map(l => l.id).join(',') === saved.labels.map(l => l.id).join(',')
    // 背景是对象，按字段比较，避免重建出的等价对象被当成「有改动」触发多余保存
    else if (key === 'background')
      same = EMPTY_BACKGROUND_KEYS.every(field => (next.background?.[field] ?? null) === (saved.background?.[field] ?? null))
    else
      same = a === b
    if (!same)
      (patch as Record<string, unknown>)[key] = a
  }
  return Object.keys(patch).length ? patch : null
}

/**
 * 服务端草稿是否与本地基线不同步：版本号不同就要按最新草稿合并并重置基线。
 * 只判断「更新」不够：服务端版本号比基线小（如被旧数据写回）时，保存会一直 draft_conflict 而合并永远不触发
 */
export function remoteDraftDiverged(latestVersion: number | undefined, baseVersion: number): boolean {
  return (latestVersion ?? 0) !== baseVersion
}

// 等待进行中的保存 / 合并结束：最多等待约 20 秒（保存请求超时为 10 秒，合并还要拉取最新草稿）
const SAVE_SETTLE_POLL_MS = 50
const SAVE_SETTLE_MAX_POLLS = 400
export async function waitForSaveSettled(busy: () => boolean, pollMs = SAVE_SETTLE_POLL_MS): Promise<void> {
  for (let i = 0; busy() && i < SAVE_SETTLE_MAX_POLLS; i++)
    await new Promise(resolve => setTimeout(resolve, pollMs))
}

export interface EditorUiActions {
  openLink?: () => void
  openAnnotation?: () => void
  openAI?: (options?: AIWriterOpenOptions) => void
  openComponentLibrary?: () => void
  editMath?: (pos: number) => void
  // 打开图标选择器在光标处插入；editIcon 为更换 pos 处的图标
  openIconPicker?: () => void
  editIcon?: (pos: number) => void
}

function matchesRouteId(candidate: ContentDoc | null | undefined, routeId: string): candidate is ContentDoc {
  if (!candidate)
    return false
  return String(candidate.id) === routeId || ('slug' in candidate && Boolean(candidate.slug) && candidate.slug === routeId)
}

/**
 * 文章 / 页面编辑器的共用逻辑：
 * - 创建编辑器实例（共用扩展列表），加载草稿（SSR 已预取且匹配 routeId 时跳过客户端首次拉取并立即申请编辑会话）
 * - 编辑会话（申请 / 检查 / 被接管只读 / 接管）
 * - 与外部 AI 工具同时编辑：保存正文时带上草稿版本号；收到他人保存的事件（或保存被拒绝）时拉取最新草稿，
 *   按块三方合并进编辑器（双方改了同一块时保留本地版本），合并进来的块高亮，之后再保存
 * - 保存状态机 idle | dirty | saving | saved | error：停止输入约 2 秒后自动保存，10 秒定时兜底，⌘S 立即保存
 * - 标题、摘要与设置面板中的元信息与正文走同一保存路径，只提交有变化的字段
 * - 发布：草稿与正文一起提交
 * - AI 写作期间锁定编辑器，保存只提交打开面板时的正文，生成中的预览内容不算作修改，接受后再进入正常的保存流程
 * - 编辑页被 Activity 隐藏（SPA 跳走）时补存并清空草稿，再次显示时重新载入（见下方离开编辑页的 effect）
 */
export function useContentEditor(kind: ContentKind, routeId: string, initialDoc?: ContentDoc | null) {
  const adapter = ADAPTERS[kind]
  const t = useTranslations('Console.editor')
  const componentT = useTranslations('ContentComponents')
  const postEditT = useTranslations('Console.post_edit')
  const operationT = useOperationT()
  const errorMessageT = useErrorMessageT()
  const format = useFormatter()

  const initialMatch = matchesRouteId(initialDoc, routeId) ? initialDoc : null
  const [doc, setDoc] = useState<ContentDoc | null>(null)
  const [pendingDoc, setPendingDoc] = useState<ContentDoc | null>(() => initialMatch)
  const [loadFailed, setLoadFailed] = useState(false)
  const [meta, setMetaState] = useState<ContentMeta>(() => (initialMatch ? adapter.toMeta(initialMatch) : EMPTY_META))
  const [savedMeta, setSavedMeta] = useState<ContentMeta>(() => (initialMatch ? adapter.toMeta(initialMatch) : EMPTY_META))
  const [contentDirty, setContentDirty] = useState(false)
  // 本次打开编辑器后是否保存过修改（自动保存也算），决定能否“放弃本次修改”
  const [changedSinceOpen, setChangedSinceOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
  const [publishing, setPublishing] = useState(false)
  // 已保存的草稿与已发布的正文，用于判断“有未发布的修改”
  const [savedHtml, setSavedHtml] = useState<string | null>(null)
  const [publishedHtml, setPublishedHtml] = useState<string | null>(null)
  // 手动保存或发布前自动执行盘古之白（默认关闭，持久化到 localStorage）
  const [autoFormatPanguOnSave, setAutoFormatPanguState] = useState(false)
  const autoFormatPanguRef = useRef(false)
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(AUTO_PANGU_STORAGE_KEY) === '1'
      autoFormatPanguRef.current = stored
      setAutoFormatPanguState(stored)
    }
    catch {}
  }, [])
  const setAutoFormatPanguOnSave = useCallback((next?: boolean) => {
    setAutoFormatPanguState((prev) => {
      const value = next ?? !prev
      autoFormatPanguRef.current = value
      try {
        if (value)
          window.localStorage.setItem(AUTO_PANGU_STORAGE_KEY, '1')
        else
          window.localStorage.removeItem(AUTO_PANGU_STORAGE_KEY)
      }
      catch {}
      return value
    })
  }, [])

  // 同一内容同时只允许最新打开的编辑页保存，被顶掉后只读；有 SSR 初始文档时提前用其 id 申请编辑会话
  const editSession = useEditSession(kind, doc?.id ?? pendingDoc?.id ?? 0)
  const { sessionId, status: sessionStatus, markTakenOver, check: checkEditSession } = editSession
  const isTakenOver = sessionStatus === 'taken_over'
  // 被顶掉或会话申请中不保存；申请失败时（如后端未更新）退化为不带会话保存
  const canSave = Boolean(doc) && (sessionStatus === 'active' || sessionStatus === 'error')

  // 供工具栏等 UI 注册弹层打开函数，快捷键通过它打开链接 / 注释编辑
  const uiActionsRef = useRef<EditorUiActions>({})

  // ---------- 编辑器 ----------
  // 图片与视频共用一个上传入口（上传占位块、粘贴 / 拖入图片都走这里），失败提示按媒体类型区分；onProgress / signal 用于上传进度与取消
  // 大小限制在这里统一按压缩后的文件校验：图片先按默认档位压缩（uploadFile 会复用同一结果），超限时提示并返回空地址
  // 取消（占位块被删除、撤销、离开编辑页）由 uploadFile 处理：没传完时中断请求，已传完时等响应后删掉刚保存的文件
  // 进行中的上传数用于离开前确认（见 hasActiveUploads）
  const activeUploadsRef = useRef(0)
  const uploadMedia = useCallback(async (input: File, onProgress?: (event: { progress: number }) => void, signal?: AbortSignal) => {
    if (signal?.aborted)
      return ''
    const video = input.type.startsWith('video/')
    activeUploadsRef.current++
    try {
      const prepared = await compressImage(input, DEFAULT_COMPRESS_LEVEL)
      const maxSize = video ? MAX_VIDEO_FILE_SIZE : MAX_FILE_SIZE
      if (prepared.size > maxSize) {
        toast.error(t(video ? 'upload_video_too_large' : 'upload_image_too_large', { name: input.name, size: formatDataSize({ size: maxSize }) }))
        return ''
      }
      if (signal?.aborted)
        return ''
      const res = await uploadFile({
        file: input,
        onProgress: progress => onProgress?.({ progress }),
        signal,
      })
      return res.data.url
    }
    catch (error) {
      // 主动取消不提示
      if (!signal?.aborted) {
        const message = errorMessageT(error)
        const title = postEditT(video ? 'video_upload_failed' : 'image_upload_failed')
        toast.error(message ? `${title}: ${message}` : title)
      }
      return ''
    }
    finally {
      activeUploadsRef.current--
    }
  }, [t, postEditT, errorMessageT])
  const hasActiveUploads = useCallback(() => activeUploadsRef.current > 0, [])

  // 扩展只创建一次，文案与回调通过 ref 读取最新值
  const latestRef = useRef({ t, format, uploadMedia })
  latestRef.current = { t, format, uploadMedia }
  const slashItems = useMemo(
    () => buildSlashItems(t, componentT, date => format.dateTime(date, { dateStyle: 'long' }), () => uiActionsRef.current.openAI?.({ mode: 'write' }), () => uiActionsRef.current.openComponentLibrary?.(), () => uiActionsRef.current.openIconPicker?.()),
    [t, componentT, format],
  )
  const slashItemsRef = useRef(slashItems)
  slashItemsRef.current = slashItems

  const extensions = useMemo(() => createContentExtensions({
    upload: (file, onProgress, signal) => latestRef.current.uploadMedia(file, onProgress, signal),
    placeholder: ({ nodeName, level }) => nodeName === 'heading'
      ? latestRef.current.t('heading_placeholder', { level: level ?? 1 })
      : latestRef.current.t('body_placeholder'),
    getSlashItems: query => filterSlashItems(slashItemsRef.current, query),
    onOpenLink: () => uiActionsRef.current.openLink?.(),
    onOpenAnnotation: () => uiActionsRef.current.openAnnotation?.(),
    onOpenAI: () => uiActionsRef.current.openAI?.(),
    onEditMath: pos => uiActionsRef.current.editMath?.(pos),
    onEditIcon: pos => uiActionsRef.current.editIcon?.(pos),
  }), [])

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editable: false,
    editorProps: {
      attributes: {
        'autocomplete': 'off',
        'autocorrect': 'off',
        'autocapitalize': 'off',
        'spellcheck': 'false',
        'aria-label': kind === 'post' ? postEditT('editor_aria_label') : postEditT('page_editor_aria_label'),
        // content-body：与前台正文共用内容主题样式，主题由外壳通过 data-content-theme 切换
        'class': 'neo-editor-content content-body prose max-w-none dark:prose-invert pangu-autospace',
      },
    },
    extensions,
  }, [])

  // 拖入不支持的文件时提示（拖入处理见 image-paste-extension.ts）
  useEffect(() => {
    if (!editor || editor.isDestroyed)
      return
    editor.storage.imagePaste.onUnsupportedFiles = (files) => {
      toast.error(latestRef.current.t('upload_unsupported_file', { names: files.map(file => file.name).join(', ') }))
    }
  }, [editor])

  // ---------- 加载 ----------
  // 合并的基线：本地上次与服务端同步（载入、保存成功、合并）时的草稿版本号与正文
  const baseVersionRef = useRef(0)
  const baseDocRef = useRef<PMNode | null>(null)
  // 编辑器里的内容是否还不代表草稿：尚未载入，或编辑页被 Activity 隐藏过（隐藏时 tiptap 销毁编辑器，再次显示时换成一个空的新编辑器）。
  // 为 true 时不从编辑器读取正文保存、不合并他人的修改，直到重新载入（applyDoc）
  const editorStaleRef = useRef(true)
  // 离开（隐藏 / 卸载）编辑页时补存的请求：再次显示时等它结束再载入，避免载入到补存前的草稿、
  // 或重新申请的编辑会话让这次补存被当成「已被接管」拒绝
  const leaveFlushRef = useRef<Promise<boolean> | null>(null)
  // 编辑事件是否已连上过：首次连上的 ready 不处理（内容刚载入），见下方 useEditEvents
  const eventsConnectedRef = useRef(false)
  // SSR 传入的初始文档引用与是否已真实离开过编辑页（用于区分 StrictMode 首次双挂载与 Activity 隐藏后再显示）
  const initialDocRef = useRef<ContentDoc | null>(initialMatch)
  const leftAfterLoadRef = useRef(false)

  const applyDoc = useCallback((next: ContentDoc, ed: Editor) => {
    const draft = next.draftContent || next.content || ''
    // 载入内容不进入撤销历史，避免撤销到空文档后被自动保存成空草稿
    ed.chain().setMeta('addToHistory', false).setContent(draft, { emitUpdate: false }).run()
    // 清空撤销历史：恢复版本、放弃修改或接管后，撤销不能再回到载入前的内容
    ed.view.updateState(EditorState.create({ doc: ed.state.doc, plugins: ed.state.plugins }))
    baseVersionRef.current = next.draftVersion ?? 0
    baseDocRef.current = ed.state.doc
    const html = ed.getHTML()
    setSavedHtml(html)
    // 尚未首次发布的草稿没有已发布正文；否则草稿与正文一致时视为已发布
    const isPostDraft = 'isDraft' in next && Boolean(next.isDraft)
    setPublishedHtml(isPostDraft ? '' : (!next.draftContent || next.draftContent === next.content ? html : next.content))
    const nextMeta = adapter.toMeta(next)
    setMetaState(nextMeta)
    setSavedMeta(nextMeta)
    setContentDirty(false)
    setSaveError(null)
    setChangedSinceOpen(false)
    setDoc(next)
    editorStaleRef.current = false
    initialDocRef.current = null
  }, [adapter])

  const load = useCallback(() => {
    setLoadFailed(false)
    const leaveFlush = leaveFlushRef.current
    leaveFlushRef.current = null
    Promise.resolve(leaveFlush)
      .catch(() => false)
      .then(() => adapter.load(routeId))
      .then((res) => {
        if (!res)
          throw new Error('not found')
        setPendingDoc(res)
      })
      .catch(() => setLoadFailed(true))
  }, [adapter, routeId])

  useEffect(() => {
    const seed = initialDocRef.current
    if (!leftAfterLoadRef.current && !leaveFlushRef.current && matchesRouteId(seed, routeId)) {
      setLoadFailed(false)
      setPendingDoc(seed)
      return
    }
    load()
  }, [load, routeId])

  // 编辑器与数据都就绪后写入内容（只在加载时写入一次，之后修改元信息不会覆盖正文）
  useEffect(() => {
    if (!editor || !pendingDoc)
      return
    const timer = window.setTimeout(() => {
      applyDoc(pendingDoc, editor)
      setPendingDoc(null)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [editor, pendingDoc, applyDoc])

  // 被其他编辑会话顶掉后只读
  const readOnly = !doc || isTakenOver
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  // AI 写作进行中（输入要求、生成、等待确认）：锁定编辑器，避免生成位置失效或保存半成品
  const [aiBusy, setAiBusyState] = useState(false)
  const aiBusyRef = useRef(false)
  useEffect(() => {
    // 不触发 update 事件，避免切换锁定时被误判为正文修改
    if (editor && !editor.isDestroyed)
      editor.setEditable(!readOnly && !aiBusy, false)
  }, [editor, readOnly, aiBusy])

  // ---------- 保存 ----------
  const metaRef = useRef(meta)
  metaRef.current = meta
  const savedMetaRef = useRef(savedMeta)
  savedMetaRef.current = savedMeta
  const savedHtmlRef = useRef(savedHtml)
  savedHtmlRef.current = savedHtml
  const savingRef = useRef(false)
  const pendingSaveRef = useRef(false)
  const pendingManualSaveRef = useRef(false)
  // 合并他人修改的状态（见下方 syncRemote）：进行中、期间又有新事件，以及最近一次远端保存来自哪个外部 AI 工具
  const syncingRef = useRef(false)
  const pendingSyncRef = useRef(false)
  const remoteActorRef = useRef<string | undefined>(undefined)
  // 保存失败的元信息快照：未再修改前自动保存不再重复提交，避免持续报错（如 slug 冲突）
  const failedMetaRef = useRef<string | null>(null)
  const autosaveTimerRef = useRef<number | null>(null)
  // 保存进行中又有新修改时，保存结束后重新安排一次自动保存
  const scheduleAutosaveRef = useRef<() => void>(() => {})
  // 编辑页已卸载或被隐藏（SPA 跳走）：不再安排定时器，未保存的修改由离开时的 flushSave 立即提交；
  // 编辑器随后会被销毁（销毁后无法再取 HTML），离开时先取下正文快照交给这次保存
  const unmountedRef = useRef(false)
  // AI 写作期间编辑器里是生成中的预览：打开面板时留下当时的正文，这期间的保存（含离开时的补存）提交它
  const aiBaseRef = useRef<SavedContent | null>(null)

  const metaDirty = useMemo(() => diffMeta(meta, savedMeta) !== null, [meta, savedMeta])
  const isDirty = contentDirty || metaDirty
  const isDirtyRef = useRef(isDirty)
  isDirtyRef.current = isDirty

  /** 在当前正文文档及标题/摘要上执行盘古之白排版（正文单步可 Ctrl+Z 撤销）；无变更或只读/锁定时返回 false */
  const formatPangu = useCallback((): boolean => {
    if (!editor || editor.isDestroyed || editorStaleRef.current || readOnlyRef.current || aiBusyRef.current)
      return false
    const bodyChanged = formatEditorPangu(editor)
    const nextMeta = formatMetaPangu(metaRef.current)
    if (nextMeta) {
      // 同步刷新 metaRef，确保紧随其后的手动保存 / 发布立即读到排版后的标题与摘要
      metaRef.current = nextMeta
      setMetaState(nextMeta)
      scheduleAutosaveRef.current()
    }
    return bodyChanged || nextMeta !== null
  }, [editor])

  // 草稿冲突时合并最新草稿（定义见下方），保存失败后调用
  const syncRemoteRef = useRef<() => Promise<void>>(async () => {})
  const saveRef = useRef<(options?: { manual?: boolean, flush?: boolean, keepalive?: boolean, content?: SavedContent, retryFailedMeta?: boolean }) => Promise<boolean>>(async () => false)
  // content：要保存的正文快照（离开编辑页时编辑器随后会被销毁，由调用方先取下）；未传时读取编辑器，AI 写作中读取打开面板时的正文
  // retryFailedMeta：重新提交上次保存失败的元信息（点返回离开前用：自动保存会跳过它，不重试的话会当作没有修改直接离开，丢掉这些修改）
  const save = useCallback(async ({ manual = false, flush = false, keepalive = false, content, retryFailedMeta = false }: { manual?: boolean, flush?: boolean, keepalive?: boolean, content?: SavedContent, retryFailedMeta?: boolean } = {}): Promise<boolean> => {
    if (!doc || !canSave)
      return false
    // 自动保存遇到输入法正在组字（拼音/假名尚未上屏）时延后：等组字结束后统一提交，避免截断半成品草稿
    if (!manual && !flush && !keepalive && !content && editor && !editor.isDestroyed && editor.view?.composing) {
      scheduleAutosaveRef.current()
      return false
    }
    // 正在合并他人的修改或已有保存在途：先挂起请求，等当前合并/保存结束后再执行，避免提前执行 formatPangu 伪造三方合并冲突
    if (syncingRef.current || savingRef.current) {
      pendingSaveRef.current = true
      if (manual)
        pendingManualSaveRef.current = true
      return false
    }
    // 仅在手动保存（严禁在自动保存、离开补存/keepalive 卸载保存中触发）且开启开关时，在快照前执行盘古之白
    if (manual && !flush && !keepalive && !content && !aiBusyRef.current && autoFormatPanguRef.current) {
      formatPangu()
    }
    const source = content ?? (aiBusyRef.current ? aiBaseRef.current : null)
    // 编辑器在保存过程中可能被销毁（离开编辑页），此时读不到内容
    const readContent = (): SavedContent | null => source ?? (editor && !editor.isDestroyed && !editorStaleRef.current ? snapshotContent(editor) : null)
    const current = aiBusyRef.current && !source ? null : readContent()
    if (!current)
      return false
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    const { html, doc: savedDoc } = current
    const contentChanged = html !== savedHtmlRef.current
    const currentMeta = metaRef.current
    let patch = diffMeta(currentMeta, savedMetaRef.current)
    const metaKey = patch ? JSON.stringify(patch) : null
    if (!manual && !retryFailedMeta && metaKey && metaKey === failedMetaRef.current)
      patch = null
    if (!manual && !contentChanged && !patch) {
      setContentDirty(false)
      return true
    }

    savingRef.current = true
    setSaving(true)
    // 手动保存时总是提交草稿（与旧版“存草稿”一致）
    const submitDraft = contentChanged || manual
    try {
      const res = await adapter.update({
        id: doc.id,
        draftContent: submitDraft ? html : undefined,
        meta: patch ?? {},
        sessionId,
        baseDraftVersion: submitDraft ? baseVersionRef.current : undefined,
        keepalive,
      })
      // 只有提交了正文时版本号才是本次保存的；只改元信息时不更新基线
      if (submitDraft) {
        baseVersionRef.current = res.data.draftVersion
        baseDocRef.current = savedDoc
      }
      setSavedHtml(html)
      savedHtmlRef.current = html
      if (patch) {
        const appliedPatch = patch
        // 同步更新 ref：卸载后不再重新渲染，紧接着的补存要据此判断哪些字段已保存
        savedMetaRef.current = { ...savedMetaRef.current, ...appliedPatch }
        setSavedMeta(prev => ({ ...prev, ...appliedPatch }))
        setDoc(prev => (prev ? adapter.mergeMeta(prev, appliedPatch) : prev))
      }
      failedMetaRef.current = null
      setSaveError(null)
      setLastSavedAt(new Date())
      setChangedSinceOpen(true)
      if (readContent()?.html === html)
        setContentDirty(false)
      if (manual)
        toast.success(operationT('save_success'))
      return true
    }
    catch (error) {
      // 已被其他编辑会话接管，切换为只读并提示
      if (isEditSessionConflict(error)) {
        markTakenOver()
        return false
      }
      // 草稿在此期间被他人（外部 AI 工具）改过：合并最新草稿后会重新安排保存
      if (isDraftConflict(error)) {
        // 已离开编辑页：编辑器不在了，无法合并，只能提示保存失败
        if (unmountedRef.current) {
          toast.error(operationT('save_failed'))
          return false
        }
        pendingSaveRef.current = true
        void syncRemoteRef.current()
        return false
      }
      const message = errorMessageT(error)
      if (metaKey)
        failedMetaRef.current = metaKey
      setSaveError(message || operationT('save_failed'))
      toast.error(message ? `${operationT('save_failed')}: ${message}` : operationT('save_failed'))
      return false
    }
    finally {
      savingRef.current = false
      setSaving(false)
      if (pendingManualSaveRef.current && !readOnlyRef.current && !unmountedRef.current) {
        pendingManualSaveRef.current = false
        pendingSaveRef.current = false
        void saveRef.current({ manual: true })
      }
      else if (pendingSaveRef.current) {
        pendingSaveRef.current = false
        scheduleAutosaveRef.current()
      }
    }
  }, [editor, doc, canSave, adapter, sessionId, operationT, errorMessageT, markTakenOver, formatPangu])

  saveRef.current = save

  // 离开编辑页前（隐藏/关闭标签页、点返回、SPA 跳走卸载）把待保存的修改立即写入，不让防抖窗口内的编辑丢掉
  // 返回 false 表示保存失败，调用方据此不跳转；其余情况（包括生成中/只读）一律允许离开
  // keepalive：页面隐藏 / 关闭时用 keepalive 请求发出，标签页关闭后请求仍会送达
  // content：离开编辑页时取下的正文快照（见 save）
  // retryFailedMeta：见 save
  const flushSave = useCallback(async ({ keepalive = false, content, retryFailedMeta = false }: { keepalive?: boolean, content?: SavedContent, retryFailedMeta?: boolean } = {}): Promise<boolean> => {
    // 只读 / 无会话时没有可立即保存的内容；AI 写作中保存打开面板时的正文
    if (!canSave)
      return true
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    // 先取下当前的 save 再等待：等待期间编辑页可能已隐藏 / 卸载，编辑器被销毁后重新渲染，saveRef 会换成 editor 为 null、
    // 草稿已清空的闭包，再读 saveRef 会直接放弃这次保存
    const saveNow = saveRef.current
    // 已有保存 / 合并在进行：等它结束后接着保存剩下的修改，不依赖结束后的定时器（卸载后定时器不再安排）
    if (savingRef.current || syncingRef.current)
      await waitForSaveSettled(() => savingRef.current || syncingRef.current)
    // 是否真有修改由 save 比较正文与已保存的内容判断（卸载后不再渲染，isDirtyRef 可能是旧值），没有修改时不发请求
    return saveNow({ flush: true, keepalive, content, retryFailedMeta })
  }, [canSave])
  const flushSaveRef = useRef(flushSave)
  flushSaveRef.current = flushSave

  // 停止输入一段时间后自动保存
  const scheduleAutosave = useCallback(() => {
    if (unmountedRef.current)
      return
    if (autosaveTimerRef.current)
      window.clearTimeout(autosaveTimerRef.current)
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null
      void saveRef.current()
    }, AUTOSAVE_DEBOUNCE_MS)
  }, [])
  scheduleAutosaveRef.current = scheduleAutosave

  // 离开编辑页（SPA 跳走、浏览器后退；开启 Cache Components 后页面不卸载，而是被 Activity 隐藏）时立即提交防抖窗口内的修改：
  // 已发出的请求不会因 SPA 跳转中断。隐藏后 tiptap 会销毁编辑器，再次显示时换成空的新编辑器，所以这里同时清空草稿并标记待重新载入：
  // 再次显示时载入 effect 重新执行，等这次补存结束后取最新草稿；载入完成前编辑器只读、不保存、不合并他人的修改（否则会用空正文三方合并）
  const editorRef = useRef(editor)
  editorRef.current = editor
  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      pendingManualSaveRef.current = false
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current)
        autosaveTimerRef.current = null
      }
      const ed = editorRef.current
      if (!editorStaleRef.current) {
        leftAfterLoadRef.current = true
        // AI 写作中编辑器里是生成中的预览，补存打开面板时的正文
        const content = aiBusyRef.current
          ? aiBaseRef.current
          : (ed && !ed.isDestroyed ? snapshotContent(ed) : null)
        if (content)
          leaveFlushRef.current = flushSaveRef.current({ content })
      }
      editorStaleRef.current = true
      baseDocRef.current = null
      // 再次显示后重新连上编辑事件时，第一次 ready 同样不处理（内容随后重新载入）
      eventsConnectedRef.current = false
      // AI 面板随编辑器一起卸载、不会再通知结束：解除锁定，否则重新载入后一直无法保存
      aiBusyRef.current = false
      aiBaseRef.current = null
      setAiBusyState(false)
      setPendingDoc(null)
      setDoc(null)
    }
  }, [])

  // 正文变化：标记未保存并安排自动保存（IME 组字期间只标记脏状态，等 compositionend 后再启动防抖）
  useEffect(() => {
    if (!editor)
      return
    const onUpdate = ({ transaction }: { transaction: { getMeta: (key: string) => unknown } }) => {
      // AI 生成中的预览内容、合并进来的他人修改不算作本地修改
      if (transaction.getMeta(AI_PREVIEW_META) || transaction.getMeta(REMOTE_SYNC_META))
        return
      setContentDirty(true)
      if (!editor.isDestroyed && editor.view?.composing)
        return
      scheduleAutosave()
    }
    const onCompositionEnd = () => {
      if (isDirtyRef.current)
        scheduleAutosave()
    }
    const dom = !editor.isDestroyed ? editor.view?.dom : null
    editor.on('update', onUpdate)
    dom?.addEventListener('compositionend', onCompositionEnd)
    return () => {
      editor.off('update', onUpdate)
      dom?.removeEventListener('compositionend', onCompositionEnd)
    }
  }, [editor, scheduleAutosave])

  const setAiBusy = useCallback((busy: boolean) => {
    // 打开 AI 面板时（预览写入编辑器之前）留下当前正文：面板打开期间的保存与离开时的补存都提交它，
    // 并立即保存一次，打开面板前还在防抖窗口内的修改不会因为面板打开、随后离开编辑页而丢失
    if (busy && !aiBusyRef.current)
      aiBaseRef.current = editor && !editor.isDestroyed && !editorStaleRef.current ? snapshotContent(editor) : null
    if (!busy)
      aiBaseRef.current = null
    aiBusyRef.current = busy
    setAiBusyState(busy)
    if (busy && aiBaseRef.current)
      void flushSaveRef.current()
    // 立即锁定，随后的高亮事务即可让气泡菜单等按只读状态隐藏
    if (editor && !editor.isDestroyed)
      editor.setEditable(!readOnly && !busy, false)
    // 会话期间延后的合并与跳过的自动保存在结束后补上
    if (!busy && pendingSyncRef.current)
      void syncRemoteRef.current()
    else if (!busy && isDirtyRef.current)
      scheduleAutosave()
  }, [editor, readOnly, scheduleAutosave])

  const updateMeta = useCallback((patch: Partial<ContentMeta>) => {
    if (readOnly)
      return
    setMetaState(prev => ({ ...prev, ...patch }))
    scheduleAutosave()
  }, [readOnly, scheduleAutosave])

  // 定时兜底：有修改则保存，没有修改时只检查编辑会话是否仍有效
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (isDirtyRef.current)
        void saveRef.current()
      else
        checkEditSession()
    }, AUTOSAVE_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [checkEditSession])

  // ⌘S / Ctrl+S 立即保存
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveRef.current({ manual: true })
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // 有未保存修改或上传进行中时关闭标签页前提示（关闭后上传会中断）
  const hasUnsavedChanges = useCallback(() => isDirtyRef.current || savingRef.current || activeUploadsRef.current > 0, [])
  useUnsavedChangesWarning(hasUnsavedChanges)

  // ---------- 合并他人的修改 ----------
  // 他人（外部 AI 工具）保存后拉取最新草稿，按块三方合并进编辑器；本地有未保存的修改时合并后再保存
  // 进行中的保存、输入法组字结束后再合并；编辑器内 AI 写作进行中时延后到结束
  const waitForIdle = useCallback(async () => {
    for (let i = 0; (savingRef.current || editor?.view.composing) && i < 300; i++)
      await new Promise(resolve => window.setTimeout(resolve, 100))
  }, [editor])
  const syncRemote = useCallback(async () => {
    // 内容尚未（重新）载入：编辑器是空的，不能拿它和基线三方合并
    if (!editor || !doc || editorStaleRef.current)
      return
    if (syncingRef.current || aiBusyRef.current) {
      pendingSyncRef.current = true
      return
    }
    syncingRef.current = true
    try {
      do {
        pendingSyncRef.current = false
        await waitForIdle()
        const latest = await adapter.load(routeId).catch(() => null)
        if (!latest || editor.isDestroyed || editorStaleRef.current || !baseDocRef.current)
          break
        // 拉取期间开始了编辑器内 AI 写作：结束后再合并
        if (aiBusyRef.current) {
          pendingSyncRef.current = true
          break
        }
        // 正文：草稿版本与本地基线不同时合并（只改了元信息时版本不变，正文不用合并）
        let result: ReturnType<typeof mergeRemoteContent> | null = null
        if (remoteDraftDiverged(latest.draftVersion, baseVersionRef.current)) {
          await waitForIdle()
          if (editor.isDestroyed || editorStaleRef.current || !baseDocRef.current)
            break
          result = mergeRemoteContent(editor, baseDocRef.current, latest.draftContent || latest.content || '')
          baseDocRef.current = result.remoteDoc
          baseVersionRef.current = latest.draftVersion ?? 0
          // 没有本地修改时合并后与远端一致；有本地修改时以远端为已保存的内容，之后保存合并结果
          const remoteHtml = result.localChanged ? getHTMLFromFragment(result.remoteDoc.content, editor.schema) : editor.getHTML()
          setSavedHtml(remoteHtml)
          savedHtmlRef.current = remoteHtml
          const isPostDraft = 'isDraft' in latest && Boolean(latest.isDraft)
          setPublishedHtml(isPostDraft ? '' : (!latest.draftContent || latest.draftContent === latest.content ? remoteHtml : latest.content))
          setContentDirty(result.localChanged || result.conflicts > 0)
          if (result.localChanged)
            pendingSaveRef.current = true
        }
        // 元信息：本地未保存的字段保留本地值，其余采用远端的值
        const remoteMeta = adapter.toMeta(latest)
        const localMetaPatch = diffMeta(metaRef.current, savedMetaRef.current)
        setMetaState({ ...remoteMeta, ...localMetaPatch })
        setSavedMeta(remoteMeta)
        setDoc(latest)
        if (localMetaPatch)
          pendingSaveRef.current = true
        if (!result)
          continue
        // 只读（被接管）时由提示条说明，不再弹出提示
        if (!readOnlyRef.current && result.ranges.length > 0) {
          const first = result.ranges[0].from
          toast(t('remote.merged', { name: remoteActorRef.current || t('remote.someone'), count: result.ranges.length }), {
            action: {
              label: t('remote.view'),
              onClick: () => {
                const dom = editor.view.nodeDOM(first)
                if (dom instanceof HTMLElement)
                  dom.scrollIntoView({ block: 'center', behavior: 'smooth' })
              },
            },
          })
        }
        if (!readOnlyRef.current && result.conflicts > 0)
          toast.warning(t('remote.conflict', { count: result.conflicts }))
      } while (pendingSyncRef.current)
    }
    finally {
      syncingRef.current = false
      if (pendingManualSaveRef.current && !readOnlyRef.current && !unmountedRef.current) {
        pendingManualSaveRef.current = false
        pendingSaveRef.current = false
        void saveRef.current({ manual: true })
      }
      else if (pendingSaveRef.current && !readOnlyRef.current) {
        pendingSaveRef.current = false
        scheduleAutosaveRef.current()
      }
    }
  }, [editor, doc, adapter, routeId, waitForIdle, t])
  syncRemoteRef.current = syncRemote

  // 编辑事件：他人保存（版本比本地新）或可能错过事件（重连、resync）时合并最新草稿；会话变化时尽快发现被接管
  // 首次连上的 ready 不处理（内容刚载入）
  useEditEvents(kind, doc?.id ?? 0, (event: EditEvent) => {
    if (event.type === 'ready' && !eventsConnectedRef.current) {
      eventsConnectedRef.current = true
      return
    }
    if (event.type === 'session') {
      checkEditSession()
      return
    }
    // 持有会话时，不是外部 AI 工具的保存只可能是自己的（其他编辑页会先顶掉本页），不用处理；
    // 外部 AI 工具只改元信息时版本号不变，仍要同步元信息
    if (event.type === 'saved' && !event.apiTokenName && !readOnlyRef.current)
      return
    if (event.type === 'saved')
      remoteActorRef.current = event.apiTokenName
    void syncRemote()
  })

  // ---------- 发布 ----------
  const publish = useCallback(async (): Promise<boolean> => {
    if (!editor || !doc || !canSave || publishing || aiBusyRef.current)
      return false
    const currentMeta = metaRef.current
    if (!currentMeta.title.trim()) {
      toast.error(postEditT('title_required'))
      return false
    }
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    setPublishing(true)
    try {
      // 等待飞行中的自动保存或远端合并先落定，避免用过期 baseDraftVersion 自冲突触发伪 409
      if (savingRef.current || syncingRef.current)
        await waitForSaveSettled(() => savingRef.current || syncingRef.current)
      if (!editor || editor.isDestroyed || editorStaleRef.current || readOnlyRef.current || aiBusyRef.current)
        return false

      // 开启自动盘古之白时，在发布快照前先格式化正文，并清掉事务派发顺带安排的防抖自动保存
      if (autoFormatPanguRef.current)
        formatPangu()
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current)
        autosaveTimerRef.current = null
      }

      // 正在上传的占位块不发布（与保存一致）
      const latestMeta = metaRef.current
      const { html, doc: savedDoc } = snapshotContent(editor)
      const patch = diffMeta(latestMeta, savedMetaRef.current)
      const res = await adapter.update({ id: doc.id, draftContent: html, content: html, meta: patch ?? {}, sessionId, baseDraftVersion: baseVersionRef.current })
      baseVersionRef.current = res.data.draftVersion
      baseDocRef.current = savedDoc
      setSavedHtml(html)
      savedHtmlRef.current = html
      setPublishedHtml(html)
      if (patch) {
        const appliedPatch = patch
        savedMetaRef.current = { ...savedMetaRef.current, ...appliedPatch }
        setSavedMeta(prev => ({ ...prev, ...appliedPatch }))
        setDoc(prev => (prev ? adapter.mergeMeta(prev, appliedPatch) : prev))
      }
      setDoc(prev => (prev ? { ...prev, content: html, draftContent: html, ...('isDraft' in prev ? { isDraft: false } : {}) } : prev))
      failedMetaRef.current = null
      setSaveError(null)
      setLastSavedAt(new Date())
      setChangedSinceOpen(true)
      if (snapshotContent(editor).html === html)
        setContentDirty(false)
      toast.success(operationT('publish_success'))
      return true
    }
    catch (error) {
      if (isEditSessionConflict(error)) {
        markTakenOver()
        return false
      }
      // 草稿刚被他人改过：合并后请作者确认再发布，不直接发布合并后的内容
      if (isDraftConflict(error)) {
        await syncRemoteRef.current()
        toast.warning(t('remote.publish_conflict'))
        return false
      }
      if (!unmountedRef.current && !readOnlyRef.current && !editor.isDestroyed && snapshotContent(editor).html !== savedHtmlRef.current)
        scheduleAutosaveRef.current()
      const message = errorMessageT(error)
      toast.error(message ? `${operationT('publish_failed')}: ${message}` : operationT('publish_failed'))
      return false
    }
    finally {
      setPublishing(false)
    }
  }, [editor, doc, canSave, publishing, adapter, sessionId, operationT, postEditT, errorMessageT, markTakenOver, t, formatPangu])

  // ---------- 接管 ----------
  // 重新申请会话并加载服务端最新内容（本地未保存的内容以服务端为准）
  const takeOver = useCallback(async () => {
    if (!editor || !(await editSession.takeOver()))
      return
    const latest = await adapter.load(routeId).catch(() => null)
    if (!latest) {
      toast.error(postEditT('load_failed'))
      return
    }
    applyDoc(latest, editor)
  }, [editor, editSession, adapter, routeId, postEditT, applyDoc])

  // ---------- 版本：放弃修改 / 恢复版本 ----------
  // 先停掉待执行的自动保存并等进行中的保存结束，再在服务端恢复，最后重新载入（本地未保存的修改一并丢弃）
  // 出错时抛出，由确认弹窗统一提示；编辑会话被接管时切换为只读
  // changed：执行后内容是否可能与编辑起点不同（恢复版本、放弃未发布的修改后仍可“放弃本次修改”回到起点）
  const runRevisionAction = useCallback(async (action: () => Promise<unknown>, changed: boolean) => {
    if (!editor || !doc || aiBusyRef.current)
      return
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    pendingSaveRef.current = false
    pendingManualSaveRef.current = false
    for (let i = 0; savingRef.current && i < 100; i++)
      await new Promise(resolve => window.setTimeout(resolve, 50))
    try {
      await action()
    }
    catch (error) {
      if (isEditSessionConflict(error))
        markTakenOver()
      throw error
    }
    const latest = await adapter.load(routeId)
    if (!latest)
      throw new Error(postEditT('load_failed'))
    applyDoc(latest, editor)
    setChangedSinceOpen(changed)
    setLastSavedAt(new Date())
  }, [editor, doc, adapter, routeId, applyDoc, markTakenOver, postEditT])

  const baseRevisionId = editSession.baseRevisionId
  /** 放弃本次修改：正文与元信息恢复到打开编辑器时的版本 */
  const revertSession = useCallback(() => runRevisionAction(async () => {
    if (doc && baseRevisionId)
      await restoreRevision({ target: kind, id: doc.id, revisionId: baseRevisionId, sessionId })
  }, false), [runRevisionAction, doc, baseRevisionId, kind, sessionId])
  /** 放弃未发布的修改：正文草稿恢复为已发布的正文 */
  const discardUnpublished = useCallback(() => runRevisionAction(async () => {
    if (doc)
      await discardDraft({ target: kind, id: doc.id, sessionId })
  }, true), [runRevisionAction, doc, kind, sessionId])
  /** 恢复为指定的历史版本（写入草稿，不直接发布） */
  const restoreToRevision = useCallback((revisionId: number) => runRevisionAction(async () => {
    if (doc)
      await restoreRevision({ target: kind, id: doc.id, revisionId, sessionId })
  }, true), [runRevisionAction, doc, kind, sessionId])
  /** 删除历史版本（单个或批量），不影响正文；出错时抛出，编辑会话被接管时切换为只读 */
  const deleteRevisions = useCallback(async (revisionIds: number[]) => {
    if (!doc || revisionIds.length === 0)
      return
    try {
      if (revisionIds.length === 1)
        await deleteRevision({ target: kind, id: doc.id, revisionId: revisionIds[0], sessionId })
      else
        await batchDeleteRevisions({ target: kind, id: doc.id, revisionIds, sessionId })
    }
    catch (error) {
      if (isEditSessionConflict(error))
        markTakenOver()
      throw error
    }
  }, [doc, kind, sessionId, markTakenOver])

  // ---------- 派生状态 ----------
  let saveState: SaveState = 'idle'
  if (saving)
    saveState = 'saving'
  else if (saveError && isDirty)
    saveState = 'error'
  else if (isDirty)
    saveState = 'dirty'
  else if (lastSavedAt)
    saveState = 'saved'

  const isUnpublished = kind === 'post' && Boolean(doc && 'isDraft' in doc && doc.isDraft)
  const hasUnpublishedChanges = isUnpublished || contentDirty || (savedHtml !== null && publishedHtml !== null && savedHtml !== publishedHtml)

  return {
    kind,
    doc,
    loadState: loadFailed ? 'error' as const : doc ? 'ready' as const : 'loading' as const,
    reload: load,
    editor,
    meta,
    updateMeta,
    saveState,
    saveError,
    lastSavedAt,
    save,
    flushSave,
    canSave,
    hasActiveUploads,
    publish,
    publishing,
    isUnpublished,
    hasUnpublishedChanges,
    // 版本
    canRevertSession: Boolean(baseRevisionId) && (changedSinceOpen || isDirty) && !readOnly,
    canDiscardUnpublished: !isUnpublished && hasUnpublishedChanges && Boolean(doc?.content) && !readOnly,
    revertSession,
    discardUnpublished,
    restoreToRevision,
    deleteRevisions,
    editSession,
    readOnly,
    takeOver,
    uiActionsRef,
    aiBusy,
    setAiBusy,
    formatPangu,
    autoFormatPanguOnSave,
    setAutoFormatPanguOnSave,
  }
}

export type ContentEditorController = ReturnType<typeof useContentEditor>

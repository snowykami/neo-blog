'use client'

import type { MusicLyricAnnotationEditor } from '@/api/music'
import type { AnnotationForm } from '@/lib/lyrics/annotation-edit'
import type { MusicSong } from '@/models/music'
import type { BaseResponseError } from '@/models/resp'
import { isAxiosError } from 'axios'
import { ArrowLeftIcon, EyeIcon, RefreshCwIcon } from 'lucide-react'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import { useParams } from 'next/navigation'
import * as React from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { fetchLyricAnnotationEditor, getMusicSong, refreshLyricAnnotations, saveLyricAnnotations } from '@/api/music'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { FormFloatingSaveBar } from '@/components/console/common/floating-save-bar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { Skeleton } from '@/components/ui/skeleton'
import { reloadAnnotations } from '@/contexts/lyric-annotations'
import { useErrorMessageT } from '@/hooks/use-translations'
import { Link } from '@/i18n/navigation'
import { fromAnnotationForm, toAnnotationForm, uniqueLyricLines } from '@/lib/lyrics/annotation-edit'
import { getErrorBody } from '@/utils/common/error'
import { consolePath } from '@/utils/common/route'
import { LyricCanvas } from './lyric-canvas'
import { EffectLegendPanel, LineSettingsPanel, SongSettingsPanel } from './lyric-settings-panels'
import './lyric-effect-editor.css'

// AI 重新生成时每隔 POLL_MS 查一次，最多等 3 分钟
const POLL_MS = 2000
const MAX_POLLS = 90

const EMPTY_FORM: AnnotationForm = { font: '', motion: '', intro: '', accent: '', spotlights: [], lines: [] }

/**
 * 后台歌词特效编辑器（见 spec 7.2b「手动编辑」）：查看并手动修改一首歌的 AI 歌词标注。只能选区加特效、改各行与全曲的设置，
 * 不能改歌词与时间轴；保存后记为手动编辑，不再因过期自动重新生成。也可以让 AI 重新生成（覆盖手动编辑的内容）。
 * AI 正在生成时（含批量任务、其他管理员触发的）不能保存：后端返回 409，编辑器保留修改并等生成结束；已不在歌单的歌曲仍可编辑，但不能让 AI 重新生成
 */
export function LyricEffectEditor() {
  const t = useTranslations('Console.lyric_effects')
  const errorMessageT = useErrorMessageT()
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  // 刚保存或生成的时间可能晚于每分钟更新一次的 now，按「刚刚」显示
  const ago = (time: string) => format.relativeTime(new Date(time), Math.max(now.getTime(), Date.parse(time)))
  const { id } = useParams() as { id: string }
  const songId = Number(id)
  const [data, setData] = React.useState<MusicLyricAnnotationEditor | null>(null)
  const [song, setSong] = React.useState<MusicSong | null>(null)
  const [loadState, setLoadState] = React.useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading')
  const [activeLine, setActiveLine] = React.useState(0)
  const [regenerating, setRegenerating] = React.useState(false)
  const form = useForm<AnnotationForm>({ defaultValues: EMPTY_FORM })
  const { isDirty } = form.formState
  const dirtyRef = React.useRef(isDirty)
  dirtyRef.current = isDirty
  const loadSeqRef = React.useRef(0)
  // 区分「本页主动点击重新生成（确认覆盖手动编辑）」与「被动检测到后台正在生成（保留未保存修改）」
  const forceApplyRef = React.useRef(false)
  const unique = React.useMemo(() => uniqueLyricLines(data?.lines ?? []), [data?.lines])

  const apply = React.useCallback((editor: MusicLyricAnnotationEditor) => {
    setData(editor)
    form.reset(toAnnotationForm(editor.lines, editor.annotation))
  }, [form])

  const load = React.useCallback(() => {
    const seq = ++loadSeqRef.current
    setLoadState('loading')
    getMusicSong(songId).then(
      (s) => {
        if (seq === loadSeqRef.current)
          setSong(s)
      },
      () => {
        if (seq === loadSeqRef.current)
          setSong(null)
      },
    )
    fetchLyricAnnotationEditor(songId).then((editor) => {
      if (seq !== loadSeqRef.current)
        return
      apply(editor)
      setLoadState('ready')
    }, (error: unknown) => {
      if (seq !== loadSeqRef.current)
        return
      setLoadState(isAxiosError(error) && error.response?.status === 404 ? 'unavailable' : 'error')
    })
  }, [apply, songId])

  React.useEffect(() => {
    setRegenerating(false)
    forceApplyRef.current = false
    if (Number.isInteger(songId) && songId > 0) {
      load()
      return () => {
        loadSeqRef.current++
      }
    }
    loadSeqRef.current++
    setLoadState('unavailable')
  }, [load, songId])

  // 有未保存的修改时，离开页面前提示
  React.useEffect(() => {
    if (!isDirty)
      return
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [isDirty])

  const save = form.handleSubmit(async (values) => {
    if (!data)
      return
    try {
      apply(await saveLyricAnnotations(songId, fromAnnotationForm(data.lines, values)))
      // 本页的播放器已取过这首歌的标注时重新取
      reloadAnnotations(songId)
      toast.success(t('saved'))
    }
    catch (error) {
      // AI 正在生成（打开编辑器之后才开始的，如批量任务）：不能保存，修改保留在编辑器中，等生成结束后再保存
      if (getErrorBody(error)?.code === 'lyric_annotation_generating') {
        setData(prev => prev && { ...prev, generating: true })
        toast.error(t('save_blocked_generating'))
        return
      }
      toast.error(`${t('save_failed')}: ${errorMessageT(error as BaseResponseError)}`)
    }
  })

  // 生成进行中（打开时已在生成、保存时发现或点击重新生成）：统一通过受卸载与 visibilitychange 管理的轮询确认是否结束
  const waitingGeneration = !!data?.generating
  React.useEffect(() => {
    if (!waitingGeneration)
      return
    let stopped = false
    let polls = 0
    let timer: number | undefined
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer)
        timer = undefined
      }
    }
    const poll = async () => {
      if (typeof document !== 'undefined' && document.hidden)
        return
      if (++polls > MAX_POLLS) {
        stopped = true
        stop()
        setRegenerating(false)
        setData(prev => prev && { ...prev, generating: false })
        return
      }
      const editor = await fetchLyricAnnotationEditor(songId).catch(() => undefined)
      if (stopped || !editor || editor.generating)
        return
      stopped = true
      stop()
      const shouldForceApply = forceApplyRef.current
      forceApplyRef.current = false
      setRegenerating(false)
      if (dirtyRef.current && !shouldForceApply) {
        setData(prev => prev && { ...prev, generating: false })
        toast.info(t('generation_finished_unsaved'))
        return
      }
      apply(editor)
      reloadAnnotations(songId)
      toast.info(t('generation_finished'))
    }
    const start = () => {
      if (!stopped && timer === undefined)
        timer = window.setInterval(() => void poll(), POLL_MS)
    }
    const onVisibilityChange = () => {
      if (document.hidden) {
        stop()
      }
      else {
        void poll()
        start()
      }
    }
    if (!document.hidden)
      start()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      stopped = true
      stop()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [apply, songId, t, waitingGeneration])

  // AI 重新生成：通知后台触发后置 generating=true，交由上方带卸载/可见性清理的轮询接管，避免切后台或离页泄漏
  const regenerate = async () => {
    const seq = loadSeqRef.current
    setRegenerating(true)
    forceApplyRef.current = true
    try {
      await refreshLyricAnnotations(songId)
      if (seq !== loadSeqRef.current)
        return
      toast.success(t('regenerate_started'))
      setData((prev) => {
        if (!prev) {
          forceApplyRef.current = false
          setRegenerating(false)
          return prev
        }
        return { ...prev, generating: true }
      })
    }
    catch (error) {
      if (seq !== loadSeqRef.current)
        return
      forceApplyRef.current = false
      setRegenerating(false)
      toast.error(`${t('regenerate_failed')}: ${errorMessageT(error as BaseResponseError)}`)
    }
  }

  if (loadState === 'loading') {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-12 w-full" />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Skeleton className="h-[60vh]" />
          <Skeleton className="h-80" />
        </div>
      </div>
    )
  }
  if (loadState !== 'ready' || !data) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-20 text-center text-sm text-muted-foreground">
        <span>{t(loadState === 'unavailable' ? 'unavailable' : 'load_failed')}</span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" asChild><Link href={consolePath.lyricEffect}>{t('back')}</Link></Button>
          {loadState === 'error' && <Button size="sm" variant="outline" onClick={load}>{t('retry')}</Button>}
        </div>
      </div>
    )
  }

  const generating = regenerating || data.generating
  return (
    <Form {...form}>
      <form onSubmit={save} className="grid gap-4">
        <header className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="ghost" size="icon-sm" asChild>
            <Link href={consolePath.lyricEffect} aria-label={t('back')} title={t('back')}><ArrowLeftIcon className="size-4" /></Link>
          </Button>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{song?.name ?? t('unknown_song', { id: songId })}</h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {song && <span className="truncate">{song.artists.join(' / ')}</span>}
              {generating && <Badge className="bg-violet-100 text-violet-800 motion-safe:animate-pulse">{t('generating')}</Badge>}
              {data.orphaned && <Badge className="bg-amber-100 text-amber-800" title={t('status_orphaned_hint')}>{t('status_orphaned')}</Badge>}
              {!generating && !data.annotation && <Badge variant="outline">{t('status_none')}</Badge>}
              {data.editedAt && <span>{t('edited_at', { time: ago(data.editedAt) })}</span>}
              {!data.editedAt && data.generatedAt && <span>{t('generated_at', { time: ago(data.generatedAt), model: data.model ?? '' })}</span>}
              {isDirty && <Badge variant="outline" className="border-amber-400 text-amber-600">{t('unsaved')}</Badge>}
            </div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" asChild>
              <a href={`/music?id=${songId}`} target="_blank" rel="noreferrer">
                <EyeIcon className="size-4" />
                {t('preview')}
              </a>
            </Button>
            <ConfirmDialog
              title={t('regenerate_title')}
              description={t('regenerate_description')}
              confirmLabel={t('regenerate')}
              confirmVariant="destructive"
              onConfirm={() => void regenerate()}
            >
              <Button type="button" size="sm" variant="outline" disabled={generating || data.orphaned} title={data.orphaned ? t('regenerate_orphaned') : undefined}>
                <RefreshCwIcon className={generating ? 'size-4 motion-safe:animate-spin' : 'size-4'} />
                {t('regenerate')}
              </Button>
            </ConfirmDialog>
          </div>
        </header>
        {!data.annotation && !generating && <p className="text-sm text-muted-foreground">{t('no_annotation')}</p>}
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <LyricCanvas unique={unique} activeLine={activeLine} onActiveLineChange={setActiveLine} />
          <aside className="grid gap-4 lg:sticky lg:top-[calc(var(--header-height)+1rem)]">
            <LineSettingsPanel key={activeLine} index={activeLine} line={unique[activeLine]} lyricLines={data.lines} sprites={data.annotation?.sprites} />
            <SongSettingsPanel unique={unique} />
            <EffectLegendPanel />
          </aside>
        </div>
        <FormFloatingSaveBar saveDisabled={generating} onReset={() => form.reset()} />
      </form>
    </Form>
  )
}

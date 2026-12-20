'use client'

import type { GraphNode } from './graph-engine'
import type { FriendGraphSource, FriendGroupPublic, FriendSiteCard } from '@/models/friend'
import {
  CrosshairIcon,
  ExternalLinkIcon,
  MaximizeIcon,
  MinimizeIcon,
  MinusIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getFriendGraph } from '@/api/friend'
import { ImageAvatar } from '@/components/common/avatar'
import { FullscreenChrome } from '@/components/layout/fullscreen-chrome'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useNav } from '@/contexts/nav-context'
import { cn } from '@/lib/utils'
import { useFriendPresetTranslator } from './friend-card'
import { buildGraph, mountGraph } from './graph-engine'

export default function FriendGraph({ groups, site, refreshDirectory }: { groups: FriendGroupPublic[], site: FriendSiteCard, refreshDirectory: () => Promise<void> }) {
  const t = useTranslations('Friends')
  const preset = useFriendPresetTranslator()
  const { fullscreen } = useNav()
  const [ids, setIds] = useState(() => {
    const defaults = groups.filter(g => g.presetKey === 'friends' || g.presetKey === 'seniors')
    return (defaults.length ? defaults : groups).map(g => g.id)
  })
  const [expand, setExpand] = useState(true)
  const [sources, setSources] = useState<FriendGraphSource[]>([])
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading')
  const [revision, reload] = useState(0)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const full = host !== null
  const [query, setQuery] = useState('')
  const [center, setCenter] = useState<GraphNode | null>(null)
  const [selected, select] = useState<GraphNode | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const position = useRef<number | null>(null)
  const engine = useRef<ReturnType<typeof mountGraph> | null>(null)

  useEffect(() => {
    let disposed = false
    async function load() {
      try {
        const res = await getFriendGraph()
        if (!disposed) {
          setSources(prev => (JSON.stringify(prev) === JSON.stringify(res.data) ? prev : res.data))
          setStatus('ready')
        }
      }
      catch {
        if (!disposed)
          setStatus('error')
      }
    }
    void load()
    const timer = setInterval(
      () => {
        if (!document.hidden) {
          void refreshDirectory()
          void load()
        }
      },
      5 * 60 * 1000,
    )
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [revision, refreshDirectory])

  // 与普通顶栏处于同一层叠上下文，避开页面入场动画的 transform，同时保留手势顶栏。
  function toggleFull() {
    if (full) {
      setHost(null)
      return
    }
    position.current = window.scrollY
    setHost(document.getElementById('main-content')?.parentElement ?? document.body)
  }

  useLayoutEffect(() => {
    if (!full)
      return
    const main = document.getElementById('main-content')
    const wasInert = main?.inert ?? false
    const previous = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    if (main)
      main.inert = true
    toggle.current?.focus({ preventScroll: true })
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented
        && !document.querySelector('[role="dialog"], [data-radix-popper-content-wrapper]')) {
        setHost(null)
      }
    }
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('keydown', escape)
      document.documentElement.style.overflow = previous
      if (main)
        main.inert = wasInert
    }
  }, [full])

  useEffect(() => {
    // 等普通顶栏重新占位，避免浏览器滚动锚定把视口再推下一段顶栏高度。
    if (full || fullscreen || position.current === null)
      return
    const top = position.current
    position.current = null
    toggle.current?.focus({ preventScroll: true })
    window.scrollTo({ top, behavior: 'instant' })
  }, [full, fullscreen])

  const active = useMemo(() => {
    const chosen = groups.filter(g => ids.includes(g.id))
    return (chosen.length ? chosen : groups).map(g => g.id)
  }, [groups, ids])
  const graph = useMemo(
    () =>
      buildGraph(
        site,
        groups.filter(g => active.includes(g.id)).flatMap(g => g.links),
        sources,
        true,
      ),
    [site, groups, active, sources],
  )
  // 切换站内全屏会重新挂载画布，跟随实际画布的生命周期创建和释放引擎。
  const canvas = useCallback((element: HTMLCanvasElement | null) => {
    if (!element)
      return
    const view = mountGraph(element, graph, (node, focal) => {
      select(node)
      setCenter(focal)
    }, expand)
    engine.current = view
    return () => {
      view.destroy()
      engine.current = null
    }
  }, [graph, expand])
  const root = graph.visible[0]
  const displayed = center ?? (!expand ? root : null)
  const needle = query.trim().toLowerCase()
  const matches = needle
    ? graph.visible.filter(n => (!displayed || n === displayed || displayed.adj.has(n)) && `${n.name} ${n.url}`.toLowerCase().includes(needle)).slice(0, 6)
    : []
  function locate(n: GraphNode) {
    engine.current?.focus(n)
    setQuery('')
  }
  const body = (
    <section
      aria-label={t('graph_title')}
      className={cn(
        'flex min-w-0 flex-col overflow-hidden text-foreground',
        full
          ? 'dark fixed inset-0 z-30 h-dvh bg-[#070e1e] pt-[max(1.5rem,env(safe-area-inset-top))] pb-[env(safe-area-inset-bottom)] text-white'
          : 'surface-card rounded-2xl bg-card',
      )}
    >
      <div className="flex flex-wrap items-center gap-2 p-3 sm:px-4">
        <div className="hide-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto max-sm:basis-full">
          {groups.map((g) => {
            const checked = active.includes(g.id)
            return (
              <Button
                key={g.id}
                size="sm"
                variant={checked ? 'secondary' : 'ghost'}
                aria-pressed={checked}
                disabled={checked && active.length === 1}
                onClick={() => setIds(checked ? active.filter(id => id !== g.id) : [...active, g.id])}
              >
                {preset.groupName(g.presetKey, g.name)}
                {' '}
                <span className="text-xs opacity-65">{g.links.length}</span>
              </Button>
            )
          })}
        </div>
        <div className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          {[false, true].map(two => (
            <Button
              key={String(two)}
              size="sm"
              variant={expand === two ? 'outline' : 'ghost'}
              className="h-7 px-2 text-xs"
              aria-pressed={expand === two}
              onClick={() => setExpand(two)}
            >
              {t(two ? 'graph_two' : 'graph_one')}
            </Button>
          ))}
        </div>
        <div className="relative max-sm:flex-1">
          <Input
            type="search"
            className="h-8 sm:w-40"
            placeholder={t('graph_search')}
            aria-label={t('graph_search')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
                return
              if (e.key === 'Enter' && matches[0])
                locate(matches[0])
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              }
            }}
          />
          {needle && (
            <div className="absolute top-full right-0 z-10 mt-1 max-h-56 w-48 overflow-auto rounded-xl border bg-card p-1 shadow-lg">
              {matches.map(n => (
                <Button
                  key={n.id}
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => locate(n)}
                >
                  <span className="truncate">{n.name}</span>
                </Button>
              ))}
              {!matches.length && <p className="p-2 text-xs">{t('graph_empty')}</p>}
            </div>
          )}
        </div>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={t(full ? 'graph_exit' : 'graph_full')}
          title={t(full ? 'graph_exit' : 'graph_full')}
          ref={toggle}
          onClick={toggleFull}
        >
          {full ? <MinimizeIcon /> : <MaximizeIcon />}
        </Button>
      </div>
      <div
        className={cn(
          'relative min-h-0 bg-[radial-gradient(ellipse_at_center,#172c4b,#070e1e_80%)]',
          full ? 'flex-1' : 'h-[clamp(420px,64svh,760px)]',
        )}
      >
        <canvas
          tabIndex={0}
          data-immersive={full || undefined}
          ref={canvas}
          className="absolute inset-0 size-full cursor-grab touch-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300"
          aria-label={t('graph_hint')}
        />
        <div className={cn(
          'absolute bottom-3 flex gap-1 rounded-xl border border-white/10 bg-slate-950/75 p-1 text-white',
          full ? 'left-1/2 -translate-x-1/2' : 'right-3',
        )}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('graph_minus')}
            onClick={() => engine.current?.zoom(0.75)}
          >
            <MinusIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('graph_plus')}
            onClick={() => engine.current?.zoom(1.33)}
          >
            <PlusIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('graph_reset')}
            onClick={() => {
              engine.current?.reset()
              setQuery('')
            }}
          >
            <CrosshairIcon />
          </Button>
        </div>
        {selected && (
          <aside className="absolute top-3 left-3 w-64 max-w-[90%] rounded-xl border border-white/15 bg-slate-950/90 p-3 text-sm text-white shadow-lg">
            <Button
              size="icon-sm"
              variant="ghost"
              className="float-right"
              aria-label={t('graph_close')}
              onClick={() => engine.current?.focus(null)}
            >
              <XIcon />
            </Button>
            <ImageAvatar
              src={selected.avatar}
              alt={selected.name}
              fallback={selected.name.slice(0, 1)}
              sizes="36px"
              className="float-left mr-2 size-9"
            />
            <a
              href={selected.url}
              rel="noopener noreferrer"
              target="_blank"
              className="font-semibold break-all text-sky-200 hover:underline"
            >
              {selected.name}
              {' '}
              <ExternalLinkIcon className="inline size-3" />
            </a>
            <p className="truncate text-xs text-slate-400" title={selected.url}>{selected.url}</p>
            {selected.description && (
              <p className="clear-both line-clamp-2 pt-2 text-xs break-words text-slate-200">{selected.description}</p>
            )}
            <p className="clear-both mt-1 text-xs text-slate-300">
              {t('graph_neighbors', { count: selected.adj.size })}
            </p>
            {selected.linksBack && <p className="mt-1 text-xs text-amber-300">{t('graph_backlink')}</p>}
            {selected.hop === 2 && (
              <p className="mt-2 max-h-24 overflow-auto text-xs break-words text-slate-300">
                {[...selected.adj].map(n => n.name).join(' · ')}
              </p>
            )}
          </aside>
        )}
      </div>
      <div className={cn(
        'flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-muted-foreground',
        full && 'pr-20',
      )}
      >
        <span className="tabular-nums">
          {t('graph_stats', { nodes: displayed ? displayed.adj.size + 1 : graph.visible.length, edges: displayed ? displayed.adj.size : graph.edges.length })}
        </span>
        <span role="status">
          {status === 'error'
            ? t('graph_error')
            : status === 'loading'
              ? t('graph_loading')
              : graph.limited
                ? t('graph_limit')
                : expand && !graph.sampled
                  ? t('graph_pending')
                  : center ? t('graph_restore') : t('graph_hint')}
        </span>
        {status === 'error' && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('graph_retry')}
            onClick={() => {
              setStatus('loading')
              reload(r => r + 1)
            }}
          >
            <RefreshCwIcon />
          </Button>
        )}
      </div>
    </section>
  )
  if (!host)
    return body
  return createPortal(
    <>
      <FullscreenChrome />
      {body}
    </>,
    host,
  )
}

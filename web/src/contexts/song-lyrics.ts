'use client'

import type { MusicKugouLyric, MusicLyricCache, MusicLyrics, MusicLyricStreamEvent, MusicLyricVersion, MusicQqLyric, MusicTtmlLyric } from '@/api/music'
import type { LyricCandidate, LyricSourceKind } from '@/lib/lyrics/resolve'
import type { LyricTrackInfo } from '@/lib/lyrics/strip-credits'
import type { ResolvedLyrics } from '@/lib/lyrics/types'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { fetchKugouLyric, fetchLyricCache, fetchNcmLyric, fetchQqLyric, fetchTtmlLyric, streamSongLyrics } from '@/api/music'
import { platformToLyrics } from '@/lib/lyrics/from-platform'
import { shiftLyrics } from '@/lib/lyrics/offset'
import { parseNcmLyrics, parseQqLyrics } from '@/lib/lyrics/parse-platform'
import { parseTtml } from '@/lib/lyrics/parse-ttml'
import { resolveLyrics } from '@/lib/lyrics/resolve'
import { withRomanizationWords } from '@/lib/lyrics/romanization'
import { registerClientSongLyricsCacheClearer } from '@/lib/music/lyrics-cache-bust'
import { useLyricOffsets, useLyricSitePin, useLyricSitePinTtmlFile } from './lyric-settings'

/**
 * 全站共用的歌词来源（见 spec 2.3、2.4、7.4）：按网易云歌曲 id 获取并缓存，播放器页、悬浮播放器、导航栏、
 * 文章内的单曲卡与歌词摘录都从这里取，同一首歌只请求一次，按同一套规则选出同一份歌词。
 * - 歌词流（spec 7.2o）：后端并发获取网易云、TTML、QQ 音乐与酷狗音乐，一个请求逐条推送——先推歌词缓存快照，再推各来源（到达即推，
 *   先到的先上屏、更好的到达后原地升级），最后推后端选出的全站歌词版本。歌词流不可用（请求失败或中途断开）时改用各来源的接口并发请求
 * - 来源的值：undefined 为请求中（或尚未请求），null 为没有或请求失败；失败的来源在下次需要时重试
 * - 歌词缓存（spec 7.2e）：某个来源还在请求中或失败时先用快照里的同一来源，所以打开时能立即显示全站版本，实时结果到达后原地替换
 * - 整体偏移（spec 7.2l）：管理员为某一来源保存的偏移在选出歌词后平移所有时间，所有播放这首歌的地方都按它显示
 * - 全站版本：所有人显示的都是后端选出的全站版本（管理员为这首歌设的全站默认来源优先，没有时按质量选择；没选出前按快照的来源）；
 *   读者不参与来源选择，歌词特效只按全站版本生成
 */

export interface SongLyricSources {
  ncm?: MusicLyrics | null
  ttml?: MusicTtmlLyric | null
  qq?: MusicQqLyric | null
  kugou?: MusicKugouLyric | null
  // 后端保存的全站版本快照（不算一个来源，只在实时来源缺失时补位）；重新获取歌词期间是当前已有的结果，没有 kind
  cache?: (Omit<MusicLyricCache, 'kind'> & { kind?: MusicLyricCache['kind'] }) | null
  // 后端选出的全站歌词版本（歌词流的 decided；管理员切换来源后更新），undefined 为本页还没有收到
  decided?: MusicLyricVersion | null
}

type SourceKey = keyof SongLyricSources

interface Entry {
  sources: SongLyricSources
  listeners: Set<() => void>
  started: Set<SourceKey>
  failed: Set<SourceKey>
  // 歌词流进行中
  streaming: boolean
  ttmlRevision: number
}

// 最多缓存的歌曲数，超出时淘汰最久未使用且没有组件在用的
const MAX_ENTRIES = 100
const entries = new Map<number, Entry>()

function getEntry(id: number): Entry {
  const existing = entries.get(id)
  if (existing) {
    // 按使用顺序排列（Map 按插入顺序遍历）
    entries.delete(id)
    entries.set(id, existing)
    return existing
  }
  const entry: Entry = { sources: {}, listeners: new Set(), started: new Set(), failed: new Set(), streaming: false, ttmlRevision: 0 }
  entries.set(id, entry)
  for (const [key, old] of entries) {
    if (entries.size <= MAX_ENTRIES)
      break
    if (old.listeners.size === 0)
      entries.delete(key)
  }
  return entry
}

function settle<K extends SourceKey>(entry: Entry, key: K, value: SongLyricSources[K], failed = false) {
  // 每次更新都换一个新对象，供 useSyncExternalStore 比较
  entry.sources = { ...entry.sources, [key]: value }
  if (failed)
    entry.failed.add(key)
  else
    entry.failed.delete(key)
  entry.listeners.forEach(listener => listener())
}

function request<K extends SourceKey>(entry: Entry, key: K, load: () => Promise<SongLyricSources[K]>, then?: (value: SongLyricSources[K]) => void) {
  const revision = entry.ttmlRevision
  const outdated = () => (key === 'ttml' || key === 'cache') && revision !== entry.ttmlRevision
  entry.started.add(key)
  if (entry.failed.has(key)) {
    // 重试：先回到请求中
    const { [key]: _, ...rest } = entry.sources
    entry.sources = rest
    entry.listeners.forEach(listener => listener())
  }
  load().then((value) => {
    if (outdated())
      return
    settle(entry, key, value)
    then?.(value)
  }, () => {
    if (outdated())
      return
    settle(entry, key, null as SongLyricSources[K], true)
    then?.(null as SongLyricSources[K])
  })
}

// 歌词来源：全部并发请求；refresh 为跳过后端缓存中「没有歌词」的记录（重新获取歌词）
const LYRIC_SOURCES = {
  ncm: fetchNcmLyric,
  ttml: fetchTtmlLyric,
  qq: fetchQqLyric,
  kugou: fetchKugouLyric,
} as const
type LyricSourceKey = keyof typeof LYRIC_SOURCES
const LYRIC_SOURCE_KEYS = Object.keys(LYRIC_SOURCES) as LyricSourceKey[]

function requestSource(id: number, entry: Entry, key: LyricSourceKey, refresh = false) {
  const load = LYRIC_SOURCES[key] as (id: number, signal?: AbortSignal, refresh?: boolean) => Promise<SongLyricSources[LyricSourceKey]>
  request(entry, key, () => refresh ? load(id, undefined, true) : load(id))
}

// 歌词流在收到任何事件之前就失败过（接口不可用、被代理拦截等）：本页之后直接用各来源的接口
let streamUnavailable = false

/**
 * 用歌词流获取（或重试）一首歌的歌词来源；keys 为这次要获取的来源（失败过的先回到请求中）。
 * refresh 时保留当前的快照（重新获取前已有的结果），不用后端推送的快照替换。流在 done 之前中断时，没到达的来源改用各来源的接口
 */
function streamSources(id: number, entry: Entry, keys: LyricSourceKey[], refresh = false) {
  const revision = entry.ttmlRevision
  entry.streaming = true
  const retrying = keys.filter(key => entry.failed.has(key))
  for (const key of keys) {
    entry.started.add(key)
    entry.failed.delete(key)
  }
  entry.started.add('cache')
  if (retrying.length > 0) {
    // 重试：先回到请求中
    const sources = { ...entry.sources }
    for (const key of retrying)
      delete sources[key]
    entry.sources = sources
    entry.listeners.forEach(listener => listener())
  }
  const received = new Set<SourceKey>()
  const onEvent = (event: MusicLyricStreamEvent) => {
    switch (event.event) {
      case 'cache':
        received.add('cache')
        if (!refresh && revision === entry.ttmlRevision)
          settle(entry, 'cache', event.cache)
        break
      case 'source':
        received.add(event.kind)
        // 只更新这次要获取的来源；重新获取时某个来源失败，沿用之前的结果（见 refreshSongLyrics 的快照）
        if (keys.includes(event.kind) && (event.kind !== 'ttml' || revision === entry.ttmlRevision))
          settle(entry, event.kind, event.data as SongLyricSources[typeof event.kind], event.failed)
        break
      case 'decided':
        if (revision === entry.ttmlRevision)
          settle(entry, 'decided', event.version.kind ? event.version : null)
        break
    }
  }
  streamSongLyrics(id, { refresh, onEvent }).then((done) => {
    entry.streaming = false
    if (done) {
      if (!received.has('cache') && entry.sources.cache === undefined)
        settle(entry, 'cache', null)
      return
    }
    if (received.size === 0)
      streamUnavailable = true
    if (!received.has('cache') && entry.sources.cache === undefined)
      request(entry, 'cache', () => fetchLyricCache(id))
    for (const key of keys) {
      if (!received.has(key) && (key !== 'ttml' || revision === entry.ttmlRevision))
        requestSource(id, entry, key, refresh)
    }
  })
}

/** 开始（或补齐、重试）获取一首歌的歌词来源：还没请求过或上次失败的来源重新获取 */
export function loadSongLyrics(id: number) {
  const entry = getEntry(id)
  if (entry.streaming)
    return
  const keys = LYRIC_SOURCE_KEYS.filter(key => !entry.started.has(key) || entry.failed.has(key))
  if (keys.length === 0)
    return
  if (!streamUnavailable) {
    streamSources(id, entry, keys)
    return
  }
  if (!entry.started.has('cache'))
    request(entry, 'cache', () => fetchLyricCache(id))
  for (const key of keys)
    requestSource(id, entry, key)
}

/**
 * 重新从所有来源获取歌词（读者在播放器里点「重新获取歌词」，见 spec 7.2h）：所有来源都带 refresh 重新获取，
 * 后端跳过缓存中「没有歌词」的记录。获取期间把当前已有的结果当作快照补位，歌词不会消失，新结果到达后原地替换；
 * 某个来源这次失败时沿用之前的结果；全站版本在新的选择结果到达前保持不变
 */
export function refreshSongLyrics(id: number) {
  if (id <= 0)
    return
  const entry = getEntry(id)
  if (entry.streaming)
    return
  entry.ttmlRevision++
  const previous = entry.sources
  const cached = previous.cache ?? null
  entry.sources = {
    cache: {
      kind: cached?.kind,
      ncm: previous.ncm ?? cached?.ncm,
      ttml: previous.ttml ?? cached?.ttml,
      qq: previous.qq ?? cached?.qq,
      kugou: previous.kugou ?? cached?.kugou,
    },
    decided: previous.decided,
  }
  entry.started.clear()
  entry.started.add('cache')
  entry.failed.clear()
  entry.listeners.forEach(listener => listener())
  if (!streamUnavailable) {
    streamSources(id, entry, LYRIC_SOURCE_KEYS, true)
    return
  }
  for (const key of LYRIC_SOURCE_KEYS)
    requestSource(id, entry, key, true)
}

/** 管理员切换全站歌词来源后，后端重新选出的全站版本：立即按它显示（各来源已在本页取到，不需要重新获取） */
export function setSongLyricVersion(id: number, version: MusicLyricVersion) {
  settle(getEntry(id), 'decided', version.kind ? version : null)
}

/** 管理员切换或取消单曲固定的 AMLL raw-lyrics 副本后，立即重新拉取最新 TTML 正文替换当前舞台 */
export function reloadSongTtmlSource(id: number) {
  if (id <= 0)
    return
  const entry = getEntry(id)
  entry.ttmlRevision++
  const cache = entry.sources.cache
  entry.sources = { ...entry.sources, ttml: undefined, cache: cache ? { ...cache, ttml: undefined } : null }
  entry.listeners.forEach(listener => listener())
  request(entry, 'ttml', () => fetchTtmlLyric(id))
}

function clearEntryTtmlCache(entry: Entry) {
  if (entry.streaming)
    return
  entry.ttmlRevision++
  const nextSources = { ...entry.sources }
  delete nextSources.ttml
  delete nextSources.decided
  if (nextSources.cache)
    nextSources.cache = { ...nextSources.cache, ttml: undefined, kind: undefined }
  entry.sources = nextSources
  entry.started.delete('ttml')
  entry.failed.delete('ttml')
  entry.listeners.forEach(listener => listener())
}

/** 管理员清空后端 TTML 缓存后，同步清理本标签页已缓存的 TTML 记录，以便切歌或回到播放器时重新拉取 */
export function clearClientSongLyricsCache(songId?: number) {
  if (songId != null) {
    const entry = entries.get(songId)
    if (entry)
      clearEntryTtmlCache(entry)
    return
  }
  for (const [, entry] of entries)
    clearEntryTtmlCache(entry)
}

registerClientSongLyricsCacheClearer(clearClientSongLyricsCache)

const EMPTY_SOURCES: SongLyricSources = {}

function useSongLyricSourcesInternal(id: number | null, autoLoad: boolean): SongLyricSources | null {
  const valid = id != null && id > 0
  const subscribe = useCallback((listener: () => void) => {
    if (!valid)
      return () => {}
    const entry = getEntry(id)
    entry.listeners.add(listener)
    return () => {
      entry.listeners.delete(listener)
    }
  }, [id, valid])
  const sources = useSyncExternalStore(
    subscribe,
    () => (valid ? (autoLoad ? entries.get(id)?.sources ?? EMPTY_SOURCES : entries.get(id)?.sources ?? null) : null),
    () => null,
  )
  useEffect(() => {
    if (valid && autoLoad)
      loadSongLyrics(id)
  }, [autoLoad, id, valid])
  return sources
}

/** 订阅一首歌的歌词来源并在需要时开始获取；id 为空或不大于 0（示例曲目）时不获取 */
export function useSongLyricSources(id: number | null): SongLyricSources | null {
  return useSongLyricSourcesInternal(id, true)
}

export interface SongLyrics {
  // 按全站默认来源与来源等级选出的歌词（已预处理）
  lyrics: ResolvedLyrics
  // 已到达且有歌词的各来源（等级从高到低）与当前显示的来源
  candidates: LyricCandidate[]
  kind: LyricSourceKind | null
  // 仍有来源在请求中（已显示的歌词可能被更高等级的来源替换）
  pending: boolean
  // loading：请求中且还没有可显示的歌词；ready：有歌词；none：没有歌词或获取失败
  status: 'loading' | 'ready' | 'none'
  // 全站歌词版本的来源（后端选出；还没有收到时为快照的来源），不知道时为 null
  siteKind: LyricSourceKind | null
  // 当前显示的是全站版本（歌词特效只叠加在全站版本上）；不知道全站版本时视为是
  isSiteVersion: boolean
}

function safely<T>(parse: () => T, label: string): T | null {
  try {
    return parse()
  }
  catch (error) {
    console.error(`Failed to parse ${label} lyrics:`, error)
    return null
  }
}

function useResolvedSongLyricsInternal(id: number | null, track: LyricTrackInfo | null | undefined, autoLoad: boolean): SongLyrics {
  const fresh = useSongLyricSourcesInternal(id, autoLoad)
  // 实时来源还在请求中或失败时，用缓存快照中的同一来源补位
  const sources = useMemo(() => withCachedSources(fresh), [fresh])
  const trackName = track?.name ?? ''
  const trackArtists = track?.artists
  const trackInfo = useMemo(() => ({ name: trackName, artists: trackArtists ?? [] }), [trackArtists, trackName])

  const ncm = sources?.ncm ?? null
  const qq = sources?.qq ?? null
  const kugou = sources?.kugou ?? null
  const ncmParsed = useMemo(() => (ncm ? safely(() => parseNcmLyrics(ncm), 'NetEase') : null), [ncm])
  const qqParsed = useMemo(() => (qq ? safely(() => parseQqLyrics(qq), 'QQ Music') : null), [qq])
  // 酷狗音乐的 KRC 已由后端转换为 QQ 音乐的格式
  const kugouParsed = useMemo(() => (kugou ? safely(() => parseQqLyrics(kugou), 'Kugou') : null), [kugou])
  const ncmLyrics = useMemo(() => platformToLyrics(ncmParsed, 'ncm', trackInfo), [ncmParsed, trackInfo])
  const qqLyrics = useMemo(() => platformToLyrics(qqParsed, 'qq', trackInfo), [qqParsed, trackInfo])
  const kugouLyrics = useMemo(() => platformToLyrics(kugouParsed, 'kugou', trackInfo), [kugouParsed, trackInfo])
  // TTML：按网易云歌曲收录的优先，其次是按匹配到的 QQ 歌曲收录的
  const pinnedFile = useLyricSitePinTtmlFile(id)
  const ttmlText = sources?.ttml?.ttml ?? (pinnedFile ? null : qq?.ttml ?? null)
  const ttmlKind = sources?.ttml?.source === 'custom' ? 'ttml-custom' : 'ttml-amll'
  // 自定义源有多个时，标签显示命中的源的名称
  const ttmlName = sources?.ttml?.source === 'custom' ? sources.ttml.name : undefined
  const ttmlLyrics = useMemo(() => {
    const parsed = ttmlText ? safely(() => parseTtml(ttmlText, ttmlKind), 'TTML') : null
    return parsed && ttmlName ? { ...parsed, sourceName: ttmlName } : parsed
  }, [ttmlKind, ttmlName, ttmlText])

  // 管理员保存的整体偏移（按选出的歌词来源）对所有播放这首歌的地方生效（见 lyric-settings.ts）；
  // 全站版本以后端选出的为准，还没有收到时按快照的来源，都没有时（歌词流不可用且没有快照）按管理员的全站默认来源
  const offsets = useLyricOffsets(id)
  const sitePin = useLyricSitePin(id)
  const decided = sources?.decided
  const siteKind: LyricSourceKind | null = decided !== undefined ? (decided?.kind || null) : (sources?.cache?.kind ?? sitePin)

  const result = useMemo<SongLyrics>(() => {
    const resolution = resolveLyrics({ ttml: ttmlLyrics, ncm: ncmLyrics, ncmParsed, qq: qqLyrics, qqParsed, kugou: kugouLyrics, kugouParsed, pin: siteKind })
    const pending = fresh == null
      ? Boolean(id != null && id > 0 && !autoLoad)
      : (fresh.ncm === undefined || fresh.ttml === undefined || fresh.qq === undefined || fresh.kugou === undefined)
    return {
      // 音译对齐到原文音节（逐字音译），再按这一来源的整体偏移平移时间
      lyrics: shiftLyrics(withRomanizationWords(resolution.lyrics), offsets[resolution.lyrics.source] ?? 0),
      candidates: resolution.candidates,
      kind: resolution.kind,
      pending,
      status: resolution.lyrics.lines.length > 0 ? 'ready' : pending ? 'loading' : 'none',
      siteKind,
      isSiteVersion: siteKind == null || resolution.kind === siteKind,
    }
  }, [autoLoad, fresh, id, kugouLyrics, kugouParsed, ncmLyrics, ncmParsed, offsets, qqLyrics, qqParsed, siteKind, ttmlLyrics])
  return result
}

/** 一首歌最终显示的歌词：获取各来源并按同一套规则选择（读者不选来源，一律按全站版本）；track 用于去掉「歌名 - 歌手」等署名行 */
export function useResolvedSongLyrics(id: number | null, track?: LyricTrackInfo | null): SongLyrics {
  return useResolvedSongLyricsInternal(id, track, true)
}

/** 被动订阅已由空闲预取器加载的相邻曲目歌词（自身绝不主动发起网络请求） */
export function usePassiveResolvedSongLyrics(id: number | null, track?: LyricTrackInfo | null): SongLyrics {
  return useResolvedSongLyricsInternal(id, track, false)
}

/** 用缓存快照补齐还在请求中（undefined）或失败（null）的来源 */
export function withCachedSources(sources: SongLyricSources | null): SongLyricSources | null {
  const cache = sources?.cache
  if (!sources || !cache)
    return sources
  return {
    ...sources,
    ncm: sources.ncm ?? cache.ncm ?? sources.ncm,
    ttml: sources.ttml ?? cache.ttml ?? sources.ttml,
    qq: sources.qq ?? cache.qq ?? sources.qq,
    kugou: sources.kugou ?? cache.kugou ?? sources.kugou,
  }
}

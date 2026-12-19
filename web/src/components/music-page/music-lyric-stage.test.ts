import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MusicLyricStage } from './music-lyric-stage'

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }))
vi.mock('@/hooks/use-hdr-highlight', () => ({ useHdrEnabled: () => false }))
vi.mock('@/lib/lyrics/lyric-fonts', () => ({ loadLyricFonts: vi.fn() }))
vi.mock('@/lib/lyrics/rhythm/source', () => ({ rhythmModelFor: () => null }))
vi.mock('./lyric-source-badge', () => ({ lyricSourceLabel: () => null }))

// 模拟命中预取缓存，切歌时不经过 loading，时钟和播放回调保持稳定。
const clock = { subscribe: () => () => {} }
const actions = { getAudio: vi.fn(), seek: vi.fn(), play: vi.fn() }
let trackId = 1
vi.mock('@/contexts/music-context', () => ({
  useMusicClockStore: () => clock,
  useMusic: () => ({
    ...actions,
    currentTrack: { id: trackId },
    lyricStatus: 'ready',
    lyrics: {
      source: 'ttml-custom',
      wordTimed: true,
      instrumental: false,
      lines: [{
        start: 0,
        end: 2000,
        isDuet: false,
        isBackground: false,
        words: [{ text: `歌曲${trackId}`, start: 0, end: 2000 }],
      }],
    },
  }),
}))

it('连续切换已有歌词的歌曲时，当前舞台始终渲染对应的歌词', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    for (const id of [1, 2, 1]) {
      trackId = id
      act(() => root.render(createElement(MusicLyricStage, { stagePush: 0.1 })))
      expect(host.querySelector('.lyric-player .lyric-main')?.textContent).toBe(`歌曲${id}`)
    }
  }
  finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

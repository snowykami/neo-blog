import { describe, expect, it } from 'vitest'
import definition from './bilibili-video.content'
import { clipLabel, validRange, videoLink } from './clip'

const bvid = 'BV1tnSAzFEhX'

describe('文章中的 B 站视频片段', () => {
  it('只保存 BV 号和秒数，缺省时引用全片', () => {
    expect(definition.schema.safeParse({}).success).toBe(false)
    expect(definition.schema.parse({ bvid, src: 'https://example.com' })).toEqual({ bvid, start: 0, end: 0 })
    expect(definition.schema.safeParse({ bvid: '../video' }).success).toBe(false)
    expect(definition.schema.safeParse({ bvid, start: 42, end: 40 }).success).toBe(false)
  })

  it('允许从指定秒数播放到末尾，拒绝空片段和非整秒', () => {
    expect(validRange(30, 0)).toBe(true)
    expect(validRange(0, 1)).toBe(true)
    expect(validRange(30, 30)).toBe(false)
    expect(validRange(-1, 2)).toBe(false)
    expect(validRange(1, 1.5)).toBe(false)
  })

  it('降级链接保留起点，文本保留跨小时的时间范围', () => {
    const label = clipLabel(3599, 3602)
    expect(label).toBe('00:59:59 – 01:00:02')
    const fallback = JSON.stringify(definition.fallback({ bvid, start: 3599, end: 3602 }))
    expect(fallback).toContain(label)
    expect(fallback).toContain(videoLink(bvid, 3599))
    expect(videoLink(bvid, 3599)).toContain('?t=3599')
  })
})

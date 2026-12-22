export const BV_ID = /^BV[A-Za-z0-9]{10}$/

export interface VideoClip {
  bvid: string
  start: number
  end: number
}

// 以整秒保存，end 为 0 表示播放到自然结束。
export function validRange(start: number, end: number) {
  return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && (end === 0 || end > start)
}

export function videoLink(bvid: string, start: number) {
  return `https://www.bilibili.com/video/${bvid}/${start ? `?t=${start}` : ''}`
}

export function timestamp(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0'))
    .join(':')
}

export function clipLabel(start: number, end: number) {
  return `${timestamp(start)} – ${end ? timestamp(end) : '…'}`
}

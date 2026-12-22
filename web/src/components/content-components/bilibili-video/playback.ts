export function bindClip(el: HTMLVideoElement, start: number, end: number, onInvalid: () => void) {
  // 原生进度条、键盘跳转、倍速及重播都遵守片段边界。
  let timer: ReturnType<typeof setTimeout>
  function check() {
    clearTimeout(timer)
    if (!Number.isFinite(el.duration))
      return
    if (start >= el.duration) {
      el.pause()
      onInvalid()
      return
    }
    if (el.currentTime < start)
      el.currentTime = start
    if (end && el.currentTime >= end) {
      el.pause()
      if (el.currentTime > end)
        el.currentTime = end
      return
    }
    if (end && !el.paused && el.playbackRate > 0)
      timer = setTimeout(check, Math.max(16, (end - el.currentTime) * 1000 / el.playbackRate))
  }
  function play() {
    if (end && el.currentTime >= end)
      el.currentTime = start
    check()
  }
  const events = ['loadedmetadata', 'timeupdate', 'seeking', 'ratechange', 'pause']
  events.forEach(event => el.addEventListener(event, check))
  el.addEventListener('play', play)
  check()
  return () => {
    clearTimeout(timer)
    events.forEach(event => el.removeEventListener(event, check))
    el.removeEventListener('play', play)
  }
}

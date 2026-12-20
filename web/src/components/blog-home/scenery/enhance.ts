// 首页复用服务端 SVG 文档，控制台复用本地预览，两者都不改写静态首帧。
export function enhance(host: Element, svg: SVGSVGElement) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let visible = false
  const animations: Animation[] = []
  const planes = Array.from(svg.querySelectorAll<SVGGElement>('[data-depth]'))

  function shift(x = 0, y = 0) {
    for (const node of planes) {
      const depth = Number(node.dataset.depth)
      node.setAttribute('transform', `translate(${-x * depth * 14} ${-y * depth * 5})`)
    }
  }

  function move(event: PointerEvent) {
    if (event.pointerType === 'touch')
      return
    const b = host.getBoundingClientRect()
    if (event.clientY < b.top || event.clientY > b.bottom || event.clientX < b.left || event.clientX > b.right)
      return shift()
    shift((event.clientX - b.left) * 2 / b.width - 1, (event.clientY - b.top) * 2 / b.height - 1)
  }

  function sync() {
    if (!visible || reduced.matches || document.hidden) {
      window.removeEventListener('pointermove', move)
      shift()
      for (const animation of animations)
        animation.pause()
      return
    }
    window.addEventListener('pointermove', move)
    if (animations.length) {
      for (const animation of animations)
        animation.play()
      return
    }
    for (const node of svg.querySelectorAll<SVGGElement>('[data-motion]')) {
      const [x0, y0, x, y, seconds, offset, loop] = node.dataset.motion!.split(' ').map(Number)
      const from = `translate(${x0}px, ${y0}px)`
      const to = `translate(${x}px, ${y}px)`
      animations.push(node.animate({ transform: loop ? [from, to] : [from, to, from] }, {
        duration: seconds * 1000,
        delay: -offset * 1000,
        iterations: Infinity,
      }))
    }
  }

  // 在窄屏上将裁剪范围移到 JSON 指定的焦点，不缩放单独的轴。
  const focus = Number(svg.dataset.focus)
  const resize = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = host
    if (!clientHeight || !clientWidth)
      return
    const width = Math.min(1600, 1080 * clientWidth / clientHeight)
    const left = Math.max(0, Math.min(1600 - width, focus - width / 2))
    svg.setAttribute('viewBox', `${left} -552 ${width} 1080`)
  })
  resize.observe(host)
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    sync()
  })
  observer.observe(host)
  document.addEventListener('visibilitychange', sync)
  reduced.addEventListener('change', sync)
  return () => {
    resize.disconnect()
    observer.disconnect()
    document.removeEventListener('visibilitychange', sync)
    reduced.removeEventListener('change', sync)
    window.removeEventListener('pointermove', move)
    for (const animation of animations)
      animation.cancel()
    shift()
  }
}

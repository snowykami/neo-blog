import type { Layer, Scene } from './scene'

export function illustrate(d: Scene, top: number, id: string) {
  const { sin, cos, abs, min, max, round } = Math
  let seed = 0
  const rand = () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  const r = (a: number, b: number) => Math.round((a + rand() * (b - a)) * 10) / 10
  const pick = (a: string[]) => a[Math.floor(rand() * a.length)]
  const p = d.times[d.time]
  const pal = (k: 'cloud' | 'leaf' | 'hill' | 'sky' | 'sea') => p[k].split(' ').map(v => `#${v}`)
  const C = pal('cloud')
  const L = pal('leaf')
  const A = pal('hill')
  const S = pal('sky')
  const W = pal('sea')
  const I = `#${p.ink}`
  const N = p.night
  const lit = p.lights
  const cream = N ? '#a8bbd6' : lit ? '#ffe8ce' : '#fffced'
  const light = lit ? '#ffe59a' : '#fffced'
  const red = N ? '#bf626d' : lit ? '#ea6659' : '#ed5747'
  const sun = p.sunX * 1600
  const sy = -top * p.sunY
  const many = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('')
  const url = (k: string) => `url(#${id}${k})`
  const group = (attr: string, s: string) => `<g ${attr}>${s}</g>`
  const at = (x: number, y: number, s: string, k = 1, a = 0) =>
    group(
      `transform="translate(${x} ${y}) rotate(${a}) scale(${k})"`,
      s,
    )
  const fade = (v: number, s: string) => group(`opacity="${v}"`, s)
  const path = (f: string, d: string) => `<path fill="${f}" d="${d}"/>`
  const line = (col: string, w: number, d: string) =>
    `<path fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" d="${d}"/>`
  const box = (col: string, x: number, y: number, w: number, h: number, k = 0) =>
    `<rect fill="${col}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${k}"/>`
  const e = (f: string, x: number, y: number, w: number, h = w) =>
    `<ellipse fill="${f}" cx="${x}" cy="${y}" rx="${w}" ry="${h}"/>`
  // 首帧就是静态构图。周期与位移只作为数据，客户端可按需启用。
  function motion(x: number, y: number, duration: number, offset = 0, fromX = 0, fromY = 0, loop = false) {
    const phase = loop ? (offset % duration) / duration : 0
    const initialX = fromX + (x - fromX) * phase
    const initialY = fromY + (y - fromY) * phase
    return `transform="translate(${initialX} ${initialY})" data-motion="${fromX} ${fromY} ${x} ${y} ${duration} ${offset} ${Number(loop)}"`
  }
  const grad = (key: string, colors: string[], radial = false) => {
    const tag = radial ? 'radialGradient' : 'linearGradient'
    return (
      `<${tag} id="${id}${key
      }" ${radial ? '' : 'x2="0" y2="1"'}>${
        many(
          colors.length,
          i =>
            `<stop offset="${i / (colors.length - 1)}" stop-color="${colors[i]}"/>`,
        )
      }</${tag}>`
    )
  }
  const defs
    = `<linearGradient id="${id}beam"><stop stop-color="${light}" stop-opacity="0"/><stop offset="1" stop-color="${light}" stop-opacity=".55"/></linearGradient>${grad('sky', S)}${grad('water', W)
    }${grad('basalt', [A[2], I])
    }${grad('meadow', [L[2], L[4], L[3]])
    }${grad(
      'body',
      N ? ['#91abc9', '#6590ad', '#487994'] : ['#fffce3', '#fff5ca', '#ffcd7a'],
    )
    }${grad('stripe', N ? ['#ee9666', '#d75243'] : ['#ff9951', '#eb5637'])
    }${grad('shade', [`${I}00`, `${I}70`])
    }${grad('gold', ['#fffaad', '#ff8630', '#ffca5a'])
    }${grad('pool', [`${light}b6`, `${light}00`], true)
    }${grad('grass', [L[3], L[2], L[1]])
    }${grad('halo', [`${light}eb`, `${light}35`, `${light}00`], true)
    }${grad('cloud', [C[3], C[2], C[1], C[0]])
    }${grad('glass', [I, A[1]])
    }${grad('mist', [`${S[2]}00`, `${S[2]}ba`])}`
  const glow = (x: number, y: number, R: number) => e(url('halo'), x, y, R)
  function cloud() {
    let s = path(
      url('cloud'),
      'M-413 -24Q-364 -52 -297 -50Q-261 -130 -176 -109Q-154 -218 -70 -216C-43 -346 138 -302 125 -202Q235 -206 239 -115Q334 -126 351 -67L435 -27Q218 4 0 -4T-413 -24',
    )
    const parts = []
    for (let i = 0; i < 106; i++) {
      const x = r(-372, 368)
      const height = 38 + 206 * Math.exp(-((x - 8) ** 2) / 25100)
      const y = -height * r(0.47, 1)
      const a = min(r(19, 88), -y * 0.79)
      parts.push({ x, y, a })
    }
    parts.sort((a, b) => a.y - b.y)
    for (const { x, y, a } of parts) {
      const k = y < -156 ? 0 : y < -90 ? 1 : 2
      s += at(
        x,
        y,
        e(k === 0 ? C[2] : C[1], 0, 0, 1, 0.77)
        + path(
          k === 2 ? C[2] : C[3],
          'M-1 0C-1 -.78 .28 -1.14 .91 -.32C.56 -.55 .39 -.32 .28 -.19Q-.13 -.3 -.32 .14Q-.65 -.07 -1 .19Z',
        )
        + path(
          `${C[0]}68`,
          'M-.62 .32Q-.15 .64 .33 .27Q.65 .38 .97 -.06C.98 .88 -.38 1.13 -.62 .32',
        ),
        a,
        r(-22, 24),
      )
    }
    return group(
      motion(33, 0, 44),
      s
      + many(42, () =>
        e(pick(C), r(-458, 439), r(-48, 1), r(7, 72), r(0.8, 4)))
      + e(`${C[1]}91`, 0, -25, 339, 29),
    )
  }
  function shrub(x: number, y: number, w: number, colors: string[]) {
    let s = ''
    for (let i = 0; i < 14; i++) {
      const a = i * 2.4
      const q = r(0.16, 0.86)
      const u = cos(a) * q
      const v = sin(a) * q * 0.68
      s += e(
        colors[v < -0.28 ? 2 : v < 0 ? 1 : 0],
        u,
        v,
        r(0.28, 0.52),
        r(0.23, 0.38),
      )
    }
    for (let i = 0; i < 20; i++) {
      const u = r(-0.98, 0.99)
      const v = r(-0.69, 0.35)
      const k = v < -0.34 ? 4 : v < -0.08 ? 3 : 2
      s += at(
        u,
        v,
        path(
          colors[k],
          'M0 0Q.04 -.21 .29 -.18Q.26 0 0 0M0 0Q-.25 -.04 -.19 -.21Q.01 -.17 0 0',
        ),
        r(0.34, 0.92),
        r(-48, 46),
      )
    }
    return at(x, y, s, w)
  }
  function tree(o: Layer) {
    const colors = o.bloom
      ? N
        ? ['#634e93', '#775692', '#a069ac', '#d689bf', '#fac2db']
        : ['#bf6894', '#e788a8', '#ffa9bd', '#ffd0d6', '#fff2eb']
      : L
    let s
      = path(
        I,
        'M-61 14Q-11 -17 -31 -130Q-42 -174 -156 -233L-101 -220L-24 -177Q-22 -235 -83 -301Q-34 -284 7 -171Q61 -204 103 -262Q121 -253 71 -201Q5 -140 15 -92Q16 -18 59 11L12 4L-3 16L-12 5Z',
      ) + path(A[2], 'M-29 5Q-5 -17 -17 -132Q7 -99 -3 -10Z')
    if (!o.bloom) {
      s += path(
        I,
        'M-14 -26Q74 -66 135 -155L174 -187L166 -158Q105 -74 0 -8Z M-4 -23Q-91 -52 -181 -167L-201 -170Q-119 -49 -5 -4Z',
      )
    }
    const parts: [number, number, number][] = []
    for (let i = 0; i < 44; i++) {
      const x = r(-205, 205)
      const y = -251 + r(-68, 58) + x * x * 0.0017
      parts.push([x, y, r(34, 71)])
    }
    parts.sort((a, b) => a[1] - b[1])
    for (const t of parts) s += shrub(...t, colors)
    if (o.bloom) {
      s
        = e(`${I}40`, 0, 9, 114, 12)
          + s
          + many(8, i => shrub(i * 23 - 78, 8 + r(-4, 4), r(15, 29), L))
          + many(48, () =>
            at(r(-120, 118), r(3, 29), e(colors[4], 0, 0, 4, 1.5), 1, r(-45, 45)))
    }
    return s
  }
  function flowers(x: number, y: number, k: number) {
    return at(
      x,
      y,
      line(L[1], 2, 'M0 8Q0 -32 10 -49')
      + path(
        L[3],
        'M1 -7Q-28 -10 -26 -30Q-3 -30 1 -7M4 -23Q16 -43 33 -34Q25 -14 4 -23',
      )
      + at(
        10,
        -49,
        many(8, i => at(0, 0, e(cream, 0, -6, 3.3, 6.1), 1, i * 45))
        + e('#ffb937', 0, 0, 4),
      ),
      k,
      r(-34, 42),
    )
  }
  function car(i: number, n: number) {
    let s
      = box(I, 0, -6, 195, 6, 3)
        + box(I, 12, -54, 166, 9, 4)
        + box(url('body'), 1, -49, 192, 44, 6)
        + box(url('stripe'), 1, -20, 192, 11)
        + box('#f59148', 1, -44, 192, 2)
        + box(I, 2, -9, 190, 1.7)
        + box(cream, 4, -48, 184, 1.5)
        + many(2, j => box(A[1], 28 + j * 88, -58, 43, 4, 2))
        + many(4, j => e(I, [18, 32, 161, 175][j], -2, 4))
    for (let j = 0; j < 10; j++) {
      const x = 7 + j * 18
      const door = j === 1 || j === 8
      if (door) {
        s
          += box(A[1], x - 1, -42, 18, 36, 1)
            + box(cream, x, -41, 16, 34)
            + box(url('stripe'), x, -20, 16, 11)
      }
      s
        += box(I, x, -40, 16, 17, 2)
          + box(lit ? light : url('glass'), x + 1, -39, 14, 15, 1)
      if (door)
        s += box(I, x + 7, -41, 1, -7 + 41)
      else s += path('#ffffff54', `M${x} -26l8 -13h5l-8 13Z`)
      if (lit)
        s += glow(x + 8, -32, 14)
      if (!door && (j + i) % 3 === 0)
        s += fade(0.65, e(I, x + 8, -30, 2.5) + box(I, x + 4, -28, 8, 5, 2))
    }
    if (i % 2 === 0)
      s += line(I, 2, 'M69 -53l-17 -5 17 -5h15')
    if (i === n - 1) {
      s
        += e(light, 190, -14, 3)
          + (lit
            ? glow(191, -14, 17)
            + path('#fff9c754', 'M191 -15L274 -32V-6L191 -12Z')
            : '')
    }
    if (!i)
      s += e(red, 4, -14, 2)
    return at(i * 197, 0, s)
  }
  // 节日细节放在景物自身的图层里，随景物裁切、遮挡与视差移动。
  const holiday = (name: string, content: string) => group(`data-holiday="${name}" display="none"`, content)
  const art: Record<Layer['type'], (o: Layer) => string> = {
    sky: () =>
      box(S[0], -40, -600, 1680, 600)
      + box(url('sky'), -40, -top - 10, 1680, top + 19)
      + box(S[2], -40, 8, 1680, 600)
      + (N
        ? many(250, () => e(cream, r(0, 1600), r(-top, 0), r(0.4, 1.8)))
        : '')
      + fade(0.57, glow(sun, sy, 175))
      + e('#fffde8', sun, sy, N ? 20 : 25)
      + (N
        ? holiday('mid-autumn', e('#fff6cb', sun, sy, 29))
        + at(sun > 800 ? 535 : 1065, -top * 0.62, holiday('new-year', many(14, i =>
          at(0, 0, line(i % 2 ? '#ffdb99' : '#ffefc4', 1.6, 'M0 -9Q2 -17 0 -29M0 -34v-1'), i % 2 ? 0.7 : 1, i * 360 / 14))))
        : '')
      + fade(
        0.26,
        many(13, () => {
          const x = r(-80, 1600)
          const y = r(-top, 0)
          return path(
            C[3],
            `M${x} ${y}q133 -35 288 -35q-191 13 -288 35`,
          )
        }),
      ),
    cloud: () => at(0, 0, cloud(), min(1, top / 410)),
    hills: () =>
      many(3, (j) => {
        let d = 'M-60 20'
        for (let x = -60; x <= 1700; x += 40) {
          const y
            = -91
              + j * 33
              + 23 * sin(x / 122 + j * 3)
              + 14 * sin(x / 73 + j)
              + r(-6, 6)
          d += `L${x} ${y}`
        }
        return (
          path(A[j], `${d}V90H-60Z`)
          + path(S[2] + ['73', '58', '36'][j], `${d}V90H-60Z`)
          + box(url('mist'), -50, -110 + j * 32, 1700, 112)
        )
      }),
    water: () =>
      box(url('water'), -60, 0, 1720, 380)
      + box(W[2], -60, 379, 1720, 150)
      + e(url('pool'), sun, 24, 332, 140)
      + fade(
        0.45,
        many(370, () =>
          e(
            pick([W[0], W[2], cream]),
            r(0, 1600),
            r(2, 418),
            r(2, 39),
            r(0.4, 1.6),
          )),
      )
      + fade(
        0.42,
        many(125, () => {
          const y = r(0, 321)
          return e(
            light,
            sun + r(-1, 1) * rand() * (89 + y * 0.4),
            y,
            r(2, 21),
            r(0.5, 2),
          )
        }),
      ),
    headland: () =>
      path(A[1], 'M-30 -85Q96 -71 156 -49T316 -24L455 11H-30Z')
      + path(A[2], 'M-30 -59Q68 -71 169 -27T364 26H-30Z')
      + line(C[2], 2, 'M-30 28H367')
      + fade(
        0.5,
        many(42, () => e(A[2], r(-20, 332), r(27, 39), r(3, 31), 1)),
      ),
    bough: () => {
      let out = ''
      for (const side of [0, 1]) {
        let leaves = ''
        for (let j = 0; j < 6; j++) {
          const x = r(-55, 60)
          const y = r(0, 60)
          const length = r(130, 275)
          const stroke = pick([L[0], L[1], L[0]])
          let stem = line(
            stroke,
            3,
            `M0 0q${length * 0.5} 0 ${length} -110`,
          )
          for (let k = 0; k < 10; k++) {
            const u = k * 0.11
            const v = length * u
            stem += at(
              v,
              -110 * u * u,
              path(k % 3 ? stroke : L[2], 'M0 0Q11 -44 62 -39Q49 1 0 0Z'),
              r(0.38, 1.15),
              k % 2 ? 33 : -44,
            )
          }
          leaves += at(x, y, stem, 1, r(-17, 4))
        }
        out += group(
          `transform="translate(${side ? 1600 : 0} ${top * 0.69}) scale(${side ? -1 : 1} 1)"`,
          leaves,
        )
      }
      return fade(0.96, out)
    },
    village: () =>
      many(70, (i) => {
        const x = i * 24
        const y = sin(i / 4) * 6
        return at(
          x,
          y,
          box(pick([cream, A[0], C[1]]), 0, -15, 31, 18)
          + path(A[2], 'M-4 -15L3 -24H26L34 -15Z')
          + box(lit ? light : A[1], 4, -12, 7, 7)
          + box(I, 16, -12, 6, 12),
          r(0.62, 1.12),
        )
      }) + path(A[2], 'M-50 0Q160 -13 410 1T902 0T1700 0V11H-50Z'),
    birds: () =>
      group(
        motion(72, -14, 22),
        many(5, i =>
          at(
            i * 33,
            sin(i * 4) * 18,
            line(I, 1.85, 'M-11 -3Q-3 -4 0 2Q4 -5 12 -5'),
            r(0.48, 1.08),
            r(-20, 18),
          )),
      ),
    viaduct: () =>
      many(12, i =>
        at(
          i * 151 - 38,
          0,
          path(`${I}25`, 'M-10 102h23l-39 73h-19Z')
          + box(A[2], -10, 17, 23, 86)
          + box(A[0], 5, 17, 8, 86)
          + path(I, 'M-28 15H31L13 38H-10Z')
          + e(W[2], 1, 104, 22, 2),
        ))
        + box(url('shade'), -40, 15, 1680, 14)
        + box(I, -40, 0, 1680, 18)
        + box(A[1], -40, 4, 1680, 8)
        + box(cream, -40, 4, 1680, 2)
        + many(80, i => box(A[2], 20 * i, 6, 1.4, 7))
        + many(9, i =>
          at(
            i * 214 - 18,
            0,
            line(I, 2.4, 'M0 0V-97M-6 -90H26M1 -68L21 -90')
            + line(I, 1.2, 'M0 -97Q107 -77 214 -97M0 -76H214M107 -87V-76')
            + (i % 2
              ? holiday('lantern', line(I, 1, 'M24 -90v10') + e(red, 24, -73, 8, 7)
              + box('#ffcc75', 21, -67, 6, 2) + line(red, 2, 'M24 -65v5'))
              : ''),
          )),
    train: (o) => {
      const n = o.cars || 3
      const l = n * 197
      const duration = (1780 + l) / (o.speed || 52)
      return group(
        o.speed === 0
          ? `transform="translate(${-l / 2} 0)"`
          : motion(890, 0, duration, duration / 2, -890 - l, 0, true),
        many(n, i => car(i, n)),
      )
    },
    tree,
    garden: () =>
      path(
        url('grass'),
        'M-50 96Q227 111 425 213T1020 237Q1330 157 1650 119V590H-50Z',
      )
      + many(60, (i) => {
        const x = i * 28
        return shrub(x, 257 - abs(800 - x) * 0.165 + r(-12, 19), r(26, 54), L)
      })
      + many(52, () => {
        const x = r(-20, 1620)
        return flowers(
          x,
          320 - abs(800 - x) * 0.18 + r(-44, 120),
          r(0.24, 0.88),
        )
      }),
    boat: () =>
      group(
        motion(12, 3, 8),
        path(I, 'M-40 -6H40L27 5H-26Z')
        + line(I, 2, 'M0 -6V-90')
        + path(cream, 'M-4 -83Q-28 -51 -32 -10H-4ZM4 -69V-11L30 -16Z')
        + path(red, 'M0 -89L24 -84L0 -79Z')
        + e(W[2], 0, 9, 52, 2),
      ),
    cape: () => {
      const edge
        = 'M-238 -21C-182 -38 -164 -24 -125 -28S-53 -12 4 -23S87 -42 145 -36S253 -74 335 -59S453 -81 605 -70'
      const face
        = `${edge
        }L605 119L384 100L311 113L199 91L133 96L69 76L-24 89L-112 74L-201 82L-274 65L-261 37L-244 25Z`
      const turf
        = `${edge
        }L605 -153Q388 -161 253 -114C167 -83 87 -89 -16 -91Q-181 -94 -238 -21Z`
      const rock = (x: number, y: number, size: number, flip: number) =>
        at(
          x,
          y,
          e(`${W[2]}8c`, 0, 2, 51, 4)
          + group(
            `transform="scale(${flip} 1)"`,
            path(I, 'M-38 0L-26 -15L-7 -22L17 -18L35 0Z')
            + path(A[2], 'M-38 0L-26 -15L-7 -22L17 -18L-9 -12L-18 0Z')
            + path(A[0], 'M-26 -15L-7 -22L17 -18L-10 -16Z'),
          )
          + path(W[0], 'M-64 1Q-34 -3 -22 -1T20 0Q38 -4 55 0Q16 4 -64 1Z'),
          size,
        )
      let out
        = `<defs><clipPath id="${id}shore"><path d="${face}"/></clipPath><clipPath id="${id}lawn"><path d="${turf}"/></clipPath></defs>`
      out += path(
        `${W[2]}77`,
        'M-285 63Q-222 82 -250 89L-95 96L-137 102L90 99L49 110L266 120L309 147H570V51Z',
      )
      out += path(url('basalt'), face)
      const facetsBase = [
        [
          `${A[1]}99`,
          'M-248 -51L-173 -61L-188 -8L-197 -3L-200 15L-239 29L-264 61Z',
        ],
        [`${I}aa`, 'M-239 29L-200 15L-163 12L-182 23L-196 42L-259 61Z'],
        [
          `${A[1]}4d`,
          'M-188 -8L-163 -45L-84 -57L-100 -7L-133 3L-128 9L-163 12L-200 15L-197 -3Z',
        ],
        [
          `${A[0]}63`,
          'M-208 21L-127 9L-98 -6L-101 5L-141 23L-169 25L-182 39L-187 58L-218 69L-193 30Z',
        ],
        [
          `${I}ac`,
          'M-141 23L-101 5L-96 -9L-61 -12L-74 17L-68 26L-99 28L-136 49L-167 56L-182 39L-169 25Z',
        ],
        [
          `${A[1]}5c`,
          'M-110 70L-90 38L-40 21L-55 -4L-16 -42L-25 1L-15 13L-33 41L-72 46Z',
        ],
        [
          `${I}aa`,
          'M-16 -42L17 -64L8 -8L-5 4L7 20L-15 27L-33 41L-15 13L-25 1Z',
        ],
        [`${A[1]}82`, 'M8 -8L40 -26L109 -45L78 -8L63 -5L60 6L19 15L-5 4Z'],
        [
          `${A[1]}50`,
          'M-32 45L7 20L60 6L54 14L27 30L9 56L-38 58L-61 79L-89 80L-80 58Z',
        ],
        [
          `${I}9c`,
          'M19 52L54 14L65 -4L127 -22L167 6L145 16L102 20L97 32L63 51Z',
        ],
        [`${A[0]}63`, 'M127 -22L158 -69L206 -69L182 -30L162 -21L151 -2Z'],
        [`${A[1]}77`, 'M97 32L102 20L179 8L170 36L118 64L84 56L37 79L55 48Z'],
        [`${I}85`, 'M180 9L182 -30L206 -49L232 -61L215 -16L225 16L168 51Z'],
        [`${A[0]}63`, 'M215 -16L239 -84L308 -87L281 -44L253 -29L238 0L225 16Z'],
        [`${A[1]}61`, 'M189 55L225 16L297 -4L333 14L293 43L242 52L216 77Z'],
        [`${I}88`, 'M281 -44L417 -87L399 -35L318 -9L313 0L253 -29Z'],
        [
          `${A[1]}6e`,
          'M318 -9L399 -35L463 -92L520 -88L464 -34L435 -30L416 13L384 20L338 62L293 43L333 14Z',
        ],
        [`${I}77`, 'M421 7L449 -32L580 -73L577 23L469 68L413 48Z'],
      ]
      let facets
        = facetsBase.map(([col, shape]) => path(col, shape)).join('')
          + path(
            `${I}65`,
            'M-275 67L-154 64L-110 70L-77 64L-44 80L-19 73L28 74L91 56L150 76L178 55L242 52L349 77L609 50V142H-300Z',
          )
      facets += path(
        `${I}88`,
        `${edge
        }l0 7Q405 -64 327 -45T176 -25Q124 -32 44 -13T-77 -10Q-120 -17 -156 -15T-244 -6Z`,
      )
      out += group(`clip-path="${url('shore')}"`, facets)
      out += path(url('meadow'), turf)
      out += group(
        `clip-path="${url('lawn')}"`,
        path(
          `${L[2]}bd`,
          'M-238 -21Q-170 -58 -52 -47T192 -68Q346 -121 587 -93V0H-240Z',
        )
        + many(125, () => {
          const x = r(-225, 545)
          const y = r(-86, -19)
          if (y < -51 && x > -115 && x < 334)
            return ''
          return at(
            x,
            y,
            path(
              `${pick([L[3], L[4], L[1]])}b3`,
              'M0 0q-2 -5 -4 -6q5 1 6 5l4 -3l-2 4Z',
            ),
            r(0.25, 0.91),
          )
        }),
      )
      out += many(16, i => shrub(251 + i * 22, -97 - r(2, 19), r(22, 39), L))
      out += fade(
        0.87,
        path(
          W[0],
          'M-370 69Q-312 70 -279 61L-260 64L-225 60Q-195 80 -136 72Q-162 82 -229 76T-370 69M-83 87Q-12 83 19 78T146 91Q62 86 37 90T-83 87',
        ),
      )
      for (const [x, y, k] of [
        [-286, 70, 0.85],
        [-232, 74, 0.41],
        [-157, 82, 1.2],
        [-120, 85, 0.52],
        [-51, 89, 0.37],
        [46, 84, 0.67],
        [104, 94, 1.12],
        [177, 94, 0.54],
        [225, 106, 0.84],
        [303, 113, 1.4],
        [361, 116, 0.53],
        [-328, 91, 0.35],
        [-203, 102, 0.61],
        [-175, 103, 0.26],
        [-87, 117, 0.43],
        [8, 106, 0.25],
      ])
        out += rock(x, y, k, x % 2 ? 1 : -1)
      return out
    },
    lighthouse: () => {
      const pane = lit ? light : A[1]
      const fence = at(
        -42,
        0,
        line(cream, 1.7, 'M-65 6Q-36 -1 -1 -1M-65 12Q-36 5 -1 5')
        + many(5, (i) => {
          const x = -65 + 16 * i
          const y = 6 * (1 - i / 4) ** 2
          return (
            box(cream, x, y - 3, 2.8, 16, 1)
            + e(`${L[1]}8c`, x + 3, y + 13, 5, 1)
          )
        }),
      )
      return (
        path(
          `${I}43`,
          'M-43 0Q-39 6 12 6L57 4L66 0L121 5L184 4L155 -1L43 -4Z',
        )
        + path(
          `${cream}ad`,
          'M68 3C63 16 107 17 139 10S208 -2 252 -2Q205 2 145 15C102 24 57 18 61 3Z',
        )
        + fence
        + box(cream, 32, -50, 125, 51)
        + path(`${A[2]}48`, 'M32 -46H157V-40H60L49 1H32Z')
        + box(I, 32, -2, 125, 4)
        + box(A[2], 117, -88, 13, 26)
        + box(I, 115, -89, 17, 4, 1)
        + path(red, 'M19 -47L45 -77H135L164 -47Z')
        + path(`${I}3d`, 'M134 -77L164 -47H152Z')
        + line(I, 2, 'M20 -46H164M45 -77H135')
        + box(I, 66, -35, 18, 36, 1)
        + box(A[2], 69, -32, 12, 30)
        + box(pane, 70, -30, 10, 11)
        + e(light, 78, -13, 1)
        + box(A[2], 63, 1, 24, 2)
        + box(cream, 60, 3, 30, 2)
        + many(3, i =>
          at(
            96 + 19 * i,
            -34,
            box(I, 0, 0, 12, 20, 1)
            + box(pane, 1.5, 1.5, 9, 17)
            + line(cream, 1, 'M6 1V19M1 9H11')
            + box(A[2], -1, 20, 14, 1.5),
          ))
          + path(N ? '#d3dbf3' : '#fff9db', 'M-43 0L-24 -174H24L43 0Q0 6 -43 0Z')
          + path(
            red,
            'M-36.3 -61L-30.9 -111Q0 -107 30.9 -111L36.3 -61Q0 -55 -36.3 -61Z',
          )
          + path('#49417c46', 'M6 -174H24L43 0Q32 2 13 2Q20 -82 6 -174')
          + path(`${I}44`, 'M-24 -169L24 -169L25 -161Q0 -155 -24 -161Z')
          + many(3, i =>
            at(
              -13,
              -152 + i * 54,
              box(I, -2, 0, 15, 24, 7)
              + box(pane, 1, 3, 9, 18, 4)
              + line(I, 1, 'M0 12H11'),
            ))
            + path(I, 'M-45 -6Q0 -1 45 -6L46 1Q0 7 -46 1Z')
            + path(A[2], 'M-45 -6Q-22 -3 9 -4V4Q-16 4 -46 1Z')
            + box(I, -37, -176, 74, 8, 2)
            + box(I, -22, -214, 44, 41)
            + box(light, -18, -208, 36, 28)
            + line(I, 2, 'M-6 -210V-177M6 -210V-177M-36 -174V-190H36V-174')
            + many(9, i => box(I, i * 8 - 32, -190, 1.4, 15))
            + path(red, 'M-31 -213Q-27 -233 0 -239Q27 -233 31 -213Z')
            + path(`${I}4f`, 'M0 -239Q27 -233 31 -213H16Q16 -228 0 -239Z')
            + line(I, 3, 'M-32 -213H32M0 -238V-254')
            + (lit
              ? fade(0.64, path(url('beam'), 'M-5 -199L-320 -230V-153L-5 -187Z'))
              + glow(0, -194, 72)
              + e('#fffed7', 0, -194, 6)
              : '')
      )
    },
    fuji: () =>
      path(
        A[1],
        'M-465 0Q-191 -61 -73 -196L-42 -207L6 -201L56 -204Q187 -81 454 0Z',
      )
      + path(
        C[2],
        'M-216 -90Q-139 -131 -73 -196L-42 -207L6 -201L56 -204L181 -110L91 -145L109 -117L45 -158L56 -123L8 -163L-41 -117L-22 -164L-121 -109L-96 -145Z',
      ),
    stairs: () =>
      path(url('grass'), 'M-910 0H910V600H-910Z')
      + many(550, () =>
        at(
          r(-842, 842),
          r(8, 417),
          e(pick(['#fff0eb', '#ffaac4', L[1]]), 0, 0, r(2, 8), r(1, 2.2)),
          1,
          r(-35, 35),
        ))
        + many(32, i =>
          shrub((i % 2 ? 1 : -1) * (234 + i * 21), 19, r(21, 45), L))
        + many(26, (i) => {
          const y = 9 * i + i * i * 0.63
          const w = 99 + y * 1.27
          return (
            box(A[2], -w, y, w * 2, 12 + i * 1.5)
            + box(C[1], -w, y, w * 2, 5 + i * 0.55)
            + box(C[3], -w, y, w * 2, 1.2)
            + box(`${I}33`, -w, y + 7, w * 2, 3)
            + box(A[1], i % 2 ? 36 : -65, y, 1, 5 + i * 0.55)
          )
        })
        + many(24, i =>
          [-1, 1].map(s => shrub((133 + i * 21) * s, i * 16, 32, L)).join('')),
    gate: () =>
      e(`${I}44`, 0, 2, 189, 12)
      + path(
        `${I}45`,
        'M-130 0L-225 69L-195 69L-107 0ZM108 0L185 69H215L133 0Z',
      )
      + [-1, 1]
        .map(s =>
          at(
            s * 121,
            0,
            box(N ? '#da505a' : '#dc3626', -15, -231, 30, 236)
            + box('#ffc180', -14, -203, 3, 188)
            + box('#8d284994', 5, -231, 10, 234)
            + box(I, -20, -27, 40, 34, 4)
            + box(I, -24, -224, 48, 12, 4),
          ),
        )
        .join('')
        + box(red, -169, -180, 338, 18, 3)
        + path(red, 'M-192 -232Q0 -210 192 -232L183 -206Q0 -187 -183 -206Z')
        + path(
          I,
          'M-218 -255Q-145 -228 0 -235Q145 -228 218 -255L193 -222Q0 -201 -193 -222Z',
        )
        + box('#f1b36f', -21, -216, 42, 53)
        + box(I, -18, -213, 36, 47)
        + line(light, 2, 'M-11 -202H11M-8 -196H8V-180H-8ZM0 -207V-174M-8 -188H8')
        + line('#eec179', 4, 'M-109 -151Q0 -99 109 -151')
        + many(7, i =>
          at(
            i * 30 - 90,
            -125 - 2 * (i - 3) ** 2,
            path(cream, 'M0 0H9V11H5V20H0V10H-4Z'),
          )),
    lamp: () =>
      box(I, -8, -83, 16, 88)
      + box(I, -26, -119, 52, 52, 4)
      + box(light, -20, -114, 40, 41)
      + line(red, 3, 'M0 -115V-71M-20 -93H20')
      + path(I, 'M-39 -117Q-15 -126 0 -151Q15 -126 39 -117Z')
      + (lit ? glow(0, -95, 68) : ''),
    petals: () =>
      many(52, () => group(
        motion(140, 560, r(13, 28), r(1, 31), 0, -580, true),
        at(r(-150, 1600), 0, e('#fff0f0', 0, 0, 6, 2.6), 1, r(-80, 89)),
      )),
    skyline: o =>
      many(round(36 / o.scale), (i) => {
        const h
          = r(103, 286)
            * (o.y > 150 ? 0.82 : 1)
            * (1
              - 0.32 * Math.exp(-(((i * 52 - 65) * o.scale - 910) ** 2) / 29000))
        const w = r(46, 82)
        const color = pick([I, A[2], A[1]])
        return at(
          i * 52 - 65,
          -h,
          box(color, 0, 0, w, h + 130)
          + box(I, 6, -8, w * 0.57, 9)
          + box(I, 14, -31, 1, 28)
          + box('#ffffff24', 0, 0, w * 0.26, h)
          + many(Math.floor(h / 15), j =>
            many(Math.floor((w - 5) / 11), k =>
              box(
                rand() > 0.84 && lit
                  ? ['#efc78b', '#f49b75', '#a3d3ef'][(j + k) % 3]
                  : `${A[0]}66`,
                5 + k * 11,
                6 + j * 15,
                6,
                7,
                1,
              ))),
        )
      }),
    tower: () =>
      fade(0.42, e(url('pool'), 0, -139, 146, 222))
      + many(16, (i) => {
        const w = 12 + i * i * 0.29
        const y = i * 14 - 229
        const u = 12 + (i + 1) ** 2 * 0.29
        return line(
          lit ? '#ff934c' : red,
          3,
          `M${-w} ${y}h${2 * w}l${-w - u} 14M${-w} ${y}l${w + u} 14`,
        )
      })
      + [-1, 1]
        .map(s =>
          line(
            lit ? url('gold') : red,
            8,
            `M${s * 12} -235 Q${s * 12} -112 ${s * 86} 0`,
          ),
        )
        .join('')
        + box(I, -39, -156, 78, 23)
        + box(light, -38, -151, 76, 10)
        + box(red, -5, -305, 10, 79)
        + many(5, i => box(cream, -5, -300 + i * 16, 10, 7))
        + line(I, 4, 'M-90 16H90M-84 0L-108 45M84 0L108 45')
        + path(
          lit ? '#ff9542' : red,
          'M-90 -5L-122 49H-92Q0 -32 92 49H122L90 -5Z',
        )
        + e(light, 0, -307, 4)
        + glow(0, -306, 19),
    rail: () =>
      box(I, -40, 0, 1680, 500)
      + box(A[2], -40, 0, 1680, 4)
      + many(36, () => e(`${A[2]}55`, r(0, 1600), r(7, 60), r(10, 65), 1.6))
      + many(89, i => box(I, i * 19 - 25, -60, 3, 65))
      + box(I, -30, -64, 1660, 8)
      + box(A[1], -30, -64, 1660, 2),
    path: o => path(`#${o.fill}`, o.d ?? ''),
  }
  const heights: Partial<Record<Layer['type'], number>> = { gate: 255, tower: 311, lighthouse: 254, fuji: 208 }
  const layers = d.layers
    .map((o, i) => {
      seed = d.seed + 12345 * i
      let scale = o.scale || 1
      const height = heights[o.type]
      if (height)
        scale = min(scale, max(0.1, (top + o.y - 22) / height))
      const content = fade(o.opacity ?? 1, at(o.x, o.y, art[o.type](o), scale))
      return o.depth ? group(`data-depth="${o.depth}"`, content) : content
    })
    .join('')
  return `<defs>${defs}</defs>${layers}`
}

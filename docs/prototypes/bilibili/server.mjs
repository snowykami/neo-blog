// node docs/prototypes/bilibili/server.mjs，只有元数据和播放地址经过本地服务。
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'

const host = '127.0.0.1:4178'
const origin = 'http://' + host

async function query(path, params) {
  const url = new URL(path, 'https://api.bilibili.com')
  url.search = new URLSearchParams(params)
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json', 'User-Agent': 'neo-blog-local-demo/1.0' },
  })
  if (!response.ok) throw Error(path + ' HTTP ' + response.status)
  const json = await response.json()
  if (json.code !== 0) throw Error(path + ' ' + json.code + ' ' + json.message)
  return json.data
}

createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  const url = URL.parse(req.url, origin)
  if (!url) return res.writeHead(400).end()
  if (req.headers.host !== host || req.method !== 'GET' || !['/', '/resolve'].includes(url.pathname)) {
    res.writeHead(404).end()
    return
  }
  try {
    if (url.pathname === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.end(await readFile(new URL('index.html', import.meta.url)))
    }
    res.setHeader('Content-Type', 'application/json')
    const bvid = url.searchParams.get('bvid')
    const qn = url.searchParams.get('qn') || '64'
    const p = Number(url.searchParams.get('p'))
    if (req.headers['x-demo'] !== '1' || !/^BV[0-9A-Za-z]{10}$/.test(bvid) || !Number.isSafeInteger(p) || p < 1 || !['16', '64', '80'].includes(qn))
      return res.writeHead(400).end(JSON.stringify({ error: '请求参数错误' }))
    const info = await query('/x/web-interface/view', { bvid })
    const page = info.pages?.[p - 1]
    if (!page) throw Error('视频不存在该分 P')
    const data = await query('/x/player/playurl', { bvid, cid: page.cid, platform: 'html5', fnval: '1', qn })
    if (data.durl?.length !== 1) throw Error('未获得单段 MP4，无法使用原生 video')
    const media = new URL(data.durl[0].url)
    if (media.protocol !== 'https:' || !media.hostname.endsWith('.bilivideo.com'))
      throw Error('未返回 HTTPS bilivideo.com 媒体地址')
    res.end(JSON.stringify({ title: info.title, quality: data.quality, src: media.href }))
  } catch (e) {
    res.writeHead(502).end(JSON.stringify({ error: e.cause?.code || e.message }))
  }
}).listen(4178, '127.0.0.1', () => console.log(origin))

import { TvMinimalPlayIcon } from 'lucide-react'
import dynamic from 'next/dynamic'
import { z } from 'zod'
import { defineContentComponent } from '../define'
import { BV_ID, clipLabel, validRange, videoLink } from './clip'

const schema = z.object({
  bvid: z.string().trim().default(''),
  start: z.number().int().nonnegative().default(0),
  end: z.number().int().nonnegative().default(0),
}).refine(({ bvid }) => BV_ID.test(bvid), { path: ['bvid'] }).refine(({ start, end }) => validRange(start, end), { path: ['end'] })

export default defineContentComponent({
  name: 'bilibiliVideo',
  version: 1,
  schema,
  component: dynamic(() => import('./bilibili-video')),
  icon: TvMinimalPlayIcon,
  keywords: ['bilibili', 'b站', '哔哩哔哩', '视频', '片段', 'video', 'bv'],
  fallback: ({ bvid, start, end }: z.output<typeof schema>) => [
    ['p', {}, ['a', { href: videoLink(bvid, start), target: '_blank', rel: 'noopener noreferrer' }, start || end ? `${bvid} · ${clipLabel(start, end)}` : bvid]],
  ],
  example: () => ({ bvid: 'BV1tnSAzFEhX', start: 30, end: 60 }),
  editor: {
    action: dynamic(() => import('./editor')),
    isFieldVisible: () => false,
  },
})

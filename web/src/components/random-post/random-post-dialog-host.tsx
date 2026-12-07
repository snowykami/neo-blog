'use client'

import dynamic from 'next/dynamic'
import { useState } from 'react'
import { useRandomPostDialogOpen } from '@/contexts/random-post-dialog'

const RandomPostDialog = dynamic(
  () => import('./random-post-dialog').then(m => m.RandomPostDialog),
  { ssr: false },
)

/**
 * 挂载在 MainShell 的懒加载宿主：首次点击「随机」之前不下载弹层与老虎机代码，首屏零体积开销
 */
export function RandomPostDialogHost() {
  const open = useRandomPostDialogOpen()
  const [everOpened, setEverOpened] = useState(false)

  if (open && !everOpened)
    setEverOpened(true)

  if (!everOpened && !open)
    return null

  return <RandomPostDialog />
}

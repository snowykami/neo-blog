'use client'

import { SiteShell } from '@/components/layout/site-shell'
import { RandomSlotMachine } from '@/components/random-post/random-slot-machine'

export function RandomPost() {
  return (
    <SiteShell className="max-w-[60rem]">
      <RandomSlotMachine variant="page" />
    </SiteShell>
  )
}

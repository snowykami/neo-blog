'use client'

import { useSyncExternalStore } from 'react'

/**
 * 全局「随机漫游 · 三槽老虎机」弹层的轻量开关存储：
 * 顶栏菜单、移动端抽屉、⌘K 命令面板等任意入口调用 openRandomPostDialog() 即可唤醒，
 * 宿主组件（RandomPostDialogHost）在首次打开前不加载弹层本体，保证首屏零额外 JS 开销
 */
let isOpen = false
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot() {
  return isOpen
}

function getServerSnapshot() {
  return false
}

export function openRandomPostDialog() {
  if (isOpen)
    return
  isOpen = true
  emit()
}

export function closeRandomPostDialog() {
  if (!isOpen)
    return
  isOpen = false
  emit()
}

export function setRandomPostDialogOpen(next: boolean) {
  if (isOpen === next)
    return
  isOpen = next
  emit()
}

export function useRandomPostDialogOpen(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

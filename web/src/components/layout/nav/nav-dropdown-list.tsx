'use client'

import type { NavDropdownEntry, NavGroupItem } from './nav-shared'
import { ChevronRightIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import { NavigationMenuLink } from '@/components/ui/navigation-menu'
import { cn } from '@/lib/utils'
import { isActivePath, isNavEntryActive, isNavGroupItem, NavItemLink } from './nav-shared'

interface Point {
  x: number
  y: number
}

/** 2D 叉积符号：用于判断点 p 是否在三角形 (a, b, c) 内（支持任意顺/逆时针顶点顺序） */
function sign(p1: Point, p2: Point, p3: Point): number {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
}

function isPointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const d1 = sign(p, a, b)
  const d2 = sign(p, b, c)
  const d3 = sign(p, c, a)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

const SAFE_TRIANGLE_DELAY_MS = 200
const SUBMENU_MIN_WIDTH_PX = 180
const SAFE_TRIANGLE_PAD_Y = 16

const itemBaseClass
  = 'flex w-full flex-row! items-center gap-2! rounded-lg! px-3 py-2 text-sm font-medium text-foreground/75 transition-colors hover:bg-primary/10! hover:text-primary! focus:bg-primary/10! focus:text-primary! focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const itemActiveClass = 'bg-primary/10 font-semibold text-secondary-foreground'

export interface NavDropdownListHandle {
  hasOpenSubmenu: () => boolean
  closeSubmenu: (restoreFocus?: boolean) => void
}

/**
 * 桌面端顶栏下拉菜单列表：
 * - 普通条目直接作为链接项渲染
 * - 文件夹条目展开为二级飞出菜单（向右展开，贴近视口右缘时自动向左翻转）
 * - 内置安全三角（Safe Triangle）热区保护：鼠标从文件夹行斜向移入二级菜单时经过相邻条目不会误关
 * - 完整键盘无障碍：ArrowRight/Enter/Space 展开并聚焦首项，ArrowLeft/Escape 收起并归还焦点，ArrowUp/ArrowDown 在子菜单内导航
 */
export function NavDropdownList({
  entries,
  pathname,
  onNavigate,
  ref,
}: {
  entries: NavDropdownEntry[]
  pathname: string
  onNavigate?: () => void
  ref?: React.Ref<NavDropdownListHandle>
}) {
  const routeT = useTranslations('Route')
  const baseId = useId()
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const [openSide, setOpenSide] = useState<'right' | 'left'>('right')

  const triggerRefs = useRef(new Map<string, HTMLButtonElement | null>())
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const lastPointerRef = useRef<Point | null>(null)
  const prevPointerRef = useRef<Point | null>(null)
  const lastPointerTypeRef = useRef<string>('mouse')
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingTargetRef = useRef<string | null>(null)

  const clearPendingTimer = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
    pendingTargetRef.current = null
  }, [])

  useEffect(() => clearPendingTimer, [clearPendingTimer])

  const openSubmenu = useCallback((groupTitle: string) => {
    clearPendingTimer()
    const triggerEl = triggerRefs.current.get(groupTitle)
    if (triggerEl && typeof window !== 'undefined') {
      const rect = triggerEl.getBoundingClientRect()
      setOpenSide(rect.right + SUBMENU_MIN_WIDTH_PX + 16 > window.innerWidth ? 'left' : 'right')
    }
    setOpenGroup(groupTitle)
  }, [clearPendingTimer])

  const closeSubmenu = useCallback((restoreFocus = false) => {
    clearPendingTimer()
    setOpenGroup((prev) => {
      if (restoreFocus && prev) {
        requestAnimationFrame(() => triggerRefs.current.get(prev)?.focus())
      }
      return null
    })
  }, [clearPendingTimer])

  useImperativeHandle(ref, () => ({
    hasOpenSubmenu: () => openGroup !== null,
    closeSubmenu,
  }), [closeSubmenu, openGroup])

  /** 判断当前指针是否正沿着安全三角朝已展开的二级菜单移动 */
  const isMovingTowardSubmenu = useCallback((current: Point): boolean => {
    if (!openGroup || !submenuRef.current || !prevPointerRef.current)
      return false
    const rect = submenuRef.current.getBoundingClientRect()
    // 指针已经在二级菜单内部
    if (
      current.x >= rect.left
      && current.x <= rect.right
      && current.y >= rect.top
      && current.y <= rect.bottom
    ) {
      return true
    }
    const edgeX = openSide === 'right' ? rect.left : rect.right
    const movingHorizontally = openSide === 'right'
      ? current.x >= prevPointerRef.current.x
      : current.x <= prevPointerRef.current.x
    if (!movingHorizontally)
      return false
    const cornerTop: Point = { x: edgeX, y: rect.top - SAFE_TRIANGLE_PAD_Y }
    const cornerBottom: Point = { x: edgeX, y: rect.bottom + SAFE_TRIANGLE_PAD_Y }
    return isPointInTriangle(current, prevPointerRef.current, cornerTop, cornerBottom)
  }, [openGroup, openSide])

  const armPendingSwitch = useCallback((targetGroup: string | null) => {
    clearPendingTimer()
    pendingTargetRef.current = targetGroup
    pendingTimerRef.current = setTimeout(() => {
      pendingTimerRef.current = null
      const nextTarget = pendingTargetRef.current
      pendingTargetRef.current = null
      if (nextTarget)
        openSubmenu(nextTarget)
      else
        setOpenGroup(null)
    }, SAFE_TRIANGLE_DELAY_MS)
  }, [clearPendingTimer, openSubmenu])

  const handleListPointerMove = useCallback((e: React.PointerEvent<HTMLUListElement>) => {
    if (e.pointerType !== 'mouse')
      return
    const nextPoint: Point = { x: e.clientX, y: e.clientY }
    if (!lastPointerRef.current) {
      lastPointerRef.current = nextPoint
      prevPointerRef.current = nextPoint
      return
    }
    const dx = Math.abs(nextPoint.x - lastPointerRef.current.x)
    const dy = Math.abs(nextPoint.y - lastPointerRef.current.y)
    if (dx + dy >= 2) {
      prevPointerRef.current = lastPointerRef.current
      lastPointerRef.current = nextPoint
      // 若处于安全三角保护延迟期且仍在朝二级菜单移动，自动续期避免慢速跨行提前关闭
      if (pendingTimerRef.current !== null && isMovingTowardSubmenu(nextPoint)) {
        armPendingSwitch(pendingTargetRef.current)
      }
    }
  }, [armPendingSwitch, isMovingTowardSubmenu])

  const scheduleOrSwitch = useCallback((targetGroup: string | null, e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse')
      return
    const currentPoint: Point = { x: e.clientX, y: e.clientY }
    // 兜底初始化指针锚点：避免刚进入文件夹行就立刻斜向滑出时 prevPointerRef 仍为空
    if (!lastPointerRef.current)
      lastPointerRef.current = currentPoint
    if (!prevPointerRef.current)
      prevPointerRef.current = lastPointerRef.current
    if (targetGroup === openGroup) {
      clearPendingTimer()
      return
    }
    if (openGroup && isMovingTowardSubmenu(currentPoint)) {
      armPendingSwitch(targetGroup)
      return
    }
    if (targetGroup)
      openSubmenu(targetGroup)
    else
      closeSubmenu(false)
  }, [armPendingSwitch, clearPendingTimer, closeSubmenu, isMovingTowardSubmenu, openGroup, openSubmenu])

  const focusFirstSubmenuItem = useCallback(() => {
    requestAnimationFrame(() => {
      const first = submenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')
      first?.focus()
    })
  }, [])

  const handleGroupTriggerKeyDown = useCallback((group: NavGroupItem, e: React.KeyboardEvent<HTMLButtonElement>) => {
    const expandKey = openSide === 'right' ? 'ArrowRight' : 'ArrowLeft'
    const collapseKey = openSide === 'right' ? 'ArrowLeft' : 'ArrowRight'
    if (e.key === expandKey || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      openSubmenu(group.title)
      focusFirstSubmenuItem()
    }
    else if (e.key === collapseKey || e.key === 'Escape') {
      if (openGroup === group.title) {
        e.preventDefault()
        e.stopPropagation()
        closeSubmenu(true)
      }
    }
  }, [closeSubmenu, focusFirstSubmenuItem, openGroup, openSide, openSubmenu])

  const handleSubmenuKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const collapseKey = openSide === 'right' ? 'ArrowLeft' : 'ArrowRight'
    if (e.key === collapseKey || e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeSubmenu(true)
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      const items = Array.from(submenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
      if (items.length === 0)
        return
      e.preventDefault()
      e.stopPropagation()
      const idx = items.indexOf(document.activeElement as HTMLElement)
      if (e.key === 'Home') {
        items[0]?.focus()
      }
      else if (e.key === 'End') {
        items[items.length - 1]?.focus()
      }
      else if (e.key === 'ArrowDown') {
        items[(idx + 1 + items.length) % items.length]?.focus()
      }
      else {
        items[(idx - 1 + items.length) % items.length]?.focus()
      }
    }
  }, [closeSubmenu, openSide])

  return (
    <ul
      className="grid min-w-40 gap-0.5"
      onPointerMove={handleListPointerMove}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse')
          closeSubmenu(false)
      }}
    >
      {entries.map((entry) => {
        if (isNavGroupItem(entry)) {
          const isOpen = openGroup === entry.title
          const groupActive = isNavEntryActive(pathname, entry)
          const submenuId = `${baseId}-${entry.title}`
          const label = entry.label ?? routeT(entry.title)

          return (
            <li
              key={entry.title}
              className="relative"
              onPointerEnter={e => scheduleOrSwitch(entry.title, e)}
            >
              <button
                ref={(el) => {
                  triggerRefs.current.set(entry.title, el)
                }}
                type="button"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                aria-controls={submenuId}
                onPointerDown={(e) => {
                  lastPointerTypeRef.current = e.pointerType
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  if (isOpen && (e.detail === 0 || lastPointerTypeRef.current !== 'mouse')) {
                    closeSubmenu(false)
                  }
                  else {
                    openSubmenu(entry.title)
                    if (e.detail === 0)
                      focusFirstSubmenuItem()
                  }
                }}
                onKeyDown={e => handleGroupTriggerKeyDown(entry, e)}
                className={cn(
                  itemBaseClass,
                  'justify-between cursor-pointer',
                  (groupActive || isOpen) && itemActiveClass,
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {entry.icon && <entry.icon aria-hidden className="size-4 shrink-0 text-current!" />}
                  <span className="truncate">{label}</span>
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    'size-3.5 shrink-0 opacity-65 transition-transform duration-150',
                    openSide === 'left' && 'rotate-180',
                  )}
                />
              </button>

              {isOpen && (
                <div
                  ref={submenuRef}
                  id={submenuId}
                  role="menu"
                  aria-label={label}
                  onPointerEnter={clearPendingTimer}
                  onKeyDown={handleSubmenuKeyDown}
                  className={cn(
                    'animate-in fade-in-0 zoom-in-95 absolute -top-1.5 z-50 min-w-44 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg duration-150',
                    // 透明桥接层覆盖一级与二级菜单之间的 6px 间隙，防止鼠标水平平移时掉出悬停区
                    openSide === 'right'
                      ? 'left-full ml-1.5 before:absolute before:inset-y-0 before:-left-2.5 before:w-2.5 before:content-[""]'
                      : 'right-full mr-1.5 before:absolute before:inset-y-0 before:-right-2.5 before:w-2.5 before:content-[""]',
                  )}
                >
                  <ul className="grid gap-0.5">
                    {entry.children.map((sub) => {
                      const subActive = isActivePath(pathname, sub.href)
                      return (
                        <li key={sub.title} role="none">
                          <NavigationMenuLink asChild>
                            <NavItemLink
                              role="menuitem"
                              href={sub.href}
                              external={sub.external}
                              openInNewTab={sub.openInNewTab}
                              noPrefetch={sub.noPrefetch}
                              aria-current={subActive ? 'page' : undefined}
                              onClick={() => {
                                closeSubmenu(false)
                                onNavigate?.()
                              }}
                              className={cn(itemBaseClass, subActive && itemActiveClass)}
                            >
                              {sub.icon && <sub.icon aria-hidden className="size-4 shrink-0 text-current!" />}
                              <span className="truncate">{sub.label ?? routeT(sub.title)}</span>
                            </NavItemLink>
                          </NavigationMenuLink>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}
            </li>
          )
        }

        const childActive = isActivePath(pathname, entry.href)
        return (
          <li
            key={entry.title}
            onPointerEnter={e => scheduleOrSwitch(null, e)}
          >
            <NavigationMenuLink asChild>
              <NavItemLink
                href={entry.href}
                external={entry.external}
                openInNewTab={entry.openInNewTab}
                noPrefetch={entry.noPrefetch}
                aria-current={childActive ? 'page' : undefined}
                onClick={() => {
                  closeSubmenu(false)
                  onNavigate?.()
                }}
                className={cn(itemBaseClass, childActive && itemActiveClass)}
              >
                {entry.icon && <entry.icon aria-hidden className="size-4 shrink-0 text-current!" />}
                <span className="truncate">{entry.label ?? routeT(entry.title)}</span>
              </NavItemLink>
            </NavigationMenuLink>
          </li>
        )
      })}
    </ul>
  )
}

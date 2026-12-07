'use client'

import type { LucideIcon } from 'lucide-react'
import type * as React from 'react'
import { preloadMusicRuntime } from '@/contexts/music-context'
import { openRandomPostDialog } from '@/contexts/random-post-dialog'
import { Link, usePathname } from '@/i18n/navigation'
import { mainPath } from '@/utils/common/route'

/** 顶栏（navbar-or-side.tsx）与移动端侧边菜单（mobile-nav-sheet.tsx）共用的菜单项结构与小工具 */

// 菜单项：title 为 Route 命名空间下的翻译键；label 为已确定的显示文本（如自定义页面标题），优先于 title
export interface NavLinkItem {
  title: string
  label?: string
  href: string
  icon?: LucideIcon | null
  // 站外 http(s) 绝对地址（不经过站内多语言路由）
  external?: boolean
  // 是否在新浏览器标签页打开（等价 target="_blank"），关闭则在当前页打开
  openInNewTab?: boolean
  // 显式关闭预取（仅用于 /random 这类中转跳转路由；常规固定导航保持 partialPrefetching + dynamicOnHover）
  noPrefetch?: boolean
}

function isMusicEntryHref(href: string): boolean {
  return href === '/music' || href.startsWith('/music?') || href.startsWith('/music#')
}

function isRandomEntryHref(href: string): boolean {
  const pathOnly = href.split(/[?#]/, 1)[0]
  return pathOnly === mainPath.random
}

/** 菜单中的链接：站内路径用 Next 多语言路由（支持按需新标签页打开），站外地址按 openInNewTab 决定新标签页或当前页跳转 */
export function NavItemLink({
  href,
  external,
  openInNewTab,
  noPrefetch,
  onClick,
  onPointerEnter,
  onTouchStart,
  ...props
}: React.ComponentProps<typeof Link> & { href: string, external?: boolean, openInNewTab?: boolean, noPrefetch?: boolean }) {
  const pathname = usePathname() || '/'
  if (external) {
    return (
      <a
        href={href}
        target={openInNewTab ? '_blank' : undefined}
        rel={openInNewTab ? 'noopener noreferrer' : undefined}
        onClick={onClick as unknown as React.MouseEventHandler<HTMLAnchorElement>}
        onPointerEnter={onPointerEnter}
        onTouchStart={onTouchStart}
        {...(props as React.ComponentProps<'a'>)}
      />
    )
  }
  if (openInNewTab) {
    return (
      <Link
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        prefetch={false}
        unstable_dynamicOnHover={false}
        onClick={onClick}
        onPointerEnter={onPointerEnter}
        onTouchStart={onTouchStart}
        {...props}
      />
    )
  }
  const musicEntry = isMusicEntryHref(href)
  const randomEntry = isRandomEntryHref(href)
  return (
    <Link
      href={href}
      prefetch={noPrefetch ? false : undefined}
      unstable_dynamicOnHover={noPrefetch ? false : undefined}
      onClick={(e) => {
        if (
          randomEntry
          && !isActivePath(pathname, mainPath.random)
          && !e.metaKey
          && !e.ctrlKey
          && !e.shiftKey
          && !e.altKey
          && e.button === 0
        ) {
          e.preventDefault()
          onClick?.(e)
          openRandomPostDialog()
          return
        }
        onClick?.(e)
      }}
      onPointerEnter={(e) => {
        if (musicEntry)
          preloadMusicRuntime()
        onPointerEnter?.(e)
      }}
      onTouchStart={(e) => {
        if (musicEntry)
          preloadMusicRuntime()
        onTouchStart?.(e)
      }}
      {...props}
    />
  )
}

// 导航下拉中的二级分组（如页面文件夹，仅支持一层嵌套）
export interface NavGroupItem {
  title: string
  label?: string
  icon?: LucideIcon | null
  children: NavLinkItem[]
}

export type NavDropdownEntry = NavLinkItem | NavGroupItem

export function isNavGroupItem(entry: NavDropdownEntry): entry is NavGroupItem {
  return 'children' in entry && Array.isArray(entry.children)
}

// 一级菜单：带 href 的直接跳转，带 children 的展开子菜单（支持叶子链接与一层文件夹分组）
export interface NavMenuItem extends Omit<NavLinkItem, 'href'> {
  href?: string
  children?: NavDropdownEntry[]
}

// 判断一个下拉条目（叶子链接或文件夹分组）是否命中当前路由
export function isNavEntryActive(pathname: string, entry: NavDropdownEntry): boolean {
  if (isNavGroupItem(entry))
    return entry.children.some(child => isActivePath(pathname, child.href))
  return isActivePath(pathname, entry.href)
}

// 导航中的图标按钮：移动端点击区域 ≥ 44px，悬停浅主色底
export const navIconButtonClass = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-foreground/75 transition-[color,background-color,transform] duration-150 hover:bg-primary/10 hover:text-primary active:scale-[.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer'

// 判断菜单项是否对应当前路由：首页精确匹配，其余按路径前缀匹配
export function isActivePath(pathname: string, href: string) {
  if (href === '/')
    return pathname === '/'
  return pathname === href || pathname.startsWith(`${href}/`)
}

'use client'

import type { NavDropdownListHandle } from './nav-dropdown-list'
import type { NavDropdownEntry, NavLinkItem, NavMenuItem } from './nav-shared'
import type { PageModel } from '@/models/page'
import {
  ArchiveIcon,
  FolderIcon,
  HouseIcon,
  MenuIcon,
  NewspaperIcon,
  PanelsTopLeftIcon,
  ShuffleIcon,
  TagsIcon,
} from 'lucide-react'

import { useLocale, useTranslations } from 'next-intl'
import dynamic from 'next/dynamic'
import { useEffect, useMemo, useRef, useState } from 'react'
import { listPages } from '@/api/page'
import { ColorSchemePicker } from '@/components/common/color-scheme-picker'
import { ThemeModeToggle } from '@/components/common/theme-toggle'
import { AvatarWithDropdownMenu } from '@/components/layout/nav/avatar-with-dropdown-menu'
import { NavSearch } from '@/components/layout/nav/nav-search'
import { TopbarIsland } from '@/components/layout/topbar-island/topbar-island'
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuList,
  NavigationMenuTrigger,
} from '@/components/ui/navigation-menu'
import { useNav } from '@/contexts/nav-context'
import { Link, usePathname } from '@/i18n/navigation'
import { resolveBuiltinPageLabel } from '@/lib/builtin-pages'
import { resolvePageNavIcon } from '@/lib/page-icons'
import { cn } from '@/lib/utils'
import { localeToTranslationLang } from '@/models/translation'
import { buildNavPageTree, NAV_PAGES_QUERY, toNavPages } from '@/utils/common/nav-pages'
import { getPageUrl, mainPath } from '@/utils/common/route'
import { NavDropdownList } from './nav-dropdown-list'
import { useInitialNavPages } from './nav-pages-context'
import { isActivePath, isNavEntryActive, navIconButtonClass } from './nav-shared'

/** 站外或特殊协议地址：http(s)、mailto、tel、协议相对 // 等（站内路由页面路径以单斜杠 / 开头） */
const isExternalHref = (href: string) => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)

function isRandomPathHref(href: string): boolean {
  const pathOnly = href.split(/[?#]/, 1)[0]
  return pathOnly === mainPath.random
}

const staticMenuItems: NavMenuItem[] = [
  {
    title: 'homepage',
    href: '/',
    icon: HouseIcon,
  },
  {
    title: 'post',
    icon: NewspaperIcon,
    children: [
      {
        title: 'archive',
        href: mainPath.archive,
        icon: ArchiveIcon,
      },
      {
        title: 'category',
        href: mainPath.category,
        icon: FolderIcon,
      },
      {
        title: 'label',
        href: mainPath.label,
        icon: TagsIcon,
      },
      {
        title: 'random',
        href: mainPath.random,
        icon: ShuffleIcon,
        noPrefetch: true,
      },
    ],
  },
]

const NAV_PAGES_REFETCH_INTERVAL_MS = 60_000

// 导航中展示的自定义页面（只取公开且勾选了「导航展示」的页面，按导航排序升序）：布局在服务端预取并随顶栏渲染（见 api/nav-pages.server.ts）；
// 没有预取到时挂载后获取。标签页重新可见时再取一次（节流避免频繁切换重复请求），在其他标签页（如后台）修改了页面设置后切回来即可看到
function useNavPages() {
  const locale = useLocale()
  const initialPages = useInitialNavPages()
  const [pages, setPages] = useState<PageModel[]>(initialPages ?? [])
  const hasInitial = initialPages !== undefined
  const lastFetchedAtRef = useRef(0)
  useEffect(() => {
    let cancelled = false
    if (hasInitial && lastFetchedAtRef.current === 0)
      lastFetchedAtRef.current = Date.now()
    const load = () => {
      lastFetchedAtRef.current = Date.now()
      listPages({ ...NAV_PAGES_QUERY, lang: localeToTranslationLang(locale) })
        .then((res) => {
          if (!cancelled)
            setPages(toNavPages(res.data.pages))
        })
        .catch(() => { })
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchedAtRef.current >= NAV_PAGES_REFETCH_INTERVAL_MS)
        load()
    }
    if (!hasInitial)
      load()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [hasInitial, locale])
  // 服务端给了新的预取结果（站内跳转后布局重新渲染、router.refresh）时换上
  const [syncedInitial, setSyncedInitial] = useState(initialPages)
  if (initialPages !== syncedInitial) {
    setSyncedInitial(initialPages)
    if (initialPages)
      setPages(initialPages)
  }
  return pages
}

function toPageNavLink(
  page: PageModel,
  routeT: ReturnType<typeof useTranslations<'Route'>>,
): NavLinkItem {
  const isLink = page.kind === 'link' && !!page.linkUrl
  const external = isLink && isExternalHref(page.linkUrl)
  const resolvedHref = isLink ? page.linkUrl : getPageUrl(page)
  return {
    title: `page-${page.id}`,
    label: resolveBuiltinPageLabel(page, routeT),
    href: resolvedHref,
    icon: resolvePageNavIcon(page),
    external,
    openInNewTab: Boolean(page.openInNewTab),
    noPrefetch: !external && isRandomPathHref(resolvedHref),
  }
}

// 合并静态菜单与自定义页面菜单；没有可见页面时不显示「页面」菜单
function useNavMenuItems(): NavMenuItem[] {
  const pages = useNavPages()
  const routeT = useTranslations('Route')
  return useMemo(() => {
    const tree = buildNavPageTree(pages)
    if (tree.length === 0)
      return staticMenuItems
    const children: NavDropdownEntry[] = tree.map((node) => {
      if (node.children && node.children.length > 0) {
        return {
          title: `folder-${node.page.id}`,
          label: node.page.title,
          icon: resolvePageNavIcon(node.page),
          children: node.children.map(child => toPageNavLink(child, routeT)),
        }
      }
      return toPageNavLink(node.page, routeT)
    })
    return [
      ...staticMenuItems,
      {
        title: 'page',
        icon: PanelsTopLeftIcon,
        children,
      },
    ]
  }, [pages, routeT])
}

// 一级菜单项：当前路由高亮
const navItemClass = 'inline-flex h-11 items-center gap-2 rounded-lg px-4 font-medium text-foreground/75 transition-[color,background-color,transform] duration-150 hover:bg-primary/10 hover:text-primary active:scale-[.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer'
const navItemActiveClass = 'bg-primary/10 font-semibold text-secondary-foreground hover:text-secondary-foreground'

// 页面滚动后导航卡片加一点阴影，与正文区分
function useScrolled(threshold = 8) {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > threshold)
    update()
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
  }, [threshold])
  return scrolled
}

export default function Navbar() {
  const menuItems = useNavMenuItems()
  const scrolled = useScrolled()
  const { heroGlass } = useNav()
  return (
    <nav
      data-hero-glass={heroGlass ? 'true' : undefined}
      className={cn(
        'flex h-[var(--nav-h)] w-full items-center gap-2 rounded-b-2xl px-2.5 md:px-4 transition-[background-color,box-shadow,border-color] duration-250',
        heroGlass
          ? 'border-x border-b border-white/30 bg-card/72 shadow-[0_8px_28px_-14px_rgb(0_0_0/0.22)] backdrop-blur-md backdrop-saturate-150 dark:border-white/10 dark:bg-card/65'
          : cn('bg-card', scrolled ? 'surface-card-scrolled' : 'surface-card'),
      )}
    >
      {/* 左侧：站名与灵动岛（按情境显示音乐、阅读进度、提示等），min-w-0 保证在 flex 收缩时文本能 truncate */}
      <TopbarIsland />

      {/* 中间：主菜单，仅 md 及以上显示 */}
      <div className="hidden shrink-0 items-center md:flex">
        <NavMenuCenter items={menuItems} />
      </div>

      {/* 右侧：搜索、明暗切换、配色切换、用户；明暗切换与配色切换在移动端收进侧边菜单
       * 移动端只占按钮所需宽度，把剩余空间让给站名；md 及以上与左侧等分，保证主菜单居中 */}
      <div className="flex flex-none items-center justify-end md:min-w-0 md:flex-1">
        <NavSearch className={navIconButtonClass} />
        <ThemeModeToggle className={cn(navIconButtonClass, 'hidden md:inline-flex')} />
        <ColorSchemePicker className={cn(navIconButtonClass, 'hidden md:inline-flex')} />
        <AvatarWithDropdownMenu className={navIconButtonClass} />
        <SidebarMenu items={menuItems} />
      </div>
    </nav>
  )
}

function NavMenuCenter({ items }: { items: NavMenuItem[] }) {
  const routeT = useTranslations('Route')
  const pathname = usePathname() || '/'
  // 受控的当前展开菜单：悬停打开后再点击触发器不应把子菜单关掉（Radix 默认点击会切换开关）
  const [openMenu, setOpenMenu] = useState('')
  const dropdownRefs = useRef(new Map<string, NavDropdownListHandle | null>())
  return (
    <NavigationMenu viewport={false} value={openMenu} onValueChange={setOpenMenu}>
      <NavigationMenuList className="gap-1" key="navbar-menu">
        {items.map((item) => {
          const active = item.href
            ? isActivePath(pathname, item.href)
            : !!item.children?.some(child => isNavEntryActive(pathname, child))
          return (
            <NavigationMenuItem key={item.title} id={item.title} value={item.title}>
              {item.href
                ? (
                  // 使用带 href 的真实链接：可点击光标、支持中键/新标签页打开与预取；
                  // 不包 NavigationMenuLink，避免其默认样式与这里的样式冲突
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={cn(navItemClass, active && navItemActiveClass)}
                    >
                      {item.icon && <item.icon aria-hidden className="size-5" />}
                      <span>{item.label ?? routeT(item.title)}</span>
                    </Link>
                  )
                : item.children
                  ? (
                      <>
                        <NavigationMenuTrigger
                          className={cn(
                            navItemClass,
                            'bg-transparent text-base focus:bg-primary/10 focus:text-primary data-[state=open]:bg-primary/10 data-[state=open]:text-secondary-foreground data-[state=open]:hover:bg-primary/10 data-[state=open]:focus:bg-primary/10',
                            active && navItemActiveClass,
                          )}
                          onClick={(e) => {
                          // 鼠标点击已展开的菜单时保持展开；键盘触发（detail 为 0）仍可切换
                            if (e.detail > 0 && openMenu === item.title)
                              e.preventDefault()
                          }}
                        >
                          {item.icon && <item.icon aria-hidden className="size-5" />}
                          <span>{item.label ?? routeT(item.title)}</span>
                        </NavigationMenuTrigger>
                        <NavigationMenuContent
                          className="overflow-visible! rounded-xl! p-1.5 shadow-lg!"
                          onEscapeKeyDown={(event) => {
                            const handle = dropdownRefs.current.get(item.title)
                            if (handle?.hasOpenSubmenu()) {
                              event.preventDefault()
                              handle.closeSubmenu(true)
                            }
                          }}
                        >
                          <NavDropdownList
                            ref={(el) => {
                              dropdownRefs.current.set(item.title, el)
                            }}
                            entries={item.children}
                            pathname={pathname}
                            onNavigate={() => setOpenMenu('')}
                          />
                        </NavigationMenuContent>
                      </>
                    )
                  : null}
            </NavigationMenuItem>
          )
        })}
      </NavigationMenuList>
    </NavigationMenu>
  )
}

// 移动端侧边菜单的抽屉第一次点开时才加载（见 mobile-nav-sheet.tsx）
const MobileNavSheet = dynamic(() => import('./mobile-nav-sheet').then(m => m.MobileNavSheet), { ssr: false })

function SidebarMenu({ items }: { items: NavMenuItem[] }) {
  const routeT = useTranslations('Route')
  const [open, setOpen] = useState(false)
  const [everOpened, setEverOpened] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <div className="flex md:hidden">
      <button
        ref={triggerRef}
        type="button"
        aria-label={routeT('menu')}
        title={routeT('menu')}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={navIconButtonClass}
        // 按下时就开始下载抽屉代码，松手时通常已经就绪
        onPointerDown={() => void import('./mobile-nav-sheet')}
        onClick={() => {
          setEverOpened(true)
          setOpen(true)
        }}
      >
        <MenuIcon aria-hidden className="size-5" />
      </button>
      {everOpened && <MobileNavSheet items={items} open={open} setOpen={setOpen} triggerRef={triggerRef} />}
    </div>
  )
}

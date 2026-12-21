import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'

import { DesktopTopBar } from './DesktopTopBar'
import { Header } from './Header'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useAuth } from '@/lib/auth'
import { desktopContentWidth, isTabRootPath } from '@/lib/navRoots'
import { cn } from '@/lib/utils'

export function Page({
  title,
  children,
  toolbar,
}: {
  title: string
  children: ReactNode
  toolbar?: ReactNode
}) {
  const { session } = useAuth()
  const { pathname } = useLocation()
  const isRoot = isTabRootPath(pathname, session?.role === 'admin' || session?.role === 'secretariat')
  const isDesktop = useIsDesktop()

  if (isDesktop) {
    return (
      <>
        <DesktopTopBar title={title} toolbar={toolbar} />
        <main className={cn('mx-auto w-full flex-1 px-8 pt-6 pb-12', desktopContentWidth(pathname))}>{children}</main>
      </>
    )
  }

  return (
    <>
      <Header title={title} toolbar={toolbar} />
      <main
        className={isRoot ? 'flex-1 px-4 pb-28' : 'flex-1 px-4 pb-8'}
        style={{
          paddingTop: toolbar
            ? 'calc(env(safe-area-inset-top, 0px) + 4.5rem)'
            : 'calc(env(safe-area-inset-top, 0px) + 5rem)',
        }}
      >
        {children}
      </main>
    </>
  )
}

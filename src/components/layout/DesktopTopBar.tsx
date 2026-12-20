import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { DESKTOP_SIDEBAR_ROOTS, desktopContentWidth } from '@/lib/navRoots'
import { cn } from '@/lib/utils'

// Barre de titre de la version PC : titre, outils de la page (filtres,
// recherche…) et, sur une page ouverte depuis une autre (fiche, devis,
// sous-réglage), un bouton Retour.
export function DesktopTopBar({ title, toolbar }: { title: string; toolbar?: ReactNode }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const canGoBack = !DESKTOP_SIDEBAR_ROOTS.includes(pathname)

  return (
    <header className="sticky top-0 z-30 border-b border-border/70 bg-background/75 backdrop-blur-xl">
      <div className={cn('mx-auto flex h-16 w-full items-center gap-4 px-8', desktopContentWidth(pathname))}>
        {canGoBack && (
          <Button variant="outline" size="sm" onClick={() => navigate(-1)} aria-label="Retour">
            <ArrowLeft className="size-4" /> Retour
          </Button>
        )}
        {title && <h1 className="shrink-0 truncate text-xl font-semibold tracking-tight">{title}</h1>}
        {toolbar ? <div className="flex min-w-0 flex-1 items-center gap-2">{toolbar}</div> : <div className="flex-1" />}
      </div>
    </header>
  )
}

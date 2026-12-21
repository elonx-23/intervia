import { Bell, Building2, CalendarDays, Settings as SettingsIcon, X } from 'lucide-react'
import * as React from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { useCurrentTeam } from '@/hooks/useCurrentTeam'
import { useUnreadNotifications } from '@/hooks/useUnreadNotifications'
import { useAccess, useAuth } from '@/lib/auth'
import { isTabRootPath } from '@/lib/navRoots'
import { cn } from '@/lib/utils'

export function Header({ title, toolbar }: { title: string; toolbar?: ReactNode }) {
  const navigate = useNavigate()
  const { session } = useAuth()
  const { role, can } = useAccess()
  const { pathname } = useLocation()
  const [scrolled, setScrolled] = React.useState(false)
  // Bandeau masqué en descendant, réaffiché dès qu'on remonte (ou en haut de page).
  const [hidden, setHidden] = React.useState(false)
  const currentTeam = useCurrentTeam()
  const unread = useUnreadNotifications()

  // Racine d'onglet (Accueil, Devis, Factures…) : icônes notif/réglages.
  // Page empilée par-dessus (fiche ouverte, devis en édition, réglages…) :
  // une simple croix pour fermer — jamais les deux à la fois, jamais de
  // flèche retour. Dérivé de l'URL, jamais d'une prop à faire passer par
  // chaque page : impossible d'en oublier une.
  const isRoot = isTabRootPath(pathname, session?.role === 'admin' || session?.role === 'secretariat')
  // L'icône agenda seulement là où le bandeau n'a pas de filtres : sur Devis et Factures, ce troisième bouton recouvrait
  // la recherche. L'agenda reste accessible depuis l'accueil et le bouton « + ».
  const showAgenda = !toolbar && (role !== 'secretariat' || can('planning'))

  // Barre de nav façon iOS : quasi transparente en haut de page, elle prend
  // le flou/la matière "verre" progressivement une fois que le contenu
  // défile en-dessous (comme un "large title" qui se compacte au scroll).
  React.useEffect(() => {
    let last = Math.max(0, window.scrollY)
    let frame = 0
    const update = () => {
      frame = 0
      const y = Math.max(0, window.scrollY)
      setScrolled(y > 4)
      if (y < 48) setHidden(false)
      else if (y > last + 6) setHidden(true)
      else if (y < last - 6) setHidden(false)
      if (Math.abs(y - last) > 6 || y < 48) last = y
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  // Retour en haut au changement de page : bandeau toujours visible.
  React.useEffect(() => setHidden(false), [pathname])

  // Boutons importants (notifications / réglages, ou fermer) : ils restent
  // affichés en bulle flottante même quand le bandeau disparaît.
  const controls = isRoot ? (
    // Même hauteur (44 px) que les filtres et la recherche : toutes les bulles du bandeau sont alignées.
    <div
      className="glass-strong flex h-11 items-center gap-0.5 rounded-full px-[3px]"
      style={{ '--elevation-shadow': '0 4px 14px -4px rgba(0,0,0,0.2)' } as React.CSSProperties}
    >
      {showAgenda && (
        <Link to="/agenda" aria-label="Agenda" className="liquid flex size-9 shrink-0 items-center justify-center rounded-full text-foreground">
          <CalendarDays className="size-5" />
        </Link>
      )}
      <Link
        to="/notifications"
        aria-label="Notifications"
        className="liquid relative flex size-9 shrink-0 items-center justify-center rounded-full text-foreground"
      >
        <Bell className="size-5" />
        {unread > 0 && (
          <span className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-full bg-destructive text-[10px] font-medium text-destructive-foreground">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </Link>
      <Link
        to="/reglages"
        aria-label="Réglages"
        className="liquid flex size-9 shrink-0 items-center justify-center rounded-full text-foreground"
      >
        <SettingsIcon className="size-5" />
      </Link>
    </div>
  ) : (
    <Button
      variant="ghost"
      size="icon"
      className={cn('rounded-full transition-[background-color,box-shadow] duration-300', hidden && 'glass-strong')}
      aria-label="Fermer"
      onClick={() => navigate(-1)}
    >
      <X className="size-5" />
    </Button>
  )

  return (
    <>
      <div
        className="pointer-events-none fixed inset-x-0 top-0 left-1/2 z-50 flex w-full max-w-2xl -translate-x-1/2 justify-end"
        style={{ paddingTop: `calc(env(safe-area-inset-top, 0px) + ${toolbar ? 6 : 10}px)`, paddingRight: toolbar ? 16 : 20 }}
      >
        <div className="pointer-events-auto">{controls}</div>
      </div>
      <header
        className={cn(
          'fixed inset-x-0 top-0 left-1/2 z-40 flex w-full max-w-2xl -translate-x-1/2 items-center justify-between gap-2 border-b transition-[transform,background-color,border-color,opacity] duration-300 ease-out',
          hidden && '-translate-y-full opacity-0',
          // Quand une barre d'outils (filtres/recherche) est fournie, elle
          // prend la place du titre dans la même rangée — pas de deuxième
          // rangée en dessous, pour ne pas perdre de hauteur d'écran.
          toolbar ? 'px-4' : 'px-5',
          scrolled
            ? 'glass border-b-[var(--glass-border)]'
            : 'border-b-transparent bg-background/15 backdrop-blur-lg backdrop-saturate-150',
        )}
        // La hauteur de rangée s'ajoute à l'encoche : le contenu reste centré sur la même ligne que les boutons flottants.
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)', minHeight: `calc(${toolbar ? '3.5rem' : '4rem'} + env(safe-area-inset-top, 0px))` }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {toolbar ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">{toolbar}</div>
          ) : (
            <div className="flex min-w-0 items-baseline gap-2">
              {title && <h1 className="truncate text-lg font-semibold tracking-tight">{title}</h1>}
              {/* Rappel permanent de l'équipe active — un technicien qui en a
                rejoint plusieurs doit toujours savoir sur laquelle il
                travaille, pas seulement au moment de basculer dans Réglages. */}
              {currentTeam && (
                <span className="flex min-w-0 items-center gap-1.5 truncate text-sm text-muted-foreground">
                  {title && '·'}
                  {currentTeam.logoUrl ? (
                    <img
                      src={currentTeam.logoUrl}
                      alt=""
                      className="size-5 shrink-0 rounded-full object-cover ring-1 ring-[var(--glass-edge)]"
                    />
                  ) : (
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary">
                      <Building2 className="size-3" />
                    </span>
                  )}
                  <span className="truncate">{currentTeam.name}</span>
                </span>
              )}
            </div>
          )}
        </div>
        {/* Place réservée aux boutons flottants (affichés au-dessus, voir plus haut). */}
        <div className={cn('shrink-0', !isRoot ? 'w-11' : showAgenda ? 'w-[120px]' : 'w-[82px]')} aria-hidden="true" />
      </header>
    </>
  )
}

import {
  Bell,
  CalendarDays,
  ChartColumnBig,
  ChevronDown,
  FilePen,
  House,
  LogOut,
  MapPin,
  Phone,
  Plus,
  QrCode,
  ReceiptEuro,
  Settings as SettingsIcon,
  ShieldCheck,
  UserCog,
  Users,
  Wrench,
} from 'lucide-react'
import type { ComponentType } from 'react'
import * as React from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { AiDevisDialog } from '@/components/AiDevisDialog'
import { LogoutDialog } from '@/components/layout/LogoutDialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useCreateActions } from '@/hooks/useCreateActions'
import { useCurrentTeam } from '@/hooks/useCurrentTeam'
import { useUnreadNotifications } from '@/hooks/useUnreadNotifications'
import { useAccess, useAuth } from '@/lib/auth'
import { SECTION_TONE, TONE_ICON, type Tone } from '@/lib/tones'
import { cn } from '@/lib/utils'

interface SidebarItem {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  tone: Tone
  // « / » ne doit être actif que sur l'accueil lui-même, pas sur toutes les pages.
  end?: boolean
  // Autres chemins qui laissent cet élément actif (ex. une fiche ouverte).
  also?: string[]
}

interface SidebarGroup {
  label: string
  items: SidebarItem[]
}

// Secrétariat : seulement les rubriques que l'administrateur lui a ouvertes.
function secretaryGroups(can: (key: string) => boolean): SidebarGroup[] {
  const activity: SidebarItem[] = []
  if (can('interventions') || can('dispatch')) activity.push({ to: '/', label: 'Fiches', icon: Wrench, tone: SECTION_TONE.interventions, end: true, also: ['/interventions'] })
  if (can('calls')) activity.push({ to: '/telephonie', label: 'Appels', icon: Phone, tone: SECTION_TONE.appels, also: ['/appels'] })
  if (can('planning')) activity.push({ to: '/agenda', label: 'Agenda', icon: CalendarDays, tone: SECTION_TONE.agenda })
  const docs: SidebarItem[] = can('documents')
    ? [
        { to: '/devis', label: 'Devis', icon: FilePen, tone: SECTION_TONE.devis },
        { to: '/factures', label: 'Factures', icon: ReceiptEuro, tone: SECTION_TONE.factures },
      ]
    : []
  const manage: SidebarItem[] = []
  if (can('clients')) manage.push({ to: '/clients', label: 'Clients', icon: Users, tone: SECTION_TONE.clients })
  if (can('documents')) manage.push({ to: '/statistiques', label: 'Suivi', icon: ChartColumnBig, tone: 'violet' })
  return [
    ...(activity.length ? [{ label: 'Activité', items: activity }] : []),
    ...(docs.length ? [{ label: 'Documents', items: docs }] : []),
    ...(manage.length ? [{ label: 'Gestion', items: manage }] : []),
  ]
}

function groupsFor(access: { isAdmin: boolean; isSecretary: boolean; can: (key: string) => boolean }): SidebarGroup[] {
  if (access.isSecretary) return secretaryGroups(access.can)
  const isAdmin = access.isAdmin
  if (isAdmin) {
    return [
      {
        label: 'Activité',
        items: [
          { to: '/', label: 'Tableau de bord', icon: House, tone: 'blue', end: true },
          { to: '/interventions', label: 'Fiches', icon: Wrench, tone: SECTION_TONE.interventions },
          { to: '/telephonie', label: 'Appels', icon: Phone, tone: SECTION_TONE.appels, also: ['/appels'] },
          { to: '/agenda', label: 'Agenda', icon: CalendarDays, tone: SECTION_TONE.agenda },
        ],
      },
      {
        label: 'Documents',
        items: [
          { to: '/devis', label: 'Devis', icon: FilePen, tone: SECTION_TONE.devis },
          { to: '/factures', label: 'Factures', icon: ReceiptEuro, tone: SECTION_TONE.factures },
          { to: '/paiements', label: 'Liens de paiement', icon: QrCode, tone: SECTION_TONE.paiements },
        ],
      },
      {
        label: 'Gestion',
        items: [
          { to: '/clients', label: 'Clients', icon: Users, tone: SECTION_TONE.clients },
          { to: '/villes', label: 'Villes', icon: MapPin, tone: 'green' },
          { to: '/techniciens', label: 'Techniciens', icon: UserCog, tone: SECTION_TONE.techniciens },
          { to: '/statistiques', label: 'Statistiques', icon: ChartColumnBig, tone: 'violet' },
          { to: '/controles', label: 'Contrôles', icon: ShieldCheck, tone: 'red' },
        ],
      },
    ]
  }
  return [
    {
      label: 'Activité',
      items: [
        { to: '/', label: 'Mes fiches', icon: Wrench, tone: SECTION_TONE.interventions, end: true, also: ['/interventions'] },
        { to: '/agenda', label: 'Agenda', icon: CalendarDays, tone: SECTION_TONE.agenda },
        { to: '/statistiques', label: 'Statistiques', icon: ChartColumnBig, tone: 'violet' },
      ],
    },
    {
      label: 'Documents',
      items: [
        { to: '/devis', label: 'Devis', icon: FilePen, tone: SECTION_TONE.devis },
        { to: '/factures', label: 'Factures', icon: ReceiptEuro, tone: SECTION_TONE.factures },
      ],
    },
  ]
}

function isActive(item: SidebarItem, pathname: string) {
  const match = (to: string) => (item.end && to === item.to ? pathname === to : pathname === to || pathname.startsWith(`${to}/`))
  return match(item.to) || (item.also ?? []).some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

function NavRow({
  to,
  icon: Icon,
  label,
  tone,
  active,
  badge,
}: {
  to: string
  icon: ComponentType<{ className?: string }>
  label: string
  tone: Tone
  active: boolean
  badge?: number
}) {
  return (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm font-medium transition-colors',
        active ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
      )}
    >
      <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', TONE_ICON[tone])}>
        <Icon className="size-[18px]" />
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge ? (
        <span className="flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] font-medium text-destructive-foreground">
          {badge > 99 ? '99+' : badge}
        </span>
      ) : null}
    </Link>
  )
}

// Barre latérale de la version PC : toute la navigation de l'app en un coup
// d'œil, à la place de la barre du bas du téléphone.
export function DesktopSidebar() {
  const { session } = useAuth()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const access = useAccess()
  const isAdmin = access.isAdmin
  const unread = useUnreadNotifications()
  const currentTeam = useCurrentTeam()
  const { actions, aiOpen, setAiOpen, creating } = useCreateActions()
  const [logoutOpen, setLogoutOpen] = React.useState(false)

  const name = session?.label || [session?.firstName, session?.lastName].filter(Boolean).join(' ') || session?.username || ''

  return (
    <aside className="fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-border bg-card/75 backdrop-blur-xl">
      <Link to="/" className="flex items-center gap-3 px-5 pt-5 pb-4">
        <img src="/marketing/logo-mark.png" alt="" className="size-9" />
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="text-lg font-semibold tracking-tight">Intervia</span>
          {currentTeam && <span className="truncate text-xs text-muted-foreground">{currentTeam.name}</span>}
        </span>
      </Link>

      <div className="px-4 pb-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button className="w-full justify-between" disabled={creating}>
              <span className="flex items-center gap-2">
                <Plus className="size-4" /> Créer
              </span>
              <ChevronDown className="size-4 opacity-80" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {isAdmin && (
              <DropdownMenuItem onSelect={() => navigate('/interventions/nouvelle')}>
                <Wrench className="size-4" /> Nouvelle intervention
              </DropdownMenuItem>
            )}
            {actions.map((a) => (
              <DropdownMenuItem key={a.key} onSelect={a.onClick}>
                <a.icon className="size-4" /> {a.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <nav className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-2" aria-label="Navigation principale">
        {groupsFor(access).map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            <p className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{group.label}</p>
            {group.items.map((item) => (
              <NavRow key={item.to} {...item} active={isActive(item, pathname)} />
            ))}
          </div>
        ))}
      </nav>

      <div className="flex flex-col gap-0.5 border-t border-border px-4 py-3">
        <NavRow to="/notifications" icon={Bell} label="Notifications" tone="red" active={pathname.startsWith('/notifications')} badge={unread} />
        <NavRow to="/reglages" icon={SettingsIcon} label="Réglages" tone="slate" active={pathname.startsWith('/reglages')} />
      </div>

      <div className="flex items-center gap-3 border-t border-border px-4 py-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">
          {(name || '?').charAt(0).toUpperCase()}
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate text-sm font-medium">{name}</span>
          <span className="text-xs text-muted-foreground">{isAdmin ? 'Administrateur' : access.isSecretary ? 'Secrétariat' : 'Technicien'}</span>
        </span>
        <Button variant="ghost" size="icon" className="size-9 rounded-full" aria-label="Se déconnecter" onClick={() => setLogoutOpen(true)}>
          <LogOut className="size-4" />
        </Button>
      </div>

      {(isAdmin || (access.isSecretary && access.can('documents'))) && <AiDevisDialog open={aiOpen} onOpenChange={setAiOpen} />}
      <LogoutDialog open={logoutOpen} onOpenChange={setLogoutOpen} />
    </aside>
  )
}

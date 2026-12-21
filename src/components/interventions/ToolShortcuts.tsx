import { ChartColumnBig, MapPin, Phone, QrCode, Users } from 'lucide-react'
import { Link } from 'react-router-dom'

import { useAccess } from '@/lib/auth'
import { SECTION_TONE, TONE_ICON } from '@/lib/tones'
import { cn } from '@/lib/utils'

// Téléphone : la barre du bas n'a pas de place pour tout. Les outils ouverts à ce compte (et eux seuls) sont
// en raccourcis en haut des fiches. L'administrateur les a déjà sur son accueil et dans les réglages.
export function ToolShortcuts() {
  const { isAdmin, isSecretary, isTechnician, can } = useAccess()
  if (isAdmin) return null
  const tools = [
    ...(isTechnician && can('calls') ? [{ to: '/telephonie', label: 'Appels', icon: Phone, tone: SECTION_TONE.appels }] : []),
    ...(can('clients') ? [{ to: '/clients', label: 'Clients', icon: Users, tone: SECTION_TONE.clients }] : []),
    ...(can('payment_links') ? [{ to: '/paiements', label: 'Paiements', icon: QrCode, tone: SECTION_TONE.paiements }] : []),
    ...(isSecretary && can('stats') ? [{ to: '/statistiques', label: 'Statistiques', icon: ChartColumnBig, tone: 'violet' as const }] : []),
    ...(can('stats') ? [{ to: '/villes', label: 'Villes', icon: MapPin, tone: 'green' as const }] : []),
  ]
  if (tools.length === 0) return null
  return (
    <nav aria-label="Mes outils" className="flex flex-wrap gap-2 lg:hidden">
      {tools.map(({ to, label, icon: Icon, tone }) => (
        <Link key={to} to={to} className="surface flex shrink-0 items-center gap-2 rounded-full py-1.5 pr-3.5 pl-1.5 text-sm font-semibold">
          <span className={cn('flex size-7 items-center justify-center rounded-full', TONE_ICON[tone])}>
            <Icon className="size-4" />
          </span>
          {label}
        </Link>
      ))}
    </nav>
  )
}

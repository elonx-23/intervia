import { CalendarClock, CalendarDays, HandCoins, Hammer, Handshake, Wrench, type LucideIcon } from 'lucide-react'

import type { AgendaKind } from '@/lib/agenda'

// Une icône par type d'événement (la teinte, elle, vient de lib/agenda.ts : kindInfo).
export const KIND_ICON: Record<AgendaKind, LucideIcon> = {
  rdv: Handshake,
  intervention: Wrench,
  pose: Hammer,
  relance_paiement: HandCoins,
  rappel: CalendarClock,
  autre: CalendarDays,
}

// Classes écrites en toutes lettres pour que Tailwind les génère : pastille douce (fond + texte) et point plein.
export const SOFT_BG = {
  blue: 'bg-tone-blue-soft text-tone-blue-ink',
  violet: 'bg-tone-violet-soft text-tone-violet-ink',
  green: 'bg-tone-green-soft text-tone-green-ink',
  cyan: 'bg-tone-cyan-soft text-tone-cyan-ink',
  amber: 'bg-tone-amber-soft text-tone-amber-ink',
  orange: 'bg-tone-orange-soft text-tone-orange-ink',
  red: 'bg-tone-red-soft text-tone-red-ink',
  slate: 'bg-tone-slate-soft text-tone-slate-ink',
} as const

export const DOT_BG = {
  blue: 'bg-tone-blue',
  violet: 'bg-tone-violet',
  green: 'bg-tone-green',
  cyan: 'bg-tone-cyan',
  amber: 'bg-tone-amber',
  orange: 'bg-tone-orange',
  red: 'bg-tone-red',
  slate: 'bg-tone-slate',
} as const

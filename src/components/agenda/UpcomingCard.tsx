import { CalendarDays, ChevronRight } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { KIND_ICON, SOFT_BG } from '@/components/agenda/kinds'
import { Card, CardContent } from '@/components/ui/card'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { addDays, eventDay, eventTime, instantFromWall, kindInfo, startOfDay, wallNow, ymd, type AgendaEvent, listAgenda } from '@/lib/agenda'
import { useAccess, useAuth } from '@/lib/auth'
import { cn } from '@/lib/utils'

const SHOWN = 5

// Fin réelle d'un événement (une journée entière finit à minuit).
const endOf = (e: AgendaEvent) =>
  e.allDay ? instantFromWall(addDays(eventDay(e), 1)).getTime() : e.endsAt ? Date.parse(e.endsAt) : Date.parse(e.startsAt) + 3600000

function dayLabel(e: AgendaEvent) {
  const d = eventDay(e)
  const today = startOfDay(wallNow())
  if (d.getTime() === today.getTime()) return "Aujourd'hui"
  if (d.getTime() === addDays(today, 1).getTime()) return 'Demain'
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' }).replace(/^./, (c) => c.toUpperCase())
}

// Ce qui est prévu aujourd'hui et dans les deux jours qui suivent, sur le tableau de bord.
export function UpcomingCard({ className }: { className?: string }) {
  const { session } = useAuth()
  const { role, can } = useAccess()
  const allowed = role !== 'secretariat' || can('planning')
  const [events, setEvents] = React.useState<AgendaEvent[] | null>(null)

  const load = React.useCallback(() => {
    if (!session || !allowed) return
    const today = startOfDay(wallNow())
    listAgenda(session.sessionId, ymd(today), ymd(addDays(today, 2)))
      .then((r) => setEvents(r.events))
      .catch(() => {})
  }, [session, allowed])

  React.useEffect(() => {
    load()
    // Un événement qui se termine sort de la liste : on la recalcule chaque minute.
    const t = setInterval(() => setEvents((cur) => (cur ? [...cur] : cur)), 60000)
    return () => clearInterval(t)
  }, [load])
  useLiveEvents(['agenda_changed'], load)

  if (!allowed) return null
  const now = Date.now()
  const upcoming = (events ?? []).filter((e) => e.status === 'prevu' && endOf(e) > now)
  const shown = upcoming.slice(0, SHOWN)

  return (
    <Card className={cn('py-4', className)}>
      <CardContent className="flex flex-col gap-3 px-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <span className={cn('flex size-7 items-center justify-center rounded-lg', SOFT_BG.violet)}>
              <CalendarDays className="size-4" />
            </span>
            Agenda
          </h3>
          <Link to="/agenda" className="flex items-center gap-0.5 text-xs font-medium text-primary">
            Tout voir <ChevronRight className="size-3.5" />
          </Link>
        </div>
        {!events && <div className="h-16 animate-pulse rounded-xl bg-secondary/50" aria-hidden="true" />}
        {events && shown.length === 0 && (
          <p className="rounded-xl bg-secondary/40 px-3 py-4 text-center text-sm text-muted-foreground">
            Rien de prévu pour les 3 prochains jours.{' '}
            <Link to="/agenda?nouveau=1" className="font-medium text-primary">
              Programmer
            </Link>
          </p>
        )}
        {shown.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {shown.map((e, i) => {
              const Icon = KIND_ICON[e.kind]
              const label = dayLabel(e)
              const newDay = i === 0 || dayLabel(shown[i - 1]) !== label
              return (
                <li key={e.id} className="flex flex-col gap-1">
                  {newDay && <p className="px-1 pt-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</p>}
                  <Link to={`/agenda?evenement=${e.id}`} className="flex items-center gap-2.5 rounded-xl bg-secondary/40 px-2.5 py-2 transition-colors hover:bg-secondary/70">
                    <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', SOFT_BG[kindInfo(e.kind).tone])}>
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{e.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        <span className="tabular-nums">{eventTime(e)}</span>
                        {(e.clientName || e.technicienName) && ` · ${[e.clientName, e.technicienName].filter(Boolean).join(' · ')}`}
                      </span>
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
        {upcoming.length > SHOWN && <p className="text-center text-xs text-muted-foreground">+ {upcoming.length - SHOWN} autre{upcoming.length - SHOWN > 1 ? 's' : ''}</p>}
      </CardContent>
    </Card>
  )
}

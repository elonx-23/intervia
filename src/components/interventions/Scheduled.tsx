import { CalendarDays, ChevronRight } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { placeName } from '@/components/WorkOrderCard'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { addDays, eventDay, listAgenda, scheduledText, startOfDay, wallNow, ymd, type AgendaEvent } from '@/lib/agenda'
import { useAuth } from '@/lib/auth'
import type { Intervention } from '@/lib/interventions'

interface Item {
  key: string
  at: string
  allDay: boolean
  title: string
  detail: string
  to: string
}

const DONE = ['terminee', 'validee', 'facturee']

// Ce qui est programmé pour le technicien connecté : ses fiches qui ont une date, et les rendez-vous de l'agenda
// qui lui sont confiés sans fiche. Du plus proche au plus lointain.
export function ScheduledForMe({ interventions }: { interventions: Intervention[] }) {
  const { session } = useAuth()
  const [events, setEvents] = React.useState<AgendaEvent[]>([])
  const [all, setAll] = React.useState(false)

  const load = React.useCallback(() => {
    if (!session) return
    const today = startOfDay(wallNow())
    listAgenda(session.sessionId, ymd(today), ymd(addDays(today, 90)))
      .then((r) => setEvents(r.events))
      .catch(() => {})
  }, [session])
  React.useEffect(() => {
    load()
  }, [load])
  useLiveEvents(['agenda_changed'], load)

  const me = session?.technicienId
  const today = startOfDay(wallNow()).getTime()
  const upcoming = (startsAt: string, allDay: boolean) => eventDay({ startsAt, allDay }).getTime() >= today
  const items: Item[] = [
    ...interventions
      .filter((i) => i.technicien_id === me && i.scheduled_at && !DONE.includes(i.status) && upcoming(i.scheduled_at, Boolean(i.scheduled_all_day)))
      .map((i) => ({
        key: i.id,
        at: i.scheduled_at!,
        allDay: Boolean(i.scheduled_all_day),
        title: placeName(i),
        detail: [[i.client_first_name, i.client_last_name].filter(Boolean).join(' '), i.intervention_type].filter(Boolean).join(' · '),
        to: `/interventions/${i.id}`,
      })),
    ...events
      .filter((e) => e.technicienId === me && !e.interventionId && e.status === 'prevu' && upcoming(e.startsAt, e.allDay))
      .map((e) => ({ key: e.id, at: e.startsAt, allDay: e.allDay, title: e.title, detail: [e.clientName, e.location].filter(Boolean).join(' · '), to: `/agenda?evenement=${e.id}` })),
  ].sort((a, b) => a.at.localeCompare(b.at))

  if (!me || items.length === 0) return null
  const shown = all ? items : items.slice(0, 4)

  return (
    <section className="flex flex-col gap-2 rounded-2xl bg-primary/5 p-3" aria-label="Programmé pour toi">
      <h3 className="flex items-center gap-2 px-1 text-sm font-semibold">
        <CalendarDays className="size-4 text-primary" /> Programmé pour toi
        <span className="text-xs font-normal text-muted-foreground tabular-nums">{items.length}</span>
      </h3>
      <ul className="flex flex-col gap-1.5 lg:grid lg:grid-cols-2 xl:grid-cols-4">
        {shown.map((item) => (
          <li key={item.key} className="min-w-0">
            <Link to={item.to} className="surface flex h-full items-center gap-2 rounded-xl px-3 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold text-primary first-letter:uppercase">{scheduledText(item.at, item.allDay)}</span>
                <span className="block truncate text-sm font-semibold">{item.title}</span>
                {item.detail && <span className="block truncate text-xs text-muted-foreground">{item.detail}</span>}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
      {items.length > 4 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="self-start px-1 text-xs font-medium text-primary">
          {all ? 'Réduire' : `Tout voir (${items.length})`}
        </button>
      )}
    </section>
  )
}

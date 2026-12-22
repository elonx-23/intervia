import { BellRing, Check, MapPin, Plus, Send, User } from 'lucide-react'
import * as React from 'react'

import { DOT_BG, KIND_ICON, SOFT_BG } from '@/components/agenda/kinds'
import { EmptyState } from '@/components/layout/EmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  addDays,
  eventDay,
  wallNow,
  dayTitle,
  eventRange,
  eventTime,
  eventsOnDay,
  kindInfo,
  layoutColumns,
  minutesOnDay,
  monthGrid,
  relanceText,
  sameDay,
  startOfDay,
  VISIT_KINDS,
  ymd,
  type AgendaEvent,
} from '@/lib/agenda'
import { cn } from '@/lib/utils'

const WEEKDAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim']

const isDone = (e: AgendaEvent) => e.status === 'fait'
const isCancelled = (e: AgendaEvent) => e.status === 'annule'
const faded = (e: AgendaEvent) => (isDone(e) ? 'opacity-70' : isCancelled(e) ? 'opacity-45' : '')
const struck = (e: AgendaEvent) => (isDone(e) || isCancelled(e) ? 'line-through decoration-1' : '')

// Une minute d'avance suffit pour la ligne « maintenant ».
function useNow() {
  const [now, setNow] = React.useState(() => wallNow())
  React.useEffect(() => {
    const t = setInterval(() => setNow(wallNow()), 60000)
    return () => clearInterval(t)
  }, [])
  return now
}

// ---------- Une ligne d'événement (liste, panneau du jour) ----------
export function EventRow({
  event: e,
  onOpen,
  onToggleDone,
  onRelance,
}: {
  event: AgendaEvent
  onOpen: (e: AgendaEvent) => void
  onToggleDone: (e: AgendaEvent) => void
  // Présent : la personne peut relancer le client (message de confirmation du rendez-vous).
  onRelance?: (e: AgendaEvent) => void
}) {
  const kind = kindInfo(e.kind)
  const Icon = KIND_ICON[e.kind]
  const place = [e.clientName, e.location].filter(Boolean).join(' · ')
  const relancable = Boolean(onRelance) && VISIT_KINDS.includes(e.kind) && e.status === 'prevu'
  // Un rendez-vous dans les deux jours que le client n'a pas encore confirmé.
  const toConfirm = relancable && !e.clientRelanceAt && Date.parse(e.startsAt) - Date.now() < 48 * 3600000
  return (
    <div className={cn('flex items-center gap-2 rounded-2xl border border-border/70 bg-card py-2.5 pr-3 pl-2.5', faded(e))}>
      <button type="button" onClick={() => onOpen(e)} className="flex min-w-0 flex-1 items-start gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        <span className={cn('mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl', SOFT_BG[kind.tone])}>
          <Icon className="size-[18px]" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cn('truncate text-sm font-semibold', struck(e))}>{e.title}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="font-medium tabular-nums text-foreground/80">{eventRange(e)}</span>
            <span>{kind.short}</span>
            {e.remindMinutes !== null && e.status === 'prevu' && <BellRing className="size-3" aria-label="Rappel programmé" />}
          </span>
          {place && (
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="size-3 shrink-0" />
              <span className="truncate">{place}</span>
            </span>
          )}
          {(e.technicienName || (relancable && (e.clientRelanceAt || toConfirm))) && (
            <span className="mt-1 flex flex-wrap items-center gap-1">
              {e.technicienName && (
                <Badge variant="slate">
                  <User /> {e.technicienName}
                </Badge>
              )}
              {relancable && e.clientRelanceAt && (
                <Badge variant="green">
                  <Check /> Client relancé · {relanceText(e)}
                </Badge>
              )}
              {toConfirm && <Badge variant="amber">À confirmer avec le client</Badge>}
            </span>
          )}
        </span>
      </button>
      {relancable && (
        <button
          type="button"
          onClick={() => onRelance?.(e)}
          aria-label={e.clientRelanceAt ? 'Relancer le client à nouveau' : 'Relancer le client'}
          title="Relancer le client : confirmer l’heure et l’adresse"
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-full border transition-colors',
            e.clientRelanceAt ? 'border-transparent bg-tone-green-soft text-tone-green-ink' : 'border-input text-muted-foreground hover:border-primary hover:text-primary',
          )}
        >
          <Send className="size-4" />
        </button>
      )}
      <button
        type="button"
        onClick={() => onToggleDone(e)}
        aria-label={isDone(e) ? 'Rouvrir cet événement' : 'Marquer comme fait'}
        aria-pressed={isDone(e)}
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full border transition-colors',
          isDone(e) ? 'border-transparent bg-tone-green text-white' : 'border-input text-transparent hover:border-tone-green hover:text-tone-green',
        )}
      >
        <Check className="size-4" />
      </button>
    </div>
  )
}

// ---------- Panneau d'un jour (sous le mois sur téléphone, à droite sur PC) ----------
export function DayPanel({
  day,
  events,
  onOpen,
  onToggleDone,
  onCreate,
  onRelance,
}: {
  day: Date
  events: AgendaEvent[]
  onOpen: (e: AgendaEvent) => void
  onToggleDone: (e: AgendaEvent) => void
  onCreate: (day: Date) => void
  onRelance?: (e: AgendaEvent) => void
}) {
  const list = eventsOnDay(events, day)
  return (
    <section className="flex flex-col gap-3" aria-label={dayTitle(day)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{dayTitle(day)}</h2>
        <Button size="sm" variant="outline" onClick={() => onCreate(day)}>
          <Plus className="size-4" /> Ajouter
        </Button>
      </div>
      {list.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border/70 py-8 text-center text-sm text-muted-foreground">Rien de prévu ce jour-là.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {list.map((e) => (
            <EventRow key={e.id} event={e} onOpen={onOpen} onToggleDone={onToggleDone} onRelance={onRelance} />
          ))}
        </div>
      )}
    </section>
  )
}

// ---------- Mois ----------
export function MonthView({
  month,
  events,
  selected,
  onSelect,
  onOpen,
}: {
  month: Date
  events: AgendaEvent[]
  selected: Date
  onSelect: (d: Date) => void
  onOpen: (e: AgendaEvent) => void
}) {
  const days = React.useMemo(() => monthGrid(month), [month])
  const today = startOfDay(wallNow())
  return (
    <div className="overflow-hidden rounded-2xl border border-border/70 bg-card">
      <div className="grid grid-cols-7 border-b border-border/70 bg-secondary/40 text-center text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {WEEKDAYS.map((w) => (
          <div key={w} className="py-2">
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d, i) => {
          const inMonth = d.getMonth() === month.getMonth()
          const list = eventsOnDay(events, d)
          const isToday = sameDay(d, today)
          const isSelected = sameDay(d, selected)
          return (
            <div
              key={ymd(d)}
              role="button"
              tabIndex={0}
              aria-label={`${dayTitle(d)}${list.length ? `, ${list.length} événement${list.length > 1 ? 's' : ''}` : ''}`}
              aria-pressed={isSelected}
              onClick={() => onSelect(d)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault()
                  onSelect(d)
                }
              }}
              className={cn(
                '@container relative flex min-h-14 cursor-pointer flex-col gap-1 border-b border-border/50 p-1 text-left outline-none transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring/60 lg:min-h-[7.5rem] lg:p-1.5',
                i % 7 !== 6 && 'border-r',
                i >= 35 && 'border-b-0',
                !inMonth && 'bg-secondary/25',
                isSelected ? 'bg-primary/8 ring-1 ring-primary/50 ring-inset' : 'hover:bg-secondary/40',
              )}
            >
              <span
                className={cn(
                  'flex size-6 items-center justify-center self-center rounded-full text-xs font-medium tabular-nums lg:self-start',
                  isToday ? 'bg-primary text-primary-foreground' : inMonth ? 'text-foreground' : 'text-muted-foreground/60',
                )}
              >
                {d.getDate()}
              </span>
              {/* Téléphone : de simples points colorés. PC : les premiers événements en pastilles. */}
              <span className="flex flex-wrap items-center justify-center gap-0.5 lg:hidden">
                {list.slice(0, 4).map((e) => (
                  <span key={e.id} className={cn('size-1.5 rounded-full', DOT_BG[kindInfo(e.kind).tone], faded(e))} />
                ))}
              </span>
              <span className="hidden min-w-0 flex-col gap-0.5 lg:flex">
                {list.slice(0, 3).map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation()
                      onOpen(e)
                    }}
                    className={cn('flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-[11px] leading-tight font-medium', SOFT_BG[kindInfo(e.kind).tone], faded(e))}
                  >
                    <span className="hidden shrink-0 tabular-nums opacity-80 @[7.5rem]:inline">{eventTime(e)}</span>
                    <span className={cn('truncate', struck(e))}>{e.title}</span>
                  </button>
                ))}
                {list.length > 3 && <span className="px-1.5 text-[11px] font-medium text-muted-foreground">+ {list.length - 3} autre{list.length - 3 > 1 ? 's' : ''}</span>}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---------- Semaine et jour : grille des heures ----------
const HOUR_PX = 52
const GUTTER = '3.25rem'

export function TimeGrid({
  days,
  events,
  onOpen,
  onCreateAt,
  onSelectDay,
}: {
  days: Date[]
  events: AgendaEvent[]
  onOpen: (e: AgendaEvent) => void
  onCreateAt: (day: Date, minutes: number) => void
  onSelectDay?: (d: Date) => void
}) {
  const now = useNow()
  const today = startOfDay(now)
  const scroller = React.useRef<HTMLDivElement>(null)

  const perDay = days.map((d) => {
    const all = eventsOnDay(events, d)
    return { day: d, allDay: all.filter((e) => e.allDay), timed: all.filter((e) => !e.allDay) }
  })

  // Plage affichée : de 7 h à 21 h, élargie si un événement sort de ces bornes.
  let fromH = 7
  let toH = 21
  for (const p of perDay)
    for (const e of p.timed) {
      const m = minutesOnDay(e, p.day)
      if (!m) continue
      fromH = Math.min(fromH, Math.floor(m.start / 60))
      toH = Math.max(toH, Math.ceil(m.end / 60))
    }
  const hours = Array.from({ length: toH - fromH }, (_, i) => fromH + i)
  const columns = `${GUTTER} repeat(${days.length}, minmax(0, 1fr))`
  const hasAllDay = perDay.some((p) => p.allDay.length > 0)
  const firstDayKey = ymd(days[0])
  const showsToday = days.some((d) => sameDay(d, today))

  // À l'ouverture : la matinée (ou l'heure actuelle si on regarde aujourd'hui).
  React.useEffect(() => {
    const el = scroller.current
    if (!el) return
    const target = showsToday ? Math.max(fromH, wallNow().getHours() - 1) : Math.max(fromH, 8)
    el.scrollTop = (target - fromH) * HOUR_PX
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstDayKey, days.length])

  const nowMin = now.getHours() * 60 + now.getMinutes()

  return (
    <div ref={scroller} className="max-h-[calc(100dvh-17rem)] min-h-[24rem] overflow-y-auto rounded-2xl border border-border/70 bg-card">
      {/* En-têtes : collés en haut pendant le défilement. */}
      <div className="sticky top-0 z-20 border-b border-border/70 bg-card/95 backdrop-blur">
        <div className="grid" style={{ gridTemplateColumns: columns }}>
          <div />
          {days.map((d) => {
            const isToday = sameDay(d, today)
            const label = d.toLocaleDateString('fr-FR', { weekday: 'short' }).replace('.', '')
            return (
              <button
                key={ymd(d)}
                type="button"
                onClick={() => onSelectDay?.(d)}
                disabled={!onSelectDay}
                className="flex flex-col items-center gap-0.5 border-l border-border/50 py-2 disabled:cursor-default"
              >
                <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</span>
                <span className={cn('flex size-7 items-center justify-center rounded-full text-sm font-semibold tabular-nums', isToday && 'bg-primary text-primary-foreground')}>{d.getDate()}</span>
              </button>
            )
          })}
        </div>
        {hasAllDay && (
          <div className="grid border-t border-border/50" style={{ gridTemplateColumns: columns }}>
            <div className="flex items-center justify-end pr-2 text-[10px] text-muted-foreground">Journée</div>
            {perDay.map((p) => (
              <div key={ymd(p.day)} className="flex min-w-0 flex-col gap-0.5 border-l border-border/50 p-1">
                {p.allDay.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => onOpen(e)}
                    className={cn('truncate rounded-md px-1.5 py-0.5 text-left text-[11px] font-medium', SOFT_BG[kindInfo(e.kind).tone], faded(e), struck(e))}
                  >
                    {e.title}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid" style={{ gridTemplateColumns: columns }}>
        <div className="relative" style={{ height: hours.length * HOUR_PX }}>
          {hours.map((h, i) => (
            <span key={h} className="absolute right-2 -translate-y-1/2 text-[10px] text-muted-foreground tabular-nums" style={{ top: i * HOUR_PX, display: i === 0 ? 'none' : undefined }}>
              {String(h).padStart(2, '0')}h
            </span>
          ))}
        </div>
        {perDay.map((p) => {
          const placed = layoutColumns(
            p.timed.flatMap((e) => {
              const m = minutesOnDay(e, p.day)
              return m ? [{ e, start: m.start, end: Math.max(m.end, m.start + 20) }] : []
            }),
          )
          const isToday = sameDay(p.day, today)
          return (
            <div
              key={ymd(p.day)}
              className="relative cursor-pointer border-l border-border/50"
              style={{
                height: hours.length * HOUR_PX,
                backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, var(--border) ${HOUR_PX - 1}px, var(--border) ${HOUR_PX}px)`,
              }}
              onClick={(ev) => {
                const rect = ev.currentTarget.getBoundingClientRect()
                const minutes = Math.floor(((ev.clientY - rect.top) / HOUR_PX) * 2) * 30 + fromH * 60
                onCreateAt(p.day, Math.min(minutes, 23 * 60))
              }}
            >
              {placed.map(({ e, start, end, col, cols }) => {
                const kind = kindInfo(e.kind)
                const top = ((start - fromH * 60) / 60) * HOUR_PX
                const height = Math.max(22, ((end - start) / 60) * HOUR_PX - 2)
                return (
                  <button
                    key={e.id}
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation()
                      onOpen(e)
                    }}
                    className={cn('absolute flex flex-col items-start overflow-hidden rounded-lg px-1.5 py-1 text-left text-[11px] leading-tight shadow-sm ring-1 ring-card', SOFT_BG[kind.tone], faded(e))}
                    style={{ top, height, left: `calc(${(col / cols) * 100}% + 2px)`, width: `calc(${100 / cols}% - 4px)` }}
                  >
                    <span className={cn('w-full truncate font-semibold', struck(e))}>{e.title}</span>
                    {height >= 40 && <span className="w-full truncate opacity-80">{eventRange(e)}</span>}
                    {height >= 58 && e.clientName && <span className="w-full truncate opacity-80">{e.clientName}</span>}
                  </button>
                )
              })}
              {isToday && nowMin >= fromH * 60 && nowMin <= toH * 60 && (
                <div className="pointer-events-none absolute inset-x-0 z-10 flex items-center" style={{ top: ((nowMin - fromH * 60) / 60) * HOUR_PX }}>
                  <span className="-ml-1 size-2 rounded-full bg-destructive" />
                  <span className="h-px flex-1 bg-destructive" />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---------- Liste : tout ce qui vient, jour par jour ----------
export function ListView({
  events,
  onOpen,
  onToggleDone,
  onCreate,
  onRelance,
}: {
  events: AgendaEvent[]
  onOpen: (e: AgendaEvent) => void
  onToggleDone: (e: AgendaEvent) => void
  onCreate: () => void
  onRelance?: (e: AgendaEvent) => void
}) {
  const groups = React.useMemo(() => {
    const map = new Map<string, AgendaEvent[]>()
    for (const e of [...events].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
      const key = ymd(eventDay(e))
      map.set(key, [...(map.get(key) ?? []), e])
    }
    return [...map.entries()]
  }, [events])
  const todayKey = ymd(wallNow())
  const tomorrowKey = ymd(addDays(wallNow(), 1))

  if (groups.length === 0)
    return (
      <div className="flex flex-col items-center gap-3">
        <EmptyState label="Rien de programmé sur cette période" />
        <Button onClick={onCreate}>
          <Plus className="size-4" /> Ajouter un événement
        </Button>
      </div>
    )

  return (
    <div className="flex flex-col gap-5">
      {groups.map(([key, list]) => {
        const [y, m, d] = key.split('-').map(Number)
        const date = new Date(y, m - 1, d)
        return (
          <section key={key} className="flex flex-col gap-2">
            <h2 className="flex items-baseline gap-2 text-sm font-semibold">
              {dayTitle(date)}
              {key === todayKey && <span className="text-xs font-medium text-primary">Aujourd’hui</span>}
              {key === tomorrowKey && <span className="text-xs font-medium text-muted-foreground">Demain</span>}
            </h2>
            <div className="flex flex-col gap-2 lg:grid lg:grid-cols-2">
              {list.map((e) => (
                <EventRow key={e.id} event={e} onOpen={onOpen} onToggleDone={onToggleDone} onRelance={onRelance} />
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

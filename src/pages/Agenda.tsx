import { CalendarDays, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import * as React from 'react'
import { useSearchParams } from 'react-router-dom'

import { EventDialog, type EventPrefill } from '@/components/agenda/EventDialog'
import { RelanceDialog } from '@/components/agenda/RelanceDialog'
import { DayPanel, ListView, MonthView, TimeGrid } from '@/components/agenda/views'
import { Loader } from '@/components/Loader'
import { Page } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useCanRelance } from '@/hooks/useCanRelance'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import {
  KINDS,
  addDays,
  addMonths,
  eventDay,
  getAgendaEvent,
  listAgenda,
  monthGrid,
  monthTitle,
  startOfDay,
  startOfMonth,
  startOfWeek,
  updateAgendaEvent,
  wallNow,
  ymd,
  type AgendaEvent,
  type AgendaKind,
} from '@/lib/agenda'
import { useAccess, useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import { listTechnicians } from '@/lib/techniciansAdmin'

type View = 'mois' | 'semaine' | 'jour' | 'liste'
const LIST_DAYS = 60
const ALL = 'all'

// Une plage de dates à charger selon la vue.
function rangeFor(view: View, cursor: Date) {
  if (view === 'mois') {
    const g = monthGrid(cursor)
    return { from: ymd(g[0]), to: ymd(g[41]) }
  }
  if (view === 'semaine') {
    const s = startOfWeek(cursor)
    return { from: ymd(s), to: ymd(addDays(s, 6)) }
  }
  if (view === 'jour') return { from: ymd(cursor), to: ymd(cursor) }
  return { from: ymd(cursor), to: ymd(addDays(cursor, LIST_DAYS - 1)) }
}

function heading(view: View, cursor: Date) {
  if (view === 'mois') return monthTitle(cursor)
  if (view === 'jour') return cursor.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase())
  if (view === 'semaine') {
    const s = startOfWeek(cursor)
    const e = addDays(s, 6)
    const sameMonth = s.getMonth() === e.getMonth()
    const part = (d: Date, withMonth: boolean) => d.toLocaleDateString('fr-FR', { day: 'numeric', ...(withMonth ? { month: 'long' } : {}) })
    return `${part(s, !sameMonth)} – ${part(e, true)} ${e.getFullYear()}`
  }
  return 'À venir'
}

// Agenda interne de l'équipe : rendez-vous, interventions et poses programmées, relances de paiement, rappels…
// Chaque événement envoie un rappel par notification à la personne qui l'a enregistré (et au technicien concerné).
export default function Agenda() {
  const { session } = useAuth()
  const { can } = useAccess()
  const isDesktop = useIsDesktop()
  const [params, setParams] = useSearchParams()
  const [view, setView] = React.useState<View>('mois')
  const [cursor, setCursor] = React.useState(() => startOfDay(wallNow()))
  const [selected, setSelected] = React.useState(() => startOfDay(wallNow()))
  const [events, setEvents] = React.useState<AgendaEvent[] | null>(null)
  const [canSeeAll, setCanSeeAll] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [techs, setTechs] = React.useState<Array<{ id: string; name: string }> | null>(null)
  const [techFilter, setTechFilter] = React.useState(ALL)
  const [kindFilter, setKindFilter] = React.useState<AgendaKind | typeof ALL>(ALL)
  const [dialog, setDialog] = React.useState<{ event: AgendaEvent | null; prefill?: EventPrefill } | null>(null)
  // Le rendez-vous dont on relance le client (message de confirmation).
  const [relanceId, setRelanceId] = React.useState<string | null>(null)
  const canRelance = useCanRelance()
  const loaded = React.useRef(false)

  const range = React.useMemo(() => rangeFor(view, cursor), [view, cursor])

  // Qui peut choisir un technicien : qui distribue les fiches. Un booléen dans les dépendances, jamais `can` :
  // c'est une fonction neuve à chaque affichage, l'effet tournait en boucle.
  const mayDispatch = can('dispatch')
  React.useEffect(() => {
    if (!session || !mayDispatch) return
    listTechnicians(session.sessionId)
      .then((list) => setTechs(list.filter((t) => t.active).map((t) => ({ id: t.id, name: `${t.first_name} ${t.last_name}`.trim() }))))
      .catch(() => setTechs(null))
  }, [session, mayDispatch])

  const load = React.useCallback(() => {
    if (!session) return
    listAgenda(session.sessionId, range.from, range.to)
      .then((r) => {
        loaded.current = true
        setEvents(r.events)
        setCanSeeAll(r.canSeeAll)
        setError(null)
      })
      .catch((e) => {
        // Une actualisation en direct qui échoue ne remplace pas l'agenda par une erreur.
        if (!loaded.current) setError(friendlyError(e, 'Impossible de charger l’agenda.'))
      })
  }, [session, range.from, range.to])

  React.useEffect(() => {
    load()
  }, [load])
  useLiveEvents(['agenda_changed'], load)

  // Arrivée depuis un lien : « programmer » depuis une fiche ou une facture (préremplissage), ou un rappel reçu (événement précis).
  React.useEffect(() => {
    if (!session) return
    const open = params.get('evenement')
    const isNew = params.get('nouveau') === '1'
    if (!open && !isNew) return
    const next = new URLSearchParams(params)
    for (const k of ['evenement', 'nouveau', 'type', 'titre', 'client', 'tel', 'adresse', 'notes', 'fiche', 'doc', 'tech', 'jour', 'heure']) next.delete(k)
    setParams(next, { replace: true })
    if (open) {
      getAgendaEvent(session.sessionId, open)
        .then((e) => {
          const d = eventDay(e)
          setCursor(d)
          setSelected(d)
          setDialog({ event: e })
        })
        .catch(() => setError('Cet événement n’existe plus ou n’est pas dans ton agenda.'))
      return
    }
    const type = params.get('type')
    const day = params.get('jour')
    const prefill: EventPrefill = {
      kind: KINDS.some((k) => k.value === type) ? (type as AgendaKind) : undefined,
      title: params.get('titre') ?? undefined,
      clientName: params.get('client') ?? undefined,
      phone: params.get('tel') ?? undefined,
      location: params.get('adresse') ?? undefined,
      notes: params.get('notes') ?? undefined,
      interventionId: params.get('fiche'),
      documentId: params.get('doc'),
      technicienId: params.get('tech'),
      date: day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined,
      start: params.get('heure') ?? undefined,
    }
    setDialog({ event: null, prefill })
  }, [session, params, setParams])

  const visible = React.useMemo(
    () => (events ?? []).filter((e) => (techFilter === ALL || e.technicienId === techFilter) && (kindFilter === ALL || e.kind === kindFilter)),
    [events, techFilter, kindFilter],
  )

  const move = (dir: -1 | 1) => {
    const next = view === 'mois' ? addMonths(cursor, dir) : addDays(cursor, dir * (view === 'semaine' ? 7 : view === 'jour' ? 1 : 30))
    setCursor(next)
    if (view === 'mois') setSelected(startOfMonth(next))
    if (view === 'jour') setSelected(next)
  }
  const goToday = () => {
    const t = startOfDay(wallNow())
    setCursor(t)
    setSelected(t)
  }
  const create = (day: Date, minutes?: number) => {
    // `day` vient de la grille : c'est déjà un jour de Paris.
    const prefill: EventPrefill = { date: ymd(day) }
    if (minutes !== undefined) prefill.start = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    setDialog({ event: null, prefill })
  }
  const open = (e: AgendaEvent) => setDialog({ event: e })

  // Coche « fait » : tout de suite à l'écran, puis confirmé par le serveur.
  const toggleDone = async (e: AgendaEvent) => {
    if (!session) return
    const status = e.status === 'fait' ? 'prevu' : 'fait'
    setEvents((cur) => cur?.map((x) => (x.id === e.id ? { ...x, status } : x)) ?? cur)
    try {
      await updateAgendaEvent(session.sessionId, e.id, { status })
    } catch (err) {
      setError(friendlyError(err, 'Impossible de modifier l’événement.'))
      load()
    }
  }

  const days = view === 'semaine' ? Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i)) : [cursor]
  const views: Array<{ value: View; label: string }> = [
    { value: 'mois', label: 'Mois' },
    ...(isDesktop ? [{ value: 'semaine' as View, label: 'Semaine' }] : []),
    { value: 'jour', label: 'Jour' },
    { value: 'liste', label: 'Liste' },
  ]
  // Sur téléphone, la vue « Semaine » n'existe pas : on retombe sur le mois.
  const shown: View = !isDesktop && view === 'semaine' ? 'mois' : view

  return (
    <Page title="Agenda">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" onClick={() => move(-1)} aria-label="Précédent">
              <ChevronLeft className="size-4" />
            </Button>
            <Button variant="outline" size="icon" onClick={() => move(1)} aria-label="Suivant">
              <ChevronRight className="size-4" />
            </Button>
            <h2 className="min-w-0 flex-1 truncate px-1 text-base font-semibold lg:min-w-56 lg:flex-none lg:text-lg">{heading(shown, cursor)}</h2>
            <Button variant="outline" size="sm" onClick={goToday}>
              Aujourd’hui
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<View> value={shown} onChange={setView} options={views} compact className="min-w-0 flex-1 lg:w-80 lg:flex-none" />
            <Button onClick={() => create(shown === 'jour' ? cursor : selected)} className="shrink-0">
              <Plus className="size-4" /> Événement
            </Button>
          </div>
        </div>

        {/* Filtres : le type d'événement, et — pour qui voit toute l'équipe — le technicien. */}
        <div className="flex flex-wrap items-center gap-2">
          <Select value={kindFilter} onValueChange={(v) => setKindFilter(v as AgendaKind | typeof ALL)}>
            <SelectTrigger className="h-9 w-auto min-w-44 text-sm" aria-label="Type d’événement">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Tous les types</SelectItem>
              {KINDS.map((k) => (
                <SelectItem key={k.value} value={k.value}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {canSeeAll && techs && techs.length > 0 && (
            <Select value={techFilter} onValueChange={setTechFilter}>
              <SelectTrigger className="h-9 w-auto min-w-44 text-sm" aria-label="Technicien">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Toute l’équipe</SelectItem>
                {techs.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!events && !error && <Loader className="py-16" />}

        {events && shown === 'mois' && (
          <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
            <MonthView month={cursor} events={visible} selected={selected} onSelect={setSelected} onOpen={open} />
            <DayPanel day={selected} events={visible} onOpen={open} onToggleDone={toggleDone} onCreate={create} onRelance={canRelance ? (e) => setRelanceId(e.id) : undefined} />
          </div>
        )}
        {events && (shown === 'semaine' || shown === 'jour') && (
          <TimeGrid
            days={days}
            events={visible}
            onOpen={open}
            onCreateAt={create}
            onSelectDay={
              shown === 'semaine'
                ? (d) => {
                    setCursor(d)
                    setSelected(d)
                    setView('jour')
                  }
                : undefined
            }
          />
        )}
        {events && shown === 'liste' && <ListView events={visible} onOpen={open} onToggleDone={toggleDone} onCreate={() => create(cursor)} onRelance={canRelance ? (e) => setRelanceId(e.id) : undefined} />}

        {events && shown !== 'liste' && visible.length === 0 && (
          <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <CalendarDays className="size-4" /> Aucun événement sur cette période.
          </p>
        )}
      </div>

      <EventDialog
        open={dialog !== null}
        onOpenChange={(o) => !o && setDialog(null)}
        event={dialog?.event ?? null}
        prefill={dialog?.prefill}
        technicians={techs}
        onRelance={
          canRelance
            ? (e) => {
                setDialog(null)
                setRelanceId(e.id)
              }
            : undefined
        }
        onChanged={({ saved }) => {
          // On se place sur le jour de l'événement enregistré pour le voir tout de suite.
          if (saved) {
            const d = eventDay(saved)
            if (view === 'mois') setSelected(d)
          }
          load()
        }}
      />
      <RelanceDialog eventId={relanceId} onOpenChange={(o) => !o && setRelanceId(null)} onDone={load} />
    </Page>
  )
}

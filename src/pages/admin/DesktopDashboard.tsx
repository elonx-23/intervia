import { AlertTriangle, CheckCircle2, ClipboardList, Euro, FileCheck, PhoneIncoming, TrendingUp } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { AreaChart, DataTable, SegmentedBar, type Segment, type SeriesPoint } from '@/components/dashboard/charts'
import { bucketDays, compactEuro, deltaOf, euro, euroCents, integer, longDay, relativeTime, shortDay, tradeOf } from '@/components/dashboard/format'
import { useNow } from '@/components/dashboard/useCountUp'
import { DeltaBadge, FreshRow, KpiCard, LiveBadge, Panel, RankRow, useFreshIds } from '@/components/dashboard/widgets'
import { Loader } from '@/components/Loader'
import { Page } from '@/components/layout/Page'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { useAuth } from '@/lib/auth'
import { getAdminOverview, isoDay, PERIODS, rangeFor, spanDays, type AdminOverview, type DateRange, type DayPoint, type PeriodInfo, type PeriodKey } from '@/lib/dashboard'
import { friendlyError } from '@/lib/errors'
import { UpcomingCard } from '@/components/agenda/UpcomingCard'
import { listNotifications, type PseNotification } from '@/lib/notifications'
import { TONE_ICON } from '@/lib/tones'
import { cn } from '@/lib/utils'
import { kindOf } from '@/pages/Notifications'

// ---------- Les indicateurs (cartes du haut + grande courbe) ----------

type MetricKey = 'ca' | 'interventions' | 'terminees' | 'signes'

const METRICS: Record<
  MetricKey,
  {
    label: string
    title: string
    icon: typeof Euro
    tone: string
    series: keyof DayPoint
    figure: 'ca' | 'interventions' | 'terminees' | 'devis_signes'
    format: (n: number) => string
    axis: (n: number) => string
  }
> = {
  ca: { label: 'CA acquitté', title: "Chiffre d'affaires (factures acquittées)", icon: Euro, tone: TONE_ICON.amber, series: 'ca', figure: 'ca', format: euro, axis: compactEuro },
  interventions: { label: 'Interventions', title: 'Interventions reçues', icon: ClipboardList, tone: TONE_ICON.blue, series: 'interventions', figure: 'interventions', format: integer, axis: (n) => integer(n) },
  terminees: { label: 'Terminées', title: 'Interventions terminées', icon: CheckCircle2, tone: TONE_ICON.cyan, series: 'terminees', figure: 'terminees', format: integer, axis: (n) => integer(n) },
  signes: { label: 'Devis signés', title: 'Devis signés', icon: FileCheck, tone: TONE_ICON.violet, series: 'signes', figure: 'devis_signes', format: integer, axis: (n) => integer(n) },
}
const METRIC_ORDER: MetricKey[] = ['ca', 'interventions', 'terminees', 'signes']

// ---------- Données en direct ----------

function useAdminOverview(period: PeriodKey, custom: DateRange) {
  const { session } = useAuth()
  const [data, setData] = React.useState<AdminOverview | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [updatedAt, setUpdatedAt] = React.useState<number | null>(null)
  const sequence = React.useRef(0)
  const timer = React.useRef<number | undefined>(undefined)

  const load = React.useCallback(async () => {
    if (!session) return
    const mine = ++sequence.current
    setBusy(true)
    try {
      const { from, to } = rangeFor(period, custom)
      const next = await getAdminOverview(session.sessionId, from, to)
      if (mine !== sequence.current) return
      setData(next)
      setError(null)
      setUpdatedAt(Date.now())
    } catch (e) {
      if (mine === sequence.current) setError(friendlyError(e, 'Erreur de chargement.'))
    } finally {
      if (mine === sequence.current) setBusy(false)
    }
  }, [session, period, custom])

  React.useEffect(() => {
    load()
  }, [load])

  // Direct : dès qu'une fiche, un document, un appel ou un paiement change, le
  // serveur le pousse ; on relit après un court délai (une rafale = un seul rechargement).
  const refreshSoon = React.useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(load, 700)
  }, [load])
  useLiveEvents(['documents_changed', 'interventions_changed', 'call_update', 'payments_changed', 'notifications_changed'], refreshSoon)

  // Filet de sécurité : relecture chaque minute et au retour sur l'onglet.
  React.useEffect(() => {
    const every = setInterval(load, 60_000)
    const onVisible = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(every)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  return { data, error, busy, updatedAt }
}

// ---------- Sélecteur de période ----------

// Informations d'affichage d'une période : « Personnalisée » prend le nom de ses dates.
const dayText = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })
function describePeriod(period: PeriodKey, custom: DateRange): PeriodInfo {
  const base = PERIODS.find((p) => p.key === period)!
  if (period !== 'perso') return base
  const days = spanDays(custom)
  return {
    ...base,
    label: custom.from === custom.to ? dayText(custom.from) : `${dayText(custom.from)} – ${dayText(custom.to)}`,
    days,
    previousLabel: days === 1 ? 'la veille' : `les ${days} jours précédents`,
    compareTo: days === 1 ? 'à la veille' : `aux ${days} jours précédents`,
  }
}

const MAX_CUSTOM_DAYS = 366

// Choix d'une période : les raccourcis, et « Personnalisée » qui ouvre deux dates (du… au…).
function PeriodTabs({ value, custom, onChange, onCustom }: { value: PeriodKey; custom: DateRange; onChange: (p: PeriodKey) => void; onCustom: (r: DateRange) => void }) {
  const [open, setOpen] = React.useState(false)
  const [draft, setDraft] = React.useState<DateRange>(custom)
  const box = React.useRef<HTMLDivElement>(null)

  // Ferme le panneau d'un clic en dehors ou d'Échap.
  React.useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const today = isoDay(new Date())
  const problem =
    !draft.from || !draft.to
      ? 'Choisis les deux dates.'
      : draft.from > draft.to
        ? 'La date de début doit précéder celle de fin.'
        : draft.to > today
          ? "La date de fin ne peut pas être dans le futur."
          : spanDays(draft) > MAX_CUSTOM_DAYS
            ? `Au plus ${MAX_CUSTOM_DAYS} jours.`
            : null

  const apply = () => {
    if (problem) return
    onCustom(draft)
    onChange('perso')
    setOpen(false)
  }

  return (
    <div ref={box} className="relative max-w-full">
      <div role="tablist" aria-label="Période" className="flex max-w-full overflow-x-auto rounded-xl bg-secondary p-1">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            role="tab"
            aria-selected={value === p.key}
            aria-expanded={p.key === 'perso' ? open : undefined}
            onClick={() => {
              if (p.key === 'perso') {
                setDraft(custom)
                setOpen((o) => !o)
              } else {
                setOpen(false)
                onChange(p.key)
              }
            }}
            className={cn(
              'shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
              value === p.key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {p.key === 'perso' && value === 'perso' ? describePeriod('perso', custom).label : p.label}
          </button>
        ))}
      </div>

      {open && (
        <div className="absolute top-full right-0 z-30 mt-2 flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-2xl border border-border bg-popover p-4 shadow-xl" role="dialog" aria-label="Période personnalisée">
          <p className="text-sm font-semibold">Période personnalisée</p>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Du
              <input
                type="date"
                max={today}
                value={draft.from}
                onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
                className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm text-foreground"
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Au
              <input
                type="date"
                max={today}
                value={draft.to}
                onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
                className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm text-foreground"
              />
            </label>
          </div>
          {problem ? (
            <p className="text-xs text-destructive">{problem}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {spanDays(draft)} jour{spanDays(draft) > 1 ? 's' : ''} · comparé aux {spanDays(draft)} jour{spanDays(draft) > 1 ? 's' : ''} d'avant
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground">
              Annuler
            </button>
            <button
              type="button"
              onClick={apply}
              disabled={Boolean(problem)}
              className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              Appliquer
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// Jours regroupés par semaine au-delà de ~6 mois, pour que la courbe reste lisible.
const bucketFor = (range: DateRange) => (spanDays(range) > 200 ? 7 : 1)

// ---------- Grande courbe ----------

function MainChart({ data, metric, periodInfo, live }: { data: AdminOverview; metric: MetricKey; periodInfo: PeriodInfo; live: boolean }) {
  const m = METRICS[metric]
  const [view, setView] = React.useState<'graphique' | 'tableau'>('graphique')
  const bucket = bucketFor(data.range)
  const series = React.useMemo(() => bucketDays(data.series, bucket), [data.series, bucket])
  const seriesPrev = React.useMemo(() => bucketDays(data.series_prev, bucket), [data.series_prev, bucket])
  const current = series.map((d): SeriesPoint => ({ date: d.date, value: d[m.series] as number }))
  const previous = seriesPrev.map((d): SeriesPoint => ({ date: d.date, value: d[m.series] as number }))
  const total = data.current[m.figure]
  const before = data.previous[m.figure]

  return (
    <Panel
      className="h-full"
      action={
        <div className="flex rounded-lg bg-secondary p-0.5 text-xs font-medium" role="tablist" aria-label="Affichage">
          {(['graphique', 'tableau'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn('rounded-md px-2.5 py-1 capitalize transition-colors', view === v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')}
            >
              {v}
            </button>
          ))}
        </div>
      }
      title={m.title}
    >
      <div className="mb-3 flex flex-wrap items-end gap-x-4 gap-y-2">
        <p className="text-5xl leading-none font-semibold tracking-tight">{m.format(total)}</p>
        <div className="flex items-center gap-2 pb-1">
          <DeltaBadge delta={deltaOf(total, before)} />
          <span className="text-xs text-muted-foreground">
            vs {periodInfo.previousLabel} ({m.format(before)})
          </span>
        </div>
      </div>
      <div className="mb-2 flex items-center gap-5 text-xs text-muted-foreground">
        <span className="flex items-center gap-2">
          <span className="h-0.5 w-4 rounded-full" style={{ background: 'var(--viz-1)' }} aria-hidden="true" />
          {periodInfo.label}
        </span>
        <span className="flex items-center gap-2">
          <span className="h-0.5 w-4 rounded-full bg-muted-foreground/55" aria-hidden="true" />
          {periodInfo.previousLabel}
        </span>
      </div>
      {view === 'graphique' ? (
        <AreaChart data={current} prev={previous} format={m.format} axisFormat={m.axis} label={m.title} previousLabel={periodInfo.previousLabel} live={live} />
      ) : (
        <DataTable
          head={[data.range.from === data.range.to ? 'Heure' : 'Jour', m.label, 'Période précédente']}
          rows={current.map((p, i) => [longDay(p.date), m.format(p.value), previous[i] ? m.format(previous[i].value) : '—'])}
        />
      )}
    </Panel>
  )
}

// ---------- Activité en direct ----------

function ActivityFeed() {
  const { session } = useAuth()
  const now = useNow(15_000)
  const [items, setItems] = React.useState<PseNotification[] | null>(null)

  const load = React.useCallback(() => {
    if (!session) return
    listNotifications(session.sessionId)
      .then((list) => setItems(list.filter((n) => n.type !== 'nouvelle_connexion').slice(0, 7)))
      .catch(() => {})
  }, [session])
  React.useEffect(() => {
    load()
  }, [load])
  useLiveEvents(['notifications_changed', 'call_update'], load)
  const fresh = useFreshIds(items === null ? null : items.map((n) => n.id))

  return (
    <Panel
      className="h-full"
      title={
        <span className="flex items-center gap-2">
          Activité
          <span className="relative flex size-2">
            <span className="viz-ping absolute inline-flex size-full rounded-full bg-success" />
            <span className="relative inline-flex size-2 rounded-full bg-success" />
          </span>
        </span>
      }
      action={
        <Link to="/notifications" className="text-xs font-medium text-primary hover:underline">
          Tout voir
        </Link>
      }
    >
      {items === null ? (
        <Loader className="py-8" />
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Rien de nouveau pour l'instant.</p>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {items.map((n) => {
            const kind = kindOf(n.type)
            const Icon = kind.icon
            const row = (
              <FreshRow fresh={fresh.has(n.id)} className="flex items-start gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-secondary/60">
                <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg', TONE_ICON[kind.tone])}>
                  <Icon className="size-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className={cn('truncate text-sm', n.read_at ? 'font-medium' : 'font-semibold')}>{n.title}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{relativeTime(n.created_at, now)}</span>
                  </span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{n.body}</span>
                </span>
              </FreshRow>
            )
            return <li key={n.id}>{n.url ? <Link to={n.url}>{row}</Link> : row}</li>
          })}
        </ul>
      )}
    </Panel>
  )
}

// ---------- Cartes du bas ----------

function SectorPanel({ data }: { data: AdminOverview }) {
  const byCa = data.by_secteur.some((s) => s.ca > 0)
  // Plusieurs écritures d'un même métier (« serrure », « Serrurerie ») = un seul segment.
  const merged = new Map<string, Segment>()
  for (const s of data.by_secteur) {
    const t = tradeOf(s.type)
    const value = byCa ? s.ca : s.total
    const prev = merged.get(t.name)
    const count = (prev ? Number(prev.detail?.split(' ')[0] ?? 0) : 0) + s.total
    merged.set(t.name, {
      key: t.name,
      label: t.name,
      value: (prev?.value ?? 0) + value,
      color: t.color,
      detail: `${count} intervention${count > 1 ? 's' : ''}`,
    })
  }
  const segments = [...merged.values()].sort((a, b) => b.value - a.value)
  return (
    <Panel title={byCa ? "Chiffre d'affaires par métier" : 'Interventions par métier'}>
      <SegmentedBar segments={segments} format={byCa ? euro : integer} />
    </Panel>
  )
}

function TechniciansPanel({ data }: { data: AdminOverview }) {
  const rows = data.by_technicien.slice(0, 6)
  const max = Math.max(1, ...rows.map((t) => t.ca))
  return (
    <Panel title="Performance des techniciens" className="h-full">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun technicien actif.</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {rows.map((t) => (
            <RankRow key={t.technicien_id} name={t.name} value={euro(t.ca)} share={(t.ca / max) * 100} detail={`${t.terminees} terminée${t.terminees > 1 ? 's' : ''} · ${t.total_interventions} reçue${t.total_interventions > 1 ? 's' : ''}`} />
          ))}
        </ul>
      )}
    </Panel>
  )
}

const PIPELINE: Array<{ key: string; label: string; tone: string }> = [
  { key: 'en_attente', label: 'À attribuer', tone: 'var(--tone-amber)' },
  { key: 'assignee', label: 'Attribuées', tone: 'var(--tone-blue)' },
  { key: 'acceptee', label: 'Acceptées', tone: 'var(--tone-violet)' },
  { key: 'en_cours', label: 'En cours', tone: 'var(--tone-cyan)' },
]

function PipelinePanel({ data }: { data: AdminOverview }) {
  const total = PIPELINE.reduce((s, p) => s + (data.by_status[p.key] ?? 0), 0)
  const max = Math.max(1, ...PIPELINE.map((p) => data.by_status[p.key] ?? 0))
  return (
    <Panel
      title="Fiches à traiter"
      action={
        <Link to="/interventions" className="text-xs font-medium text-primary hover:underline">
          Voir les fiches
        </Link>
      }
    >
      <p className="mb-3 text-3xl leading-none font-semibold tracking-tight">
        {total} <span className="text-sm font-normal text-muted-foreground">en ce moment</span>
      </p>
      <ul className="flex flex-col gap-2.5">
        {PIPELINE.map((p) => {
          const n = data.by_status[p.key] ?? 0
          return (
            <li key={p.key} className="flex items-center gap-3 text-sm">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.tone }} aria-hidden="true" />
              <span className="w-24 shrink-0 text-muted-foreground">{p.label}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${(n / max) * 100}%`, background: p.tone }} />
              </span>
              <span className="w-6 text-right font-medium tabular-nums">{n}</span>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

function CallsPanel({ data, now }: { data: AdminOverview; now: number }) {
  const { total, with_intervention: withFiche, last_at: last } = data.calls
  return (
    <Panel
      title="Appels reçus"
      action={
        <Link to="/telephonie" className="text-xs font-medium text-primary hover:underline">
          Écouter
        </Link>
      }
    >
      <div className="flex items-end justify-between gap-3">
        <p className="text-3xl leading-none font-semibold tracking-tight">{total}</p>
        <span className={cn('flex size-9 items-center justify-center rounded-xl', TONE_ICON.cyan)}>
          <PhoneIncoming className="size-[18px]" />
        </span>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {total === 0 ? "Aucun appel sur la période." : `${withFiche} fiche${withFiche > 1 ? 's' : ''} créée${withFiche > 1 ? 's' : ''} automatiquement`}
        {last ? ` · dernier ${relativeTime(last, now)}` : ''}
      </p>
    </Panel>
  )
}

function UnpaidPanel({ data }: { data: AdminOverview }) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <AlertTriangle className={cn('size-4', data.factures_impayees > 0 ? 'text-warning' : 'text-muted-foreground')} /> Factures à encaisser
        </span>
      }
      action={
        <span className="text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">{euro(data.ca_impaye)}</span> · {data.factures_impayees} facture{data.factures_impayees > 1 ? 's' : ''}
        </span>
      }
      className="h-full"
    >
      {data.unpaid_list.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Tout est encaissé.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th className="pb-2 font-medium">Client</th>
              <th className="pb-2 font-medium">Facture</th>
              <th className="pb-2 font-medium">Échéance</th>
              <th className="pb-2 text-right font-medium">Montant</th>
            </tr>
          </thead>
          <tbody>
            {data.unpaid_list.map((f) => (
              <tr key={f.id} className="border-t border-border/60 hover:bg-secondary/50">
                <td className="py-2.5 pr-3 font-medium">
                  <Link to={`/factures/${f.id}/modifier`} className="hover:underline">
                    {f.client}
                  </Link>
                </td>
                <td className="py-2.5 pr-3 text-muted-foreground">{f.number}</td>
                <td className="py-2.5 pr-3">
                  {f.days_late > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-xs font-medium text-destructive">
                      <AlertTriangle className="size-3" /> {f.days_late} j de retard
                    </span>
                  ) : f.due_date ? (
                    <span className="text-muted-foreground">{shortDay(f.due_date)}</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="py-2.5 text-right font-semibold tabular-nums">{euroCents(f.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  )
}

function ConversionPanel({ data }: { data: AdminOverview }) {
  const c = data.current
  const p = data.previous
  const rate = c.taux_conversion
  return (
    <Panel title="Signature des devis">
      <div className="flex items-end justify-between gap-3">
        <p className="text-4xl leading-none font-semibold tracking-tight">{rate === null ? '—' : `${rate.toFixed(0)} %`}</p>
        <DeltaBadge delta={deltaOf(rate ?? 0, p.taux_conversion ?? 0)} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {c.devis_conclus} signé{c.devis_conclus > 1 ? 's' : ''} sur {c.devis_total} présenté{c.devis_total > 1 ? 's' : ''}
      </p>
      <div className="mt-4 h-2 overflow-hidden rounded-full" style={{ background: 'color-mix(in oklch, var(--viz-1) 18%, transparent)' }}>
        <div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${rate ?? 0}%`, background: 'var(--viz-1)' }} />
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-border/60 pt-4 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">Panier moyen</dt>
          <dd className="mt-0.5 flex items-center gap-2 font-semibold">
            {euro(c.panier_moyen)}
            <DeltaBadge delta={deltaOf(c.panier_moyen, p.panier_moyen)} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Factures émises</dt>
          <dd className="mt-0.5 flex items-center gap-2 font-semibold">
            {c.nb_factures}
            <DeltaBadge delta={deltaOf(c.nb_factures, p.nb_factures)} />
          </dd>
        </div>
      </dl>
    </Panel>
  )
}

// ---------- Page ----------

export default function DesktopDashboard() {
  const { session } = useAuth()
  const [period, setPeriod] = React.useState<PeriodKey>('30j')
  const [metric, setMetric] = React.useState<MetricKey>('ca')
  // Dates de « Personnalisée » (les 14 derniers jours au départ).
  const [custom, setCustom] = React.useState<DateRange>(() => rangeFor('7j'))
  const { data, error, busy, updatedAt } = useAdminOverview(period, custom)
  const now = useNow(1000)

  const bucket = data ? bucketFor(data.range) : 1
  const sparkSeries = React.useMemo(() => (data ? bucketDays(data.series, bucket) : []), [data, bucket])
  const periodInfo = describePeriod(period, custom)
  const hello = session?.firstName || session?.technicienFirstName || ''

  return (
    <Page
      title="Tableau de bord"
      toolbar={
        <div className="ml-auto flex min-w-0 items-center gap-3">
          <LiveBadge updatedAt={updatedAt} now={now} busy={busy} />
          <PeriodTabs value={period} custom={custom} onChange={setPeriod} onCustom={setCustom} />
        </div>
      }
    >
      {error && !data && <p className="text-sm text-destructive">{error}</p>}
      {!data && !error && <Loader className="py-24" />}

      {data && (
        <div className={cn('flex flex-col gap-5 transition-opacity', busy && 'opacity-80')}>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">{hello ? `Bonjour ${hello}` : 'Bonjour'}</h2>
              <p className="mt-1 text-sm text-muted-foreground first-letter:uppercase">
                {longDay(new Date().toISOString().slice(0, 10))} · {data.en_cours} intervention{data.en_cours > 1 ? 's' : ''} en cours · {data.factures_impayees} facture
                {data.factures_impayees > 1 ? 's' : ''} à encaisser
              </p>
            </div>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <TrendingUp className="size-3.5" /> Comparé {periodInfo.compareTo}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {METRIC_ORDER.map((key) => {
              const m = METRICS[key]
              return (
                <KpiCard
                  key={key}
                  label={m.label}
                  icon={m.icon}
                  tone={m.tone}
                  value={data.current[m.figure]}
                  format={m.format}
                  current={data.current[m.figure]}
                  previous={data.previous[m.figure]}
                  spark={sparkSeries.map((d) => d[m.series] as number)}
                  selected={metric === key}
                  onSelect={() => setMetric(key)}
                />
              )
            })}
          </div>

          <div className="grid gap-4 xl:grid-cols-12">
            <div className="xl:col-span-8">
              <MainChart data={data} metric={metric} periodInfo={periodInfo} live={!busy} />
            </div>
            <div className="xl:col-span-4">
              <ActivityFeed />
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
            <div className="flex flex-col gap-4">
              <SectorPanel data={data} />
              <PipelinePanel data={data} />
            </div>
            <TechniciansPanel data={data} />
            <div className="flex flex-col gap-4 lg:col-span-2 xl:col-span-1">
              <UpcomingCard />
              <ConversionPanel data={data} />
              <CallsPanel data={data} now={now} />
            </div>
          </div>

          <UnpaidPanel data={data} />
        </div>
      )}
    </Page>
  )
}

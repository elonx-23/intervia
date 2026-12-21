import { CalendarPlus, Flame, Sparkles, TrendingDown, TrendingUp } from 'lucide-react'
import * as React from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { CaBarChart } from '@/components/admin/CaBarChart'
import { SecteurDonutChart } from '@/components/admin/SecteurDonutChart'
import { Loader } from '@/components/Loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { useAccess, useAuth } from '@/lib/auth'
import { agendaLink, addDays, ymd } from '@/lib/agenda'
import { friendlyError } from '@/lib/errors'
import { isoLocalDate } from '@/lib/utils'
import {
  getAcquitter,
  getAdminStats,
  getDevisNonSignes,
  getTechnicienStats,
  getTechnicienTimeseries,
  listReleveInterventions,
  type AcquitterList,
  type AdminStats,
  type CaPoint,
  type DevisNonSignesList,
  type TechnicienBreakdown,
  type TechnicienStats,
} from '@/lib/statistiques'
import { useLiveEvents } from '@/hooks/useLiveEvents'

function startOfMonth() {
  const d = new Date()
  return isoLocalDate(new Date(d.getFullYear(), d.getMonth(), 1))
}
function today() {
  return isoLocalDate(new Date())
}

const eur = (n: number, digits = 0) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits })} €`

// Périodes en un clic (le choix de dates libre reste en dessous).
function presetRange(key: 'jour' | 'semaine' | 'mois' | 'mois_dernier' | 'annee'): { from: string; to: string } {
  const d = new Date()
  const y = d.getFullYear()
  const m = d.getMonth()
  if (key === 'jour') return { from: today(), to: today() }
  if (key === 'semaine') {
    const monday = new Date(y, m, d.getDate() - ((d.getDay() + 6) % 7))
    return { from: isoLocalDate(monday), to: today() }
  }
  if (key === 'mois_dernier') return { from: isoLocalDate(new Date(y, m - 1, 1)), to: isoLocalDate(new Date(y, m, 0)) }
  if (key === 'annee') return { from: isoLocalDate(new Date(y, 0, 1)), to: today() }
  return { from: startOfMonth(), to: today() }
}
const PRESETS = [
  { key: 'jour', label: "Aujourd'hui" },
  { key: 'semaine', label: 'Cette semaine' },
  { key: 'mois', label: 'Ce mois' },
  { key: 'mois_dernier', label: 'Mois dernier' },
  { key: 'annee', label: 'Cette année' },
] as const

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <Card className="py-4">
      <CardContent className="px-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-lg font-semibold">{value}</p>
      </CardContent>
    </Card>
  )
}

// Classement CA par technicien — une seule teinte (magnitude, pas identité),
// barre proportionnelle au meilleur du groupe, valeur en clair à côté (pas
// juste la couleur qui porte l'info). Pas de second axe : interventions/
// terminées restent du texte secondaire, jamais une deuxième barre superposée.
function TechRanking({ items }: { items: TechnicienBreakdown[] }) {
  if (items.length === 0) {
    return <EmptyState label="Aucun technicien actif" />
  }
  const max = Math.max(1, ...items.map((t) => t.ca))
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm font-semibold">Performance par technicien</p>
        <div className="flex flex-col gap-3">
          {items.map((t) => (
            <div key={t.technicien_id} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-medium">{t.name || 'Sans nom'}</span>
                <span className="shrink-0 text-sm font-semibold tabular-nums">{eur(t.ca, 2)}</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-500"
                  style={{ width: `${Math.max(2, (t.ca / max) * 100)}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                {t.terminees} terminée{t.terminees > 1 ? 's' : ''} · {t.nb_factures} facture{t.nb_factures > 1 ? 's' : ''} acquittée
                {t.nb_factures > 1 ? 's' : ''}
              </p>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

// Variation en % vs la période précédente — null si la période précédente
// était à zéro (division par zéro évitée, on affiche plutôt "nouveau").
function pctChange(current: number, previous: number): number | null {
  if (previous <= 0) return null
  return ((current - previous) / previous) * 100
}

// Carte "élément de motivation" : compare la période actuelle à la
// précédente plutôt que d'afficher un chiffre brut isolé — un technicien
// voit d'un coup d'œil s'il progresse, pas juste "12 interventions" sans
// repère pour savoir si c'est bien ou pas.
function ComparisonCard({
  label,
  current,
  previous,
  format,
}: {
  label: string
  current: number
  previous: number
  format: (n: number) => string
}) {
  const change = pctChange(current, previous)
  const isNew = previous <= 0 && current > 0
  const up = change !== null && change > 0.5
  const down = change !== null && change < -0.5

  return (
    <Card className="py-4">
      <CardContent className="flex flex-col gap-1 px-4">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-xl font-semibold tabular-nums">{format(current)}</span>
        {isNew ? (
          <span className="flex items-center gap-1 text-xs font-medium text-primary">
            <Sparkles className="size-3" /> Nouveau sur cette période
          </span>
        ) : change !== null ? (
          <span
            className={`flex items-center gap-1 text-xs font-medium ${
              up ? 'text-success' : down ? 'text-destructive' : 'text-muted-foreground'
            }`}
          >
            {up ? <TrendingUp className="size-3" /> : down ? <TrendingDown className="size-3" /> : null}
            {up ? '+' : ''}
            {change.toFixed(0)}% vs période précédente
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </CardContent>
    </Card>
  )
}

// Repère le meilleur jour de la période à partir de la série CA/jour — petit
// coup de projecteur motivant plutôt qu'un simple graphique à interpréter.
function BestDayCallout({ series }: { series: CaPoint[] }) {
  const best = series.reduce<CaPoint | null>((acc, p) => (p.ca > (acc?.ca ?? 0) ? p : acc), null)
  if (!best || best.ca <= 0) return null
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-primary/10 px-4 py-3 text-sm">
      <Flame className="size-5 shrink-0 text-primary" />
      <p>
        Meilleur jour :{' '}
        <span className="font-semibold">{new Date(best.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}</span> avec{' '}
        <span className="font-semibold">{best.ca.toFixed(0)} €</span>
      </p>
    </div>
  )
}

const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`

// Onglet « À acquitter » : les factures émises que le client n'a pas encore payées,
// les plus en retard d'abord — toutes périodes (c'est une liste de choses à relancer).
// Bouton « programmer une relance » à côté d'une ligne : ouvre l'agenda avec l'événement déjà rempli, pour demain.
function RelanceButton({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} aria-label={label} title={label} className="liquid flex w-11 shrink-0 items-center justify-center rounded-2xl border border-border bg-card text-muted-foreground hover:text-foreground">
      <CalendarPlus className="size-5" />
    </Link>
  )
}

function AcquitterTab({ data, showTechnicien }: { data: AcquitterList | null; showTechnicien: boolean }) {
  const { role, can } = useAccess()
  const canPlan = role !== 'secretariat' || can('planning')
  const tomorrow = ymd(addDays(new Date(), 1))
  if (!data) return <Loader className="py-10" />
  if (data.count === 0) return <EmptyState label="Toutes les factures sont acquittées" />
  return (
    <>
      <Card className="border-primary/30 bg-primary/5 py-4">
        <CardContent className="flex flex-col gap-1 px-4">
          <span className="text-xs text-muted-foreground">Reste à encaisser (TTC)</span>
          <span className="text-3xl font-bold tabular-nums">{eur(data.total, 2)}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {plural(data.count, 'facture')} à acquitter
            {data.late_count > 0 && (
              <>
                {' · '}
                <span className="font-medium text-destructive">
                  {eur(data.late_total, 2)} en retard ({data.late_count})
                </span>
              </>
            )}
          </span>
        </CardContent>
      </Card>
      <div className="flex flex-col gap-2">
        {data.items.map((d) => (
          <div key={d.id} className="flex items-stretch gap-2">
          <Link to={`/factures/${d.id}/modifier`} className="min-w-0 flex-1">
            <Card className="h-full py-3">
              <CardContent className="flex items-start justify-between gap-3 px-3 text-sm">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium">
                    {d.number} — {d.client}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Émise le {shortDate(d.issue_date)}
                    {d.due_date && ` · échéance ${shortDate(d.due_date)}`}
                    {showTechnicien && d.technicien && ` · ${d.technicien}`}
                    {d.relance_count > 0 && ` · relancée ${plural(d.relance_count, 'fois', 'fois')}`}
                  </span>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-semibold tabular-nums">{eur(d.amount, 2)}</span>
                  {d.days_late > 0 && <Badge variant="destructive">{d.days_late} j de retard</Badge>}
                </div>
              </CardContent>
            </Card>
          </Link>
          {canPlan && (
            <RelanceButton
              label="Programmer une relance"
              to={agendaLink({ type: 'relance_paiement', titre: `Relancer ${d.number} — ${d.client}`, client: d.client, doc: d.id, jour: tomorrow, heure: '09:00', notes: `Facture ${d.number} de ${eur(d.amount, 2)} à encaisser.` })}
            />
          )}
          </div>
        ))}
      </div>
    </>
  )
}

// Onglet « Devis non signés » : devis envoyés au client qui attendent sa signature
// (les brouillons jamais envoyés n'y sont pas), les plus anciens d'abord.
function DevisNonSignesTab({ data, showTechnicien }: { data: DevisNonSignesList | null; showTechnicien: boolean }) {
  const { role, can } = useAccess()
  const canPlan = role !== 'secretariat' || can('planning')
  const tomorrow = ymd(addDays(new Date(), 1))
  if (!data) return <Loader className="py-10" />
  if (data.count === 0) return <EmptyState label="Aucun devis en attente de signature" />
  return (
    <>
      <Card className="border-primary/30 bg-primary/5 py-4">
        <CardContent className="flex flex-col gap-1 px-4">
          <span className="text-xs text-muted-foreground">En attente de signature (TTC)</span>
          <span className="text-3xl font-bold tabular-nums">{eur(data.total, 2)}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {plural(data.count, 'devis', 'devis')} non signé{data.count > 1 ? 's' : ''}
            {data.expired_count > 0 && (
              <>
                {' · '}
                <span className="font-medium text-destructive">{plural(data.expired_count, 'expiré')}</span>
              </>
            )}
          </span>
        </CardContent>
      </Card>
      <div className="flex flex-col gap-2">
        {data.items.map((d) => (
          <div key={d.id} className="flex items-stretch gap-2">
          <Link to={`/devis/${d.id}/modifier`} className="min-w-0 flex-1">
            <Card className="h-full py-3">
              <CardContent className="flex items-start justify-between gap-3 px-3 text-sm">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium">
                    {d.number} — {d.client}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Envoyé le {shortDate(d.issue_date)}
                    {d.validity_date && ` · valable jusqu'au ${shortDate(d.validity_date)}`}
                    {showTechnicien && d.technicien && ` · ${d.technicien}`}
                    {d.relance_count > 0 && ` · relancé ${plural(d.relance_count, 'fois', 'fois')}`}
                  </span>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-semibold tabular-nums">{eur(d.amount, 2)}</span>
                  {d.expired ? (
                    <Badge variant="destructive">Expiré</Badge>
                  ) : (
                    <Badge variant="amber">{d.days_waiting <= 0 ? "Aujourd'hui" : `depuis ${d.days_waiting} j`}</Badge>
                  )}
                </div>
              </CardContent>
            </Card>
          </Link>
          {canPlan && (
            <RelanceButton
              label="Programmer un rappel"
              to={agendaLink({ type: 'rappel', titre: `Relancer le devis ${d.number} — ${d.client}`, client: d.client, doc: d.id, jour: tomorrow, heure: '09:00', notes: `Devis ${d.number} de ${eur(d.amount, 2)} en attente de signature.` })}
            />
          )}
          </div>
        ))}
      </div>
    </>
  )
}

type Tab = 'stats' | 'a-acquitter' | 'devis'

export default function Statistiques() {
  const { session } = useAuth()
  const access = useAccess()
  // Chiffres de l'entreprise : administrateur, ou compte autorisé. Technicien sans l'option : ses propres chiffres.
  // Secrétariat sans l'autorisation : seulement les deux listes de suivi (factures à acquitter, devis non signés).
  const mode: 'admin' | 'tech' | 'lists' = access.can('stats') ? 'admin' : access.isSecretary ? 'lists' : 'tech'
  // Les listes de suivi portent sur les devis et factures.
  const docs = access.can('documents')
  const isAdmin = mode === 'admin'
  const [params, setParams] = useSearchParams()
  const tabParam = params.get('onglet')
  const tab: Tab = !docs ? 'stats' : tabParam === 'devis' ? 'devis' : tabParam === 'a-acquitter' || mode === 'lists' ? 'a-acquitter' : 'stats'
  const [from, setFrom] = React.useState(startOfMonth())
  const [to, setTo] = React.useState(today())
  const [adminStats, setAdminStats] = React.useState<AdminStats | null>(null)
  const [techStats, setTechStats] = React.useState<TechnicienStats | null>(null)
  const [techSeries, setTechSeries] = React.useState<CaPoint[] | null>(null)
  const [acquitter, setAcquitter] = React.useState<AcquitterList | null>(null)
  const [devisNonSignes, setDevisNonSignes] = React.useState<DevisNonSignesList | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [downloading, setDownloading] = React.useState(false)
  const loaded = React.useRef(false)

  const load = React.useCallback(async () => {
    if (!session) return
    try {
      const [stats, series, toPay, unsigned] = await Promise.all([
        mode === 'lists' ? Promise.resolve(null) : isAdmin ? getAdminStats(session.sessionId, from, to) : getTechnicienStats(session.sessionId, from, to),
        mode === 'tech' ? getTechnicienTimeseries(session.sessionId, from, to) : Promise.resolve(null),
        docs ? getAcquitter(session.sessionId) : Promise.resolve(null),
        docs ? getDevisNonSignes(session.sessionId) : Promise.resolve(null),
      ])
      if (mode === 'admin') setAdminStats(stats as AdminStats)
      else if (mode === 'tech') {
        setTechStats(stats as TechnicienStats)
        setTechSeries(series)
      }
      setAcquitter(toPay)
      setDevisNonSignes(unsigned)
      setError(null)
      loaded.current = true
    } catch (e) {
      // Une actualisation en direct qui échoue ne remplace pas ce qui est affiché par une erreur.
      if (!loaded.current) setError(friendlyError(e, 'Erreur de chargement.'))
    }
  }, [session, mode, isAdmin, docs, from, to])

  React.useEffect(() => {
    load()
  }, [load])

  // Temps réel : chiffres recalculés dès qu'une fiche, un devis ou une facture
  // change, et une fois par minute.
  useLiveEvents(['interventions_changed', 'documents_changed'], load)
  React.useEffect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 60000)
    return () => clearInterval(t)
  }, [load])

  const downloadReleve = async () => {
    if (!session) return
    setDownloading(true)
    try {
      const list = await listReleveInterventions(session.sessionId, from, to)
      const { downloadRelevePdf } = await import('@/lib/pdf')
      downloadRelevePdf(from, to, list)
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
    } finally {
      setDownloading(false)
    }
  }

  const switchTab = (next: Tab) => setParams(next === 'stats' ? {} : { onglet: next }, { replace: true })

  return (
    <Page title={mode === 'lists' ? 'Suivi' : 'Statistiques'}>
      <div className="flex flex-col gap-4">
        <SegmentedControl<Tab>
          value={tab}
          onChange={switchTab}
          options={[
            ...(mode === 'lists' ? [] : [{ value: 'stats' as Tab, label: 'Stats' }]),
            ...(docs
              ? [
                  { value: 'a-acquitter' as Tab, label: acquitter ? `À acquitter · ${acquitter.count}` : 'À acquitter' },
                  { value: 'devis' as Tab, label: devisNonSignes ? `Non signés · ${devisNonSignes.count}` : 'Non signés' },
                ]
              : []),
          ]}
        />

        {error && <p className="text-sm text-destructive">{error}</p>}

        {tab === 'a-acquitter' && <AcquitterTab data={acquitter} showTechnicien={mode !== 'tech'} />}
        {tab === 'devis' && <DevisNonSignesTab data={devisNonSignes} showTechnicien={mode !== 'tech'} />}

        {tab === 'stats' && (
          <>
            <p className="-mt-1 text-xs text-muted-foreground">
              Chiffres d'affaires : factures acquittées uniquement, à la date de leur paiement.
            </p>
            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
              {PRESETS.map((p) => {
                const r = presetRange(p.key)
                const active = r.from === from && r.to === to
                return (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => {
                      setFrom(r.from)
                      setTo(r.to)
                    }}
                    className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                      active ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'
                    }`}
                  >
                    {p.label}
                  </button>
                )
              })}
            </div>
            <div className="grid grid-cols-2 gap-3 lg:max-w-md">
              <div className="flex min-w-0 flex-col gap-1">
                <Label className="text-xs">Du</Label>
                <Input type="date" className="w-full min-w-0" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <Label className="text-xs">Au</Label>
                <Input type="date" className="w-full min-w-0" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
            </div>

            {isAdmin && adminStats && (
              <>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Card className="col-span-2 border-primary/30 bg-primary/5 py-4">
                    <CardContent className="flex flex-col gap-1 px-4">
                      <span className="text-xs text-muted-foreground">Chiffre d'affaires (factures acquittées, TTC)</span>
                      <span className="text-3xl font-bold tabular-nums">{eur(adminStats.ca, 2)}</span>
                    </CardContent>
                  </Card>
                  <StatCard label="Factures acquittées" value={String(adminStats.nb_factures)} />
                  <StatCard label="Panier moyen" value={`${adminStats.panier_moyen.toFixed(2)} €`} />
                  <StatCard label="Interventions" value={String(adminStats.total_interventions)} />
                  <StatCard label="En cours" value={String(adminStats.en_cours)} />
                  <StatCard label="Terminées" value={String(adminStats.terminees)} />
                  <StatCard
                    label="Devis → signés"
                    value={
                      adminStats.taux_conversion === null
                        ? '—'
                        : `${adminStats.devis_signes}/${adminStats.devis_total} (${adminStats.taux_conversion.toFixed(0)}%)`
                    }
                  />
                </div>

                <TechRanking items={adminStats.by_technicien} />
              </>
            )}

            {mode === 'tech' && techStats && (
              <>
                {techStats.total_interventions + techStats.terminees + techStats.nb_factures + techStats.devis_total === 0 ? (
                  <EmptyState label="Aucune activité pour le moment sur cette période" />
                ) : (
                  <>
                    <Card className="border-primary/30 bg-primary/5 py-4">
                      <CardContent className="flex flex-col gap-1 px-4">
                        <span className="text-xs text-muted-foreground">Mon chiffre d'affaires (factures acquittées, TTC)</span>
                        <span className="text-3xl font-bold tabular-nums">{eur(techStats.ca)}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {eur(techStats.ca_ht)} HT · {techStats.nb_factures} facture{techStats.nb_factures > 1 ? 's' : ''}
                          {techStats.ca_prev > 0 &&
                            ` · ${techStats.ca >= techStats.ca_prev ? '+' : ''}${(((techStats.ca - techStats.ca_prev) / techStats.ca_prev) * 100).toFixed(0)} % vs période précédente`}
                        </span>
                      </CardContent>
                    </Card>

                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                      <ComparisonCard
                        label="Factures acquittées"
                        current={techStats.nb_factures}
                        previous={techStats.nb_factures_prev}
                        format={(n) => String(n)}
                      />
                      <ComparisonCard
                        label="Interventions terminées"
                        current={techStats.terminees}
                        previous={techStats.terminees_prev}
                        format={(n) => String(n)}
                      />
                      <ComparisonCard
                        label="Panier moyen"
                        current={techStats.panier_moyen}
                        previous={techStats.panier_moyen_prev}
                        format={(n) => eur(n)}
                      />
                      <ComparisonCard
                        label="Interventions reçues"
                        current={techStats.total_interventions}
                        previous={techStats.total_interventions_prev}
                        format={(n) => String(n)}
                      />
                      <div className="col-span-2 lg:col-span-1">
                        <StatCard
                          label="Devis signés"
                          value={
                            techStats.devis_total === 0
                              ? '—'
                              : `${techStats.devis_signes}/${techStats.devis_total} (${Math.round((techStats.devis_signes / techStats.devis_total) * 100)} %)`
                          }
                        />
                      </div>
                    </div>

                    {techSeries && <BestDayCallout series={techSeries} />}

                    {techSeries && (
                      <Card>
                        <CardContent className="flex flex-col gap-3">
                          <p className="text-sm font-semibold">Chiffre d'affaires sur la période</p>
                          <CaBarChart data={techSeries} />
                        </CardContent>
                      </Card>
                    )}

                    {techStats.by_secteur.length > 0 && (
                      <Card>
                        <CardContent className="flex flex-col gap-3">
                          <p className="text-sm font-semibold">Répartition par type d'intervention</p>
                          <SecteurDonutChart data={techStats.by_secteur} />
                        </CardContent>
                      </Card>
                    )}
                  </>
                )}

                <Button onClick={downloadReleve} disabled={downloading}>
                  {downloading ? 'Génération…' : 'Télécharger le relevé PDF'}
                </Button>
              </>
            )}

            {!error && !(isAdmin ? adminStats : techStats) && <Loader className="py-10" />}
          </>
        )}
      </div>
    </Page>
  )
}

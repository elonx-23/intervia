import { ArrowLeft, FileText, MapPin } from 'lucide-react'
import * as React from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { Loader } from '@/components/Loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { useAuth } from '@/lib/auth'
import { departementTitle } from '@/lib/departements'
import { friendlyError } from '@/lib/errors'
import { STATUS_LABELS } from '@/lib/interventions'
import { INTERVENTION_TONE } from '@/lib/tones'
import { cn, isoLocalDate } from '@/lib/utils'
import {
  getVilleDetail,
  getVillesSummary,
  type CountLabel,
  type VilleDetail,
  type VilleRow,
  type VillesRange,
  type VillesSummary,
} from '@/lib/villes'

const eur = (n: number) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 0 })} €`
const arrLabel = (n: number) => (n === 1 ? '1er' : `${n}e`)
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' })
const fmtMinutes = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`

// Périodes en un clic. « Tout » (par défaut) regroupe toutes les interventions.
const PERIODS = [
  { key: 'tout', label: 'Tout' },
  { key: 'mois', label: 'Ce mois' },
  { key: 'mois_dernier', label: 'Mois dernier' },
  { key: 'annee', label: 'Cette année' },
] as const
type PeriodKey = (typeof PERIODS)[number]['key']

function rangeOf(key: PeriodKey): VillesRange {
  const d = new Date()
  const y = d.getFullYear()
  const m = d.getMonth()
  if (key === 'tout') return null
  if (key === 'mois') return { from: isoLocalDate(new Date(y, m, 1)), to: isoLocalDate(d) }
  if (key === 'mois_dernier') return { from: isoLocalDate(new Date(y, m - 1, 1)), to: isoLocalDate(new Date(y, m, 0)) }
  return { from: isoLocalDate(new Date(y, 0, 1)), to: isoLocalDate(d) }
}

// Sélection : une ville, et pour Paris un arrondissement (null = tout Paris, 'autre' = sans arrondissement).
type Arr = number | 'autre' | null

// Teinte de la bulle proportionnelle à l'activité (carte de chaleur) : 0 = neutre, max = bien marquée.
const heat = (value: number, max: number) => ({
  background: `color-mix(in oklab, var(--primary) ${value > 0 ? 6 + Math.round((value / Math.max(1, max)) * 24) : 0}%, var(--card))`,
})

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
        active ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-secondary',
      )}
    >
      {children}
    </button>
  )
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <Card className="py-4">
      <CardContent className="px-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-lg font-semibold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  )
}

// Classement horizontal : barre proportionnelle au plus fréquent, valeur écrite à côté.
function BarList({ items }: { items: CountLabel[] }) {
  const max = Math.max(1, ...items.map((i) => i.count))
  return (
    <div className="flex flex-col gap-2">
      {items.map((i) => (
        <div key={i.label} className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="min-w-0 truncate">{i.label}</span>
            <span className="shrink-0 font-semibold tabular-nums">{i.count}</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(3, (i.count / max) * 100)}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

// Une ville = une bulle : nombre d'interventions en grand, part de l'activité, terminées, CA payé,
// rapports. Paris, la plus grosse, est plus large et cite ses arrondissements les plus actifs.
function CityBubble({ city, max, onOpen }: { city: VilleRow; max: number; onOpen: () => void }) {
  const isParis = city.key === 'paris'
  const topArr = isParis
    ? [...(city.arrondissements ?? [])]
        .filter((a) => a.arr !== null && a.interventions > 0)
        .sort((a, b) => b.interventions - a.interventions)
        .slice(0, 3)
    : []
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group relative flex flex-col gap-3 overflow-hidden rounded-3xl border border-border/70 p-4 text-left shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
        isParis ? 'col-span-2' : '',
      )}
      style={isParis ? { background: 'color-mix(in oklab, var(--primary) 14%, var(--card))' } : heat(city.interventions, max)}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-2xl bg-primary/15 text-primary">
          <MapPin className="size-[18px]" />
        </span>
        {city.rapports > 0 && (
          <Badge variant="violet" className="gap-1">
            <FileText /> {plural(city.rapports, 'rapport')}
          </Badge>
        )}
      </div>
      <div className="min-w-0">
        <p className="truncate text-base font-semibold tracking-tight">{city.label}</p>
        <p className="flex items-baseline gap-1.5">
          <span className={cn('font-bold tracking-tight tabular-nums', isParis ? 'text-4xl' : 'text-3xl')}>{city.interventions}</span>
          <span className="text-sm text-muted-foreground">intervention{city.interventions > 1 ? 's' : ''}</span>
        </p>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/10">
        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(city.interventions > 0 ? 4 : 0, (city.interventions / Math.max(1, max)) * 100)}%` }} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
        <span>{city.terminees} terminée{city.terminees > 1 ? 's' : ''}</span>
        <span className="font-medium text-foreground">{eur(city.ca)}</span>
      </div>
      {topArr.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Les plus actifs : {topArr.map((a) => `${arrLabel(a.arr as number)} (${a.interventions})`).join(' · ')}
        </p>
      )}
    </button>
  )
}

const PAGE = 30

export default function Villes() {
  const { session } = useAuth()
  const [params, setParams] = useSearchParams()
  const [period, setPeriod] = React.useState<PeriodKey>('tout')
  const [summary, setSummary] = React.useState<VillesSummary | null>(null)
  const [detail, setDetail] = React.useState<VilleDetail | null>(null)
  const [detailKey, setDetailKey] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [shown, setShown] = React.useState(PAGE)
  const loaded = React.useRef(false)

  // La sélection vit dans l'adresse (?ville=paris&arr=11) : « retour » ramène à la liste des villes.
  const cityParam = params.get('ville')
  const arrParam = params.get('arr')
  const arr: Arr = arrParam === 'autre' ? 'autre' : arrParam && Number.isInteger(Number(arrParam)) ? Number(arrParam) : null
  const openCity = (key: string) => setParams({ ville: key })
  const openArr = (a: Arr) => setParams(a === null ? { ville: 'paris' } : { ville: 'paris', arr: String(a) })
  const back = () => setParams({})

  const range = React.useMemo(() => rangeOf(period), [period])
  const cities = summary?.cities ?? []
  const current = cityParam ? (cities.find((c) => c.key === cityParam) ?? null) : null
  const currentKey = current?.key ?? null
  const isParis = currentKey === 'paris'
  const effectiveArr: Arr = isParis ? arr : null
  const maxInterventions = Math.max(1, ...cities.map((c) => c.interventions))
  // Villes regroupées par département, dans l'ordre donné par le serveur (Paris, 95, 94, 93, 92…).
  const departments = React.useMemo(() => {
    const groups: Array<{ dept: string | null; cities: VilleRow[]; interventions: number }> = []
    for (const c of cities) {
      const last = groups[groups.length - 1]
      if (last && last.dept === c.dept) {
        last.cities.push(c)
        last.interventions += c.interventions
      } else groups.push({ dept: c.dept, cities: [c], interventions: c.interventions })
    }
    return groups
  }, [cities])

  const loadSummary = React.useCallback(async () => {
    if (!session) return
    try {
      setSummary(await getVillesSummary(session.sessionId, range))
      setError(null)
      loaded.current = true
    } catch (e) {
      // Une actualisation en direct qui échoue ne remplace pas ce qui est affiché par une erreur.
      if (!loaded.current) setError(friendlyError(e, 'Erreur de chargement.'))
    }
  }, [session, range])

  const selectionKey = `${currentKey}|${effectiveArr}|${period}`
  const loadDetail = React.useCallback(async () => {
    if (!session || !currentKey) return
    try {
      const d = await getVilleDetail(session.sessionId, currentKey, effectiveArr, range)
      setDetail(d)
      setDetailKey(selectionKey)
    } catch (e) {
      if (!detailKey) setError(friendlyError(e, 'Erreur de chargement.'))
    }
    // detailKey volontairement absent : il ne sert qu'à savoir si un détail a déjà été affiché.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, currentKey, effectiveArr, range, selectionKey])

  React.useEffect(() => {
    loadSummary()
  }, [loadSummary])
  React.useEffect(() => {
    loadDetail()
    setShown(PAGE)
  }, [loadDetail])

  // Une fiche, un rapport, une facture change ailleurs : tout se met à jour sans quitter la page.
  const refresh = React.useCallback(() => {
    loadSummary()
    loadDetail()
  }, [loadSummary, loadDetail])
  useLiveEvents(['interventions_changed', 'documents_changed', 'reports_changed'], refresh)

  const stale = detailKey !== selectionKey
  const scopeTitle = !current
    ? ''
    : isParis && effectiveArr !== null
      ? `Paris ${effectiveArr === 'autre' ? '— autres adresses' : `${arrLabel(effectiveArr)} arrondissement`}`
      : current.label
  const parisRow = isParis ? current : null
  const maxArr = Math.max(1, ...(parisRow?.arrondissements ?? []).map((a) => a.interventions))

  return (
    <Page title="Villes">
      <div className="flex flex-col gap-5">
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {PERIODS.map((p) => (
            <Chip key={p.key} active={period === p.key} onClick={() => setPeriod(p.key)}>
              {p.label}
            </Chip>
          ))}
        </div>

        {error && !summary && <p className="text-sm text-destructive">{error}</p>}
        {!summary && !error && <Loader className="py-16" />}

        {summary && cities.length === 0 && <EmptyState label="Aucune intervention ni aucun rapport sur cette période" />}

        {/* ---------- Toutes les villes : une bulle par ville ---------- */}
        {summary && cities.length > 0 && !current && (
          <>
            <p className="text-sm text-muted-foreground tabular-nums">
              {plural(cities.length, 'ville')} · {plural(summary.totals.interventions, 'intervention')} · {eur(summary.totals.ca)} encaissés ·{' '}
              {plural(summary.totals.rapports, 'rapport')}
            </p>
            {/* Rangées par département : Paris (75), puis 95, 94, 93, 92… (d'après le code postal) */}
            <div className="flex flex-col gap-6" aria-label="Villes">
              {departments.map((d) => (
                <section key={d.dept ?? 'inconnu'} className="flex flex-col gap-3" aria-label={departementTitle(d.dept)}>
                  <div className="flex items-center gap-3">
                    <h3 className="text-sm font-semibold tracking-tight whitespace-nowrap">{departementTitle(d.dept)}</h3>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {plural(d.cities.length, 'ville')} · {plural(d.interventions, 'intervention')}
                    </span>
                    <div className="h-px flex-1 bg-border" aria-hidden="true" />
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4">
                    {d.cities.map((c) => (
                      <CityBubble key={c.key} city={c} max={maxInterventions} onOpen={() => openCity(c.key)} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </>
        )}

        {/* ---------- Une ville ---------- */}
        {summary && current && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" size="sm" onClick={back}>
                <ArrowLeft className="size-4" /> Toutes les villes
              </Button>
              <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                <MapPin className="size-4 text-muted-foreground" /> {scopeTitle}
              </h2>
            </div>

            {/* Paris : une bulle par arrondissement, plus foncée quand il y a plus d'activité */}
            {parisRow?.arrondissements && (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-5 lg:grid-cols-7 xl:grid-cols-11" aria-label="Arrondissements de Paris">
                  <button
                    type="button"
                    onClick={() => openArr(null)}
                    aria-pressed={effectiveArr === null}
                    className={cn(
                      'col-span-2 flex flex-col items-center justify-center rounded-2xl border px-2 py-2.5 text-center transition-all hover:-translate-y-0.5 hover:shadow-sm xl:col-span-1',
                      effectiveArr === null ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border/70 bg-card',
                    )}
                  >
                    <span className="text-xs font-semibold">Tout Paris</span>
                    <span className="text-lg font-bold tabular-nums">{parisRow.interventions}</span>
                  </button>
                  {parisRow.arrondissements.map((a) => {
                    const value: Arr = a.arr ?? 'autre'
                    const active = effectiveArr === value
                    return (
                      <button
                        key={String(value)}
                        type="button"
                        onClick={() => openArr(value)}
                        aria-pressed={active}
                        style={active ? undefined : heat(a.interventions, maxArr)}
                        className={cn(
                          'relative flex flex-col items-center justify-center rounded-2xl border px-1 py-2.5 text-center transition-all hover:-translate-y-0.5 hover:shadow-sm',
                          active ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border/60',
                          !active && a.interventions + a.rapports === 0 && 'opacity-50',
                        )}
                      >
                        <span className="text-xs font-semibold">{a.arr === null ? 'Autres' : arrLabel(a.arr)}</span>
                        <span className="text-lg font-bold tabular-nums">{a.interventions}</span>
                        {a.rapports > 0 && (
                          <span className={cn('absolute top-1.5 right-1.5 size-1.5 rounded-full', active ? 'bg-primary-foreground' : 'bg-violet-500')} title={plural(a.rapports, 'rapport')} />
                        )}
                      </button>
                    )
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  Plus la bulle est foncée, plus il y a d'interventions · <span className="mr-0.5 inline-block size-1.5 rounded-full bg-violet-500 align-middle" /> rapports rédigés
                </p>
              </div>
            )}

            <div className={cn('flex flex-col gap-4 transition-opacity', stale && 'opacity-60')}>
              {!detail && <Loader className="py-10" />}

              {detail && (
                <>
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <Figure label="Interventions" value={String(detail.figures.interventions)} />
                    <Figure label="Terminées" value={String(detail.figures.terminees)} />
                    <Figure label="CA acquitté (TTC)" value={eur(detail.figures.ca)} />
                    <Figure label="Rapports" value={String(detail.rapports.count)} />
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    <Card>
                      <CardContent className="flex flex-col gap-4">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <p className="text-sm font-semibold">Rapports</p>
                          {detail.rapports.avg_minutes !== null && (
                            <p className="text-xs text-muted-foreground tabular-nums">
                              Durée moyenne sur place : <span className="font-semibold text-foreground">{fmtMinutes(detail.rapports.avg_minutes)}</span>{' '}
                              ({detail.rapports.measured} mesuré{detail.rapports.measured > 1 ? 's' : ''})
                            </p>
                          )}
                        </div>
                        {detail.rapports.count === 0 ? (
                          <p className="text-sm text-muted-foreground">Aucun rapport rédigé ici sur cette période.</p>
                        ) : (
                          <>
                            {detail.rapports.motifs.length > 0 && (
                              <div className="flex flex-col gap-2">
                                <p className="text-xs font-medium text-muted-foreground">Motifs les plus fréquents</p>
                                <BarList items={detail.rapports.motifs} />
                              </div>
                            )}
                            {detail.rapports.types.length > 0 && (
                              <div className="flex flex-col gap-2">
                                <p className="text-xs font-medium text-muted-foreground">Métiers</p>
                                <BarList items={detail.rapports.types} />
                              </div>
                            )}
                            {detail.rapports.technicians.length > 0 && (
                              <div className="flex flex-col gap-2">
                                <p className="text-xs font-medium text-muted-foreground">Rédigés par</p>
                                <BarList items={detail.rapports.technicians} />
                              </div>
                            )}
                          </>
                        )}
                      </CardContent>
                    </Card>

                    <Card>
                      <CardContent className="flex flex-col gap-4">
                        <p className="text-sm font-semibold">Types d'intervention</p>
                        {detail.by_type.length === 0 ? (
                          <p className="text-sm text-muted-foreground">Aucune intervention ici sur cette période.</p>
                        ) : (
                          <BarList items={detail.by_type} />
                        )}
                        {detail.figures.factures > 0 && (
                          <p className="text-xs text-muted-foreground tabular-nums">
                            {detail.figures.factures} facture{detail.figures.factures > 1 ? 's' : ''} acquittée{detail.figures.factures > 1 ? 's' : ''} · panier moyen{' '}
                            {eur(detail.figures.panier_moyen)}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  </div>

                  <div className="flex flex-col gap-2">
                    <p className="text-sm font-semibold">
                      Interventions <span className="font-normal text-muted-foreground tabular-nums">({detail.interventions_total})</span>
                    </p>
                    {detail.interventions.length === 0 ? (
                      <EmptyState label="Aucune intervention ici sur cette période" />
                    ) : (
                      <>
                        {detail.interventions.slice(0, shown).map((i) => (
                          <Link key={i.id} to={`/interventions/${i.id}`}>
                            <Card className="py-3">
                              <CardContent className="flex items-start justify-between gap-3 px-3 text-sm">
                                <div className="flex min-w-0 flex-col gap-0.5">
                                  <span className="truncate font-medium">
                                    {i.reference} — {i.client}
                                  </span>
                                  <span className="truncate text-xs text-muted-foreground">
                                    {[i.type, i.address, i.technicien].filter(Boolean).join(' · ')}
                                  </span>
                                  <span className="text-xs text-muted-foreground">{shortDate(i.created_at)}</span>
                                </div>
                                <div className="flex shrink-0 flex-col items-end gap-1">
                                  <Badge variant={INTERVENTION_TONE[i.status]}>{STATUS_LABELS[i.status]}</Badge>
                                  {i.amount != null && <span className="text-xs font-semibold tabular-nums">{eur(i.amount)}</span>}
                                </div>
                              </CardContent>
                            </Card>
                          </Link>
                        ))}
                        {shown < detail.interventions.length && (
                          <Button variant="outline" onClick={() => setShown((n) => n + PAGE)}>
                            Afficher {Math.min(PAGE, detail.interventions.length - shown)} de plus
                          </Button>
                        )}
                        {detail.interventions_total > detail.interventions.length && (
                          <p className="text-center text-xs text-muted-foreground">
                            Les {detail.interventions.length} plus récentes sont affichées sur {detail.interventions_total}.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {/* Une adresse ?ville= qui ne correspond à aucune ville (période sans activité…) : retour à la liste. */}
        {summary && cityParam && !current && cities.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Aucune activité à « {cityParam} » sur cette période.{' '}
            <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={back}>
              Voir toutes les villes
            </button>
          </p>
        )}
      </div>
    </Page>
  )
}

import { MapPin } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { Loader } from '@/components/Loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import { STATUS_LABELS } from '@/lib/interventions'
import { INTERVENTION_TONE } from '@/lib/tones'
import { cn, isoLocalDate } from '@/lib/utils'
import {
  getVilleDetail,
  getVillesSummary,
  type CountLabel,
  type VilleDetail,
  type VillesRange,
  type VillesSummary,
} from '@/lib/villes'

const eur = (n: number) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 0 })} €`
const arrLabel = (n: number) => (n === 1 ? '1er' : `${n}e`)
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' })
const fmtMinutes = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`)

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

function Chip({
  active,
  dim,
  onClick,
  children,
}: {
  active: boolean
  dim?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
        active ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-secondary',
        dim && !active && 'opacity-50',
      )}
    >
      {children}
    </button>
  )
}

function Count({ n, active }: { n: number; active: boolean }) {
  return <span className={cn('tabular-nums', active ? 'text-primary-foreground/80' : 'text-muted-foreground/70')}>{n}</span>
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

const PAGE = 30

export default function Villes() {
  const { session } = useAuth()
  const [period, setPeriod] = React.useState<PeriodKey>('tout')
  const [city, setCity] = React.useState<string | null>(null)
  const [arr, setArr] = React.useState<Arr>(null)
  const [summary, setSummary] = React.useState<VillesSummary | null>(null)
  const [detail, setDetail] = React.useState<VilleDetail | null>(null)
  const [detailKey, setDetailKey] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [shown, setShown] = React.useState(PAGE)
  const loaded = React.useRef(false)

  const range = React.useMemo(() => rangeOf(period), [period])

  // Ville affichée : celle choisie, sinon la plus active (si la choisie n'existe plus, la plus active aussi).
  const cities = summary?.cities ?? []
  const current = cities.find((c) => c.key === city) ?? cities[0] ?? null
  const currentKey = current?.key ?? null
  const isParis = currentKey === 'paris'
  const effectiveArr: Arr = isParis ? arr : null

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

  const title = detail && detailKey === selectionKey ? detail.label : current?.label
  const scopeTitle = !current ? '' : isParis && effectiveArr !== null ? `Paris ${effectiveArr === 'autre' ? '— autres adresses' : `${arrLabel(effectiveArr)} arrondissement`}` : (title ?? current.label)
  const stale = detailKey !== selectionKey

  return (
    <Page title="Villes">
      <div className="flex flex-col gap-4">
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

        {summary && current && (
          <>
            {/* Un onglet par ville, les plus actives d'abord */}
            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Villes">
              {cities.map((c) => (
                <Chip
                  key={c.key}
                  active={c.key === currentKey}
                  onClick={() => {
                    setCity(c.key)
                    setArr(null)
                  }}
                >
                  {c.label} <Count n={c.interventions} active={c.key === currentKey} />
                </Chip>
              ))}
            </div>

            {/* Paris : un onglet par arrondissement */}
            {isParis && current.arrondissements && (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Arrondissements de Paris">
                <Chip active={effectiveArr === null} onClick={() => setArr(null)}>
                  Tout Paris <Count n={current.interventions} active={effectiveArr === null} />
                </Chip>
                {current.arrondissements.map((a) => {
                  const value: Arr = a.arr ?? 'autre'
                  const active = effectiveArr === value
                  return (
                    <Chip key={String(value)} active={active} dim={a.interventions + a.rapports === 0} onClick={() => setArr(value)}>
                      {a.arr === null ? 'Autres' : arrLabel(a.arr)} <Count n={a.interventions} active={active} />
                    </Chip>
                  )
                })}
              </div>
            )}

            <div className={cn('flex flex-col gap-4 transition-opacity', stale && 'opacity-60')}>
              <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                <MapPin className="size-4 text-muted-foreground" /> {scopeTitle}
              </h2>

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
      </div>
    </Page>
  )
}

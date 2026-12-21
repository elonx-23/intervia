import * as React from 'react'

import { Loader } from '@/components/Loader'
import { Card, CardContent } from '@/components/ui/card'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import { getCallStats, type CallStats } from '@/lib/telephony'
import { cn } from '@/lib/utils'

type Period = '7' | '30' | '90'

const fmtDuration = (s: number | null) => {
  if (!s) return '—'
  const m = Math.floor(s / 60)
  return m > 0 ? `${m} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`
}
const WEEKDAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim']
const dayText = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="py-4">
      <CardContent className="px-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-xl font-semibold tabular-nums">{value}</p>
        {hint && <p className="text-xs text-muted-foreground tabular-nums">{hint}</p>}
      </CardContent>
    </Card>
  )
}

// Histogramme simple : une barre par valeur, la plus haute mise en avant, valeur lisible au toucher/survol.
function Bars({
  values,
  labels,
  tooltips,
  every = 1,
  overlay,
}: {
  values: number[]
  labels: string[]
  tooltips: string[]
  every?: number
  // Part de chaque barre à marquer plus fort (ex. appels ayant donné une fiche).
  overlay?: number[]
}) {
  const max = Math.max(1, ...values)
  const top = values.indexOf(Math.max(...values))
  return (
    <div>
      <div className="flex h-36 items-end gap-[3px]">
        {values.map((v, i) => (
          <div key={i} className="group relative flex h-full min-w-0 flex-1 items-end" title={tooltips[i]}>
            <div className={cn('w-full rounded-t-md', v > 0 && i === top ? 'bg-primary/45' : 'bg-primary/25')} style={{ height: `${v > 0 ? Math.max(4, (v / max) * 100) : 0}%` }}>
              {overlay && overlay[i] > 0 && (
                <div className="w-full rounded-t-md bg-primary" style={{ height: `${Math.min(100, (overlay[i] / v) * 100)}%` }} />
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex gap-[3px] text-[10px] text-muted-foreground">
        {labels.map((l, i) => (
          <span key={i} className="min-w-0 flex-1 text-center whitespace-nowrap">
            {i % every === 0 ? l : ''}
          </span>
        ))}
      </div>
    </div>
  )
}

// Activité des appels reçus : volume par jour, heures de pointe, jours de la semaine, et la part
// des appels qui ont donné une fiche.
export function CallStatsPanel({ refreshKey }: { refreshKey: number }) {
  const { session } = useAuth()
  const [period, setPeriod] = React.useState<Period>('30')
  const [stats, setStats] = React.useState<CallStats | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const loaded = React.useRef(false)

  const load = React.useCallback(() => {
    if (!session) return
    getCallStats(session.sessionId, Number(period))
      .then((s) => {
        loaded.current = true
        setStats(s)
        setError(null)
      })
      .catch((e) => {
        if (!loaded.current) setError(friendlyError(e, 'Erreur de chargement.'))
      })
  }, [session, period])

  React.useEffect(() => {
    load()
  }, [load, refreshKey])
  useLiveEvents(['call_update'], load)

  const peak = React.useMemo(() => {
    if (!stats || stats.total === 0) return null
    const h = stats.by_hour.indexOf(Math.max(...stats.by_hour))
    const d = stats.by_weekday.indexOf(Math.max(...stats.by_weekday))
    return { hour: h, weekday: WEEKDAYS[d] }
  }, [stats])

  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl<Period>
        className="lg:max-w-sm"
        value={period}
        onChange={setPeriod}
        options={[
          { value: '7', label: '7 jours' },
          { value: '30', label: '30 jours' },
          { value: '90', label: '90 jours' },
        ]}
      />

      {error && !stats && <p className="text-sm text-destructive">{error}</p>}
      {!stats && !error && <Loader className="py-8" />}

      {stats && (
        <div className={cn('flex flex-col gap-4 transition-opacity', stats.days !== Number(period) && 'opacity-60')}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Appels reçus" value={String(stats.total)} hint={`${stats.callers} numéro${stats.callers > 1 ? 's' : ''} différent${stats.callers > 1 ? 's' : ''}`} />
            <Kpi
              label="Fiches créées"
              value={String(stats.with_fiche)}
              hint={stats.conversion === null ? undefined : `${stats.conversion.toFixed(0)} % des appels`}
            />
            <Kpi label="Durée moyenne" value={fmtDuration(stats.avg_duration_seconds)} hint={stats.total_duration_seconds ? `${Math.round(stats.total_duration_seconds / 60)} min au total` : undefined} />
            <Kpi label="À rappeler" value={String(stats.to_callback)} hint={stats.repeat_callers > 0 ? `${stats.repeat_callers} ont rappelé plusieurs fois` : undefined} />
          </div>

          {stats.total === 0 ? (
            <p className="rounded-2xl border border-dashed border-border/70 py-10 text-center text-sm text-muted-foreground">Aucun appel reçu sur cette période.</p>
          ) : (
            <>
              <Card>
                <CardContent className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-semibold">Appels par jour</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="mr-1 inline-block size-2 rounded-sm bg-primary align-middle" /> ayant donné une fiche
                    </p>
                  </div>
                  <Bars
                    values={stats.by_day.map((d) => d.calls)}
                    overlay={stats.by_day.map((d) => d.fiches)}
                    labels={stats.by_day.map((d) => dayText(d.date))}
                    tooltips={stats.by_day.map((d) => `${dayText(d.date)} : ${d.calls} appel${d.calls > 1 ? 's' : ''}, ${d.fiches} fiche${d.fiches > 1 ? 's' : ''}`)}
                    every={stats.days <= 7 ? 1 : stats.days <= 30 ? 5 : 15}
                  />
                </CardContent>
              </Card>

              <div className="grid gap-4 lg:grid-cols-2">
                <Card>
                  <CardContent className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-semibold">Heures de pointe</p>
                      {peak && <p className="text-xs text-muted-foreground">Le plus d'appels vers {peak.hour} h</p>}
                    </div>
                    <Bars
                      values={stats.by_hour}
                      labels={stats.by_hour.map((_, h) => `${h}h`)}
                      tooltips={stats.by_hour.map((n, h) => `${h} h : ${n} appel${n > 1 ? 's' : ''}`)}
                      every={3}
                    />
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-semibold">Jours de la semaine</p>
                      {peak && <p className="text-xs text-muted-foreground">Le plus chargé : {peak.weekday}</p>}
                    </div>
                    <Bars values={stats.by_weekday} labels={WEEKDAYS} tooltips={stats.by_weekday.map((n, d) => `${WEEKDAYS[d]} : ${n} appel${n > 1 ? 's' : ''}`)} />
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

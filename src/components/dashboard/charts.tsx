import * as React from 'react'

import { niceScale, shortDay, longDay } from './format'
import { cn } from '@/lib/utils'

// Courbe lissée qui ne dépasse jamais les points (interpolation monotone) :
// une montée reste une montée, un jour à zéro ne fait pas « rebondir » la ligne
// sous l'axe.
function monotonePath(pts: Array<[number, number]>) {
  const n = pts.length
  if (n === 0) return ''
  if (n === 1) return `M${pts[0][0]},${pts[0][1]}`
  const dx: number[] = []
  const slope: number[] = []
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1][0] - pts[i][0])
    slope.push((pts[i + 1][1] - pts[i][1]) / (dx[i] || 1))
  }
  const m: number[] = [slope[0]]
  for (let i = 1; i < n - 1; i++) m.push(slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2)
  m.push(slope[n - 2])
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i] / slope[i]
    const b = m[i + 1] / slope[i]
    const h = a * a + b * b
    if (h > 9) {
      const t = 3 / Math.sqrt(h)
      m[i] = t * a * slope[i]
      m[i + 1] = t * b * slope[i]
    }
  }
  let d = `M${pts[0][0]},${pts[0][1]}`
  for (let i = 0; i < n - 1; i++) {
    const c = dx[i] / 3
    d += ` C${pts[i][0] + c},${pts[i][1] + m[i] * c} ${pts[i + 1][0] - c},${pts[i + 1][1] - m[i + 1] * c} ${pts[i + 1][0]},${pts[i + 1][1]}`
  }
  return d
}

// ---------- Mini-courbe (dans une carte chiffre) ----------

export function Sparkline({ values, color = 'var(--viz-1)', height = 40, className }: { values: number[]; color?: string; height?: number; className?: string }) {
  const id = React.useId().replace(/:/g, '')
  const w = 120
  const pad = 5
  const max = Math.max(...values, 0)
  const min = Math.min(...values, 0)
  const span = max - min || 1
  const pts: Array<[number, number]> = values.map((v, i) => [pad + (i / Math.max(1, values.length - 1)) * (w - pad * 2), pad + (1 - (v - min) / span) * (height - pad * 2)])
  const line = monotonePath(pts)
  const last = pts[pts.length - 1]
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className={cn('w-full overflow-visible', className)} style={{ height }} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.2" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {pts.length > 1 && <path d={`${line} L${last[0]},${height} L${pts[0][0]},${height} Z`} fill={`url(#${id})`} />}
      <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

// ---------- Grande courbe interactive ----------

export interface SeriesPoint {
  date: string
  value: number
}

export function AreaChart({
  data,
  prev,
  format,
  axisFormat,
  label,
  previousLabel,
  height = 300,
  color = 'var(--viz-1)',
  live = false,
}: {
  data: SeriesPoint[]
  prev?: SeriesPoint[]
  format: (n: number) => string
  axisFormat: (n: number) => string
  label: string
  previousLabel: string
  height?: number
  color?: string
  // Anneau pulsé sur le dernier point : les données se mettent à jour en direct.
  live?: boolean
}) {
  const id = React.useId().replace(/:/g, '')
  const box = React.useRef<HTMLDivElement>(null)
  const [width, setWidth] = React.useState(720)
  const [hover, setHover] = React.useState<number | null>(null)

  React.useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const m = { top: 14, right: 18, bottom: 30, left: 54 }
  const plotW = width - m.left - m.right
  const plotH = height - m.top - m.bottom
  const n = data.length
  const maxValue = Math.max(0, ...data.map((d) => d.value), ...(prev ?? []).map((d) => d.value))
  const scale = niceScale(maxValue)
  const x = (i: number) => m.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW)
  const y = (v: number) => m.top + plotH - (v / scale.max) * plotH

  const pts: Array<[number, number]> = data.map((d, i) => [x(i), y(d.value)])
  const line = monotonePath(pts)
  const prevPts: Array<[number, number]> = (prev ?? []).slice(0, n).map((d, i) => [x(i), y(d.value)])
  const prevLine = monotonePath(prevPts)
  const baseY = m.top + plotH
  const ticks = Array.from({ length: 5 }, (_, i) => i * scale.step)
  const xTickCount = Math.min(n, width > 700 ? 8 : 5)
  const xTicks = n <= 1 ? [0] : Array.from({ length: xTickCount }, (_, i) => Math.round((i / (xTickCount - 1)) * (n - 1)))

  const move = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect()
    if (!rect || n === 0) return
    const rel = (clientX - rect.left - m.left) / plotW
    setHover(Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1)))))
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') setHover((h) => Math.min(n - 1, (h ?? -1) + 1))
    else if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? n) - 1))
    else if (e.key === 'Escape') setHover(null)
    else return
    e.preventDefault()
  }

  const active = hover ?? null
  const tipLeft = active === null ? 0 : Math.min(Math.max(x(active), 90), width - 90)

  return (
    <div ref={box} className="relative w-full select-none" style={{ height }}>
      <svg
        width={width}
        height={height}
        className="block outline-none"
        role="img"
        tabIndex={0}
        aria-label={`${label} : courbe de ${n} points. Flèches gauche et droite pour lire chaque valeur.`}
        onPointerMove={(e) => move(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity="0.22" />
            <stop offset="1" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Grille : filets pleins, discrets */}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={m.left} x2={width - m.right} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" />
            <text x={m.left - 10} y={y(t)} textAnchor="end" dominantBaseline="middle" className="fill-muted-foreground text-[11px]">
              {axisFormat(t)}
            </text>
          </g>
        ))}
        {xTicks.map((i) => (
          <text key={i} x={x(i)} y={height - 8} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} className="fill-muted-foreground text-[11px]">
            {data[i] ? shortDay(data[i].date) : ''}
          </text>
        ))}

        {/* Période précédente : ligne discrète, en retrait */}
        {prevPts.length > 1 && <path d={prevLine} fill="none" stroke="var(--muted-foreground)" strokeOpacity="0.55" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />}

        {/* Période en cours */}
        {pts.length > 1 && <path d={`${line} L${pts[n - 1][0]},${baseY} L${pts[0][0]},${baseY} Z`} fill={`url(#${id})`} />}
        <path d={line} fill="none" stroke={color} strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />

        {/* Repère au survol */}
        {active !== null && (
          <g>
            <line x1={x(active)} x2={x(active)} y1={m.top} y2={baseY} stroke="var(--muted-foreground)" strokeOpacity="0.5" strokeWidth="1" />
            {prev?.[active] && <circle cx={x(active)} cy={y(prev[active].value)} r="4" fill="var(--muted-foreground)" stroke="var(--card)" strokeWidth="2" />}
            <circle cx={x(active)} cy={y(data[active].value)} r="5" fill={color} stroke="var(--card)" strokeWidth="2" />
          </g>
        )}

        {/* Dernier point : en direct */}
        {n > 0 && active === null && (
          <g>
            {live && <circle cx={pts[n - 1][0]} cy={pts[n - 1][1]} r="5" fill={color} className="viz-pulse" />}
            <circle cx={pts[n - 1][0]} cy={pts[n - 1][1]} r="4.5" fill={color} stroke="var(--card)" strokeWidth="2" />
          </g>
        )}
      </svg>

      {active !== null && data[active] && (
        <div
          className="pointer-events-none absolute z-10 w-44 -translate-x-1/2 rounded-xl border border-border bg-popover px-3 py-2.5 shadow-lg"
          style={{ left: tipLeft, top: Math.max(0, Math.min(y(data[active].value) - 96, baseY - 104)) }}
        >
          <p className="text-xs text-muted-foreground capitalize">{longDay(data[active].date)}</p>
          <p className="mt-1 flex items-center gap-2 text-base font-semibold">
            <span className="h-0.5 w-3 rounded-full" style={{ background: color }} aria-hidden="true" />
            {format(data[active].value)}
          </p>
          {prev?.[active] && (
            <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="h-0.5 w-3 rounded-full bg-muted-foreground/60" aria-hidden="true" />
              {format(prev[active].value)} · {previousLabel}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// ---------- Barre segmentée (un tout réparti en parts) ----------

export interface Segment {
  key: string
  label: string
  value: number
  color: string
  // Précision sous le libellé (ex. « 12 interventions »).
  detail?: string
}

export function SegmentedBar({ segments, format }: { segments: Segment[]; format: (n: number) => string }) {
  const total = segments.reduce((s, x) => s + x.value, 0)
  const [hover, setHover] = React.useState<string | null>(null)
  if (total <= 0) return <p className="text-sm text-muted-foreground">Aucune donnée sur cette période.</p>
  return (
    <div className="flex flex-col gap-4">
      <div className="flex h-7 gap-[2px]" role="img" aria-label={segments.map((s) => `${s.label} ${Math.round((s.value / total) * 100)} %`).join(', ')}>
        {segments
          .filter((s) => s.value > 0)
          .map((s) => {
            const share = (s.value / total) * 100
            return (
              <div
                key={s.key}
                onPointerEnter={() => setHover(s.key)}
                onPointerLeave={() => setHover(null)}
                className={cn('flex min-w-1 items-center overflow-hidden rounded-[4px] pl-2 text-[11px] font-semibold text-white transition-opacity', hover && hover !== s.key && 'opacity-45')}
                style={{ width: `${share}%`, background: s.color }}
                title={`${s.label} : ${format(s.value)} (${share.toFixed(0)} %)`}
              >
                {share >= 14 ? `${share.toFixed(0)} %` : ''}
              </div>
            )
          })}
      </div>
      <ul className="flex flex-col gap-2">
        {segments.map((s) => (
          <li key={s.key} className={cn('flex items-center justify-between gap-3 text-sm transition-opacity', hover && hover !== s.key && 'opacity-50')} onPointerEnter={() => setHover(s.key)} onPointerLeave={() => setHover(null)}>
            <span className="flex min-w-0 items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} aria-hidden="true" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{s.label}</span>
                {s.detail && <span className="truncate text-xs text-muted-foreground">{s.detail}</span>}
              </span>
            </span>
            <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
              <span className="font-medium">{format(s.value)}</span>
              <span className="w-10 text-right text-xs text-muted-foreground">{((s.value / total) * 100).toFixed(0)} %</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ---------- Tableau (équivalent texte d'un graphique) ----------

export function DataTable({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="max-h-[300px] overflow-auto rounded-xl border border-border">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground">
          <tr>
            {head.map((h, i) => (
              <th key={h} className={cn('px-3 py-2 font-medium', i > 0 && 'text-right')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r[0]} className="border-t border-border/60">
              {r.map((c, i) => (
                <td key={i} className={cn('px-3 py-1.5 tabular-nums', i > 0 && 'text-right')}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

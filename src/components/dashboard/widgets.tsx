import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import type { ComponentType, ReactNode } from 'react'
import * as React from 'react'

import { Sparkline } from './charts'
import { deltaOf, relativeTime, type Delta } from './format'
import { useCountUp } from './useCountUp'
import { cn } from '@/lib/utils'

// Carte de base du tableau de bord : fond de carte, filet fin, ombre douce.
export function Panel({
  title,
  action,
  children,
  className,
}: {
  title?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('flex min-w-0 flex-col rounded-2xl border border-border bg-card p-5 shadow-[var(--surface-shadow)]', className)}>
      {(title || action) && (
        <header className="mb-4 flex items-center justify-between gap-3">
          {title && <h3 className="text-sm font-semibold tracking-tight">{title}</h3>}
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

// Écart avec la période précédente : flèche + signe + valeur (jamais la couleur seule).
export function DeltaBadge({ delta, goodWhenUp = true, className }: { delta: Delta; goodWhenUp?: boolean; className?: string }) {
  const base = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium'
  if (delta.kind === 'none') return <span className={cn(base, 'bg-secondary text-muted-foreground', className)}>—</span>
  if (delta.kind === 'new') return <span className={cn(base, 'bg-primary/10 text-primary', className)}>Nouveau</span>
  if (delta.kind === 'flat') {
    return (
      <span className={cn(base, 'bg-secondary text-muted-foreground', className)}>
        <Minus className="size-3" /> Stable
      </span>
    )
  }
  const good = (delta.kind === 'up') === goodWhenUp
  const Icon = delta.kind === 'up' ? ArrowUpRight : ArrowDownRight
  const pct = Math.abs(delta.pct)
  return (
    <span className={cn(base, good ? 'bg-success/12 text-success' : 'bg-destructive/12 text-destructive', className)}>
      <Icon className="size-3" />
      {delta.kind === 'up' ? '+' : '−'}
      {(pct < 10 ? pct.toFixed(1) : pct.toFixed(0)).replace('.', ',')} %
    </span>
  )
}

// Nombre qui glisse vers sa nouvelle valeur.
export function AnimatedNumber({ value, format }: { value: number; format: (n: number) => string }) {
  const v = useCountUp(value)
  return <>{format(v)}</>
}

// Carte chiffre-clé : valeur, écart, mini-courbe. Sert aussi de sélecteur de
// la grande courbe (on clique sur l'indicateur à afficher).
export function KpiCard({
  label,
  icon: Icon,
  tone,
  value,
  format,
  current,
  previous,
  spark,
  selected,
  onSelect,
  hint,
}: {
  label: string
  icon: ComponentType<{ className?: string }>
  tone: string
  value: number
  format: (n: number) => string
  current: number
  previous: number
  spark: number[]
  selected: boolean
  onSelect: () => void
  hint?: string
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'group flex min-w-0 flex-col gap-1 rounded-2xl border bg-card p-4 text-left shadow-[var(--surface-shadow)] transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        selected ? 'border-primary/50 ring-1 ring-primary/30' : 'border-border hover:border-primary/30',
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-medium text-muted-foreground">{label}</span>
        <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', tone)}>
          <Icon className="size-4" />
        </span>
      </span>
      <span className="mt-1 text-[28px] leading-none font-semibold tracking-tight">
        <AnimatedNumber value={value} format={format} />
      </span>
      <span className="mt-1 flex items-center gap-2">
        <DeltaBadge delta={deltaOf(current, previous)} />
        {hint && <span className="truncate text-xs text-muted-foreground">{hint}</span>}
      </span>
      <Sparkline values={spark} height={36} className={cn('mt-2 transition-opacity', selected ? 'opacity-100' : 'opacity-60 group-hover:opacity-100')} />
    </button>
  )
}

// « En direct » : point qui pulse + « mis à jour il y a 12 s ».
export function LiveBadge({ updatedAt, now, busy }: { updatedAt: number | null; now: number; busy: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs whitespace-nowrap text-muted-foreground">
      <span className="relative flex size-2">
        <span className="viz-ping absolute inline-flex size-full rounded-full bg-success" />
        <span className="relative inline-flex size-2 rounded-full bg-success" />
      </span>
      <span className="font-medium text-foreground">En direct</span>
      <span aria-live="off" className="hidden 2xl:inline">{busy ? 'actualisation…' : updatedAt ? `mis à jour ${relativeTime(new Date(updatedAt).toISOString(), now)}` : ''}</span>
    </span>
  )
}

// Ligne de classement : initiales, nom, valeur, barre fine.
export function RankRow({ name, value, detail, share }: { name: string; value: string; detail: string; share: number }) {
  const initials = name
    .split(/\s+/)
    .map((p) => p.charAt(0))
    .slice(0, 2)
    .join('')
    .toUpperCase()
  return (
    <li className="flex items-center gap-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground">{initials}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate text-sm font-medium">{name}</span>
          <span className="shrink-0 text-sm font-semibold tabular-nums">{value}</span>
        </span>
        <span className="h-1.5 w-full overflow-hidden rounded-full bg-primary/10">
          <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${Math.max(2, share)}%`, background: 'var(--viz-1)' }} />
        </span>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </span>
    </li>
  )
}

// Petite pastille « nouveau » qui s'éteint seule (une ligne qui vient d'arriver).
export function FreshRow({ fresh, children, className }: { fresh: boolean; children: ReactNode; className?: string }) {
  return <div className={cn(fresh && 'viz-flash', className)}>{children}</div>
}

// `ids` = null tant que la liste n'est pas chargée : le premier chargement n'allume rien.
export const useFreshIds = (ids: string[] | null) => {
  const seen = React.useRef<Set<string> | null>(null)
  const [fresh, setFresh] = React.useState<Set<string>>(new Set())
  React.useEffect(() => {
    if (ids === null) return
    if (seen.current === null) {
      seen.current = new Set(ids)
      return
    }
    const added = ids.filter((id) => !seen.current!.has(id))
    for (const id of ids) seen.current.add(id)
    if (added.length === 0) return
    setFresh(new Set(added))
    const t = setTimeout(() => setFresh(new Set()), 3500)
    return () => clearTimeout(t)
  }, [ids?.join('|')]) // eslint-disable-line react-hooks/exhaustive-deps
  return fresh
}

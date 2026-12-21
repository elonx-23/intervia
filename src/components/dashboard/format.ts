import type { DayPoint } from '@/lib/dashboard'

const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
const EUR_CENTS = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 })
const NUMBER = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })

export const euro = (n: number) => EUR.format(Math.round(n))
export const euroCents = (n: number) => EUR_CENTS.format(n)
export const integer = (n: number) => NUMBER.format(n)

// Valeur d'un axe : 0 · 500 · 1 k€ · 12 k€ — une seule écriture sur tout l'axe.
export function compactEuro(n: number) {
  if (Math.abs(n) >= 1_000_000) return `${NUMBER.format(n / 1_000_000)} M€`
  if (Math.abs(n) >= 10_000) return `${Math.round(n / 1000)} k€`
  if (Math.abs(n) >= 1000) return `${NUMBER.format(Math.round(n / 100) / 10)} k€`
  return `${Math.round(n)} €`
}

// Un point de courbe est un jour (« 2026-12-21 ») ou, pour une période d'un seul jour, une heure (« 2026-12-21T14 »).
const isHour = (iso: string) => iso.length > 10
const hourOf = (iso: string) => `${Number(iso.slice(11, 13))} h`
export const shortDay = (iso: string) => (isHour(iso) ? hourOf(iso) : new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }))
export const longDay = (iso: string) =>
  isHour(iso)
    ? `${Number(iso.slice(11, 13))} h – ${Number(iso.slice(11, 13)) + 1} h`
    : new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })

// Écart entre la période et la précédente. « new » = rien avant, quelque chose maintenant.
export type Delta = { kind: 'up' | 'down' | 'flat' | 'new' | 'none'; pct: number }

export function deltaOf(current: number, previous: number): Delta {
  if (previous === 0 && current === 0) return { kind: 'none', pct: 0 }
  if (previous === 0) return { kind: 'new', pct: 0 }
  const pct = ((current - previous) / previous) * 100
  if (Math.abs(pct) < 0.5) return { kind: 'flat', pct: 0 }
  return { kind: pct > 0 ? 'up' : 'down', pct }
}

// Graduation « ronde » d'un axe : 4 intervalles, bornes en 1 · 2 · 2,5 · 5 · 10.
export function niceScale(max: number, intervals = 4) {
  if (max <= 0) return { max: intervals, step: 1 }
  const rough = max / intervals
  const pow = 10 ** Math.floor(Math.log10(rough))
  const frac = rough / pow
  const step = (frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10) * pow
  return { max: step * intervals, step }
}

// Regroupe par blocs de `size` jours (somme) — pour qu'une courbe de 12 mois
// reste lisible (par semaine) au lieu de 365 points.
export function bucketDays(points: DayPoint[], size: number): DayPoint[] {
  if (size <= 1) return points
  const out: DayPoint[] = []
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size)
    out.push(
      chunk.reduce(
        (acc, p) => ({
          date: acc.date,
          ca: acc.ca + p.ca,
          interventions: acc.interventions + p.interventions,
          terminees: acc.terminees + p.terminees,
          devis: acc.devis + p.devis,
          signes: acc.signes + p.signes,
        }),
        { ...chunk[0], ca: 0, interventions: 0, terminees: 0, devis: 0, signes: 0 },
      ),
    )
  }
  return out
}

// « il y a 3 min » — relatif à `now` (instant courant fourni pour rester pur au rendu).
export function relativeTime(iso: string, now: number) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 10) return "à l'instant"
  if (s < 60) return `il y a ${s} s`
  const m = Math.round(s / 60)
  if (m < 60) return `il y a ${m} min`
  const h = Math.round(m / 60)
  if (h < 24) return `il y a ${h} h`
  const d = Math.round(h / 24)
  return d === 1 ? 'hier' : `il y a ${d} j`
}

// Métier → teinte fixe (la couleur suit le métier, jamais son classement).
const TRADES = [
  { match: /serrur/i, name: 'Serrurerie', slot: 1 },
  { match: /plomb/i, name: 'Plomberie', slot: 2 },
  { match: /[ée]lec/i, name: 'Électricité', slot: 3 },
  { match: /chauff/i, name: 'Chauffage', slot: 4 },
  { match: /vitr/i, name: 'Vitrerie', slot: 5 },
]

export function tradeOf(type: string) {
  const t = TRADES.find((x) => x.match.test(type))
  return t ? { name: t.name, color: `var(--viz-${t.slot})` } : { name: type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Autre', color: 'var(--viz-other)' }
}

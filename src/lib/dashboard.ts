import { apiFetch } from '@/lib/api'

// Une journée de la série : chaque indicateur de ce jour-là.
export interface DayPoint {
  date: string
  ca: number
  interventions: number
  terminees: number
  devis: number
  signes: number
}

// Les chiffres d'une période (mêmes règles que les statistiques admin).
export interface PeriodFigures {
  ca: number
  interventions: number
  terminees: number
  nb_factures: number
  panier_moyen: number
  devis_total: number
  // Signés dans la période (au jour de la signature).
  devis_signes: number
  // Parmi les devis présentés dans la période : combien sont signés (base du taux).
  devis_conclus: number
  taux_conversion: number | null
}

export interface UnpaidInvoice {
  id: string
  number: string
  client: string
  amount: number
  issue_date: string
  due_date: string | null
  days_late: number
}

export interface TechnicianRow {
  technicien_id: string
  name: string
  ca: number
  total_interventions: number
  terminees: number
}

export interface SectorRow {
  type: string
  total: number
  ca: number
}

export interface AdminOverview {
  range: { from: string; to: string }
  previous_range: { from: string; to: string }
  generated_at: string
  current: PeriodFigures
  previous: PeriodFigures
  series: DayPoint[]
  series_prev: DayPoint[]
  en_cours: number
  factures_impayees: number
  ca_impaye: number
  unpaid_list: UnpaidInvoice[]
  by_status: Record<string, number>
  by_technicien: TechnicianRow[]
  by_secteur: SectorRow[]
  calls: { total: number; with_intervention: number; last_at: string | null }
}

export async function getAdminOverview(sessionId: string, from: string, to: string) {
  return apiFetch<AdminOverview>(`/api/stats/admin/overview?from=${from}&to=${to}`, { sessionId })
}

// Jour local « AAAA-MM-JJ » (jamais toISOString, qui décale d'un jour la nuit).
export function isoDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export type PeriodKey = 'auj' | 'hier' | '7j' | '30j' | '90j' | '12m' | 'perso'

export interface PeriodInfo {
  key: PeriodKey
  label: string
  days: number
  previousLabel: string
  compareTo: string
}

export const PERIODS: PeriodInfo[] = [
  { key: 'auj', label: "Aujourd'hui", days: 1, previousLabel: 'hier', compareTo: 'à hier' },
  { key: 'hier', label: 'Hier', days: 1, previousLabel: 'avant-hier', compareTo: 'à avant-hier' },
  { key: '7j', label: '7 jours', days: 7, previousLabel: 'les 7 jours précédents', compareTo: 'aux 7 jours précédents' },
  { key: '30j', label: '30 jours', days: 30, previousLabel: 'les 30 jours précédents', compareTo: 'aux 30 jours précédents' },
  { key: '90j', label: '90 jours', days: 90, previousLabel: 'les 90 jours précédents', compareTo: 'aux 90 jours précédents' },
  { key: '12m', label: '12 mois', days: 365, previousLabel: "l'année précédente", compareTo: "à l'année précédente" },
  { key: 'perso', label: 'Personnalisée', days: 0, previousLabel: 'la période précédente', compareTo: 'à la période précédente' },
]

export interface DateRange {
  from: string
  to: string
}

// Nombre de jours d'une période (bornes incluses).
export function spanDays(range: DateRange) {
  const ms = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
  return Math.round((ms(range.to) - ms(range.from)) / 86400000) + 1
}

// Du premier au dernier jour de la période, aujourd'hui inclus. « Aujourd'hui » et « Hier » sont un seul
// jour ; « Personnalisée » prend les dates choisies.
export function rangeFor(period: PeriodKey, custom?: DateRange): DateRange {
  const to = new Date()
  if (period === 'auj') return { from: isoDay(to), to: isoDay(to) }
  if (period === 'hier') {
    const y = new Date()
    y.setDate(y.getDate() - 1)
    return { from: isoDay(y), to: isoDay(y) }
  }
  if (period === 'perso' && custom) return custom
  const days = PERIODS.find((p) => p.key === period)?.days || 30
  const from = new Date()
  from.setDate(from.getDate() - (days - 1))
  return { from: isoDay(from), to: isoDay(to) }
}

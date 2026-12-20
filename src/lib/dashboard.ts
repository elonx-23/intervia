import { apiFetch } from '@/lib/api'

// Une journée de la série : chaque indicateur de ce jour-là.
export interface DayPoint {
  date: string
  ca: number
  encaisse: number
  interventions: number
  terminees: number
  devis: number
  signes: number
}

// Les chiffres d'une période (mêmes règles que les statistiques admin).
export interface PeriodFigures {
  ca: number
  encaisse: number
  interventions: number
  terminees: number
  nb_factures: number
  panier_moyen: number
  devis_total: number
  devis_signes: number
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

export type PeriodKey = '7j' | '30j' | '90j' | '12m'

export const PERIODS: Array<{ key: PeriodKey; label: string; days: number; previousLabel: string; compareTo: string }> = [
  { key: '7j', label: '7 jours', days: 7, previousLabel: 'les 7 jours précédents', compareTo: 'aux 7 jours précédents' },
  { key: '30j', label: '30 jours', days: 30, previousLabel: 'les 30 jours précédents', compareTo: 'aux 30 jours précédents' },
  { key: '90j', label: '90 jours', days: 90, previousLabel: 'les 90 jours précédents', compareTo: 'aux 90 jours précédents' },
  { key: '12m', label: '12 mois', days: 365, previousLabel: "l'année précédente", compareTo: "à l'année précédente" },
]

// Du premier au dernier jour de la période, aujourd'hui inclus.
export function rangeFor(period: PeriodKey) {
  const days = PERIODS.find((p) => p.key === period)?.days ?? 30
  const to = new Date()
  const from = new Date()
  from.setDate(from.getDate() - (days - 1))
  return { from: isoDay(from), to: isoDay(to) }
}

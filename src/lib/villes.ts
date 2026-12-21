import { apiFetch } from '@/lib/api'
import type { InterventionStatus } from '@/lib/interventions'

// Interventions et rapports regroupés par ville ; Paris est découpé par arrondissement
// (code postal 75001 → 1er … 75020 → 20e). Réservé à l'admin.

export interface VilleFigures {
  interventions: number
  terminees: number
  // Factures acquittées (TTC) de ce lieu.
  ca: number
  rapports: number
}

export interface ArrondissementRow extends VilleFigures {
  // null = Paris, mais sans arrondissement reconnaissable (code postal absent ou hors Paris).
  arr: number | null
}

export interface VilleRow extends VilleFigures {
  key: string
  label: string
  // Département de la ville d'après son code postal (« 94 »), null si inconnu.
  dept: string | null
  // Seulement pour Paris : les 20 arrondissements (+ « autres » s'il y en a).
  arrondissements?: ArrondissementRow[]
}

export interface VillesSummary {
  range: { from: string; to: string } | null
  totals: VilleFigures
  cities: VilleRow[]
}

export interface CountLabel {
  label: string
  count: number
}

export interface VilleIntervention {
  id: string
  reference: string
  client: string
  type: string
  status: InterventionStatus
  address: string
  created_at: string
  amount: number | null
  technicien: string | null
}

export interface VilleDetail {
  label: string
  arr: number | null
  figures: { interventions: number; terminees: number; ca: number; factures: number; panier_moyen: number }
  by_type: CountLabel[]
  rapports: {
    count: number
    // Durée moyenne d'intervention (arrivée → fin) sur les rapports qui ont les deux horaires.
    avg_minutes: number | null
    measured: number
    motifs: CountLabel[]
    types: CountLabel[]
    technicians: CountLabel[]
  }
  interventions_total: number
  interventions: VilleIntervention[]
}

export type VillesRange = { from: string; to: string } | null

const rangeQuery = (range: VillesRange) => (range ? `&from=${range.from}&to=${range.to}` : '')

export function getVillesSummary(sessionId: string, range: VillesRange) {
  return apiFetch<VillesSummary>(`/api/stats/villes?${rangeQuery(range).slice(1)}`, { sessionId })
}

// arr : numéro d'arrondissement, 'autre' (Paris sans arrondissement connu) ou null (toute la ville).
export function getVilleDetail(sessionId: string, city: string, arr: number | 'autre' | null, range: VillesRange) {
  const arrPart = arr === null ? '' : `&arr=${arr}`
  return apiFetch<VilleDetail>(`/api/stats/villes/detail?city=${encodeURIComponent(city)}${arrPart}${rangeQuery(range)}`, { sessionId })
}

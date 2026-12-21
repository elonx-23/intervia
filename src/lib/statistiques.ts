import { apiFetch } from '@/lib/api'
import type { Intervention } from '@/lib/interventions'

// Chiffres d'un technicien sur une période : son « CA » est le total TTC de
// ses factures acquittées, au jour du paiement (celles de ses fiches, ou faites
// par lui sans fiche).
export interface TechnicienFigures {
  total_interventions: number
  terminees: number
  ca: number
  ca_ht: number
  nb_factures: number
  panier_moyen: number
  devis_total: number
  devis_signes: number
}

export interface TechnicienBreakdown extends TechnicienFigures {
  technicien_id: string
  name: string
}

export interface SecteurBreakdown {
  type: string
  total: number
  ca: number
}

export interface AdminStats {
  total_interventions: number
  // CA = total TTC des factures acquittées dans la période (au jour du paiement).
  ca: number
  nb_factures: number
  en_cours: number
  terminees: number
  factures_impayees: number
  ca_impaye: number
  panier_moyen: number
  devis_total: number
  devis_signes: number
  taux_conversion: number | null
  by_technicien: TechnicienBreakdown[]
  by_secteur: SecteurBreakdown[]
}

export interface TechnicienStats extends TechnicienFigures {
  total_interventions_prev: number
  terminees_prev: number
  ca_prev: number
  nb_factures_prev: number
  panier_moyen_prev: number
  by_secteur: SecteurBreakdown[]
}

export interface CaPoint {
  date: string
  ca: number
}

export async function getAdminStats(sessionId: string, from: string, to: string) {
  return apiFetch<AdminStats>(`/api/stats/admin?from=${from}&to=${to}`, { sessionId })
}

export async function getAdminTimeseries(sessionId: string, from: string, to: string) {
  return apiFetch<CaPoint[]>(`/api/stats/admin/timeseries?from=${from}&to=${to}`, { sessionId })
}

export async function getTechnicienStats(sessionId: string, from: string, to: string) {
  return apiFetch<TechnicienStats>(`/api/stats/technicien?from=${from}&to=${to}`, { sessionId })
}

export async function getTechnicienTimeseries(sessionId: string, from: string, to: string) {
  return apiFetch<CaPoint[]>(`/api/stats/technicien/timeseries?from=${from}&to=${to}`, { sessionId })
}

// Onglet « À acquitter » : factures émises pas encore payées (état actuel, toutes
// périodes), les plus en retard d'abord. L'admin voit toute l'équipe, un technicien les siennes.
export interface AcquitterItem {
  id: string
  number: string
  client: string
  amount: number
  issue_date: string
  due_date: string | null
  days_late: number
  relance_count: number
  technicien: string | null
}

export interface AcquitterList {
  count: number
  total: number
  late_count: number
  late_total: number
  items: AcquitterItem[]
}

export async function getAcquitter(sessionId: string) {
  return apiFetch<AcquitterList>('/api/stats/a-acquitter', { sessionId })
}

// Onglet « Devis non signés » : devis envoyés (ou expirés) que le client n'a pas signés.
export interface DevisNonSigneItem {
  id: string
  number: string
  client: string
  amount: number
  issue_date: string
  validity_date: string | null
  expired: boolean
  days_waiting: number
  relance_count: number
  technicien: string | null
}

export interface DevisNonSignesList {
  count: number
  total: number
  expired_count: number
  items: DevisNonSigneItem[]
}

export async function getDevisNonSignes(sessionId: string) {
  return apiFetch<DevisNonSignesList>('/api/stats/devis-non-signes', { sessionId })
}

// Une ligne du relevé : une fiche (ou une facture sans fiche) et ce qui a été réellement encaissé dessus.
export type ReleveLine = Pick<Intervention, 'id' | 'reference' | 'client_first_name' | 'client_last_name' | 'intervention_type' | 'status'> & { paid_ttc: number | null }

export async function listReleveInterventions(sessionId: string, from: string, to: string) {
  return apiFetch<ReleveLine[]>(`/api/stats/releve?from=${from}&to=${to}`, { sessionId })
}

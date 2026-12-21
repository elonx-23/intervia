import type { CompanySettings } from '@/lib/settings'
import { apiFetch, apiUpload } from '@/lib/api'

export type DocumentKind = 'devis' | 'facture'
export type DevisStatus = 'brouillon' | 'envoye' | 'signe' | 'expire'
export type FactureStatus = 'emise' | 'payee'

export const DEVIS_STATUS_LABELS: Record<DevisStatus, string> = {
  brouillon: 'Brouillon',
  envoye: 'Envoyé',
  signe: 'Signé',
  expire: 'Expiré',
}

export const FACTURE_STATUS_LABELS: Record<FactureStatus, string> = {
  emise: 'À acquitter',
  payee: 'Payée',
}

export type DiscountType = 'percent' | 'amount'

export interface DocumentItem {
  label: string
  description?: string
  quantity: number
  unitPrice: number
  itemType: 'service' | 'materiel'
}

// Un article n'est valable qu'avec au minimum un titre et un prix : sinon il
// n'est jamais enregistré (même règle côté serveur, voir validItems).
export function isValidItem(item: DocumentItem) {
  return item.label.trim() !== '' && Number.isFinite(item.unitPrice) && item.unitPrice !== 0
}

// Retire les articles incomplets, sauf celui en cours de saisie (keepIndex),
// et renvoie la nouvelle position de ce dernier.
export function pruneItems(items: DocumentItem[], keepIndex: number | null) {
  const kept: DocumentItem[] = []
  let index: number | null = null
  items.forEach((item, i) => {
    if (i === keepIndex) index = kept.length
    if (i === keepIndex || isValidItem(item)) kept.push(item)
  })
  return { items: kept, index }
}

export interface PseDocument {
  id: string
  kind: DocumentKind
  number: string
  intervention_id: string | null
  client_first_name: string
  client_last_name: string
  phone: string | null
  address: string | null
  postal_code: string | null
  city: string | null
  email: string | null
  items: DocumentItem[]
  vat_rate: number
  notes: string | null
  issue_date: string
  validity_date: string | null
  due_date: string | null
  discount_type: DiscountType
  discount_value: number
  status: DevisStatus | FactureStatus
  photos_before: string[]
  photos_after: string[]
  public_token: string
  signed_at: string | null
  // Image de la signature : seulement dans le document complet (getDocument,
  // lien client) — les listes ne l'envoient pas et indiquent has_signature.
  signature_data?: string | null
  has_signature?: boolean
  paid_at: string | null
  payment_method: string | null
  source_devis_id: string | null
  // Sur la fiche d'une intervention : document pas relié à la fiche, rapproché d'après le même nom et la même adresse.
  auto_matched?: boolean
  relance_count: number
  last_relance_at: string | null
  created_by: string | null
  created_at: string
  deleted_at: string | null
  deletion_requested_at: string | null
  deletion_requested_by: string | null
}

export interface DocumentInput {
  interventionId: string | null
  clientFirstName: string
  clientLastName: string
  phone: string
  address: string
  postalCode?: string
  city?: string
  email: string
  items: DocumentItem[]
  vatRate: number
  notes: string
  issueDate?: string
  validityDate: string | null
  dueDate?: string | null
  discountType?: DiscountType
  discountValue?: number
  photosBefore: string[]
}

// Ce que l'utilisateur peut modifier dans un document (hors statut, signature, paiement…) :
// sert à savoir si un autre appareil a changé le contenu pendant que l'écran est ouvert.
export function editableContent(d: PseDocument) {
  return JSON.stringify([
    d.items,
    d.client_first_name,
    d.client_last_name,
    d.phone,
    d.address,
    d.postal_code,
    d.city,
    d.email,
    d.notes,
    d.vat_rate,
    d.issue_date,
    d.validity_date,
    d.due_date,
    d.discount_type,
    d.discount_value,
    d.photos_before,
    d.photos_after,
  ])
}

export function itemsTotalHT(items: DocumentItem[]) {
  return items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0)
}

export function discountAmount(ht: number, discountType: DiscountType, discountValue: number) {
  if (!discountValue) return 0
  return discountType === 'percent' ? ht * (discountValue / 100) : discountValue
}

// Une majoration est stockée comme une remise négative — le calcul
// (ht - discountAmount) l'ajoute alors naturellement au lieu de le retirer,
// sans avoir besoin d'un champ séparé en base.
export type AdjustmentKind = 'remise' | 'majoration'

export function adjustmentKindOf(discountValue: number): AdjustmentKind {
  return discountValue < 0 ? 'majoration' : 'remise'
}

export function signedDiscountValue(kind: AdjustmentKind, absValue: number) {
  return kind === 'majoration' ? -Math.abs(absValue) : Math.abs(absValue)
}

export function adjustmentLabel(amount: number): { label: string; sign: '+' | '-'; amount: number } {
  return amount >= 0 ? { label: 'Remise', sign: '-', amount } : { label: 'Majoration', sign: '+', amount: -amount }
}

export function totalTTC(items: DocumentItem[], vatRate: number, discountType: DiscountType = 'amount', discountValue = 0) {
  const ht = itemsTotalHT(items)
  const discounted = Math.max(0, ht - discountAmount(ht, discountType, discountValue))
  return discounted * (1 + vatRate / 100)
}

export async function createDevis(sessionId: string, input: DocumentInput) {
  return apiFetch<PseDocument>('/api/documents', { method: 'POST', sessionId, body: { ...input, kind: 'devis' } })
}

export async function createFactureDirect(sessionId: string, input: DocumentInput) {
  return apiFetch<PseDocument>('/api/documents', { method: 'POST', sessionId, body: { ...input, kind: 'facture' } })
}

export async function updateDocument(sessionId: string, id: string, input: DocumentInput & { photosAfter?: string[] }) {
  return apiFetch<PseDocument>(`/api/documents/${id}`, { method: 'PATCH', sessionId, body: input })
}

export async function listDocuments(sessionId: string, kind: DocumentKind) {
  return apiFetch<PseDocument[]>(`/api/documents?kind=${kind}`, { sessionId })
}

export async function getDocument(sessionId: string, id: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}`, { sessionId })
}

export async function listDocumentsByIntervention(sessionId: string, interventionId: string) {
  return apiFetch<PseDocument[]>(`/api/documents/by-intervention/${interventionId}`, { sessionId })
}

// Document vu par le client via son lien, avec les coordonnées de
// l'entreprise qui l'a émis (seules à apparaître sur la page et le PDF).
export type PublicDocument = PseDocument & { company?: Partial<CompanySettings> }

// `fromEmail` : identifiant de l'envoi quand le client arrive depuis le bouton de l'email (suivi du clic).
export async function getDocumentByToken(token: string, fromEmail?: string | null) {
  return apiFetch<PublicDocument>(`/api/documents/token/${token}${fromEmail ? `?m=${encodeURIComponent(fromEmail)}` : ''}`)
}

export async function signDocumentPublic(token: string, signatureDataUrl: string) {
  const doc = await apiFetch<PseDocument>(`/api/documents/token/${token}`)
  return apiFetch<PseDocument>(`/api/documents/${doc.id}/sign`, {
    method: 'POST',
    body: { signatureData: signatureDataUrl },
  })
}

export async function convertDevisToFacture(sessionId: string, devisId: string) {
  return apiFetch<PseDocument>(`/api/documents/${devisId}/convert`, { method: 'POST', sessionId })
}

export async function getConvertedFacture(sessionId: string, devisId: string) {
  return apiFetch<PseDocument | null>(`/api/documents/${devisId}/converted-to`, { sessionId })
}

export async function relanceDocument(sessionId: string, id: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}/relance`, { method: 'POST', sessionId })
}

export async function markFacturePaid(sessionId: string, id: string, paymentMethod: string, paidAt?: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}/pay`, {
    method: 'POST',
    sessionId,
    body: { paymentMethod, paidAt },
  })
}

export async function markFactureUnpaid(sessionId: string, id: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}/unpay`, { method: 'POST', sessionId })
}

export async function duplicateDocument(sessionId: string, id: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}/duplicate`, { method: 'POST', sessionId })
}

export async function deleteDocument(sessionId: string, id: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}`, { method: 'DELETE', sessionId })
}

// Annule une demande de suppression en cours — utilisé par le technicien
// qui se ravise ("Récupérer") ou par un admin qui refuse la demande.
export async function cancelDeletionRequest(sessionId: string, id: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}/cancel-deletion-request`, { method: 'POST', sessionId })
}

// Admin uniquement : confirme une demande de suppression faite par un
// technicien — le document part alors réellement dans la corbeille.
export async function confirmDeletion(sessionId: string, id: string) {
  await apiFetch(`/api/documents/${id}/confirm-deletion`, { method: 'POST', sessionId })
}

export async function listTrash(sessionId: string) {
  return apiFetch<PseDocument[]>('/api/documents/trash/list', { sessionId })
}

export async function restoreDocument(sessionId: string, id: string) {
  return apiFetch<PseDocument>(`/api/documents/${id}/restore`, { method: 'POST', sessionId })
}

export async function permanentlyDeleteDocument(sessionId: string, id: string) {
  await apiFetch(`/api/documents/${id}/permanent`, { method: 'DELETE', sessionId })
}

export async function restoreAllTrash(sessionId: string) {
  await apiFetch('/api/documents/trash/restore-all', { method: 'POST', sessionId })
}

export async function purgeAllTrash(sessionId: string) {
  await apiFetch('/api/documents/trash/purge-all', { method: 'DELETE', sessionId })
}

export async function listUnpaidDocuments(sessionId: string) {
  return apiFetch<PseDocument[]>('/api/documents/unpaid', { sessionId })
}

export async function sendDocumentEmail(sessionId: string, id: string) {
  await apiFetch(`/api/documents/${id}/email`, { method: 'POST', sessionId })
}

// Un email de devis/facture envoyé au client, avec son suivi.
export interface DocumentEmail {
  id: string
  kind: 'envoi' | 'relance'
  to_email: string | null
  status: 'envoi_en_cours' | 'envoye' | 'echec'
  error: string | null
  sent_at: string
  opened_at: string | null
  open_count: number
  clicked_at: string | null
  click_count: number
}

export async function getDocumentEmails(sessionId: string, id: string) {
  return apiFetch<DocumentEmail[]>(`/api/documents/${id}/emails`, { sessionId })
}

export async function uploadDocumentPhoto(file: File, folder: string, sessionId: string) {
  return apiUpload(file, folder, sessionId)
}

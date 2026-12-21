import { apiFetch } from '@/lib/api'

// Journal d'activité et contrôles (administrateur uniquement).
export interface AuditEntry {
  id: string
  at: string
  userId: string | null
  userName: string
  role: string | null
  action: string
  entity: string | null
  entityId: string | null
  summary: string
  details: Record<string, unknown> | null
  ip: string | null
}

export interface AuditPage {
  items: AuditEntry[]
  hasMore: boolean
  people: Array<{ user_id: string; user_name: string; role: string | null }>
}

export interface AuditQuery {
  user?: string
  action?: string
  q?: string
  from?: string
  to?: string
  before?: string
}

export function getAudit(sessionId: string, query: AuditQuery = {}) {
  const params = new URLSearchParams({ limit: '60' })
  for (const [k, v] of Object.entries(query)) if (v) params.set(k, v)
  return apiFetch<AuditPage>(`/api/audit?${params.toString()}`, { sessionId })
}

export interface ControlItem {
  label: string
  detail: string
  at: string | null
  link: string | null
}

export interface Control {
  key: string
  // « alerte » : à regarder ; « info » : à connaître.
  level: 'alerte' | 'info'
  title: string
  hint: string
  count: number
  items: ControlItem[]
}

export const getControls = (sessionId: string) => apiFetch<{ generatedAt: string; controls: Control[] }>('/api/audit/controls', { sessionId })

// Rubriques du journal (préfixe de l'action) et libellé de chaque action.
export const ACTION_GROUPS: Array<{ prefix: string; label: string }> = [
  { prefix: 'document.', label: 'Devis et factures' },
  { prefix: 'intervention.', label: 'Fiches' },
  { prefix: 'call.', label: 'Appels' },
  { prefix: 'whatsapp.', label: 'WhatsApp' },
  { prefix: 'staff.', label: 'Comptes et accès' },
]

export const ACTION_LABELS: Record<string, string> = {
  'document.create': 'Création',
  'document.update': 'Modification',
  'document.amount_after_send': 'Montant modifié après envoi',
  'document.send': 'Envoi au client',
  'document.relance': 'Relance',
  'document.convert': 'Devis → facture',
  'document.pay': 'Paiement à la main',
  'document.unpay': 'Paiement annulé',
  'document.delete_request': 'Demande de suppression',
  'document.delete': 'Suppression',
  'document.permanent_delete': 'Suppression définitive',
  'intervention.create': 'Fiche créée',
  'intervention.update': 'Fiche modifiée',
  'intervention.assign': 'Fiche attribuée',
  'intervention.reassign': 'Fiche réattribuée',
  'intervention.status': 'Changement d’état',
  'intervention.delete': 'Fiche supprimée',
  'call.listen': 'Appel écouté',
  'call.callback': 'Client rappelé',
  'whatsapp.send': 'Envoi WhatsApp',
  'staff.create': 'Compte créé',
  'staff.update': 'Accès modifiés',
  'staff.password': 'Mot de passe changé',
  'staff.disconnect': 'Déconnexion forcée',
}

// Actions à regarder de plus près (argent, traces effacées, fiches qui changent de main).
export const SENSITIVE_ACTIONS = new Set([
  'document.amount_after_send',
  'document.pay',
  'document.unpay',
  'document.delete',
  'document.permanent_delete',
  'document.delete_request',
  'intervention.reassign',
  'intervention.delete',
  'staff.update',
  'staff.password',
])

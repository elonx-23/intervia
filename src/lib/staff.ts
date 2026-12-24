import { apiFetch } from '@/lib/api'

// Comptes du secrétariat (administrateur uniquement).
export interface StaffMember {
  id: string
  firstName: string
  lastName: string
  email: string
  active: boolean
  createdAt: string
  lastLoginAt: string | null
  // Valeur effective de chaque autorisation.
  permissions: Record<string, boolean>
  // Plafond de remise / majoration, en % du montant HT.
  maxDiscount: number
}

export interface PermissionInfo {
  key: string
  label: string
  hint: string
  // Valeur par défaut d'un compte secrétariat.
  default: boolean
}

// Un technicien et les options que l'administrateur lui a activées.
export interface TechnicianAccess {
  userId: string
  technicienId: string
  firstName: string
  lastName: string
  email: string
  active: boolean
  lastLoginAt: string | null
  options: Record<string, boolean>
  // null : aucun plafond de remise.
  maxDiscount: number | null
  // Secrétariat provisoire en cours (until null : sans date de fin).
  secretariat: { since: string; until: string | null } | null
  secretariatPermissions: Record<string, boolean>
  secretariatMaxDiscount: number
}

export interface StaffOverview {
  members: StaffMember[]
  catalog: PermissionInfo[]
  technicians: TechnicianAccess[]
  technicianCatalog: PermissionInfo[]
  defaultMaxDiscount: number
}

export const getStaff = (sessionId: string) => apiFetch<StaffOverview>('/api/staff', { sessionId })

export const setTechnicianOptions = (sessionId: string, userId: string, permissions: Record<string, boolean | number | null>) =>
  apiFetch<TechnicianAccess>(`/api/staff/technicians/${userId}/options`, { method: 'PUT', sessionId, body: { permissions } })

export const setTechnicianSecretariat = (sessionId: string, userId: string, input: { until?: string | null; permissions?: Record<string, boolean | number> }) =>
  apiFetch<TechnicianAccess>(`/api/staff/technicians/${userId}/secretariat`, { method: 'PUT', sessionId, body: input })

export const endTechnicianSecretariat = (sessionId: string, userId: string) =>
  apiFetch<TechnicianAccess>(`/api/staff/technicians/${userId}/secretariat`, { method: 'DELETE', sessionId })

// Accès technicien déjà prêt (aucun e-mail de confirmation) : l'adresse sert d'identifiant.
export const createTechnician = (sessionId: string, input: { firstName: string; lastName: string; email: string; password: string }) =>
  apiFetch<TechnicianAccess>('/api/staff/technicians', { method: 'POST', sessionId, body: input })

export const setTechnicianPassword = (sessionId: string, userId: string, password: string) =>
  apiFetch<{ ok: true }>(`/api/staff/technicians/${userId}/password`, { method: 'POST', sessionId, body: { password } })

export const createStaff = (sessionId: string, input: { firstName: string; lastName: string; email: string; password: string }) =>
  apiFetch<StaffMember>('/api/staff', { method: 'POST', sessionId, body: input })

export const updateStaff = (
  sessionId: string,
  id: string,
  input: { firstName?: string; lastName?: string; active?: boolean; permissions?: Record<string, boolean | number> },
) => apiFetch<StaffMember>(`/api/staff/${id}`, { method: 'PATCH', sessionId, body: input })

export const setStaffPassword = (sessionId: string, id: string, password: string) =>
  apiFetch<{ ok: true }>(`/api/staff/${id}/password`, { method: 'POST', sessionId, body: { password } })

export const disconnectStaff = (sessionId: string, id: string) =>
  apiFetch<{ ok: true; disconnected: number }>(`/api/staff/${id}/disconnect`, { method: 'POST', sessionId })

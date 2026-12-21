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

export interface StaffOverview {
  members: StaffMember[]
  catalog: PermissionInfo[]
  defaultMaxDiscount: number
}

export const getStaff = (sessionId: string) => apiFetch<StaffOverview>('/api/staff', { sessionId })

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

import { apiFetch } from '@/lib/api'

export type PaymentProvider = 'stripe' | 'paypal'

export interface IntegrationsOverview {
  stripe: { connected: boolean; key: string | null; mode: 'live' | 'test' | null }
  paypal: { connected: boolean; clientId: string | null; mode: 'live' | 'test' | null }
  defaultProvider: PaymentProvider | null
  // Les techniciens peuvent-ils créer des liens de paiement, et jusqu'à quel montant ?
  techniciansCanCollect: boolean
  techniciansMaxAmount: number
}

// Ce que l'utilisateur courant peut faire, sans aucune clé (admin comme technicien).
export interface PaymentStatus {
  connected: boolean
  defaultProvider: PaymentProvider | null
  stripe: { connected: boolean; mode: 'live' | 'test' | null }
  paypal: { connected: boolean; mode: 'live' | 'test' | null }
  canCollect: boolean
  maxAmount: number | null
}

export interface PaymentLink {
  id: string
  provider: PaymentProvider
  amount: number
  currency: string
  description: string
  url: string
  status: 'en_attente' | 'paye' | 'annule'
  paid_at: string | null
  created_at: string
  // Technicien qui a créé le lien (vide pour un lien de l'admin).
  created_by_role?: string | null
  created_by_name?: string | null
}

export const PROVIDER_LABEL: Record<PaymentProvider, string> = { stripe: 'Stripe', paypal: 'PayPal' }

export const getIntegrations = (sessionId: string) => apiFetch<IntegrationsOverview>('/api/payments/integrations', { sessionId })
export const saveStripe = (sessionId: string, secretKey: string) =>
  apiFetch<IntegrationsOverview>('/api/payments/integrations/stripe', { method: 'PUT', sessionId, body: { secretKey } })
export const savePaypal = (sessionId: string, clientId: string, secret: string) =>
  apiFetch<IntegrationsOverview>('/api/payments/integrations/paypal', { method: 'PUT', sessionId, body: { clientId, secret } })
export const removeIntegration = (sessionId: string, provider: PaymentProvider) =>
  apiFetch<IntegrationsOverview>(`/api/payments/integrations/${provider}`, { method: 'DELETE', sessionId })
export const setDefaultProvider = (sessionId: string, provider: PaymentProvider) =>
  apiFetch<IntegrationsOverview>('/api/payments/integrations/default', { method: 'PUT', sessionId, body: { provider } })

export const listPaymentLinks = (sessionId: string) => apiFetch<PaymentLink[]>('/api/payments/links', { sessionId })
export const createPaymentLink = (sessionId: string, input: { amount: number; description: string; provider?: PaymentProvider }) =>
  apiFetch<PaymentLink>('/api/payments/links', { method: 'POST', sessionId, body: input })
export const cancelPaymentLink = (sessionId: string, id: string) =>
  apiFetch<{ ok: true }>(`/api/payments/links/${id}/cancel`, { method: 'POST', sessionId })

export const getPaymentStatus = (sessionId: string) => apiFetch<PaymentStatus>('/api/payments/status', { sessionId })
export const setTechnicianCollection = (sessionId: string, input: { enabled?: boolean; maxAmount?: number }) =>
  apiFetch<IntegrationsOverview>('/api/payments/integrations/technicians', { method: 'PUT', sessionId, body: input })

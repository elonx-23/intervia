import { Router } from 'express'

import { requireAuth } from '../auth.mjs'
import { audit } from '../audit.mjs'
import { can } from '../permissions.mjs'
import {
  PaymentError,
  cancelPaymentLink,
  createPaymentLink,
  integrationsOverview,
  listPaymentLinks,
  removeIntegration,
  savePaypalKeys,
  saveStripeKey,
  setDefaultProvider,
} from '../paymentLinks.mjs'

// Réglages → Intégrations (clés de paiement) et page « Lien de paiement ».
// Les clés restent à l'administrateur seul. Un compte à qui il a ouvert « Liens de paiement » peut créer des liens,
// voir et annuler LES SIENS, et savoir quel prestataire est relié (sans rien de la clé).
export const paymentsRouter = Router()
paymentsRouter.use(requireAuth)
paymentsRouter.use((req, res, next) => {
  if (req.caller.role === 'admin') return next()
  const allowed = /^\/links(\/|$)/.test(req.path) || (req.method === 'GET' && req.path === '/integrations')
  if (allowed && can(req.caller, 'payment_links')) return next()
  return res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })
})

// Pour un compte autre que l'administrateur : seulement ses propres liens.
const ownerOf = (req) => (req.caller.role === 'admin' ? null : req.caller.user_id)

function fail(res, e) {
  if (e instanceof PaymentError) return res.status(400).json({ error: e.message })
  console.log(`[paiement] ${e.message}`)
  res.status(502).json({ error: 'Erreur, réessaie dans un instant.' })
}

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (e) {
    fail(res, e)
  }
}

paymentsRouter.get('/integrations', (req, res) => {
  const o = integrationsOverview(req.caller.team_id)
  if (req.caller.role === 'admin') return res.json(o)
  res.json({ stripe: { ...o.stripe, key: null }, paypal: { ...o.paypal, clientId: null }, defaultProvider: o.defaultProvider })
})

paymentsRouter.put(
  '/integrations/stripe',
  wrap(async (req, res) => {
    await saveStripeKey(req.caller.team_id, req.body?.secretKey)
    res.json(integrationsOverview(req.caller.team_id))
  }),
)

paymentsRouter.put(
  '/integrations/paypal',
  wrap(async (req, res) => {
    await savePaypalKeys(req.caller.team_id, req.body?.clientId, req.body?.secret)
    res.json(integrationsOverview(req.caller.team_id))
  }),
)

paymentsRouter.delete('/integrations/:provider', (req, res) => {
  removeIntegration(req.caller.team_id, req.params.provider)
  res.json(integrationsOverview(req.caller.team_id))
})

paymentsRouter.put(
  '/integrations/default',
  wrap(async (req, res) => {
    setDefaultProvider(req.caller.team_id, req.body?.provider)
    res.json(integrationsOverview(req.caller.team_id))
  }),
)

paymentsRouter.get(
  '/links',
  wrap(async (req, res) => res.json(await listPaymentLinks(req.caller.team_id, { createdBy: ownerOf(req) }))),
)

// Adresse de l'app telle que l'admin l'utilise (ex. https://app.intervia.info) :
// c'est elle qui figure dans les liens PayPal /payer/:id.
const baseUrlOf = (req) => {
  const proto = String(req.get('x-forwarded-proto') ?? req.protocol)
    .split(',')[0]
    .trim()
  return req.get('host') ? `${proto}://${req.get('host')}` : process.env.PUBLIC_URL
}

paymentsRouter.post(
  '/links',
  wrap(async (req, res) => {
    const link = await createPaymentLink(req.caller.team_id, req.caller.user_id, req.body ?? {}, { baseUrl: baseUrlOf(req) })
    if (req.caller.role !== 'admin') audit(req, { action: 'payment.link', entity: 'payment_link', id: link.id, summary: `Lien de paiement de ${link.amount} € créé : ${link.description}` })
    res.json(link)
  }),
)

paymentsRouter.post(
  '/links/:id/cancel',
  wrap(async (req, res) => {
    cancelPaymentLink(req.caller.team_id, req.params.id, { createdBy: ownerOf(req) })
    res.json({ ok: true })
  }),
)

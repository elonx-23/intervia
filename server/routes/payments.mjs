import { Router } from 'express'

import { requireAdmin, requireAuth } from '../auth.mjs'
import {
  PaymentError,
  cancelPaymentLink,
  createPaymentLink,
  integrationsOverview,
  listPaymentLinks,
  paymentStatus,
  removeIntegration,
  savePaypalKeys,
  saveStripeKey,
  setDefaultProvider,
  setTechnicianCollection,
  technicianMaxAmount,
} from '../paymentLinks.mjs'

// Réglages → Intégrations (clés de paiement, admin) et page « Lien de
// paiement » (admin, et techniciens quand l'admin les y autorise).
export const paymentsRouter = Router()
paymentsRouter.use(requireAuth)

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

// Qui peut créer des liens : l'admin, ou un technicien si l'admin l'a autorisé.
// Un technicien ne voit jamais les clés ni les liens des autres.
function collector(req, res, next) {
  if (paymentStatus(req.caller.team_id, req.caller.role).canCollect) return next()
  res.status(403).json({
    error: req.caller.role === 'admin' ? "Relie d'abord PayPal ou Stripe dans Réglages → Intégrations." : "Ton administrateur n'a pas activé l'encaissement.",
  })
}

// État de l'encaissement pour l'utilisateur courant (sans aucune clé).
paymentsRouter.get('/status', (req, res) => res.json(paymentStatus(req.caller.team_id, req.caller.role)))

// ---------- Admin : clés et règles ----------

paymentsRouter.get('/integrations', requireAdmin, (req, res) => res.json(integrationsOverview(req.caller.team_id)))

paymentsRouter.put(
  '/integrations/stripe',
  requireAdmin,
  wrap(async (req, res) => {
    await saveStripeKey(req.caller.team_id, req.body?.secretKey)
    res.json(integrationsOverview(req.caller.team_id))
  }),
)

paymentsRouter.put(
  '/integrations/paypal',
  requireAdmin,
  wrap(async (req, res) => {
    await savePaypalKeys(req.caller.team_id, req.body?.clientId, req.body?.secret)
    res.json(integrationsOverview(req.caller.team_id))
  }),
)

paymentsRouter.put(
  '/integrations/technicians',
  requireAdmin,
  wrap(async (req, res) => {
    setTechnicianCollection(req.caller.team_id, req.body ?? {})
    res.json(integrationsOverview(req.caller.team_id))
  }),
)

paymentsRouter.put(
  '/integrations/default',
  requireAdmin,
  wrap(async (req, res) => {
    setDefaultProvider(req.caller.team_id, req.body?.provider)
    res.json(integrationsOverview(req.caller.team_id))
  }),
)

paymentsRouter.delete('/integrations/:provider', requireAdmin, (req, res) => {
  removeIntegration(req.caller.team_id, req.params.provider)
  res.json(integrationsOverview(req.caller.team_id))
})

// ---------- Liens ----------

const onlyMine = (req) => (req.caller.role === 'admin' ? {} : { createdBy: req.caller.user_id })

paymentsRouter.get(
  '/links',
  collector,
  wrap(async (req, res) => res.json(await listPaymentLinks(req.caller.team_id, onlyMine(req)))),
)

// Adresse de l'app telle que l'utilisateur la voit (ex. https://app.intervia.info) :
// c'est elle qui figure dans les liens PayPal /payer/:id.
const baseUrlOf = (req) => {
  const proto = String(req.get('x-forwarded-proto') ?? req.protocol)
    .split(',')[0]
    .trim()
  return req.get('host') ? `${proto}://${req.get('host')}` : process.env.PUBLIC_URL
}

paymentsRouter.post(
  '/links',
  collector,
  wrap(async (req, res) => {
    const body = req.body ?? {}
    if (req.caller.role !== 'admin') {
      const max = technicianMaxAmount(req.caller.team_id)
      if (Number(body.amount) > max) {
        throw new PaymentError(`Montant trop élevé : ton administrateur a fixé un maximum de ${max} € par encaissement.`)
      }
    }
    res.json(await createPaymentLink(req.caller.team_id, req.caller.user_id, body, { baseUrl: baseUrlOf(req) }))
  }),
)

paymentsRouter.post(
  '/links/:id/cancel',
  collector,
  wrap(async (req, res) => {
    cancelPaymentLink(req.caller.team_id, req.params.id, onlyMine(req))
    res.json({ ok: true })
  }),
)

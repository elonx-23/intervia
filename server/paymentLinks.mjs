import Stripe from 'stripe'

import { euro } from '../shared/documentPdf.mjs'
import { db, getSetting, now, setSetting, uuid } from './db.mjs'
import { broadcast } from './events.mjs'
import { notifyAdmin, notifyTechnicien } from './notify.mjs'
import { checkPaypalKeys, detectPaypalEnv, settlePaypalOrder } from './paypal.mjs'

// Liens de paiement de l'entreprise (montant libre + motif), encaissés sur
// SON compte : Stripe ou PayPal, selon les clés collées dans Réglages →
// Intégrations. Ces clés appartiennent à l'équipe, restent côté serveur et ne
// sont jamais renvoyées en clair.

db.exec(`
  CREATE TABLE IF NOT EXISTS payment_links (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    description TEXT NOT NULL,
    url TEXT NOT NULL,
    provider_ref TEXT,
    status TEXT NOT NULL,
    paid_at TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_payment_links_team ON payment_links (team_id, created_at);
`)

// Lien créé automatiquement pour un document (devis envoyé au client).
try {
  db.exec('ALTER TABLE payment_links ADD COLUMN document_id TEXT')
} catch {
  // colonne déjà présente
}
db.exec('CREATE INDEX IF NOT EXISTS idx_payment_links_document ON payment_links (document_id)')

export class PaymentError extends Error {}

// ---------- Clés (Réglages → Intégrations) ----------

const getIntegrations = (teamId) => getSetting('integrations', teamId) ?? {}

const mask = (v) => (v ? `••••${String(v).slice(-4)}` : null)

// Identifiants PayPal de l'équipe, au format attendu par paypal.mjs.
export function paypalKeys(teamId) {
  const i = getIntegrations(teamId)
  if (!i.paypalClientId || !i.paypalSecret) return null
  return { clientId: i.paypalClientId, secret: i.paypalSecret, env: i.paypalEnv === 'sandbox' ? 'sandbox' : 'live' }
}

export function integrationsOverview(teamId) {
  const i = getIntegrations(teamId)
  const stripe = Boolean(i.stripeSecretKey)
  const paypal = Boolean(i.paypalClientId && i.paypalSecret)
  const isConnected = (p) => (p === 'stripe' && stripe) || (p === 'paypal' && paypal)
  return {
    stripe: { connected: stripe, key: mask(i.stripeSecretKey), mode: i.stripeSecretKey?.includes('_test_') ? 'test' : stripe ? 'live' : null },
    paypal: { connected: paypal, clientId: mask(i.paypalClientId), mode: paypal ? (i.paypalEnv === 'sandbox' ? 'test' : 'live') : null },
    defaultProvider: [i.defaultProvider, 'stripe', 'paypal'].find(isConnected) ?? null,
    techniciansCanCollect: Boolean(i.techniciansCanCollect),
    techniciansMaxAmount: technicianMaxAmount(teamId),
  }
}

// ---------- Encaissement par les techniciens ----------

const DEFAULT_TECHNICIAN_MAX = 3000

// Plafond d'un encaissement fait par un technicien (réglé par l'admin).
export function technicianMaxAmount(teamId) {
  const v = Number(getIntegrations(teamId).techniciansMaxAmount)
  return Number.isFinite(v) && v >= 1 ? v : DEFAULT_TECHNICIAN_MAX
}

export function setTechnicianCollection(teamId, { enabled, maxAmount } = {}) {
  const i = { ...getIntegrations(teamId) }
  if (typeof enabled === 'boolean') i.techniciansCanCollect = enabled
  if (maxAmount !== undefined) {
    const v = Math.round(Number(maxAmount))
    if (!Number.isFinite(v) || v < 1 || v > 50000) throw new PaymentError('Plafond invalide : entre 1 et 50 000 €.')
    i.techniciansMaxAmount = v
  }
  setSetting('integrations', i, teamId)
}

// Ce que l'utilisateur courant peut faire (jamais de clé) : relié ou non, et
// peut-il créer des liens (admin : dès qu'un moyen est relié ; technicien :
// seulement si l'admin l'a autorisé).
export function paymentStatus(teamId, role) {
  const o = integrationsOverview(teamId)
  const connected = o.stripe.connected || o.paypal.connected
  return {
    connected,
    defaultProvider: o.defaultProvider,
    stripe: { connected: o.stripe.connected, mode: o.stripe.mode },
    paypal: { connected: o.paypal.connected, mode: o.paypal.mode },
    canCollect: connected && (role === 'admin' || (role === 'technicien' && o.techniciansCanCollect)),
    maxAmount: role === 'admin' ? null : o.techniciansMaxAmount,
  }
}

// Vérifie la clé Stripe par un appel réel avant de l'enregistrer.
export async function saveStripeKey(teamId, key) {
  const k = String(key ?? '').trim()
  if (!/^(sk|rk)_(live|test)_[A-Za-z0-9]{10,}$/.test(k)) throw new PaymentError('Clé Stripe invalide : elle commence par sk_live_ (ou rk_live_ pour une clé restreinte).')
  try {
    await new Stripe(k).balance.retrieve()
  } catch {
    throw new PaymentError('Stripe refuse cette clé. Vérifie-la dans ton tableau de bord Stripe (Développeurs → Clés API).')
  }
  setSetting('integrations', { ...getIntegrations(teamId), stripeSecretKey: k }, teamId)
}

// Client ID + Secret d'une app PayPal (developer.paypal.com → Apps &
// Credentials). Vérifiés auprès de PayPal, qui dit aussi s'ils sont Live ou
// Sandbox (test).
export async function savePaypalKeys(teamId, clientId, secret) {
  let id = String(clientId ?? '').trim()
  let key = String(secret ?? '').trim()
  // Les deux collés d'un coup dans le premier champ.
  if (!key && /\s/.test(id)) [id, key] = id.split(/\s+/)
  const format = /^[A-Za-z0-9_-]{20,128}$/
  if (!format.test(id) || !format.test(key ?? '')) {
    throw new PaymentError('Colle le Client ID et le Secret de ton app PayPal (developer.paypal.com → Apps & Credentials).')
  }
  const env = await detectPaypalEnv(id, key)
  if (!env) throw new PaymentError('PayPal refuse ces identifiants. Vérifie le Client ID et le Secret dans developer.paypal.com → Apps & Credentials.')
  const i = { ...getIntegrations(teamId), paypalClientId: id, paypalSecret: key, paypalEnv: env }
  delete i.zettleClientId
  delete i.zettleApiKey
  setSetting('integrations', i, teamId)
}

export function removeIntegration(teamId, provider) {
  const i = { ...getIntegrations(teamId) }
  if (provider === 'stripe') delete i.stripeSecretKey
  if (provider === 'paypal') {
    delete i.paypalClientId
    delete i.paypalSecret
    delete i.paypalEnv
  }
  setSetting('integrations', i, teamId)
}

export function setDefaultProvider(teamId, provider) {
  if (!['stripe', 'paypal'].includes(provider)) throw new PaymentError('Choix invalide.')
  setSetting('integrations', { ...getIntegrations(teamId), defaultProvider: provider }, teamId)
}

// ---------- Stripe ----------

async function createStripeLink(key, { amount, description }) {
  const stripe = new Stripe(key)
  const price = await stripe.prices.create({
    currency: 'eur',
    unit_amount: Math.round(amount * 100),
    product_data: { name: description.slice(0, 250) },
  })
  const link = await stripe.paymentLinks.create({
    line_items: [{ price: price.id, quantity: 1 }],
    // Un lien = un paiement : il se désactive une fois réglé (voir refresh).
    restrictions: { completed_sessions: { limit: 1 } },
  })
  return { url: link.url, ref: link.id }
}

async function stripeLinkPaid(key, ref) {
  const stripe = new Stripe(key)
  const sessions = await stripe.checkout.sessions.list({ payment_link: ref, limit: 5 })
  const paid = sessions.data.find((s) => s.payment_status === 'paid')
  return paid ? new Date(paid.created * 1000).toISOString() : null
}

// ---------- Liens ----------

// baseUrl : adresse de l'app vue par l'admin (ex. https://app.intervia.info),
// pour le lien PayPal /payer/:id.
export async function createPaymentLink(teamId, userId, { amount, description, provider }, { baseUrl, documentId = null } = {}) {
  const value = Math.round(Number(amount) * 100) / 100
  const label = String(description ?? '').trim().slice(0, 200)
  if (!Number.isFinite(value) || value < 1) throw new PaymentError('Indique un montant d’au moins 1 €.')
  if (value > 50000) throw new PaymentError('Montant trop élevé.')
  if (!label) throw new PaymentError('Indique le motif du paiement.')

  const overview = integrationsOverview(teamId)
  const chosen = provider || overview.defaultProvider
  if (!chosen) throw new PaymentError('Ajoute d’abord ta clé Stripe ou PayPal dans Réglages → Intégrations.')
  const keys = getIntegrations(teamId)

  const id = uuid()
  let created
  try {
    if (chosen === 'stripe') {
      if (!keys.stripeSecretKey) throw new PaymentError('Stripe n’est pas relié.')
      created = await createStripeLink(keys.stripeSecretKey, { amount: value, description: label })
    } else if (chosen === 'paypal') {
      const pp = paypalKeys(teamId)
      if (!pp) throw new PaymentError('PayPal n’est pas relié.')
      if (!baseUrl) throw new PaymentError('Adresse de l’app inconnue, réessaie.')
      await checkPaypalKeys(pp).catch(() => {
        throw new PaymentError('PayPal refuse les identifiants enregistrés : mets-les à jour dans Réglages → Intégrations.')
      })
      // La commande PayPal est créée quand le client ouvre le lien (voir paypal.mjs).
      created = { url: `${baseUrl}/payer/${id}`, ref: null }
    } else {
      throw new PaymentError('Choix invalide.')
    }
  } catch (e) {
    if (e instanceof PaymentError) throw e
    console.log(`[paiement] création du lien échouée (${chosen}) : ${e.message}`)
    throw new PaymentError(`Le service de paiement a refusé la demande : ${String(e.message).slice(0, 160)}`)
  }

  db.prepare(
    `INSERT INTO payment_links (id, team_id, provider, amount, currency, description, url, provider_ref, status, created_by, created_at, document_id)
     VALUES (?, ?, ?, ?, 'EUR', ?, ?, ?, 'en_attente', ?, ?, ?)`,
  ).run(id, teamId, chosen, value, label, created.url, created.ref, userId, now(), documentId)
  return db.prepare('SELECT * FROM payment_links WHERE id = ?').get(id)
}

// Passe un lien « payé », une seule fois ; prévient l'admin si demandé (pas
// quand c'est l'admin lui-même qui regarde la liste).
export function markLinkPaid(link, { paidAt = null, ref = null, notify = false } = {}) {
  const r = db
    .prepare("UPDATE payment_links SET status = 'paye', paid_at = ?, provider_ref = COALESCE(?, provider_ref) WHERE id = ? AND status = 'en_attente'")
    .run(paidAt || now(), ref, link.id)
  if (!r.changes) return
  if (notify) {
    // Lien créé par un technicien : l'admin voit qui l'a encaissé, et le
    // technicien est prévenu que son client a payé.
    const creator = link.created_by
      ? db
          .prepare("SELECT technicien_id, NULLIF(TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), '') AS name FROM users WHERE id = ? AND role = 'technicien'")
          .get(link.created_by)
      : null
    notifyAdmin(
      link.team_id,
      'paiement_recu',
      '💶 Paiement reçu',
      `${euro(link.amount)} · ${link.description}${creator?.name ? ` · encaissé par ${creator.name}` : ''}`,
      { payment_link_id: link.id },
    )
    if (creator?.technicien_id) {
      notifyTechnicien(creator.technicien_id, link.team_id, 'paiement_recu', '💶 Paiement reçu', `${euro(link.amount)} · ${link.description}`, {
        payment_link_id: link.id,
      })
    }
  }
  broadcast('payments_changed', {}, link.team_id)
}

// Liste des liens ; l'état « payé » des plus récents est revérifié chez le prestataire.
export async function listPaymentLinks(teamId, { createdBy = null } = {}) {
  const keys = getIntegrations(teamId)
  const pp = paypalKeys(teamId)
  const pending = db
    .prepare(
      "SELECT * FROM payment_links WHERE team_id = ? AND status = 'en_attente' AND (? IS NULL OR created_by = ?) ORDER BY created_at DESC LIMIT 15",
    )
    .all(teamId, createdBy, createdBy)
  await Promise.all(
    pending.map(async (l) => {
      try {
        if (l.provider === 'stripe' && keys.stripeSecretKey && l.provider_ref) {
          const paidAt = await stripeLinkPaid(keys.stripeSecretKey, l.provider_ref)
          if (paidAt) markLinkPaid(l, { paidAt })
        } else if (l.provider === 'paypal' && pp && l.provider_ref) {
          // Encaisse aussi une commande validée dont le client n'est pas revenu.
          const r = await settlePaypalOrder(pp, l, l.provider_ref)
          if (r.state === 'paid') markLinkPaid(l, { paidAt: r.paidAt })
        }
      } catch {
        // prestataire injoignable : on garde l'état connu
      }
    }),
  )
  return db
    .prepare(
      `SELECT l.*, u.role AS created_by_role,
              NULLIF(TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '') AS created_by_name
       FROM payment_links l LEFT JOIN users u ON u.id = l.created_by
       WHERE l.team_id = ? AND (? IS NULL OR l.created_by = ?)
       ORDER BY l.created_at DESC LIMIT 100`,
    )
    .all(teamId, createdBy, createdBy)
}

export function cancelPaymentLink(teamId, id, { createdBy = null } = {}) {
  const link = db.prepare('SELECT * FROM payment_links WHERE id = ? AND team_id = ?').get(id, teamId)
  if (!link || (createdBy && link.created_by !== createdBy)) throw new PaymentError('Lien introuvable.')
  const keys = getIntegrations(teamId)
  if (link.provider === 'stripe' && keys.stripeSecretKey && link.provider_ref && link.status === 'en_attente') {
    new Stripe(keys.stripeSecretKey).paymentLinks.update(link.provider_ref, { active: false }).catch(() => {})
  }
  db.prepare("UPDATE payment_links SET status = 'annule' WHERE id = ? AND status = 'en_attente'").run(id)
}

// Lien de paiement d'un devis qu'on envoie au client : le bouton « Payer » de
// l'e-mail. Montant = total TTC du devis, calculé côté serveur. Un seul lien
// vivant par devis : renvoyer le devis réutilise le même lien tant que le
// montant n'a pas changé, sinon l'ancien est annulé et un nouveau créé.
// Renvoie null — sans jamais faire échouer l'envoi de l'e-mail — quand aucun
// moyen de paiement n'est relié, que le montant est hors limites, que le devis
// est déjà réglé, ou que le prestataire refuse.
export async function paymentLinkForDocument(doc, amount, userId, { baseUrl }) {
  const teamId = doc.team_id
  const value = Math.round(Number(amount) * 100) / 100
  if (!integrationsOverview(teamId).defaultProvider) return null
  if (!Number.isFinite(value) || value < 1 || value > 50000) return null

  const links = db.prepare('SELECT * FROM payment_links WHERE team_id = ? AND document_id = ?').all(teamId, doc.id)
  if (links.some((l) => l.status === 'paye')) return null

  const open = links.filter((l) => l.status === 'en_attente')
  const same = open.find((l) => l.amount === value)
  for (const l of open) if (l !== same) cancelPaymentLink(teamId, l.id)
  if (same) return same

  try {
    return await createPaymentLink(teamId, userId, { amount: value, description: `Devis ${doc.number}` }, { baseUrl, documentId: doc.id })
  } catch (e) {
    console.log(`[paiement] lien du devis ${doc.number} non créé : ${e.message}`)
    return null
  }
}

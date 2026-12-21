import { Router } from 'express'

import { formatFrenchPhone } from '../contactCheck.mjs'

import { db, getSetting, now, uuid } from '../db.mjs'
import { requireAdmin, requireAuth } from '../auth.mjs'
import { notifyAdmin } from '../notify.mjs'
import { sendMail } from '../mailer.mjs'
import { generateDocumentPdfBuffer } from '../pdf.mjs'
import { companyForTeam } from '../company.mjs'
import { draftDevisFromText } from '../aiDevis.mjs'
import {
  PIXEL_GIF,
  emailsForDocument,
  finishEmail,
  recordClick,
  recordOpen,
  startEmail,
  trackedLink,
  trackingPixel,
} from '../emailTracking.mjs'
import { broadcast } from '../events.mjs'
import { matchUnlinkedDocuments } from '../documentMatch.mjs'
import { audit, auditCollapse } from '../audit.mjs'
import { fixPostal } from '../postalFix.mjs'
import { can, isStaff, maxDiscount, requirePermission, seesAllDocuments, seesAllFiches } from '../permissions.mjs'
import { rateLimit } from '../rateLimit.mjs'
import { wrapEmail, ctaButton, payButton, fallbackLink, fillEmailText, DEFAULT_EMAIL_TEXTS } from '../emailTemplates.mjs'
import { paymentLinkForDocument } from '../paymentLinks.mjs'

export const documentsRouter = Router()

// Actions avec un vrai effet de bord externe (email réel avec pièce jointe
// PDF, création d'une session Stripe) déclenchées par un compte authentifié
// — sans limite, un compte (même légitime mais négligent avec un clic
// répété, ou compromis) pouvait spammer la boîte mail d'un client, épuiser
// la réputation d'envoi du Gmail connecté, ou multiplier les appels API
// Stripe. Généreux (30/heure) pour ne jamais gêner un usage professionnel
// normal.
const externalActionLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 30 })

// Clé client d'un numéro : chiffres seuls, au format national (0612345678).
const clientPhoneKey = (phone) => (formatFrenchPhone(phone) ?? '').replace(/\s/g, '')

function toApi(row) {
  if (!row) return row
  return {
    ...row,
    items: JSON.parse(row.items),
    photos_before: JSON.parse(row.photos_before),
    photos_after: JSON.parse(row.photos_after),
  }
}

// Listes (devis, factures, impayées, corbeille…) : sans l'image de signature,
// qui pèse jusqu'à 70 Ko par document signé — une liste de factures envoyait
// jusqu'à 11 Mo au téléphone. Le document complet (GET /:id, lien client)
// la garde pour le PDF ; la liste indique seulement qu'il est signé.
function toListApi(row) {
  if (!row) return row
  const { signature_data: signature, ...rest } = row
  return { ...toApi(rest), has_signature: Boolean(signature) }
}

// Technicien à qui revient un document : celui de la fiche rattachée, sinon
// celui du document d'origine (facture tirée d'un devis, copie), sinon le
// technicien qui le crée. Enregistré sur le document lui-même (voir db.mjs).
function documentTechnicien(caller, interventionId, inherited = null) {
  if (interventionId) {
    const i = db.prepare('SELECT technicien_id FROM interventions WHERE id = ?').get(interventionId)
    if (i?.technicien_id) return i.technicien_id
  }
  if (inherited) return inherited
  return caller.role === 'technicien' ? (caller.technicien_id ?? null) : null
}
const setDocumentTechnicien = (id, technicienId) => db.prepare('UPDATE documents SET technicien_id = ? WHERE id = ?').run(technicienId, id)

// Un article n'est valable qu'avec au minimum un titre et un prix : les lignes
// incomplètes (ajoutées puis laissées vides) ne sont jamais enregistrées, donc
// jamais sur le PDF, l'email ni la facture issue d'un devis.
function validItems(items) {
  if (!Array.isArray(items)) return []
  return items.filter((i) => {
    const price = Number(i?.unitPrice)
    return String(i?.label ?? '').trim() !== '' && Number.isFinite(price) && price !== 0
  })
}

function itemsTotalHT(items) {
  return items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0)
}

// Chaque équipe a sa propre entreprise (Réglages → Entreprise) — l'objet de
// l'email doit refléter SA raison sociale, jamais un nom d'équipe codé en
// dur. "Intervia" (le produit, pas une entreprise cliente) sert de repli
// tant qu'une équipe n'a pas encore renseigné la sienne.
function companyName(teamId) {
  return companyForTeam(teamId).name
}

function discountAmount(ht, discountType, discountValue) {
  if (!discountValue) return 0
  return discountType === 'percent' ? ht * (discountValue / 100) : discountValue
}

function totalTTC(doc) {
  const ht = itemsTotalHT(JSON.parse(doc.items))
  const discounted = Math.max(0, ht - discountAmount(ht, doc.discount_type, doc.discount_value))
  return discounted * (1 + doc.vat_rate / 100)
}

// Repose sur le plus grand numéro déjà attribué cette année POUR CETTE
// ÉQUIPE (pas un simple COUNT(*)) — un COUNT se désynchronise dès qu'il
// existe des documents hors du format "préfixe+année" (anciens numéros
// "DEV-0000X" d'avant ce format, ou des lignes supprimées comptées quand
// même), et finit par régénérer un numéro déjà pris ("UNIQUE constraint
// failed" observé en prod). La colonne `number` est UNIQUE au niveau de
// TOUTE la base (pas une contrainte composite par équipe), donc le prochain
// numéro doit être cherché tous équipes confondues, jamais scopé par
// team_id — sinon deux équipes qui démarrent chacune "à 1" se percutent sur
// le même D2026-00001 (vécu en testant l'isolation multi-équipe).
function nextNumber(kind) {
  const prefix = kind === 'devis' ? 'D' : 'F'
  const year = new Date().getFullYear()
  const row = db
    .prepare(`SELECT number FROM documents WHERE kind = ? AND number LIKE ? ORDER BY CAST(substr(number, -5) AS INTEGER) DESC LIMIT 1`)
    .get(kind, `${prefix}${year}-%`)
  const last = row ? parseInt(row.number.slice(-5), 10) : 0
  return `${prefix}${year}-${String(last + 1).padStart(5, '0')}`
}

// `greeting` vient du prénom client saisi par un admin/technicien — jamais
// digne de confiance dans un contexte HTML brut (un nom du style
// `<img src=x onerror=...>` s'exécuterait chez le destinataire de l'email).
// `intro`/`outro`, eux, sont construits par le code lui-même (avec du <strong>
// volontaire) et ne passent pas par ce filtre.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

// Email avec un vrai bouton d'action (pas juste un lien texte nu) — style
// inline requis pour un rendu correct dans les clients mail (Gmail, Outlook…
// n'appliquent pas de <style> externe).
function emailHtml({ greeting, intro, ctaLabel, ctaLink, payLabel, payLink, outro, brandName, pixel }) {
  return wrapEmail({
    brandName: brandName ?? '',
    preheader: intro.replace(/<[^>]+>/g, ''),
    bodyHtml: `
      <p>Bonjour ${escapeHtml(greeting)},</p>
      <p>${intro}</p>
      ${ctaButton(ctaLabel, ctaLink)}
      ${payLink ? payButton(payLabel, payLink) : ''}
      ${outro ? `<p>${outro}</p>` : ''}
      ${fallbackLink(ctaLink)}
      ${pixel ?? ''}`,
  })
}

// L'équipe est le premier filtre, avant tout le reste : un document d'une
// autre équipe est refusé même pour un admin, même s'il en est le créateur
// (impossible en pratique, mais gardé strict par principe).
function canAccess(caller, sessionId, doc) {
  if (doc.team_id !== caller.team_id) return false
  if (caller.role === 'admin') return true
  // « Devis et factures » retiré : aucun accès. Secrétariat (ou technicien avec « toute l'équipe ») : tout.
  if (!can(caller, 'documents')) return false
  if (seesAllDocuments(caller)) return true
  if (doc.created_by === sessionId) return true
  if (doc.technicien_id && doc.technicien_id === caller.technicien_id) return true
  if (doc.intervention_id) {
    const i = db.prepare('SELECT technicien_id FROM interventions WHERE id = ?').get(doc.intervention_id)
    if (i && i.technicien_id === caller.technicien_id) return true
  }
  return false
}


// Un document a-t-il déjà quitté la maison ? (envoyé au client par e-mail, signé ou payé) : ses montants
// ne bougent alors plus qu'avec l'autorisation « Modifier les montants d'un document déjà envoyé ».
function alreadySent(doc) {
  if (doc.signed_at || doc.status === 'signe' || doc.status === 'payee') return true
  return Boolean(db.prepare("SELECT 1 FROM document_emails WHERE document_id = ? AND status = 'envoye' LIMIT 1").get(doc.id))
}

// Remise / majoration : refusée sans l'autorisation, ou au-delà du plafond du compte (en % du montant HT).
// Un administrateur n'a aucune limite ; un technicien non plus, sauf si un plafond lui a été fixé.
function discountError(caller, items, discountType, discountValue) {
  if (caller.role === 'admin' || !Number(discountValue)) return null
  if (!can(caller, 'discount')) return 'Tu n’as pas l’autorisation d’accorder une remise ou une majoration : demande à l’administrateur.'
  const ht = items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0)
  const amount = Math.abs(discountType === 'percent' ? ht * (Number(discountValue) / 100) : Number(discountValue))
  const percent = ht > 0 ? (amount / ht) * 100 : 100
  const max = maxDiscount(caller)
  if (max === Infinity) return null
  return percent > max + 0.0001
    ? `Remise ou majoration de ${percent.toFixed(0)} % : au-delà de ton plafond (${max} %). À faire valider par l'administrateur.`
    : null
}

const euroText = (n) => `${n.toFixed(2).replace('.', ',')} €`
const docLabel = (d) => `${d.kind === 'devis' ? 'le devis' : 'la facture'} ${d.number}`
const docOf = (d) => `${d.kind === 'devis' ? 'du devis' : 'de la facture'} ${d.number}`

// Adresse de l'app vue du client (https derrière le proxy de l'hébergeur) — pour
// les liens de paiement, qui doivent toujours être en https en production.
function publicBaseUrl(req) {
  const proto = String(req.get('x-forwarded-proto') ?? req.protocol)
    .split(',')[0]
    .trim()
  return req.get('host') ? `${proto}://${req.get('host')}` : process.env.PUBLIC_URL
}

// Ouverture d'un email de devis/facture (image invisible, voir emailTracking.mjs).
documentsRouter.get('/m/:id/o.gif', (req, res) => {
  if (/^[0-9a-f-]{36}$/i.test(req.params.id)) recordOpen(req.params.id)
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private')
  res.type('image/gif').send(PIXEL_GIF)
})

documentsRouter.get('/token/:token', (req, res) => {
  const row = db.prepare('SELECT * FROM documents WHERE public_token = ? AND deleted_at IS NULL').get(req.params.token)
  if (!row) return res.status(404).json({ error: 'Document introuvable' })
  // Arrivée depuis le bouton de l'email : le client a bien cliqué.
  if (typeof req.query.m === 'string') recordClick(row.id, req.query.m)
  // Coordonnées de l'entreprise émettrice, pour que le PDF affiché au client
  // soit exactement celui de l'entreprise (elles figurent de toute façon sur
  // le document) — sans elles, la page affichait des valeurs par défaut.
  const c = companyForTeam(row.team_id)
  res.json({
    ...toApi(row),
    company: {
      name: c.name,
      legalForm: c.legalForm,
      address: c.address,
      siret: c.siret,
      vatNumber: c.vatNumber,
      naf: c.naf,
      vatRegime: c.vatRegime,
      phone: c.phone,
      email: c.email,
      logoUrl: c.logoUrl,
      // Mentions obligatoires imprimées sur le document (CGV, pied de page).
      capital: c.capital,
      registration: c.registration,
      insurance: c.insurance,
      mediator: c.mediator,
      devisFee: c.devisFee,
    },
  })
})

// Signature client — pour un devis, ça vaut acceptation (change le statut) ;
// pour une facture, ça atteste juste la remise/réception des travaux (le
// statut de paiement n'est pas concerné, seule la preuve de signature est
// enregistrée), courant en dépannage : le client signe sur le téléphone du
// technicien juste après l'intervention. Route publique (lien client, pas de
// session) — le team_id vient donc du document lui-même, pas d'un caller.
documentsRouter.post('/:id/sign', (req, res) => {
  const { signatureData } = req.body ?? {}
  const row = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(req.params.id)
  if (!row) return res.status(404).json({ error: 'Document introuvable' })

  if (row.kind === 'devis') {
    if (!['brouillon', 'envoye'].includes(row.status)) {
      return res.status(400).json({ error: 'Ce devis ne peut plus être signé' })
    }
    db.prepare('UPDATE documents SET status=?, signed_at=?, signature_data=? WHERE id=?').run('signe', now(), signatureData, row.id)
  } else {
    db.prepare('UPDATE documents SET signed_at=?, signature_data=? WHERE id=?').run(now(), signatureData, row.id)
  }

  const updated = db.prepare('SELECT * FROM documents WHERE id = ?').get(row.id)
  const total = totalTTC(updated)
  notifyAdmin(
    updated.team_id,
    row.kind === 'devis' ? 'devis_signe' : 'facture_signee',
    row.kind === 'devis' ? '✅ Devis accepté' : '✍️ Facture signée',
    `${`${updated.client_first_name ?? ''} ${updated.client_last_name ?? ''}`.trim() || 'Ton client'} vient de signer ${
      row.kind === 'devis' ? 'le devis' : 'la facture'
    } ${updated.number} de ${total.toFixed(2).replace('.', ',')} €.`,
    { document_id: updated.id },
  )

  broadcast('documents_changed', {}, updated.team_id)
  res.json(toApi(updated))
})

documentsRouter.use(requireAuth)

// Un compte sans « Devis et factures » n'a accès qu'à ce que ses autres autorisations demandent
// (fichier clients, documents d'une fiche).
documentsRouter.use((req, res, next) => {
  const c = req.caller
  if (can(c, 'documents')) return next()
  const ok =
    req.path === '/clients' || req.path === '/search-clients'
      ? can(c, 'clients')
      : req.path.startsWith('/by-intervention/')
        ? c.role === 'secretariat' && can(c, 'interventions')
        : false
  return ok ? next() : res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })
})

documentsRouter.post('/:id/relance', externalActionLimiter, async (req, res) => {
  const doc = db.prepare("SELECT * FROM documents WHERE id = ? AND kind = 'facture'").get(req.params.id)
  if (!doc) return res.status(404).json({ error: 'Facture introuvable' })
  if (!canAccess(req.caller, req.sessionId, doc)) return res.status(403).json({ error: 'Accès refusé' })
  if (doc.status !== 'emise') return res.status(400).json({ error: 'Cette facture est déjà payée' })
  if (!doc.email) return res.status(400).json({ error: "Le client n'a pas d'email renseigné" })

  const baseUrl = `${req.protocol}://${req.get('host')}`
  const emailId = startEmail(doc, 'relance')
  const link = trackedLink(`${baseUrl}/facture/${doc.public_token}`, emailId)
  const ttc = totalTTC(doc).toFixed(2)

  try {
    const pdfBuffer = generateDocumentPdfBuffer(toApi(doc))
    await sendMail({
      to: doc.email,
      fromName: companyName(doc.team_id),
      subject: `Rappel — Facture ${doc.number} en attente de paiement`,
      html: emailHtml({
        brandName: companyName(doc.team_id),
        greeting: doc.client_first_name,
        intro: `Nous n'avons pas encore reçu le règlement de votre facture <strong>${doc.number}</strong> (${ttc} € TTC), jointe à cet email.`,
        ctaLabel: doc.signature_data ? 'Consulter la facture' : 'Consulter et signer la facture',
        ctaLink: link,
        outro: 'Merci de bien vouloir régulariser dans les meilleurs délais.',
        pixel: trackingPixel(baseUrl, emailId),
      }),
      attachments: [{ filename: `${doc.number}.pdf`, content: pdfBuffer }],
    })
    db.prepare('UPDATE documents SET relance_count = relance_count + 1, last_relance_at = ? WHERE id = ?').run(now(), doc.id)
    finishEmail(emailId)
    audit(req, { action: 'document.relance', entity: 'document', id: doc.id, summary: `Relance ${docOf(doc)} (${euroText(totalTTC(doc))})` })
    res.json(toApi(db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id)))
  } catch (e) {
    finishEmail(emailId, e)
    console.log(`[mail] envoi du document ${doc.number} échoué : ${e.message}`)
    res.status(500).json({ error: e.message })
  }
})

// Email avec le PDF joint (pas seulement un lien) + un bouton d'action clair
// vers la page publique — signature pour un devis, consultation/signature
// pour une facture (les deux sont désormais signables à distance).
documentsRouter.post('/:id/email', externalActionLimiter, async (req, res) => {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)
  if (!doc) return res.status(404).json({ error: 'Document introuvable' })
  if (!canAccess(req.caller, req.sessionId, doc)) return res.status(403).json({ error: 'Accès refusé' })
  if (!doc.email) return res.status(400).json({ error: "Le client n'a pas d'email renseigné" })

  const path = doc.kind === 'devis' ? 'signer' : 'facture'
  const baseUrl = `${req.protocol}://${req.get('host')}`
  const emailId = startEmail(doc, 'envoi')
  const link = trackedLink(`${baseUrl}/${path}/${doc.public_token}`, emailId)
  const label = doc.kind === 'devis' ? 'devis' : 'facture'
  const ttc = totalTTC(doc).toFixed(2)
  const alreadySigned = !!doc.signature_data
  const ctaLabel =
    doc.kind === 'devis'
      ? alreadySigned
        ? 'Consulter le devis'
        : 'Consulter et signer le devis'
      : alreadySigned
        ? 'Consulter la facture'
        : 'Consulter et signer la facture'

  // 4 scénarios distincts (Réglages → Emails) : un devis pas encore signé
  // n'appelle pas le même texte qu'une facture déjà réglée. Pour une
  // facture, "acquittée" se base sur le statut de paiement, pas sur la
  // signature (qui, pour une facture, n'atteste que la remise des travaux —
  // voir le commentaire sur /:id/sign plus haut).
  const scenarioKey =
    doc.kind === 'devis' ? (alreadySigned ? 'devisSigne' : 'devis') : doc.status === 'payee' ? 'factureAcquittee' : 'facture'
  const emailTexts = { ...DEFAULT_EMAIL_TEXTS, ...(getSetting('emailTexts', doc.team_id) ?? {}) }
  const introText = fillEmailText(emailTexts[scenarioKey], {
    numero: doc.number,
    montant: ttc,
    client: doc.client_first_name,
    entreprise: companyName(doc.team_id),
  })

  // Devis : un lien de paiement est créé tout seul (si PayPal ou Stripe est
  // relié) et devient le bouton « Payer » de l'e-mail. Jamais bloquant : sans
  // lien, l'e-mail part comme avant.
  const payLink =
    doc.kind === 'devis'
      ? await paymentLinkForDocument(doc, totalTTC(doc), req.caller.user_id, { baseUrl: publicBaseUrl(req) })
      : null

  try {
    const pdfBuffer = generateDocumentPdfBuffer(toApi(doc))
    await sendMail({
      to: doc.email,
      fromName: companyName(doc.team_id),
      subject: `Votre ${label} ${companyName(doc.team_id)} — ${doc.number}`,
      html: emailHtml({
        brandName: companyName(doc.team_id),
        greeting: doc.client_first_name,
        intro: introText,
        ctaLabel,
        ctaLink: link,
        payLabel: payLink ? `Payer ${ttc.replace('.', ',')} € en ligne` : undefined,
        payLink: payLink?.url,
        pixel: trackingPixel(baseUrl, emailId),
      }),
      attachments: [{ filename: `${doc.number}.pdf`, content: pdfBuffer }],
    })
    finishEmail(emailId)
    audit(req, { action: 'document.send', entity: 'document', id: doc.id, summary: `Envoi ${docOf(doc)} à ${doc.email} (${euroText(totalTTC(doc))})` })
    res.json({ ok: true, emailId })
  } catch (e) {
    finishEmail(emailId, e)
    console.log(`[mail] envoi du document ${doc.number} échoué : ${e.message}`)
    res.status(500).json({ error: e.message })
  }
})

// Emails envoyés pour ce document, avec ouverture / clic (onglet Historique).
documentsRouter.get('/:id/emails', (req, res) => {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)
  if (!doc) return res.status(404).json({ error: 'Document introuvable' })
  if (!canAccess(req.caller, req.sessionId, doc)) return res.status(403).json({ error: 'Accès refusé' })
  res.json(emailsForDocument(doc.id))
})

documentsRouter.get('/', (req, res) => {
  const kind = req.query.kind === 'facture' ? 'facture' : 'devis'
  // La liste affiche la ville de chaque document : la sienne, sinon celle de sa fiche
  // (la plupart des devis/factures n'ont pas de ville propre mais viennent d'une fiche).
  const rows =
    seesAllDocuments(req.caller)
      ? db
          .prepare(
            `SELECT d.*, COALESCE(NULLIF(d.city, ''), i.city) AS list_city FROM documents d
             LEFT JOIN interventions i ON i.id = d.intervention_id
             WHERE d.kind = ? AND d.team_id = ? AND d.deleted_at IS NULL ORDER BY d.created_at DESC`,
          )
          .all(kind, req.caller.team_id)
      : db
          .prepare(
            `SELECT d.*, COALESCE(NULLIF(d.city, ''), i.city) AS list_city FROM documents d
             LEFT JOIN interventions i ON i.id = d.intervention_id
             WHERE d.kind = ? AND d.team_id = ? AND d.deleted_at IS NULL
               AND (d.created_by = ? OR i.technicien_id = ? OR d.technicien_id = ?)
             ORDER BY d.created_at DESC`,
          )
          .all(kind, req.caller.team_id, req.sessionId, req.caller.technicien_id, req.caller.technicien_id)
  res.json(rows.map(({ list_city: city, ...row }) => toListApi({ ...row, city: city || row.city })))
})

documentsRouter.get('/unpaid', (req, res) => {
  const rows =
    seesAllDocuments(req.caller)
      ? db
          .prepare(
            "SELECT * FROM documents WHERE kind = 'facture' AND status = 'emise' AND team_id = ? AND deleted_at IS NULL ORDER BY created_at DESC",
          )
          .all(req.caller.team_id)
      : db
          .prepare(
            `SELECT d.* FROM documents d
             LEFT JOIN interventions i ON i.id = d.intervention_id
             WHERE d.kind = 'facture' AND d.status = 'emise' AND d.team_id = ? AND d.deleted_at IS NULL
               AND (i.technicien_id = ? OR d.technicien_id = ?)
             ORDER BY d.created_at DESC`,
          )
          .all(req.caller.team_id, req.caller.technicien_id, req.caller.technicien_id)
  res.json(rows.map(toListApi))
})

// Devis/factures déjà créés à partir d'une intervention donnée — affichés
// directement sur sa fiche pour que le technicien/admin les retrouve sans
// avoir à chercher dans la liste globale.
documentsRouter.get('/by-intervention/:interventionId', (req, res) => {
  const intervention = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.interventionId)
  if (!intervention || intervention.team_id !== req.caller.team_id) {
    return res.status(404).json({ error: 'Intervention introuvable' })
  }
  const office = isStaff(req.caller) && (can(req.caller, 'documents') || can(req.caller, 'interventions'))
  if (!office && !seesAllDocuments(req.caller) && !seesAllFiches(req.caller) && intervention.technicien_id !== req.caller.technicien_id) {
    return res.status(403).json({ error: 'Accès refusé' })
  }

  // Un technicien qui voit toutes les fiches ne voit pour autant que les devis et factures auxquels il a droit.
  const rows = db
    .prepare('SELECT * FROM documents WHERE intervention_id = ? AND deleted_at IS NULL ORDER BY created_at DESC')
    .all(req.params.interventionId)
    .filter((d) => office || canAccess(req.caller, req.sessionId, d))

  // Devis/factures faits sans passer par la fiche (un technicien les crée de son côté) : rapprochés
  // d'après le même nom de client et la même adresse. Marqués « auto_matched » pour que l'écran le dise.
  const matched = matchUnlinkedDocuments(req.caller.team_id)
  const extra = [...matched.entries()]
    .filter(([, m]) => m.interventionId === req.params.interventionId)
    .map(([docId]) => db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(docId))
    .filter((d) => d && canAccess(req.caller, req.sessionId, d))
    .map((d) => ({ ...d, auto_matched: true }))

  res.json([...rows, ...extra].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(({ auto_matched, ...d }) => ({ ...toListApi(d), ...(auto_matched ? { auto_matched: true } : {}) })))
})

// Regroupe tous les devis/factures par client (téléphone comme identifiant
// principal — c'est ce qui varie le moins d'un document à l'autre pour un
// même client ; à défaut, nom + adresse) pour un suivi de la relation client
// dans le temps, pas juste document par document. Admin uniquement : c'est
// une vue transverse sur toute l'activité, pas un besoin terrain technicien.
documentsRouter.get('/clients', requirePermission('clients'), (req, res) => {
  const rows = db
    .prepare('SELECT * FROM documents WHERE team_id = ? AND deleted_at IS NULL ORDER BY created_at DESC')
    .all(req.caller.team_id)
  const clients = new Map()

  for (const row of rows) {
    const name = `${row.client_first_name} ${row.client_last_name}`.trim()
    const phone = (row.phone ?? '').trim()
    // Même client quel que soit le format du numéro (06 12 34 56 78 / 0612345678).
    const key = clientPhoneKey(phone) || `${name.toLowerCase()}|${(row.address ?? '').trim().toLowerCase()}`
    if (!key || key === '|') continue

    if (!clients.has(key)) {
      clients.set(key, {
        key,
        name: name || 'Client sans nom',
        phone: phone || null,
        address: row.address ?? null,
        devis_count: 0,
        facture_count: 0,
        ca_paye: 0,
        ca_du: 0,
        last_activity: row.created_at,
        document_ids: [],
      })
    }
    const c = clients.get(key)
    if (row.kind === 'devis') c.devis_count += 1
    if (row.kind === 'facture') {
      c.facture_count += 1
      const total = totalTTC(row)
      if (row.status === 'payee') c.ca_paye += total
      else c.ca_du += total
    }
    if (row.created_at > c.last_activity) c.last_activity = row.created_at
    c.document_ids.push(row.id)
    // Le nom/l'adresse le plus RÉCENT l'emporte (coordonnées mises à jour) —
    // les lignes sont déjà triées created_at DESC donc le premier passage
    // pour cette clé est déjà le plus récent, rien à faire de plus.
  }

  const list = Array.from(clients.values())
    .map(({ document_ids, ...c }) => ({ ...c, total_documents: document_ids.length }))
    .sort((a, b) => (b.last_activity > a.last_activity ? 1 : -1))

  res.json(list)
})

// Recherche de client déjà connu (nom/téléphone/adresse) pour préremplir un
// nouveau devis/facture sans ressaisir ses coordonnées — accessible aux
// techniciens aussi (pas juste l'admin), mais limité à leurs propres
// documents/interventions pour eux, comme le reste des routes documents.
documentsRouter.get('/search-clients', (req, res) => {
  const q = String(req.query.q ?? '')
    .trim()
    .toLowerCase()
  if (!q) return res.json([])

  const rows =
    seesAllDocuments(req.caller) || can(req.caller, 'clients')
      ? db.prepare('SELECT * FROM documents WHERE team_id = ? AND deleted_at IS NULL ORDER BY created_at DESC').all(req.caller.team_id)
      : db
          .prepare(
            `SELECT d.* FROM documents d
             LEFT JOIN interventions i ON i.id = d.intervention_id
             WHERE d.team_id = ? AND d.deleted_at IS NULL AND (d.created_by = ? OR i.technicien_id = ? OR d.technicien_id = ?)
             ORDER BY d.created_at DESC`,
          )
          .all(req.caller.team_id, req.sessionId, req.caller.technicien_id, req.caller.technicien_id)

  const latestByKey = new Map()
  for (const row of rows) {
    const name = `${row.client_first_name} ${row.client_last_name}`.trim()
    const phone = (row.phone ?? '').trim()
    // Même client quel que soit le format du numéro (06 12 34 56 78 / 0612345678).
    const key = clientPhoneKey(phone) || `${name.toLowerCase()}|${(row.address ?? '').trim().toLowerCase()}`
    if (!key || key === '|') continue
    if (latestByKey.has(key)) continue
    latestByKey.set(key, {
      key,
      firstName: row.client_first_name,
      lastName: row.client_last_name,
      phone: row.phone,
      address: row.address,
      postalCode: row.postal_code,
      city: row.city,
      email: row.email,
    })
  }

  const results = Array.from(latestByKey.values())
    .filter((c) => `${c.firstName} ${c.lastName} ${c.phone ?? ''} ${c.address ?? ''}`.toLowerCase().includes(q))
    .slice(0, 8)

  res.json(results)
})

// Journal des encaissements en ligne (Stripe) — toutes les factures payées
// via un lien de paiement, avec le technicien associé à l'intervention
// d'origine quand elle existe. Admin uniquement, vue transverse.
documentsRouter.get('/payments', requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT d.*, i.technicien_id AS intervention_technicien_id, t.first_name AS tech_first_name, t.last_name AS tech_last_name
       FROM documents d
       LEFT JOIN interventions i ON i.id = d.intervention_id
       LEFT JOIN technicians t ON t.id = i.technicien_id
       WHERE d.kind = 'facture' AND d.stripe_payment_id IS NOT NULL AND d.team_id = ? AND d.deleted_at IS NULL
       ORDER BY d.paid_at DESC`,
    )
    .all(req.caller.team_id)

  res.json(
    rows.map((r) => ({
      id: r.id,
      number: r.number,
      client_name: `${r.client_first_name} ${r.client_last_name}`.trim(),
      amount: totalTTC(r),
      payment_method: r.payment_method,
      stripe_payment_id: r.stripe_payment_id,
      paid_at: r.paid_at,
      technicien_name: r.tech_first_name ? `${r.tech_first_name} ${r.tech_last_name}` : null,
      status: r.status,
    })),
  )
})

documentsRouter.get('/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(req.params.id)
  if (!row || !canAccess(req.caller, req.sessionId, row)) return res.status(404).json({ error: 'Document introuvable' })
  res.json(toApi(row))
})

// Facture générée à partir de ce devis, s'il y en a une — pour l'afficher
// dans l'onglet Historique du devis (lien vers la facture, pas seulement
// l'inverse).
documentsRouter.get('/:id/converted-to', (req, res) => {
  const devis = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)
  if (!devis || !canAccess(req.caller, req.sessionId, devis)) return res.status(404).json({ error: 'Document introuvable' })
  const facture = db
    .prepare("SELECT * FROM documents WHERE kind = 'facture' AND source_devis_id = ? ORDER BY created_at ASC LIMIT 1")
    .get(req.params.id)
  res.json(facture ? toApi(facture) : null)
})

// « Génération automatique » (admin) : brouillon de devis à partir du message
// d'un technicien — rien n'est enregistré ici, le devis est créé ensuite par
// la route de création habituelle, une fois relu.
documentsRouter.post('/ai-draft', requirePermission('documents'), requirePermission('ai_devis'), externalActionLimiter, async (req, res) => {
  try {
    res.json(await draftDevisFromText(req.caller.team_id, req.body?.text, req.body?.catalog))
  } catch (e) {
    if (e.status === 400) return res.status(400).json({ error: e.message })
    console.log(`[devis ia] ${e.message}`)
    res.status(502).json({ error: 'La génération a échoué, réessaie dans un instant.' })
  }
})

// Un devis démarre en brouillon (à valider/signer). Une facture créée
// directement (sans passer par un devis) est émise tout de suite — c'est
// une vente ponctuelle déjà réalisée, pas quelque chose à faire accepter.
documentsRouter.post('/', (req, res) => {
  const b = req.body ?? {}

  // Sans ce contrôle, un compte pouvait créer un devis/facture rattaché à
  // l'intervention_id d'une AUTRE équipe (deviné ou connu) — canAccess()
  // bloque bien la lecture croisée du document lui-même (il garde le
  // team_id du créateur), mais /:id/convert fait ensuite
  // `UPDATE interventions SET status='facturee' WHERE id = intervention_id`
  // sans revérifier l'équipe : ça aurait permis de modifier le statut d'une
  // intervention appartenant à une équipe totalement différente — une
  // altération de données inter-équipe, pas juste une fuite de lecture.
  if (b.interventionId) {
    const intervention = db.prepare('SELECT id, team_id FROM interventions WHERE id = ?').get(b.interventionId)
    if (!intervention || intervention.team_id !== req.caller.team_id) {
      return res.status(400).json({ error: 'Intervention introuvable dans cette équipe' })
    }
  }

  const discountProblem = discountError(req.caller, validItems(b.items ?? []), b.discountType === 'percent' ? 'percent' : 'amount', b.discountValue)
  if (discountProblem) return res.status(403).json({ error: discountProblem })

  const kind = b.kind === 'facture' ? 'facture' : 'devis'
  const status = kind === 'facture' ? 'emise' : 'brouillon'
  const id = uuid()
  const items = JSON.stringify(validItems(b.items ?? []))

  db.prepare(
    `INSERT INTO documents
      (id, kind, number, intervention_id, client_first_name, client_last_name, phone, address, postal_code, city, email,
       items, vat_rate, notes, issue_date, validity_date, due_date, discount_type, discount_value,
       status, photos_before, photos_after, public_token, team_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)`,
  ).run(
    id,
    kind,
    nextNumber(kind),
    b.interventionId ?? null,
    b.clientFirstName ?? '',
    b.clientLastName ?? '',
    b.phone ?? null,
    b.address ?? null,
    fixPostal(req.caller.team_id, b.city, b.postalCode) ?? null,
    b.city ?? null,
    b.email ?? null,
    items,
    b.vatRate ?? 10,
    b.notes ?? null,
    now().slice(0, 10),
    b.validityDate ?? null,
    b.dueDate ?? null,
    b.discountType === 'percent' ? 'percent' : 'amount',
    b.discountValue ?? 0,
    status,
    JSON.stringify(b.photosBefore ?? []),
    uuid(),
    req.caller.team_id,
    req.sessionId,
    now(),
  )
  setDocumentTechnicien(id, documentTechnicien(req.caller, b.interventionId ?? null))

  // Une facture créée directement (pas via un devis signé, voir /:id/convert
  // plus bas qui fait déjà ce même UPDATE) doit faire passer l'intervention
  // liée à "facturee" — sinon elle reste invisible dans les stats par
  // technicien/secteur (calculées sur le statut de l'intervention, pas sur
  // l'existence de la facture) alors que le client a bien été facturé.
  if (kind === 'facture' && b.interventionId) {
    db.prepare("UPDATE interventions SET status = 'facturee', completed_at = COALESCE(completed_at, ?) WHERE id = ?").run(now(), b.interventionId)
  }

  const created = db.prepare('SELECT * FROM documents WHERE id = ?').get(id)
  audit(req, { action: 'document.create', entity: 'document', id, summary: `Création ${docOf(created)} (${euroText(totalTTC(created))})`, details: { total: totalTTC(created) } })
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json(toApi(created))
})

documentsRouter.patch('/:id', (req, res) => {
  const b = req.body ?? {}
  const existing = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(req.params.id)
  if (!existing || !canAccess(req.caller, req.sessionId, existing)) {
    return res.status(404).json({ error: 'Document introuvable' })
  }

  // Montants : ce qui change le total (articles, TVA, remise). Un compte secrétariat ne le touche pas sur un
  // document déjà envoyé / signé / payé, et sa remise reste sous son plafond.
  const oldItems = JSON.parse(existing.items)
  const newItems = b.items ? validItems(b.items) : oldItems
  const newDiscountType = b.discountType === 'percent' || b.discountType === 'amount' ? b.discountType : existing.discount_type
  const newDiscountValue = b.discountValue ?? existing.discount_value
  const newVat = b.vatRate ?? existing.vat_rate
  const moneyChanged =
    JSON.stringify(newItems) !== JSON.stringify(oldItems) ||
    Number(newVat) !== Number(existing.vat_rate) ||
    newDiscountType !== existing.discount_type ||
    Number(newDiscountValue) !== Number(existing.discount_value)
  if (req.caller.role !== 'admin' && moneyChanged) {
    if (alreadySent(existing) && !can(req.caller, 'documents_sent')) {
      return res.status(403).json({
        error: 'Ce document est déjà envoyé : seules les coordonnées du client peuvent être corrigées. Pour changer les montants, demande à l’administrateur.',
      })
    }
    const discountChanged = newDiscountType !== existing.discount_type || Number(newDiscountValue) !== Number(existing.discount_value)
    const problem = discountChanged ? discountError(req.caller, newItems, newDiscountType, newDiscountValue) : null
    if (problem) return res.status(403).json({ error: problem })
  }
  const totalBefore = totalTTC(existing)

  db.prepare(
    `UPDATE documents SET client_first_name=?, client_last_name=?, phone=?, address=?, postal_code=?, city=?, email=?,
     items=?, vat_rate=?, notes=?, issue_date=?, validity_date=?, due_date=?, discount_type=?, discount_value=?,
     photos_before=?, photos_after=? WHERE id=?`,
  ).run(
    b.clientFirstName ?? existing.client_first_name,
    b.clientLastName ?? existing.client_last_name,
    b.phone ?? existing.phone,
    b.address ?? existing.address,
    fixPostal(existing.team_id, b.city ?? existing.city, b.postalCode ?? existing.postal_code),
    b.city ?? existing.city,
    b.email ?? existing.email,
    b.items ? JSON.stringify(validItems(b.items)) : existing.items,
    b.vatRate ?? existing.vat_rate,
    b.notes ?? existing.notes,
    b.issueDate ?? existing.issue_date,
    b.validityDate ?? existing.validity_date,
    b.dueDate ?? existing.due_date,
    b.discountType === 'percent' || b.discountType === 'amount' ? b.discountType : existing.discount_type,
    b.discountValue ?? existing.discount_value,
    b.photosBefore ? JSON.stringify(b.photosBefore) : existing.photos_before,
    b.photosAfter ? JSON.stringify(b.photosAfter) : existing.photos_after,
    req.params.id,
  )

  const updatedDoc = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)
  if (moneyChanged) {
    const totalAfter = totalTTC(updatedDoc)
    // Un document déjà envoyé dont le montant change est ce qu'on veut retrouver ensuite : toujours tracé.
    auditCollapse(req, {
      action: alreadySent(existing) ? 'document.amount_after_send' : 'document.update',
      entity: 'document',
      id: existing.id,
      summary: (first) => `Modification ${docOf(existing)} : ${euroText(first ?? totalBefore)} → ${euroText(totalAfter)}`,
      details: { before: totalBefore, after: totalAfter },
    })
  }
  // Les autres appareils (liste des devis/factures, fiche client, tableaux de bord…) se mettent à jour.
  broadcast('documents_changed', {}, existing.team_id)
  res.json(toApi(updatedDoc))
})

documentsRouter.post('/:id/convert', (req, res) => {
  const devis = db.prepare("SELECT * FROM documents WHERE id = ? AND kind = 'devis' AND deleted_at IS NULL").get(req.params.id)
  if (!devis || !canAccess(req.caller, req.sessionId, devis)) return res.status(404).json({ error: 'Devis introuvable' })
  if (devis.status !== 'signe') {
    return res.status(400).json({ error: 'Seul un devis signé peut être transformé en facture' })
  }

  const id = uuid()
  const dueDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  db.prepare(
    `INSERT INTO documents
      (id, kind, number, intervention_id, client_first_name, client_last_name, phone, address, postal_code, city, email,
       items, vat_rate, notes, issue_date, due_date, discount_type, discount_value, photos_before,
       photos_after, status, public_token, source_devis_id, team_id, created_by, created_at)
     VALUES (?, 'facture', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'emise', ?, ?, ?, ?, ?)`,
  ).run(
    id,
    nextNumber('facture'),
    devis.intervention_id,
    devis.client_first_name,
    devis.client_last_name,
    devis.phone,
    devis.address,
    devis.postal_code,
    devis.city,
    devis.email,
    devis.items,
    devis.vat_rate,
    devis.notes,
    now().slice(0, 10),
    dueDate,
    devis.discount_type,
    devis.discount_value,
    devis.photos_before,
    uuid(),
    devis.id,
    devis.team_id,
    req.sessionId,
    now(),
  )
  setDocumentTechnicien(id, documentTechnicien(req.caller, devis.intervention_id, devis.technicien_id))

  if (devis.intervention_id) {
    db.prepare("UPDATE interventions SET status = 'facturee', completed_at = COALESCE(completed_at, ?) WHERE id = ?").run(now(), devis.intervention_id)
  }

  const facture = db.prepare('SELECT * FROM documents WHERE id = ?').get(id)
  const total = totalTTC(facture)
  notifyAdmin(
    facture.team_id,
    'facture_creee',
    '🧾 Facture à encaisser',
    `La facture ${facture.number} de ${`${facture.client_first_name ?? ''} ${facture.client_last_name ?? ''}`.trim() || 'ton client'} (${total
      .toFixed(2)
      .replace('.', ',')} €) est prête à être encaissée.`,
    { document_id: facture.id },
  )

  audit(req, { action: 'document.convert', entity: 'document', id: facture.id, summary: `Facture ${facture.number} créée depuis le devis ${devis.number} (${euroText(totalTTC(facture))})` })
  broadcast('documents_changed', {}, facture.team_id)
  res.json(toApi(facture))
})

documentsRouter.post('/:id/pay', (req, res) => {
  // Marquer « payée » à la main (espèces, chèque…) est ce qui permet de faire disparaître de l'argent :
  // réservé à l'administrateur, sauf autorisation expresse donnée à un compte secrétariat.
  if (!can(req.caller, 'mark_paid')) {
    return res.status(403).json({ error: 'Seul l’administrateur peut marquer une facture comme payée. Un paiement PayPal se marque tout seul.' })
  }
  const { paymentMethod, paidAt } = req.body ?? {}
  const existing = db.prepare("SELECT * FROM documents WHERE id = ? AND kind = 'facture' AND deleted_at IS NULL").get(req.params.id)
  if (!existing || !canAccess(req.caller, req.sessionId, existing)) {
    return res.status(404).json({ error: 'Facture introuvable' })
  }

  // paidAt : juste une date (YYYY-MM-DD) saisie par l'utilisateur — complétée
  // à midi UTC pour que l'affichage (toujours en date seule, jamais l'heure)
  // ne puisse pas glisser d'un jour selon le fuseau de lecture. Sans valeur
  // fournie, l'heure réelle de la validation comme avant.
  const paidAtIso = paidAt ? `${paidAt}T12:00:00.000Z` : now()

  db.prepare("UPDATE documents SET status='payee', paid_at=?, payment_method=? WHERE id=?").run(paidAtIso, paymentMethod, req.params.id)
  audit(req, { action: 'document.pay', entity: 'document', id: existing.id, summary: `Paiement enregistré à la main sur la facture ${existing.number} (${euroText(totalTTC(existing))}, ${paymentMethod || 'moyen non précisé'})`, details: { method: paymentMethod ?? null } })

  broadcast('documents_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)))
})

// Annule un paiement enregistré par erreur — remet la facture à "emise",
// efface la date/le moyen de paiement.
documentsRouter.post('/:id/unpay', (req, res) => {
  if (!can(req.caller, 'mark_paid')) {
    return res.status(403).json({ error: 'Seul l’administrateur peut annuler un paiement.' })
  }
  const existing = db.prepare("SELECT * FROM documents WHERE id = ? AND kind = 'facture' AND deleted_at IS NULL").get(req.params.id)
  if (!existing || !canAccess(req.caller, req.sessionId, existing)) {
    return res.status(404).json({ error: 'Facture introuvable' })
  }

  db.prepare("UPDATE documents SET status='emise', paid_at=NULL, payment_method=NULL WHERE id=?").run(req.params.id)
  audit(req, { action: 'document.unpay', entity: 'document', id: existing.id, summary: `Paiement annulé sur la facture ${existing.number} (${euroText(totalTTC(existing))})` })

  broadcast('documents_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)))
})

documentsRouter.post('/:id/duplicate', (req, res) => {
  const src = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(req.params.id)
  if (!src || !canAccess(req.caller, req.sessionId, src)) return res.status(403).json({ error: 'Accès refusé' })

  const id = uuid()
  db.prepare(
    `INSERT INTO documents
      (id, kind, number, intervention_id, client_first_name, client_last_name, phone, address, postal_code, city, email,
       items, vat_rate, notes, issue_date, validity_date, due_date, discount_type, discount_value,
       status, photos_before, photos_after, public_token, team_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)`,
  ).run(
    id,
    src.kind,
    nextNumber(src.kind),
    src.intervention_id,
    src.client_first_name,
    src.client_last_name,
    src.phone,
    src.address,
    src.postal_code,
    src.city,
    src.email,
    src.items,
    src.vat_rate,
    src.notes,
    now().slice(0, 10),
    src.validity_date,
    src.due_date,
    src.discount_type,
    src.discount_value,
    src.kind === 'devis' ? 'brouillon' : 'emise',
    src.photos_before,
    uuid(),
    src.team_id,
    req.sessionId,
    now(),
  )
  setDocumentTechnicien(id, documentTechnicien(req.caller, src.intervention_id, src.technicien_id))

  broadcast('documents_changed', {}, src.team_id)
  res.json(toApi(db.prepare('SELECT * FROM documents WHERE id = ?').get(id)))
})

// Suppression douce (admin) ou demande de suppression (technicien) : un
// admin supprime directement (passe dans la corbeille) ; un technicien ne
// fait que DEMANDER la suppression d'un devis/facture — il reste visible
// (grisé, "en attente") tant qu'un admin n'a pas confirmé. Une fiche encore
// totalement vide (aucun client, aucun article — brouillon abandonné) part
// toujours directement, quel que soit le rôle : rien à perdre, pas besoin
// de confirmation. Un technicien n'a jamais le droit de demander la
// suppression d'une intervention, seulement d'un devis/facture (contrôlé
// par la route dédiée aux interventions, pas celle-ci).
documentsRouter.delete('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(req.params.id)
  if (!existing || !canAccess(req.caller, req.sessionId, existing)) {
    return res.status(403).json({ error: 'Accès refusé' })
  }

  const isEmpty =
    !existing.client_first_name?.trim() && !existing.client_last_name?.trim() && JSON.parse(existing.items || '[]').length === 0

  if (req.caller.role === 'admin' || isEmpty) {
    db.prepare('UPDATE documents SET deleted_at = ?, deletion_requested_at = NULL, deletion_requested_by = NULL WHERE id = ?').run(
      now(),
      req.params.id,
    )
    if (!isEmpty) audit(req, { action: 'document.delete', entity: 'document', id: existing.id, summary: `Suppression ${docOf(existing)} (${euroText(totalTTC(existing))})` })
  } else {
    audit(req, { action: 'document.delete_request', entity: 'document', id: existing.id, summary: `Demande de suppression ${docOf(existing)} (${euroText(totalTTC(existing))})` })
    db.prepare('UPDATE documents SET deletion_requested_at = ?, deletion_requested_by = ? WHERE id = ?').run(
      now(),
      req.sessionId,
      req.params.id,
    )
  }
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)))
})

// Le technicien qui a demandé la suppression annule sa propre demande (bouton
// "Récupérer") — un admin peut aussi l'utiliser pour refuser une demande.
documentsRouter.post('/:id/cancel-deletion-request', (req, res) => {
  const existing = db.prepare('SELECT * FROM documents WHERE id = ? AND deletion_requested_at IS NOT NULL').get(req.params.id)
  if (!existing || !canAccess(req.caller, req.sessionId, existing)) {
    return res.status(404).json({ error: 'Aucune demande de suppression en cours' })
  }
  // Annuler une demande de suppression : son auteur, ou l'administrateur (qui la refuse). Un compte
  // secrétariat ne peut pas faire disparaître la demande d'un technicien.
  if (req.caller.role !== 'admin' && existing.deletion_requested_by !== req.sessionId) {
    return res.status(403).json({ error: 'Seul l’administrateur ou l’auteur de la demande peut l’annuler.' })
  }
  db.prepare('UPDATE documents SET deletion_requested_at = NULL, deletion_requested_by = NULL WHERE id = ?').run(req.params.id)
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)))
})

// Admin confirme une demande de suppression faite par un technicien — le
// document part alors vraiment dans la corbeille.
documentsRouter.post('/:id/confirm-deletion', requireAdmin, (req, res) => {
  const existing = db
    .prepare('SELECT * FROM documents WHERE id = ? AND deletion_requested_at IS NOT NULL AND team_id = ?')
    .get(req.params.id, req.caller.team_id)
  if (!existing) return res.status(404).json({ error: 'Aucune demande de suppression en cours' })
  db.prepare('UPDATE documents SET deleted_at = ?, deletion_requested_at = NULL, deletion_requested_by = NULL WHERE id = ?').run(
    now(),
    req.params.id,
  )
  audit(req, { action: 'document.delete', entity: 'document', id: existing.id, summary: `Suppression confirmée ${docOf(existing)} (${euroText(totalTTC(existing))})` })
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json({ ok: true })
})

// Corbeille — admin uniquement : vue transverse sur tout ce que SON équipe a
// supprimé, pour repérer un geste malheureux et pouvoir revenir dessus.
documentsRouter.get('/trash/list', requireAdmin, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM documents WHERE deleted_at IS NOT NULL AND team_id = ? ORDER BY deleted_at DESC')
    .all(req.caller.team_id)
  res.json(rows.map(toListApi))
})

documentsRouter.post('/trash/restore-all', requireAdmin, (req, res) => {
  db.prepare('UPDATE documents SET deleted_at = NULL WHERE deleted_at IS NOT NULL AND team_id = ?').run(req.caller.team_id)
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json({ ok: true })
})

documentsRouter.delete('/trash/purge-all', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM documents WHERE deleted_at IS NOT NULL AND team_id = ?').run(req.caller.team_id)
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json({ ok: true })
})

documentsRouter.post('/:id/restore', requireAdmin, (req, res) => {
  const existing = db
    .prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NOT NULL AND team_id = ?')
    .get(req.params.id, req.caller.team_id)
  if (!existing) return res.status(404).json({ error: 'Document introuvable dans la corbeille' })
  db.prepare('UPDATE documents SET deleted_at = NULL WHERE id = ?').run(req.params.id)
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id)))
})

documentsRouter.delete('/:id/permanent', requireAdmin, (req, res) => {
  const existing = db
    .prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NOT NULL AND team_id = ?')
    .get(req.params.id, req.caller.team_id)
  if (!existing) return res.status(404).json({ error: 'Document introuvable dans la corbeille' })
  db.prepare('DELETE FROM documents WHERE id = ?').run(req.params.id)
  audit(req, { action: 'document.permanent_delete', entity: 'document', id: existing.id, summary: `Suppression définitive ${docOf(existing)} (${euroText(totalTTC(existing))})` })
  broadcast('documents_changed', {}, req.caller.team_id)
  res.json({ ok: true })
})

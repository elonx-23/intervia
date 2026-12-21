import { Router } from 'express'

import { requireAdmin, requireAuth } from '../auth.mjs'
import { db } from '../db.mjs'
import { matchUnlinkedDocuments } from '../documentMatch.mjs'

// Journal d'activité et contrôles — l'administrateur seul les voit.
export const auditRouter = Router()
auditRouter.use(requireAuth, requireAdmin)

const parse = (s) => {
  try {
    return s ? JSON.parse(s) : null
  } catch {
    return null
  }
}

// Le journal, du plus récent au plus ancien. Filtres : personne, type d'action (« document. » = toutes les
// actions sur les documents), texte, période (jours de Paris), et « before » pour charger la suite.
auditRouter.get('/', (req, res) => {
  const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 100))
  const where = ['team_id = ?']
  const args = [req.caller.team_id]
  if (req.query.user) {
    where.push('user_id = ?')
    args.push(String(req.query.user))
  }
  if (req.query.action) {
    where.push('action LIKE ?')
    args.push(`${String(req.query.action).replace(/[%_]/g, '')}%`)
  }
  if (req.query.q) {
    where.push('summary LIKE ?')
    args.push(`%${String(req.query.q).replace(/[%_]/g, '')}%`)
  }
  if (req.query.from) {
    where.push('at >= ?')
    args.push(`${String(req.query.from)}T00:00:00.000Z`)
  }
  if (req.query.to) {
    where.push('at <= ?')
    args.push(`${String(req.query.to)}T23:59:59.999Z`)
  }
  if (req.query.before) {
    where.push('at < ?')
    args.push(String(req.query.before))
  }
  const rows = db.prepare(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY at DESC LIMIT ?`).all(...args, limit + 1)
  const people = db
    .prepare("SELECT DISTINCT user_id, user_name, role FROM audit_log WHERE team_id = ? AND user_id IS NOT NULL ORDER BY user_name")
    .all(req.caller.team_id)
  res.json({
    items: rows.slice(0, limit).map((r) => ({ id: r.id, at: r.at, userId: r.user_id, userName: r.user_name, role: r.role, action: r.action, entity: r.entity, entityId: r.entity_id, summary: r.summary, details: parse(r.details), ip: r.ip })),
    hasMore: rows.length > limit,
    people,
  })
})

const DAY = 86400000
const euro = (n) => `${n.toFixed(2).replace('.', ',')} €`

function totalTTC(doc) {
  const items = JSON.parse(doc.items || '[]')
  const ht = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0)
  const remise = doc.discount_value ? (doc.discount_type === 'percent' ? ht * (doc.discount_value / 100) : doc.discount_value) : 0
  return Math.max(0, ht - remise) * (1 + doc.vat_rate / 100)
}

// Contrôles : ce qui mérite que l'administrateur jette un œil, calculé à la demande.
// niveau « alerte » = à regarder ; « info » = à connaître.
auditRouter.get('/controls', (req, res) => {
  const teamId = req.caller.team_id
  const since30 = new Date(Date.now() - 30 * DAY).toISOString()
  const out = []

  // 1. Fiches terminées depuis plus de 2 jours sans aucune facture (ni liée, ni au même nom et même adresse).
  const matched = new Set([...matchUnlinkedDocuments(teamId).values()].filter((m) => m.kind === 'facture').map((m) => m.interventionId))
  const billedLinked = new Set(
    db.prepare("SELECT DISTINCT intervention_id AS id FROM documents WHERE team_id = ? AND kind = 'facture' AND deleted_at IS NULL AND intervention_id IS NOT NULL").all(teamId).map((r) => r.id),
  )
  const doneBefore = new Date(Date.now() - 2 * DAY).toISOString()
  const unbilled = db
    .prepare(
      `SELECT i.id, i.reference, i.client_first_name, i.client_last_name, i.address, i.status, i.completed_at, i.created_at,
              TRIM(COALESCE(t.first_name, '') || ' ' || COALESCE(t.last_name, '')) AS technicien
       FROM interventions i LEFT JOIN technicians t ON t.id = i.technicien_id
       WHERE i.team_id = ? AND i.status IN ('terminee', 'validee') AND COALESCE(i.completed_at, i.created_at) < ?
       ORDER BY COALESCE(i.completed_at, i.created_at)`,
    )
    .all(teamId, doneBefore)
    .filter((i) => !billedLinked.has(i.id) && !matched.has(i.id))
  out.push({
    key: 'sans_facture',
    level: 'alerte',
    title: 'Fiches terminées sans facture',
    hint: 'Terminées depuis plus de 2 jours et aucune facture au même nom / à la même adresse : travail fait mais pas facturé ?',
    count: unbilled.length,
    items: unbilled.slice(0, 50).map((i) => ({
      label: `${i.reference} — ${`${i.client_first_name ?? ''} ${i.client_last_name ?? ''}`.trim() || 'client sans nom'}`,
      detail: [i.address, i.technicien].filter(Boolean).join(' · '),
      at: i.completed_at ?? i.created_at,
      link: `/interventions/${i.id}`,
    })),
  })

  // 2 à 5 : ce que le journal a retenu ces 30 jours.
  const fromLog = (key, level, title, hint, actions) => {
    const marks = actions.map(() => '?').join(', ')
    const rows = db
      .prepare(`SELECT * FROM audit_log WHERE team_id = ? AND action IN (${marks}) AND at >= ? ORDER BY at DESC`)
      .all(teamId, ...actions, since30)
    out.push({
      key,
      level,
      title,
      hint,
      count: rows.length,
      items: rows.slice(0, 50).map((r) => ({
        label: r.summary,
        detail: `${r.user_name || 'Inconnu'}${r.role ? ` (${r.role === 'secretariat' ? 'secrétariat' : r.role})` : ''}`,
        at: r.at,
        link: r.entity === 'document' ? null : r.entity === 'intervention' ? `/interventions/${r.entity_id}` : null,
      })),
    })
  }
  fromLog('montants_apres_envoi', 'alerte', 'Montants modifiés après envoi', 'Un devis ou une facture déjà envoyé au client dont le total a changé (30 derniers jours).', ['document.amount_after_send'])
  fromLog('paiements_main', 'alerte', 'Paiements enregistrés à la main', 'Espèces, chèque… : à rapprocher de l’argent réellement encaissé (30 derniers jours).', ['document.pay', 'document.unpay'])
  fromLog('suppressions', 'alerte', 'Suppressions', 'Documents et fiches supprimés ou dont la suppression est demandée (30 derniers jours).', ['document.delete', 'document.delete_request', 'document.permanent_delete', 'intervention.delete'])
  fromLog('reattributions', 'info', 'Fiches réattribuées', 'Une fiche qui change de technicien (30 derniers jours).', ['intervention.reassign'])

  // 6. Factures tirées d'un devis dont le montant a baissé depuis.
  const lowered = db
    .prepare(
      `SELECT f.*, d.number AS devis_number, d.items AS d_items, d.vat_rate AS d_vat, d.discount_type AS d_dtype, d.discount_value AS d_dvalue
       FROM documents f JOIN documents d ON d.id = f.source_devis_id
       WHERE f.team_id = ? AND f.kind = 'facture' AND f.deleted_at IS NULL AND f.created_at >= ?`,
    )
    .all(teamId, since30)
    .map((f) => ({ f, devisTotal: totalTTC({ items: f.d_items, vat_rate: f.d_vat, discount_type: f.d_dtype, discount_value: f.d_dvalue }), total: totalTTC(f) }))
    .filter((x) => x.devisTotal - x.total > 1)
  out.push({
    key: 'facture_inferieure_devis',
    level: 'alerte',
    title: 'Factures inférieures au devis signé',
    hint: 'Le client a signé un montant, la facture en demande moins (30 derniers jours).',
    count: lowered.length,
    items: lowered.slice(0, 50).map((x) => ({
      label: `Facture ${x.f.number} : ${euro(x.total)} au lieu de ${euro(x.devisTotal)} (devis ${x.f.devis_number})`,
      detail: `${`${x.f.client_first_name ?? ''} ${x.f.client_last_name ?? ''}`.trim() || 'client sans nom'}`,
      at: x.f.created_at,
      link: `/factures/${x.f.id}/modifier`,
    })),
  })

  // 7. Demandes de suppression en attente de ta décision.
  const pending = db
    .prepare("SELECT id, kind, number, client_first_name, client_last_name, deletion_requested_at FROM documents WHERE team_id = ? AND deletion_requested_at IS NOT NULL AND deleted_at IS NULL ORDER BY deletion_requested_at DESC")
    .all(teamId)
  out.push({
    key: 'demandes_suppression',
    level: 'alerte',
    title: 'Suppressions à valider',
    hint: 'Un compte demande la suppression de ces documents : à toi de confirmer ou de refuser.',
    count: pending.length,
    items: pending.map((d) => ({
      label: `${d.kind === 'devis' ? 'Devis' : 'Facture'} ${d.number}`,
      detail: `${`${d.client_first_name ?? ''} ${d.client_last_name ?? ''}`.trim() || 'client sans nom'}`,
      at: d.deletion_requested_at,
      link: `/${d.kind === 'devis' ? 'devis' : 'factures'}/${d.id}/modifier`,
    })),
  })

  res.json({ generatedAt: new Date().toISOString(), controls: out })
})

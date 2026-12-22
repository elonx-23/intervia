import { Router } from 'express'

import { formatFrenchPhone } from '../contactCheck.mjs'

import { db, now, uuid } from '../db.mjs'
import { requireAdmin, requireAuth } from '../auth.mjs'
import { audit, auditCollapse } from '../audit.mjs'
import { can, isStaff, requirePermission, seesAllFiches } from '../permissions.mjs'
import { assignFiche, assignmentText, scheduleOf } from '../assignment.mjs'
import { fixPostal } from '../postalFix.mjs'
import { notifyTechnicien } from '../notify.mjs'

import { broadcast } from '../events.mjs'
import { matchUnlinkedDocuments } from '../documentMatch.mjs'

export const interventionsRouter = Router()
interventionsRouter.use(requireAuth)

// MAX plutôt que COUNT : un COUNT désynchronise dès qu'une référence ne
// matche plus le motif attendu (déjà vécu sur la numérotation des devis/
// factures — voir documents.mjs). La colonne `reference` est UNIQUE au
// niveau de TOUTE la base (pas une contrainte composite par équipe), donc le
// prochain numéro doit être cherché tous équipes confondues, jamais scopé
// par team_id — sinon deux équipes qui démarrent chacune "à 1" se
// percutent sur le même INT-00001 (UNIQUE constraint failed).
export function nextReference() {
  const rows = db.prepare("SELECT reference FROM interventions WHERE reference LIKE 'INT-%'").all()
  let max = 0
  for (const r of rows) {
    const n = parseInt(r.reference.slice(-5), 10)
    if (!isNaN(n) && n > max) max = n
  }
  return 'INT-' + String(max + 1).padStart(5, '0')
}

function toApi(row) {
  let notes = null
  try {
    notes = row.intake_notes ? JSON.parse(row.intake_notes) : null
  } catch {
    notes = null
  }
  const s = scheduleOf(row.id)
  return {
    ...row,
    photos: JSON.parse(row.photos),
    intake_notes: notes,
    scheduled_at: s?.starts_at ?? null,
    scheduled_all_day: Boolean(s?.all_day),
    scheduled_event_id: s?.id ?? null,
    scheduled_relance_at: s?.client_relance_at ?? null,
  }
}

const isMine = (caller, row) => Boolean(caller.technicien_id) && row.technicien_id === caller.technicien_id
// Agir sur une fiche (photos, état) : la sienne, le bureau, ou un technicien qui voit et modifie toutes les fiches.
const canWork = (caller, row) => isStaff(caller) || isMine(caller, row) || (seesAllFiches(caller) && can(caller, 'interventions'))

// Classement des fiches (onglets de la liste) :
//   terminee  : une facture existe au nom du client (rattachée à la fiche, ou
//               même téléphone / même nom, émise après la fiche) ;
//   en_cours  : un devis a été commencé à partir de la fiche ;
//   envoyee   : fiche complète envoyée sur WhatsApp, ou technicien attribué ;
//   a_envoyer : rien de tout ça encore.
const digits = (v) => String(v ?? '').replace(/\D/g, '').replace(/^33/, '0')
const fullName = (f, l) => `${f ?? ''} ${l ?? ''}`.trim().toLowerCase().replace(/\s+/g, ' ')

function withStages(teamId, rows) {
  const fiche = new Set(
    db
      .prepare("SELECT DISTINCT intervention_id AS id FROM intervention_shares WHERE team_id = ? AND mode = 'fiche'")
      .all(teamId)
      .map((r) => r.id),
  )
  const devis = new Set(
    db
      .prepare("SELECT DISTINCT intervention_id AS id FROM documents WHERE team_id = ? AND kind = 'devis' AND deleted_at IS NULL AND intervention_id IS NOT NULL")
      .all(teamId)
      .map((r) => r.id),
  )
  const factures = db
    .prepare(
      "SELECT intervention_id, client_first_name, client_last_name, phone, created_at FROM documents WHERE team_id = ? AND kind = 'facture' AND deleted_at IS NULL",
    )
    .all(teamId)
  const byIntervention = new Set(factures.map((f) => f.intervention_id).filter(Boolean))
  // Devis/factures faits sans lien avec la fiche mais au même nom et à la même adresse : comptés aussi.
  for (const { interventionId, kind } of matchUnlinkedDocuments(teamId).values()) (kind === 'devis' ? devis : byIntervention).add(interventionId)

  return rows.map((i) => {
    const phone = digits(i.phone)
    const name = fullName(i.client_first_name, i.client_last_name)
    const billed =
      i.status === 'facturee' ||
      byIntervention.has(i.id) ||
      factures.some(
        (f) =>
          f.created_at >= i.created_at &&
          ((phone.length >= 9 && digits(f.phone) === phone) || (name.length > 2 && fullName(f.client_first_name, f.client_last_name) === name)),
      )
    const stage = billed
      ? 'terminee'
      : devis.has(i.id)
        ? 'en_cours'
        : fiche.has(i.id) || i.technicien_id || i.taken_by_contact_id
          ? 'envoyee'
          : 'a_envoyer'
    return { ...i, stage }
  })
}

// Un compte secrétariat sans « fiches » ni « distribution » n'a rien à faire ici.
interventionsRouter.use((req, res, next) => {
  const c = req.caller
  if (c?.role === 'secretariat' && !can(c, 'interventions') && !can(c, 'dispatch')) return res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })
  next()
})

interventionsRouter.get('/', (req, res) => {
  const rows =
    seesAllFiches(req.caller)
      ? db.prepare('SELECT * FROM interventions WHERE team_id = ? ORDER BY created_at DESC').all(req.caller.team_id)
      : db
          .prepare('SELECT * FROM interventions WHERE team_id = ? AND technicien_id = ? ORDER BY created_at DESC')
          .all(req.caller.team_id, req.caller.technicien_id)
  res.json(withStages(req.caller.team_id, rows).map(toApi))
})

interventionsRouter.get('/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)
  if (!row || row.team_id !== req.caller.team_id) return res.status(404).json({ error: 'Intervention introuvable' })
  if (!seesAllFiches(req.caller) && !isMine(req.caller, row)) {
    return res.status(403).json({ error: 'Accès refusé' })
  }
  res.json(toApi(row))
})

interventionsRouter.post('/', requirePermission('interventions'), (req, res) => {
  const b = req.body ?? {}
  // Un technicien qui crée une fiche sans pouvoir distribuer la crée pour lui.
  if (req.caller.role === 'technicien' && !b.technicienId && !can(req.caller, 'dispatch')) b.technicienId = req.caller.technicien_id
  // Attribuer à quelqu'un d'autre dès la création = distribuer : même autorisation que « attribuer ».
  if (b.technicienId && b.technicienId !== req.caller.technicien_id && !can(req.caller, 'dispatch')) return res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })

  // Sans cette vérification, un admin pouvait assigner directement une
  // intervention (avec notification push) à un technicien d'une AUTRE
  // équipe en devinant/connaissant son id — même contrôle que POST /:id/assign,
  // qui l'a déjà (trouvé en auditant la cohérence entre les deux routes).
  if (b.technicienId) {
    const tech = db.prepare('SELECT id, team_id FROM technicians WHERE id = ?').get(b.technicienId)
    if (!tech || tech.team_id !== req.caller.team_id) {
      return res.status(400).json({ error: 'Technicien introuvable dans cette équipe' })
    }
  }

  const id = uuid()
  const status = b.technicienId ? 'assignee' : 'en_attente'
  const assignedAt = b.technicienId ? now() : null

  db.prepare(
    `INSERT INTO interventions
      (id, reference, client_first_name, client_last_name, phone, address, postal_code, city, floor, access_codes,
       intervention_type, description, amount, status, technicien_id, team_id, photos, reminder_count, created_by,
       created_at, assigned_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 0, ?, ?, ?)`,
  ).run(
    id,
    nextReference(),
    b.clientFirstName ?? '',
    b.clientLastName ?? '',
    formatFrenchPhone(b.phone) ?? null,
    b.address ?? null,
    fixPostal(req.caller.team_id, b.city, b.postalCode) ?? null,
    b.city ?? null,
    b.floor ?? null,
    b.accessCodes ?? null,
    b.interventionType ?? '',
    b.description ?? null,
    b.amount ?? null,
    status,
    b.technicienId ?? null,
    req.caller.team_id,
    req.sessionId,
    now(),
    assignedAt,
  )

  // Pas de notification à soi-même pour la fiche qu'on vient de créer.
  if (b.technicienId && b.technicienId !== req.caller.technicien_id) {
    notifyTechnicien(
      b.technicienId,
      req.caller.team_id,
      'intervention_assignee',
      '🔧 Nouvelle intervention pour toi',
      assignmentText(`${b.clientFirstName ?? ''} ${b.clientLastName ?? ''}`, b.interventionType, b.address),
      { intervention_id: id, address: b.address },
    )
  }

  audit(req, {
    action: 'intervention.create',
    entity: 'intervention',
    id,
    summary: `Création de la fiche de ${`${b.clientFirstName ?? ''} ${b.clientLastName ?? ''}`.trim() || 'client sans nom'}${b.address ? ` (${b.address})` : ''}${b.technicienId ? ' attribuée à un technicien' : ''}`,
  })
  broadcast('interventions_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM interventions WHERE id = ?').get(id)))
})

interventionsRouter.patch('/:id', requirePermission('interventions'), (req, res) => {
  const b = req.body ?? {}
  const existing = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)
  if (!existing || existing.team_id !== req.caller.team_id) {
    return res.status(404).json({ error: 'Intervention introuvable' })
  }
  if (!seesAllFiches(req.caller) && !isMine(req.caller, existing)) return res.status(403).json({ error: 'Accès refusé' })

  db.prepare(
    `UPDATE interventions SET client_first_name=?, client_last_name=?, phone=?, address=?, postal_code=?, city=?,
     floor=?, access_codes=?, intervention_type=?, description=?, amount=? WHERE id=?`,
  ).run(
    b.clientFirstName ?? existing.client_first_name,
    b.clientLastName ?? existing.client_last_name,
    b.phone !== undefined ? formatFrenchPhone(b.phone) : existing.phone,
    b.address ?? existing.address,
    fixPostal(existing.team_id, b.city ?? existing.city, b.postalCode ?? existing.postal_code),
    b.city ?? existing.city,
    b.floor ?? existing.floor,
    b.accessCodes ?? existing.access_codes,
    b.interventionType ?? existing.intervention_type,
    b.description ?? existing.description,
    b.amount ?? existing.amount,
    req.params.id,
  )

  const after = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)
  const watched = [
    ['client_first_name', 'prénom'],
    ['client_last_name', 'nom'],
    ['phone', 'téléphone'],
    ['address', 'adresse'],
    ['postal_code', 'code postal'],
    ['city', 'ville'],
    ['amount', 'montant'],
  ]
  const changes = watched.filter(([col]) => String(existing[col] ?? '') !== String(after[col] ?? '')).map(([col, label]) => ({ label, from: existing[col] ?? '', to: after[col] ?? '' }))
  if (changes.length > 0) {
    auditCollapse(req, {
      action: 'intervention.update',
      entity: 'intervention',
      id: existing.id,
      summary: `Fiche ${existing.reference} modifiée : ${changes.map((c) => `${c.label} « ${c.from || '—'} » → « ${c.to || '—'} »`).join(' ; ')}`.slice(0, 380),
      details: { changes },
    })
  }
  broadcast('interventions_changed', {}, req.caller.team_id)
  res.json(toApi(after))
})

// Photos prises sur le terrain (avant/après réparation) — le technicien
// assigné peut les ajouter, pas seulement l'admin, contrairement au reste de
// la fiche (client, adresse…) qui reste en lecture seule pour lui.
interventionsRouter.post('/:id/photos', (req, res) => {
  const { photos } = req.body ?? {}
  if (!Array.isArray(photos)) return res.status(400).json({ error: 'Photos invalides' })

  const existing = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)
  if (!existing || existing.team_id !== req.caller.team_id) {
    return res.status(404).json({ error: 'Intervention introuvable' })
  }
  if (!canWork(req.caller, existing)) {
    return res.status(403).json({ error: 'Accès refusé' })
  }

  db.prepare('UPDATE interventions SET photos=? WHERE id=?').run(JSON.stringify(photos), req.params.id)
  broadcast('interventions_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)))
})

interventionsRouter.delete('/:id', requireAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)
  if (!existing || existing.team_id !== req.caller.team_id) {
    return res.status(404).json({ error: 'Intervention introuvable' })
  }
  db.prepare('DELETE FROM interventions WHERE id = ?').run(req.params.id)
  audit(req, {
    action: 'intervention.delete',
    entity: 'intervention',
    id: existing.id,
    summary: `Suppression de la fiche ${existing.reference} (${`${existing.client_first_name ?? ''} ${existing.client_last_name ?? ''}`.trim() || 'client sans nom'}, ${existing.address ?? 'sans adresse'})`,
  })
  broadcast('interventions_changed', {}, req.caller.team_id)
  res.json({ ok: true })
})

interventionsRouter.post('/:id/assign', requirePermission('dispatch'), (req, res) => {
  const { technicienId } = req.body ?? {}
  const existing = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)
  if (!existing || existing.team_id !== req.caller.team_id) {
    return res.status(404).json({ error: 'Intervention introuvable' })
  }
  const tech = db.prepare('SELECT * FROM technicians WHERE id = ?').get(technicienId)
  if (!tech || tech.team_id !== req.caller.team_id) {
    return res.status(400).json({ error: 'Technicien introuvable dans cette équipe' })
  }
  res.json(toApi(assignFiche(req, existing, tech)))
})

const STATUSES = ['en_attente', 'assignee', 'acceptee', 'en_cours', 'terminee', 'validee', 'facturee']
const STATUS_TIMESTAMP_COLUMN = {
  acceptee: 'accepted_at',
  en_cours: 'started_at',
  terminee: 'completed_at',
  validee: 'validated_at',
}

interventionsRouter.post('/:id/status', (req, res) => {
  const { status } = req.body ?? {}
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Statut invalide' })

  const existing = db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)
  if (!existing || existing.team_id !== req.caller.team_id) {
    return res.status(404).json({ error: 'Intervention introuvable' })
  }
  if (!canWork(req.caller, existing)) {
    return res.status(403).json({ error: 'Accès refusé' })
  }
  // Le bureau qui change l'état d'une fiche (terminée, facturée…) à la place du technicien : tracé.
  if ((isStaff(req.caller) || !isMine(req.caller, existing)) && status !== existing.status) {
    audit(req, { action: 'intervention.status', entity: 'intervention', id: existing.id, summary: `Fiche ${existing.reference} : ${existing.status} → ${status}` })
  }

  const col = STATUS_TIMESTAMP_COLUMN[status]
  if (col) {
    db.prepare(`UPDATE interventions SET status=?, ${col}=? WHERE id=?`).run(status, now(), req.params.id)
  } else {
    db.prepare('UPDATE interventions SET status=? WHERE id=?').run(status, req.params.id)
  }

  broadcast('interventions_changed', {}, req.caller.team_id)
  res.json(toApi(db.prepare('SELECT * FROM interventions WHERE id = ?').get(req.params.id)))
})

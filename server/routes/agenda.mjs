import { Router } from 'express'

import { requireAuth } from '../auth.mjs'
import { audit } from '../audit.mjs'
import { db, now, uuid } from '../db.mjs'
import { broadcast } from '../events.mjs'
import { can } from '../permissions.mjs'

// Agenda interne : rendez-vous, interventions et poses programmées, relances de paiement, rappels… avec un rappel
// par notification à la personne qui a enregistré l'événement (et au technicien concerné).
// L'administrateur et le secrétariat (autorisation « planning ») voient et gèrent l'agenda de toute l'équipe ;
// un technicien voit ce qui le concerne et ses propres événements.
db.exec(`
  CREATE TABLE IF NOT EXISTS agenda_events (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'rdv',
    title TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    ends_at TEXT,
    all_day INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'prevu',
    client_name TEXT,
    phone TEXT,
    location TEXT,
    notes TEXT,
    technicien_id TEXT,
    intervention_id TEXT,
    document_id TEXT,
    remind_minutes INTEGER,
    remind_at TEXT,
    reminded_at TEXT,
    created_by TEXT,
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_agenda_team_start ON agenda_events (team_id, starts_at);
  CREATE INDEX IF NOT EXISTS idx_agenda_remind ON agenda_events (remind_at, reminded_at);
`)

export const agendaRouter = Router()
agendaRouter.use(requireAuth)

export const KINDS = ['rdv', 'intervention', 'pose', 'relance_paiement', 'rappel', 'autre']
const STATUSES = ['prevu', 'fait', 'annule']
// Avance du rappel, en minutes (0 = à l'heure). null = pas de rappel.
export const REMINDERS = [0, 5, 15, 30, 60, 120, 1440, 2880]

const teamWide = (caller) => caller.role === 'admin' || (caller.role === 'secretariat' && can(caller, 'planning'))
const fullName = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ').trim() || c.email || ''

// Un compte secrétariat sans « planning » n'a pas d'agenda ; un technicien a le sien.
agendaRouter.use((req, res, next) => {
  if (req.caller.role === 'secretariat' && !can(req.caller, 'planning')) {
    return res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })
  }
  next()
})

// ---------- Jours de Paris ----------
function parisOffsetMs(t) {
  const d = new Date(t)
  return new Date(d.toLocaleString('en-US', { timeZone: 'Europe/Paris' })) - new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }))
}
function parisMidnightIso(day) {
  const [y, m, d] = day.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d)
  return new Date(guess - parisOffsetMs(guess)).toISOString()
}
const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''))

// Instant du rappel : l'heure de début moins l'avance ; pour un événement « toute la journée », 8 h le matin du jour.
function remindAtFor(startsAt, allDay, minutes) {
  if (minutes === null || minutes === undefined) return null
  const start = new Date(startsAt)
  if (Number.isNaN(start.getTime())) return null
  const base = allDay ? start.getTime() + 8 * 3600000 : start.getTime()
  return new Date(base - minutes * 60000).toISOString()
}

function view(r, names) {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    allDay: Boolean(r.all_day),
    status: r.status,
    clientName: r.client_name ?? '',
    phone: r.phone ?? '',
    location: r.location ?? '',
    notes: r.notes ?? '',
    technicienId: r.technicien_id,
    technicienName: r.technicien_id ? (names.tech.get(r.technicien_id) ?? '') : '',
    interventionId: r.intervention_id,
    interventionRef: r.intervention_id ? (names.intervention(r.intervention_id)?.reference ?? null) : null,
    documentId: r.document_id,
    documentKind: r.document_id ? (names.document(r.document_id)?.kind ?? null) : null,
    documentNumber: r.document_id ? (names.document(r.document_id)?.number ?? null) : null,
    remindMinutes: r.remind_minutes,
    remindedAt: r.reminded_at,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
  }
}

function lookups(teamId) {
  const tech = new Map(db.prepare('SELECT id, first_name, last_name FROM technicians WHERE team_id = ?').all(teamId).map((t) => [t.id, `${t.first_name} ${t.last_name}`.trim()]))
  const interventionStmt = db.prepare('SELECT reference FROM interventions WHERE id = ? AND team_id = ?')
  const documentStmt = db.prepare('SELECT kind, number FROM documents WHERE id = ? AND team_id = ?')
  return { tech, intervention: (id) => interventionStmt.get(id, teamId), document: (id) => documentStmt.get(id, teamId) }
}

// Qui peut lire / modifier cet événement.
function canTouch(caller, ev) {
  if (ev.team_id !== caller.team_id) return false
  if (teamWide(caller)) return true
  return ev.created_by === caller.user_id || (caller.technicien_id && ev.technicien_id === caller.technicien_id)
}

// ---------- Lecture ----------
agendaRouter.get('/', (req, res) => {
  const from = isDay(req.query.from) ? String(req.query.from) : now().slice(0, 10)
  const to = isDay(req.query.to) ? String(req.query.to) : addDays(from, 30)
  const start = parisMidnightIso(from)
  const end = parisMidnightIso(addDays(to, 1))
  const rows = db
    .prepare('SELECT * FROM agenda_events WHERE team_id = ? AND starts_at < ? AND COALESCE(ends_at, starts_at) >= ? ORDER BY starts_at, created_at')
    .all(req.caller.team_id, end, start)
    .filter((r) => canTouch(req.caller, r))
  const names = lookups(req.caller.team_id)
  res.json({ events: rows.map((r) => view(r, names)), canSeeAll: teamWide(req.caller) })
})

// Un événement précis (lien d'un rappel).
agendaRouter.get('/:id', (req, res) => {
  const ev = db.prepare('SELECT * FROM agenda_events WHERE id = ?').get(req.params.id)
  if (!ev || !canTouch(req.caller, ev)) return res.status(404).json({ error: 'Événement introuvable' })
  res.json(view(ev, lookups(ev.team_id)))
})

// ---------- Écriture ----------
// Valide et normalise les champs envoyés ; renvoie { error } ou { values }.
function clean(req, existing = null) {
  const b = req.body ?? {}
  const pick = (key, fallback) => (b[key] !== undefined ? b[key] : fallback)
  const title = String(pick('title', existing?.title) ?? '').trim()
  if (!title) return { error: 'Donne un titre à l’événement.' }
  const kind = pick('kind', existing?.kind ?? 'rdv')
  if (!KINDS.includes(kind)) return { error: 'Type d’événement inconnu.' }
  const status = pick('status', existing?.status ?? 'prevu')
  if (!STATUSES.includes(status)) return { error: 'Statut inconnu.' }
  const startsAt = pick('startsAt', existing?.starts_at)
  if (!startsAt || Number.isNaN(Date.parse(startsAt))) return { error: 'Date de début invalide.' }
  const allDay = Boolean(pick('allDay', existing ? Boolean(existing.all_day) : false))
  let endsAt = pick('endsAt', existing?.ends_at ?? null)
  if (endsAt && Number.isNaN(Date.parse(endsAt))) return { error: 'Date de fin invalide.' }
  if (endsAt && Date.parse(endsAt) < Date.parse(startsAt)) return { error: 'La fin doit suivre le début.' }
  if (!endsAt && !allDay) endsAt = new Date(Date.parse(startsAt) + 3600000).toISOString() // une heure par défaut
  let remind = pick('remindMinutes', existing ? existing.remind_minutes : 30)
  if (remind === '' || remind === undefined) remind = null
  if (remind !== null && !REMINDERS.includes(Number(remind))) return { error: 'Rappel invalide.' }
  remind = remind === null ? null : Number(remind)

  let technicienId = pick('technicienId', existing?.technicien_id ?? null) || null
  // Un technicien ne planifie que pour lui.
  if (req.caller.role === 'technicien') technicienId = req.caller.technicien_id
  if (technicienId) {
    const t = db.prepare('SELECT team_id FROM technicians WHERE id = ?').get(technicienId)
    if (!t || t.team_id !== req.caller.team_id) return { error: 'Technicien introuvable dans cette équipe.' }
  }
  const linkOk = (table, id) => !id || db.prepare(`SELECT team_id FROM ${table} WHERE id = ?`).get(id)?.team_id === req.caller.team_id
  const interventionId = pick('interventionId', existing?.intervention_id ?? null) || null
  const documentId = pick('documentId', existing?.document_id ?? null) || null
  if (!linkOk('interventions', interventionId)) return { error: 'Fiche introuvable dans cette équipe.' }
  if (!linkOk('documents', documentId)) return { error: 'Document introuvable dans cette équipe.' }

  const text = (key, max) => String(pick(key, existing ? (existing[{ clientName: 'client_name', phone: 'phone', location: 'location', notes: 'notes' }[key]] ?? '') : '') ?? '').trim().slice(0, max)
  return {
    values: {
      title: title.slice(0, 160),
      kind,
      status,
      starts_at: new Date(startsAt).toISOString(),
      ends_at: endsAt ? new Date(endsAt).toISOString() : null,
      all_day: allDay ? 1 : 0,
      client_name: text('clientName', 120) || null,
      phone: text('phone', 40) || null,
      location: text('location', 200) || null,
      notes: text('notes', 2000) || null,
      technicien_id: technicienId,
      intervention_id: interventionId,
      document_id: documentId,
      remind_minutes: remind,
    },
  }
}

agendaRouter.post('/', (req, res) => {
  const { error, values } = clean(req)
  if (error) return res.status(400).json({ error })
  const id = uuid()
  const remindAt = values.status === 'prevu' ? remindAtFor(values.starts_at, values.all_day, values.remind_minutes) : null
  db.prepare(
    `INSERT INTO agenda_events (id, team_id, kind, title, starts_at, ends_at, all_day, status, client_name, phone, location, notes, technicien_id,
       intervention_id, document_id, remind_minutes, remind_at, created_by, created_by_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, req.caller.team_id, values.kind, values.title, values.starts_at, values.ends_at, values.all_day, values.status, values.client_name, values.phone,
    values.location, values.notes, values.technicien_id, values.intervention_id, values.document_id, values.remind_minutes, remindAt,
    req.caller.user_id, fullName(req.caller), now(),
  )
  audit(req, { action: 'agenda.create', entity: 'agenda', id, summary: `Agenda : « ${values.title} » le ${values.starts_at.slice(0, 16).replace('T', ' ')}` })
  broadcast('agenda_changed', {}, req.caller.team_id)
  res.json(view(db.prepare('SELECT * FROM agenda_events WHERE id = ?').get(id), lookups(req.caller.team_id)))
})

agendaRouter.patch('/:id', (req, res) => {
  const ev = db.prepare('SELECT * FROM agenda_events WHERE id = ?').get(req.params.id)
  if (!ev || !canTouch(req.caller, ev)) return res.status(404).json({ error: 'Événement introuvable' })
  const { error, values } = clean(req, ev)
  if (error) return res.status(400).json({ error })
  // Déplacé ou rappel modifié : le rappel est à refaire. Fait / annulé : plus de rappel.
  const timeChanged = values.starts_at !== ev.starts_at || values.all_day !== ev.all_day || values.remind_minutes !== ev.remind_minutes
  const remindAt = values.status === 'prevu' ? remindAtFor(values.starts_at, values.all_day, values.remind_minutes) : null
  db.prepare(
    `UPDATE agenda_events SET kind=?, title=?, starts_at=?, ends_at=?, all_day=?, status=?, client_name=?, phone=?, location=?, notes=?, technicien_id=?,
       intervention_id=?, document_id=?, remind_minutes=?, remind_at=?, reminded_at=?, updated_at=? WHERE id=?`,
  ).run(
    values.kind, values.title, values.starts_at, values.ends_at, values.all_day, values.status, values.client_name, values.phone, values.location, values.notes,
    values.technicien_id, values.intervention_id, values.document_id, values.remind_minutes, remindAt,
    timeChanged || (ev.status !== 'prevu' && values.status === 'prevu') ? null : ev.reminded_at, now(), ev.id,
  )
  audit(req, { action: 'agenda.update', entity: 'agenda', id: ev.id, summary: `Agenda : « ${values.title} » modifié${ev.status !== values.status ? ` (${values.status})` : ''}` })
  broadcast('agenda_changed', {}, req.caller.team_id)
  res.json(view(db.prepare('SELECT * FROM agenda_events WHERE id = ?').get(ev.id), lookups(req.caller.team_id)))
})

agendaRouter.delete('/:id', (req, res) => {
  const ev = db.prepare('SELECT * FROM agenda_events WHERE id = ?').get(req.params.id)
  if (!ev || !canTouch(req.caller, ev)) return res.status(404).json({ error: 'Événement introuvable' })
  db.prepare('DELETE FROM agenda_events WHERE id = ?').run(ev.id)
  audit(req, { action: 'agenda.delete', entity: 'agenda', id: ev.id, summary: `Agenda : « ${ev.title} » supprimé` })
  broadcast('agenda_changed', {}, req.caller.team_id)
  res.json({ ok: true })
})

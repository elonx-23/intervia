import { Router } from 'express'

import { requireAdmin, requireAuth } from '../auth.mjs'
import { audit } from '../audit.mjs'
import { db, now, uuid } from '../db.mjs'
import { hashPassword, passwordError } from '../password.mjs'
import { isDelegationActive } from '../delegation.mjs'
import { notifyUser } from '../notify.mjs'
import { DEFAULT_MAX_DISCOUNT, can, catalogFor, maxDiscount, sanitizePermissions } from '../permissions.mjs'
import { rateLimit } from '../rateLimit.mjs'
import { usedTechnicienSeats } from '../teamJoin.mjs'

// Comptes du secrétariat et options des techniciens — créés et réglés par l'administrateur, et par lui seul : un
// compte ne peut ni s'ouvrir des droits ni en ouvrir à un autre.
export const staffRouter = Router()
staffRouter.use(requireAuth, requireAdmin)
staffRouter.use(rateLimit({ windowMs: 10 * 60 * 1000, max: 300 }))

const SECRETARY = catalogFor('secretariat')
const TECHNICIAN = catalogFor('technicien')

// Valeur effective de chaque autorisation d'un niveau (ce que le compte peut réellement faire).
const effective = (catalog, caller) => Object.fromEntries(catalog.map((p) => [p.key, can(caller, p.key)]))
const catalogView = (catalog, role) => catalog.map((p) => ({ key: p.key, label: p.label, hint: p.hint, default: p[role] }))
const lastLogin = (userId) => db.prepare('SELECT MAX(created_at) AS at FROM sessions WHERE user_id = ?').get(userId)?.at ?? null

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function view(u) {
  const caller = { role: 'secretariat', permissions: u.permissions }
  return {
    id: u.id,
    firstName: u.first_name ?? '',
    lastName: u.last_name ?? '',
    email: u.email,
    active: Boolean(u.active),
    createdAt: u.created_at,
    lastLoginAt: lastLogin(u.id),
    permissions: effective(SECRETARY, caller),
    maxDiscount: maxDiscount(caller),
  }
}

const mine = (req, id) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'secretariat' AND team_id = ?").get(id, req.caller.team_id)
  return u ?? null
}

staffRouter.get('/', (req, res) => {
  const users = db.prepare("SELECT * FROM users WHERE role = 'secretariat' AND team_id = ? ORDER BY created_at").all(req.caller.team_id)
  res.json({
    members: users.map(view),
    catalog: catalogView(SECRETARY, 'secretariat'),
    technicians: techniciansOf(req.caller.team_id).map(technicianView),
    technicianCatalog: catalogView(TECHNICIAN, 'technicien'),
    defaultMaxDiscount: DEFAULT_MAX_DISCOUNT,
  })
})

staffRouter.post('/', (req, res) => {
  const { firstName, lastName, email, password } = req.body ?? {}
  const cleanEmail = String(email ?? '').trim().toLowerCase()
  if (!String(firstName ?? '').trim() || !String(lastName ?? '').trim()) return res.status(400).json({ error: 'Prénom et nom requis.' })
  if (!EMAIL.test(cleanEmail)) return res.status(400).json({ error: 'Adresse e-mail invalide.' })
  const problem = passwordError(password)
  if (problem) return res.status(400).json({ error: problem })
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(cleanEmail)) return res.status(409).json({ error: 'Un compte existe déjà avec cette adresse e-mail.' })

  const id = uuid()
  db.prepare(
    `INSERT INTO users (id, email, password_hash, role, team_id, first_name, last_name, email_verified_at, active, created_at, permissions)
     VALUES (?, ?, ?, 'secretariat', ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    id,
    cleanEmail,
    hashPassword(password),
    req.caller.team_id,
    String(firstName).trim(),
    String(lastName).trim(),
    now(),
    now(),
    req.body?.permissions ? JSON.stringify(sanitizePermissions(req.body.permissions)) : null,
  )
  audit(req, { action: 'staff.create', entity: 'user', id, summary: `Création du compte secrétariat de ${String(firstName).trim()} ${String(lastName).trim()} (${cleanEmail})` })
  res.json(view(db.prepare('SELECT * FROM users WHERE id = ?').get(id)))
})

staffRouter.patch('/:id', (req, res) => {
  const u = mine(req, req.params.id)
  if (!u) return res.status(404).json({ error: 'Compte introuvable.' })
  const b = req.body ?? {}
  const before = view(u)

  const first = b.firstName !== undefined ? String(b.firstName).trim() : u.first_name
  const last = b.lastName !== undefined ? String(b.lastName).trim() : u.last_name
  const active = b.active !== undefined ? (b.active ? 1 : 0) : u.active
  let permissions = u.permissions
  if (b.permissions) permissions = JSON.stringify({ ...JSON.parse(u.permissions || '{}'), ...sanitizePermissions(b.permissions) })

  db.prepare('UPDATE users SET first_name = ?, last_name = ?, active = ?, permissions = ? WHERE id = ?').run(first, last, active, permissions, u.id)
  // Compte désactivé : coupé tout de suite, pas à la prochaine connexion.
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id)

  const after = view(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id))
  const changes = []
  if (before.active !== after.active) changes.push(after.active ? 'réactivé' : 'désactivé')
  for (const p of SECRETARY) if (before.permissions[p.key] !== after.permissions[p.key]) changes.push(`${p.label} : ${after.permissions[p.key] ? 'autorisé' : 'retiré'}`)
  if (before.maxDiscount !== after.maxDiscount) changes.push(`plafond de remise ${before.maxDiscount} % → ${after.maxDiscount} %`)
  if (changes.length > 0) {
    audit(req, { action: 'staff.update', entity: 'user', id: u.id, summary: `Compte de ${after.firstName} ${after.lastName} : ${changes.join(' ; ')}`.slice(0, 390), details: { changes } })
  }
  res.json(after)
})

staffRouter.post('/:id/password', (req, res) => {
  const u = mine(req, req.params.id)
  if (!u) return res.status(404).json({ error: 'Compte introuvable.' })
  const problem = passwordError(req.body?.password)
  if (problem) return res.status(400).json({ error: problem })
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.password), u.id)
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id)
  audit(req, { action: 'staff.password', entity: 'user', id: u.id, summary: `Nouveau mot de passe défini pour ${u.first_name} ${u.last_name}` })
  res.json({ ok: true })
})

// Coupe toutes ses connexions (téléphone perdu, soupçon…).
staffRouter.post('/:id/disconnect', (req, res) => {
  const u = mine(req, req.params.id)
  if (!u) return res.status(404).json({ error: 'Compte introuvable.' })
  const n = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id).changes
  audit(req, { action: 'staff.disconnect', entity: 'user', id: u.id, summary: `${u.first_name} ${u.last_name} déconnecté de tous ses appareils` })
  res.json({ ok: true, disconnected: Number(n) })
})

// ---------- Techniciens : options cochées et secrétariat provisoire (voir delegation.mjs) ----------
function techniciansOf(teamId, userId = null) {
  return db
    .prepare(
      `SELECT u.id AS user_id, u.email, u.active, m.team_id, m.technicien_id, m.options, m.secretariat_since, m.secretariat_until,
         m.secretariat_permissions, t.first_name, t.last_name
       FROM team_memberships m
       JOIN users u ON u.id = m.user_id AND u.role = 'technicien'
       JOIN technicians t ON t.id = m.technicien_id
       WHERE m.team_id = ? AND (? IS NULL OR u.id = ?)
       ORDER BY t.first_name, t.last_name`,
    )
    .all(teamId, userId, userId)
}

function technicianView(r) {
  const tech = { role: 'technicien', permissions: r.options }
  const office = { role: 'secretariat', permissions: r.secretariat_permissions }
  const limit = maxDiscount(tech)
  return {
    userId: r.user_id,
    technicienId: r.technicien_id,
    firstName: r.first_name ?? '',
    lastName: r.last_name ?? '',
    email: r.email,
    active: Boolean(r.active),
    lastLoginAt: lastLogin(r.user_id),
    options: effective(TECHNICIAN, tech),
    maxDiscount: limit === Infinity ? null : limit,
    secretariat: isDelegationActive(r) ? { since: r.secretariat_since, until: r.secretariat_until } : null,
    secretariatPermissions: effective(SECRETARY, office),
    secretariatMaxDiscount: maxDiscount(office),
  }
}

const technician = (req) => techniciansOf(req.caller.team_id, String(req.params.userId))[0] ?? null
const nameOfTech = (r) => `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim() || r.email
const merged = (stored, input) => JSON.stringify({ ...JSON.parse(stored || '{}'), ...sanitizePermissions(input) })
const save = (r, column, value) => db.prepare(`UPDATE team_memberships SET ${column} = ? WHERE user_id = ? AND team_id = ?`).run(value, r.user_id, r.team_id)
const frenchDate = (iso) =>
  new Date(iso).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

// Trace ce qui a changé entre deux états d'une liste à cocher.
function changesBetween(catalog, before, after, limitBefore, limitAfter) {
  const changes = []
  for (const p of catalog) if (before[p.key] !== after[p.key]) changes.push(`${p.label} : ${after[p.key] ? 'activé' : 'retiré'}`)
  const limit = (v) => (v === null ? 'sans limite' : `${v} %`)
  if (limitBefore !== limitAfter) changes.push(`plafond de remise ${limit(limitBefore)} → ${limit(limitAfter)}`)
  return changes
}

// Cocher / décocher les options d'un technicien.
staffRouter.put('/technicians/:userId/options', (req, res) => {
  const r = technician(req)
  if (!r) return res.status(404).json({ error: 'Technicien introuvable.' })
  const before = technicianView(r)
  save(r, 'options', merged(r.options, req.body?.permissions ?? {}))
  const after = technicianView(technician(req))
  const changes = changesBetween(TECHNICIAN, before.options, after.options, before.maxDiscount, after.maxDiscount)
  if (changes.length > 0) {
    audit(req, { action: 'staff.options', entity: 'user', id: r.user_id, summary: `Accès de ${nameOfTech(r)} (technicien) : ${changes.join(' ; ')}`.slice(0, 390), details: { changes } })
  }
  res.json(after)
})

// Crée un accès technicien déjà prêt : l'administrateur choisit l'adresse (qui sert d'identifiant) et le mot de passe,
// le compte est actif et rattaché à son équipe tout de suite — aucun e-mail de confirmation à attendre. Le technicien
// démarre avec les options par défaut (voir permissions.mjs) ; l'administrateur les ajuste ensuite dans « ses accès ».
staffRouter.post('/technicians', (req, res) => {
  const { firstName, lastName, email, password } = req.body ?? {}
  const first = String(firstName ?? '').trim()
  const last = String(lastName ?? '').trim()
  const cleanEmail = String(email ?? '').trim().toLowerCase()
  if (!first || !last) return res.status(400).json({ error: 'Prénom et nom requis.' })
  if (!EMAIL.test(cleanEmail)) return res.status(400).json({ error: 'Adresse e-mail invalide.' })
  const problem = passwordError(password)
  if (problem) return res.status(400).json({ error: problem })
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(cleanEmail)) {
    return res.status(409).json({ error: 'Un compte existe déjà avec cette adresse e-mail. S’il s’agit d’un technicien, il peut rejoindre ton équipe avec ton code d’invitation.' })
  }
  const team = db.prepare('SELECT * FROM teams WHERE id = ?').get(req.caller.team_id)
  if (!team) return res.status(404).json({ error: 'Équipe introuvable.' })
  if (usedTechnicienSeats(team.id) >= team.max_technicien_seats) {
    return res.status(400).json({ error: 'Ton équipe a atteint son nombre maximum de techniciens : libère une place ou change de formule.' })
  }

  const userId = uuid()
  const technicienId = uuid()
  try {
    db.exec('BEGIN')
    db.prepare('INSERT INTO technicians (id, first_name, last_name, email, team_id, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(
      technicienId,
      first,
      last,
      cleanEmail,
      team.id,
      now(),
    )
    db.prepare(
      `INSERT INTO users (id, email, password_hash, role, team_id, technicien_id, first_name, last_name, email_verified_at, active, created_at)
       VALUES (?, ?, ?, 'technicien', ?, ?, ?, ?, ?, 1, ?)`,
    ).run(userId, cleanEmail, hashPassword(password), team.id, technicienId, first, last, now(), now())
    db.prepare('INSERT INTO team_memberships (id, user_id, team_id, technicien_id, created_at) VALUES (?, ?, ?, ?, ?)').run(uuid(), userId, team.id, technicienId, now())
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  audit(req, { action: 'staff.technician_create', entity: 'user', id: userId, summary: `Création de l’accès technicien de ${first} ${last} (${cleanEmail})` })
  res.json(technicianView(techniciansOf(team.id, userId)[0]))
})

// Nouveau mot de passe d'un technicien (l'adresse d'un accès créé ici n'a pas de boîte derrière : « mot de passe oublié »
// ne l'aide pas). Refusé pour un technicien qui travaille aussi pour une autre équipe : son compte n'est pas qu'à toi.
staffRouter.post('/technicians/:userId/password', (req, res) => {
  const r = technician(req)
  if (!r) return res.status(404).json({ error: 'Technicien introuvable.' })
  const elsewhere = db.prepare('SELECT COUNT(*) AS c FROM team_memberships WHERE user_id = ? AND team_id != ?').get(r.user_id, r.team_id).c
  if (elsewhere > 0) return res.status(403).json({ error: 'Ce technicien travaille aussi pour une autre équipe : il change son mot de passe lui-même.' })
  const problem = passwordError(req.body?.password)
  if (problem) return res.status(400).json({ error: problem })
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(req.body.password), r.user_id)
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(r.user_id)
  audit(req, { action: 'staff.technician_password', entity: 'user', id: r.user_id, summary: `Nouveau mot de passe défini pour ${nameOfTech(r)} (technicien)` })
  res.json({ ok: true })
})

// Passer un technicien en secrétariat pour un temps (ou changer la date de fin, ou ses droits de secrétariat).
staffRouter.put('/technicians/:userId/secretariat', (req, res) => {
  const r = technician(req)
  if (!r) return res.status(404).json({ error: 'Technicien introuvable.' })
  const b = req.body ?? {}
  const active = isDelegationActive(r)
  if (!active && b.until === undefined) return res.status(400).json({ error: 'Choisis jusqu’à quand.' })
  let until = active ? r.secretariat_until : null
  if (b.until !== undefined) {
    if (b.until === null) until = null
    else {
      const t = Date.parse(b.until)
      if (Number.isNaN(t) || t <= Date.now() || t > Date.now() + 366 * 86400000) return res.status(400).json({ error: 'Choisis une date à venir, dans l’année.' })
      until = new Date(t).toISOString()
    }
  }
  if (!r.active) return res.status(400).json({ error: 'Ce compte est en veille : réactive-le d’abord.' })
  const before = technicianView(r)
  if (b.permissions) save(r, 'secretariat_permissions', merged(r.secretariat_permissions, b.permissions))
  save(r, 'secretariat_since', active ? r.secretariat_since : now())
  save(r, 'secretariat_until', until)
  const after = technicianView(technician(req))
  const changes = changesBetween(SECRETARY, before.secretariatPermissions, after.secretariatPermissions, before.secretariatMaxDiscount, after.secretariatMaxDiscount)
  const span = until ? `jusqu’au ${frenchDate(until)}` : 'sans date de fin'
  if (!active) {
    audit(req, { action: 'staff.secretariat_on', entity: 'user', id: r.user_id, summary: `${nameOfTech(r)} passe en secrétariat provisoire, ${span}` })
    notifyUser(r.user_id, r.team_id, 'acces', '🗂️ Tu passes en secrétariat', `Tu as les accès du secrétariat ${span}.`, { url: '/' })
  } else if (until !== r.secretariat_until || changes.length > 0) {
    const what = [...(until !== r.secretariat_until ? [span] : []), ...changes].join(' ; ')
    audit(req, { action: 'staff.secretariat_update', entity: 'user', id: r.user_id, summary: `Secrétariat provisoire de ${nameOfTech(r)} : ${what}`.slice(0, 390) })
  }
  res.json(after)
})

// Fin du secrétariat provisoire : la personne redevient technicien.
staffRouter.delete('/technicians/:userId/secretariat', (req, res) => {
  const r = technician(req)
  if (!r) return res.status(404).json({ error: 'Technicien introuvable.' })
  if (isDelegationActive(r)) {
    save(r, 'secretariat_since', null)
    save(r, 'secretariat_until', null)
    audit(req, { action: 'staff.secretariat_off', entity: 'user', id: r.user_id, summary: `${nameOfTech(r)} redevient technicien` })
    notifyUser(r.user_id, r.team_id, 'acces', '🔧 Tu redeviens technicien', 'Le secrétariat provisoire est terminé.', { url: '/' })
  }
  res.json(technicianView(technician(req)))
})

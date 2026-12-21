import { Router } from 'express'

import { requireAdmin, requireAuth } from '../auth.mjs'
import { audit } from '../audit.mjs'
import { db, now, uuid } from '../db.mjs'
import { hashPassword, passwordError } from '../password.mjs'
import { DEFAULT_MAX_DISCOUNT, PERMISSIONS, can, maxDiscount, sanitizePermissions } from '../permissions.mjs'
import { rateLimit } from '../rateLimit.mjs'

// Comptes du secrétariat — créés et réglés par l'administrateur, et par lui seul : un compte ne peut ni
// s'ouvrir des droits ni en ouvrir à un autre.
export const staffRouter = Router()
staffRouter.use(requireAuth, requireAdmin)
staffRouter.use(rateLimit({ windowMs: 10 * 60 * 1000, max: 60 }))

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
    lastLoginAt: db.prepare('SELECT MAX(created_at) AS at FROM sessions WHERE user_id = ?').get(u.id)?.at ?? null,
    // Valeur effective de chaque autorisation (ce que le compte peut réellement faire).
    permissions: Object.fromEntries(PERMISSIONS.map((p) => [p.key, can(caller, p.key)])),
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
    catalog: PERMISSIONS.map(({ key, label, hint, secretariat }) => ({ key, label, hint, default: secretariat })),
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
  for (const p of PERMISSIONS) if (before.permissions[p.key] !== after.permissions[p.key]) changes.push(`${p.label} : ${after.permissions[p.key] ? 'autorisé' : 'retiré'}`)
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

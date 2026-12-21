import { Router } from 'express'

import { db, logLoginAttempt, now, uuid } from '../db.mjs'
import { accessState, getCaller, requireAdmin, requireAuth, sessionPayloadForUser } from '../auth.mjs'
import { effectiveAccount } from '../delegation.mjs'
import { hashPassword, passwordError, verifyPassword } from '../password.mjs'
import { rateLimit } from '../rateLimit.mjs'
import { clientIp, listDevices, recordNewSession, revokeDevices } from '../deviceSessions.mjs'

export const authRouter = Router()

export const SESSION_TTL_DAYS = 30

// Comptée par IP : empêche le brute-force du mot de passe sur un compte
// connu.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 15 })

authRouter.post('/login-email', loginLimiter, (req, res) => {
  const { email, password } = req.body ?? {}
  if (!email || !password) return res.status(400).json({ error: 'Identifiants invalides.' })
  const cleanEmail = String(email).trim().toLowerCase()

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail)
  if (!user || !verifyPassword(password, user.password_hash)) {
    logLoginAttempt(cleanEmail, 'email', false, clientIp(req))
    return res.status(401).json({ error: 'Identifiants invalides.' })
  }
  if (!user.active) return res.status(403).json({ error: 'Compte désactivé.' })
  if (!user.email_verified_at) {
    return res.status(403).json({ error: 'Vérifie ton adresse email avant de te connecter (lien envoyé à l’inscription).' })
  }

  logLoginAttempt(cleanEmail, 'email', true, clientIp(req))

  const sessionId = uuid()
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
  db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    sessionId,
    user.id,
    expiresAt,
    now(),
  )
  recordNewSession(sessionId, user, req)

  res.json(sessionPayloadForUser(user, sessionId))
})

// Changement de mot de passe depuis Réglages → Mon compte : l'ancien est
// obligatoire, le nouveau est saisi deux fois (recontrôlé ici, pas seulement
// à l'écran). Les autres appareils sont déconnectés ensuite — si quelqu'un
// d'autre avait le mot de passe, il perd l'accès tout de suite.
const passwordChangeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 8 })

authRouter.post('/password', requireAuth, passwordChangeLimiter, (req, res) => {
  const { currentPassword, newPassword, confirmPassword } = req.body ?? {}
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.caller.user_id)
  if (!user) return res.status(404).json({ error: 'Compte introuvable.' })
  if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, user.password_hash)) {
    logLoginAttempt(user.email, 'password_change', false, clientIp(req))
    return res.status(400).json({ error: 'Le mot de passe actuel est incorrect.' })
  }
  if (typeof newPassword !== 'string' || newPassword !== confirmPassword) {
    return res.status(400).json({ error: 'Les deux nouveaux mots de passe ne sont pas identiques.' })
  }
  const rule = passwordError(newPassword)
  if (rule) return res.status(400).json({ error: rule })
  if (verifyPassword(newPassword, user.password_hash)) {
    return res.status(400).json({ error: "Le nouveau mot de passe doit être différent de l'ancien." })
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), user.id)
  const disconnected = revokeDevices(user.id, req.sessionId, 'autres')
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id)
  res.json({ ok: true, disconnected })
})

// Appareils connectés au compte de l'appelant (Réglages → Sécurité).
authRouter.get('/security/devices', requireAuth, (req, res) => {
  res.json(listDevices(req.caller.user_id, req.sessionId))
})

// Déconnecte un appareil (:handle) ou tous les autres (:handle = « autres »).
authRouter.delete('/security/devices/:handle', requireAuth, (req, res) => {
  const handle = String(req.params.handle)
  if (handle !== 'autres' && !/^[0-9a-f]{24}$/.test(handle)) return res.status(400).json({ error: 'Appareil inconnu.' })
  res.json({ disconnected: revokeDevices(req.caller.user_id, req.sessionId, handle) })
})

// Visibilité sur les tentatives de connexion — sans ça, une vague de mots de
// passe essayés en boucle (bloquée par le rate-limiter mais invisible
// autrement) ne serait jamais remarquée par personne. Pas de filtre par
// équipe : les tentatives de connexion (surtout les échecs) ne sont pas
// rattachables à une équipe avant qu'elles ne réussissent, ça reste une vue
// admin globale volontairement — n'importe quel admin peut voir si SON
// serveur est visé.
authRouter.get('/security/login-attempts', requireAuth, requireAdmin, (req, res) => {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const recentFailures = db
    .prepare('SELECT identifier, method, ip, created_at FROM login_attempts WHERE success = 0 AND created_at >= ? ORDER BY created_at DESC LIMIT 100')
    .all(since)
  const failuresLast24h = db
    .prepare("SELECT COUNT(*) AS c FROM login_attempts WHERE success = 0 AND created_at >= datetime('now', '-24 hours')")
    .get().c
  res.json({ failuresLast24h, recentFailures })
})

authRouter.get('/session/active', (req, res) => {
  const sessionId = req.header('x-session-id')
  const caller = getCaller(sessionId)
  if (!caller) return res.json({ active: false, teamSuspended: false })

  let teamSuspended = false
  if (caller.team_id) {
    const team = db.prepare('SELECT status FROM teams WHERE id = ?').get(caller.team_id)
    teamSuspended = team?.status === 'suspended'
  }
  // Rôle et autorisations à jour : un changement fait par l'administrateur se voit sans se reconnecter.
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(caller.user_id)
  res.json({ active: true, teamSuspended, ...accessState(effectiveAccount(user)) })
})

authRouter.get('/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.caller.user_id)
  res.json(sessionPayloadForUser(user, req.sessionId))
})

// Modifie les coordonnées du compte connecté (pas l'email/mot de passe,
// gérés ailleurs).
authRouter.patch('/me', requireAuth, (req, res) => {
  const { firstName, lastName, phone } = req.body ?? {}

  db.prepare('UPDATE users SET first_name = ?, last_name = ? WHERE id = ?').run(
    firstName ?? null,
    lastName ?? null,
    req.caller.user_id,
  )
  // Sa fiche technicien suit son nom et son téléphone, même pendant un secrétariat provisoire.
  const technicienId = req.caller.technicien_id ?? req.caller.base_technicien_id
  if ((req.caller.base_role ?? req.caller.role) === 'technicien' && technicienId) {
    db.prepare('UPDATE technicians SET first_name = ?, last_name = ?, phone = ? WHERE id = ?').run(
      firstName ?? '',
      lastName ?? '',
      phone ?? null,
      technicienId,
    )
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.caller.user_id)
  res.json(sessionPayloadForUser(user, req.sessionId))
})

import { Router } from 'express'

import { db, now, uuid } from '../db.mjs'
import { requireAdmin, requireAuth } from '../auth.mjs'
import { ADMIN_NOTIFICATION_TYPES, ALL_NOTIFICATION_TYPES, TECHNICIEN_NOTIFICATION_TYPES, notifyTechnicien } from '../notify.mjs'
import { broadcast } from '../events.mjs'
import { notificationUrl } from '../notificationLinks.mjs'

export const notificationsRouter = Router()
notificationsRouter.use(requireAuth)

function toApi(row) {
  const data = JSON.parse(row.data)
  return { ...row, data, url: notificationUrl(row.type, data) }
}

// Notifications de l'appelant uniquement : celles de l'équipe pour l'administrateur, les siennes pour un technicien,
// et pour tous celles qui lui sont adressées personnellement (rappels d'agenda).
function scope(caller) {
  const personal = "(recipient_role = 'user' AND recipient_user_id = ?)"
  if (caller.role === 'admin') return { where: `((recipient_role = 'admin' AND team_id = ?) OR ${personal})`, args: [caller.team_id, caller.user_id] }
  // Un technicien en secrétariat provisoire continue de recevoir ce qui le concerne comme technicien.
  const technicienId = caller.technicien_id ?? caller.base_technicien_id
  if (technicienId)
    return {
      where: `((recipient_role = 'technicien' AND team_id = ? AND recipient_technicien_id = ?) OR ${personal})`,
      args: [caller.team_id, technicienId, caller.user_id],
    }
  return { where: personal, args: [caller.user_id] }
}
const changed = (caller) => broadcast('notifications_changed', {}, caller.team_id)

notificationsRouter.get('/', (req, res) => {
  const { where, args } = scope(req.caller)
  const rows = db.prepare(`SELECT * FROM notifications WHERE ${where} ORDER BY created_at DESC LIMIT 200`).all(...args)
  res.json(rows.map(toApi))
})

notificationsRouter.post('/:id/read', (req, res) => {
  const { where, args } = scope(req.caller)
  db.prepare(`UPDATE notifications SET read_at = ? WHERE id = ? AND ${where}`).run(now(), req.params.id, ...args)
  changed(req.caller)
  res.json({ ok: true })
})

notificationsRouter.post('/read-all', (req, res) => {
  const { where, args } = scope(req.caller)
  db.prepare(`UPDATE notifications SET read_at = ? WHERE ${where} AND read_at IS NULL`).run(now(), ...args)
  changed(req.caller)
  res.json({ ok: true })
})

// Supprimer une notification (glisser vers la gauche), ou toutes les lues.
notificationsRouter.delete('/read', (req, res) => {
  const { where, args } = scope(req.caller)
  const r = db.prepare(`DELETE FROM notifications WHERE ${where} AND read_at IS NOT NULL`).run(...args)
  changed(req.caller)
  res.json({ ok: true, deleted: r.changes })
})

notificationsRouter.delete('/:id', (req, res) => {
  const { where, args } = scope(req.caller)
  db.prepare(`DELETE FROM notifications WHERE id = ? AND ${where}`).run(req.params.id, ...args)
  changed(req.caller)
  res.json({ ok: true })
})

notificationsRouter.post('/broadcast', requireAdmin, (req, res) => {
  const { title, body } = req.body ?? {}
  const techs = db.prepare('SELECT id FROM technicians WHERE active = 1 AND team_id = ?').all(req.caller.team_id)
  for (const t of techs) {
    notifyTechnicien(t.id, req.caller.team_id, 'urgent', title, body)
  }
  res.json({ ok: true, count: techs.length })
})

// Préférences par personne : quels types de notifications elle veut
// recevoir — technicien et admin n'ont pas la même liste (l'admin a plus
// d'options, voir notify.mjs), on ne renvoie donc que celle qui concerne le
// rôle de l'appelant, pas la liste complète.
notificationsRouter.get('/prefs', (req, res) => {
  const types = req.caller.role === 'admin' ? ADMIN_NOTIFICATION_TYPES : TECHNICIEN_NOTIFICATION_TYPES
  const rows = db.prepare('SELECT type, enabled FROM notification_prefs WHERE user_id = ?').all(req.caller.user_id)
  const saved = new Map(rows.map((r) => [r.type, !!r.enabled]))
  // Absent de la table = activé par défaut (voir le commentaire sur la
  // table dans db.mjs) — toujours renvoyer une valeur pour chaque type
  // connu, jamais juste ce qui a été explicitement enregistré.
  const prefs = Object.fromEntries(types.map((t) => [t, saved.get(t) ?? true]))
  res.json(prefs)
})

notificationsRouter.patch('/prefs', (req, res) => {
  const { type, enabled } = req.body ?? {}
  if (!ALL_NOTIFICATION_TYPES.includes(type) || typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'Requête invalide' })
  }
  db.prepare(
    'INSERT INTO notification_prefs (user_id, type, enabled) VALUES (?, ?, ?) ON CONFLICT(user_id, type) DO UPDATE SET enabled = excluded.enabled',
  ).run(req.caller.user_id, type, enabled ? 1 : 0)
  res.json({ ok: true })
})

notificationsRouter.post('/push-subscription', (req, res) => {
  const { endpoint, p256dh, auth } = req.body ?? {}
  db.prepare(
    `INSERT INTO push_subscriptions (id, recipient_role, recipient_technicien_id, team_id, user_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth,
       recipient_role=excluded.recipient_role, recipient_technicien_id=excluded.recipient_technicien_id, team_id=excluded.team_id,
       user_id=excluded.user_id`,
  ).run(uuid(), req.caller.base_role ?? req.caller.role, req.caller.technicien_id ?? req.caller.base_technicien_id ?? null, req.caller.team_id, req.caller.user_id, endpoint, p256dh, auth, now())
  res.json({ ok: true })
})

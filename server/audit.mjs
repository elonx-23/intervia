import { clientIp } from './deviceSessions.mjs'
import { db, now, uuid } from './db.mjs'

// Journal d'activité : qui a fait quoi, quand, depuis quelle adresse. Écrit seulement (aucune route
// ne le modifie ni ne l'efface) : c'est ce qui permet de retrouver un devis modifié après envoi, une
// fiche réattribuée, une facture supprimée… et de repérer un comportement anormal.
db.exec(`
  CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    at TEXT NOT NULL,
    user_id TEXT,
    user_name TEXT NOT NULL DEFAULT '',
    role TEXT,
    action TEXT NOT NULL,
    entity TEXT,
    entity_id TEXT,
    summary TEXT NOT NULL DEFAULT '',
    details TEXT,
    ip TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_audit_team_at ON audit_log (team_id, at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log (entity, entity_id);
`)

const nameOf = (caller) => {
  const n = [caller?.first_name, caller?.last_name].filter(Boolean).join(' ').trim()
  return n || caller?.email || ''
}

// Pour les écrans à enregistrement automatique : plusieurs modifications du même document par la même
// personne en quelques minutes ne font qu'UNE ligne (la valeur « avant » reste la première, la valeur
// « après » est la dernière).
export function auditCollapse(req, { windowMinutes = 15, ...params }) {
  try {
    const caller = req.caller ?? {}
    const since = new Date(Date.now() - windowMinutes * 60000).toISOString()
    const last = db
      .prepare('SELECT id, details FROM audit_log WHERE team_id = ? AND user_id = ? AND action = ? AND entity_id = ? AND at >= ? ORDER BY at DESC LIMIT 1')
      .get(caller.team_id ?? '', caller.user_id ?? null, params.action, params.id ?? null, since)
    const text = (first) => (typeof params.summary === 'function' ? params.summary(first) : String(params.summary ?? ''))
    if (!last) return audit(req, { ...params, summary: text(params.details?.before) })
    let before = null
    try {
      before = JSON.parse(last.details ?? 'null')?.before ?? null
    } catch {
      /* détails illisibles : on repart de ceux-ci */
    }
    const details = { ...(params.details ?? {}), ...(before !== null ? { before } : {}) }
    db.prepare('UPDATE audit_log SET at = ?, summary = ?, details = ? WHERE id = ?').run(now(), text(details.before).slice(0, 400), JSON.stringify(details), last.id)
  } catch (e) {
    console.log(`[audit] ${params.action} non enregistré : ${e.message}`)
  }
}

// Ne fait jamais échouer l'action qu'elle trace.
export function audit(req, { action, entity = null, id = null, summary = '', details = null }) {
  try {
    const caller = req.caller ?? {}
    db.prepare(
      'INSERT INTO audit_log (id, team_id, at, user_id, user_name, role, action, entity, entity_id, summary, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      uuid(),
      caller.team_id ?? '',
      now(),
      caller.user_id ?? null,
      nameOf(caller),
      caller.role ?? null,
      action,
      entity,
      id,
      String(summary).slice(0, 400),
      details ? JSON.stringify(details) : null,
      clientIp(req) ?? null,
    )
  } catch (e) {
    console.log(`[audit] ${action} non enregistré : ${e.message}`)
  }
}

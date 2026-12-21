import { db, now } from './db.mjs'
import { notifyUser } from './notify.mjs'

// Rappels d'agenda : à l'heure prévue, la personne qui a enregistré l'événement (et le technicien concerné) reçoit une
// notification dans l'app et sur ses appareils. Relevé toutes les 30 secondes ; un rappel n'est envoyé qu'une fois.
// Après une coupure du serveur, les rappels en retard partent dès le retour — sauf ceux dont l'événement a commencé
// depuis plus de 6 heures (périmés : simplement marqués faits).

const STALE_AFTER_MS = 6 * 3600000

const parisFormat = (iso, opts) => new Date(iso).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', ...opts })
const parisDay = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })

function whenText(ev) {
  const dayNow = parisDay(new Date().toISOString())
  const start = new Date(Date.parse(ev.starts_at) + (ev.all_day ? 3 * 3600000 : 0)).toISOString()
  const dayEv = parisDay(start)
  const tomorrow = parisDay(new Date(Date.now() + 86400000).toISOString())
  const day = dayEv === dayNow ? "aujourd'hui" : dayEv === tomorrow ? 'demain' : parisFormat(start, { weekday: 'long', day: 'numeric', month: 'long' })
  return ev.all_day ? `${day} (toute la journée)` : `${day} à ${parisFormat(ev.starts_at, { hour: '2-digit', minute: '2-digit' })}`
}

const KIND_LABEL = { rdv: 'Rendez-vous', intervention: 'Intervention', pose: 'Pose', relance_paiement: 'Relance de paiement', rappel: 'Rappel', autre: 'Événement' }

// Un passage : renvoie le nombre de rappels envoyés.
export function runAgendaReminders(at = new Date()) {
  const due = db
    .prepare("SELECT * FROM agenda_events WHERE status = 'prevu' AND remind_at IS NOT NULL AND reminded_at IS NULL AND remind_at <= ? ORDER BY remind_at LIMIT 100")
    .all(at.toISOString())
  let sent = 0
  for (const ev of due) {
    // Marqué d'abord : même si l'envoi échoue, jamais deux fois.
    db.prepare('UPDATE agenda_events SET reminded_at = ? WHERE id = ?').run(now(), ev.id)
    if (at.getTime() - Date.parse(ev.starts_at) > STALE_AFTER_MS) continue

    const recipients = new Set()
    if (ev.created_by) recipients.add(ev.created_by)
    if (ev.technicien_id) {
      const m = db.prepare('SELECT user_id FROM team_memberships WHERE technicien_id = ?').get(ev.technicien_id)
      const u = m?.user_id ?? db.prepare('SELECT id FROM users WHERE technicien_id = ?').get(ev.technicien_id)?.id
      if (u) recipients.add(u)
    }
    const body = [whenText(ev), ev.client_name, ev.location].filter(Boolean).join(' · ')
    for (const userId of recipients) {
      notifyUser(userId, ev.team_id, 'rappel_agenda', `⏰ ${KIND_LABEL[ev.kind] ?? 'Rappel'} : ${ev.title}`, body, { event_id: ev.id, address: ev.location ?? undefined })
      sent += 1
    }
  }
  return sent
}

export function startAgendaReminders() {
  const every = Number(process.env.AGENDA_REMINDER_MS) || 30000
  const tick = () => {
    try {
      runAgendaReminders()
    } catch (e) {
      console.log(`[agenda] rappels : ${e.message}`)
    }
  }
  tick()
  return setInterval(tick, every)
}

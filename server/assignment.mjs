// Attribution d'une fiche à un technicien — la même, qu'elle vienne de la fiche ou d'un rendez-vous de l'agenda —
// et date prévue d'une fiche (son prochain passage à l'agenda).
import { audit } from './audit.mjs'
import { db, now } from './db.mjs'
import { broadcast } from './events.mjs'
import { notifyAdmin, notifyTechnicien } from './notify.mjs'

// Types d'événements qui sont un passage chez le client : eux seuls datent une fiche et l'attribuent.
export const VISIT_KINDS = ['intervention', 'pose', 'rdv']
const VISITS = VISIT_KINDS.map((k) => `'${k}'`).join(', ')

const parisDay = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })

// « mardi 24 décembre à 14:00 » (heure de Paris).
export function frenchWhen(startsAt, allDay) {
  // « Toute la journée » est enregistré à minuit : même marge de 3 h que côté application.
  const d = new Date(Date.parse(startsAt) + (allDay ? 3 * 3600000 : 0))
  const day = d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' })
  return allDay ? `${day} (dans la journée)` : `${day} à ${d.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' })}`
}

// « Jean Dupont a besoin d'un dépannage en serrurerie au 12 rue des Lilas. »
export function assignmentText(name, trade, address) {
  const who = String(name ?? '').trim() || 'Un client'
  const what = trade ? `un dépannage en ${String(trade).toLowerCase()}` : 'un dépannage'
  return `${who} a besoin d'${what}${address ? ` au ${address}` : ''}.`
}

// Date prévue d'une fiche : le prochain passage à venir, sinon le dernier passé encore « prévu ».
export function scheduleOf(interventionId) {
  const rows = db
    .prepare(`SELECT id, starts_at, all_day, client_relance_at FROM agenda_events WHERE intervention_id = ? AND status = 'prevu' AND kind IN (${VISITS}) ORDER BY starts_at`)
    .all(interventionId)
  const today = parisDay(now())
  return rows.find((r) => parisDay(r.starts_at) >= today) ?? rows[rows.length - 1] ?? null
}

const techName = (t) => (t ? `${t.first_name} ${t.last_name}`.trim() : 'personne')

// `tech` : ligne technicians de la même équipe. `when` : date déjà formulée, à défaut celle de l'agenda.
export function assignFiche(req, existing, tech, { when = null } = {}) {
  const teamId = req.caller.team_id
  db.prepare('UPDATE interventions SET technicien_id=?, status=?, assigned_at=?, reminder_count=0 WHERE id=?').run(tech.id, 'assignee', now(), existing.id)

  // Les passages à venir de cette fiche suivent le technicien (le rappel ira à la bonne personne).
  const today = parisDay(now())
  const upcoming = db
    .prepare(`SELECT id, starts_at FROM agenda_events WHERE team_id = ? AND intervention_id = ? AND status = 'prevu' AND kind IN (${VISITS})`)
    .all(teamId, existing.id)
    .filter((e) => parisDay(e.starts_at) >= today)
  for (const e of upcoming) db.prepare('UPDATE agenda_events SET technicien_id = ?, updated_at = ? WHERE id = ?').run(tech.id, now(), e.id)
  if (upcoming.length > 0) broadcast('agenda_changed', {}, teamId)

  const updated = db.prepare('SELECT * FROM interventions WHERE id = ?').get(existing.id)
  // Qui attribue quoi à qui : tracé, et l'administrateur est prévenu quand une fiche DÉJÀ attribuée change de main
  // (c'est comme ça qu'une intervention se détourne).
  const previous = existing.technicien_id && existing.technicien_id !== tech.id ? db.prepare('SELECT * FROM technicians WHERE id = ?').get(existing.technicien_id) : null
  audit(req, {
    action: previous ? 'intervention.reassign' : 'intervention.assign',
    entity: 'intervention',
    id: existing.id,
    summary: previous
      ? `Fiche ${existing.reference} réattribuée de ${techName(previous)} à ${techName(tech)}`
      : `Fiche ${existing.reference} attribuée à ${techName(tech)}`,
    details: { from: previous ? techName(previous) : null, to: techName(tech) },
  })
  const actor = [req.caller.first_name, req.caller.last_name].filter(Boolean).join(' ') || 'le secrétariat'
  const ownTechId = req.caller.technicien_id ?? req.caller.base_technicien_id
  // Un technicien qui distribue (ou en secrétariat provisoire) et se sert lui-même : l'administrateur est prévenu.
  if (ownTechId === tech.id && existing.technicien_id !== tech.id) {
    notifyAdmin(teamId, 'intervention_reassignee', '🚨 Fiche prise par la personne qui distribue', `${actor} s’est attribué la fiche ${existing.reference}${previous ? ` (avant : ${techName(previous)})` : ''}.`, { intervention_id: existing.id })
  } else if (previous && req.caller.role !== 'admin') {
    notifyAdmin(teamId, 'intervention_reassignee', '🔁 Fiche réattribuée', `${existing.reference} : de ${techName(previous)} à ${techName(tech)}, par ${actor}.`, { intervention_id: existing.id })
  }

  const scheduled = when ?? (() => { const s = scheduleOf(existing.id); return s && parisDay(s.starts_at) >= today ? frenchWhen(s.starts_at, s.all_day) : null })()
  notifyTechnicien(
    tech.id,
    teamId,
    'intervention_assignee',
    '🔧 Nouvelle intervention pour toi',
    `${assignmentText(`${updated.client_first_name ?? ''} ${updated.client_last_name ?? ''}`, updated.intervention_type, updated.address)}${scheduled ? ` Prévue ${scheduled}.` : ''}`,
    { intervention_id: updated.id, address: updated.address },
  )

  broadcast('interventions_changed', {}, teamId)
  return updated
}

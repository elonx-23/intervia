// Relance d'un client pour confirmer un rendez-vous : le message (date, technicien, adresse, demande de
// confirmation de l'heure et de l'adresse), et l'e-mail qui le porte. L'envoi lui-même est dans routes/agenda.mjs.
import { frenchWhen, VISIT_KINDS } from './assignment.mjs'
import { companyForTeam } from './company.mjs'
import { db } from './db.mjs'
import { ctaButton, escapeHtml, wrapEmail } from './emailTemplates.mjs'

const clean = (s) => String(s ?? '').trim()

// « mardi 29 décembre à 14h30 » · « mardi 29 décembre (dans la journée) ».
export const whenText = (ev) => frenchWhen(ev.starts_at, Boolean(ev.all_day)).replace(/ à (\d{2}):(\d{2})$/, ' à $1h$2')

// Ce qu'on sait du rendez-vous et de son client : l'événement d'abord, la fiche rattachée à défaut.
export function relanceContext(ev) {
  const fiche = ev.intervention_id ? db.prepare('SELECT * FROM interventions WHERE id = ? AND team_id = ?').get(ev.intervention_id, ev.team_id) : null
  const tech = ev.technicien_id ? db.prepare('SELECT first_name, last_name FROM technicians WHERE id = ? AND team_id = ?').get(ev.technicien_id, ev.team_id) : null
  const company = companyForTeam(ev.team_id)

  // L'adresse e-mail du client n'est pas sur la fiche : on la prend sur son devis ou sa facture.
  const docEmail = (sql, ...args) => clean(db.prepare(sql).get(...args)?.email)
  const email =
    (ev.document_id && docEmail('SELECT email FROM documents WHERE id = ? AND team_id = ?', ev.document_id, ev.team_id)) ||
    (ev.intervention_id &&
      docEmail(
        "SELECT email FROM documents WHERE intervention_id = ? AND team_id = ? AND deleted_at IS NULL AND TRIM(COALESCE(email, '')) != '' ORDER BY created_at DESC LIMIT 1",
        ev.intervention_id,
        ev.team_id,
      )) ||
    ''

  return {
    ev,
    company,
    email,
    phone: clean(ev.phone) || clean(fiche?.phone),
    clientName: clean(ev.client_name) || [fiche?.client_first_name, fiche?.client_last_name].filter(Boolean).join(' ').trim(),
    address: clean(ev.location) || [fiche?.address, [fiche?.postal_code, fiche?.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    techFirstName: clean(tech?.first_name),
  }
}

// Pourquoi ce rendez-vous ne se relance pas (null : il se relance).
export function relanceProblem(ev) {
  if (!VISIT_KINDS.includes(ev.kind)) return 'Seuls les rendez-vous, interventions et poses se relancent.'
  if (ev.status === 'annule') return 'Ce rendez-vous est annulé.'
  if (ev.status === 'fait') return 'Ce rendez-vous est déjà fait.'
  // « Toute la journée » est enregistré à minuit : on laisse la journée entière, plus une marge.
  const end = ev.all_day ? Date.parse(ev.starts_at) + 27 * 3600000 : Date.parse(ev.ends_at ?? ev.starts_at)
  if (end < Date.now()) return 'Ce rendez-vous est déjà passé.'
  return null
}

// Le message proposé : court, poli, une information par ligne, avec la demande de confirmation.
export function relanceMessage({ ev, company, clientName, address, techFirstName }) {
  const allDay = Boolean(ev.all_day)
  const ask = !address
    ? 'Pouvez-vous nous confirmer l’horaire et nous indiquer l’adresse exacte de l’intervention ?'
    : allDay
      ? 'Pouvez-vous nous confirmer que cette date et cette adresse vous conviennent, et nous dire à quelle heure vous serez disponible ?'
      : 'Pouvez-vous nous confirmer que l’heure et l’adresse vous conviennent ? Répondez simplement « OK » à ce message, ou dites-nous ce qu’il faut corriger.'
  return [
    `Bonjour${clientName ? ` ${clientName}` : ''},`,
    '',
    techFirstName ? `Nous vous confirmons votre rendez-vous avec notre technicien ${techFirstName} :` : 'Nous vous confirmons votre rendez-vous :',
    `• ${allDay ? 'Date' : 'Date et heure'} : ${whenText(ev)}`,
    address ? `• Adresse : ${address}` : null,
    '',
    ask,
    company.phone ? `\nPour nous joindre : ${company.phone}` : null,
    '',
    'Merci et à très bientôt,',
    company.name || null,
  ]
    .filter((line) => line !== null)
    .join('\n')
}

// « Je confirme » : ouvre la messagerie du client avec la réponse déjà écrite, adressée à l'entreprise.
export function confirmMailto({ ev, company, address }) {
  const body = `Bonjour,\n\nJe confirme le rendez-vous du ${whenText(ev)}${address ? `, à l’adresse suivante : ${address}` : ''}.\n\nCordialement`
  return `mailto:${company.email}?subject=${encodeURIComponent('Rendez-vous confirmé')}&body=${encodeURIComponent(body)}`
}

// Le texte envoyé (éventuellement modifié) en paragraphes, suivi du bouton « Je confirme » quand l'entreprise a un e-mail.
export function relanceEmailHtml({ text, company, confirmHref }) {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => `<p style="margin: 0 0 14px;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('')
  const button = confirmHref ? ctaButton('Je confirme le rendez-vous', escapeHtml(confirmHref)) : ''
  return wrapEmail({ brandName: company.name, bodyHtml: paragraphs + button, replyable: Boolean(company.email) })
}

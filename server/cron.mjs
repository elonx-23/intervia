import { finishEmail, startEmail, trackedLink, trackingPixel } from './emailTracking.mjs'
import { companyForTeam } from './company.mjs'
import cron from 'node-cron'

import { db, getSetting, now, uuid } from './db.mjs'
import { sendMail } from './mailer.mjs'
import { runScheduledBackup } from './backup.mjs'
import { checkDisk } from './diskUsage.mjs'
import { deliverPendingPush } from './push.mjs'
import { generateDocumentPdfBuffer } from './pdf.mjs'
import { syncAllTeams } from './telephonySync.mjs'
import { startPushoverRealtime, syncPushoverCalls } from './pushoverCalls.mjs'
import { wrapEmail, ctaButton, fallbackLink } from './emailTemplates.mjs'

// Utilisée pour construire le lien de consultation dans les emails envoyés
// depuis le cron (pas de `req` disponible ici, contrairement aux routes) —
// configurable via server/.env, sinon on retombe sur le dev local.
const PUBLIC_URL = process.env.PUBLIC_URL ?? 'http://localhost:5173'

// Voir la même précaution dans routes/documents.mjs::escapeHtml — un nom
// client saisi par un admin/technicien n'est pas digne de confiance tel quel
// dans un email HTML.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function insertNotification(role, technicienId, teamId, type, title, body, data = {}) {
  db.prepare(
    'INSERT INTO notifications (id, recipient_role, recipient_technicien_id, team_id, type, title, body, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(uuid(), role, technicienId, teamId, type, title, body, JSON.stringify(data), now())
}

function runIntervationReminders() {
  const rows = db
    .prepare(
      `SELECT * FROM interventions
       WHERE status = 'assignee' AND technicien_id IS NOT NULL AND reminder_count < 3
       AND datetime(assigned_at, '+' || ((reminder_count + 1) * 10) || ' minutes') <= datetime('now')`,
    )
    .all()

  for (const i of rows) {
    const client = `${i.client_first_name ?? ''} ${i.client_last_name ?? ''}`.trim() || 'Ton client'
    insertNotification(
      'technicien',
      i.technicien_id,
      i.team_id,
      'reminder',
      `⏰ Rappel ${i.reminder_count + 1} sur 3`,
      `${client} attend toujours ton passage${i.address ? ` au ${i.address}` : ''}.`,
      { intervention_id: i.id },
    )
    db.prepare('UPDATE interventions SET reminder_count = reminder_count + 1 WHERE id = ?').run(i.id)
  }
}

const DAILY_MESSAGES = [
  "Le service est ouvert ! Prêt à cartonner aujourd'hui ? 💪",
  "C'est parti pour une nouvelle journée de dépannage ! 🔧",
  'Le service démarre, à toi de jouer ! ⚡',
  'Nouvelle journée, nouvelles interventions. On y va ! 🚀',
  'Le service est ouvert. Reste joignable, les clients comptent sur toi 📞',
  "C'est l'heure ! Le service est lancé pour la journée 🛠️",
  'Journée qui commence, énergie à fond ! Le service est ouvert 🔥',
]

function runDailyServiceMessage() {
  const techs = db.prepare('SELECT id, team_id FROM technicians WHERE active = 1').all()
  for (const t of techs) {
    const msg = DAILY_MESSAGES[Math.floor(Math.random() * DAILY_MESSAGES.length)]
    insertNotification('technicien', t.id, t.team_id, 'daily_message', '☀️ Service ouvert', msg)
  }
}

// Relance automatique des factures impayées depuis plus de 15 jours (2
// relances max, espacées d'au moins 15 jours) — Khosmos annonce cette
// fonctionnalité comme "à venir" pour eux ; ici elle tourne réellement.
async function runAutoRelances() {
  const rows = db
    .prepare(
      `SELECT * FROM documents
       WHERE kind = 'facture' AND status = 'emise' AND email IS NOT NULL AND email != ''
       AND relance_count < 2
       AND datetime(issue_date) <= datetime('now', '-15 days')
       AND (last_relance_at IS NULL OR datetime(last_relance_at) <= datetime('now', '-15 days'))`,
    )
    .all()

  for (const doc of rows) {
    const items = JSON.parse(doc.items)
    const ht = items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0)
    const ttc = (ht * (1 + doc.vat_rate / 100)).toFixed(2)
    const emailId = startEmail(doc, 'relance')
    const link = trackedLink(`${PUBLIC_URL}/facture/${doc.public_token}`, emailId)

    try {
      const pdfBuffer = generateDocumentPdfBuffer({
        ...doc,
        items,
        photos_before: JSON.parse(doc.photos_before ?? '[]'),
        photos_after: JSON.parse(doc.photos_after ?? '[]'),
      })
      await sendMail({
        to: doc.email,
        fromName: companyForTeam(doc.team_id).name,
        subject: `Rappel — Facture ${doc.number} en attente de paiement`,
        html: wrapEmail({
          brandName: companyForTeam(doc.team_id).name,
          preheader: `Facture ${doc.number} en attente de paiement (${ttc} € TTC).`,
          bodyHtml: `
            <p>Bonjour ${escapeHtml(doc.client_first_name)},</p>
            <p>Nous n'avons pas encore reçu le règlement de votre facture <strong>${doc.number}</strong> (${ttc} € TTC), jointe à cet email.</p>
            ${ctaButton(doc.signature_data ? 'Consulter la facture' : 'Consulter et signer la facture', link)}
            ${fallbackLink(link)}
            <p>Merci de bien vouloir régulariser dans les meilleurs délais.</p>
            ${trackingPixel(PUBLIC_URL, emailId)}`,
        }),
        attachments: [{ filename: `${doc.number}.pdf`, content: pdfBuffer }],
      })
      db.prepare('UPDATE documents SET relance_count = relance_count + 1, last_relance_at = ? WHERE id = ?').run(now(), doc.id)
      finishEmail(emailId) // prévient les écrans ouverts (après la mise à jour du compteur)
      insertNotification(
        'admin',
        null,
        doc.team_id,
        'relance_auto',
        '📧 Relance envoyée',
        `La facture ${doc.number} de ${`${doc.client_first_name ?? ''} ${doc.client_last_name ?? ''}`.trim() || 'ton client'} a été relancée automatiquement.`,
        { document_id: doc.id },
      )
    } catch (e) {
      // email non configuré ou erreur d'envoi — on retentera au prochain passage
      finishEmail(emailId, e)
    }
  }
}

// Purge les notifications lues depuis plus de 24h — une fois consultée, une
// notif n'a plus d'utilité et ça évite d'accumuler indéfiniment des lignes
// dans l'onglet Notifs (celles non lues, elles, restent tant qu'on ne les a
// pas ouvertes).
function runNotificationsCleanup() {
  db.prepare("DELETE FROM notifications WHERE read_at IS NOT NULL AND datetime(read_at, '+24 hours') <= datetime('now')").run()
}

// Garde 30 jours de journal de connexion — assez pour repérer une attaque
// après coup (voir GET /api/auth/security/login-attempts), sans accumuler
// indéfiniment (chaque tentative, réussie ou non, écrit une ligne).
function runLoginAttemptsCleanup() {
  db.prepare("DELETE FROM login_attempts WHERE datetime(created_at, '+30 days') <= datetime('now')").run()
}

export function startCronJobs() {
  cron.schedule('*/10 * * * *', runIntervationReminders)
  // Fixé sur Europe/Paris (pas le fuseau système de la machine) pour bien
  // tomber à 19h heure française quel que soit l'endroit où le serveur tourne.
  cron.schedule('0 19 * * *', runDailyServiceMessage, { timezone: 'Europe/Paris' })
  cron.schedule('0 9 * * *', runAutoRelances, { timezone: 'Europe/Paris' })
  cron.schedule('* * * * *', deliverPendingPush)
  // Relève chez OVH les appels enregistrés (pas de webhook côté OVH).
  cron.schedule('* * * * *', syncAllTeams)
  // Appels de l'opérateur de l'admin, relevés via ses notifications Pushover :
  // connexion en temps réel, et passage toutes les 15 s pour récupérer
  // l'enregistrement d'un appel dès qu'il est terminé.
  cron.schedule('*/15 * * * * *', () => {
    startPushoverRealtime()
    syncPushoverCalls().catch(() => {})
  })
  cron.schedule('*/30 * * * *', runNotificationsCleanup)
  cron.schedule('0 4 * * *', runLoginAttemptsCleanup, { timezone: 'Europe/Paris' })
  // Sauvegarde complète de la base en pleine nuit, hors heures de service.
  cron.schedule(
    '30 3 * * *',
    () => {
      // Place vérifiée (et libérée si urgence) avant d'écrire une nouvelle copie de la base.
      checkDisk()
      runScheduledBackup()
    },
    { timezone: 'Europe/Paris' },
  )
  // Espace disque : mesuré au démarrage puis toutes les 6 heures (alerte au-delà de 90 %).
  checkDisk()
  cron.schedule('0 */6 * * *', checkDisk)
}

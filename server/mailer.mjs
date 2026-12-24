import nodemailer from 'nodemailer'

// Envoi via un vrai SMTP dédié (boîte no-reply@intervia.info chez OVH),
// plutôt qu'un Gmail personnel — configurable via server/.env : SMTP_HOST,
// SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM.
let transporter = null

// intervia.info est un domaine tout neuf, sans historique d'envoi — sans
// DKIM, Gmail/Outlook acceptent la connexion SMTP (donc `sendMail` ne lève
// aucune erreur) puis rejettent silencieusement le message, sans bounce ni
// spam visible (constaté en test réel). Le plan OVH "Starter" ne propose pas
// de DKIM géré dans son interface, donc on signe nous-mêmes via nodemailer
// (clé générée une fois, jamais régénérée ensuite sous peine d'invalider la
// clé publique déjà publiée en DNS — même logique que les clés VAPID).
// DKIM_PRIVATE_KEY_B64 = clé privée PEM encodée en base64 (pour tenir dans
// une seule variable d'env sans souci de retours à la ligne).
// DKIM_SELECTOR = nom du sélecteur (défaut "mail") : la clé PUBLIQUE doit être
// publiée en DNS, en TXT, sous <sélecteur>._domainkey.intervia.info — sans elle
// personne ne peut vérifier la signature et les messages partent en spam.
function getDkimOptions() {
  if (!process.env.DKIM_PRIVATE_KEY_B64) return undefined
  return {
    domainName: 'intervia.info',
    keySelector: process.env.DKIM_SELECTOR || 'mail',
    privateKey: Buffer.from(process.env.DKIM_PRIVATE_KEY_B64, 'base64').toString('utf8'),
  }
}

function getTransporter() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASSWORD) return null
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      // Port 465 = TLS implicite dès la connexion ; tout autre port (587,
      // 25) = connexion en clair puis upgrade STARTTLS.
      secure: Number(process.env.SMTP_PORT ?? 587) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
      dkim: getDkimOptions(),
      // Sans ces délais, un SMTP qui traîne (observé depuis un serveur
      // distant) peut rester bloqué plusieurs minutes avant d'échouer — les
      // appelants ne l'attendent plus (voir signup.mjs), mais un délai
      // raisonnable reste plus sain qu'une connexion qui traîne sans fin.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    })
  }
  return transporter
}

export function isMailerConfigured() {
  return !!getTransporter()
}

// Version texte brut d'un e-mail HTML. Les filtres anti-spam pénalisent les
// messages sans alternative texte : tous nos e-mails sont écrits en HTML
// seulement, on en dérive donc le texte ici plutôt que de le réécrire partout.
// Les liens deviennent « libellé : adresse », le préheader caché est retiré.
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<div[^>]*display:\s*none[^>]*>[\s\S]*?<\/div>/gi, '')
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const text = label.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      return !text || text === href ? href : `${text} : ${href}`
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li|table)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// fromName permet d'afficher la raison sociale de l'équipe émettrice (ex.
// "OREL SERVICE") plutôt que toujours "Intervia" — l'adresse technique
// (no-reply@intervia.info, seule signée DKIM) ne change jamais, seul le nom
// affiché avant le "<...>" change, exactement comme MAIL_FROM le fait déjà
// pour "Intervia" par défaut.
export async function sendMail({ to, subject, html, text, attachments, fromName, replyTo }) {
  const t = getTransporter()
  if (!t) {
    throw new Error(
      "Email non configuré côté serveur (SMTP_HOST / SMTP_USER / SMTP_PASSWORD manquants dans server/.env).",
    )
  }
  const defaultFrom = process.env.MAIL_FROM ?? process.env.SMTP_USER
  const from = fromName ? `"${fromName.replace(/"/g, "'")}" <${process.env.SMTP_USER}>` : defaultFrom
  await t.sendMail({
    from,
    to,
    subject,
    html,
    text: text ?? (html ? htmlToText(html) : undefined),
    attachments,
    ...(replyTo ? { replyTo } : {}),
  })
}

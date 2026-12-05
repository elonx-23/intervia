import fs from 'node:fs'
import path from 'node:path'

import { db, now, uuid } from './db.mjs'
import { broadcast } from './events.mjs'
import { notifyAdmin } from './notify.mjs'
import { getTelephonyConfig } from './ovh.mjs'
import { toE164 } from './phone.mjs'
import { recordingsDir } from './telnyx.mjs'
import { transcribeCallRecording } from './transcription.mjs'

// Appels reçus chez l'opérateur de l'admin (Synec / invoice.eu), qui n'a pas
// d'API : l'opérateur envoie une notification Pushover à chaque appel entrant,
// avec un lien vers la « fiche de l'appelant » (page publique, sans
// connexion) où figure l'enregistrement de chaque appel.
//
// Intervia est un appareil du compte Pushover de l'admin (voir
// scripts/pushover-connect.mjs) : toutes les minutes, il relève les nouvelles
// notifications, attend la fin de l'appel, télécharge l'enregistrement, puis
// transcription + fiche d'intervention comme pour tout autre appel.

const PUSHOVER = 'https://api.pushover.net/1'
const SYNEC = 'https://app.synec.io'
// Un appel peut durer : on cherche son enregistrement pendant 2 h, après quoi
// il est classé « sans enregistrement » (appel manqué, raccroché…).
const GIVE_UP_AFTER_MS = 2 * 3600 * 1000

db.exec(`
  CREATE TABLE IF NOT EXISTS pushover_calls (
    message_id TEXT PRIMARY KEY,
    team_id TEXT,
    line_label TEXT,
    line_number TEXT,
    caller TEXT,
    called_at TEXT NOT NULL,
    fiche_url TEXT,
    status TEXT NOT NULL,
    call_id TEXT,
    last_attempt_at TEXT,
    created_at TEXT NOT NULL
  );
`)

export function pushoverConfigured() {
  return Boolean(process.env.PUSHOVER_CLIENT_SECRET && process.env.PUSHOVER_DEVICE_ID)
}

// ---------- Lecture de la notification ----------

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']

// « Mercredi 04 Novembre 2026 à 01:47:36 » (heure de Paris) → ISO UTC.
export function parseFrenchDate(text) {
  const m = /(\d{1,2})\s+([a-zéû]+)\s+(\d{4})\s+à\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/i.exec(String(text ?? ''))
  if (!m) return null
  const month = MONTHS.indexOf(m[2].toLowerCase())
  if (month < 0) return null
  const asUtc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0))
  // Décalage de Paris à cette date (heure d'été / d'hiver).
  const paris = new Date(new Date(asUtc).toLocaleString('en-US', { timeZone: 'Europe/Paris' }))
  const utc = new Date(new Date(asUtc).toLocaleString('en-US', { timeZone: 'UTC' }))
  return new Date(asUtc - (paris.getTime() - utc.getTime())).toISOString()
}

const field = (message, label) => new RegExp(`${label}\\s*:\\s*(.+)`, 'i').exec(message)?.[1]?.trim() ?? null

export function parseCallNotification(msg) {
  if (!/appel entrant/i.test(`${msg.title ?? ''} ${msg.app ?? ''}`)) return null
  const text = String(msg.message ?? '')
  const ligne = field(text, 'Ligne') ?? ''
  const fiche = /Fiche de l'appelant\s*:\s*(https?:\/\/\S+)/i.exec(text)?.[1] ?? null
  const calledAt = parseFrenchDate(field(text, 'Heure')) ?? new Date(Number(msg.date) * 1000).toISOString()
  return {
    messageId: String(msg.id),
    lineLabel: ligne.replace(/\s*\([^)]*\)\s*$/, '').trim() || field(text, 'Organisation'),
    lineNumber: /\(([^)]+)\)/.exec(ligne)?.[1] ?? null,
    caller: field(text, "Numéro de l'appelant") ?? field(text, 'Numéro affiché'),
    calledAt,
    ficheUrl: fiche,
  }
}

// ---------- Équipe destinataire ----------

// L'équipe de l'admin dont le nom (ou la raison sociale) correspond à la
// ligne appelée (« Orel Service ») ; à défaut, sa première équipe.
function teamFor(lineLabel) {
  const emails = String(process.env.PUSHOVER_ADMIN_EMAILS ?? process.env.TELNYX_ALLOWED_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  if (emails.length === 0) return null
  const teams = db
    .prepare(
      `SELECT DISTINCT t.id, t.name FROM teams t
       JOIN users u ON LOWER(u.email) IN (${emails.map(() => '?').join(', ')}) AND u.role = 'admin'
       WHERE t.id = u.team_id OR EXISTS (SELECT 1 FROM team_memberships m WHERE m.user_id = u.id AND m.team_id = t.id)
       ORDER BY t.created_at`,
    )
    .all(...emails)
  const wanted = String(lineLabel ?? '')
    .trim()
    .toLowerCase()
  const byName = teams.find((t) => {
    const company = db.prepare('SELECT value FROM settings WHERE key = ?').get(`${t.id}:company`)
    const companyName = company ? String(JSON.parse(company.value)?.name ?? '') : ''
    return (
      wanted &&
      [t.name, companyName].some(
        (n) =>
          String(n ?? '')
            .trim()
            .toLowerCase() === wanted,
      )
    )
  })
  return (byName ?? teams[0])?.id ?? null
}

// ---------- Relève Pushover ----------

async function pushover(method, apiPath, params) {
  const qs = new URLSearchParams({ secret: process.env.PUSHOVER_CLIENT_SECRET, ...params })
  const url = method === 'GET' ? `${PUSHOVER}${apiPath}?${qs}` : `${PUSHOVER}${apiPath}`
  const res = await fetch(url, { method, body: method === 'GET' ? undefined : qs, signal: AbortSignal.timeout(20000) })
  const body = await res.json().catch(() => ({}))
  if (body.status !== 1) throw new Error(`Pushover : ${(body.errors ?? [res.status]).join(', ')}`)
  return body
}

async function pullNotifications() {
  const deviceId = process.env.PUSHOVER_DEVICE_ID
  const { messages = [] } = await pushover('GET', '/messages.json', { device_id: deviceId })
  let highest = null
  for (const msg of messages) {
    highest = highest === null || BigInt(msg.id) > BigInt(highest) ? String(msg.id) : highest
    const call = parseCallNotification(msg)
    if (!call) continue
    db.prepare(
      `INSERT OR IGNORE INTO pushover_calls (message_id, team_id, line_label, line_number, caller, called_at, fiche_url, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'en_attente', ?)`,
    ).run(call.messageId, teamFor(call.lineLabel), call.lineLabel, call.lineNumber, call.caller, call.calledAt, call.ficheUrl, now())
  }
  // Une fois enregistrées ici, les notifications sont effacées de l'appareil
  // Intervia seulement (elles restent sur le téléphone de l'admin).
  if (highest) await pushover('POST', `/devices/${deviceId}/update_highest_message.json`, { message: highest })
}

// ---------- Fiche de l'appelant → enregistrement ----------

// Lignes « [ENTRANT] Mercredi 04 Novembre 2026 à 01:47 : 0:08 <lien d'écoute> ».
export function parseFicheCalls(html) {
  const calls = []
  const re = /\[(ENTRANT|SORTANT)\]<\/b>\s*([^<]+?)\s*:\s*<b>(\d+):(\d{2})<\/b>([\s\S]*?)<\/li>/gi
  for (const m of html.matchAll(re)) {
    const audio = /playAudio\/([a-z0-9]+)/i.exec(m[5])?.[1] ?? null
    calls.push({
      direction: m[1].toUpperCase() === 'ENTRANT' ? 'inbound' : 'outbound',
      startedAt: parseFrenchDate(m[2]),
      durationSeconds: Number(m[3]) * 60 + Number(m[4]),
      audioId: audio,
    })
  }
  return calls
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow', signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`fiche ${res.status}`)
  return { text: await res.text(), finalUrl: res.url }
}

async function downloadAudio(ficheUrl, audioId, callId) {
  const base = new URL(ficheUrl)
  const player = await fetchText(new URL(`${base.pathname.replace(/\/$/, '')}/playAudio/${audioId}`, SYNEC).toString())
  const src = /<source[^>]+src="([^"]+)"/i.exec(player.text)?.[1]
  if (!src) throw new Error('lecteur audio introuvable')
  const res = await fetch(new URL(src, SYNEC), { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) })
  if (!res.ok) throw new Error(`audio ${res.status}`)
  fs.mkdirSync(recordingsDir, { recursive: true })
  const file = `${callId}.mp3`
  fs.writeFileSync(path.join(recordingsDir, file), Buffer.from(await res.arrayBuffer()))
  return `local:${file}`
}

// Cherche l'appel de la notification dans la fiche : appel entrant, même
// minute (à une minute près), pas déjà rattaché à une autre notification.
async function resolvePending(row) {
  db.prepare('UPDATE pushover_calls SET last_attempt_at = ? WHERE message_id = ?').run(now(), row.message_id)
  const fiche = await fetchText(row.fiche_url)
  const ficheUrl = fiche.finalUrl
  const wanted = new Date(row.called_at).getTime()
  const taken = new Set(
    db
      .prepare("SELECT provider_call_id FROM calls WHERE provider_call_id LIKE 'syn:%'")
      .all()
      .map((r) => r.provider_call_id),
  )
  const match = parseFicheCalls(fiche.text).find(
    (c) =>
      c.direction === 'inbound' &&
      c.startedAt &&
      Math.abs(new Date(c.startedAt).getTime() - Math.floor(wanted / 60000) * 60000) <= 60000 &&
      !taken.has(`syn:${c.audioId ?? c.startedAt}`),
  )

  // Appel manqué (0 seconde, sans enregistrement) : classé sans attendre 2 h.
  const missed = match && !match.audioId && match.durationSeconds === 0 && Date.now() - wanted > 10 * 60 * 1000
  const expired = missed || Date.now() - wanted > GIVE_UP_AFTER_MS
  if (!match || (!match.audioId && !expired)) {
    if (expired) recordCall(row, null, null)
    return
  }
  const callId = uuid()
  const recording = match.audioId ? await downloadAudio(ficheUrl, match.audioId, callId) : null
  if (recording) {
    const ended = new Date(row.called_at).getTime() + (match.durationSeconds ?? 0) * 1000
    console.log(`[telephonie] enregistrement récupéré ${Math.max(0, Math.round((Date.now() - ended) / 1000))} s après la fin de l'appel`)
  }
  recordCall(row, match, recording, callId)
}

// Appel récent : son enregistrement est cherché toutes les 15 s, pour que l'IA
// l'écoute dès la fin de l'appel ; plus ancien (appel manqué, sans
// enregistrement…), toutes les minutes, puis toutes les 5 minutes.
function dueForCheck(row) {
  if (!row.last_attempt_at) return true
  const age = Date.now() - new Date(row.called_at).getTime()
  const every = age < 30 * 60 * 1000 ? 15 * 1000 : age < 60 * 60 * 1000 ? 60 * 1000 : 5 * 60 * 1000
  return Date.now() - new Date(row.last_attempt_at).getTime() >= every - 1000
}

// ---------- Temps réel : connexion WebSocket Pushover ----------

// Pushover prévient à la seconde (« ! ») quand une notification arrive : la
// relève part tout de suite au lieu d'attendre le passage suivant. La relève
// régulière reste en place si la connexion tombe.
const PUSH_SOCKET = 'wss://client.pushover.net/push'
let socket = null
let socketRetryAt = 0

export function startPushoverRealtime() {
  if (!pushoverConfigured() || socket || typeof WebSocket !== 'function' || Date.now() < socketRetryAt) return
  const ws = new WebSocket(PUSH_SOCKET)
  ws.binaryType = 'arraybuffer'
  socket = ws
  let lastFrameAt = Date.now()
  // Plus aucun signe de vie (les « # » de maintien) depuis 5 minutes : on rouvre.
  const watchdog = setInterval(() => Date.now() - lastFrameAt > 5 * 60 * 1000 && ws.close(), 60 * 1000)
  ws.addEventListener('open', () => {
    ws.send(`login:${process.env.PUSHOVER_DEVICE_ID}:${process.env.PUSHOVER_CLIENT_SECRET}\n`)
    console.log('[telephonie] Pushover en temps réel : connecté')
  })
  ws.addEventListener('message', (event) => {
    lastFrameAt = Date.now()
    const frame = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data)
    for (const signal of frame) {
      if (signal === '!') syncPushoverCalls({ pullNow: true }).catch(() => {})
      else if (signal === 'R') ws.close()
      else if (signal === 'E' || signal === 'A') {
        // Problème durable (licence, appareil désactivé) ou autre session ouverte :
        // pas de reconnexion immédiate, la relève régulière prend le relais.
        console.log(
          `[telephonie] Pushover en temps réel : ${signal === 'E' ? 'erreur durable' : 'autre session ouverte'}, nouvel essai dans 30 min`,
        )
        socketRetryAt = Date.now() + 30 * 60 * 1000
        ws.close()
      }
    }
  })
  ws.addEventListener('error', () => {})
  ws.addEventListener('close', () => {
    clearInterval(watchdog)
    if (socket === ws) socket = null
    socketRetryAt = Math.max(socketRetryAt, Date.now() + 30 * 1000)
  })
}

function recordCall(row, match, recording, callId = uuid()) {
  const teamId = row.team_id
  db.prepare(
    `INSERT INTO calls (id, team_id, direction, from_number, to_number, status, duration_seconds, provider_call_id, recording_url, started_at, ended_at)
     VALUES (?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    callId,
    teamId,
    toE164(row.caller) || row.caller,
    toE164(row.line_number) || row.line_number,
    recording ? 'terminé' : 'manqué',
    match?.durationSeconds ?? null,
    `syn:${match?.audioId ?? match?.startedAt ?? row.message_id}`,
    recording,
    row.called_at,
    match?.durationSeconds ? new Date(new Date(row.called_at).getTime() + match.durationSeconds * 1000).toISOString() : null,
  )
  db.prepare('UPDATE pushover_calls SET status = ?, call_id = ? WHERE message_id = ?').run(
    recording ? 'termine' : 'sans_enregistrement',
    callId,
    row.message_id,
  )
  if (teamId) broadcast('call_update', { id: callId }, teamId)

  const { openaiApiKey } = teamId ? getTelephonyConfig(teamId) : {}
  if (recording && openaiApiKey) {
    transcribeCallRecording({ callId, recordingUrl: recording, openaiApiKey }).catch(() => {})
  }
}

// ---------- Passage de la minute ----------

let running = false

// Relève en panne (ex. licence Pushover expirée) : les appels cessent d'être
// notés sans que personne ne le voie. Après 10 minutes d'échec, l'admin est
// prévenu dans l'app (au plus une fois toutes les 12 h) ; les tentatives sont
// espacées et le journal ne répète l'erreur qu'une fois par heure.
const ALERT_AFTER_MS = 10 * 60 * 1000
const ALERT_EVERY_MS = 12 * 3600 * 1000
let failingSince = null
let nextPullAt = 0
let lastFailureLogAt = 0
let lastAlertAt = 0

function onPullFailure(e) {
  const nowMs = Date.now()
  failingSince ??= nowMs
  const licensing = /licens/i.test(e.message)
  nextPullAt = nowMs + (licensing ? 5 : 1) * 60 * 1000
  if (nowMs - lastFailureLogAt >= 3600 * 1000) {
    lastFailureLogAt = nowMs
    console.log(`[telephonie] relève Pushover échouée : ${e.message}`)
  }
  if (nowMs - failingSince < ALERT_AFTER_MS || nowMs - lastAlertAt < ALERT_EVERY_MS) return
  lastAlertAt = nowMs
  const body = licensing
    ? "La licence Pushover de l'appareil Intervia a expiré : vos appels ne sont plus reçus ni notés par l'IA. Achetez la licence « Desktop » (4,99 $, une seule fois) sur pushover.net, rubrique Your Devices → Upgrade Now. Tout repart seul ensuite."
    : `Intervia ne reçoit plus les notifications de vos appels (Pushover : ${e.message.replace(/^Pushover : /, '')}). Les appels ne sont plus notés par l'IA.`
  const teams = db.prepare('SELECT DISTINCT team_id FROM pushover_calls WHERE team_id IS NOT NULL').all()
  for (const { team_id: teamId } of teams) {
    notifyAdmin(teamId, 'appels_en_panne', "⚠️ Les appels ne sont plus notés par l'IA", body)
  }
}

// Passage toutes les 15 s (voir cron.mjs) : relève des notifications une fois
// par minute, ou tout de suite quand Pushover signale un nouvel appel ; puis
// recherche des enregistrements des appels en attente.
let pullRequested = false

export async function syncPushoverCalls({ pullNow = false } = {}) {
  if (!pushoverConfigured()) return
  if (pullNow) pullRequested = true
  if (running) return
  running = true
  try {
    do {
      const forced = pullRequested
      pullRequested = false
      if (forced || Date.now() >= nextPullAt) {
        try {
          nextPullAt = Date.now() + 60 * 1000
          await pullNotifications()
          if (failingSince) console.log('[telephonie] relève Pushover rétablie')
          failingSince = null
        } catch (e) {
          onPullFailure(e)
        }
      }
      const pending = db
        .prepare(
          "SELECT * FROM pushover_calls WHERE status = 'en_attente' AND fiche_url IS NOT NULL AND team_id IS NOT NULL ORDER BY called_at DESC LIMIT 50",
        )
        .all()
      for (const row of pending) {
        if (!dueForCheck(row)) continue
        await resolvePending(row).catch((e) => console.log(`[telephonie] appel ${row.message_id} : ${e.message}`))
      }
    } while (pullRequested)
  } finally {
    running = false
  }
}

import { Router } from 'express'

import { requireAuth } from '../auth.mjs'
import { audit } from '../audit.mjs'
import { can } from '../permissions.mjs'
import { db, getSetting } from '../db.mjs'
import { broadcast } from '../events.mjs'
import { getTelephonyConfig, isTelephonyConfigured, updateTelephonyConfig } from '../ovh.mjs'
import {
  LEGAL_FORMS,
  UserError,
  activateAccount,
  availableNumbers,
  dismissOrder,
  markOrderPaid,
  errorForScreen,
  normalizeFrenchPhone,
  numbersOverview,
  orderNumber,
  quoteNumber,
  reconfigureNow,
  releaseNumber,
  searchZones,
} from '../telephonyNumbers.mjs'
import { getSyncState, syncTeamCalls } from '../telephonySync.mjs'
import { rememberPublicBaseUrl, telnyxEnabledFor, telnyxErrorMessage, TelnyxError } from '../telnyx.mjs'
import {
  availableNumbersTelnyx,
  isTelnyxNumber,
  orderNumberTelnyx,
  quoteNumberTelnyx,
  releaseNumberTelnyx,
} from '../telnyxNumbers.mjs'
import { downloadRecording, transcribeCallRecording } from '../transcription.mjs'

export const telephonyRouter = Router()

// Tout l'espace Téléphonie est réservé aux admins, cloisonné par équipe.
telephonyRouter.use(requireAuth)
// L'administrateur a tout. Un compte secrétariat n'a que la partie « appels » (journal, écoute, résumés, clients à
// rappeler, statistiques d'appels, actualisation) — pas les numéros, les réglages ni l'opérateur.
const CALLS_ROUTES = [/^\/status$/, /^\/sync$/, /^\/calls(\/|$)/, /^\/a-rappeler(\/|$)/, /^\/stats$/]
telephonyRouter.use((req, res, next) => {
  if (req.caller.role === 'admin') return next()
  if (req.caller.role === 'secretariat' && can(req.caller, 'calls') && CALLS_ROUTES.some((r) => r.test(req.path))) return next()
  return res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })
})

// Erreur renvoyée à l'écran : jamais de nom de fournisseur ni de détail technique.
function fail(res, e) {
  if (!(e instanceof UserError)) console.log(`[telephonie] ${e?.message ?? e}`)
  const error = e instanceof TelnyxError ? telnyxErrorMessage(e) : errorForScreen(e)
  res.status(e instanceof UserError ? 400 : 502).json({ error })
}

// Applique tout de suite un changement (téléphones, commande) au lieu
// d'attendre le passage de la minute — sans jamais bloquer la réponse.
function syncSoon(teamId) {
  syncTeamCalls(teamId).catch(() => {})
}

const SERVICE_NAME = /^\d{8,15}$/

// ---------- État et réglages ----------

// État affiché en haut de l'espace Téléphonie. Aucune clé n'en sort jamais,
// seulement « configuré ou non ».
telephonyRouter.get('/status', (req, res) => {
  const teamId = req.caller.team_id
  const sync = getSyncState(teamId)
  res.json({
    configured: telnyxEnabledFor(teamId) || isTelephonyConfigured(teamId),
    hasOpenaiKey: Boolean(getTelephonyConfig(teamId).openaiApiKey),
    numbers: numbersOverview(teamId).numbers.map((n) => n.serviceName),
    lastSyncAt: sync.lastSyncAt,
    lastSyncError: sync.lastError,
  })
})

function guessLegalForm(text) {
  const t = String(text ?? '').toLowerCase()
  if (/individuel|auto|micro|\bei\b|eirl/.test(t)) return 'individual'
  if (/association/.test(t)) return 'association'
  if (/sarl|sas|sasu|eurl|\bsa\b|snc|scop|sci/.test(t)) return 'corporation'
  return ''
}

// Première ouverture : on préremplit les informations légales avec la fiche
// entreprise déjà saisie dans l'app (nom, SIRET, adresse, contact).
function prefillLegal(teamId) {
  const company = getSetting('company', teamId) ?? {}
  const address = /^(\d+\s?(?:bis|ter)?)\s+(.+?),?\s*(\d{5})\s+(.+)$/i.exec(String(company.address ?? '').trim())
  return {
    legalform: guessLegalForm(company.legalForm),
    organisation: company.name ?? '',
    siret: company.siret ?? '',
    ape: company.naf ?? '',
    firstname: '',
    name: '',
    email: company.email ?? '',
    phone: company.phone ?? '',
    streetNumber: address?.[1] ?? '',
    streetName: address?.[2] ?? '',
    zip: address?.[3] ?? '',
    city: address?.[4] ?? '',
  }
}

const LEGAL_KEYS = ['legalform', 'organisation', 'siret', 'ape', 'firstname', 'name', 'email', 'phone', 'streetNumber', 'streetName', 'zip', 'city']

function cleanLegal(input) {
  const legal = {}
  for (const key of LEGAL_KEYS) legal[key] = typeof input?.[key] === 'string' ? input[key].trim().slice(0, 120) : ''
  if (legal.legalform && !LEGAL_FORMS.has(legal.legalform)) throw new UserError('Forme juridique invalide.')
  return legal
}

telephonyRouter.get('/settings', (req, res) => {
  const teamId = req.caller.team_id
  const cfg = getTelephonyConfig(teamId)
  res.json({
    forwardingNumber: cfg.forwardingNumber ?? '',
    forwardingNumber2: cfg.forwardingNumber2 ?? '',
    legal: cfg.legal ?? prefillLegal(teamId),
    legalSaved: Boolean(cfg.legal),
    recordingAccepted: Boolean(cfg.recordingAccepted),
  })
})

// Les clés d'accès (operator*, openaiApiKey) ne se saisissent pas dans l'app :
// elles sont posées côté serveur par le support, via cette même route.
telephonyRouter.patch('/settings', (req, res) => {
  const teamId = req.caller.team_id
  const body = req.body ?? {}
  try {
    const patch = {}
    for (const key of ['forwardingNumber', 'forwardingNumber2']) {
      if (typeof body[key] !== 'string') continue
      const raw = body[key].trim()
      const phone = raw === '' ? '' : normalizeFrenchPhone(raw)
      if (phone === null) throw new UserError('Numéro de téléphone invalide.')
      patch[key] = phone
    }
    if (body.legal !== undefined) patch.legal = cleanLegal(body.legal)
    if (typeof body.recordingAccepted === 'boolean') {
      patch.recordingAccepted = body.recordingAccepted
      patch.recordingAcceptedAt = body.recordingAccepted ? new Date().toISOString() : null
    }
    for (const key of ['operatorAppKey', 'operatorAppSecret', 'operatorConsumerKey', 'openaiApiKey']) {
      if (typeof body[key] === 'string' && body[key]) patch[key] = body[key]
    }
    updateTelephonyConfig(teamId, patch)
    // Un réglage qui change la configuration des numéros (téléphones,
    // enregistrement) lève l'attente après un éventuel échec précédent.
    if (['forwardingNumber', 'forwardingNumber2', 'recordingAccepted'].some((k) => k in patch)) {
      db.prepare('UPDATE telephony_numbers SET last_error = NULL, last_attempt_at = NULL WHERE team_id = ?').run(teamId)
    }
    syncSoon(teamId)
    res.json({ ok: true })
  } catch (e) {
    fail(res, e)
  }
})

// Relève immédiatement les nouveautés (appels, numéros, commandes) au lieu
// d'attendre le passage automatique de la minute.
telephonyRouter.post('/sync', async (req, res) => {
  res.json(await syncTeamCalls(req.caller.team_id))
})

// ---------- Numéros ----------

telephonyRouter.get('/zones', async (req, res) => {
  try {
    res.json(await searchZones(String(req.query.q ?? '').trim().slice(0, 40)))
  } catch (e) {
    fail(res, e)
  }
})

telephonyRouter.get('/numbers/available', async (req, res) => {
  try {
    const zone = String(req.query.zone ?? '').trim().slice(0, 60)
    res.json(telnyxEnabledFor(req.caller.team_id) ? await availableNumbersTelnyx(zone) : await availableNumbers(zone))
  } catch (e) {
    fail(res, e)
  }
})

telephonyRouter.get('/numbers', (req, res) => {
  res.json(numbersOverview(req.caller.team_id))
})

function choiceFrom(body) {
  return {
    zone: typeof body?.zone === 'string' ? body.zone.trim() : '',
    specificNumber: typeof body?.specificNumber === 'string' && body.specificNumber ? body.specificNumber : null,
  }
}

// Prix exact avant achat : rien n'est commandé ici.
telephonyRouter.post('/numbers/quote', async (req, res) => {
  try {
    const teamId = req.caller.team_id
    rememberPublicBaseUrl(req)
    res.json(telnyxEnabledFor(teamId) ? await quoteNumberTelnyx(teamId, choiceFrom(req.body)) : await quoteNumber(teamId, choiceFrom(req.body)))
  } catch (e) {
    fail(res, e)
  }
})

// Achat réel. L'admin envoie le prix qu'il a vu et confirmé ; le serveur le
// recontrôle avant de commander.
telephonyRouter.post('/numbers/order', async (req, res) => {
  try {
    const teamId = req.caller.team_id
    rememberPublicBaseUrl(req)
    const expected = Number(req.body?.expectedTotal)
    const result = telnyxEnabledFor(teamId)
      ? await orderNumberTelnyx(teamId, choiceFrom(req.body), expected)
      : await orderNumber(teamId, choiceFrom(req.body), expected)
    syncSoon(req.caller.team_id)
    res.json(result)
  } catch (e) {
    fail(res, e)
  }
})

telephonyRouter.post('/account/activate', async (req, res) => {
  try {
    const result = await activateAccount(req.caller.team_id)
    syncSoon(req.caller.team_id)
    res.json(result)
  } catch (e) {
    fail(res, e)
  }
})

telephonyRouter.post('/orders/:id/dismiss', (req, res) => {
  dismissOrder(req.caller.team_id, req.params.id)
  res.json({ ok: true })
})

telephonyRouter.post('/orders/:id/paid', (req, res) => {
  markOrderPaid(req.caller.team_id, req.params.id)
  syncSoon(req.caller.team_id)
  res.json({ ok: true })
})

telephonyRouter.post('/numbers/:serviceName/configure', async (req, res) => {
  if (!SERVICE_NAME.test(req.params.serviceName)) return res.status(400).json({ error: 'Numéro invalide.' })
  try {
    await reconfigureNow(req.caller.team_id, req.params.serviceName)
    res.json(numbersOverview(req.caller.team_id))
  } catch (e) {
    fail(res, e)
  }
})

telephonyRouter.delete('/numbers/:serviceName', async (req, res) => {
  if (!SERVICE_NAME.test(req.params.serviceName)) return res.status(400).json({ error: 'Numéro invalide.' })
  try {
    const teamId = req.caller.team_id
    if (isTelnyxNumber(teamId, req.params.serviceName)) await releaseNumberTelnyx(teamId, req.params.serviceName)
    else await releaseNumber(teamId, req.params.serviceName)
    syncSoon(req.caller.team_id)
    res.json({ ok: true })
  } catch (e) {
    fail(res, e)
  }
})

// ---------- Appels ----------

// Le nom du client vient de la fiche créée depuis l'appel si elle existe,
// sinon de la fiche la plus récente avec le même numéro (client déjà connu).
// Colonnes listées une à une : l'adresse du fichier audio (propre au
// fournisseur) ne doit jamais sortir de l'API.
// Appels de l'équipe avec le nom du client (fiche liée, sinon fiche au même numéro). Les routes
// ajoutent leurs conditions après « WHERE c.team_id = ? ».
const CALLS_QUERY = `SELECT c.id, c.direction, c.from_number, c.to_number, c.status, c.duration_seconds,
         (c.recording_url IS NOT NULL) AS has_recording, c.summary, c.transcription, c.transcription_status,
         c.started_at, c.ended_at, c.intervention_id, c.callback_at,
         i.reference AS intervention_reference,
         COALESCE(
           NULLIF(TRIM(i.client_first_name || ' ' || i.client_last_name), ''),
           (SELECT NULLIF(TRIM(k.client_first_name || ' ' || k.client_last_name), '')
              FROM interventions k
              WHERE k.team_id = c.team_id
                AND k.phone IS NOT NULL
                AND REPLACE(REPLACE(k.phone, ' ', ''), '.', '') IN (
                  CASE WHEN c.direction = 'inbound' THEN c.from_number ELSE c.to_number END,
                  '0' || SUBSTR(CASE WHEN c.direction = 'inbound' THEN c.from_number ELSE c.to_number END, 4)
                )
              ORDER BY k.created_at DESC LIMIT 1)
         ) AS client_name
       FROM calls c
       LEFT JOIN interventions i ON i.id = c.intervention_id
       WHERE c.team_id = ?`

telephonyRouter.get('/calls', (req, res) => {
  const rows = db.prepare(`${CALLS_QUERY} ORDER BY c.started_at DESC LIMIT 200`).all(req.caller.team_id)
  res.json(rows.map((r) => ({ ...r, has_recording: Boolean(r.has_recording) })))
})

// ----- Onglet « À rappeler » : appels reçus qui n'ont pas donné de fiche -----
const CALLBACK_DAYS = 14
const digitsOf = (n) => String(n ?? '').replace(/\D/g, '')
const numberKey = (n) => digitsOf(n).slice(-9)

// Un client par numéro : son dernier appel sans fiche (14 derniers jours), pas encore rappelé.
telephonyRouter.get('/a-rappeler', (req, res) => {
  const since = new Date(Date.now() - CALLBACK_DAYS * 86400000).toISOString()
  const rows = db
    .prepare(`${CALLS_QUERY} AND c.direction = 'inbound' AND c.intervention_id IS NULL AND c.callback_at IS NULL AND c.from_number IS NOT NULL AND c.started_at >= ? ORDER BY c.started_at DESC`)
    .all(req.caller.team_id, since)
  const byNumber = new Map()
  for (const r of rows) {
    const key = numberKey(r.from_number)
    if (key.length < 6) continue
    const entry = byNumber.get(key)
    if (entry) entry.calls += 1
    else byNumber.set(key, { number: r.from_number, name: r.client_name, last_call_id: r.id, last_at: r.started_at, duration_seconds: r.duration_seconds, summary: r.summary, calls: 1 })
  }
  res.json({ days: CALLBACK_DAYS, count: byNumber.size, items: [...byNumber.values()] })
})

// « C'est fait » (done: true) ou « Remettre à rappeler » (done: false) pour un numéro.
telephonyRouter.post('/a-rappeler/done', (req, res) => {
  const key = numberKey(req.body?.number)
  if (key.length < 6) return res.status(400).json({ error: 'Numéro invalide' })
  const done = req.body?.done !== false
  const ids = db
    .prepare("SELECT id, from_number FROM calls WHERE team_id = ? AND direction = 'inbound' AND intervention_id IS NULL")
    .all(req.caller.team_id)
    .filter((c) => numberKey(c.from_number) === key)
    .map((c) => c.id)
  const mark = db.prepare('UPDATE calls SET callback_at = ? WHERE id = ?')
  const at = done ? new Date().toISOString() : null
  for (const id of ids) mark.run(at, id)
  audit(req, { action: 'call.callback', entity: 'call', summary: `${done ? 'Client rappelé' : 'Client remis à rappeler'} : ${req.body?.number} (${ids.length} appel${ids.length > 1 ? 's' : ''})` })
  broadcast('call_update', {}, req.caller.team_id)
  res.json({ ok: true, updated: ids.length })
})

// ----- Onglet « Statistiques » : activité des appels reçus -----
const parisDayOf = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })
// « 10 h » en français : on ne garde que les chiffres.
const parisHourOf = (iso) => parseInt(new Date(iso).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }), 10) % 24
// 0 = lundi … 6 = dimanche
const parisWeekdayOf = (iso) => (new Date(`${parisDayOf(iso)}T12:00:00Z`).getUTCDay() + 6) % 7

telephonyRouter.get('/stats', (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30
  const since = new Date(Date.now() - days * 86400000).toISOString()
  const calls = db
    .prepare("SELECT id, from_number, duration_seconds, started_at, intervention_id, callback_at FROM calls WHERE team_id = ? AND direction = 'inbound' AND started_at >= ? ORDER BY started_at")
    .all(req.caller.team_id, since)

  const byDay = new Map()
  for (let i = days - 1; i >= 0; i--) byDay.set(parisDayOf(new Date(Date.now() - i * 86400000).toISOString()), { calls: 0, fiches: 0 })
  const byHour = Array(24).fill(0)
  const byWeekday = Array(7).fill(0)
  const perNumber = new Map()
  let withFiche = 0
  let durationSum = 0
  let durationN = 0
  for (const c of calls) {
    const day = byDay.get(parisDayOf(c.started_at))
    if (day) {
      day.calls += 1
      if (c.intervention_id) day.fiches += 1
    }
    byHour[parisHourOf(c.started_at)] += 1
    byWeekday[parisWeekdayOf(c.started_at)] += 1
    if (c.intervention_id) withFiche += 1
    if (c.duration_seconds) {
      durationSum += c.duration_seconds
      durationN += 1
    }
    const key = numberKey(c.from_number)
    if (key.length >= 6) perNumber.set(key, (perNumber.get(key) ?? 0) + 1)
  }
  res.json({
    days,
    total: calls.length,
    with_fiche: withFiche,
    conversion: calls.length ? Math.round((withFiche / calls.length) * 1000) / 10 : null,
    avg_duration_seconds: durationN ? Math.round(durationSum / durationN) : null,
    total_duration_seconds: durationSum,
    callers: perNumber.size,
    repeat_callers: [...perNumber.values()].filter((n) => n >= 2).length,
    to_callback: calls.filter((c) => !c.intervention_id && !c.callback_at && Date.now() - Date.parse(c.started_at) <= CALLBACK_DAYS * 86400000).length,
    by_day: [...byDay.entries()].map(([date, v]) => ({ date, ...v })),
    by_hour: byHour,
    by_weekday: byWeekday,
  })
})

// Résumé et transcription d'un appel (affichés repliés sur la fiche créée depuis l'appel).
telephonyRouter.get('/calls/:id/summary', (req, res) => {
  const call = db
    .prepare('SELECT summary, transcription, transcription_status FROM calls WHERE id = ? AND team_id = ?')
    .get(req.params.id, req.caller.team_id)
  if (!call) return res.status(404).json({ error: 'Appel introuvable' })
  res.json(call)
})

// Relance la transcription d'un appel resté en erreur (ex. crédit épuisé à
// ce moment-là).
telephonyRouter.post('/calls/:id/transcribe', (req, res) => {
  const call = db.prepare('SELECT * FROM calls WHERE id = ? AND team_id = ?').get(req.params.id, req.caller.team_id)
  if (!call?.recording_url) return res.status(404).json({ error: 'Enregistrement introuvable' })
  const { openaiApiKey } = getTelephonyConfig(req.caller.team_id)
  if (!openaiApiKey) return res.status(400).json({ error: "La transcription n'est pas activée." })
  transcribeCallRecording({ callId: call.id, recordingUrl: call.recording_url, openaiApiKey }).catch(() => {})
  res.json({ ok: true })
})

// L'audio reste chez l'opérateur : on le relaie après avoir vérifié que
// l'appel demandé appartient bien à l'équipe de l'appelant.
telephonyRouter.get('/calls/:id/recording', async (req, res) => {
  const call = db.prepare('SELECT * FROM calls WHERE id = ? AND team_id = ?').get(req.params.id, req.caller.team_id)
  if (!call?.recording_url) return res.status(404).json({ error: 'Enregistrement introuvable' })

  // Qui écoute quel appel : tracé pour le bureau (les enregistrements sont confidentiels).
  if (req.caller.role !== 'admin') {
    audit(req, { action: 'call.listen', entity: 'call', id: call.id, summary: `Écoute de l'appel de ${call.from_number ?? 'numéro masqué'} du ${call.started_at?.slice(0, 16).replace('T', ' ')}` })
  }
  try {
    const audio = await downloadRecording(call.recording_url)
    res.type(audio.contentType).send(audio.buffer)
  } catch {
    res.status(502).json({ error: "Impossible de récupérer l'enregistrement." })
  }
})

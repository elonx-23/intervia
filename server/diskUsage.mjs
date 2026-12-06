import fs from 'node:fs'
import path from 'node:path'

import { BACKUP_DIR } from './backup.mjs'
import { LEGACY_TEAM_ID, db, now } from './db.mjs'
import { notifyAdmin } from './notify.mjs'
import { uploadsDir } from './routes/upload.mjs'
import { recordingsDir } from './telnyx.mjs'

// Espace disque du serveur (volume Railway) : la base, ses sauvegardes, les
// enregistrements d'appels et les photos y sont tous. Disque plein = plus
// rien ne s'enregistre (fiches, devis, factures) : on mesure, on prévient,
// et en dernier recours on libère de la place sur les sauvegardes, qui ne
// sont que des copies de la base.

const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : null
// Seuils réglables (tests) : alerte à 90 %, nettoyage d'urgence à 92 %.
const WARN_RATIO = Number(process.env.DISK_WARN_RATIO) || 0.9
const EMERGENCY_RATIO = Number(process.env.DISK_EMERGENCY_RATIO) || 0.92
const EMERGENCY_KEEP_BACKUPS = 3

function sizeOf(target) {
  try {
    const stat = fs.statSync(target)
    if (!stat.isDirectory()) return { bytes: stat.size, files: 1 }
    let bytes = 0
    let files = 0
    for (const name of fs.readdirSync(target)) {
      const sub = sizeOf(path.join(target, name))
      bytes += sub.bytes
      files += sub.files
    }
    return { bytes, files }
  } catch {
    return { bytes: 0, files: 0 }
  }
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} Mo`

export function diskReport() {
  const volume = path.dirname(dbPath ?? recordingsDir)
  let total = 0
  let free = 0
  try {
    const s = fs.statfsSync(volume)
    total = s.blocks * s.bsize
    free = s.bavail * s.bsize
  } catch {
    // statfs indisponible : seulement le détail par dossier
  }
  const base = dbPath ? ['', '-wal', '-shm'].reduce((n, suffix) => n + sizeOf(`${dbPath}${suffix}`).bytes, 0) : 0
  return {
    total,
    free,
    used: total ? total - free : 0,
    parts: {
      base: { bytes: base, files: 1 },
      sauvegardes: sizeOf(BACKUP_DIR),
      enregistrements: sizeOf(recordingsDir),
      photos: sizeOf(uploadsDir),
      whatsapp: sizeOf(path.join(volume, 'whatsapp-auth')),
    },
  }
}

function logReport(r) {
  const parts = Object.entries(r.parts)
    .map(([k, v]) => `${k} ${mb(v.bytes)}${v.files > 1 ? ` (${v.files} fichiers)` : ''}`)
    .join(', ')
  const head = r.total ? `${mb(r.used)} sur ${mb(r.total)} (${Math.round((r.used / r.total) * 100)} %)` : 'taille inconnue'
  console.log(`[disque] ${head} — ${parts}`)
}

// Garde les sauvegardes les plus récentes et supprime les plus anciennes.
function pruneBackups(keep) {
  let freed = 0
  try {
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.db'))
      .sort()
    for (const f of files.slice(0, Math.max(0, files.length - keep))) {
      const full = path.join(BACKUP_DIR, f)
      freed += fs.statSync(full).size
      fs.unlinkSync(full)
    }
  } catch (e) {
    console.log(`[disque] nettoyage des sauvegardes impossible : ${e.message}`)
  }
  return freed
}

let lastWarnDay = null

// Alerte dans l'app pour l'admin de la plateforme (équipe historique, et
// équipes dont les appels arrivent par l'opérateur de l'admin).
function alertAdmins(r) {
  const teams = new Set()
  try {
    for (const t of db.prepare('SELECT id FROM teams WHERE id = ?').all(LEGACY_TEAM_ID)) teams.add(t.id)
    for (const t of db.prepare('SELECT DISTINCT team_id AS id FROM pushover_calls WHERE team_id IS NOT NULL').all()) teams.add(t.id)
  } catch {
    // table des appels absente : seule l'équipe historique est prévenue
  }
  for (const teamId of teams) {
    notifyAdmin(
      teamId,
      'disque_plein',
      '⚠️ Espace disque du serveur presque plein',
      `${mb(r.used)} utilisés sur ${mb(r.total)}. Quand il sera plein, plus rien ne pourra être enregistré (fiches, devis, factures, appels). Agrandissez le disque sur Railway.`,
    )
  }
}

/** Au démarrage puis toutes les 6 h : mesure, alerte, et protection d'urgence. Ne lève jamais. */
export function checkDisk() {
  try {
    let r = diskReport()
    logReport(r)
    if (!r.total) return r
    if (r.used / r.total >= EMERGENCY_RATIO) {
      // Seulement d'anciennes copies de la base : aucun devis, aucune facture,
      // aucune donnée de la base elle-même n'est jamais supprimé.
      const freed = pruneBackups(EMERGENCY_KEEP_BACKUPS)
      if (freed) {
        console.log(`[disque] urgence : ${mb(freed)} libérés en ne gardant que les ${EMERGENCY_KEEP_BACKUPS} sauvegardes les plus récentes`)
        r = diskReport()
        logReport(r)
      }
    }
    const day = now().slice(0, 10)
    if (r.used / r.total >= WARN_RATIO && lastWarnDay !== day) {
      lastWarnDay = day
      alertAdmins(r)
    }
    return r
  } catch (e) {
    console.log(`[disque] vérification impossible : ${e.message}`)
    return null
  }
}

import { db } from './db.mjs'

// « Saint-Denis » existe deux fois : en Seine-Saint-Denis (93200) et à La Réunion (97400). La saisie d'adresse
// propose les deux et il arrive qu'on prenne la mauvaise : la fiche part alors dans le département 974.
// Pour une entreprise dont l'activité est (presque) toute en Île-de-France, c'est forcément une erreur : on remet
// le code postal de Saint-Denis 93.
const IDF = new Set(['75', '77', '78', '91', '92', '93', '94', '95'])
const SAINT_DENIS_93 = '93200'
const isSaintDenis = (city) => String(city ?? '').trim().toLowerCase().replace(/\s+/g, '-') === 'saint-denis'
const isReunion = (cp) => /^974\d\d$/.test(String(cp ?? '').replace(/\s/g, ''))

const cache = new Map() // équipe → { at, idf }
function teamIsIdf(teamId) {
  const hit = cache.get(teamId)
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.idf
  const rows = db.prepare("SELECT postal_code FROM interventions WHERE team_id = ? AND postal_code IS NOT NULL AND postal_code != ''").all(teamId)
  const idf = rows.length >= 5 && rows.filter((r) => IDF.has(String(r.postal_code).slice(0, 2))).length / rows.length >= 0.8
  cache.set(teamId, { at: Date.now(), idf })
  return idf
}

// Code postal à enregistrer pour (ville, code postal saisis) : corrigé si c'est le Saint-Denis de La Réunion
// pour une équipe francilienne, sinon inchangé.
export function fixPostal(teamId, city, postalCode) {
  return isSaintDenis(city) && isReunion(postalCode) && teamIsIdf(teamId) ? SAINT_DENIS_93 : postalCode
}

// Corrige les fiches, rapports et documents déjà enregistrés.
export function fixSavedPostalCodes() {
  const teams = db.prepare("SELECT DISTINCT team_id FROM interventions WHERE team_id IS NOT NULL AND postal_code LIKE '974%'").all()
  let fixed = 0
  for (const { team_id: teamId } of teams) {
    if (!teamIsIdf(teamId)) continue
    for (const table of ['interventions', 'intervention_reports', 'documents']) {
      const rows = db.prepare(`SELECT id, city, postal_code FROM ${table} WHERE team_id = ? AND postal_code LIKE '974%'`).all(teamId)
      for (const r of rows) {
        if (!isSaintDenis(r.city)) continue
        db.prepare(`UPDATE ${table} SET postal_code = ? WHERE id = ?`).run(SAINT_DENIS_93, r.id)
        fixed += 1
      }
    }
  }
  if (fixed > 0) console.log(`[données] ${fixed} adresse(s) « Saint-Denis » remise(s) en Seine-Saint-Denis (93200) au lieu de La Réunion`)
}

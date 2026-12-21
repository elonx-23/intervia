import { db } from './db.mjs'

// Rapprochement d'un devis / d'une facture avec la fiche d'intervention dont il est la suite,
// quand personne ne les a reliés : un technicien fait ses devis et factures de son côté, sans
// passer par la fiche. On les rapproche s'ils portent le MÊME NOM de client et la MÊME ADRESSE,
// et si le document a été créé après la fiche (douze heures de tolérance). Un document sans
// fiche n'est rattaché qu'à UNE fiche : la plus récente qui le précède.

const strip = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

// « Jean Dupont » = « DUPONT jean » : les mots du nom, triés.
const nameKey = (first, last) => strip(`${first ?? ''} ${last ?? ''}`).split(' ').filter(Boolean).sort().join(' ')

// Même adresse : identique, ou l'une contient l'autre mot pour mot (« 12 rue de la Paix » dans
// « 12 rue de la Paix 75002 Paris », mais pas « 2 rue de la Paix » dans « 12 rue de la Paix »).
function sameAddress(a, b) {
  if (a.length < 5 || b.length < 5) return false
  return a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `)
}

const TOLERANCE_MS = 12 * 3600 * 1000

// Map « id du document » → { interventionId, kind } pour les devis/factures de l'équipe qui n'ont
// pas de fiche rattachée mais correspondent à l'une d'elles.
export function matchUnlinkedDocuments(teamId) {
  const fiches = db
    .prepare('SELECT id, client_first_name, client_last_name, address, created_at FROM interventions WHERE team_id = ?')
    .all(teamId)
    .map((i) => ({ id: i.id, name: nameKey(i.client_first_name, i.client_last_name), address: strip(i.address), at: Date.parse(i.created_at) }))
    .filter((i) => i.name.length >= 3 && i.address.length >= 5)
  const out = new Map()
  if (fiches.length === 0) return out

  const docs = db
    .prepare(
      "SELECT id, kind, client_first_name, client_last_name, address, created_at FROM documents WHERE team_id = ? AND intervention_id IS NULL AND deleted_at IS NULL",
    )
    .all(teamId)
  for (const d of docs) {
    const name = nameKey(d.client_first_name, d.client_last_name)
    const address = strip(d.address)
    if (name.length < 3 || address.length < 5) continue
    const at = Date.parse(d.created_at)
    let best = null
    for (const i of fiches) {
      if (i.name !== name || i.at - at > TOLERANCE_MS || !sameAddress(i.address, address)) continue
      if (!best || i.at > best.at) best = i
    }
    if (best) out.set(d.id, { interventionId: best.id, kind: d.kind })
  }
  return out
}

import { Router } from 'express'

import { db } from '../db.mjs'
import { requireAdmin, requireAuth } from '../auth.mjs'

export const statsRouter = Router()
statsRouter.use(requireAuth)

// node:sqlite refuse de bind un paramètre `undefined` (crash 500 brut) —
// mieux vaut un 400 explicite si from/to manquent que de laisser fuiter une
// TypeError SQLite.
function requireRange(req, res) {
  const { from, to } = req.query
  if (!from || !to) {
    res.status(400).json({ error: 'Paramètres from/to requis' })
    return null
  }
  return { from, to }
}

// ===== Règles de calcul (identiques côté admin et côté technicien) =====
// - Les jours sont ceux de Paris (une intervention à 0 h 30 compte pour ce
//   jour-là, pas pour la veille en heure UTC).
// - Une intervention « terminée » l'est aussi une fois validée ou facturée,
//   et compte à la date où elle a été terminée.
// - Les documents supprimés ne comptent jamais.
const DONE = "('terminee','validee','facturee')"
const DONE_AT = 'COALESCE(completed_at, validated_at, created_at)'

function parisOffsetMs(t) {
  const d = new Date(t)
  return new Date(d.toLocaleString('en-US', { timeZone: 'Europe/Paris' })) - new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }))
}
// Minuit à Paris pour « AAAA-MM-JJ », en instant UTC (ISO).
function parisMidnightIso(day) {
  const [y, m, d] = day.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d)
  return new Date(guess - parisOffsetMs(guess)).toISOString()
}
// [début inclus, fin exclue) en ISO UTC pour les jours from..to de Paris.
function bounds(from, to) {
  const [y, m, d] = to.split('-').map(Number)
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
  return [parisMidnightIso(from), parisMidnightIso(next)]
}
// Jour de Paris (« AAAA-MM-JJ ») d'un instant ISO.
const parisDay = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })

function itemsTotalHT(items) {
  return items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0)
}

function totalHT(doc) {
  const ht = itemsTotalHT(JSON.parse(doc.items))
  const remise = doc.discount_value ? (doc.discount_type === 'percent' ? ht * (doc.discount_value / 100) : doc.discount_value) : 0
  return Math.max(0, ht - remise)
}

function totalTTC(doc) {
  return totalHT(doc) * (1 + doc.vat_rate / 100)
}

const cents = (n) => Math.round(n * 100) / 100
const sumTTC = (docs) => docs.reduce((sum, d) => sum + totalTTC(d), 0)

// Devis/factures d'un technicien : ceux des fiches qui lui sont attribuées, ou
// qu'il a faits lui-même sans fiche (documents.technicien_id). Même règle sur
// sa page et dans le classement de l'admin : les chiffres se recoupent.
function technicienDocs(technicienId, teamId, kind, where = '', params = []) {
  return db
    .prepare(
      `SELECT d.*, i.intervention_type FROM documents d
       LEFT JOIN interventions i ON i.id = d.intervention_id
       WHERE d.team_id = ? AND d.kind = ? AND d.deleted_at IS NULL
         AND COALESCE(i.technicien_id, d.technicien_id) = ? ${where}`,
    )
    .all(teamId, kind, technicienId, ...params)
}

statsRouter.get('/admin', requireAdmin, (req, res) => {
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const [start, end] = bounds(from, to)
  const teamId = req.caller.team_id

  // Interventions reçues dans la période (date de création).
  const totalInterventions = db
    .prepare('SELECT COUNT(*) AS c FROM interventions WHERE team_id = ? AND created_at >= ? AND created_at < ?')
    .get(teamId, start, end).c

  // CA facturé = total TTC des factures émises dans la période ; panier moyen
  // = ce CA divisé par le nombre de ces factures (les deux se recoupent).
  const factures = db
    .prepare("SELECT * FROM documents WHERE kind = 'facture' AND team_id = ? AND deleted_at IS NULL AND issue_date BETWEEN ? AND ?")
    .all(teamId, from, to)
  const ca = factures.reduce((sum, d) => sum + totalTTC(d), 0)
  const panierMoyen = factures.length ? ca / factures.length : 0

  // En cours = état actuel (pas lié à la période).
  const enCours = db.prepare("SELECT COUNT(*) AS c FROM interventions WHERE status = 'en_cours' AND team_id = ?").get(teamId).c
  const terminees = db
    .prepare(`SELECT COUNT(*) AS c FROM interventions WHERE status IN ${DONE} AND team_id = ? AND ${DONE_AT} >= ? AND ${DONE_AT} < ?`)
    .get(teamId, start, end).c

  // Factures à encaisser = toutes celles émises et pas encore payées (état actuel).
  const unpaid = db
    .prepare("SELECT * FROM documents WHERE kind = 'facture' AND status = 'emise' AND team_id = ? AND deleted_at IS NULL")
    .all(teamId)
  const caImpaye = unpaid.reduce((sum, d) => sum + totalTTC(d), 0)

  // Taux de signature : devis présentés au client dans la période (envoyés,
  // signés ou expirés — un brouillon jamais montré ne compte pas).
  const devisTotal = db
    .prepare(
      "SELECT COUNT(*) AS c FROM documents WHERE kind = 'devis' AND team_id = ? AND deleted_at IS NULL AND status != 'brouillon' AND issue_date BETWEEN ? AND ?",
    )
    .get(teamId, from, to).c
  const devisSignes = db
    .prepare(
      "SELECT COUNT(*) AS c FROM documents WHERE kind = 'devis' AND status = 'signe' AND team_id = ? AND deleted_at IS NULL AND issue_date BETWEEN ? AND ?",
    )
    .get(teamId, from, to).c
  const tauxConversion = devisTotal > 0 ? (devisSignes / devisTotal) * 100 : null

  // Répartition par technicien — mêmes règles que sa propre page de stats,
  // pour que les chiffres se recoupent exactement.
  const techniciens = db.prepare('SELECT id, first_name, last_name FROM technicians WHERE active = 1 AND team_id = ?').all(teamId)
  const byTechnicien = techniciens.map((t) => ({
    technicien_id: t.id,
    name: `${t.first_name} ${t.last_name}`.trim(),
    ...technicienCounts(t.id, teamId, from, to),
  }))
  byTechnicien.sort((a, b) => b.ca - a.ca)

  // Par secteur : nombre reçu dans la période, CA (montant des fiches) de
  // celles terminées dans la période.
  const bySecteur = db
    .prepare(
      `SELECT intervention_type AS type,
              SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS total,
              COALESCE(SUM(CASE WHEN status IN ${DONE} AND ${DONE_AT} >= ? AND ${DONE_AT} < ? THEN amount ELSE 0 END), 0) AS ca
       FROM interventions
       WHERE team_id = ? AND intervention_type != ''
       GROUP BY intervention_type
       HAVING total > 0 OR ca > 0
       ORDER BY ca DESC`,
    )
    .all(start, end, start, end, teamId)

  res.json({
    total_interventions: totalInterventions,
    ca: cents(ca),
    nb_factures: factures.length,
    en_cours: enCours,
    terminees,
    factures_impayees: unpaid.length,
    ca_impaye: cents(caImpaye),
    panier_moyen: cents(panierMoyen),
    devis_total: devisTotal,
    devis_signes: devisSignes,
    taux_conversion: tauxConversion,
    by_technicien: byTechnicien,
    by_secteur: bySecteur,
  })
})

// Série CA/jour sur la période — alimente le petit graphique du tableau de
// bord admin. Un jour sans facture apparaît quand même avec ca = 0 (pas de
// trou dans le graphique).
statsRouter.get('/admin/timeseries', requireAdmin, (req, res) => {
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const rows = db
    .prepare("SELECT * FROM documents WHERE kind = 'facture' AND team_id = ? AND deleted_at IS NULL AND issue_date BETWEEN ? AND ?")
    .all(req.caller.team_id, from, to)

  const byDay = new Map()
  for (const d of rows) {
    const day = d.issue_date.slice(0, 10)
    byDay.set(day, (byDay.get(day) ?? 0) + totalTTC(d))
  }

  // Formatage en date locale, jamais toISOString() (qui convertit en UTC et
  // décale la date d'un jour la nuit pour un fuseau en avance sur UTC).
  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

  const days = []
  const cur = new Date(`${from}T00:00:00`)
  const end = new Date(`${to}T00:00:00`)
  while (cur <= end) {
    const iso = isoLocal(cur)
    days.push({ date: iso, ca: Math.round((byDay.get(iso) ?? 0) * 100) / 100 })
    cur.setDate(cur.getDate() + 1)
  }
  res.json(days)
})

// ===== Vue d'ensemble du tableau de bord PC =====
// Tout ce qu'il faut pour le tableau de bord en UN appel : les chiffres de la
// période ET de la période précédente (pour les écarts), une série par jour de
// chaque indicateur (courbes), les factures à encaisser, l'état des fiches en
// cours, les appels. Mêmes règles de calcul que /admin ci-dessus.

// Jours « AAAA-MM-JJ » de from à to inclus (arithmétique UTC : aucun décalage
// possible selon le fuseau du serveur).
function daysBetween(from, to) {
  const days = []
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  const end = Date.UTC(ty, tm - 1, td)
  for (let t = Date.UTC(fy, fm - 1, fd); t <= end; t += 86400000) days.push(new Date(t).toISOString().slice(0, 10))
  return days
}

// Nombre de jours entre deux dates « AAAA-MM-JJ ».
function dayDiff(later, earlier) {
  const ms = (day) => {
    const [y, m, d] = day.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((ms(later) - ms(earlier)) / 86400000)
}

function periodFigures(teamId, from, to) {
  const [start, end] = bounds(from, to)
  const days = daysBetween(from, to)
  const zero = () => new Map(days.map((d) => [d, 0]))
  const add = (map, day, n = 1) => {
    if (map.has(day)) map.set(day, map.get(day) + n)
  }

  const caByDay = zero()
  const encaisseByDay = zero()
  const interventionsByDay = zero()
  const termineesByDay = zero()
  const devisByDay = zero()
  const signesByDay = zero()

  const factures = db
    .prepare("SELECT * FROM documents WHERE kind = 'facture' AND team_id = ? AND deleted_at IS NULL AND issue_date BETWEEN ? AND ?")
    .all(teamId, from, to)
  let ca = 0
  for (const d of factures) {
    const ttc = totalTTC(d)
    ca += ttc
    add(caByDay, d.issue_date.slice(0, 10), ttc)
  }

  const payees = db
    .prepare(
      "SELECT * FROM documents WHERE kind = 'facture' AND status = 'payee' AND team_id = ? AND deleted_at IS NULL AND paid_at >= ? AND paid_at < ?",
    )
    .all(teamId, start, end)
  let encaisse = 0
  for (const d of payees) {
    const ttc = totalTTC(d)
    encaisse += ttc
    add(encaisseByDay, parisDay(d.paid_at), ttc)
  }

  const created = db.prepare('SELECT created_at FROM interventions WHERE team_id = ? AND created_at >= ? AND created_at < ?').all(teamId, start, end)
  for (const r of created) add(interventionsByDay, parisDay(r.created_at))

  const done = db
    .prepare(`SELECT ${DONE_AT} AS t FROM interventions WHERE status IN ${DONE} AND team_id = ? AND ${DONE_AT} >= ? AND ${DONE_AT} < ?`)
    .all(teamId, start, end)
  for (const r of done) add(termineesByDay, parisDay(r.t))

  const devis = db
    .prepare(
      "SELECT issue_date, status FROM documents WHERE kind = 'devis' AND team_id = ? AND deleted_at IS NULL AND status != 'brouillon' AND issue_date BETWEEN ? AND ?",
    )
    .all(teamId, from, to)
  let signes = 0
  for (const d of devis) {
    const day = d.issue_date.slice(0, 10)
    add(devisByDay, day)
    if (d.status === 'signe') {
      signes += 1
      add(signesByDay, day)
    }
  }

  return {
    figures: {
      ca: cents(ca),
      encaisse: cents(encaisse),
      interventions: created.length,
      terminees: done.length,
      nb_factures: factures.length,
      panier_moyen: cents(factures.length ? ca / factures.length : 0),
      devis_total: devis.length,
      devis_signes: signes,
      taux_conversion: devis.length > 0 ? (signes / devis.length) * 100 : null,
    },
    series: days.map((date) => ({
      date,
      ca: cents(caByDay.get(date)),
      encaisse: cents(encaisseByDay.get(date)),
      interventions: interventionsByDay.get(date),
      terminees: termineesByDay.get(date),
      devis: devisByDay.get(date),
      signes: signesByDay.get(date),
    })),
  }
}

statsRouter.get('/admin/overview', requireAdmin, (req, res) => {
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const teamId = req.caller.team_id
  const prevRange = previousRange(from, to)
  const [start, end] = bounds(from, to)

  const current = periodFigures(teamId, from, to)
  const previous = periodFigures(teamId, prevRange.from, prevRange.to)

  // À encaisser (état actuel) : les plus anciennes échéances en premier.
  const today = parisDay(new Date().toISOString())
  const unpaid = db
    .prepare("SELECT * FROM documents WHERE kind = 'facture' AND status = 'emise' AND team_id = ? AND deleted_at IS NULL")
    .all(teamId)
  const unpaidList = unpaid
    .map((d) => {
      const due = d.due_date ? d.due_date.slice(0, 10) : null
      return {
        id: d.id,
        number: d.number,
        client: [d.client_first_name, d.client_last_name].filter(Boolean).join(' ') || 'Client sans nom',
        amount: cents(totalTTC(d)),
        issue_date: d.issue_date,
        due_date: due,
        days_late: due && due < today ? dayDiff(today, due) : 0,
      }
    })
    .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'))

  // Fiches « vivantes » en ce moment, par étape.
  const pipelineRows = db
    .prepare("SELECT status, COUNT(*) AS c FROM interventions WHERE team_id = ? AND status IN ('en_attente','assignee','acceptee','en_cours') GROUP BY status")
    .all(teamId)
  const byStatus = Object.fromEntries(pipelineRows.map((r) => [r.status, r.c]))

  const techniciens = db.prepare('SELECT id, first_name, last_name FROM technicians WHERE active = 1 AND team_id = ?').all(teamId)
  const byTechnicien = techniciens
    .map((t) => ({ technicien_id: t.id, name: `${t.first_name} ${t.last_name}`.trim(), ...technicienCounts(t.id, teamId, from, to) }))
    .sort((a, b) => b.ca - a.ca)

  const bySecteur = db
    .prepare(
      `SELECT intervention_type AS type,
              SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS total,
              COALESCE(SUM(CASE WHEN status IN ${DONE} AND ${DONE_AT} >= ? AND ${DONE_AT} < ? THEN amount ELSE 0 END), 0) AS ca
       FROM interventions
       WHERE team_id = ? AND intervention_type != ''
       GROUP BY intervention_type
       HAVING total > 0 OR ca > 0
       ORDER BY ca DESC`,
    )
    .all(start, end, start, end, teamId)

  const callRow = db
    .prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN intervention_id IS NOT NULL THEN 1 ELSE 0 END) AS with_intervention, MAX(started_at) AS last_at FROM calls WHERE team_id = ? AND direction = 'inbound' AND started_at >= ? AND started_at < ?",
    )
    .get(teamId, start, end)

  res.json({
    range: { from, to },
    previous_range: prevRange,
    generated_at: new Date().toISOString(),
    current: current.figures,
    previous: previous.figures,
    series: current.series,
    series_prev: previous.series,
    en_cours: db.prepare("SELECT COUNT(*) AS c FROM interventions WHERE status = 'en_cours' AND team_id = ?").get(teamId).c,
    factures_impayees: unpaid.length,
    ca_impaye: cents(sumTTC(unpaid)),
    unpaid_list: unpaidList.slice(0, 6),
    by_status: byStatus,
    by_technicien: byTechnicien,
    by_secteur: bySecteur,
    calls: { total: callRow.total ?? 0, with_intervention: callRow.with_intervention ?? 0, last_at: callRow.last_at ?? null },
  })
})

// Compte interventions/CA/terminées pour un technicien sur une fenêtre
// donnée — factorisé pour être rejoué à l'identique sur la période actuelle
// ET sur la période précédente (comparaison "vs période précédente").
function technicienCounts(technicienId, teamId, from, to) {
  const [start, end] = bounds(from, to)
  // Reçues (assignées à lui) dans la période.
  const totalInterventions = db
    .prepare('SELECT COUNT(*) AS c FROM interventions WHERE technicien_id = ? AND team_id = ? AND created_at >= ? AND created_at < ?')
    .get(technicienId, teamId, start, end).c
  // Terminées dans la période.
  const terminees = db
    .prepare(
      `SELECT COUNT(*) AS c FROM interventions
       WHERE technicien_id = ? AND team_id = ? AND status IN ${DONE} AND ${DONE_AT} >= ? AND ${DONE_AT} < ?`,
    )
    .get(technicienId, teamId, start, end).c
  // Chiffre d'affaires = ses factures émises dans la période (même règle que le
  // « CA facturé » de l'entreprise) ; encaissé = ses factures payées dans la période.
  const factures = technicienDocs(technicienId, teamId, 'facture', 'AND d.issue_date BETWEEN ? AND ?', [from, to])
  const ca = sumTTC(factures)
  const encaisse = sumTTC(
    technicienDocs(technicienId, teamId, 'facture', "AND d.status = 'payee' AND d.paid_at >= ? AND d.paid_at < ?", [start, end]),
  )
  // Devis montrés au client dans la période (un brouillon ne compte pas), et signés.
  const devis = technicienDocs(technicienId, teamId, 'devis', "AND d.status != 'brouillon' AND d.issue_date BETWEEN ? AND ?", [from, to])
  return {
    total_interventions: totalInterventions,
    terminees,
    ca: cents(ca),
    ca_ht: cents(factures.reduce((sum, d) => sum + totalHT(d), 0)),
    nb_factures: factures.length,
    panier_moyen: cents(factures.length ? ca / factures.length : 0),
    encaisse: cents(encaisse),
    devis_total: devis.length,
    devis_signes: devis.filter((d) => d.status === 'signe').length,
  }
}

// Fenêtre immédiatement précédente, de même durée — sert de base à la
// comparaison "vs période précédente" affichée au technicien (élément de
// motivation plutôt qu'un chiffre brut isolé).
function previousRange(from, to) {
  const fromDate = new Date(`${from}T00:00:00`)
  const toDate = new Date(`${to}T00:00:00`)
  const spanDays = Math.round((toDate - fromDate) / 86400000) + 1
  const prevTo = new Date(fromDate)
  prevTo.setDate(prevTo.getDate() - 1)
  const prevFrom = new Date(prevTo)
  prevFrom.setDate(prevFrom.getDate() - (spanDays - 1))
  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return { from: isoLocal(prevFrom), to: isoLocal(prevTo) }
}

statsRouter.get('/technicien', (req, res) => {
  if (req.caller.role !== 'technicien') return res.status(403).json({ error: 'Accès refusé' })
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const { technicien_id: technicienId, team_id: teamId } = req.caller

  const current = technicienCounts(technicienId, teamId, from, to)
  const prevRange = previousRange(from, to)
  const previous = technicienCounts(technicienId, teamId, prevRange.from, prevRange.to)

  // Reste à encaisser : ses factures émises et pas encore payées (état actuel).
  const unpaid = technicienDocs(technicienId, teamId, 'facture', "AND d.status = 'emise'")

  // Répartition par type d'intervention : son chiffre facturé de la période,
  // classé selon le type de la fiche (« Autre » pour une facture sans fiche).
  const bySecteurMap = new Map()
  for (const f of technicienDocs(technicienId, teamId, 'facture', 'AND d.issue_date BETWEEN ? AND ?', [from, to])) {
    const type = f.intervention_type || 'Autre'
    const entry = bySecteurMap.get(type) ?? { type, total: 0, ca: 0 }
    entry.total += 1
    entry.ca += totalTTC(f)
    bySecteurMap.set(type, entry)
  }
  const bySecteur = [...bySecteurMap.values()].map((e) => ({ ...e, ca: cents(e.ca) })).sort((a, b) => b.ca - a.ca)

  res.json({
    ...current,
    total_interventions_prev: previous.total_interventions,
    terminees_prev: previous.terminees,
    ca_prev: previous.ca,
    encaisse_prev: previous.encaisse,
    nb_factures_prev: previous.nb_factures,
    panier_moyen_prev: previous.panier_moyen,
    a_encaisser: cents(sumTTC(unpaid)),
    nb_a_encaisser: unpaid.length,
    by_secteur: bySecteur,
  })
})

// Série CA/jour du technicien sur la période : ses factures émises chaque jour
// (même règle que son chiffre d'affaires ci-dessus).
statsRouter.get('/technicien/timeseries', (req, res) => {
  if (req.caller.role !== 'technicien') return res.status(403).json({ error: 'Accès refusé' })
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const factures = technicienDocs(req.caller.technicien_id, req.caller.team_id, 'facture', 'AND d.issue_date BETWEEN ? AND ?', [from, to])
  const byDay = new Map()
  for (const f of factures) {
    const day = f.issue_date.slice(0, 10)
    byDay.set(day, (byDay.get(day) ?? 0) + totalTTC(f))
  }

  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

  const days = []
  const cur = new Date(`${from}T00:00:00`)
  const end = new Date(`${to}T00:00:00`)
  while (cur <= end) {
    const iso = isoLocal(cur)
    days.push({ date: iso, ca: cents(byDay.get(iso) ?? 0) })
    cur.setDate(cur.getDate() + 1)
  }
  res.json(days)
})

statsRouter.get('/releve', (req, res) => {
  if (req.caller.role !== 'technicien') return res.status(403).json({ error: 'Accès refusé' })
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const rows = db
    .prepare(
      `SELECT * FROM interventions WHERE technicien_id = ? AND team_id = ? AND status IN ${DONE} AND ${DONE_AT} >= ? AND ${DONE_AT} < ? ORDER BY ${DONE_AT} ASC`,
    )
    .all(req.caller.technicien_id, req.caller.team_id, ...bounds(from, to))
  res.json(rows.map((r) => ({ ...r, photos: JSON.parse(r.photos) })))
})

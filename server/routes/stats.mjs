import { Router } from 'express'

import { db } from '../db.mjs'
import { requireAuth } from '../auth.mjs'
import { can, isStaff, requirePermission, seesAllDocuments } from '../permissions.mjs'
import { canonicalTrade, documentTrades } from '../trade.mjs'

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
// - Seules les factures ACQUITTÉES (payées) comptent dans les statistiques, au jour
//   de leur paiement. Celles qui restent à acquitter et les devis pas encore signés
//   ont leurs propres listes (/a-acquitter et /devis-non-signes).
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

// Factures acquittées de l'équipe dont le paiement tombe dans [start, end[.
const paidInvoices = (teamId, start, end) =>
  db
    .prepare("SELECT * FROM documents WHERE kind = 'facture' AND status = 'payee' AND team_id = ? AND deleted_at IS NULL AND paid_at >= ? AND paid_at < ?")
    .all(teamId, start, end)

// Répartition par métier : fiches reçues dans la période (nombre, d'après le type de la fiche, écrit « serrure »
// ou « Serrurerie » = un seul métier) et chiffre d'affaires des factures acquittées dans la période. Le métier d'une
// facture est DEVINÉ de son contenu (le texte de ses lignes), sans dépendre d'une fiche ni d'un article préenregistré :
// une facture « Pose serrure 5 points » est de la serrurerie, qu'elle soit rattachée à une fiche ou non. Une facture
// mêlant plusieurs métiers répartit son montant entre eux (voir trade.mjs).
function secteurBreakdown(teamId, start, end) {
  const byType = new Map()
  const entry = (type) => {
    if (!byType.has(type)) byType.set(type, { type, total: 0, ca: 0 })
    return byType.get(type)
  }
  const received = db
    .prepare(
      "SELECT intervention_type AS type, COUNT(*) AS c FROM interventions WHERE team_id = ? AND intervention_type != '' AND created_at >= ? AND created_at < ? GROUP BY intervention_type",
    )
    .all(teamId, start, end)
  for (const r of received) entry(canonicalTrade(r.type) ?? r.type.trim()).total += r.c
  const paid = db
    .prepare(
      `SELECT d.*, i.intervention_type FROM documents d
       LEFT JOIN interventions i ON i.id = d.intervention_id
       WHERE d.kind = 'facture' AND d.status = 'payee' AND d.team_id = ? AND d.deleted_at IS NULL AND d.paid_at >= ? AND d.paid_at < ?`,
    )
    .all(teamId, start, end)
  for (const d of paid) {
    const ttc = totalTTC(d)
    for (const { trade, share } of documentTrades(d, d.intervention_type)) entry(trade).ca += ttc * share
  }
  return [...byType.values()].map((e) => ({ ...e, ca: cents(e.ca) })).sort((a, b) => b.ca - a.ca || b.total - a.total)
}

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

// Factures acquittées d'un technicien dont le paiement tombe dans [start, end[.
const technicienPaidInvoices = (technicienId, teamId, start, end) =>
  technicienDocs(technicienId, teamId, 'facture', "AND d.status = 'payee' AND d.paid_at >= ? AND d.paid_at < ?", [start, end])

statsRouter.get('/admin', requirePermission('stats'), (req, res) => {
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const [start, end] = bounds(from, to)
  const teamId = req.caller.team_id

  // Interventions reçues dans la période (date de création).
  const totalInterventions = db
    .prepare('SELECT COUNT(*) AS c FROM interventions WHERE team_id = ? AND created_at >= ? AND created_at < ?')
    .get(teamId, start, end).c

  // CA = total TTC des factures acquittées dans la période ; panier moyen = ce CA
  // divisé par le nombre de ces factures (les deux se recoupent).
  const factures = paidInvoices(teamId, start, end)
  const ca = sumTTC(factures)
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

  const bySecteur = secteurBreakdown(teamId, start, end)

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
// bord admin : factures acquittées, au jour du paiement. Un jour sans paiement
// apparaît quand même avec ca = 0 (pas de trou dans le graphique).
statsRouter.get('/admin/timeseries', requirePermission('stats'), (req, res) => {
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const rows = paidInvoices(req.caller.team_id, ...bounds(from, to))

  const byDay = new Map()
  for (const d of rows) {
    const day = parisDay(d.paid_at)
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

// Heure de Paris sur deux chiffres (« 09 », « 14 »).
const parisHourPad = (iso) =>
  String(parseInt(new Date(iso).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }), 10) % 24).padStart(2, '0')

function periodFigures(teamId, from, to) {
  const [start, end] = bounds(from, to)
  // Un seul jour (aujourd'hui, hier) : les courbes passent à l'heure (24 points « AAAA-MM-JJTHH »)
  // au lieu d'un unique point.
  const hourly = from === to
  const days = hourly ? Array.from({ length: 24 }, (_, h) => `${from}T${String(h).padStart(2, '0')}`) : daysBetween(from, to)
  const slotOf = (iso) => (hourly ? `${parisDay(iso)}T${parisHourPad(iso)}` : parisDay(iso))
  const zero = () => new Map(days.map((d) => [d, 0]))
  const add = (map, day, n = 1) => {
    if (map.has(day)) map.set(day, map.get(day) + n)
  }

  const caByDay = zero()
  const interventionsByDay = zero()
  const termineesByDay = zero()
  const devisByDay = zero()
  const signesByDay = zero()

  // CA = factures acquittées, au jour de leur paiement.
  const factures = paidInvoices(teamId, start, end)
  let ca = 0
  for (const d of factures) {
    const ttc = totalTTC(d)
    ca += ttc
    add(caByDay, slotOf(d.paid_at), ttc)
  }

  const created = db.prepare('SELECT created_at FROM interventions WHERE team_id = ? AND created_at >= ? AND created_at < ?').all(teamId, start, end)
  for (const r of created) add(interventionsByDay, slotOf(r.created_at))

  const done = db
    .prepare(`SELECT ${DONE_AT} AS t FROM interventions WHERE status IN ${DONE} AND team_id = ? AND ${DONE_AT} >= ? AND ${DONE_AT} < ?`)
    .all(teamId, start, end)
  for (const r of done) add(termineesByDay, slotOf(r.t))

  // Devis présentés au client dans la période (par date d'émission) : sert au taux de signature.
  const devis = db
    .prepare(
      "SELECT issue_date, status, created_at FROM documents WHERE kind = 'devis' AND team_id = ? AND deleted_at IS NULL AND status != 'brouillon' AND issue_date BETWEEN ? AND ?",
    )
    .all(teamId, from, to)
  let conclus = 0
  for (const d of devis) {
    add(devisByDay, hourly ? slotOf(d.created_at) : d.issue_date.slice(0, 10))
    if (d.status === 'signe') conclus += 1
  }
  // Devis signés : comptés le jour (et l'heure) où le client les a SIGNÉS, pas le jour où ils ont été émis —
  // un devis émis lundi et signé jeudi apparaît jeudi.
  const signedRows = db
    .prepare("SELECT signed_at FROM documents WHERE kind = 'devis' AND status = 'signe' AND team_id = ? AND deleted_at IS NULL AND signed_at >= ? AND signed_at < ?")
    .all(teamId, start, end)
  const signes = signedRows.length
  for (const r of signedRows) add(signesByDay, slotOf(r.signed_at))

  return {
    figures: {
      ca: cents(ca),
      interventions: created.length,
      terminees: done.length,
      nb_factures: factures.length,
      panier_moyen: cents(factures.length ? ca / factures.length : 0),
      devis_total: devis.length,
      // Signés dans la période (jour de signature) ; « conclus » = parmi les devis présentés dans la période.
      devis_signes: signes,
      devis_conclus: conclus,
      taux_conversion: devis.length > 0 ? (conclus / devis.length) * 100 : null,
    },
    series: days.map((date) => ({
      date,
      ca: cents(caByDay.get(date)),
      interventions: interventionsByDay.get(date),
      terminees: termineesByDay.get(date),
      devis: devisByDay.get(date),
      signes: signesByDay.get(date),
    })),
  }
}

statsRouter.get('/admin/overview', requirePermission('stats'), (req, res) => {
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

  const bySecteur = secteurBreakdown(teamId, start, end)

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
  // Chiffre d'affaires = ses factures acquittées dans la période (même règle que le
  // CA de l'entreprise).
  const factures = technicienPaidInvoices(technicienId, teamId, start, end)
  const ca = sumTTC(factures)
  // Devis montrés au client dans la période (un brouillon ne compte pas), et signés.
  const devis = technicienDocs(technicienId, teamId, 'devis', "AND d.status != 'brouillon' AND d.issue_date BETWEEN ? AND ?", [from, to])
  return {
    total_interventions: totalInterventions,
    terminees,
    ca: cents(ca),
    ca_ht: cents(factures.reduce((sum, d) => sum + totalHT(d), 0)),
    nb_factures: factures.length,
    panier_moyen: cents(factures.length ? ca / factures.length : 0),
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

  // Répartition par métier : ses factures acquittées de la période, classées d'après leur contenu (voir secteurBreakdown).
  const [start, end] = bounds(from, to)
  const bySecteurMap = new Map()
  for (const f of technicienPaidInvoices(technicienId, teamId, start, end)) {
    const ttc = totalTTC(f)
    for (const { trade, share } of documentTrades(f, f.intervention_type)) {
      const entry = bySecteurMap.get(trade) ?? { type: trade, total: 0, ca: 0 }
      entry.total += share
      entry.ca += ttc * share
      bySecteurMap.set(trade, entry)
    }
  }
  const bySecteur = [...bySecteurMap.values()].map((e) => ({ ...e, total: Math.round(e.total * 10) / 10, ca: cents(e.ca) })).sort((a, b) => b.ca - a.ca)

  res.json({
    ...current,
    total_interventions_prev: previous.total_interventions,
    terminees_prev: previous.terminees,
    ca_prev: previous.ca,
    nb_factures_prev: previous.nb_factures,
    panier_moyen_prev: previous.panier_moyen,
    by_secteur: bySecteur,
  })
})

// Série CA/jour du technicien sur la période : ses factures acquittées, au jour du
// paiement (même règle que son chiffre d'affaires ci-dessus).
statsRouter.get('/technicien/timeseries', (req, res) => {
  if (req.caller.role !== 'technicien') return res.status(403).json({ error: 'Accès refusé' })
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const factures = technicienPaidInvoices(req.caller.technicien_id, req.caller.team_id, ...bounds(from, to))
  const byDay = new Map()
  for (const f of factures) {
    const day = parisDay(f.paid_at)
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

// ===== Onglets « À acquitter » et « Devis non signés » =====
// Même règle pour l'admin (toute l'équipe) et le technicien (ses documents). État
// actuel, pas lié à une période : ce sont des listes de choses à relancer.

// Documents du demandeur : toute l'équipe pour l'admin (avec le nom du technicien),
// seulement les siens pour un technicien. `where` porte sur l'alias « d ».
function docsOfCaller(caller, kind, where) {
  if (!isStaff(caller) && !seesAllDocuments(caller)) return technicienDocs(caller.technicien_id, caller.team_id, kind, `AND ${where}`)
  return db
    .prepare(
      `SELECT d.*, TRIM(COALESCE(t.first_name, '') || ' ' || COALESCE(t.last_name, '')) AS technicien_name
       FROM documents d
       LEFT JOIN interventions i ON i.id = d.intervention_id
       LEFT JOIN technicians t ON t.id = COALESCE(i.technicien_id, d.technicien_id)
       WHERE d.team_id = ? AND d.kind = ? AND d.deleted_at IS NULL AND ${where}`,
    )
    .all(caller.team_id, kind)
}

const clientName = (d) => [d.client_first_name, d.client_last_name].filter(Boolean).join(' ') || 'Client sans nom'

// Factures émises, pas encore payées : les plus en retard d'abord.
statsRouter.get('/a-acquitter', (req, res) => {
  if (!can(req.caller, 'documents')) return res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })
  const today = parisDay(new Date().toISOString())
  const items = docsOfCaller(req.caller, 'facture', "d.status = 'emise'")
    .map((d) => {
      const due = d.due_date ? d.due_date.slice(0, 10) : null
      return {
        id: d.id,
        number: d.number,
        client: clientName(d),
        amount: cents(totalTTC(d)),
        issue_date: d.issue_date.slice(0, 10),
        due_date: due,
        days_late: due && due < today ? dayDiff(today, due) : 0,
        relance_count: d.relance_count ?? 0,
        technicien: d.technicien_name || null,
      }
    })
    .sort((a, b) => (a.due_date ?? a.issue_date).localeCompare(b.due_date ?? b.issue_date) || a.number.localeCompare(b.number))
  const late = items.filter((i) => i.days_late > 0)
  res.json({
    count: items.length,
    total: cents(items.reduce((sum, i) => sum + i.amount, 0)),
    late_count: late.length,
    late_total: cents(late.reduce((sum, i) => sum + i.amount, 0)),
    items,
  })
})

// Devis montrés au client (envoyés ou expirés) mais pas signés : les plus anciens
// d'abord. Un brouillon jamais envoyé n'est pas « en attente de signature ».
statsRouter.get('/devis-non-signes', (req, res) => {
  if (!can(req.caller, 'documents')) return res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })
  const today = parisDay(new Date().toISOString())
  const items = docsOfCaller(req.caller, 'devis', "d.status != 'signe' AND d.status != 'brouillon'")
    .map((d) => {
      const validity = d.validity_date ? d.validity_date.slice(0, 10) : null
      const issued = d.issue_date.slice(0, 10)
      return {
        id: d.id,
        number: d.number,
        client: clientName(d),
        amount: cents(totalTTC(d)),
        issue_date: issued,
        validity_date: validity,
        expired: d.status === 'expire' || Boolean(validity && validity < today),
        days_waiting: dayDiff(today, issued),
        relance_count: d.relance_count ?? 0,
        technicien: d.technicien_name || null,
      }
    })
    .sort((a, b) => a.issue_date.localeCompare(b.issue_date) || a.number.localeCompare(b.number))
  const expired = items.filter((i) => i.expired)
  res.json({
    count: items.length,
    total: cents(items.reduce((sum, i) => sum + i.amount, 0)),
    expired_count: expired.length,
    items,
  })
})

// ===== Villes : interventions et rapports regroupés par ville =====
// Paris est découpé par arrondissement (code postal 75001 → 1er … 75020 → 20e). Une
// ville se reconnaît à son nom (sans accents ni majuscules : « Saint-Denis » =
// « saint denis ») ; sans nom, on prend le code postal.

const cityKey = (name) =>
  String(name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

// 75001–75020 (et 75116, l'ancien code du 16e) → 1 à 20 ; sinon null.
function parisArrondissement(postalCode) {
  const cp = String(postalCode ?? '').replace(/\s/g, '')
  if (cp === '75116') return 16
  return /^750(0[1-9]|1\d|20)$/.test(cp) ? Number(cp.slice(3)) : null
}

const cleanCp = (cp) => String(cp ?? '').replace(/\D/g, '')

// Département d'un code postal à 5 chiffres : 94200 → '94', 97400 → '974', 20190 → '2A'.
function deptOfPostal(postalCode) {
  const cp = cleanCp(postalCode)
  if (cp.length !== 5) return null
  if (cp.startsWith('97') || cp.startsWith('98')) return cp.slice(0, 3)
  if (cp.startsWith('20')) return Number(cp) <= 20199 ? '2A' : '2B'
  return cp.slice(0, 2)
}

// Ordre d'affichage des départements : Paris d'abord, puis la couronne 95 → 94 → 93 → 92 → 91 → 78 → 77,
// puis les autres départements du plus grand numéro au plus petit, l'outre-mer, et enfin « inconnu ».
const COURONNE = ['95', '94', '93', '92', '91', '78', '77']
function deptRank(dept) {
  if (!dept) return 1000
  if (dept === '75') return -1
  const i = COURONNE.indexOf(dept)
  if (i >= 0) return i
  if (dept.startsWith('97') || dept.startsWith('98')) return 500
  const n = dept === '2A' || dept === '2B' ? 20 : Number(dept)
  return 100 + (99 - n)
}

// { key, label, arr, dept, cp } d'une adresse : arr n'existe que pour Paris. Le CODE POSTAL prime sur
// le nom : « Paris » avec le code 94200 n'est pas Paris mais le Val-de-Marne.
function areaOf(city, postalCode) {
  const cp = cleanCp(postalCode)
  const dept = deptOfPostal(cp)
  const arr = parisArrondissement(cp)
  const name = String(city ?? '').trim()
  const key = cityKey(name)
  // « Paris 11e », « Paris 11 », « Paris 11ème » : l'arrondissement se lit dans le nom.
  const named = /^paris (\d{1,2})( ?(e|er|eme))?$/.exec(key)
  const namedArr = named && Number(named[1]) >= 1 && Number(named[1]) <= 20 ? Number(named[1]) : null
  const saysParis = key === 'paris' || namedArr !== null
  const paris = (a) => ({ key: 'paris', label: 'Paris', arr: a, dept: '75', cp })

  if (arr) return paris(arr)
  if (dept === '75') return paris(namedArr)
  if (dept) {
    // Département connu, hors Paris : la commune vient du nom si ce n'est pas « Paris », sinon du code
    // postal (la commune est précisée plus loin d'après les autres fiches du même code).
    if (key && !saysParis) return { key, label: name, arr: null, dept, cp }
    return { key: `cp-${cp}`, label: `Code postal ${cp}`, arr: null, dept, cp }
  }
  if (saysParis) return paris(namedArr)
  if (key) return { key, label: name, arr: null, dept: null, cp }
  if (cp.length >= 4) return { key: `cp-${cp}`, label: `Code postal ${cp}`, arr: null, dept: null, cp }
  return { key: 'inconnue', label: 'Ville non renseignée', arr: null, dept: null, cp }
}

// Une adresse « Paris, 94200 » dont la commune n'est connue que par son code postal : on lui donne le
// nom que les autres fiches de ce même code postal portent (Ivry-sur-Seine), s'il y en a.
function refineCommunes(lists) {
  const byCp = new Map()
  const all = lists.flat()
  for (const r of all) {
    const a = r.area
    if (!a.cp || !a.dept || a.dept === '75' || a.key.startsWith('cp-') || a.key === 'inconnue') continue
    const names = byCp.get(a.cp) ?? new Map()
    names.set(a.label, (names.get(a.label) ?? 0) + 1)
    byCp.set(a.cp, names)
  }
  for (const r of all) {
    const a = r.area
    if (!a.key.startsWith('cp-')) continue
    const names = byCp.get(a.cp)
    if (!names) continue
    const best = [...names.entries()].sort((x, y) => y[1] - x[1])[0][0]
    r.area = { ...a, key: cityKey(best), label: best }
  }
}

// Tout ce qu'il faut pour classer par lieu : fiches reçues, rapports écrits et factures
// acquittées de la période (toutes périodes si from/to absents). Une facture prend le lieu
// de sa fiche, ou son propre lieu quand elle n'en a pas ; un rapport le sien, ou celui de sa fiche.
function villeRows(teamId, from, to) {
  const ranged = Boolean(from && to)
  const [start, end] = ranged ? bounds(from, to) : [null, null]
  const range = (col) => (ranged ? ` AND ${col} >= ? AND ${col} < ?` : '')
  const args = ranged ? [teamId, start, end] : [teamId]

  const interventions = db
    .prepare(
      `SELECT i.*, TRIM(COALESCE(t.first_name, '') || ' ' || COALESCE(t.last_name, '')) AS technicien_name
       FROM interventions i LEFT JOIN technicians t ON t.id = i.technicien_id
       WHERE i.team_id = ?${range('i.created_at')}`,
    )
    .all(...args)
    .map((r) => ({ ...r, area: areaOf(r.city, r.postal_code) }))

  const rapports = db
    .prepare(
      `SELECT r.*, i.city AS i_city, i.postal_code AS i_cp FROM intervention_reports r
       LEFT JOIN interventions i ON i.id = r.intervention_id
       WHERE r.team_id = ?${range('r.created_at')}`,
    )
    .all(...args)
    .map((r) => ({ ...r, area: areaOf(r.city || r.i_city, r.postal_code || r.i_cp) }))

  const factures = db
    .prepare(
      `SELECT d.*, i.city AS i_city, i.postal_code AS i_cp FROM documents d
       LEFT JOIN interventions i ON i.id = d.intervention_id
       WHERE d.kind = 'facture' AND d.status = 'payee' AND d.team_id = ? AND d.deleted_at IS NULL${range('d.paid_at')}`,
    )
    .all(...args)
    .map((d) => ({ ...d, ttc: totalTTC(d), area: areaOf(d.i_city || d.city, d.i_cp || d.postal_code) }))

  refineCommunes([interventions, rapports, factures])
  return { interventions, rapports, factures }
}

const emptyFigures = () => ({ interventions: 0, terminees: 0, ca: 0, rapports: 0 })
const DONE_STATUSES = new Set(['terminee', 'validee', 'facturee'])

function cityEntry(map, area) {
  let c = map.get(area.key)
  if (!c) {
    c = { ...emptyFigures(), key: area.key, label: area.label, arrs: new Map(), spellings: new Map(), depts: new Map() }
    map.set(area.key, c)
  }
  return c
}

function addFigures(map, area, field, n = 1) {
  const c = cityEntry(map, area)
  c[field] += n
  if (area.dept) c.depts.set(area.dept, (c.depts.get(area.dept) ?? 0) + 1)
  if (area.key === 'paris') {
    const k = area.arr ?? 0
    let a = c.arrs.get(k)
    if (!a) {
      a = emptyFigures()
      c.arrs.set(k, a)
    }
    a[field] += n
  }
}

// Résumé : une ligne par ville, et pour Paris une ligne par arrondissement.
statsRouter.get('/villes', requirePermission('stats'), (req, res) => {
  const { from, to } = req.query
  const range = from && to ? { from: String(from), to: String(to) } : null
  const { interventions, rapports, factures } = villeRows(req.caller.team_id, range?.from, range?.to)

  const cities = new Map()
  for (const r of interventions) {
    addFigures(cities, r.area, 'interventions')
    if (DONE_STATUSES.has(r.status)) addFigures(cities, r.area, 'terminees')
    // Libellé = l'orthographe la plus fréquente de la ville.
    const c = cities.get(r.area.key)
    if (!r.area.key.startsWith('cp-') && r.area.key !== 'inconnue') c.spellings.set(r.area.label, (c.spellings.get(r.area.label) ?? 0) + 1)
  }
  for (const r of rapports) addFigures(cities, r.area, 'rapports')
  for (const d of factures) addFigures(cities, d.area, 'ca', d.ttc)

  const round = (o) => ({ ...o, ca: cents(o.ca) })
  const list = [...cities.values()].map((c) => {
    const label = c.key === 'paris' ? 'Paris' : [...c.spellings.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? c.label
    // Département de la ville : le plus fréquent parmi ses adresses.
    const dept = c.key === 'paris' ? '75' : ([...c.depts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null)
    const out = { key: c.key, label, dept, ...round(c) }
    delete out.arrs
    delete out.spellings
    delete out.depts
    if (c.key === 'paris') {
      out.arrondissements = Array.from({ length: 20 }, (_, i) => ({ arr: i + 1, ...round(c.arrs.get(i + 1) ?? emptyFigures()) }))
      if (c.arrs.has(0)) out.arrondissements.push({ arr: null, ...round(c.arrs.get(0)) })
    }
    return out
  })
  // Par département (Paris, 95, 94, 93, 92…), les villes les plus actives d'abord dans chacun ;
  // « non renseignée » toujours en dernier.
  list.sort(
    (a, b) =>
      (a.key === 'inconnue') - (b.key === 'inconnue') ||
      deptRank(a.dept) - deptRank(b.dept) ||
      b.interventions - a.interventions ||
      b.rapports - a.rapports ||
      a.label.localeCompare(b.label, 'fr'),
  )

  res.json({
    range,
    totals: round({
      interventions: interventions.length,
      terminees: interventions.filter((r) => DONE_STATUSES.has(r.status)).length,
      ca: factures.reduce((sum, d) => sum + d.ttc, 0),
      rapports: rapports.length,
    }),
    cities: list,
  })
})

const topCounts = (values, limit) => {
  const counts = new Map()
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr'))
    .slice(0, limit)
    .map(([label, count]) => ({ label, count }))
}

// Détail d'une ville, ou d'un arrondissement de Paris (?arr=11 ; ?arr=autre pour Paris sans
// arrondissement connu) : chiffres, répartition par type, statistiques des rapports, et la
// liste des interventions (les plus récentes d'abord).
statsRouter.get('/villes/detail', requirePermission('stats'), (req, res) => {
  const city = String(req.query.city ?? '')
  if (!city) return res.status(400).json({ error: 'Ville requise' })
  const { from, to } = req.query
  const arrParam = req.query.arr === undefined || req.query.arr === '' ? null : String(req.query.arr)
  const inScope = (area) => {
    if (area.key !== city) return false
    if (arrParam === null) return true
    return arrParam === 'autre' ? area.arr === null : area.arr === Number(arrParam)
  }
  const rows = villeRows(req.caller.team_id, from && to ? String(from) : null, from && to ? String(to) : null)
  const interventions = rows.interventions.filter((r) => inScope(r.area))
  const rapports = rows.rapports.filter((r) => inScope(r.area))
  const factures = rows.factures.filter((d) => inScope(d.area))

  const durations = rapports
    .map((r) => (r.arrival_at && r.end_at ? (new Date(r.end_at) - new Date(r.arrival_at)) / 60000 : null))
    .filter((m) => m !== null && Number.isFinite(m) && m > 0 && m < 1440)
  const motifs = []
  for (const r of rapports) {
    try {
      for (const m of JSON.parse(r.motifs || '[]')) motifs.push(String(m).trim())
    } catch {
      /* motifs illisibles : ignorés */
    }
  }

  const ca = factures.reduce((sum, d) => sum + d.ttc, 0)
  const label = interventions[0] ? interventions[0].area.label : rapports[0]?.area.label ?? factures[0]?.area.label ?? ''
  const newest = [...interventions].sort((a, b) => b.created_at.localeCompare(a.created_at))

  res.json({
    label,
    arr: arrParam === null || arrParam === 'autre' ? null : Number(arrParam),
    figures: {
      interventions: interventions.length,
      terminees: interventions.filter((r) => DONE_STATUSES.has(r.status)).length,
      ca: cents(ca),
      factures: factures.length,
      panier_moyen: cents(factures.length ? ca / factures.length : 0),
    },
    by_type: topCounts(interventions.map((r) => canonicalTrade(r.intervention_type) ?? String(r.intervention_type ?? '').trim()), 8),
    rapports: {
      count: rapports.length,
      avg_minutes: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
      measured: durations.length,
      motifs: topCounts(motifs, 8),
      types: topCounts(rapports.map((r) => r.intervention_type), 5),
      technicians: topCounts(rapports.map((r) => r.technicien_name), 5),
    },
    interventions_total: interventions.length,
    interventions: newest.slice(0, 300).map((r) => ({
      id: r.id,
      reference: r.reference,
      client: [r.client_first_name, r.client_last_name].filter(Boolean).join(' ') || 'Client sans nom',
      type: r.intervention_type,
      status: r.status,
      address: [r.address, [r.postal_code, r.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      created_at: r.created_at,
      amount: r.amount,
      technicien: r.technicien_name || null,
    })),
  })
})

statsRouter.get('/releve', (req, res) => {
  if (req.caller.role !== 'technicien') return res.status(403).json({ error: 'Accès refusé' })
  const range = requireRange(req, res)
  if (!range) return
  const { from, to } = range
  const { technicien_id: technicienId, team_id: teamId } = req.caller
  const [start, end] = bounds(from, to)
  const done = db
    .prepare(
      `SELECT * FROM interventions WHERE technicien_id = ? AND team_id = ? AND status IN ${DONE} AND ${DONE_AT} >= ? AND ${DONE_AT} < ? ORDER BY ${DONE_AT} ASC`,
    )
    .all(technicienId, teamId, start, end)

  // Les montants du relevé sont ceux des factures ACQUITTÉES dans la période, comme le chiffre d'affaires affiché :
  // jamais le prix annoncé au client, qui gonflerait le total.
  const ficheById = db.prepare('SELECT * FROM interventions WHERE id = ? AND team_id = ?')
  const paid = new Map() // fiche → { fiche, total }
  const withoutFiche = []
  for (const f of technicienPaidInvoices(technicienId, teamId, start, end)) {
    const fiche = f.intervention_id ? ficheById.get(f.intervention_id, teamId) : null
    if (!fiche) withoutFiche.push(f)
    else paid.set(fiche.id, { fiche, total: (paid.get(fiche.id)?.total ?? 0) + totalTTC(f) })
  }
  const listed = new Set(done.map((r) => r.id))
  // Fiches payées pendant la période mais terminées avant : elles comptent aussi.
  const fiches = [...done, ...[...paid.values()].map((p) => p.fiche).filter((r) => !listed.has(r.id))]
  const line = (r, amount) => ({
    id: r.id,
    reference: r.reference ?? r.number,
    client_first_name: r.client_first_name,
    client_last_name: r.client_last_name,
    intervention_type: r.intervention_type ?? '',
    status: r.reference ? r.status : 'facturee',
    paid_ttc: amount === null ? null : cents(amount),
  })
  res.json([...fiches.map((r) => line(r, paid.get(r.id)?.total ?? null)), ...withoutFiche.map((f) => line(f, totalTTC(f)))])
})

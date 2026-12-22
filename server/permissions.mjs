// Niveaux d'accès de l'équipe — du plus au moins de pouvoir :
//   admin        le patron : tout, et lui seul valide les actions sensibles ;
//   secretariat  gère devis, factures, appels et la distribution des fiches, dans les limites ci-dessous ;
//   technicien   ses propres fiches, ses devis et ses factures, plus les options que le patron lui ajoute.
//
// Le patron coche ou décoche, compte par compte, ce que chacun peut faire. Chaque autorisation a une valeur par
// défaut par niveau : pour le secrétariat, PRUDENTE (tout ce qui touche à l'argent ou peut effacer une trace est
// refusé) ; pour un technicien, ce qu'il pouvait déjà faire avant ces réglages. Ce qui n'est pas dans cette liste
// (réglages, clés de paiement, techniciens, sauvegardes, journal, suppression définitive, corbeille…) n'est
// JAMAIS délégable : réservé à l'administrateur.

export const PERMISSIONS = [
  { key: 'documents', label: 'Devis et factures', hint: 'Créer, modifier et envoyer', secretariat: true, technicien: true },
  { key: 'all_documents', label: 'Devis et factures de toute l’équipe', hint: 'Sinon seulement les siens', secretariat: false, technicien: false, technicienOnly: true },
  { key: 'documents_sent', label: 'Modifier les montants d’un document déjà envoyé ou payé', hint: 'Sinon seules les coordonnées du client sont modifiables', secretariat: false, technicien: true },
  { key: 'discount', label: 'Remises et majorations', hint: 'Jusqu’au plafond ci-dessous', secretariat: true, technicien: true },
  { key: 'mark_paid', label: 'Marquer une facture payée à la main', hint: 'Espèces, chèque… (un paiement PayPal se marque tout seul)', secretariat: false, technicien: true },
  { key: 'ai_devis', label: 'Génération automatique', hint: 'Devis préparé tout seul à partir d’un message', secretariat: true, technicien: false },
  { key: 'payment_links', label: 'Liens de paiement', hint: 'Créer un lien ou un QR code pour se faire payer', secretariat: false, technicien: false },
  { key: 'all_interventions', label: 'Toutes les fiches du CRM', hint: 'Voir les fiches de toute l’équipe, pas seulement les siennes', secretariat: false, technicien: false, technicienOnly: true },
  { key: 'interventions', label: 'Créer et modifier des fiches', hint: 'Créer et modifier les fiches d’intervention', secretariat: true, technicien: false },
  { key: 'dispatch', label: 'Distribution des fiches', hint: 'Attribuer ou réattribuer à un technicien, envoyer sur WhatsApp', secretariat: true, technicien: false },
  { key: 'planning', label: 'Agenda de l’entreprise', hint: 'Voir et planifier les rendez-vous, poses et relances de tous', secretariat: true, technicien: false },
  { key: 'client_relance', label: 'Relancer les clients', hint: 'Envoyer le message de confirmation d’un rendez-vous (WhatsApp, SMS, e-mail)', secretariat: true, technicien: false },
  { key: 'calls', label: 'Appels reçus', hint: 'Journal, écoute, résumés, clients à rappeler', secretariat: true, technicien: false },
  { key: 'clients', label: 'Fichier clients', hint: 'Consulter et rechercher', secretariat: true, technicien: false },
  { key: 'stats', label: 'Chiffre d’affaires et statistiques', hint: 'Tableau de bord, statistiques, villes de l’entreprise', secretariat: false, technicien: false },
]

export const DEFAULT_MAX_DISCOUNT = 10

export const STAFF_ROLES = ['admin', 'secretariat']
// Rôles qui voient toute l'équipe (au lieu de leurs seules fiches).
export const isStaff = (caller) => STAFF_ROLES.includes(caller?.role)

// Les autorisations proposées pour un niveau (la liste à cocher de l'administrateur).
export const catalogFor = (role) => PERMISSIONS.filter((p) => role === 'technicien' || !p.technicienOnly)

function stored(caller) {
  try {
    const p = JSON.parse(caller?.permissions || '{}')
    return p && typeof p === 'object' ? p : {}
  } catch {
    return {}
  }
}

export function can(caller, key) {
  if (!caller) return false
  if (caller.role === 'admin') return true
  if (caller.role !== 'secretariat' && caller.role !== 'technicien') return false
  const def = catalogFor(caller.role).find((p) => p.key === key)
  if (!def) return false
  const s = stored(caller)
  return key in s ? Boolean(s[key]) : def[caller.role]
}

// Voit les fiches de toute l'équipe : le bureau, et un technicien à qui on a ouvert « toutes les fiches » (ou la
// distribution, qui n'aurait pas de sens sans les voir).
export const seesAllFiches = (caller) => isStaff(caller) || can(caller, 'all_interventions') || can(caller, 'dispatch')

// Voit les devis et factures de toute l'équipe.
export const seesAllDocuments = (caller) =>
  can(caller, 'documents') && (caller.role !== 'technicien' || can(caller, 'all_documents'))

// Plafond de remise / majoration, en % du montant HT. Sans réglage : 10 % pour le secrétariat, aucun pour un technicien.
export function maxDiscount(caller) {
  if (caller?.role === 'admin') return Infinity
  const raw = stored(caller).max_discount
  const v = Number(raw)
  if (raw !== null && raw !== undefined && Number.isFinite(v) && v >= 0) return v
  return caller?.role === 'technicien' ? Infinity : DEFAULT_MAX_DISCOUNT
}

// Autorisations d'un compte, pour l'écran (menus affichés ou cachés). `labels` ne contient que ce qui est activé :
// un technicien ne reçoit jamais la liste de ce qui pourrait l'être.
export function permissionState(user) {
  const caller = { role: user.role, permissions: user.permissions }
  const enabled = user.role === 'secretariat' || user.role === 'technicien' ? catalogFor(user.role).filter((p) => can(caller, p.key)) : PERMISSIONS.filter((p) => can(caller, p.key))
  const max = maxDiscount(caller)
  return {
    keys: enabled.map((p) => p.key),
    labels: user.role === 'admin' ? [] : enabled.map((p) => p.label),
    maxDiscount: user.role === 'admin' || !user.role || max === Infinity ? null : max,
  }
}

// Valeurs enregistrées pour un compte, à partir de ce que l'administrateur a coché. `max_discount: null` retire le plafond.
export function sanitizePermissions(input) {
  const out = {}
  for (const p of PERMISSIONS) if (p.key in (input ?? {})) out[p.key] = Boolean(input[p.key])
  if (input && 'max_discount' in input) {
    const v = Number(input.max_discount)
    if (input.max_discount === null) out.max_discount = null
    else if (Number.isFinite(v)) out.max_discount = Math.min(100, Math.max(0, Math.round(v * 10) / 10))
  }
  return out
}

export const requirePermission = (key) => (req, res, next) =>
  can(req.caller, key) ? next() : res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })

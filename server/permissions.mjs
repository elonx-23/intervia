// Niveaux d'accès de l'équipe — du plus au moins de pouvoir :
//   admin        le patron : tout, et lui seul valide les actions sensibles ;
//   secretariat  gère devis, factures, appels et la distribution des fiches, dans les limites ci-dessous ;
//   technicien   ses propres fiches, ses devis et ses factures.
//
// Pour le secrétariat, chaque autorisation a une valeur par défaut PRUDENTE (tout ce qui touche à
// l'argent ou qui peut effacer une trace est refusé) et l'administrateur peut l'ouvrir compte par
// compte (Réglages → Équipe & accès). Ce qui n'est pas dans cette liste (réglages, intégrations de
// paiement, techniciens, sauvegardes, journal, suppression définitive, corbeille…) n'est JAMAIS
// délégable : réservé à l'administrateur.

export const PERMISSIONS = [
  { key: 'documents', label: 'Devis et factures', hint: 'Créer, modifier et envoyer', secretariat: true },
  { key: 'documents_sent', label: 'Modifier les montants d’un document déjà envoyé ou payé', hint: 'Sinon seules les coordonnées du client sont modifiables', secretariat: false },
  { key: 'discount', label: 'Remises et majorations', hint: 'Jusqu’au plafond ci-dessous', secretariat: true },
  { key: 'mark_paid', label: 'Marquer une facture payée à la main', hint: 'Espèces, chèque… (un paiement PayPal se marque tout seul)', secretariat: false },
  { key: 'interventions', label: 'Fiches d’intervention', hint: 'Créer et modifier', secretariat: true },
  { key: 'dispatch', label: 'Distribution des fiches', hint: 'Attribuer ou réattribuer à un technicien, envoyer sur WhatsApp', secretariat: true },
  { key: 'planning', label: 'Agenda de l’entreprise', hint: 'Voir et planifier les rendez-vous, poses et relances de tous', secretariat: true },
  { key: 'calls', label: 'Appels', hint: 'Journal, écoute, résumés, clients à rappeler', secretariat: true },
  { key: 'clients', label: 'Fichier clients', hint: 'Consulter et rechercher', secretariat: true },
  { key: 'stats', label: 'Chiffre d’affaires et statistiques', hint: 'Tableau de bord, statistiques, villes', secretariat: false },
]

export const DEFAULT_MAX_DISCOUNT = 10

export const STAFF_ROLES = ['admin', 'secretariat']
// Rôles qui voient toute l'équipe (au lieu de leurs seules fiches).
export const isStaff = (caller) => STAFF_ROLES.includes(caller?.role)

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
  if (caller.role !== 'secretariat') return false
  const def = PERMISSIONS.find((p) => p.key === key)
  if (!def) return false
  const s = stored(caller)
  return key in s ? Boolean(s[key]) : def.secretariat
}

// Plafond de remise / majoration, en % du montant HT, pour un compte secrétariat.
export function maxDiscount(caller) {
  if (caller?.role === 'admin') return Infinity
  const v = Number(stored(caller).max_discount)
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_MAX_DISCOUNT
}

// Autorisations d'un compte, pour l'écran (menus affichés ou cachés) et pour la gestion des comptes.
export function permissionState(user) {
  const caller = { role: user.role, permissions: user.permissions }
  return {
    keys: PERMISSIONS.filter((p) => can(caller, p.key)).map((p) => p.key),
    maxDiscount: user.role === 'secretariat' ? maxDiscount(caller) : null,
  }
}

// Valeurs enregistrées pour un compte secrétariat, à partir de ce que l'administrateur a coché.
export function sanitizePermissions(input) {
  const out = {}
  for (const p of PERMISSIONS) if (p.key in (input ?? {})) out[p.key] = Boolean(input[p.key])
  if (input && 'max_discount' in input) {
    const v = Number(input.max_discount)
    if (Number.isFinite(v)) out.max_discount = Math.min(100, Math.max(0, Math.round(v * 10) / 10))
  }
  return out
}

export const requirePermission = (key) => (req, res, next) =>
  can(req.caller, key) ? next() : res.status(403).json({ error: 'Tu n’as pas l’autorisation pour cette action. Demande à l’administrateur.' })

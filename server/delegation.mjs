import { db, now } from './db.mjs'

// Réglages d'un technicien, propres à CHAQUE équipe (table team_memberships) : ses options, et le « secrétariat
// provisoire ». Rien n'est changé à son compte : le rôle qui s'applique est calculé à chaque requête, donc il
// redevient technicien tout seul à la date de fin, ou dès que l'administrateur le retire.

export const membershipOf = (userId, teamId) =>
  db.prepare('SELECT options, secretariat_since, secretariat_until, secretariat_permissions FROM team_memberships WHERE user_id = ? AND team_id = ?').get(userId, teamId) ?? null

export const isDelegationActive = (m, at = now()) => Boolean(m?.secretariat_since && (!m.secretariat_until || m.secretariat_until > at))

// Le compte tel qu'il agit en ce moment dans son équipe : ligne `users` ou session (même colonnes).
export function effectiveAccount(user) {
  if (user?.role !== 'technicien' || !user.team_id) return user
  const m = membershipOf(user.user_id ?? user.id, user.team_id)
  if (!isDelegationActive(m)) return { ...user, permissions: m?.options ?? null }
  // En secrétariat : mêmes droits qu'un compte secrétariat, sans « ses » fiches (ce qu'il fait au bureau n'est pas
  // son travail de terrain). base_* garde qui il est vraiment (notifications, changement d'équipe).
  return {
    ...user,
    role: 'secretariat',
    permissions: m.secretariat_permissions,
    technicien_id: null,
    base_role: 'technicien',
    base_technicien_id: user.technicien_id,
    secretariat_until: m.secretariat_until,
  }
}

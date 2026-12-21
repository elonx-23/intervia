import * as React from 'react'

import { apiFetch } from '@/lib/api'
import { applyCompanySettings } from '@/lib/company'
import { getCompanySettings } from '@/lib/settings'

export type Role = 'admin' | 'secretariat' | 'technicien'

// Administrateur ou secrétariat : voient toute l'équipe (pas seulement leurs fiches).
export const isStaffRole = (role: Role | null | undefined) => role === 'admin' || role === 'secretariat'

export interface PseSession {
  sessionId: string
  username: string
  role: Role | null
  teamId: string | null
  technicienId: string | null
  technicienFirstName: string | null
  technicienLastName: string | null
  label: string | null
  firstName: string | null
  lastName: string | null
  email: string | null
  phone: string | null
  // Code d'équipe donné à l'inscription (lien d'invitation), pas encore appliqué.
  pendingJoinCode?: string | null
  // Autorisations du compte (admin : toutes ; sinon celles que l'administrateur a ouvertes).
  permissions?: string[]
  // Plafond de remise / majoration (% du HT), s'il y en a un.
  maxDiscount?: number | null
  // Libellés des options activées (les seules montrées à la personne : jamais la liste de ce qui pourrait l'être).
  accessLabels?: string[]
  // Technicien passé provisoirement en secrétariat : `role` dit ce qu'il fait en ce moment, `baseRole` qui il est.
  baseRole?: Role | null
  secretariatUntil?: string | null
  // Absent d'une session ouverte avant les options des techniciens : voir TECHNICIAN_DEFAULTS.
  accessVersion?: number
}

// Ce qu'un technicien pouvait faire avant les options, le temps que sa session soit rafraîchie.
const TECHNICIAN_DEFAULTS = ['documents', 'discount', 'mark_paid', 'documents_sent']

// Ce que le serveur renvoie pour les droits du moment (voir accessState côté serveur).
type AccessState = Pick<PseSession, 'role' | 'technicienId' | 'baseRole' | 'secretariatUntil' | 'permissions' | 'accessLabels' | 'maxDiscount' | 'accessVersion'>
const ACCESS_KEYS = ['role', 'technicienId', 'baseRole', 'secretariatUntil', 'permissions', 'accessLabels', 'maxDiscount', 'accessVersion'] as const

interface AuthContextValue {
  session: PseSession | null
  loading: boolean
  suspended: boolean
  teamSuspended: boolean
  demoMode: boolean
  loginEmail: (email: string, password: string) => Promise<{ ok: true } | { ok: false; error: string }>
  logout: () => void
  setDemoRole: (role: Role) => void
  updateSession: (next: PseSession) => void
}

const STORAGE_KEY = 'pse_session'
// Vérification de la session (déconnectée à distance, équipe suspendue) :
// toutes les 30 s quand l'app est à l'écran, et tout de suite quand on y
// revient — plutôt que toutes les 5 s, même en arrière-plan.
const POLL_INTERVAL_MS = 30000

// Mode démo optionnel (VITE_SKIP_AUTH=true dans .env) : saute l'écran de
// connexion. Désactivé par défaut maintenant que le serveur local répond.
const DEMO_MODE = import.meta.env.VITE_SKIP_AUTH === 'true'

const DEMO_SESSIONS: Record<Role, PseSession> = {
  admin: {
    sessionId: 'demo-admin',
    username: 'admin',
    role: 'admin',
    teamId: 'demo-team',
    technicienId: null,
    technicienFirstName: null,
    technicienLastName: null,
    label: 'Démo Admin',
    firstName: 'Admin',
    lastName: '',
    email: null,
    phone: null,
  },
  secretariat: {
    sessionId: 'demo-secretariat',
    username: 'demo.secretariat',
    role: 'secretariat',
    teamId: 'demo-team',
    technicienId: null,
    technicienFirstName: null,
    technicienLastName: null,
    label: 'Démo Secrétariat',
    firstName: 'Démo',
    lastName: 'Secrétariat',
    email: null,
    phone: null,
    permissions: ['documents', 'discount', 'interventions', 'dispatch', 'planning', 'calls', 'clients'],
    maxDiscount: 10,
  },
  technicien: {
    sessionId: 'demo-technicien',
    username: 'demo.technicien',
    role: 'technicien',
    teamId: 'demo-team',
    technicienId: 'demo-technicien-id',
    technicienFirstName: 'Démo',
    technicienLastName: 'Technicien',
    label: 'Démo Technicien',
    firstName: 'Démo',
    lastName: 'Technicien',
    email: null,
    phone: null,
    permissions: TECHNICIAN_DEFAULTS,
    accessVersion: 2,
  },
}

const AuthContext = React.createContext<AuthContextValue | null>(null)

function readStoredSession(): PseSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as PseSession
  } catch {
    return null
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<PseSession | null>(() =>
    DEMO_MODE ? DEMO_SESSIONS.admin : readStoredSession(),
  )
  const [loading, setLoading] = React.useState(false)
  const [suspended, setSuspended] = React.useState(false)
  const [teamSuspended, setTeamSuspended] = React.useState(false)

  const loginEmail = React.useCallback(async (email: string, password: string) => {
    setLoading(true)
    try {
      const next = await apiFetch<PseSession>('/api/auth/login-email', {
        method: 'POST',
        body: { email: email.trim(), password },
      })

      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      setSession(next)
      setSuspended(false)
      setTeamSuspended(false)
      return { ok: true as const }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : 'Identifiants invalides.' }
    } finally {
      setLoading(false)
    }
  }, [])

  const logout = React.useCallback(() => {
    if (DEMO_MODE) {
      setSession(DEMO_SESSIONS.admin)
      return
    }
    localStorage.removeItem(STORAGE_KEY)
    setSession(null)
    setSuspended(false)
    setTeamSuspended(false)
  }, [])

  const setDemoRole = React.useCallback((role: Role) => {
    setSession(DEMO_SESSIONS[role])
  }, [])

  const updateSession = React.useCallback((next: PseSession) => {
    if (!DEMO_MODE) localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    setSession(next)
  }, [])

  // Les infos entreprise (utilisées dans les PDF de devis/factures et les
  // mentions légales) sont chargées une fois la session établie et
  // appliquées à l'objet COMPANY partagé — tout composant qui le lit à
  // l'affichage voit la valeur à jour sans avoir à la re-récupérer lui-même.
  React.useEffect(() => {
    if (!session) return
    getCompanySettings(session.sessionId)
      .then(applyCompanySettings)
      .catch(() => {})
  }, [session])

  React.useEffect(() => {
    if (!session || DEMO_MODE) return

    let cancelled = false

    const check = async () => {
      try {
        const res = await apiFetch<{ active: boolean; teamSuspended: boolean } & Partial<AccessState>>('/api/auth/session/active', { sessionId: session.sessionId })
        if (!cancelled) {
          setSuspended(!res.active)
          setTeamSuspended(res.teamSuspended)
          // L'administrateur a changé le rôle ou les autorisations : l'écran suit sans reconnexion.
          if (res.active && res.role) {
            const changed = ACCESS_KEYS.filter((k) => JSON.stringify(res[k] ?? null) !== JSON.stringify(session[k] ?? null))
            if (changed.length > 0) updateSession({ ...session, ...Object.fromEntries(changed.map((k) => [k, res[k] ?? null])) })
          }
        }
      } catch {
        // erreur réseau : on ne bascule pas en "veille" pour autant
      }
    }

    check()
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') check()
    }, POLL_INTERVAL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [session])

  const value = React.useMemo(
    () => ({
      session,
      loading,
      suspended,
      teamSuspended,
      demoMode: DEMO_MODE,
      loginEmail,
      logout,
      setDemoRole,
      updateSession,
    }),
    [session, loading, suspended, teamSuspended, loginEmail, logout, setDemoRole, updateSession],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// Ce que le compte connecté peut faire : l'administrateur a tout ; les autres (secrétariat, technicien) ont ce que
// l'administrateur leur a ouvert.
export function useAccess() {
  const { session } = useAuth()
  const role = session?.role ?? null
  const isAdmin = role === 'admin'
  const isSecretary = role === 'secretariat'
  const isTechnician = role === 'technicien'
  const granted = isTechnician && !session?.accessVersion ? TECHNICIAN_DEFAULTS : (session?.permissions ?? [])
  const can = (key: string) => isAdmin || ((isSecretary || isTechnician) && granted.includes(key))
  return { role, isAdmin, isSecretary, isTechnician, isStaff: isAdmin || isSecretary, can }
}

export function useAuth() {
  const ctx = React.useContext(AuthContext)
  if (!ctx) throw new Error('useAuth doit être utilisé dans un AuthProvider')
  return ctx
}

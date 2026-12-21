import * as React from 'react'

import { useAuth } from '@/lib/auth'

// Écoute les événements poussés par le serveur (Server-Sent Events) pour
// qu'une action faite sur un autre appareil (admin ↔ technicien — supprimer,
// restaurer, changer un statut, un devis signé par le client…) apparaisse tout
// de suite ici, sans avoir à changer de page et y revenir.
//
// UNE SEULE connexion pour toute l'app, partagée par tous les composants qui
// écoutent : avant, chaque composant ouvrait la sienne — une fiche en ouvrait
// 4 ou 5, le navigateur atteignait sa limite de 6 connexions par site, et la
// page suivante restait bloquée jusqu'à 30 s en attendant une place libre.
// EventSource ne prend pas d'en-tête custom : la session passe en paramètre
// d'URL.
//
// Ce qui rend la mise à jour fiable, même sans toucher à l'écran :
// - Reconnexion : le navigateur ne rouvre tout seul que sur une coupure réseau.
//   Si le serveur répond une erreur (mise en ligne d'une nouvelle version, proxy
//   qui coupe…), la connexion reste morte : on la rouvre nous-mêmes, avec une
//   attente croissante.
// - Rattrapage : pendant une coupure (téléphone en veille, réseau perdu, serveur
//   qui redémarre) les événements sont perdus. Dès que la connexion est de retour,
//   ou que l'app repasse au premier plan, chaque page rechargée en silence.
// - Regroupement : plusieurs événements d'affilée (une action en envoie souvent
//   deux ou trois) ne déclenchent qu'un seul rechargement par page.

type Listener = () => void

interface Shared {
  sessionId: string
  source: EventSource | null
  listeners: Map<string, Set<Listener>>
  opened: boolean
  closed: boolean
  retryDelay: number
  retryTimer: number | undefined
  lastCatchUp: number
  hiddenAt: number | null
}

let shared: Shared | null = null

const COALESCE_MS = 250
const CATCH_UP_MIN_GAP_MS = 2000
const RETRY_FIRST_MS = 1000
const RETRY_MAX_MS = 30000
// Au-delà, une app restée en arrière-plan a pu perdre sa connexion sans le savoir.
const STALE_AFTER_HIDDEN_MS = 20000

// Relais d'un type d'événement vers ses abonnés, avec regroupement des rafales.
function relayFor(set: Set<Listener>) {
  let timer: number | undefined
  return () => {
    if (timer !== undefined) return
    timer = window.setTimeout(() => {
      timer = undefined
      for (const l of [...set]) l()
    }, COALESCE_MS)
  }
}

function listen(source: EventSource, type: string, set: Set<Listener>) {
  source.addEventListener(type, relayFor(set))
}

function connect(s: Shared) {
  window.clearTimeout(s.retryTimer)
  s.source?.close()
  const source = new EventSource(`/api/events?sessionId=${encodeURIComponent(s.sessionId)}`)
  s.source = source
  for (const [type, set] of s.listeners) listen(source, type, set)

  source.onopen = () => {
    s.retryDelay = RETRY_FIRST_MS
    // Première ouverture : rien n'a pu être manqué. Les suivantes : si.
    if (s.opened) catchUp(s)
    s.opened = true
  }
  source.onerror = () => {
    // CLOSED = le navigateur abandonne (erreur du serveur). CONNECTING = il réessaie seul.
    if (source.readyState !== EventSource.CLOSED || s.closed || s.source !== source) return
    window.clearTimeout(s.retryTimer)
    s.retryTimer = window.setTimeout(() => {
      if (!s.closed && s.source === source) connect(s)
    }, s.retryDelay)
    s.retryDelay = Math.min(s.retryDelay * 2, RETRY_MAX_MS)
  }
}

// Recharge une fois chaque page qui écoute (un abonné à plusieurs types ne
// recharge pas plusieurs fois).
function catchUp(s: Shared) {
  const now = Date.now()
  if (now - s.lastCatchUp < CATCH_UP_MIN_GAP_MS) return
  s.lastCatchUp = now
  const all = new Set<Listener>()
  for (const set of s.listeners.values()) for (const l of set) all.add(l)
  for (const l of all) l()
}

function onVisibility() {
  const s = shared
  if (!s) return
  if (document.visibilityState === 'hidden') {
    s.hiddenAt = Date.now()
    return
  }
  const away = s.hiddenAt === null ? 0 : Date.now() - s.hiddenAt
  s.hiddenAt = null
  // Connexion morte, ou restée longtemps en arrière-plan : on en rouvre une neuve
  // (son ouverture déclenche le rattrapage). Sinon, simple rattrapage.
  if (s.source?.readyState === EventSource.CLOSED || away > STALE_AFTER_HIDDEN_MS) {
    s.retryDelay = RETRY_FIRST_MS
    connect(s)
    s.opened = true
    catchUp(s)
  } else if (away > 3000) {
    catchUp(s)
  }
}

function onOnline() {
  const s = shared
  if (!s) return
  if (s.source?.readyState === EventSource.CLOSED) connect(s)
  catchUp(s)
}

function open(sessionId: string): Shared {
  const s: Shared = {
    sessionId,
    source: null,
    listeners: new Map(),
    opened: false,
    closed: false,
    retryDelay: RETRY_FIRST_MS,
    retryTimer: undefined,
    lastCatchUp: 0,
    hiddenAt: null,
  }
  connect(s)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', onOnline)
  return s
}

function close(s: Shared) {
  s.closed = true
  window.clearTimeout(s.retryTimer)
  s.source?.close()
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('online', onOnline)
}

function subscribe(sessionId: string, types: string[], listener: Listener) {
  if (!shared || shared.sessionId !== sessionId) {
    if (shared) close(shared)
    shared = open(sessionId)
  }
  const current = shared
  for (const type of types) {
    let set = current.listeners.get(type)
    if (!set) {
      set = new Set()
      current.listeners.set(type, set)
      // Un seul écouteur natif par type d'événement, qui relaie à tous les abonnés.
      if (current.source) listen(current.source, type, set)
    }
    set.add(listener)
  }
  return () => {
    for (const type of types) current.listeners.get(type)?.delete(listener)
    // Plus personne n'écoute : on ferme la connexion (rouverte au prochain abonnement).
    const anyLeft = [...current.listeners.values()].some((s) => s.size > 0)
    if (!anyLeft && shared === current) {
      close(current)
      shared = null
    }
  }
}

export function useLiveEvents(types: string[], onEvent: () => void) {
  const { session } = useAuth()
  const onEventRef = React.useRef(onEvent)
  React.useEffect(() => {
    onEventRef.current = onEvent
  })

  const typesKey = types.join(',')

  React.useEffect(() => {
    if (!session) return
    return subscribe(session.sessionId, typesKey.split(','), () => onEventRef.current())
  }, [session, typesKey])
}

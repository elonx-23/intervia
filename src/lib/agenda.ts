import { apiFetch } from '@/lib/api'
import type { Tone } from '@/lib/tones'

// Agenda interne : rendez-vous, interventions et poses programmées, relances de paiement, rappels…
export type AgendaKind = 'rdv' | 'intervention' | 'pose' | 'relance_paiement' | 'rappel' | 'autre'
export type AgendaStatus = 'prevu' | 'fait' | 'annule'

export interface AgendaEvent {
  id: string
  kind: AgendaKind
  title: string
  startsAt: string
  endsAt: string | null
  allDay: boolean
  status: AgendaStatus
  clientName: string
  phone: string
  location: string
  notes: string
  technicienId: string | null
  technicienName: string
  interventionId: string | null
  interventionRef: string | null
  documentId: string | null
  documentKind: 'devis' | 'facture' | null
  documentNumber: string | null
  remindMinutes: number | null
  remindedAt: string | null
  createdBy: string | null
  createdByName: string
  createdAt: string
  // Relance du client (message de confirmation du rendez-vous).
  clientRelanceCount: number
  clientRelanceAt: string | null
  clientRelanceVia: RelanceVia | null
  clientRelanceBy: string
}

export interface AgendaInput {
  title: string
  kind: AgendaKind
  startsAt: string
  endsAt: string | null
  allDay: boolean
  status: AgendaStatus
  clientName: string
  phone: string
  location: string
  notes: string
  technicienId: string | null
  interventionId: string | null
  documentId: string | null
  remindMinutes: number | null
}

export const KINDS: Array<{ value: AgendaKind; label: string; short: string; tone: Tone }> = [
  { value: 'rdv', label: 'Rendez-vous', short: 'RDV', tone: 'blue' },
  { value: 'intervention', label: 'Intervention programmée', short: 'Intervention', tone: 'cyan' },
  { value: 'pose', label: 'Pose programmée', short: 'Pose', tone: 'orange' },
  { value: 'relance_paiement', label: 'Relance de paiement', short: 'Relance', tone: 'amber' },
  { value: 'rappel', label: 'Rappel', short: 'Rappel', tone: 'violet' },
  { value: 'autre', label: 'Autre', short: 'Autre', tone: 'slate' },
]
// Les passages chez le client : eux se relancent pour confirmer l'heure et l'adresse.
export const VISIT_KINDS: AgendaKind[] = ['intervention', 'pose', 'rdv']
export const kindInfo = (k: AgendaKind) => KINDS.find((x) => x.value === k) ?? KINDS[KINDS.length - 1]

// Avance du rappel : null = aucun rappel.
export const REMINDERS: Array<{ value: number | null; label: string }> = [
  { value: null, label: 'Pas de rappel' },
  { value: 0, label: 'À l’heure prévue' },
  { value: 5, label: '5 minutes avant' },
  { value: 15, label: '15 minutes avant' },
  { value: 30, label: '30 minutes avant' },
  { value: 60, label: '1 heure avant' },
  { value: 120, label: '2 heures avant' },
  { value: 1440, label: '1 jour avant' },
  { value: 2880, label: '2 jours avant' },
]

// Lien vers le formulaire d'événement déjà rempli (depuis une fiche, une facture à relancer…).
export function agendaLink(p: { type?: AgendaKind; titre?: string; client?: string; tel?: string; adresse?: string; notes?: string; fiche?: string; doc?: string; tech?: string; jour?: string; heure?: string }) {
  const q = new URLSearchParams({ nouveau: '1' })
  for (const [k, v] of Object.entries(p)) if (v) q.set(k, v)
  return `/agenda?${q.toString()}`
}

// ---------- Appels ----------
export function listAgenda(sessionId: string, from: string, to: string) {
  return apiFetch<{ events: AgendaEvent[]; canSeeAll: boolean }>(`/api/agenda?from=${from}&to=${to}`, { sessionId })
}
export const getAgendaEvent = (sessionId: string, id: string) => apiFetch<AgendaEvent>(`/api/agenda/${id}`, { sessionId })
export const createAgendaEvent = (sessionId: string, input: AgendaInput) => apiFetch<AgendaEvent>('/api/agenda', { method: 'POST', body: input, sessionId })
export const updateAgendaEvent = (sessionId: string, id: string, input: Partial<AgendaInput>) =>
  apiFetch<AgendaEvent>(`/api/agenda/${id}`, { method: 'PATCH', body: input, sessionId })
export const deleteAgendaEvent = (sessionId: string, id: string) => apiFetch<{ ok: true }>(`/api/agenda/${id}`, { method: 'DELETE', sessionId })

// ---------- Relance du client ----------
export type RelanceVia = 'whatsapp' | 'whatsapp_lien' | 'sms' | 'email'
export const RELANCE_VIA_LABEL: Record<RelanceVia, string> = { whatsapp: 'WhatsApp', whatsapp_lien: 'WhatsApp', sms: 'SMS', email: 'e-mail' }

export interface RelanceDraft {
  // Pourquoi ce rendez-vous ne se relance pas (annulé, passé…) ; null : il se relance.
  problem: string | null
  message: string
  phone: string
  email: string
  // Le WhatsApp de l'entreprise est relié : le message peut partir tout seul.
  whatsapp: boolean
  // Pourquoi l'envoi d'e-mail n'est pas possible, s'il ne l'est pas.
  mailIssue: string | null
  last: { at: string; via: RelanceVia; by: string; count: number } | null
}
export const getRelanceDraft = (sessionId: string, id: string) => apiFetch<RelanceDraft>(`/api/agenda/${id}/relance`, { sessionId })
export const sendRelance = (
  sessionId: string,
  id: string,
  body: { channel: 'whatsapp' | 'email' | 'manuel'; message: string; phone?: string; email?: string; via?: 'whatsapp_lien' | 'sms' },
) => apiFetch<AgendaEvent>(`/api/agenda/${id}/relance`, { method: 'POST', body, sessionId })

// « WhatsApp aujourd'hui à 10:14 » — ce qui s'affiche une fois le client relancé.
export const relanceText = (e: Pick<AgendaEvent, 'clientRelanceAt' | 'clientRelanceVia'>) =>
  e.clientRelanceAt ? `${e.clientRelanceVia ? `${RELANCE_VIA_LABEL[e.clientRelanceVia]} ` : ''}${scheduledText(e.clientRelanceAt, false)}` : ''

// ---------- Dates (toujours à l'heure de Paris) ----------
// L'agenda est à l'heure des clients et des techniciens, quel que soit le réglage de l'appareil qui saisit.
// Une « date murale » est un Date dont les champs (jour, heure…) valent l'heure de Paris : le calcul du calendrier
// reste celui d'une date ordinaire, et seuls `wall` et `instantFromWall` passent d'une heure à l'autre.
const PARIS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
export function wall(instant: string | number | Date): Date {
  const parts = PARIS.formatToParts(new Date(instant))
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value)
  return new Date(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
}
export const wallNow = () => wall(Date.now())
// Heure de Paris → instant réel (deux passes : changement d'heure été / hiver).
export function instantFromWall(d: Date): Date {
  const asUtc = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate(), x.getHours(), x.getMinutes())
  const target = asUtc(d)
  const offset = (t: number) => asUtc(wall(t)) - t
  const first = target - offset(target)
  return new Date(target - offset(first))
}
// Jour d'un événement. « Toute la journée » est enregistré à minuit : les 3 heures de marge rattrapent les
// événements saisis depuis un appareil réglé un peu à l'est de Paris.
export const eventDay = (e: { startsAt: string; allDay: boolean }) => startOfDay(wall(Date.parse(e.startsAt) + (e.allDay ? 3 * 3600000 : 0)))

const pad = (n: number) => String(n).padStart(2, '0')
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const parseYmd = (s: string) => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
export const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1)
export const sameDay = (a: Date, b: Date) => ymd(a) === ymd(b)
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
// Lundi de la semaine de d.
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7))
export const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1)

// 6 semaines complètes (42 jours) qui couvrent le mois de d, en commençant par un lundi.
export function monthGrid(d: Date): Date[] {
  const first = startOfWeek(startOfMonth(d))
  return Array.from({ length: 42 }, (_, i) => addDays(first, i))
}

export const timeText = (iso: string) => wall(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
export const hhmm = (iso: string) => timeText(iso).replace(':', 'h')

// Bornes locales [début, fin[ d'un événement, en minutes depuis minuit du jour `day` (bornées à 0..1440).
export function minutesOnDay(e: AgendaEvent, day: Date): { start: number; end: number } | null {
  const dayStart = startOfDay(day).getTime()
  const dayEnd = dayStart + 86400000
  const s = wall(e.startsAt).getTime()
  const en = e.endsAt ? wall(e.endsAt).getTime() : s + (e.allDay ? 0 : 3600000)
  if (s >= dayEnd || Math.max(en, s + 1) <= dayStart) return null
  return { start: Math.max(0, Math.round((s - dayStart) / 60000)), end: Math.min(1440, Math.round((en - dayStart) / 60000)) }
}

export function eventsOnDay(events: AgendaEvent[], day: Date): AgendaEvent[] {
  return events
    .filter((e) => {
      if (e.allDay) {
        const s = eventDay(e)
        const en = e.endsAt ? eventDay({ startsAt: e.endsAt, allDay: true }) : s
        return s.getTime() <= day.getTime() && day.getTime() <= en.getTime()
      }
      return minutesOnDay(e, day) !== null
    })
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startsAt.localeCompare(b.startsAt))
}

export const dayTitle = (d: Date) => d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^./, (c) => c.toUpperCase())
export const monthTitle = (d: Date) => d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase())

// Heure de l'événement pour une pastille : « 14h30 », « Journée ».
export const eventTime = (e: AgendaEvent) => (e.allDay ? 'Journée' : hhmm(e.startsAt))
export const eventRange = (e: AgendaEvent) =>
  e.allDay ? 'Toute la journée' : e.endsAt ? `${hhmm(e.startsAt)} – ${hhmm(e.endsAt)}` : hhmm(e.startsAt)

// Valeurs d'un formulaire <input type="date"> / <input type="time"> ↔ instant ISO.
export const toDateInput = (iso: string) => ymd(wall(iso))

// « aujourd'hui à 14:00 », « demain (dans la journée) », « mar. 29 déc. à 09:30 ».
export function scheduledText(startsAt: string, allDay: boolean) {
  const day = eventDay({ startsAt, allDay })
  const diff = Math.round((day.getTime() - startOfDay(wallNow()).getTime()) / 86400000)
  const name = diff === 0 ? "aujourd'hui" : diff === 1 ? 'demain' : day.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })
  return allDay ? `${name} (dans la journée)` : `${name} à ${timeText(startsAt)}`
}
export const toTimeInput = (iso: string) => timeText(iso)
export function fromInputs(date: string, time: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const [h, mi] = (time || '00:00').split(':').map(Number)
  return instantFromWall(new Date(y, m - 1, d, h, mi)).toISOString()
}

// Répartit des événements qui se chevauchent en colonnes côte à côte (vue Semaine / Jour).
export function layoutColumns<T extends { start: number; end: number }>(items: T[]): Array<T & { col: number; cols: number }> {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end)
  const out: Array<T & { col: number; cols: number }> = []
  let cluster: Array<T & { col: number; cols: number }> = []
  let clusterEnd = -1
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((c) => c.col + 1))
    for (const c of cluster) c.cols = cols
    out.push(...cluster)
    cluster = []
  }
  for (const it of sorted) {
    if (cluster.length && it.start >= clusterEnd) flush()
    const used = new Set(cluster.filter((c) => c.end > it.start).map((c) => c.col))
    let col = 0
    while (used.has(col)) col++
    cluster.push({ ...it, col, cols: 1 })
    clusterEnd = Math.max(clusterEnd, it.end)
  }
  if (cluster.length) flush()
  return out
}

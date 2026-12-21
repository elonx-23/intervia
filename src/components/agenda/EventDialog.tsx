import { BellRing, ExternalLink, Trash2 } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { AddressField } from '@/components/AddressField'
import { Button } from '@/components/ui/button'
import { CenteredDialogContent, Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { KIND_ICON, SOFT_BG } from '@/components/agenda/kinds'
import { useAuth } from '@/lib/auth'
import {
  KINDS,
  REMINDERS,
  createAgendaEvent,
  deleteAgendaEvent,
  fromInputs,
  toDateInput,
  toTimeInput,
  updateAgendaEvent,
  type AgendaEvent,
  type AgendaInput,
  type AgendaKind,
  type AgendaStatus,
} from '@/lib/agenda'
import { friendlyError } from '@/lib/errors'
import { cn } from '@/lib/utils'

// Ce qu'on peut préremplir en ouvrant le formulaire (depuis une fiche, une facture à relancer, un jour du calendrier…).
export interface EventPrefill {
  title?: string
  kind?: AgendaKind
  date?: string
  start?: string
  clientName?: string
  phone?: string
  location?: string
  notes?: string
  technicienId?: string | null
  interventionId?: string | null
  documentId?: string | null
}

interface Draft {
  title: string
  kind: AgendaKind
  date: string
  start: string
  end: string
  allDay: boolean
  status: AgendaStatus
  clientName: string
  phone: string
  location: string
  notes: string
  technicienId: string
  interventionId: string | null
  documentId: string | null
  remind: string
}

const NONE = 'none'
const remindValue = (m: number | null) => (m === null ? NONE : String(m))
const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`

function initial(event: AgendaEvent | null, prefill: EventPrefill | undefined, today: string): Draft {
  if (event) {
    return {
      title: event.title,
      kind: event.kind,
      date: toDateInput(event.startsAt),
      start: event.allDay ? '09:00' : toTimeInput(event.startsAt),
      end: event.allDay || !event.endsAt ? '10:00' : toTimeInput(event.endsAt),
      allDay: event.allDay,
      status: event.status,
      clientName: event.clientName,
      phone: event.phone,
      location: event.location,
      notes: event.notes,
      technicienId: event.technicienId ?? NONE,
      interventionId: event.interventionId,
      documentId: event.documentId,
      remind: remindValue(event.remindMinutes),
    }
  }
  const start = prefill?.start ?? '09:00'
  return {
    title: prefill?.title ?? '',
    kind: prefill?.kind ?? 'rdv',
    date: prefill?.date ?? today,
    start,
    end: hhmm(Math.min(minutes(start) + 60, 23 * 60 + 59)),
    allDay: false,
    status: 'prevu',
    clientName: prefill?.clientName ?? '',
    phone: prefill?.phone ?? '',
    location: prefill?.location ?? '',
    notes: prefill?.notes ?? '',
    technicienId: prefill?.technicienId ?? NONE,
    interventionId: prefill?.interventionId ?? null,
    documentId: prefill?.documentId ?? null,
    // Un rappel une demi-heure avant, sauf pour une relance (à l'heure).
    remind: prefill?.kind === 'relance_paiement' ? '0' : '30',
  }
}

const PLACEHOLDER: Record<AgendaKind, string> = {
  rdv: 'Ex. RDV chez M. Dupont',
  intervention: 'Ex. Remplacement serrure — Mme Martin',
  pose: 'Ex. Pose porte blindée — Paris 11e',
  relance_paiement: 'Ex. Relancer la facture F-2026-0142',
  rappel: 'Ex. Rappeler le client pour le devis',
  autre: 'Ex. Commande de matériel',
}

export function EventDialog({
  open,
  onOpenChange,
  event,
  prefill,
  technicians,
  onChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  event: AgendaEvent | null
  prefill?: EventPrefill
  // null : la personne n'a pas le droit de choisir (un technicien planifie pour lui-même).
  technicians: Array<{ id: string; name: string }> | null
  onChanged: (change: { saved?: AgendaEvent; deletedId?: string }) => void
}) {
  const { session } = useAuth()
  const today = React.useMemo(() => toDateInput(new Date().toISOString()), [])
  const [d, setD] = React.useState<Draft>(() => initial(event, prefill, today))
  const [busy, setBusy] = React.useState(false)
  const [confirmDelete, setConfirmDelete] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  // Le formulaire repart de l'événement (ou du préremplissage) à chaque ouverture.
  React.useEffect(() => {
    if (!open) return
    setD(initial(event, prefill, today))
    setError(null)
    setConfirmDelete(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, event?.id])

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((cur) => ({ ...cur, [key]: value }))

  // Changer l'heure de début déplace la fin du même écart (comme dans un agenda classique).
  const changeStart = (start: string) => {
    setD((cur) => {
      const span = Math.max(15, minutes(cur.end) - minutes(cur.start))
      return { ...cur, start, end: hhmm(Math.min(minutes(start) + span, 23 * 60 + 59)) }
    })
  }

  const save = async () => {
    if (!session) return
    if (!d.title.trim()) return setError('Donne un titre à l’événement.')
    if (!d.allDay && minutes(d.end) <= minutes(d.start)) return setError('L’heure de fin doit suivre l’heure de début.')
    setBusy(true)
    setError(null)
    const input: AgendaInput = {
      title: d.title.trim(),
      kind: d.kind,
      startsAt: fromInputs(d.date, d.allDay ? '00:00' : d.start),
      endsAt: d.allDay ? null : fromInputs(d.date, d.end),
      allDay: d.allDay,
      status: d.status,
      clientName: d.clientName.trim(),
      phone: d.phone.trim(),
      location: d.location.trim(),
      notes: d.notes.trim(),
      technicienId: d.technicienId === NONE ? null : d.technicienId,
      interventionId: d.interventionId,
      documentId: d.documentId,
      remindMinutes: d.remind === NONE ? null : Number(d.remind),
    }
    try {
      const saved = event ? await updateAgendaEvent(session.sessionId, event.id, input) : await createAgendaEvent(session.sessionId, input)
      onChanged({ saved })
      onOpenChange(false)
    } catch (e) {
      setError(friendlyError(e, 'Impossible d’enregistrer.'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!session || !event) return
    setBusy(true)
    try {
      await deleteAgendaEvent(session.sessionId, event.id)
      onChanged({ deletedId: event.id })
      onOpenChange(false)
    } catch (e) {
      setError(friendlyError(e, 'Impossible de supprimer.'))
    } finally {
      setBusy(false)
    }
  }

  const linked = event ?? null
  const docPath = linked?.documentId ? `/${linked.documentKind === 'devis' ? 'devis' : 'factures'}/${linked.documentId}/modifier` : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <CenteredDialogContent className="max-h-[92dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{event ? 'Modifier l’événement' : 'Nouvel événement'}</DialogTitle>
          <DialogDescription>
            {event ? `Enregistré par ${event.createdByName || 'un membre de l’équipe'}.` : 'Il apparaît dans l’agenda et te rappelle l’heure venue par notification.'}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {/* Type */}
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Type d’événement">
            {KINDS.map((k) => {
              const Icon = KIND_ICON[k.value]
              const active = d.kind === k.value
              return (
                <button
                  key={k.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => set('kind', k.value)}
                  className={cn(
                    'flex flex-col items-center gap-1 rounded-xl border px-2 py-2.5 text-xs font-medium transition-colors',
                    active ? cn(SOFT_BG[k.tone], 'border-transparent') : 'border-input bg-secondary/40 text-muted-foreground hover:bg-secondary/70',
                  )}
                >
                  <Icon className="size-4" />
                  <span className="text-center leading-tight">{k.short}</span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ag-title">Titre</Label>
            <Input id="ag-title" value={d.title} onChange={(e) => set('title', e.target.value)} placeholder={PLACEHOLDER[d.kind]} maxLength={160} autoFocus={!event} />
          </div>

          <div className="flex flex-col gap-3 rounded-2xl bg-secondary/40 p-3">
            {/* La date garde la largeur compacte imposée aux champs date (index.css) ; l'interrupteur se range à côté. */}
            <div className="flex items-center justify-between gap-3">
              <Input id="ag-date" type="date" aria-label="Date" value={d.date} onChange={(e) => e.target.value && set('date', e.target.value)} />
              <div className="flex items-center gap-2.5">
                <Label htmlFor="ag-allday" className="whitespace-nowrap">Journée entière</Label>
                <Switch checked={d.allDay} onCheckedChange={(v) => set('allDay', v)} />
              </div>
            </div>
            {!d.allDay && (
              <div className="grid grid-cols-2 gap-2">
                <Input type="time" aria-label="Heure de début" value={d.start} onChange={(e) => e.target.value && changeStart(e.target.value)} />
                <Input type="time" aria-label="Heure de fin" value={d.end} onChange={(e) => e.target.value && set('end', e.target.value)} />
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ag-client">Client</Label>
              <Input id="ag-client" value={d.clientName} onChange={(e) => set('clientName', e.target.value)} placeholder="Nom du client" maxLength={120} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ag-phone">Téléphone</Label>
              <Input id="ag-phone" type="tel" inputMode="tel" value={d.phone} onChange={(e) => set('phone', e.target.value)} placeholder="06 12 34 56 78" maxLength={40} />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>Adresse</Label>
            <AddressField value={d.location} onChange={(v) => set('location', v)} onSelect={(a) => set('location', a.label)} />
          </div>

          <div className={cn('grid gap-3', technicians && technicians.length > 0 && 'sm:grid-cols-2')}>
          {technicians && technicians.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <Label>Technicien concerné</Label>
              <Select value={d.technicienId} onValueChange={(v) => set('technicienId', v)}>
                <SelectTrigger>
                  <SelectValue placeholder="Personne en particulier" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Personne en particulier</SelectItem>
                  {technicians.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <Label className="gap-1.5">
              <BellRing className="size-3.5" /> Rappel
            </Label>
            <Select value={d.remind} onValueChange={(v) => set('remind', v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REMINDERS.map((r) => (
                  <SelectItem key={remindValue(r.value)} value={remindValue(r.value)}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {d.remind === NONE
                ? 'Aucune notification pour cet événement.'
                : d.allDay
                  ? 'Pour une journée entière, la notification part à 8 h.'
                  : d.technicienId !== NONE
                    ? 'Toi et le technicien recevez une notification.'
                    : 'Tu reçois une notification sur tes appareils.'}
            </p>
          </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ag-notes">Notes</Label>
            <Textarea id="ag-notes" value={d.notes} onChange={(e) => set('notes', e.target.value)} rows={2} placeholder="Précisions, code d’accès, matériel à prévoir…" maxLength={2000} />
          </div>

          {(linked?.interventionId || docPath) && (
            <div className="flex flex-wrap gap-2">
              {linked?.interventionId && (
                <Button asChild variant="outline" size="sm">
                  <Link to={`/interventions/${linked.interventionId}`}>
                    <ExternalLink className="size-3.5" /> Fiche {linked.interventionRef ?? ''}
                  </Link>
                </Button>
              )}
              {docPath && (
                <Button asChild variant="outline" size="sm">
                  <Link to={docPath}>
                    <ExternalLink className="size-3.5" /> {linked?.documentKind === 'devis' ? 'Devis' : 'Facture'} {linked?.documentNumber ?? ''}
                  </Link>
                </Button>
              )}
            </div>
          )}

          {event && (
            <div className="flex flex-col gap-1.5">
              <Label>État</Label>
              <SegmentedControl<AgendaStatus>
                value={d.status}
                onChange={(v) => set('status', v)}
                compact
                options={[
                  { value: 'prevu', label: 'Prévu' },
                  { value: 'fait', label: 'Fait', activeBg: 'bg-tone-green-soft', activeText: 'text-tone-green-ink' },
                  { value: 'annule', label: 'Annulé', activeBg: 'bg-tone-slate-soft', activeText: 'text-tone-slate-ink' },
                ]}
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          {/* Boutons toujours visibles : collés en bas pendant que le formulaire défile. */}
          <div
            className="sticky z-10 -mx-6 flex flex-col-reverse gap-2 border-t border-border/60 bg-card/95 px-6 pt-3 backdrop-blur sm:flex-row sm:items-center sm:justify-between"
            // Colle au bord bas de la fenêtre, marge intérieure du formulaire comprise.
            style={{ bottom: 'calc(-1.5rem - env(safe-area-inset-bottom, 0px))', marginBottom: 'calc(-1.5rem - env(safe-area-inset-bottom, 0px))', paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}
          >
            {event ? (
              <Button
                type="button"
                variant={confirmDelete ? 'destructive' : 'ghost'}
                onClick={() => (confirmDelete ? remove() : setConfirmDelete(true))}
                disabled={busy}
                className={cn(!confirmDelete && 'text-destructive hover:text-destructive')}
              >
                <Trash2 className="size-4" /> {confirmDelete ? 'Confirmer la suppression' : 'Supprimer'}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy} className="flex-1 sm:flex-none">
                Annuler
              </Button>
              <Button type="button" onClick={save} disabled={busy} className="flex-1 sm:flex-none">
                {busy ? 'Enregistrement…' : event ? 'Enregistrer' : 'Ajouter'}
              </Button>
            </div>
          </div>
        </div>
      </CenteredDialogContent>
    </Dialog>
  )
}

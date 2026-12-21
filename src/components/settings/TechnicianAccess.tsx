import { ChevronDown, ClipboardCheck, Wrench } from 'lucide-react'
import * as React from 'react'

import { Loader } from '@/components/Loader'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { instantFromWall, wallNow, ymd } from '@/lib/agenda'
import { useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import {
  endTechnicianSecretariat,
  getStaff,
  setTechnicianOptions,
  setTechnicianSecretariat,
  type PermissionInfo,
  type StaffOverview,
  type TechnicianAccess,
} from '@/lib/staff'
import { cn } from '@/lib/utils'

export const untilText = (iso: string | null) =>
  iso
    ? `jusqu’au ${new Date(iso).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`
    : 'sans date de fin'

const DURATIONS = [
  { key: 'soir', label: 'Ce soir', days: 0 },
  { key: '3j', label: '3 jours', days: 2 },
  { key: '1s', label: '1 semaine', days: 6 },
  { key: 'date', label: 'Jusqu’au…', days: null },
  { key: 'fin', label: 'Sans fin', days: null },
] as const
type Duration = (typeof DURATIONS)[number]['key']

// Fin choisie : le soir du dernier jour, à l'heure de Paris. null : sans fin ; undefined : date à choisir.
function endFor(duration: Duration, date: string): string | null | undefined {
  if (duration === 'fin') return null
  const end = wallNow()
  if (duration === 'date') {
    if (!date) return undefined
    const [y, m, d] = date.split('-').map(Number)
    end.setFullYear(y, m - 1, d)
  } else {
    end.setDate(end.getDate() + (DURATIONS.find((x) => x.key === duration)?.days ?? 0))
  }
  end.setHours(23, 59, 0, 0)
  return instantFromWall(end).toISOString()
}

function Choices({
  catalog,
  values,
  onToggle,
  disabled,
}: {
  catalog: PermissionInfo[]
  values: Record<string, boolean>
  onToggle: (key: string, value: boolean) => void
  disabled: boolean
}) {
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {catalog.map((p) => (
        <li key={p.key} className="flex items-center justify-between gap-4 py-2.5">
          <div className="min-w-0">
            <p className="text-sm font-medium">{p.label}</p>
            <p className="text-xs text-muted-foreground">{p.hint}</p>
          </div>
          <Switch checked={Boolean(values[p.key])} onCheckedChange={(v) => onToggle(p.key, v)} disabled={disabled} />
        </li>
      ))}
    </ul>
  )
}

// Plafond de remise : vide = sans limite (seulement quand `optional`).
function Cap({ id, value, onSave, optional, disabled }: { id: string; value: number | null; onSave: (v: number | null) => void; optional?: boolean; disabled: boolean }) {
  const [text, setText] = React.useState(value === null ? '' : String(value))
  React.useEffect(() => setText(value === null ? '' : String(value)), [value])
  const clean = text.trim().replace(',', '.')
  const next = clean === '' ? null : Number(clean)
  const valid = next === null ? Boolean(optional) : Number.isFinite(next) && next >= 0 && next <= 100
  return (
    <div className="flex flex-wrap items-end justify-between gap-2 rounded-xl bg-secondary/50 p-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Label htmlFor={id} className="text-sm">
          Plafond de remise / majoration
        </Label>
        <p className="text-xs text-muted-foreground">{optional ? 'En % du montant HT. Vide : pas de limite.' : 'En % du montant HT.'}</p>
      </div>
      <div className="flex items-center gap-2">
        <Input id={id} inputMode="decimal" placeholder={optional ? '—' : ''} value={text} onChange={(e) => setText(e.target.value)} className="w-20 text-right" />
        <span className="text-sm text-muted-foreground">%</span>
        <Button variant="outline" size="sm" disabled={disabled || !valid || next === value} onClick={() => onSave(next)}>
          Enregistrer
        </Button>
      </div>
    </div>
  )
}

// Les accès d'un technicien : ses options (à cocher) et le secrétariat provisoire.
export function TechnicianAccessPanel({ tech, overview, onChanged }: { tech: TechnicianAccess; overview: StaffOverview; onChanged: (next: TechnicianAccess) => void }) {
  const { session } = useAuth()
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [duration, setDuration] = React.useState<Duration>('soir')
  const [date, setDate] = React.useState('')
  const [officeOpen, setOfficeOpen] = React.useState(false)
  // Droits de secrétariat choisis avant d'activer (ensuite, chaque interrupteur s'enregistre tout de suite).
  const [draft, setDraft] = React.useState<Record<string, boolean>>({})
  const active = tech.secretariat !== null
  const officeValues = { ...tech.secretariatPermissions, ...(active ? {} : draft) }
  const until = endFor(duration, date)

  const run = async (fn: (sessionId: string) => Promise<TechnicianAccess>) => {
    if (!session) return
    setBusy(true)
    setError(null)
    try {
      onChanged(await fn(session.sessionId))
    } catch (e) {
      setError(friendlyError(e, 'Action impossible.'))
    } finally {
      setBusy(false)
    }
  }

  const durations = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {DURATIONS.map((d) => (
          <button
            key={d.key}
            type="button"
            aria-pressed={duration === d.key}
            onClick={() => setDuration(d.key)}
            className={cn('rounded-full px-3 py-1.5 text-xs font-medium transition-colors', duration === d.key ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground hover:bg-secondary/70')}
          >
            {d.label}
          </button>
        ))}
      </div>
      {duration === 'date' && <Input type="date" aria-label="Dernier jour" min={ymd(wallNow())} value={date} onChange={(e) => setDate(e.target.value)} />}
      {until !== undefined && <p className="text-xs text-muted-foreground first-letter:uppercase">{untilText(until)}</p>}
    </div>
  )

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Wrench className="size-4 text-primary" /> Ses options de technicien
        </h3>
        <Choices catalog={overview.technicianCatalog} values={tech.options} disabled={busy || !tech.active} onToggle={(key, value) => run((s) => setTechnicianOptions(s, tech.userId, { [key]: value }))} />
        {tech.options.discount && (
          <Cap id={`cap-${tech.userId}`} optional value={tech.maxDiscount} disabled={busy || !tech.active} onSave={(v) => run((s) => setTechnicianOptions(s, tech.userId, { max_discount: v }))} />
        )}
      </section>

      <section className={cn('flex flex-col gap-3 rounded-2xl border p-3', active ? 'border-primary/40 bg-primary/5' : 'border-border')}>
        <div className="flex flex-col gap-1">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <ClipboardCheck className="size-4 text-primary" /> Secrétariat provisoire
          </h3>
          <p className="text-xs text-muted-foreground">
            {active
              ? `En ce moment au secrétariat, ${untilText(tech.secretariat!.until)}.`
              : 'Il prend les accès du secrétariat pour un temps, puis redevient technicien tout seul.'}
          </p>
        </div>

        {durations}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy || !tech.active || until === undefined} onClick={() => run((s) => setTechnicianSecretariat(s, tech.userId, { until, ...(active ? {} : { permissions: draft }) }))}>
            {active ? 'Changer la date de fin' : 'Passer en secrétariat'}
          </Button>
          {active && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => run((s) => endTechnicianSecretariat(s, tech.userId))}>
              Redevenir technicien
            </Button>
          )}
        </div>

        <button type="button" onClick={() => setOfficeOpen((o) => !o)} aria-expanded={officeOpen} className="flex items-center gap-1 text-xs font-medium text-primary">
          Ce qu’il peut faire au secrétariat
          <ChevronDown className={cn('size-3.5 transition-transform', officeOpen && 'rotate-180')} />
        </button>
        {officeOpen && (
          <div className="flex flex-col gap-2">
            <Choices
              catalog={overview.catalog}
              values={officeValues}
              disabled={busy || !tech.active}
              onToggle={(key, value) => {
                if (active) void run((s) => setTechnicianSecretariat(s, tech.userId, { permissions: { [key]: value } }))
                else setDraft((d) => ({ ...d, [key]: value }))
              }}
            />
            {active && officeValues.discount && (
              <Cap id={`office-cap-${tech.userId}`} value={tech.secretariatMaxDiscount} disabled={busy} onSave={(v) => run((s) => setTechnicianSecretariat(s, tech.userId, { permissions: { max_discount: v ?? 0 } }))} />
            )}
          </div>
        )}
      </section>

      {!tech.active && <p className="text-xs text-destructive">Ce compte est en veille : réactive-le pour changer ses accès.</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  )
}

// La même chose dans une fenêtre, à partir de la fiche du technicien.
export function TechnicianAccessDialog({
  technicienId,
  name,
  open,
  onOpenChange,
  onChanged,
}: {
  technicienId: string | null
  name: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged?: () => void
}) {
  const { session } = useAuth()
  const [overview, setOverview] = React.useState<StaffOverview | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open || !session) return
    setOverview(null)
    setError(null)
    getStaff(session.sessionId)
      .then(setOverview)
      .catch((e) => setError(friendlyError(e, 'Erreur de chargement.')))
  }, [open, session, technicienId])

  const tech = overview?.technicians.find((t) => t.technicienId === technicienId)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Accès de {name}</DialogTitle>
          <DialogDescription>Toi seul peux activer ou retirer. Le technicien voit seulement ce qui est activé.</DialogDescription>
        </DialogHeader>
        {!overview && !error && <Loader className="py-8" />}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {overview && !tech && <p className="text-sm text-muted-foreground">Ce technicien n’a pas encore de compte : envoie-lui le lien d’invitation.</p>}
        {overview && tech && (
          <TechnicianAccessPanel
            tech={tech}
            overview={overview}
            onChanged={(next) => {
              setOverview((o) => (o ? { ...o, technicians: o.technicians.map((t) => (t.userId === next.userId ? next : t)) } : o))
              onChanged?.()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

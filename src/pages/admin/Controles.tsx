import { AlertTriangle, ChevronDown, ChevronUp, Info, ShieldCheck } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { Loader } from '@/components/Loader'
import { Page } from '@/components/layout/Page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { useAuth } from '@/lib/auth'
import {
  ACTION_GROUPS,
  ACTION_LABELS,
  SENSITIVE_ACTIONS,
  getAudit,
  getControls,
  type AuditEntry,
  type AuditPage,
  type Control,
} from '@/lib/audit'
import { friendlyError } from '@/lib/errors'
import { cn } from '@/lib/utils'

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
const roleText = (r: string | null) => (r === 'secretariat' ? 'secrétariat' : r === 'technicien' ? 'technicien' : r === 'admin' ? 'administrateur' : '')

// Une rubrique de contrôle : le nombre en grand, dépliable pour voir le détail.
function ControlCard({ c }: { c: Control }) {
  const [open, setOpen] = React.useState(false)
  const alert = c.level === 'alerte' && c.count > 0
  return (
    <Card className={cn('py-4', alert && 'border-warning/40')}>
      <CardContent className="flex flex-col gap-2 px-4">
        <button type="button" onClick={() => c.count > 0 && setOpen((o) => !o)} className="flex items-start justify-between gap-3 text-left" aria-expanded={open}>
          <div className="flex min-w-0 items-start gap-3">
            <span
              className={cn(
                'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl',
                c.count === 0 ? 'bg-success/10 text-success' : alert ? 'bg-warning/15 text-warning' : 'bg-primary/10 text-primary',
              )}
            >
              {c.count === 0 ? <ShieldCheck className="size-4" /> : alert ? <AlertTriangle className="size-4" /> : <Info className="size-4" />}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold">{c.title}</p>
              <p className="text-xs text-muted-foreground">{c.hint}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className={cn('text-2xl font-bold tabular-nums', c.count === 0 && 'text-muted-foreground')}>{c.count}</span>
            {c.count > 0 && (open ? <ChevronUp className="size-4 text-muted-foreground" /> : <ChevronDown className="size-4 text-muted-foreground" />)}
          </div>
        </button>
        {open && (
          <ul className="mt-1 flex flex-col divide-y divide-border/60 rounded-xl bg-secondary/40">
            {c.items.map((i, k) => (
              <li key={k} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <div className="min-w-0">
                  {i.link ? (
                    <Link to={i.link} className="font-medium underline-offset-2 hover:underline">
                      {i.label}
                    </Link>
                  ) : (
                    <p className="font-medium">{i.label}</p>
                  )}
                  <p className="text-xs text-muted-foreground">{i.detail}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when(i.at)}</span>
              </li>
            ))}
            {c.count > c.items.length && <li className="px-3 py-2 text-xs text-muted-foreground">… et {c.count - c.items.length} de plus (voir le journal).</li>}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function Row({ e }: { e: AuditEntry }) {
  const sensitive = SENSITIVE_ACTIONS.has(e.action)
  return (
    <li className={cn('flex items-start justify-between gap-3 px-4 py-3', sensitive && 'bg-warning/5')}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={sensitive ? 'amber' : 'slate'}>{ACTION_LABELS[e.action] ?? e.action}</Badge>
          <span className="text-sm font-medium">{e.userName || 'Inconnu'}</span>
          {roleText(e.role) && <span className="text-xs text-muted-foreground">({roleText(e.role)})</span>}
        </div>
        <p className="mt-1 text-sm">{e.summary}</p>
        {e.ip && <p className="text-xs text-muted-foreground">Adresse {e.ip}</p>}
      </div>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when(e.at)}</span>
    </li>
  )
}

// Contrôles : ce qui mérite ton attention (calculé à la demande), puis le journal complet de ce que chaque
// compte a fait. Réservé à l'administrateur.
export default function Controles() {
  const { session } = useAuth()
  const [controls, setControls] = React.useState<Control[] | null>(null)
  const [page, setPage] = React.useState<AuditPage | null>(null)
  const [items, setItems] = React.useState<AuditEntry[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [user, setUser] = React.useState('')
  const [group, setGroup] = React.useState('')
  const [sensitiveOnly, setSensitiveOnly] = React.useState(false)
  const [q, setQ] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const loaded = React.useRef(false)

  const query = React.useMemo(() => ({ user: user || undefined, action: group || undefined, q: q.trim() || undefined }), [user, group, q])

  const loadControls = React.useCallback(() => {
    if (!session) return
    getControls(session.sessionId)
      .then((r) => setControls(r.controls))
      .catch(() => {})
  }, [session])

  const loadJournal = React.useCallback(() => {
    if (!session) return
    getAudit(session.sessionId, query)
      .then((p) => {
        loaded.current = true
        setPage(p)
        setItems(p.items)
        setError(null)
      })
      .catch((e) => {
        if (!loaded.current) setError(friendlyError(e, 'Erreur de chargement.'))
      })
  }, [session, query])

  React.useEffect(() => {
    loadControls()
  }, [loadControls])
  React.useEffect(() => {
    // Recherche : on laisse finir la frappe avant d'interroger le serveur.
    const t = setTimeout(loadJournal, q ? 300 : 0)
    return () => clearTimeout(t)
  }, [loadJournal, q])
  // Une action vient d'être faite quelque part : journal et contrôles suivent.
  useLiveEvents(['documents_changed', 'interventions_changed'], () => {
    loadControls()
    loadJournal()
  })

  const more = async () => {
    if (!session || !items.length) return
    setBusy(true)
    try {
      const next = await getAudit(session.sessionId, { ...query, before: items[items.length - 1].at })
      setItems((cur) => [...cur, ...next.items])
      setPage((p) => (p ? { ...p, hasMore: next.hasMore } : p))
    } finally {
      setBusy(false)
    }
  }

  const shown = sensitiveOnly ? items.filter((e) => SENSITIVE_ACTIONS.has(e.action)) : items
  const toWatch = (controls ?? []).filter((c) => c.level === 'alerte' && c.count > 0).length

  return (
    <Page title="Contrôles">
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold">À regarder</h2>
            {controls && (
              <p className={cn('text-xs', toWatch > 0 ? 'text-warning' : 'text-success')}>
                {toWatch > 0 ? `${toWatch} rubrique${toWatch > 1 ? 's' : ''} à vérifier` : 'Rien d’anormal relevé'}
              </p>
            )}
          </div>
          {!controls && <Loader className="py-6" />}
          {controls && (
            <div className="grid gap-3 lg:grid-cols-2">
              {controls.map((c) => (
                <ControlCard key={c.key} c={c} />
              ))}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">Journal d’activité</h2>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={user}
              onChange={(e) => setUser(e.target.value)}
              aria-label="Personne"
              className="h-10 rounded-xl border border-input bg-secondary/60 px-3 text-sm"
            >
              <option value="">Tout le monde</option>
              {(page?.people ?? []).map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.user_name || 'Inconnu'} {roleText(p.role) ? `(${roleText(p.role)})` : ''}
                </option>
              ))}
            </select>
            <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Type d’action" className="h-10 rounded-xl border border-input bg-secondary/60 px-3 text-sm">
              <option value="">Toutes les actions</option>
              {ACTION_GROUPS.map((g) => (
                <option key={g.prefix} value={g.prefix}>
                  {g.label}
                </option>
              ))}
            </select>
            <Input placeholder="Rechercher (numéro, client…)" value={q} onChange={(e) => setQ(e.target.value)} className="h-10 w-full sm:w-64" />
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" checked={sensitiveOnly} onChange={(e) => setSensitiveOnly(e.target.checked)} className="size-4 accent-[var(--primary)]" />
              Sensibles seulement
            </label>
          </div>

          {error && !page && <p className="text-sm text-destructive">{error}</p>}
          {!page && !error && <Loader className="py-6" />}
          {page && shown.length === 0 && <p className="rounded-2xl border border-dashed border-border/70 py-10 text-center text-sm text-muted-foreground">Aucune action enregistrée avec ces filtres.</p>}
          {page && shown.length > 0 && (
            <Card className="py-0">
              <ul className="divide-y divide-border/60">
                {shown.map((e) => (
                  <Row key={e.id} e={e} />
                ))}
              </ul>
            </Card>
          )}
          {page?.hasMore && (
            <Button variant="outline" onClick={more} disabled={busy} className="lg:w-fit">
              {busy ? 'Chargement…' : 'Voir plus ancien'}
            </Button>
          )}
        </section>
      </div>
    </Page>
  )
}

import { ClipboardList, Clock, FileText, MapPin, ReceiptEuro, Search, X } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { Loader } from '@/components/Loader'
import { Page } from '@/components/layout/Page'
import { EmptyState } from '@/components/layout/EmptyState'
import { SwipeToDelete, SwipeToDeleteGroup } from '@/components/SwipeToDelete'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { TONE_ICON, documentTone } from '@/lib/tones'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useAuth } from '@/lib/auth'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import {
  DEVIS_STATUS_LABELS,
  FACTURE_STATUS_LABELS,
  cancelDeletionRequest,
  confirmDeletion,
  deleteDocument,
  listDocuments,
  totalTTC,
  type DocumentKind,
  type PseDocument,
} from '@/lib/documents'
import { friendlyError } from '@/lib/errors'
import { listReports, reportClientName, type Report } from '@/lib/reports'
import { normalizeSearch } from '@/lib/utils'

function matchesSearch(d: PseDocument, query: string) {
  const q = normalizeSearch(query.trim())
  if (!q) return true
  const haystack = normalizeSearch([d.client_first_name, d.client_last_name, d.number, d.phone ?? '', d.address ?? ''].join(' '))
  return haystack.includes(q)
}

type DevisFilter = 'toutes' | 'ouverts' | 'fermes'
type FactureFilter = 'toutes' | 'non_payees' | 'payees'

function matchesDevisFilter(d: PseDocument, filter: DevisFilter) {
  if (filter === 'toutes') return true
  if (filter === 'fermes') return d.status === 'expire'
  return d.status !== 'expire'
}

function matchesFactureFilter(d: PseDocument, filter: FactureFilter) {
  if (filter === 'toutes') return true
  return filter === 'payees' ? d.status === 'payee' : d.status === 'emise'
}

// Devis et Factures sont deux destinations séparées de la navigation
// (comme les onglets "Estimates"/"Invoices" des apps de facturation), pas
// une seule page avec un bouton de bascule — ce composant sert les deux,
// avec un `kind` fixe passé par la route plutôt qu'un état interne.
// Dernières listes reçues (par équipe et par type) : gardées en mémoire le
// temps de la session de l'app, pour un affichage immédiat au retour.
const listCache = new Map<string, { docs: PseDocument[]; reports: Report[] }>()

const euros = (n: number) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`

export function Documents({ kind }: { kind: DocumentKind }) {
  const { session } = useAuth()
  const isDesktop = useIsDesktop()
  const cacheKey = `${session?.teamId ?? ''}:${kind}`
  const [docs, setDocs] = React.useState<PseDocument[] | null>(() => listCache.get(cacheKey)?.docs ?? null)
  const [reports, setReports] = React.useState<Report[]>(() => listCache.get(cacheKey)?.reports ?? [])
  const [error, setError] = React.useState<string | null>(null)
  const [filter, setFilter] = React.useState<DevisFilter | FactureFilter>('toutes')
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [search, setSearch] = React.useState('')

  const isAdmin = session?.role === 'admin'

  // Changement local de la liste (corbeille, restauration…) : le cache suit.
  const updateDocs = (change: (list: PseDocument[] | null) => PseDocument[] | null) =>
    setDocs((list) => {
      const next = change(list)
      if (next) listCache.set(cacheKey, { docs: next, reports: listCache.get(cacheKey)?.reports ?? [] })
      return next
    })

  const removeDoc = async (docToDelete: PseDocument) => {
    if (!session) return
    const label = docToDelete.kind === 'devis' ? 'ce devis' : 'cette facture'
    const msg = isAdmin
      ? `Supprimer ${label} ${docToDelete.number} ?`
      : `Demander la suppression ${docToDelete.kind === 'devis' ? 'de ce devis' : 'de cette facture'} ${docToDelete.number} ? Elle restera visible (en attente) jusqu'à confirmation par un admin.`
    if (!confirm(msg)) return
    try {
      const updated = await deleteDocument(session.sessionId, docToDelete.id)
      updateDocs((list) => list?.map((d) => (d.id === docToDelete.id ? updated : d)).filter((d) => !d.deleted_at) ?? list)
    } catch (e) {
      setError(friendlyError(e, 'Erreur lors de la suppression.'))
    }
  }

  const cancelRequest = async (doc: PseDocument) => {
    if (!session) return
    try {
      const updated = await cancelDeletionRequest(session.sessionId, doc.id)
      updateDocs((list) => list?.map((d) => (d.id === doc.id ? updated : d)) ?? list)
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
    }
  }

  const confirmDelete = async (doc: PseDocument) => {
    if (!session) return
    if (!confirm(`Confirmer la suppression définitive de ${doc.number} ?`)) return
    try {
      await confirmDeletion(session.sessionId, doc.id)
      updateDocs((list) => list?.filter((d) => d.id !== doc.id) ?? list)
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
    }
  }

  const load = React.useCallback(async () => {
    if (!session) return
    try {
      // Les deux listes en même temps (avant : l'une après l'autre). Les
      // rapports d'intervention n'ont pas leur propre onglet — ils
      // s'affichent mélangés à la liste des factures (teinte bleue
      // distincte, voir ReportRow), jamais dans celle des devis.
      const [nextDocs, nextReports] = await Promise.all([
        listDocuments(session.sessionId, kind),
        kind === 'facture' ? listReports(session.sessionId) : Promise.resolve([] as Report[]),
      ])
      listCache.set(cacheKey, { docs: nextDocs, reports: nextReports })
      setDocs(nextDocs)
      setReports(nextReports)
    } catch (e) {
      setError(friendlyError(e, 'Erreur de chargement.'))
    }
  }, [session, kind, cacheKey])

  React.useEffect(() => {
    // Dernière liste connue affichée tout de suite, remplacée dès que la
    // version à jour arrive (plus d'écran « Chargement… » à chaque retour).
    const cached = listCache.get(cacheKey)
    setDocs(cached?.docs ?? null)
    setReports(cached?.reports ?? [])
    setFilter('toutes')
    setSearch('')
    setSearchOpen(false)
    load()
  }, [load, cacheKey])

  // Actualisation en tâche de fond dès qu'un autre appareil (admin ↔
  // technicien) modifie un devis/facture — poussé par le serveur en temps
  // réel (SSE), pas un sondage périodique. Ne touche pas au filtre/à la
  // recherche en cours ni n'affiche de flash "Chargement…".
  const silentRefresh = React.useCallback(() => {
    if (!session) return
    listDocuments(session.sessionId, kind)
      .then((next) => {
        listCache.set(cacheKey, { docs: next, reports: listCache.get(cacheKey)?.reports ?? [] })
        setDocs(next)
      })
      .catch(() => {})
  }, [session, kind, cacheKey])
  useLiveEvents(['documents_changed'], silentRefresh)

  const filtered = React.useMemo(() => {
    if (!docs) return null
    return docs.filter(
      (d) =>
        (kind === 'devis' ? matchesDevisFilter(d, filter as DevisFilter) : matchesFactureFilter(d, filter as FactureFilter)) &&
        matchesSearch(d, search),
    )
  }, [docs, filter, kind, search])

  // Un rapport n'a pas de statut payé/non payé — il ne correspond à aucun
  // des deux filtres facture, donc ne s'affiche que sur "Toutes" (jamais
  // exclu silencieusement, juste hors-sujet pour ces deux-là).
  const filteredReports = React.useMemo(() => {
    if (filter !== 'toutes') return []
    const q = normalizeSearch(search.trim())
    if (!q) return reports
    return reports.filter((r) =>
      normalizeSearch([reportClientName(r), r.number, r.title, r.city ?? '', r.address ?? ''].join(' ')).includes(q),
    )
  }, [reports, filter, search])

  type Entry = { type: 'facture'; doc: PseDocument; date: string } | { type: 'rapport'; report: Report; date: string }

  // Regroupées par année (la plus récente en premier). En-tête des factures : le total des factures ACQUITTÉES
  // seulement (le reste à acquitter n'est affiché que sous le filtre « À payer », et annoncé comme tel). En-tête des
  // devis : leur nombre, un devis n'étant pas de l'argent encaissé. Les rapports (kind === 'facture' uniquement) sont
  // mélangés dans les mêmes groupes, triés avec le reste, sans montant.
  const groups = React.useMemo(() => {
    if (!filtered) return []
    const entries: Entry[] = [
      ...filtered.map((doc): Entry => ({ type: 'facture', doc, date: doc.issue_date })),
      ...filteredReports.map((report): Entry => ({ type: 'rapport', report, date: report.created_at })),
    ]
    const byYear = new Map<string, Entry[]>()
    for (const e of entries) {
      const year = e.date.slice(0, 4)
      if (!byYear.has(year)) byYear.set(year, [])
      byYear.get(year)!.push(e)
    }
    return Array.from(byYear.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([year, items]) => {
        const docs = items.flatMap((e) => (e.type === 'facture' ? [e.doc] : []))
        const sum = (status: string) =>
          docs.filter((d) => d.status === status).reduce((s, d) => s + totalTTC(d.items, d.vat_rate, d.discount_type, d.discount_value), 0)
        return { year, items: items.sort((a, b) => b.date.localeCompare(a.date)), count: docs.length, paid: sum('payee'), due: sum('emise') }
      })
  }, [filtered, filteredReports])

  let rowIndex = 0

  return (
    <Page
      title={isDesktop ? (kind === 'devis' ? 'Devis' : 'Factures') : ''}
      toolbar={
        <>
          <div className="min-w-0 flex-1 lg:max-w-md">
            <SegmentedControl
              compact
              className="h-11 lg:h-10"
              value={filter}
              onChange={(v) => setFilter(v as DevisFilter | FactureFilter)}
              options={
                kind === 'devis'
                  ? [
                      { value: 'toutes', label: 'Toutes' },
                      {
                        value: 'ouverts',
                        label: 'Ouverts',
                        activeBg: 'bg-primary/12',
                        activeText: 'text-primary',
                      },
                      {
                        value: 'fermes',
                        label: 'Fermés',
                        activeBg: 'bg-slate-500/12',
                        activeText: 'text-slate-600 dark:text-slate-300',
                      },
                    ]
                  : [
                      { value: 'toutes', label: 'Toutes' },
                      {
                        value: 'non_payees',
                        label: 'À payer',
                        activeBg: 'bg-amber-500/12',
                        activeText: 'text-amber-600 dark:text-amber-400',
                      },
                      {
                        value: 'payees',
                        label: 'Payées',
                        activeBg: 'bg-success/12',
                        activeText: 'text-success',
                      },
                    ]
              }
            />
          </div>
          {/* PC : la recherche est toujours visible, à droite de la barre. */}
          <div className="hidden flex-1 justify-end lg:flex">
            <div className="relative w-80">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="h-10 pl-10" placeholder="Nom, téléphone, adresse, numéro…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>
          <Button variant="outline" size="icon" className="shrink-0 lg:hidden" onClick={() => setSearchOpen((o) => !o)} aria-label="Rechercher">
            {searchOpen ? <X className="size-4" /> : <Search className="size-4" />}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {searchOpen && (
          <Input className="lg:hidden" autoFocus placeholder="Nom, téléphone, adresse, numéro…" value={search} onChange={(e) => setSearch(e.target.value)} />
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}
        {docs === null && !error && <Loader className="py-8" />}
        {filtered !== null && filtered.length === 0 && <EmptyState label="Aucun document" />}

        <SwipeToDeleteGroup>
          <div className="flex flex-col gap-4">
            {groups.map((group) => (
              <div key={group.year} className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  <span>{group.year}</span>
                  <span className="normal-case tabular-nums">
                    {kind === 'devis' ? `${group.count} devis` : filter === 'non_payees' ? `${euros(group.due)} à acquitter` : `${euros(group.paid)} acquittés`}
                  </span>
                </div>
                <div className="surface flex flex-col overflow-hidden rounded-2xl">
                  {group.items.map((entry) =>
                    entry.type === 'rapport' ? (
                      <ReportRow key={entry.report.id} report={entry.report} alt={rowIndex++ % 2 === 1} />
                    ) : (
                      <DocumentRow
                        key={entry.doc.id}
                        doc={entry.doc}
                        alt={rowIndex++ % 2 === 1}
                        isAdmin={isAdmin}
                        onDelete={() => removeDoc(entry.doc)}
                        onCancelRequest={() => cancelRequest(entry.doc)}
                        onConfirmDelete={() => confirmDelete(entry.doc)}
                      />
                    ),
                  )}
                </div>
              </div>
            ))}
          </div>
        </SwipeToDeleteGroup>
      </div>
    </Page>
  )
}

function DocumentRow({
  doc: d,
  alt,
  isAdmin,
  onDelete,
  onCancelRequest,
  onConfirmDelete,
}: {
  doc: PseDocument
  alt: boolean
  isAdmin: boolean
  onDelete: () => void
  onCancelRequest: () => void
  onConfirmDelete: () => void
}) {
  const client = [d.client_first_name, d.client_last_name].filter(Boolean).join(' ')
  const ttc = totalTTC(d.items, d.vat_rate, d.discount_type, d.discount_value)

  // Suppression demandée par un technicien, pas encore confirmée par un
  // admin — reste visible mais grisée, pas de navigation ni de balayage
  // possible tant qu'elle est dans cet état.
  if (d.deletion_requested_at) {
    return (
      <div
        className={`flex items-center justify-between gap-3 border-b border-border/60 px-3 py-3 opacity-50 last:border-b-0 ${alt ? 'bg-secondary/70' : 'bg-background'}`}
      >
        <div className="min-w-0">
          <p className="truncate font-medium line-through">{client || 'Client sans nom'}</p>
          <p className="text-xs text-muted-foreground">{d.number} · Suppression en attente</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {isAdmin && (
            <Button variant="ghost" size="sm" className="text-destructive" onClick={onConfirmDelete}>
              Confirmer
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onCancelRequest}>
            Récupérer
          </Button>
        </div>
      </div>
    )
  }

  // Bulle d'information : jour et heure de création (heure de Paris) + ville.
  const created = new Date(d.created_at)
  const dateText = created.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })
  const timeText = created.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' })
  const city = d.city?.trim() || null

  let statusLine: { text: string; tone: 'success' | 'muted' } | null = null
  if (d.kind === 'devis') {
    if (d.status === 'signe' && d.signed_at) {
      statusLine = { text: `Signé ${new Date(d.signed_at).toLocaleDateString('fr-FR')}`, tone: 'success' }
    } else if (d.status === 'expire') {
      statusLine = { text: 'Expiré', tone: 'muted' }
    }
  } else {
    if (d.status === 'payee' && d.paid_at) {
      statusLine = { text: `Payé le ${new Date(d.paid_at).toLocaleDateString('fr-FR')}`, tone: 'success' }
    } else if (d.due_date) {
      statusLine = { text: `Échéance le ${new Date(d.due_date).toLocaleDateString('fr-FR')}`, tone: 'muted' }
    }
  }

  return (
    <SwipeToDelete id={d.id} onDelete={onDelete} className="rounded-none">
      <Link
        to={`/${d.kind === 'devis' ? 'devis' : 'factures'}/${d.id}/modifier`}
        className={`liquid flex min-h-[4.25rem] items-center justify-between gap-3 border-b border-border/50 px-3 py-3 last:border-b-0 lg:px-5 lg:pr-16 ${alt ? 'bg-secondary dark:bg-secondary/70' : 'bg-card'}`}
      >
        <div className="flex min-w-0 items-center gap-3 lg:flex-1 2xl:w-72 2xl:flex-none">
          <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${TONE_ICON[documentTone(d.kind, d.status)]}`}>
            {d.kind === 'devis' ? <FileText className="size-[18px]" /> : <ReceiptEuro className="size-[18px]" />}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold">{client || 'Client sans nom'}</p>
            <p className="truncate text-xs text-muted-foreground">
              {d.number}
              <span className="lg:hidden">{statusLine ? ` · ${statusLine.text}` : ''}</span>
              {/* Écran moyen ou téléphone : la bulle n'a pas la place, son contenu passe ici. */}
              <span className="2xl:hidden">{` · ${dateText} ${timeText}${city ? ` · ${city}` : ''}`}</span>
            </p>
          </div>
        </div>
        {/* PC : le détail du statut (date de signature, échéance…) a sa propre colonne. */}
        <p className={`hidden w-56 shrink-0 text-sm lg:block ${statusLine?.tone === 'success' ? 'text-success' : 'text-muted-foreground'}`}>
          {statusLine?.text ?? ''}
        </p>
        {/* Grand écran : juste après le statut, la même information dans une bulle de taille fixe (toutes identiques). */}
        <div className="hidden h-11 w-44 shrink-0 flex-col justify-center gap-0.5 rounded-2xl bg-foreground/[0.06] px-3 text-xs 2xl:flex dark:bg-foreground/10">
          <span className="flex items-center gap-1.5 tabular-nums text-foreground">
            <Clock className="size-3 shrink-0 text-muted-foreground" />
            {dateText} · {timeText}
          </span>
          <span className={`flex items-center gap-1.5 truncate ${city ? 'text-foreground' : 'text-muted-foreground/60'}`}>
            <MapPin className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{city ?? '—'}</span>
          </span>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1 lg:flex-row lg:items-center lg:gap-6 2xl:ml-auto">
          <p className="text-[15px] font-bold lg:w-28 lg:text-right">{ttc.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</p>
          <Badge variant={documentTone(d.kind, d.status)} className="lg:w-24 lg:justify-center">
            {d.kind === 'devis'
              ? DEVIS_STATUS_LABELS[d.status as keyof typeof DEVIS_STATUS_LABELS]
              : FACTURE_STATUS_LABELS[d.status as keyof typeof FACTURE_STATUS_LABELS]}
          </Badge>
        </div>
      </Link>
    </SwipeToDelete>
  )
}

// Rangée distincte pour un rapport d'intervention, mélangé à la liste des
// factures — teinte bleue pour le distinguer d'une facture (pas de montant ni
// de statut payé). Un appui l'ouvre comme un devis ou une facture :
// Modifier · Aperçu · Historique.
function ReportRow({ report, alt }: { report: Report; alt: boolean }) {
  const client = reportClientName(report)
  const when = report.arrival_at ?? report.end_at ?? report.created_at
  return (
    <Link
      to={`/rapports/${report.id}`}
      className={`liquid flex w-full items-center justify-between gap-3 border-b border-border/60 bg-primary/8 px-3 py-3 text-left backdrop-blur-sm last:border-b-0 ${alt ? 'bg-primary/12' : ''}`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
          <ClipboardList className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="truncate font-medium">{client || 'Client sans nom'}</p>
          <p className="truncate text-xs text-muted-foreground">
            {report.number} · {report.title || "Rapport d'intervention"}
          </p>
        </div>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-xs text-primary">{new Date(when).toLocaleDateString('fr-FR')}</p>
      </div>
    </Link>
  )
}

export function DevisList() {
  return <Documents kind="devis" />
}

export function FacturesList() {
  return <Documents kind="facture" />
}

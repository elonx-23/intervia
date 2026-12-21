import {
  PhoneIncoming,
  QrCode,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Contact,
  Euro,
  MapPin,
  Megaphone,
  Phone,
  Plus,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router-dom'

import { CaBarChart } from '@/components/admin/CaBarChart'
import { SecteurDonutChart } from '@/components/admin/SecteurDonutChart'
import { TrashSection } from '@/components/admin/TrashSection'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Loader } from '@/components/Loader'
import { Page } from '@/components/layout/Page'
import { useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import { broadcastUrgentNotification } from '@/lib/notifications'
import { UpcomingCard } from '@/components/agenda/UpcomingCard'
import { getAdminStats, getAdminTimeseries, type AdminStats, type CaPoint } from '@/lib/statistiques'
import { TONE_ICON } from '@/lib/tones'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { isoLocalDate } from '@/lib/utils'

const DEFAULT_MESSAGE =
  'Une intervention est en attente de ta validation ! Viens sur WhatsApp pour la confirmer 💬🔥'

type Period = 'jour' | 'semaine' | 'mois'

const PERIODS: { key: Period; label: string; days: number }[] = [
  { key: 'jour', label: "Aujourd'hui", days: 1 },
  { key: 'semaine', label: '7 jours', days: 7 },
  { key: 'mois', label: '30 jours', days: 30 },
]

function rangeFor(days: number) {
  const to = new Date()
  const from = new Date()
  from.setDate(from.getDate() - (days - 1))
  return { from: isoLocalDate(from), to: isoLocalDate(to) }
}

const fmtEuro = (n: number) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 0 })} €`

const MORPH_DURATION_MS = 500

// Une couleur par indicateur plutôt que 6 cartes identiques ton-sur-ton —
// pastille "bulle" translucide (même logique que le verre du thème : de la
// couleur en transparence, pas un aplat) pour repérer chaque chiffre d'un
// coup d'œil au lieu de devoir lire chaque étiquette.
function StatCard({
  icon: Icon,
  tone,
  label,
  value,
}: {
  icon: React.ComponentType<{ className?: string }>
  tone: string
  label: string
  value: React.ReactNode
}) {
  return (
    <Card className="py-4">
      <CardContent className="flex flex-col gap-3 px-4">
        <div className={`flex size-9 items-center justify-center rounded-xl ${tone}`}>
          <Icon className="size-[18px]" />
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="text-2xl font-bold tracking-tight tabular-nums">{value}</span>
          <span className="text-xs font-medium text-muted-foreground">{label}</span>
        </div>
      </CardContent>
    </Card>
  )
}

export default function Dashboard() {
  const { session } = useAuth()
  const [period, setPeriod] = React.useState<Period>('semaine')
  const [stats, setStats] = React.useState<AdminStats | null>(null)
  const [series, setSeries] = React.useState<CaPoint[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [urgentOpen, setUrgentOpen] = React.useState(false)
  const [title, setTitle] = React.useState('Intervention en attente')
  const [message, setMessage] = React.useState(DEFAULT_MESSAGE)
  const [confirming, setConfirming] = React.useState(false)
  const [sending, setSending] = React.useState(false)

  // Même bulle de verre liquide qui coule d'un onglet à l'autre que sur la
  // barre de navigation du bas, rejouée à chaque changement de période.
  const periodIndex = Math.max(
    0,
    PERIODS.findIndex((p) => p.key === period),
  )
  const prevPeriodIndex = React.useRef(periodIndex)
  const [periodMorphing, setPeriodMorphing] = React.useState(false)

  React.useEffect(() => {
    if (prevPeriodIndex.current !== periodIndex) {
      prevPeriodIndex.current = periodIndex
      setPeriodMorphing(true)
      const t = setTimeout(() => setPeriodMorphing(false), MORPH_DURATION_MS)
      return () => clearTimeout(t)
    }
  }, [periodIndex])

  // Chiffres du tableau de bord. `silent` : mise à jour en arrière-plan (sans
  // vider l'écran) quand une fiche, un devis ou une facture change.
  const loadStats = React.useCallback(
    (silent: boolean) => {
      if (!session) return
      const days = PERIODS.find((p) => p.key === period)!.days
      const { from, to } = rangeFor(days)
      if (!silent) {
        setStats(null)
        setSeries(null)
      }
      Promise.all([getAdminStats(session.sessionId, from, to), getAdminTimeseries(session.sessionId, from, to)])
        .then(([s, ts]) => {
          setStats(s)
          setSeries(ts)
          setError(null)
        })
        .catch((e) => !silent && setError(friendlyError(e, 'Erreur de chargement.')))
    },
    [session, period],
  )

  React.useEffect(() => {
    loadStats(false)
  }, [loadStats])

  // Temps réel : dès qu'une fiche, un devis ou une facture change (sur
  // n'importe quel appareil), et une fois par minute pour suivre l'heure.
  useLiveEvents(['interventions_changed', 'documents_changed'], () => loadStats(true))
  React.useEffect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && loadStats(true), 60000)
    return () => clearInterval(t)
  }, [loadStats])

  const sendUrgent = async () => {
    if (!session) return
    setSending(true)
    try {
      await broadcastUrgentNotification(session.sessionId, title, message)
      setUrgentOpen(false)
      setConfirming(false)
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
    } finally {
      setSending(false)
    }
  }

  const maxCa = stats ? Math.max(1, ...stats.by_technicien.map((t) => t.ca)) : 1

  return (
    <Page title="Tableau de bord">
      <div className="flex flex-col gap-4">
        {/* Raccourcis : chaque rubrique avec sa couleur (voir lib/tones.ts).
            Téléphone : le bouton « Nouvelle intervention » occupe toute la
            largeur au-dessus des deux cartes ; PC : les trois sur une ligne. */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Link to="/interventions/nouvelle" className="col-span-2 lg:col-span-1">
            <Button size="lg" className="h-14 w-full gap-2.5 text-base shadow-lg shadow-primary/25 lg:h-full lg:rounded-2xl lg:min-h-[7.5rem] lg:flex-col lg:gap-2">
              <Plus className="size-6" />
              Nouvelle intervention
            </Button>
          </Link>
          <Link to="/telephonie" className="liquid">
            <Card className="h-full py-4">
              <CardContent className="flex flex-col gap-3 px-4">
                <span className={`flex size-10 items-center justify-center rounded-xl ${TONE_ICON.cyan}`}>
                  <PhoneIncoming className="size-5" />
                </span>
                <span className="flex flex-col">
                  <span className="text-[15px] font-semibold">Appels reçus</span>
                  <span className="text-xs text-muted-foreground">Écoute et résumés</span>
                </span>
              </CardContent>
            </Card>
          </Link>
          <Link to="/paiements" className="liquid">
            <Card className="h-full py-4">
              <CardContent className="flex flex-col gap-3 px-4">
                <span className={`flex size-10 items-center justify-center rounded-xl ${TONE_ICON.amber}`}>
                  <QrCode className="size-5" />
                </span>
                <span className="flex flex-col">
                  <span className="text-[15px] font-semibold">Lien de paiement</span>
                  <span className="text-xs text-muted-foreground">Lien et QR code</span>
                </span>
              </CardContent>
            </Card>
          </Link>
        </div>

        <UpcomingCard />

        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="relative flex rounded-full bg-secondary/70 p-1 lg:max-w-md">
          <div
            className={`glass absolute inset-y-1 rounded-full bg-background shadow-sm transition-[left,width] duration-500 [transition-timing-function:cubic-bezier(0.34,1.2,0.4,1)] ${periodMorphing ? 'liquid-blob-morph' : ''}`}
            style={{
              left: `calc(${(periodIndex / PERIODS.length) * 100}% + 2px)`,
              width: `calc(${100 / PERIODS.length}% - 4px)`,
            }}
            aria-hidden="true"
          />
          {PERIODS.map((p) => (
            <button
              key={p.key}
              onClick={() => setPeriod(p.key)}
              className={`relative z-10 flex-1 rounded-full py-1.5 text-xs font-medium transition-colors ${
                period === p.key ? 'text-foreground' : 'text-muted-foreground'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {!stats && !error && <Loader className="py-6" />}

        {stats && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
              <StatCard
                icon={Euro}
                tone={TONE_ICON.amber}
                label="CA acquitté"
                value={fmtEuro(stats.ca)}
              />
              <StatCard
                icon={ClipboardList}
                tone={TONE_ICON.blue}
                label="Interventions"
                value={stats.total_interventions}
              />
              <StatCard
                icon={CalendarClock}
                tone={TONE_ICON.cyan}
                label="En cours"
                value={stats.en_cours}
              />
              <StatCard
                icon={CheckCircle2}
                tone={TONE_ICON.green}
                label="Terminées"
                value={stats.terminees}
              />
              <StatCard
                icon={Wallet}
                tone={TONE_ICON.orange}
                label="Panier moyen"
                value={fmtEuro(stats.panier_moyen)}
              />
              <StatCard
                icon={TrendingUp}
                tone={TONE_ICON.violet}
                label="Devis signés"
                value={stats.taux_conversion === null ? '—' : `${stats.taux_conversion.toFixed(0)} %`}
              />
            </div>

            {stats.factures_impayees > 0 && (
              <Card className="border-destructive/30 bg-destructive/5">
                <CardContent className="flex items-center gap-3 px-4 py-3">
                  <AlertTriangle className="size-5 shrink-0 text-destructive" />
                  <p className="text-sm">
                    <span className="font-semibold">{stats.factures_impayees} facture(s)</span> en attente de
                    paiement — <span className="font-semibold">{fmtEuro(stats.ca_impaye)}</span> en jeu
                  </p>
                </CardContent>
              </Card>
            )}

            <div className="grid gap-4 lg:grid-cols-2 lg:gap-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <span className="flex size-6 items-center justify-center rounded-full bg-primary/15 text-primary">
                    <Euro className="size-3.5" />
                  </span>
                  Chiffre d'affaires
                </CardTitle>
              </CardHeader>
              <CardContent>{series && <CaBarChart data={series} />}</CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <span className="flex size-6 items-center justify-center rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400">
                    <TrendingUp className="size-3.5" />
                  </span>
                  Répartition par secteur d'activité
                </CardTitle>
              </CardHeader>
              <CardContent>
                <SecteurDonutChart data={stats.by_secteur} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <span className="flex size-6 items-center justify-center rounded-full bg-violet-500/15 text-violet-600 dark:text-violet-400">
                    <Users className="size-3.5" />
                  </span>
                  Performance par technicien
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {stats.by_technicien.length === 0 && (
                  <p className="text-sm text-muted-foreground">Aucun technicien actif.</p>
                )}
                {stats.by_technicien.map((t) => (
                  <div key={t.technicien_id} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium">{t.name}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {fmtEuro(t.ca)} · {t.total_interventions} interv.
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                      <div
                        className="h-full rounded-full bg-primary/80"
                        style={{ width: `${Math.max(3, (t.ca / maxCa) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
            </div>
          </>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Link to="/techniciens">
            <Card className="py-4">
              <CardContent className="flex flex-col items-center gap-2 px-3 text-center">
                <div className="flex size-8 items-center justify-center rounded-full bg-violet-500/15 text-violet-600 dark:text-violet-400">
                  <Users className="size-4" />
                </div>
                <span className="text-sm font-medium">Techniciens</span>
              </CardContent>
            </Card>
          </Link>
          <Link to="/clients">
            <Card className="py-4">
              <CardContent className="flex flex-col items-center gap-2 px-3 text-center">
                <div className="flex size-8 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <Contact className="size-4" />
                </div>
                <span className="text-sm font-medium">Clients</span>
              </CardContent>
            </Card>
          </Link>
          <Link to="/telephonie">
            <Card className="py-4">
              <CardContent className="flex flex-col items-center gap-2 px-3 text-center">
                <div className="flex size-8 items-center justify-center rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400">
                  <Phone className="size-4" />
                </div>
                <span className="text-sm font-medium">Téléphonie</span>
              </CardContent>
            </Card>
          </Link>
          <Link to="/villes">
            <Card className="py-4">
              <CardContent className="flex flex-col items-center gap-2 px-3 text-center">
                <div className="flex size-8 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <MapPin className="size-4" />
                </div>
                <span className="text-sm font-medium">Villes</span>
              </CardContent>
            </Card>
          </Link>
        </div>

        <Button variant="destructive" onClick={() => setUrgentOpen(true)}>
          <Megaphone className="size-4" />
          Notification techniciens urgent
        </Button>

        <TrashSection />
      </div>

      <Dialog
        open={urgentOpen}
        onOpenChange={(o) => {
          setUrgentOpen(o)
          if (!o) setConfirming(false)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Notification urgente à tous les techniciens</DialogTitle>
          </DialogHeader>
          {!confirming ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2">
                <Label>Titre</Label>
                <Input value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="flex flex-col gap-2">
                <Label>Message</Label>
                <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} />
              </div>
            </div>
          ) : (
            <p className="text-sm">
              Envoyer cette notification à <strong>tous les techniciens actifs</strong> maintenant ?
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => (confirming ? setConfirming(false) : setUrgentOpen(false))}>
              {confirming ? 'Retour' : 'Annuler'}
            </Button>
            {!confirming ? (
              <Button onClick={() => setConfirming(true)} disabled={!title || !message}>
                Continuer
              </Button>
            ) : (
              <Button variant="destructive" onClick={sendUrgent} disabled={sending}>
                {sending ? 'Envoi…' : 'Envoyer'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  )
}

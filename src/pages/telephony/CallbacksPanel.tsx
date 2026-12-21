import { Check, Phone, Sparkles } from 'lucide-react'
import * as React from 'react'

import { EmptyState } from '@/components/layout/EmptyState'
import { Loader } from '@/components/Loader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import { formatPhone, getCallbacks, markCallback, type CallbackList } from '@/lib/telephony'
import { friendlyDate } from '@/lib/tones'

const fmtDuration = (s: number | null) => (s ? (s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}` : `${s} s`) : '')

// Clients à rappeler : appels reçus ces 14 derniers jours qui n'ont pas donné de fiche, un client
// par numéro, le plus récent d'abord. « C'est fait » retire le client de la liste (pour toute
// l'équipe) ; un nouvel appel de sa part le remet.
export function CallbacksPanel({ refreshKey, onChanged }: { refreshKey: number; onChanged: () => void }) {
  const { session } = useAuth()
  const [data, setData] = React.useState<CallbackList | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const loaded = React.useRef(false)

  const load = React.useCallback(() => {
    if (!session) return
    getCallbacks(session.sessionId)
      .then((d) => {
        loaded.current = true
        setData(d)
        setError(null)
      })
      .catch((e) => {
        // Une actualisation en direct qui échoue ne remplace pas la liste par une erreur.
        if (!loaded.current) setError(friendlyError(e, 'Erreur de chargement.'))
      })
  }, [session])

  React.useEffect(() => {
    load()
  }, [load, refreshKey])
  useLiveEvents(['call_update'], load)

  const done = async (number: string) => {
    if (!session) return
    setBusy(number)
    // Disparaît tout de suite ; la liste se resynchronise ensuite avec le serveur.
    setData((d) => (d ? { ...d, count: d.count - 1, items: d.items.filter((i) => i.number !== number) } : d))
    try {
      await markCallback(session.sessionId, number, true)
      onChanged()
    } catch (e) {
      setError(friendlyError(e, 'Impossible de marquer ce client comme rappelé.'))
      load()
    } finally {
      setBusy(null)
    }
  }

  if (error && !data) return <p className="text-sm text-destructive">{error}</p>
  if (!data) return <Loader className="py-8" />

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Appels reçus ces {data.days} derniers jours qui n'ont pas donné de fiche — un client par numéro.
      </p>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {data.items.length === 0 ? (
        <EmptyState label="Personne à rappeler : tous les appels ont donné une fiche ou ont été rappelés" />
      ) : (
        <div className="flex flex-col gap-3 lg:grid lg:grid-cols-2 lg:items-stretch">
          {data.items.map((c) => (
            <Card key={c.number}>
              <CardContent className="flex min-h-0 flex-1 flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{c.name || formatPhone(c.number) || 'Numéro masqué'}</p>
                    {c.name && <p className="truncate text-xs text-muted-foreground">{formatPhone(c.number)}</p>}
                  </div>
                  {c.name ? <Badge variant="violet">Client connu</Badge> : <Badge variant="amber">Nouveau</Badge>}
                </div>
                <p className="text-xs text-muted-foreground">
                  {friendlyDate(c.last_at)}
                  {fmtDuration(c.duration_seconds) && ` · ${fmtDuration(c.duration_seconds)}`}
                  {c.calls > 1 && ` · ${c.calls} appels`}
                </p>
                {c.summary && (
                  <div className="flex flex-1 items-start gap-2 rounded-xl bg-secondary/40 p-3 text-sm">
                    <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
                    <p className="line-clamp-5 min-w-0 whitespace-pre-line">{c.summary}</p>
                  </div>
                )}
                <div className="mt-auto flex flex-wrap gap-2 pt-1">
                  {/^\+?\d[\d\s.]{5,}$/.test(c.number) && (
                    <Button size="sm" asChild>
                      <a href={`tel:${c.number}`}>
                        <Phone className="size-4" /> Rappeler
                      </a>
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => done(c.number)} disabled={busy === c.number}>
                    <Check className="size-4" /> C'est fait
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}

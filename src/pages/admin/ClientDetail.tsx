import { Phone } from 'lucide-react'
import * as React from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { ErrorState } from '@/components/layout/ErrorState'
import { Loader } from '@/components/Loader'
import { Page } from '@/components/layout/Page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { useAuth } from '@/lib/auth'
import { useLiveEvents } from '@/hooks/useLiveEvents'
import { listClients, type ClientSummary } from '@/lib/clients'
import {
  DEVIS_STATUS_LABELS,
  FACTURE_STATUS_LABELS,
  listDocuments,
  totalTTC,
  type PseDocument,
} from '@/lib/documents'
import { documentTone } from '@/lib/tones'
import { friendlyError } from '@/lib/errors'

// Même règle d'identification que côté serveur (téléphone en priorité, sinon
// nom + adresse) — dupliquée ici volontairement, c'est une comparaison
// simple sur des champs déjà en mémoire, pas la peine d'un aller-retour API
// dédié.
// Chiffres seuls au format national : 06 12 34 56 78 = 0612345678 = +33 6 12 34 56 78.
const phoneDigits = (p: string | null | undefined) => {
  let d = String(p ?? '').replace(/[^\d+]/g, '')
  if (d.startsWith('+33')) d = `0${d.slice(3)}`
  return d.replace(/\D/g, '')
}

function matches(doc: PseDocument, client: ClientSummary) {
  if (client.phone) return phoneDigits(doc.phone) === phoneDigits(client.phone)
  const name = `${doc.client_first_name} ${doc.client_last_name}`.trim().toLowerCase()
  const address = (doc.address ?? '').trim().toLowerCase()
  return `${name}|${address}` === client.key
}

export default function ClientDetail() {
  const { key } = useParams()
  const navigate = useNavigate()
  const { session } = useAuth()
  const [client, setClient] = React.useState<ClientSummary | null>(null)
  const [documents, setDocuments] = React.useState<PseDocument[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  // Une actualisation en direct qui échoue ne remplace jamais la fiche par une erreur :
  // l'erreur n'est montrée que si la fiche n'a jamais pu se charger.
  const loaded = React.useRef(false)
  const load = React.useCallback(() => {
    if (!session || !key) return
    const decoded = decodeURIComponent(key)
    Promise.all([listClients(session.sessionId), listDocuments(session.sessionId, 'devis'), listDocuments(session.sessionId, 'facture')])
      .then(([clients, devis, factures]) => {
        const found = clients.find((c) => c.key === decoded)
        if (!found) {
          if (!loaded.current) setError('Client introuvable.')
          return
        }
        loaded.current = true
        setClient(found)
        const all = [...devis, ...factures].filter((d) => matches(d, found))
        all.sort((a, b) => (a.issue_date < b.issue_date ? 1 : -1))
        setDocuments(all)
      })
      .catch((e) => {
        if (!loaded.current) setError(friendlyError(e, 'Erreur de chargement.'))
      })
  }, [session, key])
  React.useEffect(() => {
    loaded.current = false
    load()
  }, [load])
  // Un devis signé, une facture payée : l'historique du client se met à jour tout seul.
  useLiveEvents(['documents_changed', 'interventions_changed'], load)

  if (error) {
    return (
      <Page title="Client">
        <ErrorState label={error} onBack={() => navigate(-1)} />
      </Page>
    )
  }
  if (!client) {
    return (
      <Page title="Client">
        <Loader className="py-8" />
      </Page>
    )
  }

  return (
    <Page title={client.name}>
      <div className="flex flex-col gap-4">
        <Card>
          <CardContent className="flex flex-col gap-2">
            {client.phone && (
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">{client.phone}</p>
                <Button variant="outline" size="sm" asChild>
                  <a href={`tel:${client.phone}`}>
                    <Phone className="size-4" /> Appeler
                  </a>
                </Button>
              </div>
            )}
            {client.address && <p className="text-sm text-muted-foreground">{client.address}</p>}
            <div className="mt-2 grid grid-cols-2 gap-3 text-sm">
              <p>
                Devis : <span className="font-semibold">{client.devis_count}</span>
              </p>
              <p>
                Factures : <span className="font-semibold">{client.facture_count}</span>
              </p>
              <p>
                Payé : <span className="font-semibold">{client.ca_paye.toFixed(2)} €</span>
              </p>
              {client.ca_du > 0 && (
                <p>
                  Dû : <span className="font-semibold text-warning">{client.ca_du.toFixed(2)} €</span>
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        <p className="text-sm font-medium text-muted-foreground">Historique</p>

        {documents === null && <Loader className="py-4" />}
        {documents !== null && documents.length === 0 && <EmptyState label="Aucun document" />}

        <div className="flex flex-col gap-2">
          {documents?.map((d) => {
            const ttc = totalTTC(d.items, d.vat_rate, d.discount_type, d.discount_value)
            const statusLabel =
              d.kind === 'devis'
                ? DEVIS_STATUS_LABELS[d.status as keyof typeof DEVIS_STATUS_LABELS]
                : FACTURE_STATUS_LABELS[d.status as keyof typeof FACTURE_STATUS_LABELS]
            return (
              <Link key={d.id} to={`/${d.kind === 'devis' ? 'devis' : 'factures'}/${d.id}/modifier`}>
                <Card className="liquid py-3">
                  <CardContent className="flex items-center justify-between gap-2 px-4">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{d.number}</p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(d.issue_date).toLocaleDateString('fr-FR')}
                      </p>
                    </div>
                    <div className="shrink-0 flex items-center gap-2">
                      <span className="font-semibold tabular-nums">{ttc.toFixed(2)} €</span>
                      <Badge variant={documentTone(d.kind, d.status)}>
                        {statusLabel}
                      </Badge>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            )
          })}
        </div>
      </div>
    </Page>
  )
}

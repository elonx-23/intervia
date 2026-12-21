import {
  ArrowDown,
  ArrowUp,
  ChevronUp,
  CirclePlus,
  Copy,
  Download,
  FileCheck2,
  Mail,
  MessageSquare,
  Paperclip,
  PenLine,
  Settings2,
  Share2,
  Trash2,
  User,
} from 'lucide-react'
import * as React from 'react'
import { useNavigate, useParams } from 'react-router-dom'

import { AddressField } from '@/components/AddressField'
import { ClientPicker } from '@/components/ClientPicker'
import { CollapsibleRow } from '@/components/CollapsibleRow'
import { DocumentEditHeader, type DocumentEditTab } from '@/components/DocumentEditHeader'
import { DocumentHistory } from '@/components/DocumentHistory'
import { DocumentPdfViewer } from '@/components/DocumentPdfViewer'
import { ItemLabelField } from '@/components/ItemLabelField'
import { LegalClausesCard } from '@/components/LegalClausesCard'
import { Loader } from '@/components/Loader'
import { PhotoUploader } from '@/components/PhotoUploader'
import { SendFab } from '@/components/SendFab'
import { SignOnDeviceDialog } from '@/components/SignOnDeviceDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { NumberInput } from '@/components/NumberInput'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useAuth } from '@/lib/auth'
import {
  DEVIS_STATUS_LABELS,
  adjustmentKindOf,
  adjustmentLabel,
  convertDevisToFacture,
  deleteDocument,
  discountAmount,
  duplicateDocument,
  getConvertedFacture,
  getDocument,
  itemsTotalHT,
  sendDocumentEmail,
  signedDiscountValue,
  totalTTC,
  updateDocument,
  type AdjustmentKind,
  type DiscountType,
  type DocumentItem,
  type PseDocument,
  editableContent,
  isValidItem,
  pruneItems,
} from '@/lib/documents'
import { documentTone } from '@/lib/tones'
import { InterventionContext } from '@/components/InterventionContext'
import { formatEuro } from '@/lib/utils'
import { sharePdf, usePreparedPdf } from '@/lib/sharePdf'
import { useEditorSwipe } from '@/hooks/useEditorSwipe'
import { useLiveEvents } from '@/hooks/useLiveEvents'

const EDITOR_TABS = ['modifier', 'apercu', 'historique'] as const
import { friendlyError } from '@/lib/errors'

export default function DevisEdit() {
  const { id } = useParams()
  const { session } = useAuth()
  const navigate = useNavigate()

  const [doc, setDoc] = React.useState<PseDocument | null>(null)
  const [tab, setTab] = React.useState<DocumentEditTab>('modifier')
  const preparedPdf = usePreparedPdf(doc)
  // Glisser au milieu : onglet suivant / précédent ; depuis le bord gauche : retour.
  const goBack = React.useCallback(() => navigate(-1), [navigate])
  useEditorSwipe({ tabs: EDITOR_TABS, tab, setTab, onBack: goBack })
  const [items, setItems] = React.useState<DocumentItem[]>([])
  // Un seul article ouvert à la fois — les autres restent repliés (nom +
  // prix) pour ne pas noyer le devis sous trop de champs. Ouvrir un article
  // referme automatiquement celui qui l'était.
  const [expandedItem, setExpandedItem] = React.useState<number | null>(null)
  const [form, setForm] = React.useState({
    clientFirstName: '',
    clientLastName: '',
    phone: '',
    address: '',
    postalCode: '',
    city: '',
    email: '',
    notes: '',
    vatRate: 20,
    issueDate: '',
    validityDate: '',
    discountType: 'amount' as DiscountType,
    discountValue: 0,
  })
  const [photosBefore, setPhotosBefore] = React.useState<string[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [emailSent, setEmailSent] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [signOpen, setSignOpen] = React.useState(false)
  const [clientOpen, setClientOpen] = React.useState(false)
  const [photoOpen, setPhotoOpen] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [adjKind, setAdjKind] = React.useState<AdjustmentKind>('remise')
  const [converting, setConverting] = React.useState(false)
  const [convertedFacture, setConvertedFacture] = React.useState<PseDocument | null>(null)
  const skipAutosave = React.useRef(true)
  const saveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  // Snapshot toujours à jour de ce qui compte pour la suppression à
  // l'abandon (voir plus bas) — un ref, pas du state, pour que le cleanup
  // au démontage lise la toute dernière valeur plutôt qu'une fermeture figée
  // sur le premier rendu.
  const latestRef = React.useRef({ session, doc, form, items })
  React.useEffect(() => {
    latestRef.current = { session, doc, form, items }
  })

  // Si on quitte la fiche sans avoir rien saisi (ni client, ni article) —
  // cas d'un devis créé via "+" puis abandonné — on le supprime plutôt que
  // de laisser un brouillon vide traîner en base indéfiniment.
  React.useEffect(() => {
    return () => {
      const { session, doc, form, items } = latestRef.current
      if (!session || !doc) return
      const isEmpty = !form.clientFirstName.trim() && !form.clientLastName.trim() && !items.some(isValidItem)
      if (isEmpty) {
        deleteDocument(session.sessionId, doc.id).catch(() => {})
      }
    }
  }, [])

  // L'écran facture est téléchargé à l'avance : la transformation l'ouvre sans attente.
  React.useEffect(() => {
    import('@/pages/FactureEdit').catch(() => {})
  }, [])

  const load = React.useCallback(async () => {
    if (!session || !id) return
    skipAutosave.current = true
    try {
      const d = await getDocument(session.sessionId, id)
      setDoc(d)
      setItems(d.items)
      setPhotosBefore(d.photos_before)
      setForm({
        clientFirstName: d.client_first_name,
        clientLastName: d.client_last_name,
        phone: d.phone ?? '',
        address: d.address ?? '',
        postalCode: d.postal_code ?? '',
        city: d.city ?? '',
        email: d.email ?? '',
        notes: d.notes ?? '',
        vatRate: d.vat_rate,
        issueDate: d.issue_date,
        validityDate: d.validity_date ?? '',
        discountType: d.discount_type,
        discountValue: d.discount_value,
      })
      setAdjKind(adjustmentKindOf(d.discount_value))
      getConvertedFacture(session.sessionId, id)
        .then(setConvertedFacture)
        .catch(() => {})
    } catch (e) {
      setError(friendlyError(e, 'Erreur de chargement.'))
    }
  }, [session, id])

  React.useEffect(() => {
    load()
  }, [load])

  // Enregistrement automatique : toute modification (champs, articles,
  // photos) déclenche une sauvegarde après une courte pause, plus besoin de
  // bouton "Enregistrer". La première exécution après un chargement est
  // ignorée pour ne pas re-sauvegarder des données qui viennent d'arriver.
  React.useEffect(() => {
    if (!doc) return
    if (skipAutosave.current) {
      skipAutosave.current = false
      return
    }
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      runSave()
    }, 900)
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, items, photosBefore])

  // Dès qu'on referme un article ou qu'on passe à un autre, ceux restés sans
  // titre ou sans prix disparaissent (ils ne sont de toute façon jamais enregistrés).
  React.useEffect(() => {
    const pruned = pruneItems(items, expandedItem)
    if (pruned.items.length === items.length) return
    setItems(pruned.items)
    if (pruned.index !== expandedItem) setExpandedItem(pruned.index)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedItem])

  // Empêche qu'une sauvegarde automatique déjà "en vol" (déclenchée par le
  // minuteur juste avant qu'on agisse) ne finisse par écraser l'état juste
  // après une action serveur dédiée (signer, transformer en facture…) — on
  // garde la référence à la sauvegarde en cours pour pouvoir l'attendre,
  // pas seulement annuler le minuteur (qui peut déjà s'être déclenché).
  const savePromise = React.useRef<Promise<void> | null>(null)
  const runSave = () => {
    const p = save()
    savePromise.current = p
    p.finally(() => {
      if (savePromise.current === p) savePromise.current = null
    })
    return p
  }
  const flushPendingSave = async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
      await runSave()
    } else if (savePromise.current) {
      await savePromise.current
    }
  }

  // En direct : un autre appareil — ou le client, en signant ou en payant — change
  // ce document pendant qu'il est ouvert ici. Statut, signature, paiement… se
  // mettent à jour sans quitter la page. Si le contenu lui-même a été modifié ailleurs, il est rechargé aussi.
  // Rien n'est touché pendant qu'une sauvegarde est en attente ou en cours : elle
  // rapporte déjà la version à jour, et ce qui est en train d'être tapé reste intact.
  const refreshLive = React.useCallback(() => {
    if (!session || !id || saveTimer.current || savePromise.current) return
    getDocument(session.sessionId, id)
      .then((d) => {
        if (saveTimer.current || savePromise.current) return
        const current = latestRef.current.doc
        if (!current) return
        if (editableContent(d) !== editableContent(current)) load()
        else if (JSON.stringify(d) !== JSON.stringify(current)) setDoc(d) // inchangé : on ne re-rend rien
      })
      .catch(() => {})
  }, [session, id, load])
  useLiveEvents(['documents_changed'], refreshLive)

  if (error && !doc) {
    return (
      <div className="flex-1 px-4 pt-24">
        <p className="text-sm text-destructive">{error}</p>
      </div>
    )
  }
  if (!doc) {
    return (
      <div className="flex-1 px-4 pt-24">
        <Loader className="py-8" />
      </div>
    )
  }

  const addItem = () => {
    setItems((it) => [...it, { label: '', quantity: 1, unitPrice: 0, itemType: 'service' }])
    setExpandedItem(items.length)
  }
  const updateItem = (i: number, patch: Partial<DocumentItem>) =>
    setItems((it) => it.map((item, idx) => (idx === i ? { ...item, ...patch } : item)))
  const removeItem = (i: number) => {
    setItems((it) => it.filter((_, idx) => idx !== i))
    setExpandedItem((cur) => (cur === null ? null : cur === i ? null : cur > i ? cur - 1 : cur))
  }
  const moveItem = (i: number, dir: -1 | 1) => {
    setItems((it) => {
      const j = i + dir
      if (j < 0 || j >= it.length) return it
      const next = [...it]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
    setExpandedItem((cur) => (cur === i ? i + dir : cur === i + dir ? i : cur))
  }

  const ht = itemsTotalHT(items)
  const remise = discountAmount(ht, form.discountType, form.discountValue)
  const adj = adjustmentLabel(remise)
  const ttc = totalTTC(items, form.vatRate, form.discountType, form.discountValue)
  const canSign = doc.status === 'brouillon' || doc.status === 'envoye'
  // Remise ou majoration se choisit AVANT de saisir un montant : le choix est mémorisé à part
  // (le montant seul, à 0, ne saurait pas dire lequel des deux) puis appliqué au signe du montant.
  const adjustmentKind = adjKind
  const setAdjustmentKind = (kind: AdjustmentKind) => {
    setAdjKind(kind)
    setForm((f) => ({ ...f, discountValue: signedDiscountValue(kind, Math.abs(f.discountValue)) }))
  }
  const setAbsDiscountValue = (abs: number) => setForm((f) => ({ ...f, discountValue: signedDiscountValue(adjKind, abs) }))

  const save = async () => {
    if (!session) return
    setBusy(true)
    setError(null)
    try {
      const updated = await updateDocument(session.sessionId, doc.id, {
        interventionId: doc.intervention_id,
        clientFirstName: form.clientFirstName,
        clientLastName: form.clientLastName,
        phone: form.phone,
        address: form.address,
        postalCode: form.postalCode,
        city: form.city,
        email: form.email,
        items,
        vatRate: form.vatRate,
        notes: form.notes,
        issueDate: form.issueDate,
        validityDate: form.validityDate || null,
        discountType: form.discountType,
        discountValue: form.discountValue,
        photosBefore,
      })
      setDoc(updated)
    } catch (e) {
      setError(friendlyError(e, "Erreur lors de l'enregistrement."))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!session) return
    const isAdmin = session.role === 'admin'
    const msg = isAdmin
      ? 'Supprimer ce devis ?'
      : "Demander la suppression de ce devis ? Il restera visible (en attente) jusqu'à confirmation par un admin."
    if (!confirm(msg)) return
    await deleteDocument(session.sessionId, doc.id)
    navigate('/devis', { replace: true })
  }

  const duplicate = async () => {
    if (!session || !confirm('Dupliquer ce devis ?')) return
    const copy = await duplicateDocument(session.sessionId, doc.id)
    navigate(`/devis/${copy.id}/modifier`)
  }

  // Partage du fichier PDF lui-même (préparé à l'avance, voir sharePdf.ts).
  const share = () => sharePdf(preparedPdf, doc)

  const convert = async () => {
    if (!session) return
    setConverting(true)
    setError(null)
    try {
      await flushPendingSave()
      const facture = await convertDevisToFacture(session.sessionId, doc.id)
      // replace: true — la facture remplace le devis dans l'historique au
      // lieu de s'empiler dessus, sinon "retour" ramène sur un devis qui
      // n'existe plus vraiment en tant que tel (converti), et il faut
      // "retour" deux fois pour revenir à l'écran d'avant.
      navigate(`/factures/${facture.id}/modifier`, { replace: true, state: { doc: facture } })
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
      setConverting(false)
    }
  }

  const sendEmail = async () => {
    if (!session) return
    setBusy(true)
    setError(null)
    setEmailSent(false)
    try {
      await sendDocumentEmail(session.sessionId, doc.id)
      setEmailSent(true)
    } catch (e) {
      setError(friendlyError(e, "Erreur d'envoi."))
    } finally {
      setBusy(false)
      // Dans tous les cas, on bascule sur l'historique : l'envoi y apparaît
      // avec son suivi (envoyé, ouvert, cliqué) — ou la raison de l'échec.
      setTab('historique')
    }
  }

  const signLink = `${window.location.origin}/signer/${doc.public_token}`

  const smsLink = () => {
    const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent)
    const body = encodeURIComponent(`Bonjour, voici votre devis ${doc.number} : ${signLink}`)
    return `sms:${form.phone}${isApple ? '&' : '?'}body=${body}`
  }

  return (
    <>
      <DocumentEditHeader
        title={doc.number}
        tab={tab}
        onTabChange={setTab}
        menu={
          <>
            <DropdownMenuItem onClick={duplicate}>
              <Copy className="size-4" /> Dupliquer
            </DropdownMenuItem>
            <DropdownMenuItem onClick={share}>
              <Share2 className="size-4" /> Partager
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={remove}>
              <Trash2 className="size-4" /> Supprimer
            </DropdownMenuItem>
          </>
        }
      />
      <main className="mx-auto w-full flex-1 px-4 pb-8 lg:max-w-4xl lg:px-8 lg:pb-12" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 7.75rem)' }}>
        <div className="flex flex-col gap-4 pb-16">
          {tab === 'modifier' && (
            <>
              {/* Admin : toutes les infos de la fiche d'origine, repliées. */}
              {(session?.role === 'admin' || session?.role === 'secretariat') && doc.intervention_id && <InterventionContext interventionId={doc.intervention_id} />}
              <Card>
                <CardContent className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xl font-bold">{doc.number}</p>
                    <p className="text-sm text-muted-foreground">Informations relatives à l'entreprise</p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-sm text-muted-foreground">{new Date(doc.issue_date).toLocaleDateString('fr-FR')}</span>
                    {doc.status !== 'brouillon' && (
                      <Badge variant={documentTone('devis', doc.status)}>
                        {DEVIS_STATUS_LABELS[doc.status as keyof typeof DEVIS_STATUS_LABELS]}
                      </Badge>
                    )}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent>
                  <CollapsibleRow
                    icon={User}
                    open={clientOpen}
                    onToggle={() => setClientOpen((o) => !o)}
                    label={
                      <>
                        <span className="text-muted-foreground">À</span>{' '}
                        <span className="font-semibold text-foreground">
                          {[form.clientFirstName, form.clientLastName].filter(Boolean).join(' ') || 'Client'}
                        </span>
                      </>
                    }
                  >
                    <ClientPicker
                      onPick={(c) =>
                        setForm((f) => ({
                          ...f,
                          clientFirstName: c.firstName,
                          clientLastName: c.lastName,
                          phone: c.phone ?? '',
                          address: c.address ?? '',
                          postalCode: c.postalCode ?? '',
                          city: c.city ?? '',
                          email: c.email ?? '',
                        }))
                      }
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <div className="flex flex-col gap-2">
                        <Label>Prénom</Label>
                        <Input value={form.clientFirstName} onChange={(e) => setForm((f) => ({ ...f, clientFirstName: e.target.value }))} />
                      </div>
                      <div className="flex flex-col gap-2">
                        <Label>Nom</Label>
                        <Input value={form.clientLastName} onChange={(e) => setForm((f) => ({ ...f, clientLastName: e.target.value }))} />
                      </div>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label>Téléphone</Label>
                      <Input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label>Adresse</Label>
                      <AddressField
                        value={form.address}
                        onChange={(address) => setForm((f) => ({ ...f, address }))}
                        onSelect={({ postcode, city }) => setForm((f) => ({ ...f, postalCode: postcode, city }))}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="flex flex-col gap-2">
                        <Label>Code postal</Label>
                        <Input value={form.postalCode} onChange={(e) => setForm((f) => ({ ...f, postalCode: e.target.value }))} />
                      </div>
                      <div className="flex flex-col gap-2">
                        <Label>Ville</Label>
                        <Input value={form.city} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} />
                      </div>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label>Email</Label>
                      <Input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
                    </div>
                  </CollapsibleRow>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="flex flex-col gap-3">
                  <Label>Articles</Label>
                  {items.map((item, i) =>
                    expandedItem === i ? (
                      <div key={i} className="flex flex-col gap-2 rounded-xl border border-border/70 bg-secondary/40 p-3">
                        <ItemLabelField
                          value={item.label}
                          onLabelChange={(label) => updateItem(i, { label })}
                          onPick={(preset) =>
                            updateItem(i, {
                              label: preset.label,
                              description: preset.description ?? '',
                              unitPrice: preset.unitPrice,
                              itemType: preset.itemType,
                            })
                          }
                        />
                        <div className="flex items-center justify-between gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-8 text-muted-foreground"
                            onClick={() => setExpandedItem(null)}
                            aria-label="Replier l'article"
                          >
                            <ChevronUp className="size-4" />
                          </Button>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              disabled={i === 0}
                              onClick={() => moveItem(i, -1)}
                              aria-label="Monter"
                            >
                              <ArrowUp className="size-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              disabled={i === items.length - 1}
                              onClick={() => moveItem(i, 1)}
                              aria-label="Descendre"
                            >
                              <ArrowDown className="size-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-8 text-destructive"
                              onClick={() => removeItem(i)}
                              aria-label="Supprimer l'article"
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          </div>
                        </div>
                        <Input
                          placeholder="Description (optionnel)"
                          value={item.description ?? ''}
                          onChange={(e) => updateItem(i, { description: e.target.value })}
                          className="text-sm"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <div className="flex flex-col gap-1">
                            <Label className="text-xs text-muted-foreground">Quantité</Label>
                            <NumberInput value={item.quantity} onValueChange={(quantity) => updateItem(i, { quantity })} placeholder="1" />
                          </div>
                          <div className="flex flex-col gap-1">
                            <Label className="text-xs text-muted-foreground">Prix unitaire (€)</Label>
                            <NumberInput value={item.unitPrice} onValueChange={(unitPrice) => updateItem(i, { unitPrice })} />
                          </div>
                        </div>
                      </div>
                    ) : (
                      // Article replié : juste le nom et le prix, pour ne pas
                      // noyer le devis sous les champs de tous les articles à
                      // la fois — un clic le rouvre pour le modifier.
                      <button
                        key={i}
                        type="button"
                        onClick={() => setExpandedItem(i)}
                        className="liquid flex w-full items-center justify-between gap-2 rounded-xl border border-border/70 bg-secondary/40 p-3 text-left"
                      >
                        <span className="min-w-0 truncate text-sm font-medium">{item.label || 'Article sans nom'}</span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{formatEuro(item.quantity * item.unitPrice)}</span>
                      </button>
                    ),
                  )}
                  <button
                    type="button"
                    onClick={addItem}
                    className="liquid flex items-center gap-2 rounded-xl py-2 text-sm font-medium text-primary"
                  >
                    <CirclePlus className="size-5" /> Ajouter un article
                  </button>
                  <div className="flex items-center justify-between border-t border-border/70 pt-3 font-semibold">
                    <span>Sous-total</span>
                    <span>{formatEuro(ht)}</span>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="flex flex-col gap-4">
                  <CollapsibleRow
                    icon={Settings2}
                    open={settingsOpen}
                    onToggle={() => setSettingsOpen((o) => !o)}
                    label={<span className="text-muted-foreground">Réglages</span>}
                  >
                    <div className="grid grid-cols-2 gap-3">
                      <div className="flex min-w-0 flex-col gap-2">
                        <Label>TVA</Label>
                        <Select value={String(form.vatRate)} onValueChange={(v) => setForm((f) => ({ ...f, vatRate: Number(v) }))}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="0">0 %</SelectItem>
                            <SelectItem value="5.5">5,5 %</SelectItem>
                            <SelectItem value="10">10 %</SelectItem>
                            <SelectItem value="20">20 %</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex min-w-0 flex-col gap-2">
                        <Label>Valide jusqu'au</Label>
                        <Input
                          type="date"
                          className="w-full min-w-0"
                          value={form.validityDate}
                          onChange={(e) => setForm((f) => ({ ...f, validityDate: e.target.value }))}
                        />
                      </div>
                      <div className="flex min-w-0 flex-col gap-2">
                        <Label>Date d'émission</Label>
                        <Input
                          type="date"
                          className="w-full min-w-0"
                          value={form.issueDate}
                          onChange={(e) => setForm((f) => ({ ...f, issueDate: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label>Remise / Majoration</Label>
                      <div className="grid grid-cols-2 gap-2">
                        <Select value={adjustmentKind} onValueChange={(v) => setAdjustmentKind(v as AdjustmentKind)}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="remise">Remise</SelectItem>
                            <SelectItem value="majoration">Majoration</SelectItem>
                          </SelectContent>
                        </Select>
                        <Select
                          value={form.discountType}
                          onValueChange={(v) => setForm((f) => ({ ...f, discountType: v as DiscountType }))}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="amount">€</SelectItem>
                            <SelectItem value="percent">%</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <NumberInput
                        placeholder="Montant"
                        value={Math.abs(form.discountValue)}
                        onValueChange={(v) => setAbsDiscountValue(Math.abs(v))}
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <Label>Notes</Label>
                      <Textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
                    </div>
                  </CollapsibleRow>

                  <div className="flex flex-col gap-2 border-t border-border/70 pt-3 text-sm">
                    <div className="flex items-center justify-between">
                      <span>{remise !== 0 ? adj.label : adjKind === 'majoration' ? 'Majoration' : 'Remise'}</span>
                      <span>{remise !== 0 ? `${adj.sign}${adj.amount.toFixed(2)}` : '0,00'} €</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Taxe ({form.vatRate}%)</span>
                      <span>{formatEuro(ttc - (ht - remise))}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between border-t border-border/70 pt-3">
                      <span className="text-base font-semibold">Total</span>
                      <span className="text-2xl font-bold text-primary tabular-nums">{formatEuro(ttc)}</span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {canSign && (
                <Button variant="outline" size="lg" onClick={() => setSignOpen(true)}>
                  <PenLine className="size-4" /> Faire signer sur place
                </Button>
              )}

              <Card>
                <CardContent>
                  <CollapsibleRow
                    icon={Paperclip}
                    open={photoOpen}
                    onToggle={() => setPhotoOpen((o) => !o)}
                    label={<span className="text-muted-foreground">Ajouter une photo</span>}
                  >
                    <PhotoUploader folder="devis-avant" photos={photosBefore} onChange={setPhotosBefore} />
                  </CollapsibleRow>
                </CardContent>
              </Card>

              <LegalClausesCard />

              {error && <p className="text-sm text-destructive">{error}</p>}
              {emailSent && <p className="text-sm text-success">Email envoyé.</p>}

              {doc.status === 'signe' && (
                <div className="flex flex-col gap-1">
                  <Button size="lg" onClick={convert} disabled={converting || items.length === 0}>
                    <FileCheck2 className="size-4" /> {converting ? 'Conversion…' : 'Transformer en facture'}
                  </Button>
                  {items.length === 0 && (
                    <p className="text-center text-xs text-muted-foreground">
                      Ajoute au moins un article pour transformer ce devis en facture.
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'apercu' && (
            <div className="flex flex-col gap-3">
              <Button
                variant="outline"
                onClick={async () => {
                  const { downloadDocumentPdf } = await import('@/lib/pdf')
                  downloadDocumentPdf(doc)
                }}
              >
                <Download className="size-4" /> Télécharger le PDF
              </Button>
              <DocumentPdfViewer doc={doc} />
            </div>
          )}

          {tab === 'historique' && <DocumentHistory doc={doc} convertedFacture={convertedFacture} />}
        </div>
      </main>

      {tab === 'modifier' && (
        <SendFab
          disabled={busy}
          actions={[
            {
              key: 'email',
              label: form.email ? 'Envoyer par email' : 'Ajoute un email',
              icon: Mail,
              disabled: busy || !form.email,
              onClick: sendEmail,
            },
            {
              key: 'sms',
              label: form.phone ? 'Envoyer par SMS' : 'Ajoute un téléphone',
              icon: MessageSquare,
              disabled: !form.phone,
              href: form.phone ? smsLink() : undefined,
              onClick: () => {},
            },
          ]}
        />
      )}

      <SignOnDeviceDialog document={doc} open={signOpen} onOpenChange={setSignOpen} onSigned={setDoc} />
    </>
  )
}

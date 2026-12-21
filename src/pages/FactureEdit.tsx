import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BellRing,
  ChevronUp,
  CirclePlus,
  Copy,
  CreditCard,
  Download,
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
import { useLocation, useNavigate, useParams } from 'react-router-dom'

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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { NumberInput } from '@/components/NumberInput'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useAccess, useAuth } from '@/lib/auth'
import {
  FACTURE_STATUS_LABELS,
  adjustmentKindOf,
  adjustmentLabel,
  deleteDocument,
  discountAmount,
  duplicateDocument,
  editableContent,
  getDocument,
  itemsTotalHT,
  markFacturePaid,
  markFactureUnpaid,
  relanceDocument,
  sendDocumentEmail,
  signedDiscountValue,
  totalTTC,
  updateDocument,
  type AdjustmentKind,
  type DiscountType,
  type DocumentItem,
  type PseDocument,
  isValidItem,
  pruneItems,
} from '@/lib/documents'
import { friendlyError } from '@/lib/errors'
import { documentTone } from '@/lib/tones'
import { InterventionContext } from '@/components/InterventionContext'
import { sharePdf, usePreparedPdf } from '@/lib/sharePdf'
import { useEditorSwipe } from '@/hooks/useEditorSwipe'
import { useLiveEvents } from '@/hooks/useLiveEvents'

const EDITOR_TABS = ['modifier', 'apercu', 'historique'] as const
import { formatEuro, isoLocalDate } from '@/lib/utils'

export default function FactureEdit() {
  const { id } = useParams()
  const { session } = useAuth()
  const access = useAccess()
  // Un compte secrétariat ne marque pas une facture payée à la main sans l'autorisation de l'administrateur.
  const canMarkPaid = !access.isSecretary || access.can('mark_paid')
  const navigate = useNavigate()
  // Facture tout juste créée depuis un devis : le serveur l'a déjà renvoyée
  // complète avec la transformation — affichée sans second échange réseau.
  const location = useLocation()
  const handedDoc = React.useRef((location.state as { doc?: PseDocument } | null)?.doc ?? null)

  const [doc, setDoc] = React.useState<PseDocument | null>(null)
  const [tab, setTab] = React.useState<DocumentEditTab>('modifier')
  const preparedPdf = usePreparedPdf(doc)
  // Glisser au milieu : onglet suivant / précédent ; depuis le bord gauche : retour.
  const goBack = React.useCallback(() => navigate(-1), [navigate])
  useEditorSwipe({ tabs: EDITOR_TABS, tab, setTab, onBack: goBack })
  const [items, setItems] = React.useState<DocumentItem[]>([])
  // Un seul article ouvert à la fois — les autres restent repliés (nom +
  // prix) pour ne pas noyer la facture sous trop de champs. Ouvrir un
  // article referme automatiquement celui qui l'était.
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
    dueDate: '',
    discountType: 'amount' as DiscountType,
    discountValue: 0,
  })
  const [photosAfter, setPhotosAfter] = React.useState<string[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [emailSent, setEmailSent] = React.useState(false)
  const [relanceSent, setRelanceSent] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [signOpen, setSignOpen] = React.useState(false)
  const [clientOpen, setClientOpen] = React.useState(false)
  const [photoOpen, setPhotoOpen] = React.useState(false)
  const [payOpen, setPayOpen] = React.useState(false)
  const [paidAtDate, setPaidAtDate] = React.useState(() => isoLocalDate(new Date()))
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [adjKind, setAdjKind] = React.useState<AdjustmentKind>('remise')
  const [paymentMethod, setPaymentMethod] = React.useState('Carte bancaire')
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
  // cas d'une facture créée via "+" puis abandonnée — on la supprime plutôt
  // que de laisser un brouillon vide traîner en base indéfiniment.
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

  const load = React.useCallback(async () => {
    if (!session || !id) return
    skipAutosave.current = true
    try {
      const handed = handedDoc.current
      handedDoc.current = null
      const d = handed?.id === id ? handed : await getDocument(session.sessionId, id)
      setDoc(d)
      setItems(d.items)
      setPhotosAfter(d.photos_after)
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
        dueDate: d.due_date ?? '',
        discountType: d.discount_type,
        discountValue: d.discount_value,
      })
      setAdjKind(adjustmentKindOf(d.discount_value))
    } catch (e) {
      setError(friendlyError(e, 'Erreur de chargement.'))
    }
  }, [session, id])

  React.useEffect(() => {
    load()
  }, [load])

  // Enregistrement automatique, comme sur la fiche devis — plus de bouton
  // "Enregistrer" à appuyer manuellement.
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
  }, [form, items, photosAfter])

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
  // après une action serveur dédiée (payer, signer, relancer…) — on garde
  // la référence à la sauvegarde en cours pour pouvoir l'attendre, pas
  // seulement annuler le minuteur (qui peut déjà s'être déclenché).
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
  // mettent à jour sans quitter la page. Un paiement enregistré ailleurs fait passer la facture « Payée » ici aussi.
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
  // Remise ou majoration se choisit AVANT de saisir un montant : le choix est mémorisé à part
  // (le montant seul, à 0, ne saurait pas dire lequel des deux) puis appliqué au signe du montant.
  const adjustmentKind = adjKind
  const setAdjustmentKind = (kind: AdjustmentKind) => {
    setAdjKind(kind)
    setForm((f) => ({ ...f, discountValue: signedDiscountValue(kind, Math.abs(f.discountValue)) }))
  }
  const setAbsDiscountValue = (abs: number) => setForm((f) => ({ ...f, discountValue: signedDiscountValue(adjKind, abs) }))
  const soldeDu = doc.status === 'payee' ? 0 : ttc
  const isOverdue = doc.status !== 'payee' && !!doc.due_date && doc.due_date < isoLocalDate(new Date())

  // Une facture payée reste modifiable — mais on ne la repasse
  // automatiquement à "non payée" que si le MONTANT a réellement changé
  // (articles, TVA, remise/majoration). Éditer les notes, le téléphone ou
  // l'adresse d'une facture payée n'a aucune raison de la démarquer comme
  // payée — ça arrivait à chaque sauvegarde automatique, même sans aucun
  // changement de prix, ce qui donnait l'impression que "payée" ne
  // s'enregistrait jamais.
  const financialsChanged = () =>
    JSON.stringify(items) !== JSON.stringify(doc.items) ||
    form.vatRate !== doc.vat_rate ||
    form.discountType !== doc.discount_type ||
    form.discountValue !== doc.discount_value

  const save = async () => {
    if (!session) return
    setBusy(true)
    setError(null)
    try {
      let updated = await updateDocument(session.sessionId, doc.id, {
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
        validityDate: doc.validity_date,
        dueDate: form.dueDate || null,
        discountType: form.discountType,
        discountValue: form.discountValue,
        photosBefore: doc.photos_before,
        photosAfter,
      })
      if (doc.status === 'payee' && financialsChanged()) {
        updated = await markFactureUnpaid(session.sessionId, doc.id)
      }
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
      ? 'Supprimer cette facture ?'
      : "Demander la suppression de cette facture ? Elle restera visible (en attente) jusqu'à confirmation par un admin."
    if (!confirm(msg)) return
    await deleteDocument(session.sessionId, doc.id)
    navigate('/factures', { replace: true })
  }

  const duplicate = async () => {
    if (!session || !confirm('Dupliquer cette facture ?')) return
    const copy = await duplicateDocument(session.sessionId, doc.id)
    navigate(`/factures/${copy.id}/modifier`)
  }

  // Partage du fichier PDF lui-même (préparé à l'avance, voir sharePdf.ts).
  const share = () => sharePdf(preparedPdf, doc)

  const confirmPaid = async () => {
    if (!session) return
    setBusy(true)
    try {
      await flushPendingSave()
      const updated = await markFacturePaid(session.sessionId, doc.id, paymentMethod, paidAtDate)
      setDoc(updated)
      setPayOpen(false)
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
    } finally {
      setBusy(false)
    }
  }

  const unmarkPaid = async () => {
    if (!session) return
    setBusy(true)
    setError(null)
    try {
      await flushPendingSave()
      const updated = await markFactureUnpaid(session.sessionId, doc.id)
      setDoc(updated)
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
    } finally {
      setBusy(false)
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

  const relancer = async () => {
    if (!session) return
    setBusy(true)
    setError(null)
    setRelanceSent(false)
    try {
      await flushPendingSave()
      const updated = await relanceDocument(session.sessionId, doc.id)
      setDoc(updated)
      setRelanceSent(true)
    } catch (e) {
      setError(friendlyError(e, 'Erreur.'))
    } finally {
      setBusy(false)
    }
  }

  const viewLink = `${window.location.origin}/facture/${doc.public_token}`

  const smsLink = () => {
    const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent)
    const body = encodeURIComponent(`Bonjour, voici votre facture ${doc.number} : ${viewLink}`)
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
            {doc.status === 'emise' && (
              <DropdownMenuItem onClick={relancer} disabled={busy || !doc.email}>
                <BellRing className="size-4" /> Relancer le client
                {doc.relance_count > 0 && ` (${doc.relance_count})`}
              </DropdownMenuItem>
            )}
            {doc.status === 'payee' && (
              <DropdownMenuItem onClick={unmarkPaid} disabled={busy}>
                <CreditCard className="size-4" /> Marquer comme non payée
              </DropdownMenuItem>
            )}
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
                    <div className="flex flex-wrap justify-end gap-1">
                      <Badge variant={documentTone('facture', doc.status)}>
                        {FACTURE_STATUS_LABELS[doc.status as keyof typeof FACTURE_STATUS_LABELS]}
                      </Badge>
                      {doc.signature_data && <Badge variant="success">Signée</Badge>}
                      {isOverdue && (
                        <Badge variant="destructive" className="gap-1">
                          <AlertTriangle className="size-3" />
                          En retard
                        </Badge>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>

              {doc.status === 'payee' && (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-success/10 px-4 py-3 text-sm text-success">
                  <span>Facture payée en totalité</span>
                  <Button variant="link" size="sm" className="h-auto p-0 text-success" onClick={unmarkPaid} disabled={busy}>
                    Marquer comme non payée
                  </Button>
                </div>
              )}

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
                        <Label>Échéance</Label>
                        <Input
                          type="date"
                          className="w-full min-w-0"
                          value={form.dueDate}
                          onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))}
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
                    <div className="flex items-center justify-between font-semibold">
                      <span>Total</span>
                      <span>{formatEuro(ttc)}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between border-t border-border/70 pt-3">
                      <span className="text-base font-semibold">Solde dû</span>
                      <span className={`text-2xl font-bold tabular-nums ${soldeDu > 0 ? 'text-primary' : 'text-success'}`}>
                        {formatEuro(soldeDu)}
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {error && <p className="text-sm text-destructive">{error}</p>}
              {emailSent && <p className="text-sm text-success">Email envoyé.</p>}
              {relanceSent && <p className="text-sm text-success">Relance envoyée.</p>}

              {!doc.signature_data && (
                <Button variant="outline" size="lg" onClick={() => setSignOpen(true)}>
                  <PenLine className="size-4" /> Faire signer sur place
                </Button>
              )}

              {doc.status === 'emise' && canMarkPaid && (
                <Button
                  variant="outline"
                  size="lg"
                  onClick={() => {
                    setPaidAtDate(isoLocalDate(new Date()))
                    setPayOpen(true)
                  }}
                >
                  <CreditCard className="size-4" /> Marquer comme payée manuellement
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
                    <PhotoUploader folder="factures-apres" photos={photosAfter} onChange={setPhotosAfter} />
                  </CollapsibleRow>
                </CardContent>
              </Card>

              <LegalClausesCard />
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

          {tab === 'historique' && <DocumentHistory doc={doc} />}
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

      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Marquer la facture comme payée</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label>Moyen de paiement</Label>
            <Select value={paymentMethod} onValueChange={setPaymentMethod}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Espèces">Espèces</SelectItem>
                <SelectItem value="Carte bancaire">Carte bancaire</SelectItem>
                <SelectItem value="Virement">Virement</SelectItem>
                <SelectItem value="Chèque">Chèque</SelectItem>
                <SelectItem value="Autre">Autre</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <Label>Date d'encaissement</Label>
            <Input type="date" value={paidAtDate} onChange={(e) => setPaidAtDate(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)}>
              Annuler
            </Button>
            <Button onClick={confirmPaid} disabled={busy}>
              Confirmer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

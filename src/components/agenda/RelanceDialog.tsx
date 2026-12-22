import { CheckCircle2, Copy, Mail, MessageSquareText } from 'lucide-react'
import * as React from 'react'

import { Loader } from '@/components/Loader'
import { Button } from '@/components/ui/button'
import { CenteredDialogContent, Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { WhatsAppIcon } from '@/components/WhatsAppIcon'
import { getRelanceDraft, relanceText, sendRelance, type AgendaEvent, type RelanceDraft } from '@/lib/agenda'
import { useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import { whatsappLink } from '@/lib/whatsapp'

const digits = (s: string) => s.replace(/[\s.()-]/g, '')
const phoneOk = (s: string) => /^(\+|00)?\d{9,15}$/.test(digits(s))
const emailOk = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim())
// Un téléphone : le SMS s'ouvre dans l'application de messages ; sur un ordinateur il n'y en a pas.
const onPhone = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)

// Message de confirmation d'un rendez-vous au client : date, technicien, adresse, et la demande de confirmer l'heure
// et l'adresse. Le texte est proposé, modifiable, puis part sur le WhatsApp de l'entreprise, par SMS ou par e-mail.
export function RelanceDialog({
  eventId,
  onOpenChange,
  onDone,
}: {
  eventId: string | null
  onOpenChange: (open: boolean) => void
  onDone?: (event: AgendaEvent) => void
}) {
  const { session } = useAuth()
  const sessionId = session?.sessionId
  const [draft, setDraft] = React.useState<RelanceDraft | null>(null)
  const [message, setMessage] = React.useState('')
  const [phone, setPhone] = React.useState('')
  const [email, setEmail] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)

  // Le brouillon est demandé à chaque ouverture : il reprend la date, l'adresse et le technicien du moment.
  React.useEffect(() => {
    if (!eventId || !sessionId) return
    setDraft(null)
    setError(null)
    setDone(null)
    setCopied(false)
    let cancelled = false
    getRelanceDraft(sessionId, eventId)
      .then((d) => {
        if (cancelled) return
        setDraft(d)
        setMessage(d.message)
        setPhone(d.phone)
        setEmail(d.email)
      })
      .catch((e) => !cancelled && setError(friendlyError(e, 'Impossible de préparer le message.')))
    return () => {
      cancelled = true
    }
  }, [eventId, sessionId])

  const finish = (event: AgendaEvent, text: string) => {
    setDone(text)
    onDone?.(event)
  }

  // WhatsApp de l'entreprise, ou e-mail : le serveur envoie.
  const sendFromServer = async (channel: 'whatsapp' | 'email') => {
    if (!eventId || !sessionId) return
    setBusy(true)
    setError(null)
    try {
      const event = await sendRelance(sessionId, eventId, { channel, message, phone, email })
      finish(event, channel === 'whatsapp' ? `Message envoyé sur WhatsApp au ${phone.trim()}.` : `E-mail envoyé à ${email.trim()}.`)
    } catch (e) {
      setError(friendlyError(e, 'Impossible d’envoyer le message.'))
    } finally {
      setBusy(false)
    }
  }

  // WhatsApp ou SMS ouverts sur l'appareil : il ne reste qu'à appuyer sur Envoyer ; on garde la trace de la relance.
  const sendFromDevice = async (via: 'whatsapp_lien' | 'sms') => {
    if (!eventId || !sessionId) return
    if (via === 'whatsapp_lien') window.open(whatsappLink(digits(phone), message), '_blank', 'noopener')
    else window.location.href = `sms:${digits(phone)}?&body=${encodeURIComponent(message)}`
    setError(null)
    try {
      const event = await sendRelance(sessionId, eventId, { channel: 'manuel', message, phone, via })
      finish(event, 'Relance enregistrée. Il ne reste qu’à appuyer sur Envoyer dans l’application qui s’est ouverte.')
    } catch (e) {
      setError(friendlyError(e, 'Impossible d’enregistrer la relance.'))
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      setError('Copie impossible : sélectionne le texte et copie-le.')
    }
  }

  const canPhone = phoneOk(phone)
  const canMail = emailOk(email) && !draft?.mailIssue

  return (
    <Dialog open={eventId !== null} onOpenChange={onOpenChange}>
      <CenteredDialogContent className="max-h-[92dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Relancer le client</DialogTitle>
          <DialogDescription>Message de confirmation du rendez-vous : l’heure, le technicien et l’adresse. Modifie-le si besoin avant de l’envoyer.</DialogDescription>
        </DialogHeader>

        {!draft && !error && <Loader className="py-10" />}
        {!draft && error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {draft?.problem && <p className="rounded-xl bg-secondary/60 px-3 py-3 text-sm text-muted-foreground">{draft.problem}</p>}

        {draft && !draft.problem && done && (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-tone-green-soft text-tone-green-ink">
              <CheckCircle2 className="size-6" />
            </span>
            <p className="text-sm font-medium">{done}</p>
            <Button onClick={() => onOpenChange(false)}>Fermer</Button>
          </div>
        )}

        {draft && !draft.problem && !done && (
          <div className="flex flex-col gap-4">
            {draft.last && (
              <p className="rounded-xl bg-tone-amber-soft px-3 py-2 text-xs text-tone-amber-ink">
                Déjà relancé : {relanceText({ clientRelanceAt: draft.last.at, clientRelanceVia: draft.last.via })}
                {draft.last.by && ` par ${draft.last.by}`}
                {draft.last.count > 1 && ` (${draft.last.count} fois)`}.
              </p>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rl-message">Message</Label>
              <Textarea id="rl-message" value={message} onChange={(e) => setMessage(e.target.value)} rows={7} maxLength={1500} />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="rl-phone">Téléphone du client</Label>
                <Input id="rl-phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="06 12 34 56 78" maxLength={40} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="rl-email">E-mail du client</Label>
                <Input id="rl-email" type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="client@exemple.fr" maxLength={120} />
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <div className="flex flex-col gap-2">
              {draft.whatsapp ? (
                <Button onClick={() => sendFromServer('whatsapp')} disabled={busy || !canPhone || !message.trim()}>
                  <WhatsAppIcon className="size-4" /> {busy ? 'Envoi…' : 'Envoyer sur WhatsApp'}
                </Button>
              ) : (
                <Button onClick={() => sendFromDevice('whatsapp_lien')} disabled={busy || !canPhone || !message.trim()}>
                  <WhatsAppIcon className="size-4" /> Ouvrir WhatsApp
                </Button>
              )}
              <div className="grid grid-cols-2 gap-2">
                {onPhone ? (
                  <Button variant="outline" onClick={() => sendFromDevice('sms')} disabled={busy || !canPhone || !message.trim()}>
                    <MessageSquareText className="size-4" /> SMS
                  </Button>
                ) : (
                  <Button variant="outline" onClick={copy} disabled={!message.trim()}>
                    <Copy className="size-4" /> {copied ? 'Copié' : 'Copier'}
                  </Button>
                )}
                <Button variant="outline" onClick={() => sendFromServer('email')} disabled={busy || !canMail || !message.trim()}>
                  <Mail className="size-4" /> E-mail
                </Button>
              </div>
              {onPhone && (
                <Button variant="ghost" size="sm" onClick={copy} disabled={!message.trim()}>
                  <Copy className="size-4" /> {copied ? 'Copié' : 'Copier le message'}
                </Button>
              )}
              <p className="text-xs text-muted-foreground">
                {draft.whatsapp ? 'Le message part tout de suite du WhatsApp relié à l’application : le client te répond dessus. ' : 'WhatsApp s’ouvre avec le message prêt : appuie sur Envoyer. '}
                {draft.mailIssue ? `E-mail : ${draft.mailIssue}` : 'Par e-mail, le client peut confirmer en un clic.'}
              </p>
            </div>
          </div>
        )}
      </CenteredDialogContent>
    </Dialog>
  )
}

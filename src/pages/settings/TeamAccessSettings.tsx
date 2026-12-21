import { Eye, EyeOff, KeyRound, LogOut, Plus, Power, ShieldCheck, UserRound } from 'lucide-react'
import * as React from 'react'

import { Loader } from '@/components/Loader'
import { Page } from '@/components/layout/Page'
import { TechnicianAccessDialog, untilText } from '@/components/settings/TechnicianAccess'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useAuth } from '@/lib/auth'
import { friendlyError } from '@/lib/errors'
import { createStaff, disconnectStaff, getStaff, setStaffPassword, updateStaff, type StaffMember, type StaffOverview } from '@/lib/staff'
import { cn } from '@/lib/utils'

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Jamais connecté'

// Même règle que le serveur : 6 caractères, une majuscule, un caractère spécial.
const passwordProblem = (p: string) =>
  p.length < 6 ? '6 caractères minimum' : !/[A-Z]/.test(p) ? 'Une majuscule au moins' : !/[^A-Za-z0-9]/.test(p) ? 'Un caractère spécial au moins (@, &, …)' : null

const LEVELS = [
  {
    name: 'Administrateur',
    who: 'Toi',
    can: 'Tout : réglages, paiements, comptes, statistiques, journal. Seul à valider les suppressions et les paiements à la main.',
  },
  {
    name: 'Secrétariat',
    who: 'Tes assistantes',
    can: 'Devis, factures, appels et distribution des fiches — dans les limites réglées ci-dessous. Tout est tracé dans le journal.',
  },
  {
    name: 'Technicien',
    who: 'Tes techniciens',
    can: 'Leurs fiches, leurs devis et leurs factures, plus les options que tu leur actives. Secrétariat possible pour un temps.',
  },
]

function PasswordField({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  const [shown, setShown] = React.useState(false)
  return (
    <div className="relative">
      <Input id={id} type={shown ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" className="pr-11" />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-label={shown ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground"
      >
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  )
}

function NewAccount({ onCreated }: { onCreated: () => void }) {
  const { session } = useAuth()
  const [open, setOpen] = React.useState(false)
  const [form, setForm] = React.useState({ firstName: '', lastName: '', email: '', password: '' })
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const problem = form.password ? passwordProblem(form.password) : null
  const ready = form.firstName.trim() && form.lastName.trim() && /^\S+@\S+\.\S{2,}$/.test(form.email.trim()) && form.password && !problem

  const submit = async () => {
    if (!session || !ready) return
    setBusy(true)
    setError(null)
    try {
      await createStaff(session.sessionId, form)
      setForm({ firstName: '', lastName: '', email: '', password: '' })
      setOpen(false)
      onCreated()
    } catch (e) {
      setError(friendlyError(e, 'Création impossible.'))
    } finally {
      setBusy(false)
    }
  }

  if (!open)
    return (
      <Button onClick={() => setOpen(true)} className="lg:w-fit">
        <Plus className="size-4" /> Ajouter un compte secrétariat
      </Button>
    )
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm font-semibold">Nouveau compte secrétariat</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sf">Prénom</Label>
            <Input id="sf" value={form.firstName} onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sl">Nom</Label>
            <Input id="sl" value={form.lastName} onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="se">Adresse e-mail (sert à se connecter)</Label>
            <Input id="se" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} autoComplete="off" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sp">Mot de passe provisoire</Label>
            <PasswordField id="sp" value={form.password} onChange={(v) => setForm((f) => ({ ...f, password: v }))} />
            {problem && <p className="text-xs text-destructive">{problem}</p>}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Elle démarre avec les autorisations prudentes (devis, factures, appels, fiches, distribution ; pas de paiement à la main, pas de chiffres). Tu pourras les ajuster juste après.
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-2">
          <Button onClick={submit} disabled={!ready || busy}>
            {busy ? 'Création…' : 'Créer le compte'}
          </Button>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Annuler
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function Member({ member, overview, onChanged }: { member: StaffMember; overview: StaffOverview; onChanged: () => void }) {
  const { session } = useAuth()
  const [m, setM] = React.useState(member)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [pwOpen, setPwOpen] = React.useState(false)
  const [pw, setPw] = React.useState('')
  const [notice, setNotice] = React.useState<string | null>(null)
  const [discount, setDiscount] = React.useState(String(member.maxDiscount))
  React.useEffect(() => {
    setM(member)
    setDiscount(String(member.maxDiscount))
  }, [member])

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      await fn()
    } catch (e) {
      setError(friendlyError(e, 'Action impossible.'))
      setM(member)
    } finally {
      setBusy(null)
    }
  }

  const toggle = (key: string, value: boolean) =>
    run(`perm-${key}`, async () => {
      if (!session) return
      setM((cur) => ({ ...cur, permissions: { ...cur.permissions, [key]: value } }))
      setM(await updateStaff(session.sessionId, m.id, { permissions: { [key]: value } }))
      onChanged()
    })

  const saveDiscount = () =>
    run('discount', async () => {
      if (!session) return
      const v = Number(discount.replace(',', '.'))
      if (!Number.isFinite(v) || v < 0 || v > 100) throw new Error('Plafond entre 0 et 100 %.')
      setM(await updateStaff(session.sessionId, m.id, { permissions: { max_discount: v } }))
      onChanged()
    })

  return (
    <Card className={cn(!m.active && 'opacity-70')}>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <UserRound className="size-5" />
            </span>
            <div className="min-w-0">
              <p className="truncate font-semibold">
                {m.firstName} {m.lastName}
              </p>
              <p className="truncate text-xs text-muted-foreground">{m.email}</p>
              <p className="text-xs text-muted-foreground">Dernière connexion : {when(m.lastLoginAt)}</p>
            </div>
          </div>
          <Badge variant={m.active ? 'green' : 'slate'}>{m.active ? 'Actif' : 'Désactivé'}</Badge>
        </div>

        <div className="flex flex-col gap-3">
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Ce que ce compte peut faire</p>
          {overview.catalog.map((p) => (
            <div key={p.key} className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">{p.label}</p>
                <p className="text-xs text-muted-foreground">{p.hint}</p>
              </div>
              <Switch checked={Boolean(m.permissions[p.key])} onCheckedChange={(v) => toggle(p.key, v)} disabled={busy !== null || !m.active} />
            </div>
          ))}
          <div className="flex flex-wrap items-end gap-2 rounded-xl bg-secondary/50 p-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Label htmlFor={`d-${m.id}`} className="text-sm">
                Plafond de remise / majoration
              </Label>
              <p className="text-xs text-muted-foreground">En % du montant HT. Au-delà, il faut passer par toi.</p>
            </div>
            <div className="flex items-center gap-2">
              <Input id={`d-${m.id}`} inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} className="w-20 text-right" />
              <span className="text-sm text-muted-foreground">%</span>
              <Button variant="outline" size="sm" onClick={saveDiscount} disabled={busy !== null || String(m.maxDiscount) === discount.replace(',', '.')}>
                Enregistrer
              </Button>
            </div>
          </div>
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}
        {notice && <p className="text-sm text-success">{notice}</p>}

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setPwOpen((o) => !o)}>
            <KeyRound className="size-4" /> Nouveau mot de passe
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy !== null}
            onClick={() =>
              run('disconnect', async () => {
                if (!session) return
                const r = await disconnectStaff(session.sessionId, m.id)
                setNotice(r.disconnected > 0 ? `Déconnectée de ${r.disconnected} appareil${r.disconnected > 1 ? 's' : ''}.` : 'Aucune connexion en cours.')
              })
            }
          >
            <LogOut className="size-4" /> Déconnecter partout
          </Button>
          <Button
            variant="outline"
            size="sm"
            className={m.active ? 'text-destructive' : ''}
            disabled={busy !== null}
            onClick={() =>
              run('active', async () => {
                if (!session) return
                if (m.active && !confirm(`Désactiver le compte de ${m.firstName} ? Elle sera déconnectée tout de suite.`)) return
                setM(await updateStaff(session.sessionId, m.id, { active: !m.active }))
                onChanged()
              })
            }
          >
            <Power className="size-4" /> {m.active ? 'Désactiver' : 'Réactiver'}
          </Button>
        </div>

        {pwOpen && (
          <div className="flex flex-col gap-2 rounded-xl border border-border p-3">
            <Label htmlFor={`pw-${m.id}`}>Nouveau mot de passe (elle sera déconnectée de ses appareils)</Label>
            <PasswordField id={`pw-${m.id}`} value={pw} onChange={setPw} />
            {pw && passwordProblem(pw) && <p className="text-xs text-destructive">{passwordProblem(pw)}</p>}
            <div>
              <Button
                size="sm"
                disabled={!pw || Boolean(passwordProblem(pw)) || busy !== null}
                onClick={() =>
                  run('password', async () => {
                    if (!session) return
                    await setStaffPassword(session.sessionId, m.id, pw)
                    setPw('')
                    setPwOpen(false)
                    setNotice('Mot de passe changé.')
                  })
                }
              >
                Changer le mot de passe
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function Technicians({ overview, onChanged }: { overview: StaffOverview; onChanged: () => void }) {
  const [openId, setOpenId] = React.useState<string | null>(null)
  const open = overview.technicians.find((t) => t.technicienId === openId)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">Techniciens</h2>
      {overview.technicians.length === 0 && <p className="text-sm text-muted-foreground">Aucun technicien avec un compte pour l’instant.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {overview.technicians.map((t) => (
          <Card key={t.userId} className={cn('py-4', !t.active && 'opacity-70')}>
            <CardContent className="flex h-full flex-col gap-3 px-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">
                    {t.firstName} {t.lastName}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{t.email}</p>
                </div>
                <Badge variant={t.secretariat ? 'violet' : t.active ? 'green' : 'slate'}>{t.secretariat ? 'Secrétariat' : t.active ? 'Technicien' : 'En veille'}</Badge>
              </div>
              {t.secretariat && <p className="text-xs text-primary">Au secrétariat {untilText(t.secretariat.until)}.</p>}
              <div className="flex flex-1 flex-wrap content-start gap-1">
                {overview.technicianCatalog
                  .filter((p) => t.options[p.key])
                  .map((p) => (
                    <span key={p.key} className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
                      {p.label}
                    </span>
                  ))}
              </div>
              <Button variant="outline" size="sm" onClick={() => setOpenId(t.technicienId)}>
                <KeyRound className="size-4" /> Gérer ses accès
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
      <TechnicianAccessDialog
        technicienId={openId}
        name={open ? `${open.firstName} ${open.lastName}` : ''}
        open={openId !== null}
        onOpenChange={(o) => !o && setOpenId(null)}
        onChanged={onChanged}
      />
    </section>
  )
}

// Réglages → Équipe & accès : les niveaux d'accès, les techniciens, les comptes secrétariat et leurs autorisations.
export default function TeamAccessSettings() {
  const { session } = useAuth()
  const [data, setData] = React.useState<StaffOverview | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const load = React.useCallback(() => {
    if (!session) return
    getStaff(session.sessionId)
      .then(setData)
      .catch((e) => setError(friendlyError(e, 'Erreur de chargement.')))
  }, [session])
  React.useEffect(() => {
    load()
  }, [load])

  return (
    <Page title="Équipe & accès">
      <div className="flex flex-col gap-5">
        <div className="grid gap-3 lg:grid-cols-3">
          {LEVELS.map((l, i) => (
            <Card key={l.name} className="py-4">
              <CardContent className="flex flex-col gap-1 px-4">
                <div className="flex items-center gap-2">
                  <span className="flex size-6 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">{i + 1}</span>
                  <p className="text-sm font-semibold">{l.name}</p>
                  <span className="text-xs text-muted-foreground">· {l.who}</span>
                </div>
                <p className="text-xs text-muted-foreground">{l.can}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="flex items-start gap-3 rounded-2xl bg-primary/5 p-4 text-sm">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
          <div className="flex flex-col gap-1">
            <p className="font-medium">Ce qui protège ton argent et tes interventions</p>
            <ul className="list-disc pl-4 text-muted-foreground">
              <li>Aucune suppression directe : le secrétariat <em>demande</em>, toi seul confirmes.</li>
              <li>Le secrétariat ne change plus les montants d’un devis ou d’une facture déjà envoyé sans ton accord.</li>
              <li>Le secrétariat ne marque pas un paiement à la main (espèces, chèque) sans ton accord ; un paiement PayPal se marque tout seul.</li>
              <li>Un technicien peut ces deux choses tant que tu ne les retires pas dans ses accès.</li>
              <li>Chaque action sensible — remise, réattribution d’une fiche, écoute d’un appel, envoi WhatsApp — est écrite dans le journal, avec le nom et l’heure.</li>
              <li>Les réglages, les clés de paiement, les techniciens, les sauvegardes et le journal restent à toi seul.</li>
            </ul>
          </div>
        </div>

        {error && !data && <p className="text-sm text-destructive">{error}</p>}
        {!data && !error && <Loader className="py-10" />}

        {data && (
          <>
            <Technicians overview={data} onChanged={load} />
            <h2 className="text-sm font-semibold">Comptes secrétariat</h2>
            <div className="grid gap-4 xl:grid-cols-2">
              {data.members.map((m) => (
                <Member key={m.id} member={m} overview={data} onChanged={load} />
              ))}
            </div>
            {data.members.length === 0 && <p className="text-sm text-muted-foreground">Aucun compte secrétariat pour l’instant.</p>}
            <NewAccount onCreated={load} />
          </>
        )}
      </div>
    </Page>
  )
}

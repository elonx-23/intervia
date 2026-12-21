import { CalendarPlus, ClipboardList, FileText, QrCode, ReceiptEuro, Sparkles, Wrench } from 'lucide-react'
import type { ComponentType } from 'react'
import * as React from 'react'
import { useNavigate } from 'react-router-dom'

import { useAccess, useAuth } from '@/lib/auth'
import { createDevis, createFactureDirect } from '@/lib/documents'
import type { Tone } from '@/lib/tones'

export interface CreateAction {
  key: string
  label: string
  icon: ComponentType<{ className?: string }>
  onClick: () => void
  // Teinte de la rubrique (voir lib/tones.ts).
  tone?: Tone
}

const EMPTY_DOCUMENT = {
  interventionId: null,
  clientFirstName: '',
  clientLastName: '',
  phone: '',
  address: '',
  email: '',
  items: [],
  vatRate: 10,
  notes: '',
  validityDate: null,
  photosBefore: [],
}

// Les actions de création rapide (devis, facture, rapport, devis par IA),
// partagées par le bouton « + » de la barre du bas (téléphone) et le bouton
// « Créer » de la barre latérale (PC) — une seule définition, jamais deux
// listes qui se désynchronisent.
export function useCreateActions() {
  const { session } = useAuth()
  const navigate = useNavigate()
  const { isAdmin, isSecretary, can } = useAccess()
  const canAi = can('ai_devis') && can('documents')
  const [aiOpen, setAiOpen] = React.useState(false)
  const [creating, setCreating] = React.useState(false)

  const newDevis = async () => {
    if (!session || creating) return
    setCreating(true)
    try {
      const created = await createDevis(session.sessionId, EMPTY_DOCUMENT)
      navigate(`/devis/${created.id}/modifier`)
    } finally {
      setCreating(false)
    }
  }

  const newFacture = async () => {
    if (!session || creating) return
    setCreating(true)
    try {
      const created = await createFactureDirect(session.sessionId, EMPTY_DOCUMENT)
      navigate(`/factures/${created.id}/modifier`)
    } finally {
      setCreating(false)
    }
  }

  const actions: CreateAction[] = [
    // Devis préparé par l'IA à partir du message d'un technicien.
    ...(canAi ? [{ key: 'ia', label: 'Génération automatique', icon: Sparkles, onClick: () => setAiOpen(true), tone: 'violet' as const }] : []),
    ...(can('documents')
      ? [
          { key: 'devis', label: 'Nouveau devis', icon: FileText, onClick: newDevis, tone: 'violet' as const },
          { key: 'facture', label: 'Nouvelle facture', icon: ReceiptEuro, onClick: newFacture, tone: 'green' as const },
        ]
      : []),
    ...(!isAdmin && can('interventions')
      ? [{ key: 'fiche', label: "Fiche d'intervention", icon: Wrench, onClick: () => navigate('/interventions/nouvelle'), tone: 'blue' as const }]
      : []),
    { key: 'rapport', label: "Rapport d'intervention", icon: ClipboardList, onClick: () => navigate('/rapports/nouveau'), tone: 'blue' },
    ...(!isAdmin && can('payment_links') ? [{ key: 'paiement', label: 'Lien de paiement', icon: QrCode, onClick: () => navigate('/paiements'), tone: 'green' as const }] : []),
    ...(!isSecretary || can('planning')
      ? [{ key: 'agenda', label: 'Événement agenda', icon: CalendarPlus, onClick: () => navigate('/agenda?nouveau=1'), tone: 'violet' as const }]
      : []),
  ]

  return { actions, aiOpen, setAiOpen, creating, canAi }
}

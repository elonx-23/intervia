import * as React from 'react'

import { useAuth } from '@/lib/auth'
import { getPaymentStatus } from '@/lib/payments'

// Le technicien connecté peut-il créer des liens de paiement (autorisé par
// l'admin) ? Sert à afficher ou non l'entrée « Encaisser ». Toujours faux pour
// l'admin ici : il a déjà sa propre entrée dans le menu.
export function useCanCollect() {
  const { session } = useAuth()
  const [can, setCan] = React.useState(false)
  React.useEffect(() => {
    if (!session || session.role !== 'technicien') {
      setCan(false)
      return
    }
    let cancelled = false
    getPaymentStatus(session.sessionId)
      .then((s) => !cancelled && setCan(s.canCollect))
      .catch(() => !cancelled && setCan(false))
    return () => {
      cancelled = true
    }
  }, [session])
  return can
}

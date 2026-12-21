import { ClipboardCheck } from 'lucide-react'

import { untilText } from '@/components/settings/TechnicianAccess'
import { useAuth } from '@/lib/auth'

// Rappelle à un technicien qu'il travaille au secrétariat pour le moment, et jusqu'à quand.
export function SecretariatBanner() {
  const { session } = useAuth()
  if (session?.baseRole !== 'technicien' || session.role !== 'secretariat') return null
  return (
    <p className="flex items-center gap-2 rounded-2xl bg-primary/10 px-3.5 py-2.5 text-sm font-medium text-primary">
      <ClipboardCheck className="size-4 shrink-0" />
      <span>Mode secrétariat {untilText(session.secretariatUntil ?? null)}</span>
    </p>
  )
}

import { useAccess } from '@/lib/auth'

// Qui peut relancer un client : celui à qui l'administrateur a ouvert « Relancer les clients », et qui voit l'agenda.
export function useCanRelance() {
  const { role, can } = useAccess()
  return can('client_relance') && (role !== 'secretariat' || can('planning'))
}

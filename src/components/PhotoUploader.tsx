import { Camera, ImagePlus, Loader2, X } from 'lucide-react'
import * as React from 'react'
import { createPortal } from 'react-dom'

import { useAuth } from '@/lib/auth'
import { uploadDocumentPhoto } from '@/lib/documents'
import { compressPhoto } from '@/lib/photos'

// Photos imprimées sur le devis / la facture (12 au plus dans le PDF).
export const MAX_DOCUMENT_PHOTOS = 12

type Pending = { id: number; preview: string }
let nextPendingId = 1

// Téléphone ou tablette : le bouton « Appareil » ouvre directement l'appareil photo.
const touchDevice = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches

/**
 * Ajout de photos : plusieurs à la fois depuis la galerie, ou une par une avec
 * l'appareil photo. Chaque photo est réduite avant l'envoi et apparaît dès
 * qu'elle est enregistrée (un échec n'annule pas les autres).
 */
export function PhotoUploader({
  folder,
  photos,
  onChange,
  max = MAX_DOCUMENT_PHOTOS,
  hint = true,
}: {
  folder: string
  photos: string[]
  onChange: (photos: string[]) => void
  max?: number
  /** Petite ligne d'explication sous les photos. */
  hint?: boolean
}) {
  const { session } = useAuth()
  const [pending, setPending] = React.useState<Pending[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [viewing, setViewing] = React.useState<string | null>(null)
  const galleryRef = React.useRef<HTMLInputElement>(null)
  const cameraRef = React.useRef<HTMLInputElement>(null)
  const room = max - photos.length - pending.length

  // Liste à jour même quand plusieurs envois se terminent avant que la page ne
  // se redessine : aucune photo envoyée en même temps qu'une autre n'est perdue.
  const latest = React.useRef(photos)
  const lastProp = React.useRef(photos)
  if (photos !== lastProp.current) {
    lastProp.current = photos
    latest.current = photos
  }
  const update = (next: string[]) => {
    latest.current = next
    onChange(next)
  }

  const onFiles = async (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length === 0 || !session) return
    setError(null)
    const accepted = files.slice(0, Math.max(0, room))
    if (accepted.length < files.length) setError(`${max} photos au maximum par document.`)
    const jobs = accepted.map((file) => ({ id: nextPendingId++, file, preview: URL.createObjectURL(file) }))
    setPending((list) => [...list, ...jobs.map(({ id, preview }) => ({ id, preview }))])

    // Deux envois à la fois : rapide sans saturer une connexion mobile.
    let next = 0
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++]
        try {
          const url = await uploadDocumentPhoto(await compressPhoto(job.file), folder, session.sessionId)
          update([...latest.current, url])
        } catch (e) {
          setError(e instanceof Error ? e.message : "Une photo n'a pas pu être envoyée.")
        } finally {
          URL.revokeObjectURL(job.preview)
          setPending((list) => list.filter((p) => p.id !== job.id))
        }
      }
    }
    await Promise.all([worker(), worker()])
  }

  const tile = 'relative size-20 shrink-0 overflow-hidden rounded-lg border border-border'
  const addButton =
    'flex size-20 shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-muted-foreground transition-colors active:bg-muted'

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {photos.map((url, i) => (
          <div key={url} className={tile}>
            <button type="button" onClick={() => setViewing(url)} className="size-full" aria-label={`Voir la photo ${i + 1}`}>
              <img src={url} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
            </button>
            <button
              type="button"
              onClick={() => update(latest.current.filter((p) => p !== url))}
              aria-label={`Retirer la photo ${i + 1}`}
              className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-black/60 text-white"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        {pending.map((p) => (
          <div key={p.id} className={tile}>
            <img
              src={p.preview}
              alt=""
              className="size-full object-cover opacity-50"
              onError={(e) => (e.currentTarget.style.display = 'none')}
            />
            <div className="absolute inset-0 flex items-center justify-center">
              <Loader2 className="size-5 animate-spin text-foreground" />
            </div>
          </div>
        ))}
        {room > 0 && (
          <>
            {touchDevice && (
              <button type="button" onClick={() => cameraRef.current?.click()} className={addButton}>
                <Camera className="size-5" />
                <span className="text-[11px]">Appareil</span>
              </button>
            )}
            <button type="button" onClick={() => galleryRef.current?.click()} className={addButton}>
              <ImagePlus className="size-5" />
              <span className="text-[11px]">{touchDevice ? 'Galerie' : 'Ajouter'}</span>
            </button>
          </>
        )}
      </div>
      {hint && (
        <p className="text-xs text-muted-foreground">
          Plusieurs photos possibles ({MAX_DOCUMENT_PHOTOS} au maximum par document), imprimées sur le PDF.
        </p>
      )}
      <input ref={galleryRef} type="file" accept="image/*" multiple hidden onChange={(e) => onFiles(e.currentTarget)} />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => onFiles(e.currentTarget)} />
      {error && <p className="text-xs text-destructive">{error}</p>}
      {viewing &&
        createPortal(
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-4" onClick={() => setViewing(null)}>
            <img src={viewing} alt="" className="max-h-full max-w-full rounded-md object-contain" />
            <button
              type="button"
              aria-label="Fermer"
              className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 flex size-10 items-center justify-center rounded-full bg-white/15 text-white"
            >
              <X className="size-5" />
            </button>
          </div>,
          document.body,
        )}
    </div>
  )
}

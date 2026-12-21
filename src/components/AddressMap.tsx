import { ExternalLink, Hand } from 'lucide-react'
import * as React from 'react'

import { cn } from '@/lib/utils'

// Petite carte Google Maps du lieu d'intervention : un repère sur l'adresse et les rues
// autour, pour se faire une idée du quartier d'un coup d'œil. Carte intégrée de Google
// (sans clé) ; touche « Ouvrir dans Google Maps » pour la version complète et l'itinéraire.
//
// Sur téléphone, une carte qui capte les doigts bloque le défilement de la page : elle reste
// verrouillée (un voile la couvre) jusqu'à ce qu'on la touche pour l'explorer.
export function AddressMap({ address, className }: { address: string; className?: string }) {
  const [active, setActive] = React.useState(false)
  // Une autre adresse = une carte verrouillée à nouveau.
  React.useEffect(() => setActive(false), [address])

  const query = encodeURIComponent(`${address}, France`)
  return (
    <div className={cn('relative h-44 overflow-hidden rounded-2xl border border-border bg-secondary lg:h-60', className)}>
      <iframe
        title="Carte du lieu d'intervention"
        src={`https://www.google.com/maps?q=${query}&z=16&hl=fr&output=embed`}
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
        className="size-full border-0"
      />
      {!active && (
        <button
          type="button"
          onClick={() => setActive(true)}
          className="absolute inset-0 flex items-end justify-start p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          aria-label="Explorer la carte"
        >
          <span className="flex items-center gap-1.5 rounded-full bg-background/90 px-2.5 py-1 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur">
            <Hand className="size-3.5" /> Toucher pour explorer
          </span>
        </button>
      )}
      <a
        href={`https://www.google.com/maps/search/?api=1&query=${query}`}
        target="_blank"
        rel="noreferrer"
        className="absolute top-2 right-2 flex items-center gap-1.5 rounded-full bg-background/90 px-2.5 py-1 text-xs font-medium text-foreground shadow-sm backdrop-blur hover:bg-background"
      >
        <ExternalLink className="size-3.5" /> Ouvrir dans Google Maps
      </a>
    </div>
  )
}

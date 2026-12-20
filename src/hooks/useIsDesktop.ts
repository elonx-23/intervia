import * as React from 'react'

// À partir de cette largeur on affiche la version PC (barre latérale, pages
// larges) ; en dessous, la version téléphone (barre du bas, colonne étroite).
// 1024 px = un écran d'ordinateur ou une tablette en paysage.
const DESKTOP_QUERY = '(min-width: 1024px)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

// Réagit en direct si la fenêtre est redimensionnée (un PC dont on réduit la
// fenêtre repasse en version téléphone, et inversement).
export function useIsDesktop() {
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => false,
  )
}

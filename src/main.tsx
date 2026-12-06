import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initTheme } from './lib/theme.ts'

// Avant tout rendu React, pour éviter un flash de thème clair au chargement
// si l'utilisateur a choisi le mode sombre.
initTheme()

// Page restée ouverte pendant une mise à jour du site : elle réclame d'anciens
// fichiers qui n'existent plus (« Failed to fetch dynamically imported
// module »). On recharge alors la page une fois, avec la nouvelle version.
window.addEventListener('vite:preloadError', (event) => {
  try {
    const key = 'intervia-maj-rechargee'
    if (sessionStorage.getItem(key) === location.pathname) return
    sessionStorage.setItem(key, location.pathname)
  } catch {
    // stockage indisponible : on recharge quand même (une seule fois par chargement)
  }
  event.preventDefault()
  window.location.reload()
})

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw-push.js').catch(() => {})
    // Toucher une notification quand l'app est ouverte : aller au bon écran.
    navigator.serviceWorker.addEventListener('message', (e) => {
      const url = e.data?.type === 'navigate' ? e.data.url : null
      if (typeof url === 'string' && url.startsWith('/')) window.location.assign(url)
    })
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Erreur survenue dans le navigateur d'un client (ex. aperçu du devis qui ne
// s'affiche pas) : remontée au serveur pour apparaître dans ses journaux — sans
// cela, elle passe inaperçue tant que le client ne s'en plaint pas.
export function reportClientError(where: string, error: unknown) {
  try {
    const body = JSON.stringify({
      where,
      message: (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 300),
      stack: error instanceof Error ? (error.stack ?? '').slice(0, 600) : '',
    })
    const blob = new Blob([body], { type: 'application/json' })
    if (!navigator.sendBeacon?.('/api/client-errors', blob)) {
      fetch('/api/client-errors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(
        () => {},
      )
    }
  } catch {
    // jamais bloquant
  }
}

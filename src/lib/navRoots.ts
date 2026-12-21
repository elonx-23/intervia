// Chemins "racine" de chaque onglet de la barre du bas — toute autre page
// (fiche, devis/facture ouverts, réglages, etc.) est une page "empilée"
// qu'on ferme avec une croix plutôt qu'un onglet qu'on visite. Utilisé à la
// fois par AppLayout (afficher ou non la barre) et par Header (croix ou
// icônes notif/réglages) pour que les deux restent toujours d'accord sur
// quelle page est "racine", sans se passer de prop entre eux.
const ADMIN_TAB_ROOTS = ['/', '/interventions', '/devis', '/factures']
const TECHNICIEN_TAB_ROOTS = ['/', '/devis', '/factures', '/statistiques']

export function isTabRootPath(pathname: string, isAdmin: boolean) {
  const roots = isAdmin ? ADMIN_TAB_ROOTS : TECHNICIEN_TAB_ROOTS
  return roots.includes(pathname)
}

// Pages qui ont leur entrée dans la barre latérale de la version PC : on y
// arrive en cliquant dessus (pas en « empilant » une page), et leur contenu
// profite de toute la largeur.
export const DESKTOP_SIDEBAR_ROOTS = [
  '/',
  '/interventions',
  '/telephonie',
  '/agenda',
  '/devis',
  '/factures',
  '/paiements',
  '/clients',
  '/villes',
  '/techniciens',
  '/controles',
  '/statistiques',
  '/notifications',
  '/reglages',
]

// Largeur du contenu en version PC : large pour les listes et tableaux,
// étroite pour les formulaires (des champs de 1 000 px de large sont pénibles
// à lire), moyenne pour une fiche ou un détail.
export function desktopContentWidth(pathname: string) {
  if (pathname === '/' || pathname === '/agenda') return 'max-w-7xl'
  if (DESKTOP_SIDEBAR_ROOTS.includes(pathname)) return 'max-w-6xl'
  if (pathname.startsWith('/reglages/') || pathname === '/interventions/nouvelle' || pathname === '/rapports/nouveau') return 'max-w-2xl'
  return 'max-w-4xl'
}

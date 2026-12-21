import * as React from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'

import { AppLayout } from '@/components/layout/AppLayout'
import { RequireAuth } from '@/components/layout/RequireAuth'
import { LiquidGlassDefs } from '@/components/LiquidGlassDefs'
import { Loader } from '@/components/Loader'
import { Splash } from '@/components/Splash'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { AuthProvider, useAccess, useAuth } from '@/lib/auth'

// Un import statique par page mettait TOUT (Dashboard, Statistiques,
// Clients, Paiements, Sauvegardes…) dans le même gros chunk JS, chargé au
// premier écran même pour un technicien qui ne visitera jamais ces pages
// admin — le build le signalait déjà ("chunks larger than 500 kB"). Chaque
// page devient son propre chunk, téléchargé seulement quand la route est
// réellement visitée : premier chargement (et chaque nouvel écran PWA)
// nettement plus léger, surtout utile sur un réseau mobile.
const ForgotPassword = React.lazy(() => import('@/pages/ForgotPassword'))
const Inscription = React.lazy(() => import('@/pages/Inscription'))
const Landing = React.lazy(() => import('@/pages/Landing'))
const Login = React.lazy(() => import('@/pages/Login'))
const NoTeamYet = React.lazy(() => import('@/pages/NoTeamYet'))
const NotFound = React.lazy(() => import('@/pages/NotFound'))
const RapportCreate = React.lazy(() => import('@/pages/RapportCreate'))
const RapportEdit = React.lazy(() => import('@/pages/RapportEdit'))
const ResetPassword = React.lazy(() => import('@/pages/ResetPassword'))
const TeamPayment = React.lazy(() => import('@/pages/TeamPayment'))
const VerifyEmail = React.lazy(() => import('@/pages/VerifyEmail'))
const DevisList = React.lazy(() => import('@/pages/Documents').then((m) => ({ default: m.DevisList })))
const FacturesList = React.lazy(() => import('@/pages/Documents').then((m) => ({ default: m.FacturesList })))
const DevisEdit = React.lazy(() => import('@/pages/DevisEdit'))
const FactureEdit = React.lazy(() => import('@/pages/FactureEdit'))
const InterventionCreate = React.lazy(() => import('@/pages/InterventionCreate'))
const InterventionDetail = React.lazy(() => import('@/pages/InterventionDetail'))
const Interventions = React.lazy(() => import('@/pages/Interventions'))
const MentionsLegales = React.lazy(() => import('@/pages/MentionsLegales'))
const Notifications = React.lazy(() => import('@/pages/Notifications'))
const Settings = React.lazy(() => import('@/pages/Settings'))
const AboutSettings = React.lazy(() => import('@/pages/settings/AboutSettings'))
const AccountSettings = React.lazy(() => import('@/pages/settings/AccountSettings'))
const BackupSettings = React.lazy(() => import('@/pages/settings/BackupSettings'))
const CompanySettings = React.lazy(() => import('@/pages/settings/CompanySettings'))
const ContactSettings = React.lazy(() => import('@/pages/settings/ContactSettings'))
const EmailTextsSettings = React.lazy(() => import('@/pages/settings/EmailTextsSettings'))
const NotificationSettings = React.lazy(() => import('@/pages/settings/NotificationSettings'))
const PrivacySettings = React.lazy(() => import('@/pages/settings/PrivacySettings'))
const RegionSettings = React.lazy(() => import('@/pages/settings/RegionSettings'))
const WhatsAppSettings = React.lazy(() => import('@/pages/settings/WhatsAppSettings'))
const IntegrationsSettings = React.lazy(() => import('@/pages/settings/IntegrationsSettings'))
const PaymentLinks = React.lazy(() => import('@/pages/payments/PaymentLinks'))
const SecuritySettings = React.lazy(() => import('@/pages/settings/SecuritySettings'))
const SubscriptionSettings = React.lazy(() => import('@/pages/settings/SubscriptionSettings'))
const TermsSettings = React.lazy(() => import('@/pages/settings/TermsSettings'))
const ThemeSettings = React.lazy(() => import('@/pages/settings/ThemeSettings'))
const Statistiques = React.lazy(() => import('@/pages/Statistiques'))
const Dashboard = React.lazy(() => import('@/pages/admin/Dashboard'))
const Clients = React.lazy(() => import('@/pages/admin/Clients'))
const ClientDetail = React.lazy(() => import('@/pages/admin/ClientDetail'))
const Villes = React.lazy(() => import('@/pages/admin/Villes'))
const Controles = React.lazy(() => import('@/pages/admin/Controles'))
const Agenda = React.lazy(() => import('@/pages/Agenda'))
const TeamAccessSettings = React.lazy(() => import('@/pages/settings/TeamAccessSettings'))
const TelephonyHub = React.lazy(() => import('@/pages/telephony/TelephonyHub'))
const Techniciens = React.lazy(() => import('@/pages/admin/Techniciens'))
const DesktopDashboard = React.lazy(() => import('@/pages/admin/DesktopDashboard'))
const SignDevis = React.lazy(() => import('@/pages/public/SignDevis'))
const ViewFacture = React.lazy(() => import('@/pages/public/ViewFacture'))

// Fallback minimal pendant le téléchargement du chunk de la page — la
// bascule de route étant déjà quasi instantanée en local/4G, ce n'est visible
// qu'une fraction de seconde ; pas la peine d'un skeleton par page.
function RouteFallback() {
  return <Loader className="min-h-[50vh]" />
}

function HomeRoute() {
  const { session } = useAuth()
  const isDesktop = useIsDesktop()
  if (session?.role !== 'admin') return <Interventions />
  // Ordinateur : tableau de bord complet (courbes en direct, comparaisons).
  return isDesktop ? <DesktopDashboard /> : <Dashboard />
}

function AppRoutes() {
  const { role, isAdmin, can } = useAccess()
  const documents = can('documents')

  return (
    <React.Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/bienvenue" element={<Landing />} />
        <Route path="/inscription" element={<Inscription />} />
        <Route path="/verifier-email/:token" element={<VerifyEmail />} />
        <Route path="/equipe/paiement" element={<TeamPayment />} />
        <Route path="/apercu-abonnement" element={<NoTeamYet />} />
        <Route path="/login" element={<Login />} />
        <Route path="/mot-de-passe-oublie" element={<ForgotPassword />} />
        <Route path="/reinitialiser-mot-de-passe/:token" element={<ResetPassword />} />
        <Route path="/signer/:token" element={<SignDevis />} />
        <Route path="/facture/:token" element={<ViewFacture />} />
        <Route path="/mentions-legales" element={<MentionsLegales />} />
        <Route path="/reglages/conditions" element={<TermsSettings />} />
        <Route path="/reglages/confidentialite" element={<PrivacySettings />} />

        <Route element={<RequireAuth />}>
          <Route element={<AppLayout />}>
            <Route path="/" element={<HomeRoute />} />
            <Route path="/interventions/:id" element={<InterventionDetail />} />
            <Route path="/statistiques" element={<Statistiques />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/rapports/nouveau" element={<RapportCreate />} />
            <Route path="/rapports/:id" element={<RapportEdit />} />

            <Route path="/reglages" element={<Settings />} />
            <Route path="/reglages/compte" element={<AccountSettings />} />
            <Route path="/reglages/theme" element={<ThemeSettings />} />
            <Route path="/reglages/notifications" element={<NotificationSettings />} />
            <Route path="/reglages/nous-contacter" element={<ContactSettings />} />
            <Route path="/reglages/a-propos" element={<AboutSettings />} />
            <Route path="/reglages/abonnement" element={<SubscriptionSettings />} />

            {/* Le secrétariat n'ouvre que ce que l'administrateur lui a autorisé ; tout le reste est à l'administrateur seul. */}
            {documents && (
              <>
                <Route path="/devis" element={<DevisList />} />
                <Route path="/factures" element={<FacturesList />} />
                <Route path="/devis/:id/modifier" element={<DevisEdit />} />
                <Route path="/factures/:id/modifier" element={<FactureEdit />} />
              </>
            )}
            {can('payment_links') && <Route path="/paiements" element={<PaymentLinks />} />}
            {(can('interventions') || can('dispatch')) && <Route path="/interventions" element={<Interventions />} />}
            {can('interventions') && <Route path="/interventions/nouvelle" element={<InterventionCreate />} />}
            {can('clients') && (
              <>
                <Route path="/clients" element={<Clients />} />
                <Route path="/clients/:key" element={<ClientDetail />} />
              </>
            )}
            {can('stats') && <Route path="/villes" element={<Villes />} />}
            {/* Agenda : l'administrateur et les techniciens ; le secrétariat seulement avec l'autorisation « planning ». */}
            {(role !== 'secretariat' || can('planning')) && <Route path="/agenda" element={<Agenda />} />}
            {can('calls') && (
              <>
                <Route path="/telephonie" element={<TelephonyHub />} />
                <Route path="/appels" element={<Navigate to="/telephonie" replace />} />
              </>
            )}

            {isAdmin && (
              <>
                <Route path="/techniciens" element={<Techniciens />} />
                <Route path="/controles" element={<Controles />} />
                <Route path="/reglages/equipe" element={<TeamAccessSettings />} />
                <Route path="/reglages/entreprise" element={<CompanySettings />} />
                <Route path="/reglages/emails" element={<EmailTextsSettings />} />
                <Route path="/reglages/telephonie" element={<Navigate to="/telephonie" replace />} />
                <Route path="/reglages/region" element={<RegionSettings />} />
                <Route path="/reglages/whatsapp" element={<WhatsAppSettings />} />
                <Route path="/reglages/integrations" element={<IntegrationsSettings />} />
                <Route path="/reglages/securite" element={<SecuritySettings />} />
                <Route path="/reglages/sauvegardes" element={<BackupSettings />} />
              </>
            )}
          </Route>
        </Route>

        <Route path="*" element={<NotFound />} />
      </Routes>
    </React.Suspense>
  )
}

// Import dynamique, jamais statique : garantit que le paquet
// liquid-glass-js (et l'outil de réglage lui-même) ne sont même pas
// téléchargés en production, pas juste "rendus conditionnellement" — un
// import statique s'exécute toujours, même dans une branche jamais
// affichée. Vite élimine ce bloc entier du build de prod puisque
// `import.meta.env.DEV` y est remplacé par `false` de façon statique.
const LiquidGlassStudio = import.meta.env.DEV
  ? React.lazy(() => import('@/dev/LiquidGlassStudio').then((m) => ({ default: m.LiquidGlassStudio })))
  : null

function App() {
  return (
    <BrowserRouter>
      <div className="app-backdrop" aria-hidden="true" />
      <LiquidGlassDefs />
      <Splash />
      {LiquidGlassStudio && (
        <React.Suspense fallback={null}>
          <LiquidGlassStudio />
        </React.Suspense>
      )}
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App

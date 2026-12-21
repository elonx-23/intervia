import { randomUUID, randomInt } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
// DB_PATH permet de pointer vers un disque persistant (ex. un volume
// Railway monté sur /data) en production — sans elle, la base vivrait sur
// le système de fichiers éphémère du conteneur et serait perdue à chaque
// redéploiement. Par défaut (dev local), inchangé : à côté de ce fichier.
// Rapport d'intervention : un document à part entière, comme un devis ou une
// facture (numéro, client, horaires, facture liée, photos, compte-rendu).
// L'intervention est facultative : un rapport peut partir de la facture d'un
// client qui n'a pas de fiche. Les coordonnées sont recopiées à la création
// puis modifiables, comme sur un devis.
const REPORTS_COLUMNS = `
    id TEXT PRIMARY KEY,
    intervention_id TEXT REFERENCES interventions(id),
    team_id TEXT NOT NULL REFERENCES teams(id),
    technicien_id TEXT REFERENCES technicians(id),
    notes TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    created_at TEXT NOT NULL,
    arrival_at TEXT,
    number TEXT,
    document_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    extra TEXT NOT NULL DEFAULT '',
    motifs TEXT NOT NULL DEFAULT '[]',
    end_at TEXT,
    technicien_name TEXT NOT NULL DEFAULT '',
    created_by_name TEXT NOT NULL DEFAULT '',
    client_first_name TEXT NOT NULL DEFAULT '',
    client_last_name TEXT NOT NULL DEFAULT '',
    phone TEXT,
    email TEXT,
    address TEXT,
    postal_code TEXT,
    city TEXT,
    intervention_type TEXT NOT NULL DEFAULT '',
    photos TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT,
    ai_at TEXT`

export const db = new DatabaseSync(process.env.DB_PATH || path.join(dir, 'pse-gestion.db'))

db.exec(`
  CREATE TABLE IF NOT EXISTS technicians (
    id TEXT PRIMARY KEY,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    phone TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  -- Ancien système de connexion (nom d'utilisateur + code à 6 chiffres),
  -- retiré : plus aucune route ne le lit ni ne s'en sert pour authentifier
  -- qui que ce soit. La table reste ici (jamais lue) uniquement pour ne pas
  -- effacer l'historique des comptes déjà migrés vers le nouveau système
  -- (email + mot de passe) — ce n'est plus une voie d'accès à l'application.
  CREATE TABLE IF NOT EXISTS access_codes (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,
    technicien_id TEXT REFERENCES technicians(id),
    active INTEGER NOT NULL DEFAULT 1,
    label TEXT,
    last_login_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS interventions (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    client_first_name TEXT NOT NULL DEFAULT '',
    client_last_name TEXT NOT NULL DEFAULT '',
    phone TEXT,
    address TEXT,
    intervention_type TEXT NOT NULL DEFAULT '',
    description TEXT,
    amount REAL,
    status TEXT NOT NULL DEFAULT 'en_attente',
    technicien_id TEXT REFERENCES technicians(id),
    photos TEXT NOT NULL DEFAULT '[]',
    reminder_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL,
    assigned_at TEXT,
    accepted_at TEXT,
    started_at TEXT,
    completed_at TEXT,
    validated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    number TEXT NOT NULL UNIQUE,
    intervention_id TEXT REFERENCES interventions(id),
    client_first_name TEXT NOT NULL DEFAULT '',
    client_last_name TEXT NOT NULL DEFAULT '',
    phone TEXT,
    address TEXT,
    email TEXT,
    items TEXT NOT NULL DEFAULT '[]',
    vat_rate REAL NOT NULL DEFAULT 20,
    notes TEXT,
    issue_date TEXT NOT NULL,
    validity_date TEXT,
    status TEXT NOT NULL,
    photos_before TEXT NOT NULL DEFAULT '[]',
    photos_after TEXT NOT NULL DEFAULT '[]',
    public_token TEXT NOT NULL UNIQUE,
    signed_at TEXT,
    signature_data TEXT,
    paid_at TEXT,
    payment_method TEXT,
    source_devis_id TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    recipient_role TEXT NOT NULL,
    recipient_technicien_id TEXT REFERENCES technicians(id),
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    read_at TEXT,
    pushed_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    recipient_role TEXT NOT NULL,
    recipient_technicien_id TEXT REFERENCES technicians(id),
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    plan TEXT NOT NULL,
    join_code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    max_technicien_seats INTEGER NOT NULL DEFAULT 0,
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT,
    team_id TEXT REFERENCES teams(id),
    technicien_id TEXT REFERENCES technicians(id),
    first_name TEXT,
    last_name TEXT,
    email_verified_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_verifications (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS password_resets (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- Un technicien peut travailler pour plusieurs entreprises (freelance) —
  -- une ligne par équipe rejointe. users.team_id/technicien_id restent
  -- l'équipe ACTIVE (celle dont les données sont actuellement visibles/
  -- utilisées) ; cette table est la liste complète des adhésions, pour
  -- proposer le changement d'équipe sans perdre l'historique. Chaque
  -- adhésion a sa propre ligne technicians (nom/téléphone/statut actif
  -- propres à cette équipe-là), jamais partagée entre équipes.
  CREATE TABLE IF NOT EXISTS team_memberships (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    team_id TEXT NOT NULL REFERENCES teams(id),
    technicien_id TEXT NOT NULL REFERENCES technicians(id),
    created_at TEXT NOT NULL,
    UNIQUE(user_id, team_id)
  );

  -- Préférences de notification par personne (pas par équipe) : un
  -- technicien qui rejoint plusieurs équipes garde le même réglage partout
  -- plutôt que de devoir le refaire à chaque adhésion. Absence de ligne =
  -- activé par défaut (opt-out, pas opt-in) pour ne rien casser pour les
  -- comptes existants au moment où cette table apparaît.
  CREATE TABLE IF NOT EXISTS notification_prefs (
    user_id TEXT NOT NULL REFERENCES users(id),
    type TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, type)
  );

  -- Rapport d'intervention (voir REPORTS_COLUMNS et server/reports.mjs) : le
  -- PDF est recomposé par l'app à chaque affichage, comme les devis/factures ;
  -- la table garde le contenu, pas le PDF.
  CREATE TABLE IF NOT EXISTS intervention_reports (
${REPORTS_COLUMNS}
  );

  -- Journal de chaque tentative de connexion (code technicien ET
  -- email/mot de passe), réussie ou non — sans ça, une vague de tentatives
  -- bloquées par le rate-limiter reste invisible : personne ne sait qu'une
  -- attaque a eu lieu. identifier = nom d'utilisateur ou email tenté (pas
  -- l'id réel : on veut aussi voir les tentatives sur des comptes qui
  -- n'existent pas).
  CREATE TABLE IF NOT EXISTS login_attempts (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    method TEXT NOT NULL,
    success INTEGER NOT NULL,
    ip TEXT,
    created_at TEXT NOT NULL
  );

  -- Téléphonie (OVH) : un appel par ligne, relevé chez OVH par la synchro
  -- (provider_call_id = « op:<numéro>:<id de l'enregistrement> », unique par
  -- appel). La transcription est remplie en différé, pas à la création.
  CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    team_id TEXT REFERENCES teams(id),
    direction TEXT NOT NULL,
    from_number TEXT,
    to_number TEXT,
    status TEXT NOT NULL DEFAULT 'en-cours',
    duration_seconds INTEGER,
    provider_call_id TEXT,
    recording_url TEXT,
    transcription TEXT,
    transcription_status TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT
  );

  -- Numéros de téléphone de l'équipe chez l'opérateur, avec l'état de leur
  -- configuration (renvoi vers les téléphones + enregistrement) :
  -- config_hash = configuration réellement appliquée, comparée à celle voulue
  -- à chaque synchro pour la réappliquer si les téléphones changent.
  CREATE TABLE IF NOT EXISTS telephony_numbers (
    team_id TEXT NOT NULL REFERENCES teams(id),
    service_name TEXT NOT NULL,
    billing_account TEXT NOT NULL,
    config_hash TEXT,
    last_error TEXT,
    last_attempt_at TEXT,
    configured_at TEXT,
    terminating_at TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (team_id, service_name)
  );

  -- Commandes passées depuis l'app (activation de la téléphonie, achat d'un
  -- numéro) : garde la trace de ce que l'admin a commandé et de son avancement
  -- (a_regler → en_cours → terminee), pour ne jamais commander deux fois.
  CREATE TABLE IF NOT EXISTS telephony_orders (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(id),
    kind TEXT NOT NULL,
    order_id INTEGER,
    status TEXT NOT NULL,
    label TEXT,
    specific_number TEXT,
    numbers_before TEXT,
    total_ttc REAL,
    payment_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_telephony_orders_team ON telephony_orders (team_id, created_at);
`)

// Migrations légères : ALTER TABLE tenté à chaque démarrage, l'erreur
// "colonne déjà présente" est juste avalée — pas de système de migrations
// versionné pour une base SQLite locale à un seul schéma.
function ensureColumn(table, column, ddl) {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
  } catch {
    // déjà migrée
  }
}

ensureColumn('documents', 'relance_count', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('documents', 'last_relance_at', 'TEXT')
ensureColumn('documents', 'due_date', 'TEXT')
ensureColumn('documents', 'discount_type', "TEXT NOT NULL DEFAULT 'amount'")
ensureColumn('documents', 'discount_value', 'REAL NOT NULL DEFAULT 0')
ensureColumn('documents', 'postal_code', 'TEXT')
ensureColumn('documents', 'city', 'TEXT')
ensureColumn('documents', 'stripe_payment_id', 'TEXT')
ensureColumn('documents', 'stripe_checkout_session_id', 'TEXT')
ensureColumn('documents', 'stripe_payment_link_id', 'TEXT')
ensureColumn('documents', 'deleted_at', 'TEXT')
ensureColumn('interventions', 'postal_code', 'TEXT')
ensureColumn('interventions', 'city', 'TEXT')
ensureColumn('documents', 'deletion_requested_at', 'TEXT')
ensureColumn('documents', 'deletion_requested_by', 'TEXT')
ensureColumn('technicians', 'email', 'TEXT')
ensureColumn('technicians', 'team_id', 'TEXT REFERENCES teams(id)')
ensureColumn('interventions', 'team_id', 'TEXT REFERENCES teams(id)')
ensureColumn('documents', 'team_id', 'TEXT REFERENCES teams(id)')
// Technicien à qui revient le document (ses listes, ses statistiques). Avant,
// seul l'identifiant de SESSION du créateur le reliait à lui : après une
// déconnexion, un technicien ne voyait plus ses devis/factures non rattachés
// à une fiche, et leur chiffre ne lui était plus attribué.
ensureColumn('documents', 'technicien_id', 'TEXT')
ensureColumn('notifications', 'team_id', 'TEXT REFERENCES teams(id)')
ensureColumn('push_subscriptions', 'team_id', 'TEXT REFERENCES teams(id)')
ensureColumn('users', 'pending_join_code', 'TEXT')
// Autorisations d'un compte « secrétariat » (JSON, voir permissions.mjs) ; vide = valeurs par défaut.
ensureColumn('users', 'permissions', 'TEXT')
// Options d'un technicien et « secrétariat provisoire », propres à chaque équipe (voir delegation.mjs).
ensureColumn('team_memberships', 'options', 'TEXT')
ensureColumn('team_memberships', 'secretariat_since', 'TEXT')
ensureColumn('team_memberships', 'secretariat_until', 'TEXT')
ensureColumn('team_memberships', 'secretariat_permissions', 'TEXT')
ensureColumn('teams', 'contact_email', 'TEXT')
ensureColumn('teams', 'contact_phone', 'TEXT')
ensureColumn('teams', 'siret', 'TEXT')
ensureColumn('interventions', 'floor', 'TEXT')
ensureColumn('interventions', 'access_codes', 'TEXT')
ensureColumn('interventions', 'source_call_id', 'TEXT')
// Points à vérifier relevés à la prise d'appel par l'IA (liste JSON).
ensureColumn('interventions', 'intake_notes', 'TEXT')
ensureColumn('calls', 'intervention_id', 'TEXT')
ensureColumn('calls', 'provider_call_id', 'TEXT')
ensureColumn('calls', 'summary', 'TEXT')
ensureColumn('intervention_reports', 'arrival_at', 'TEXT')
// Rapports d'avant (intervention obligatoire, texte seul) : table reconstruite
// avec toutes les colonnes ; les lignes existantes sont gardées telles quelles
// (numéro et coordonnées complétés au démarrage, voir server/reports.mjs).
if (
  db
    .prepare('PRAGMA table_info(intervention_reports)')
    .all()
    .find((c) => c.name === 'intervention_id')?.notnull
) {
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    db.exec(`
      BEGIN;
      CREATE TABLE intervention_reports_v2 (${REPORTS_COLUMNS});
      INSERT INTO intervention_reports_v2 (id, intervention_id, team_id, technicien_id, notes, created_by, created_at, arrival_at)
        SELECT id, intervention_id, team_id, technicien_id, notes, created_by, created_at, arrival_at FROM intervention_reports;
      DROP TABLE intervention_reports;
      ALTER TABLE intervention_reports_v2 RENAME TO intervention_reports;
      COMMIT;
    `)
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_reports_team ON intervention_reports (team_id, created_at)')
ensureColumn('calls', 'analyzed_at', 'TEXT')
// « Rappelé » : l'appel n'a pas donné de fiche et le client a été recontacté (onglet « À rappeler »).
ensureColumn('calls', 'callback_at', 'TEXT')
// Notifications adressées à UNE personne, quel que soit son rôle (rappels d'agenda) ; abonnements push rattachés à la personne.
ensureColumn('notifications', 'recipient_user_id', 'TEXT')
ensureColumn('push_subscriptions', 'user_id', 'TEXT')
// Abonnements push créés avant cette colonne : la personne se retrouve d'après son rôle (le technicien par sa ligne
// technicians, l'administrateur par son équipe), pour que les rappels d'agenda arrivent sur les appareils déjà
// activés sans qu'il faille se réabonner. Ne touche que les lignes encore vides.
db.exec(`
  UPDATE push_subscriptions SET user_id = (SELECT m.user_id FROM team_memberships m WHERE m.technicien_id = push_subscriptions.recipient_technicien_id)
  WHERE user_id IS NULL AND recipient_role = 'technicien' AND recipient_technicien_id IS NOT NULL;
  UPDATE push_subscriptions SET user_id = (SELECT u.id FROM users u WHERE u.team_id = push_subscriptions.team_id AND u.role = 'admin' ORDER BY u.created_at LIMIT 1)
  WHERE user_id IS NULL AND recipient_role = 'admin' AND team_id IS NOT NULL;
`)
// Fiches « facturées » sans date de fin (facture créée sans passer par « terminée ») : leur date de fin est celle
// de leur première facture, au lieu de retomber sur leur date de création dans les chiffres du tableau de bord.
db.exec(`
  UPDATE interventions SET completed_at = (
    SELECT MIN(d.created_at) FROM documents d WHERE d.intervention_id = interventions.id AND d.kind = 'facture' AND d.deleted_at IS NULL
  )
  WHERE status = 'facturee' AND completed_at IS NULL
    AND EXISTS (SELECT 1 FROM documents d WHERE d.intervention_id = interventions.id AND d.kind = 'facture' AND d.deleted_at IS NULL)
`)
// Seconde écoute de l'appel (voir transcription.mjs), croisée par l'IA.
ensureColumn('calls', 'transcription_alt', 'TEXT')
ensureColumn('telephony_orders', 'last_pay_attempt_at', 'TEXT')
ensureColumn('telephony_orders', 'paid_reported_at', 'TEXT')
ensureColumn('telephony_orders', 'provider', 'TEXT')
ensureColumn('telephony_numbers', 'provider', 'TEXT')
ensureColumn('telephony_numbers', 'provider_ref', 'TEXT')

// Reprise de la base d'avant OVH : l'ancienne colonne d'identifiant d'appel
// (et son index) du précédent fournisseur n'a plus d'usage.
try {
  db.exec('DROP INDEX IF EXISTS idx_calls_sid')
  db.exec('ALTER TABLE calls DROP COLUMN twilio_call_sid')
} catch {
  // déjà nettoyée (ou base neuve, sans cette colonne)
}

// Index sur team_id (et les combinaisons réellement utilisées par les
// routes) : depuis le cloisonnement multi-équipe, quasi toutes les requêtes
// de liste/stats filtrent par team_id — sans index ça reste un scan complet
// de table à chaque appel, de plus en plus coûteux à mesure que la base
// grossit (plusieurs équipes cumulées). `CREATE INDEX IF NOT EXISTS` est
// sans risque à ré-exécuter à chaque démarrage, comme `ensureColumn`.
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_technicians_team ON technicians (team_id);
  CREATE INDEX IF NOT EXISTS idx_interventions_team ON interventions (team_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_interventions_technicien ON interventions (technicien_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_documents_team_kind ON documents (team_id, kind, deleted_at, created_at);
  CREATE INDEX IF NOT EXISTS idx_documents_intervention ON documents (intervention_id);
  CREATE INDEX IF NOT EXISTS idx_documents_source_devis ON documents (source_devis_id);
  CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications (team_id, recipient_role, recipient_technicien_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_push_subscriptions_recipient ON push_subscriptions (team_id, recipient_role, recipient_technicien_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
  CREATE INDEX IF NOT EXISTS idx_users_team ON users (team_id);
  CREATE INDEX IF NOT EXISTS idx_login_attempts_recent ON login_attempts (created_at);
  CREATE INDEX IF NOT EXISTS idx_login_attempts_identifier ON login_attempts (identifier, created_at);
  CREATE INDEX IF NOT EXISTS idx_team_memberships_user ON team_memberships (user_id);
  CREATE INDEX IF NOT EXISTS idx_team_memberships_team ON team_memberships (team_id);
  CREATE INDEX IF NOT EXISTS idx_calls_team ON calls (team_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_calls_provider ON calls (provider_call_id);
  CREATE INDEX IF NOT EXISTS idx_documents_technicien ON documents (technicien_id, kind);
`)

// Rattrapage des documents existants (sans effet une fois fait) : technicien
// de la fiche rattachée, sinon technicien de la session qui l'a créé, si elle
// existe encore. Aucun document n'est modifié autrement ni supprimé.
db.exec(`
  UPDATE documents SET technicien_id = (SELECT i.technicien_id FROM interventions i WHERE i.id = documents.intervention_id)
  WHERE technicien_id IS NULL AND intervention_id IS NOT NULL;
  UPDATE documents SET technicien_id = (
    SELECT u.technicien_id FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = documents.created_by AND u.role = 'technicien'
  )
  WHERE technicien_id IS NULL AND created_by IS NOT NULL;
`)

// Un compte technicien déjà rattaché à une équipe (via l'ancien /join, avant
// le support multi-équipe) n'a encore aucune ligne `team_memberships` — sans
// ce rattrapage, son équipe actuelle disparaîtrait du sélecteur. Idempotent
// (INSERT OR IGNORE + contrainte UNIQUE), sûr à ré-exécuter à chaque démarrage.
export function backfillTeamMemberships() {
  db.prepare(
    `INSERT OR IGNORE INTO team_memberships (id, user_id, team_id, technicien_id, created_at)
     SELECT lower(hex(randomblob(16))), id, team_id, technicien_id, ?
     FROM users
     WHERE role = 'technicien' AND team_id IS NOT NULL AND technicien_id IS NOT NULL`,
  ).run(now())
}

// Journalise une tentative de connexion (les deux systèmes de login) —
// jamais bloquant : une erreur d'écriture ne doit jamais empêcher quelqu'un
// de se connecter, seulement manquer une ligne de journal.
export function logLoginAttempt(identifier, method, success, ip) {
  try {
    db.prepare('INSERT INTO login_attempts (id, identifier, method, success, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      uuid(),
      String(identifier ?? '').slice(0, 200),
      method,
      success ? 1 : 0,
      ip ?? null,
      now(),
    )
  } catch {
    // ne bloque jamais une connexion pour un souci de journalisation
  }
}

// Petite table clé/valeur pour les réglages globaux (infos entreprise,
// région, clé Stripe…) — un JSON par clé, pas besoin d'un vrai schéma pour
// une poignée de préférences globales à un seul jeu de valeurs.
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`)

// Les réglages "entreprise"/"région" sont propres à chaque équipe (nom,
// adresse, SIRET… diffèrent d'une équipe à l'autre) — teamId préfixe alors
// la clé. Les réglages Stripe (clé secrète, secret webhook) restent
// globaux : un seul compte Stripe pour toute la plateforme (facture les
// abonnements des équipes ET les paiements clients pour l'instant, pas de
// Stripe Connect par équipe) — teamId omis dans ce cas.
export function getSetting(key, teamId) {
  const fullKey = teamId ? `${teamId}:${key}` : key
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(fullKey)
  return row ? JSON.parse(row.value) : null
}

export function setSetting(key, value, teamId) {
  const fullKey = teamId ? `${teamId}:${key}` : key
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    fullKey,
    JSON.stringify(value),
  )
}

// Reprise de la téléphonie d'avant OVH : on garde la clé OpenAI déjà saisie
// (réglage « telephony » de l'équipe) et on supprime le reste de l'ancienne
// configuration, dont les identifiants du précédent fournisseur.
function migrateLegacyTelephonySettings() {
  const legacySuffix = ':twilio_credentials'
  const rows = db.prepare('SELECT key, value FROM settings WHERE key LIKE ?').all(`%${legacySuffix}`)
  for (const row of rows) {
    const teamId = row.key.slice(0, -legacySuffix.length)
    let legacy = {}
    try {
      legacy = JSON.parse(row.value)
    } catch {
      // réglage illisible : rien à reprendre
    }
    const current = getSetting('telephony', teamId) ?? {}
    if (legacy.openaiApiKey && !current.openaiApiKey) {
      setSetting('telephony', { ...current, openaiApiKey: legacy.openaiApiKey }, teamId)
    }
    db.prepare('DELETE FROM settings WHERE key = ?').run(row.key)
  }
}
migrateLegacyTelephonySettings()

export function uuid() {
  return randomUUID()
}

export function now() {
  return new Date().toISOString()
}

// Code d'équipe à partager oralement/par écrit — alphabet réduit (pas de
// 0/O/1/I) pour éviter les confusions à la lecture.
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function randomJoinCode() {
  let code = ''
  for (let i = 0; i < 7; i += 1) {
    code += JOIN_CODE_ALPHABET[randomInt(0, JOIN_CODE_ALPHABET.length)]
  }
  return code
}

// Regroupe toutes les données mono-tenant existantes (fiches, devis,
// factures, techniciens créés à la main) sous une équipe technique fixe,
// pour que rien ne soit orphelin une fois le nouveau système
// comptes/équipes en place. Id fixe (pas un uuid) pour pouvoir la retrouver
// facilement depuis la logique de "réclamation" à l'inscription. Ne
// s'exécute qu'une fois : si la ligne existe déjà, ne fait rien.
export const LEGACY_TEAM_ID = 'team_legacy'

// L'équipe historique n'a jamais souscrit à une formule payante précise —
// c'est une donnée grandfathered, pas un plan facturé au nombre de sièges.
// Un plafond arbitraire (l'ancien défaut '2' bloquerait la ré-inscription
// des techniciens réels de PSE Dépannage, qui sont bien plus nombreux) n'a
// donc pas de sens ici : elle reste sans limite, comme le plan Ultra.
const LEGACY_TEAM_SEATS = 999999

export function migrateLegacyTeam() {
  const existing = db.prepare('SELECT id, join_code FROM teams WHERE id = ?').get(LEGACY_TEAM_ID)
  if (existing) {
    // Corrige une fois les bases déjà migrées avec l'ancien plafond de 2
    // (idempotent, sans effet une fois déjà corrigé).
    db.prepare('UPDATE teams SET max_technicien_seats = ? WHERE id = ? AND max_technicien_seats < ?').run(
      LEGACY_TEAM_SEATS,
      LEGACY_TEAM_ID,
      LEGACY_TEAM_SEATS,
    )
    return null
  }

  const joinCode = randomJoinCode()
  db.prepare(
    `INSERT INTO teams (id, name, plan, join_code, status, max_technicien_seats, created_at)
     VALUES (?, ?, 'entreprise', ?, 'active', ?, ?)`,
  ).run(LEGACY_TEAM_ID, 'PSE Dépannage', joinCode, LEGACY_TEAM_SEATS, now())

  return { joinCode }
}

// Rattache à l'équipe historique toute ligne pré-existante qui n'a pas
// encore de team_id (colonnes ajoutées après coup via ensureColumn, donc
// NULL sur les données déjà en base) — à exécuter après migrateLegacyTeam().
// Ne touche jamais une ligne qui a déjà un team_id (idempotent, sans risque
// à ré-exécuter à chaque démarrage).
export function backfillLegacyTeamIds() {
  for (const table of ['technicians', 'interventions', 'documents', 'notifications', 'push_subscriptions']) {
    db.prepare(`UPDATE ${table} SET team_id = ? WHERE team_id IS NULL`).run(LEGACY_TEAM_ID)
  }
  // Réglages existants ('company', 'region') : reclés en 'team_legacy:company'
  // etc. pour rejoindre le nouveau format préfixé par équipe.
  for (const key of ['company', 'region']) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    if (row) {
      db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(`${LEGACY_TEAM_ID}:${key}`, row.value)
      db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    }
  }
}

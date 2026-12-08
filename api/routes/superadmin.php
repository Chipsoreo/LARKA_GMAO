<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Routes : Super Administration (multi-tenant)
 *
 * Actions : superadmin_login/logout/me/status, superadmin_tenants,
 *           superadmin_tenant_save/delete, superadmin_provision,
 *           superadmin_test_db, superadmin_tenant_users, etc.
 */

// ══════════════════════════════════════════════════════════════════════════════
//  HELPERS D'AUTHENTIFICATION SUPER ADMIN
//  Définis tout en haut pour être disponibles dans TOUS les handlers ci-dessous
//  (un handler comme superadmin_me, plus haut dans le flux, peut les appeler).
// ══════════════════════════════════════════════════════════════════════════════

// ── Helper : vérifier authentification super admin ────────────────────────────
require_once __DIR__ . '/../SauvegardeSql.php';

if (!function_exists('require_superadmin')) {
    function require_superadmin(): void {
        if (empty($_SESSION['superadmin']['authenticated'])) {
            // Tentative d'appel d'une route super admin sans en avoir la
            // session : tracé (un compte de tenant qui sonde ces routes est un
            // signal d'alerte, jusqu'ici invisible).
            if (class_exists('SecurityLog')) {
                SecurityLog::audit('access_denied', [
                    'action'    => defined('LARKA_ACTION_COURANTE') ? LARKA_ACTION_COURANTE : '',
                    'login'     => (string)($_SESSION['user']['Login'] ?? ''),
                    'role'      => (string)($_SESSION['user']['Role'] ?? ''),
                    'reason'    => 'superadmin_requis',
                    'http_code' => 403,
                ]);
            }
            json_error('Accès réservé au super administrateur.', 403);
        }
    }
}

// ── Helper : le super admin courant est-il le compte PRINCIPAL (original) ? ────
// Seul ce compte a le droit de gérer (ajouter/supprimer) les autres comptes SA.
if (!function_exists('superadmin_is_primary')) {
    function superadmin_is_primary(): bool {
        if (empty($_SESSION['superadmin']['authenticated'])) return false;
        $main = TenantResolver::getSuperAdmin();
        if (!$main || empty($main['login'])) return false;
        $sessLogin = (string)($_SESSION['superadmin']['login'] ?? '');
        if ($sessLogin === '') return false;
        // Connexion locale : le login de session doit être le login principal.
        if (hash_equals((string)$main['login'], $sessLogin)) return true;
        // Connexion Microsoft / e-mail : on compare l'e-mail principal (insensible à la casse).
        $mainEmail = strtolower(trim((string)($main['email'] ?? '')));
        if ($mainEmail !== '' && strtolower($sessLogin) === $mainEmail) return true;
        return false;
    }
}

// ── Helper : exiger le super admin PRINCIPAL (gestion des comptes SA) ──────────
if (!function_exists('require_primary_superadmin')) {
    function require_primary_superadmin(): void {
        require_superadmin();
        if (!superadmin_is_primary()) {
            if (class_exists('SecurityLog')) {
                SecurityLog::audit('access_denied', [
                    'action'    => defined('LARKA_ACTION_COURANTE') ? LARKA_ACTION_COURANTE : '',
                    'login'     => 'superadmin:' . ($_SESSION['superadmin']['login'] ?? '?'),
                    'role'      => 'SuperAdmin',
                    'reason'    => 'superadmin_principal_requis',
                    'http_code' => 403,
                ]);
            }
            json_error('Seul le super administrateur principal peut ajouter ou supprimer des comptes Super Admin.', 403);
        }
    }
}

// ── Connexion Super Admin ─────────────────────────────────────────────────────
// Toute action POST du Super Admin peut changer un tenant (création, base,
// purge, suppression…) : la liste mise en cache 60 s ne doit pas survivre —
// un tenant tout juste corrigé restait affiché « Erreur » jusqu'à une minute.
if ($method === 'POST' && str_starts_with((string)$action, 'superadmin_')) {
    @unlink(__DIR__ . '/../../data/superadmin_tenants_cache.json');
}

if ($action === 'superadmin_login' && $method === 'POST') {
    $body = get_body();
    $login = trim($body['login'] ?? '');
    $password = $body['password'] ?? '';

    // Rate limiting
    $clientIp = client_ip();
    // Seuls les échecs comptent (voir check_rate_limit / rate_limit_noter).
    check_rate_limit('sa_login_' . $clientIp, 5, 600, false);

    if (!$login || !$password) json_error('Identifiant et mot de passe requis.');

    if (!TenantResolver::authenticateSuperAdmin($login, $password)) {
        rate_limit_noter('sa_login_' . $clientIp);
        // LES ÉCHECS DE CONNEXION SUPER ADMIN N'ÉTAIENT PAS TRACÉS (seuls
        // ceux des comptes de tenant l'étaient) — une attaque par force brute
        // sur le compte le plus puissant passait inaperçue.
        if (class_exists('SecurityLog')) {
            SecurityLog::audit('sa_login_failure', ['login' => $login, 'reason' => 'invalid_credentials']);
        }
        json_error('Identifiant ou mot de passe super admin incorrect.', 401);
    }

    if (session_status() === PHP_SESSION_ACTIVE) {
        session_regenerate_id(true);
    }

    $_SESSION['superadmin'] = [
        'login' => $login,
        'authenticated' => true,
        'ts' => time(),
        // Mot de passe de la connexion : changé depuis, la session tombe (api/index.php).
        'empreinte' => TenantResolver::empreinteSuperAdmin((string)(TenantResolver::superAdminParLogin($login)['mot_de_passe'] ?? '')),
    ];
    if (class_exists('SecurityLog')) {
        SecurityLog::audit('sa_login_success', ['login' => $login, 'oauth_provider' => 'local']);
    }

    json_ok([
        'login' => $login,
        'role' => 'SuperAdmin',
        'is_primary' => superadmin_is_primary(),
        'tenants' => array_keys(TenantResolver::getAllTenants()),
    ]);
}

// ── Connexion Super Admin via Microsoft OAuth ─────────────────────────────────
if ($action === 'superadmin_microsoft_url' && $method === 'GET') {
    if (!MICROSOFT_ENABLED || !MICROSOFT_CLIENT_ID) {
        json_error('Microsoft OAuth non configuré.');
    }
    $state = 'sa_' . bin2hex(random_bytes(16));
    $_SESSION['sa_oauth_state'] = $state;
    // Stocker aussi dans un fichier per-state (cross-session)
    $stateDir = __DIR__ . '/../../data/oauth_states';
    if (!is_dir($stateDir)) @mkdir($stateDir, 0700, true);
    if (!oauth_etat_autorise($stateDir)) json_error('Trop de tentatives de connexion. Réessayez dans quelques minutes.', 429);
    $nonceHash = oauth_nonce_emettre();   // liaison navigateur (anti login-CSRF)
    file_put_contents($stateDir . '/' . hash('sha256', $state) . '.json', json_encode(['state' => $state, 'ts' => time(), 'nonce' => $nonceHash]));

    $redirectUri = MICROSOFT_REDIRECT_URI;
    $params = http_build_query([
        'client_id'     => MICROSOFT_CLIENT_ID,
        'response_type' => 'code',
        'redirect_uri'  => $redirectUri,
        'scope'         => 'openid profile email User.Read',
        'response_mode' => 'query',
        'state'         => $state,
        'prompt'        => 'select_account',
    ]);
    json_ok(['url' => 'https://login.microsoftonline.com/' . MICROSOFT_TENANT_ID . '/oauth2/v2.0/authorize?' . $params]);
}

// ── Callback OAuth Super Admin (vérification après redirection) ───────────────
if ($action === 'superadmin_oauth_check' && $method === 'POST') {
    // FIX SÉCURITÉ (CRITIQUE) : ne JAMAIS accorder l'accès super-admin à
    // partir d'un email fourni dans le corps de la requête. L'identité est
    // toujours établie par le serveur après vérification Microsoft. Deux voies :
    //   (1) la session SA a déjà été posée par oauth/microsoft.php (même origine
    //       → même cookie de session) ;
    //   (2) un jeton à usage unique, écrit par le serveur, qui porte l'email
    //       VÉRIFIÉ (le client ne fournit que le jeton opaque).

    // ── Voie 1 : session déjà authentifiée côté serveur ──────────────────────
    if (!empty($_SESSION['superadmin']['authenticated'])) {
        json_ok([
            'login'      => $_SESSION['superadmin']['login'] ?? '',
            'role'       => 'SuperAdmin',
            'provider'   => $_SESSION['superadmin']['provider'] ?? 'microsoft',
            'is_primary' => superadmin_is_primary(),
            'tenants'    => array_keys(TenantResolver::getAllTenants()),
        ]);
    }

    // ── Voie 2 : jeton à usage unique émis par le serveur ────────────────────
    $clientIp = client_ip();
    check_rate_limit('sa_oauth_' . $clientIp, 10, 600);

    $body  = get_body();
    $token = trim($body['token'] ?? '');
    if ($token === '' || !preg_match('/^[a-f0-9]{48}$/', $token)) {
        json_error('Session OAuth invalide ou expirée. Veuillez réessayer.', 401);
    }

    $tokFile = __DIR__ . '/../../data/sa_oauth_result_' . $token . '.json';
    if (!is_file($tokFile)) {
        json_error('Session OAuth invalide ou expirée. Veuillez réessayer.', 401);
    }
    $data = json_decode((string)@file_get_contents($tokFile), true);
    @unlink($tokFile); // usage strictement unique

    $email = strtolower(trim($data['email'] ?? ''));
    if ($email === '' || (time() - (int)($data['ts'] ?? 0)) > 300) {
        json_error('Session OAuth invalide ou expirée. Veuillez réessayer.', 401);
    }

    // Re-vérifier côté serveur que cet email (vérifié par Microsoft) est autorisé.
    $authorized = false;
    foreach (TenantResolver::getSuperAdminEmails() as $allowed) {
        if (strtolower(trim((string)$allowed)) === $email) { $authorized = true; break; }
    }
    if (!$authorized) {
        json_error('Cet email n\'est pas autorisé comme super administrateur.', 403);
    }

    if (session_status() === PHP_SESSION_ACTIVE) {
        session_regenerate_id(true);
    }
    $_SESSION['superadmin'] = [
        'login'         => $email,
        'authenticated' => true,
        'provider'      => 'microsoft',
        'ts'            => time(),
    ];
    if (class_exists('SecurityLog')) {
        SecurityLog::audit('sa_login_success', ['login' => $email, 'oauth_provider' => 'microsoft']);
    }

    json_ok([
        'login'      => $email,
        'role'       => 'SuperAdmin',
        'provider'   => 'microsoft',
        'is_primary' => superadmin_is_primary(),
        'tenants'    => array_keys(TenantResolver::getAllTenants()),
    ]);
}

// ── Vérification session super admin ──────────────────────────────────────────
if ($action === 'superadmin_me' && $method === 'GET') {
    if (empty($_SESSION['superadmin']['authenticated'])) {
        json_error('Non authentifié en tant que super admin.', 401);
    }
    json_ok([
        'login' => $_SESSION['superadmin']['login'],
        'role' => 'SuperAdmin',
        'provider' => $_SESSION['superadmin']['provider'] ?? 'local',
        'is_primary' => superadmin_is_primary(),
        'tenants' => array_keys(TenantResolver::getAllTenants()),
    ]);
}

// ── Déconnexion Super Admin ───────────────────────────────────────────────────
if ($action === 'superadmin_logout' && $method === 'POST') {
    unset($_SESSION['superadmin'], $_SESSION['forced_tenant']);
    json_ok('Déconnecté du mode super admin.');
}

// ── Vérifier si le multi-tenant est activé ────────────────────────────────────
if ($action === 'superadmin_status' && $method === 'GET') {
    $sa = TenantResolver::getSuperAdmin();
    $hasSa = $sa !== null && !empty($sa['login']);
    $needsSetup = false;
    $isAuthenticated = !empty($_SESSION['superadmin']['authenticated']);
    // FIX SÉCURITÉ (F3) : ne JAMAIS révéler à un visiteur non authentifié que
    // le mot de passe super-admin par défaut est encore actif (password_verify du
    // défaut) — c'est une aide directe à la prise de contrôle. On n'expose sans
    // authentification que le cas « aucun super-admin configuré » (vrai premier
    // démarrage), nécessaire pour afficher l'assistant de configuration initiale.
    // Le paramètre ?check_setup n'ouvre plus cette divulgation.
    if (!$hasSa) {
        $needsSetup = true; // premier démarrage : aucun SA n'existe encore
    } elseif (!empty($sa['mot_de_passe'])
              && ($isAuthenticated || requete_locale() || (bool)(cfg('securite', 'allow_remote_setup') ?? false))) {
        // Détail « mot de passe par défaut » réservé au super-admin authentifié…
        // et à qui peut de toute façon faire la configuration initiale : depuis le
        // serveur lui-même (ou allow_remote_setup). Sans cela, une installation
        // neuve était sans issue : le registre est créé avec le mot de passe par
        // défaut, la connexion avec lui est refusée, et l'écran n'offrait jamais le
        // formulaire de configuration — sous Windows, poste et serveur ne font qu'un.
        $needsSetup = password_verify('SuperAdmin2025!', $sa['mot_de_passe']);
    }
    json_ok([
        'multi_tenant' => TenantResolver::isMultiTenant(),
        'has_superadmin' => $hasSa,
        'needs_setup' => $needsSetup,
        'current_tenant' => TenantResolver::getTenantPublicInfo(),
        'microsoft_enabled' => MICROSOFT_ENABLED && MICROSOFT_CLIENT_ID !== '',
    ]);
}

// ── Gestion des comptes Super Admin ──────────────────────────────────────────
if ($action === 'superadmin_accounts' && $method === 'GET') {
    require_superadmin();
    $accounts = TenantResolver::getAllSuperAdmins();
    $emails = TenantResolver::getSuperAdminEmails();
    // Ne pas exposer les mots de passe hashés
    $safe = array_map(fn($a) => [
        'login' => $a['login'],
        'email' => $a['email'] ?? '',
        'is_primary' => ($a['login'] === TenantResolver::getSuperAdmin()['login']),
    ], $accounts);
    json_ok([
        'accounts' => $safe,
        'microsoft_emails' => $emails,
        // Indique si la session courante est le compte principal (seul habilité
        // à gérer les comptes SA). Permet au front de masquer les boutons.
        'current_is_primary' => superadmin_is_primary(),
    ]);
}

if ($action === 'superadmin_account_add' && $method === 'POST') {
    require_primary_superadmin();
    $body = get_body();
    $login = trim($body['login'] ?? '');
    $password = $body['password'] ?? '';
    $email = trim($body['email'] ?? '');
    if (!$login || !$password) json_error('Login et mot de passe requis.');
    if (strlen($password) < 8) json_error('Le mot de passe doit contenir au moins 8 caractères.');
    if (strlen($login) < 3) json_error('Le login doit contenir au moins 3 caractères.');
    if (($faible = LarkaProduction::motDePasseFaible((string)$password, (string)$login)) !== null) json_error($faible);
    // Caractères autorisés pour le login
    if (!preg_match('/^[a-zA-Z0-9._@-]+$/', $login)) json_error('Le login contient des caractères non autorisés.');
    $hashed = password_hash($password, PASSWORD_BCRYPT, ['cost' => 12]);
    $ok = TenantResolver::addSuperAdminAccount($login, $hashed, $email);
    if (!$ok) json_error('Ce login existe déjà.');
    json_ok('Compte ajouté.');
}

if ($action === 'superadmin_account_remove' && $method === 'POST') {
    require_primary_superadmin();
    $body = get_body();
    $login = trim($body['login'] ?? '');
    if (!$login) json_error('Login requis.');
    // Empêcher la suppression du compte principal
    $main = TenantResolver::getSuperAdmin();
    if ($main && $main['login'] === $login) json_error('Impossible de supprimer le compte principal.');
    TenantResolver::removeSuperAdminAccount($login);
    json_ok('Compte supprimé.');
}

// ── Lister tous les tenants ───────────────────────────────────────────────────
if ($action === 'superadmin_tenants' && $method === 'GET') {
    require_superadmin();

    // ── Cache court (60s) pour éviter de re-tester toutes les DB à chaque
    //    appel. Si l'utilisateur force un refresh, il peut passer ?fresh=1.
    //    Le cache est stocké dans data/cache_assistant (déjà writable) pour
    //    éviter de créer un nouveau dossier.
    $cacheDir  = realpath(__DIR__ . '/../../data') ?: (__DIR__ . '/../../data');
    $cacheFile = $cacheDir . '/superadmin_tenants_cache.json';
    $fresh     = !empty($_GET['fresh']);
    if (!$fresh && is_file($cacheFile)) {
        $age = time() - filemtime($cacheFile);
        if ($age < 60) {
            $data = json_decode(@file_get_contents($cacheFile), true);
            if (is_array($data)) {
                // Ajouter un flag indiquant que ça vient du cache
                json_ok($data);
            }
        }
    }

    $tenants = TenantResolver::getAllTenants();
    $result = [];

    // FIX "RESTE EN CHARGEMENT" : budget de temps global. Même avec un
    //   connect_timeout par base, plusieurs tenants injoignables pourraient
    //   cumuler. Au-delà de ce budget, on cesse de TESTER la connectivité des
    //   tenants restants (statut 'unknown') et on renvoie quand même la liste :
    //   la page s'affiche, l'utilisateur peut cliquer « Rafraîchir » au besoin.
    $deadline = microtime(true) + 12.0;

    foreach ($tenants as $key => $tenant) {
        // Tester la connectivité DB
        $dbStatus = 'unknown';
        $dbErreur = null;
        $dbAvert = null;
        $dbSize = null;
        $userCount = null;
        $budgetDepasse = (microtime(true) > $deadline);
        try {
            $dbCfg = $tenant['base_de_donnees'] ?? null;
            if ($dbCfg) {
                $driver = $dbCfg['driver'] ?? 'sqlite';
                if ($driver === 'sqlite') {
                    $path = $dbCfg['path'] ?? '';
                    if (!larka_chemin_absolu($path)) $path = __DIR__ . '/../../' . $path;
                    if (file_exists($path)) {
                        $dbStatus = 'ok';
                        $dbSize = filesize($path);   // taille du fichier .db
                        // Comptage SQLite : ouverture directe sans booter Database
                        if (!$budgetDepasse) {
                            try {
                                $pdo = new PDO('sqlite:' . $path);
                                $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
                                $userCount = (int) $pdo->query("SELECT COUNT(*) FROM Utilisateurs WHERE Actif=1")->fetchColumn();
                                $pdo = null;
                            } catch (\Exception $e) { $dbStatus = 'schema'; /* fichier présent, tables absentes */ }
                        }
                    } else {
                        $dbStatus = 'missing';
                    }
                } elseif ($budgetDepasse) {
                    // Budget dépassé : on ne tente pas la connexion réseau.
                    $dbStatus = 'unknown';
                } else {
                    // Tester la connexion PG/MySQL avec un timeout court.
                    // FIX "CHARGE À L'INFINI" : PostgreSQL IGNORE PDO::ATTR_TIMEOUT
                    //   à la connexion → on borne via connect_timeout dans le DSN.
                    $dsn = ($driver === 'pgsql')
                        ? sprintf('pgsql:host=%s;port=%d;dbname=%s;connect_timeout=2', $dbCfg['host'] ?? '127.0.0.1', $dbCfg['port'] ?? 5432, $dbCfg['dbname'] ?? 'gmao')
                        : sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $dbCfg['host'] ?? '127.0.0.1', $dbCfg['port'] ?? 3306, $dbCfg['dbname'] ?? 'gmao');
                    $testPdo = new PDO($dsn, $dbCfg['user'] ?? '', $dbCfg['password'] ?? '', [
                        PDO::ATTR_TIMEOUT => 2,
                        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                    ]);
                    $dbStatus = 'ok';
                    if ($driver === 'pgsql') $dbAvert = TenantResolver::avertissementCollation($testPdo, (string)($dbCfg['dbname'] ?? ''));
                    try {
                        $userCount = (int) $testPdo->query("SELECT COUNT(*) FROM Utilisateurs WHERE Actif=1")->fetchColumn();
                    } catch (\Exception $e) {
                        // Pour PG, la casse des noms de tables peut différer
                        try {
                            $userCount = (int) $testPdo->query('SELECT COUNT(*) FROM "utilisateurs" WHERE "actif"=1')->fetchColumn();
                        } catch (\Exception $e2) { $dbStatus = 'schema'; /* connecté, mais tables absentes */ }
                    }
                    // FIX "POIDS DU DRIVER" : la taille n'était calculée que pour
                    //   SQLite. On la calcule aussi pour PostgreSQL et MySQL afin que
                    //   la colonne « Taille » ne reste pas sur « — ».
                    try {
                        if ($driver === 'pgsql') {
                            $dbName = $dbCfg['dbname'] ?? 'gmao';
                            $stmt = $testPdo->prepare("SELECT pg_database_size(?)");
                            $stmt->execute([$dbName]);
                            $dbSize = (int) $stmt->fetchColumn();
                        } else { // mysql / mariadb
                            $dbName = $dbCfg['dbname'] ?? 'gmao';
                            $stmt = $testPdo->prepare("SELECT COALESCE(SUM(data_length + index_length),0) FROM information_schema.tables WHERE table_schema = ?");
                            $stmt->execute([$dbName]);
                            $dbSize = (int) $stmt->fetchColumn();
                        }
                    } catch (\Exception $e) { /* taille indisponible : on laisse null */ }
                    $testPdo = null;
                }
            }
        } catch (\Exception $e) {
            $dbStatus = 'error';
            $dbErreur = preg_replace('/^SQLSTATE\[\w+\] \[\d+\] /', '', $e->getMessage());
            if ((str_contains($dbErreur, 'does not exist') && str_contains($dbErreur, 'database'))
                || (str_contains($dbErreur, "n'existe pas") && str_contains($dbErreur, 'base de données'))) {
                $dbErreur = "la base « " . ($dbCfg['dbname'] ?? '') . " » n'existe pas sur le serveur (ouvrez le tenant, « Tester », puis enregistrez).";
            } elseif (str_contains($dbErreur, 'password authentication failed') || str_contains($dbErreur, 'authentification par mot de passe')) {
                $dbErreur = "mot de passe refusé pour « " . ($dbCfg['user'] ?? '') . " ».";
            }
        }

        $result[$key] = [
            'key' => $key,
            'nom' => $tenant['nom'] ?? $key,
            'actif' => $tenant['actif'] ?? true,
            'domaines_web' => $tenant['domaines_web'] ?? [],
            'domaines_email' => $tenant['domaines_email'] ?? [],
            'emails_exceptions' => $tenant['emails_exceptions'] ?? [],
            'base_de_donnees' => [
                'driver' => $tenant['base_de_donnees']['driver'] ?? 'sqlite',
                'path' => $tenant['base_de_donnees']['path'] ?? '',
                'host' => $tenant['base_de_donnees']['host'] ?? '',
                'port' => $tenant['base_de_donnees']['port'] ?? '',
                'dbname' => $tenant['base_de_donnees']['dbname'] ?? '',
                'user' => $tenant['base_de_donnees']['user'] ?? '',
                // NE PAS retourner le mot de passe
            ],
            'couleur' => $tenant['couleur'] ?? '#3b82f6',
            'db_status' => $dbStatus,
            'db_erreur' => $dbErreur,
            'db_avertissement' => $dbAvert,
            'db_size' => $dbSize,
            'user_count' => $userCount,
        ];
    }

    // Écrire le cache
    @file_put_contents($cacheFile, json_encode($result, JSON_UNESCAPED_UNICODE));

    json_ok($result);
}

// ── Ajouter / modifier un tenant ──────────────────────────────────────────────
if ($action === 'superadmin_tenant_save' && $method === 'POST') {
    require_superadmin();
    $body = get_body();

    $key = trim($body['key'] ?? '');
    if (!$key) json_error('Clé du tenant requise.');
    if (!preg_match('/^[a-z0-9_.-]+$/', $key)) json_error('Clé invalide (a-z, 0-9, _, ., - uniquement).');

    $tenant = [
        'nom' => trim($body['nom'] ?? $key),
        'actif' => (bool)($body['actif'] ?? true),
        'domaines_web' => array_filter(array_map('trim', $body['domaines_web'] ?? [])),
        'domaines_email' => TenantResolver::normaliserDomainesEmail($body['domaines_email'] ?? [])[0],
        // Exceptions nominatives : adresses complètes autorisées en plus des domaines.
        'emails_exceptions' => TenantResolver::normalizeEmailExceptions($body['emails_exceptions'] ?? []),
        'base_de_donnees' => [],
        // Couleur réinjectée telle quelle dans des styles : hex strict, sinon défaut.
        'couleur' => (is_string($body['couleur'] ?? null) && preg_match('/^#[0-9a-fA-F]{6}$/', $body['couleur'])) ? $body['couleur'] : '#3b82f6',
    ];

    // Domaines e-mail : OBLIGATOIRES. C'est par eux qu'une connexion avec une
    // adresse (et la connexion Microsoft / Google) trouve son organisation ;
    // un tenant sans domaine ne recevait que les comptes créés à la main, et
    // une adresse de l'entreprise y était refusée (« Aucune organisation
    // trouvée pour le domaine »). « * » : toutes les adresses.
    [, $_refus] = TenantResolver::normaliserDomainesEmail($body['domaines_email'] ?? []);
    if ($_refus) {
        json_error('Domaine e-mail invalide : ' . implode(', ', array_slice($_refus, 0, 5))
            . ' — attendu : un domaine comme « entreprise.fr » (sans adresse), ou « * » pour toutes les adresses.');
    }
    if ($tenant['domaines_email'] === []) {
        json_error('Domaine e-mail requis : indiquez au moins le domaine des adresses de cette organisation '
            . '(ex. entreprise.fr), ou « * » pour accepter toutes les adresses.');
    }

    // Config sauvegarde par tenant
    if (isset($body['sauvegarde']) && is_array($body['sauvegarde'])) {
        $sv = $body['sauvegarde'];
        $tenant['sauvegarde'] = [
            'actif'              => (bool)($sv['actif'] ?? false),
            'intervalle_minutes' => max(1, (int)($sv['intervalle_minutes'] ?? 360)),
            'garder'             => max(1, (int)($sv['garder'] ?? 30)),
            'compresser'         => (bool)($sv['compresser'] ?? true),
            'dossier'            => trim($sv['dossier'] ?? 'data/backups'),
        ];
    }

    // Config DB
    $dbDriver = $body['db_driver'] ?? 'sqlite';
    $tenant['base_de_donnees']['driver'] = $dbDriver;

    if ($dbDriver === 'sqlite') {
        $dbPath = trim($body['db_path'] ?? '');
        if (!$dbPath) $dbPath = 'data/tenant_' . $key . '.db';
        $tenant['base_de_donnees']['path'] = $dbPath;
    } else {
        $tenant['base_de_donnees']['host'] = trim($body['db_host'] ?? '127.0.0.1');
        $tenant['base_de_donnees']['port'] = (int)($body['db_port'] ?? ($dbDriver === 'pgsql' ? 5432 : 3306));
        $dbName = trim($body['db_dbname'] ?? '');
        if ($dbName === '') {
            json_error('Nom de la base de données requis pour ' . strtoupper($dbDriver) . '.');
        }
        $tenant['base_de_donnees']['dbname'] = $dbName;
        $tenant['base_de_donnees']['user'] = trim($body['db_user'] ?? '');
        // Mot de passe : garder l'ancien si non fourni
        $newPass = $body['db_password'] ?? null;
        if ($newPass !== null && $newPass !== '') {
            $tenant['base_de_donnees']['password'] = $newPass;
        } else {
            // Récupérer l'ancien
            $existing = TenantResolver::getAllTenants()[$key] ?? null;
            if ($existing) {
                $tenant['base_de_donnees']['password'] = $existing['base_de_donnees']['password'] ?? '';
            }
        }
        if ($dbDriver === 'pgsql') {
            $tenant['base_de_donnees']['sslmode'] = $body['db_sslmode'] ?? 'prefer';
        }
    }

    // Garde-fous AVANT tout enregistrement (et donc avant un éventuel
    // force_drop, qui détruirait la base désignée) — voir _sa_base_partagee().
    if ($dbDriver === 'sqlite' && !_sa_chemin_sqlite_valide((string)$tenant['base_de_donnees']['path'])) {
        json_error('Chemin SQLite refusé : un fichier .db, .sqlite ou .sqlite3, placé sous data/ '
            . '(ou hors du dossier de l\'application) est attendu.');
    }
    $_conflitBase = _sa_base_partagee($key, $tenant['base_de_donnees'], false);
    if ($_conflitBase !== null) {
        json_error("Base refusée : $_conflitBase. Chaque tenant doit disposer de sa propre base.", 409);
    }
    // force_drop sur la base PRINCIPALE : jamais (le tenant peut la désigner,
    // mais pas la détruire d'un clic).
    if (!empty($body['force_drop'])
        && _sa_identite_base($tenant['base_de_donnees'])
           === _sa_identite_base(is_array(cfg('base_de_donnees')) ? cfg('base_de_donnees') : ['driver' => 'sqlite', 'path' => 'data/gmao.db'])) {
        json_error('Suppression refusée : cette base est la base principale de l\'installation (config.json).', 409);
    }

    // PostgreSQL : vérifier AVANT d'enregistrer que Larka pourra créer la base
    // (ou y créer ses tables). Sans cela, « Tester » répondait OK, le tenant
    // était enregistré, puis restait en erreur. Contrôle fait pour un nouveau
    // tenant, un changement de base, ou une recréation (force_drop) ; une
    // simple modification (nom, domaines) d'un tenant existant n'est pas
    // bloquée par une base momentanément injoignable.
    if ($dbDriver === 'pgsql') {
        $_avant = TenantResolver::getAllTenants()[$key] ?? null;
        $_change = !$_avant
            || _sa_identite_base($_avant['base_de_donnees'] ?? []) !== _sa_identite_base($tenant['base_de_donnees'])
            || ($_avant['base_de_donnees']['user'] ?? '') !== ($tenant['base_de_donnees']['user'] ?? '')
            || (string)($body['db_password'] ?? '') !== '';
        if ($_change || !empty($body['force_drop'])) {
            $_diag = TenantResolver::diagnosticPg($tenant['base_de_donnees'], !empty($body['force_drop']));
            if (!$_diag['ok']) json_error('Tenant non enregistré. ' . $_diag['message']);
        }
    }

    $ok = TenantResolver::upsertTenant($key, $tenant);
    if (!$ok) json_error('Erreur lors de la sauvegarde du tenant.');

    // ── Force drop optionnel AVANT le provisionnement ───────────────────
    // Si l'utilisateur a coché "Supprimer la base existante et la recréer",
    // on supprime physiquement la base (et les comptes locaux associés)
    // avant que provisionDatabase() ne s'exécute. C'est important quand
    // l'utilisateur veut vraiment repartir d'une base totalement vide,
    // typiquement après un DROP DATABASE manuel qui a échoué silencieusement.
    $forceDrop = (bool)($body['force_drop'] ?? false);
    if ($forceDrop && $dbDriver !== 'sqlite') {
        // PG / MariaDB : DROP DATABASE forcé
        try {
            $dbCfg = $tenant['base_de_donnees'];
            $host = $dbCfg['host'];
            $port = $dbCfg['port'];
            $dbn  = $dbCfg['dbname'];
            $usr  = $dbCfg['user'];
            $pwd  = $dbCfg['password'] ?? '';

            if ($dbDriver === 'pgsql') {
                $adminDsn = sprintf('pgsql:host=%s;port=%d;dbname=postgres;sslmode=%s;connect_timeout=5',
                    $host, $port, $dbCfg['sslmode'] ?? 'prefer');
                $adminPdo = new PDO($adminDsn, $usr, $pwd, [PDO::ATTR_TIMEOUT => 5]);
                $adminPdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
                // Tuer les connexions actives avant le DROP
                $kill = $adminPdo->prepare(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                     WHERE datname = ? AND pid <> pg_backend_pid()"
                );
                $kill->execute([$dbn]);
                $adminPdo->exec('DROP DATABASE IF EXISTS ' . TenantResolver::identifiantSql($dbn, 'pgsql'));
            } else {
                $adminDsn = sprintf('mysql:host=%s;port=%d;charset=utf8mb4', $host, $port);
                $adminPdo = new PDO($adminDsn, $usr, $pwd);
                $adminPdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
                $adminPdo->exec('DROP DATABASE IF EXISTS ' . TenantResolver::identifiantSql($dbn, 'mysql'));
            }
        } catch (\Throwable $e) {
            json_ok(['key' => $key, 'avertissement' => true,
                'message' => "Tenant sauvegardé mais suppression de la base échouée : " . $e->getMessage()
                    . " — Vérifiez les connexions actives puis utilisez le bouton « Purger »."]);
        }
    } elseif ($forceDrop && $dbDriver === 'sqlite') {
        // SQLite : supprimer le fichier (et ses fichiers WAL/SHM/journal associés)
        try {
            $dbPath = $tenant['base_de_donnees']['path'] ?? '';
            if (!larka_chemin_absolu($dbPath)) $dbPath = __DIR__ . '/../../' . $dbPath;
            foreach ([$dbPath, $dbPath . '-wal', $dbPath . '-shm', $dbPath . '-journal'] as $f) {
                if (is_file($f)) @unlink($f);
            }
        } catch (\Throwable $_) {}
    }
    // Si force_drop, nettoyer aussi les comptes locaux enregistrés sur ce tenant
    // (sinon des logins resteraient enregistrés sans utilisateur correspondant en base).
    if ($forceDrop) {
        try {
            $localLogins = TenantResolver::getLocalAccountsForTenant($key);
            foreach ($localLogins as $login) {
                TenantResolver::unregisterLocalAccount($login);
            }
        } catch (\Throwable $_) {}

        // Nettoyer les fichiers sentinelle de schéma (data/.schema/*.flag).
        // Ces flags court-circuitent initTables() s'ils sont présents et à jour.
        // Sans ce nettoyage, après un DROP DATABASE le code croirait que le
        // schéma est déjà en place et NE recréerait PAS les tables — provoquant
        // l'erreur "relation Utilisateurs does not exist" au premier accès.
        // Le hash sentinelle dépend de spl_object_id() qui change à chaque
        // instance PDO, donc impossible de cibler précisément : on vide tout.
        try {
            $sentinelDir = __DIR__ . '/../../data/.schema';
            if (is_dir($sentinelDir)) {
                foreach (glob($sentinelDir . '/*.flag') ?: [] as $flag) {
                    @unlink($flag);
                }
            }
        } catch (\Throwable $_) {}
    }

    // Provisionner la DB automatiquement (SQLite: fichier, PG: CREATE DATABASE, MariaDB: idem)
    $provision = TenantResolver::provisionDatabase($key);
    $provisionMsg = $provision['message'] ?? '';
    if (!$provision['success']) {
        json_ok(['key' => $key, 'avertissement' => true, 'message' => "Tenant enregistré, mais sa base n'a pas pu être préparée : {$provisionMsg}"]);
    }

    // Tables créées dès maintenant, compte gestionnaire ou non : sinon la base
    // restait vide jusqu'au premier accès, et un défaut de droits n'apparaissait
    // qu'à ce moment-là.
    try {
        (new Database($tenant['base_de_donnees']))->ensureFullSchema();
    } catch (\Throwable $e) {
        json_ok(['key' => $key, 'avertissement' => true, 'message' => "Tenant enregistré, mais les tables n'ont pas pu être créées : " . $e->getMessage()]);
    }

    // Créer le compte admin local si demandé
    $adminLogin = trim($body['admin_login'] ?? '');
    $adminPassword = $body['admin_password'] ?? '';
    if ($adminLogin && $adminPassword) {
        // Vérifier doublon cross-tenant dans le registre centralisé
        if (TenantResolver::isLoginTaken($adminLogin)) {
            $existingTk = TenantResolver::resolveLocalAccount($adminLogin);
            if ($existingTk !== $key) {
                $existingNom = (TenantResolver::getAllTenants()[$existingTk]['nom'] ?? $existingTk);
                json_ok(['key' => $key, 'avertissement' => true, 'message' => "Tenant créé, mais le login \"{$adminLogin}\" existe déjà dans \"{$existingNom}\". Compte admin non créé."]);
            }
        }

        try {
            $tenantDb = new Database($tenant['base_de_donnees']);

            // Forcer la création du schéma complet AVANT d'ajouter l'admin.
            // Si la base vient d'être créée (force_drop OU base toute neuve)
            // et qu'un sentinelle traîne, le constructeur peut sauter initTables()
            // → la table Utilisateurs n'existe pas → INSERT échoue.
            // ensureFullSchema() relance toutes les CREATE TABLE IF NOT EXISTS
            // de manière idempotente : c'est ceinture + bretelles.
            $tenantDb->ensureFullSchema();

            // FIX PERFS : lookup direct par login au lieu de tirer toute
            // la table puis foreach. O(1) avec l'index idx_utilisateurs_login.
            $loginExists = $tenantDb->findUtilisateurByLogin($adminLogin) !== null;
            if (!$loginExists) {
                $tenantDb->addUtilisateur([
                    'nom'       => trim($body['admin_nom'] ?? 'Admin'),
                    'prenom'    => trim($body['admin_prenom'] ?? 'Super'),
                    'login'     => $adminLogin,
                    'email'     => trim($body['admin_email'] ?? $adminLogin),
                    'tel'       => '',
                    'motDePasse'=> $adminPassword,
                    'role'      => 'Gestionnaire',
                    'provider'  => 'local',
                ]);
                // Enregistrer dans le registre centralisé
                TenantResolver::registerLocalAccount($adminLogin, $key);
            }
        } catch (\Throwable $e) {
            json_ok(['key' => $key, 'avertissement' => true, 'message' => 'Tenant sauvegardé, mais erreur compte admin : ' . $e->getMessage()]);
        }
    }

    json_ok(['key' => $key, 'message' => 'Tenant sauvegardé.']);
}

// ── Lister les comptes d'un tenant ────────────────────────────────────────────
if ($action === 'superadmin_tenant_users' && $method === 'GET') {
    require_superadmin();
    $key = trim($_GET['key'] ?? '');
    if (!$key) json_error('Clé du tenant requise.');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    try {
        $tenantDb = new Database($tenants[$key]['base_de_donnees']);
        $users = $tenantDb->getAllUtilisateurs();
        json_ok($users);
    } catch (\Throwable $e) {
        json_error('Impossible de lire les utilisateurs : ' . $e->getMessage());
    }
}

// ── Créer / modifier un compte dans un tenant ─────────────────────────────────
if ($action === 'superadmin_tenant_user_save' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $key = trim($body['tenant_key'] ?? '');
    if (!$key) json_error('Clé du tenant requise.');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    $login = trim($body['login'] ?? '');
    if (!$login) json_error('Login requis.');
    $provider = $body['provider'] ?? 'local';

    // ── Vérification doublon cross-tenant (comptes locaux uniquement) ─────────
    if ($provider === 'local') {
        $userId = (int)($body['id'] ?? 0);
        if ($userId > 0) {
            // Modification : vérifier si le nouveau login n'est pas pris par un autre tenant
            // Récupérer l'ancien login pour savoir s'il a changé
            $oldLogin = $body['old_login'] ?? $login;
            if (strtolower($oldLogin) !== strtolower($login)) {
                if (TenantResolver::isLoginTakenByOther($login, $key)) {
                    json_error("Le login \"{$login}\" est déjà utilisé dans un autre tenant.");
                }
            }
        } else {
            // Création : vérifier que le login n'existe nulle part
            if (TenantResolver::isLoginTaken($login)) {
                $existingTenant = TenantResolver::resolveLocalAccount($login);
                $existingNom = $tenants[$existingTenant]['nom'] ?? $existingTenant;
                json_error("Le login \"{$login}\" est déjà utilisé dans le tenant \"{$existingNom}\".");
            }
        }
    }

    try {
        $tenantDb = new Database($tenants[$key]['base_de_donnees']);
        $userId = (int)($body['id'] ?? 0);

        $userData = [
            'nom'       => trim($body['nom'] ?? ''),
            'prenom'    => trim($body['prenom'] ?? ''),
            'login'     => $login,
            'email'     => trim($body['email'] ?? ''),
            'tel'       => trim($body['tel'] ?? ''),
            'service'   => trim($body['service'] ?? ''),
            'poste'     => trim($body['poste'] ?? ''),
            'role'      => $body['role'] ?? 'Gestionnaire',
            'provider'  => $provider,
            'actif'     => (int)($body['actif'] ?? 1),
        ];

        if (!empty($body['motDePasse'])) {
            $userData['motDePasse'] = $body['motDePasse'];
        }

        if ($userId > 0) {
            // Si le login a changé, mettre à jour le registre
            $oldLogin = $body['old_login'] ?? $login;
            $tenantDb->updateUtilisateur($userId, $userData);
            if ($provider === 'local') {
                if (strtolower($oldLogin) !== strtolower($login)) {
                    TenantResolver::renameLocalAccount($oldLogin, $login, $key);
                }
            }
            json_ok(['message' => 'Utilisateur mis à jour.']);
        } else {
            if (empty($body['motDePasse'])) json_error('Mot de passe requis pour un nouveau compte.');
            $newId = $tenantDb->addUtilisateur($userData);
            // Enregistrer dans le registre centralisé
            if ($provider === 'local') {
                TenantResolver::registerLocalAccount($login, $key);
            }
            json_ok(['id' => $newId, 'message' => 'Utilisateur créé.']);
        }
    } catch (\Throwable $e) {
        json_error('Erreur : ' . $e->getMessage());
    }
}

// ── Supprimer un compte dans un tenant ────────────────────────────────────────
if ($action === 'superadmin_tenant_user_delete' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $key = trim($body['tenant_key'] ?? '');
    $userId = (int)($body['user_id'] ?? 0);
    if (!$key || !$userId) json_error('Tenant et ID utilisateur requis.');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    try {
        $tenantDb = new Database($tenants[$key]['base_de_donnees']);
        // Récupérer le login AVANT suppression pour le retirer du registre
        // FIX PERFS : lookup direct au lieu de scanner toute la table.
        $userToRemove = $tenantDb->findLocalUtilisateurById($userId);
        $loginToRemove = $userToRemove['Login'] ?? null;
        $tenantDb->deleteUtilisateur($userId);
        if ($loginToRemove) {
            TenantResolver::unregisterLocalAccount($loginToRemove);
        }
        json_ok(['message' => 'Utilisateur supprimé.']);
    } catch (\Throwable $e) {
        json_error('Erreur : ' . $e->getMessage());
    }
}

// ── Supprimer un tenant ───────────────────────────────────────────────────────
if ($action === 'superadmin_tenant_delete' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $key = trim($body['key'] ?? '');
    if (!$key) json_error('Clé du tenant requise.');
    if ($key === 'default') json_error('Impossible de supprimer le tenant par défaut.');

    $dbSuppr = ['driver' => null, 'details' => null, 'erreurs' => []];

    // Récupérer la config BDD du tenant avant de le retirer du registre,
    // et nettoyer les comptes locaux liés dans le registre des super-admins.
    $tenantCfgDb = null;
    try {
        $tenants = TenantResolver::getAllTenants();
        if (isset($tenants[$key]) && isset($tenants[$key]['base_de_donnees'])) {
            $tenantCfgDb = $tenants[$key]['base_de_donnees'];
            // Nettoyer le registre des comptes locaux liés à ce tenant
            // ÉTAPE A : essayer via la BDD du tenant (méthode normale).
            // Pas sur une base PARTAGÉE : ses comptes appartiennent aussi à un
            // autre tenant (ou à l'installation), et les désinscrire du registre
            // les empêcherait de se connecter. L'étape B suffit alors.
            if (_sa_base_partagee($key, $tenantCfgDb) === null) try {
                $tenantDb = new Database($tenantCfgDb);
                $users = $tenantDb->getAllUtilisateurs();
                foreach ($users as $u) {
                    if (($u['Provider'] ?? 'local') === 'local' && !empty($u['Login'])) {
                        TenantResolver::unregisterLocalAccount($u['Login']);
                    }
                }
                unset($tenantDb);
            } catch (\Throwable $e) {
                // La DB du tenant peut être inaccessible — on continue quand même
            }
            // ÉTAPE B : fallback — purger le registre par tenant_key, peu importe l'état de la BDD
            // (couvre le cas où la BDD a été purgée / supprimée / corrompue avant)
            try {
                $regLogins = TenantResolver::getLocalAccountsForTenant($key);
                foreach ($regLogins as $login) {
                    TenantResolver::unregisterLocalAccount($login);
                }
            } catch (\Throwable $_) {}
        }
    } catch (\Throwable $_) {}

    // Nettoyer forced_tenant si c'est le tenant actif
    if (($_SESSION['forced_tenant'] ?? '') === $key) {
        unset($_SESSION['forced_tenant'], $_SESSION['user']);
    }

    // ── Supprimer physiquement la BDD du tenant ───────────────────────────────
    // SQLite : supprimer le fichier .db (+ fichiers -wal / -shm éventuels)
    // PG/MariaDB : DROP de toutes les tables du schéma (on ne DROP pas la base
    // elle-même car ça nécessiterait des privilèges admin et la config serait
    // à refaire en cas de recréation ultérieure du tenant).
    // Base partagée (principale, registre, autre tenant) ou chemin hors des
    // bornes : on retire le tenant du registre mais on NE DÉTRUIT PAS la base.
    $_baseProtegee = is_array($tenantCfgDb) ? _sa_base_partagee($key, $tenantCfgDb) : null;
    if ($_baseProtegee === null && is_array($tenantCfgDb)
        && ($tenantCfgDb['driver'] ?? 'sqlite') === 'sqlite'
        && !_sa_chemin_sqlite_valide((string)($tenantCfgDb['path'] ?? ''))) {
        $_baseProtegee = 'son chemin n\'est pas un fichier de base autorisé';
    }
    if ($_baseProtegee !== null) {
        $dbSuppr['driver']  = $tenantCfgDb['driver'] ?? 'sqlite';
        $dbSuppr['details'] = "Base CONSERVÉE : $_baseProtegee.";
        if (class_exists('SecurityLog')) {
            SecurityLog::audit('sa_action', [
                'target_action' => 'tenant_delete_base_conservee',
                'target_tenant' => $key, 'reason' => $_baseProtegee,
            ]);
        }
        $tenantCfgDb = null;   // court-circuite la destruction ci-dessous
    }

    if (is_array($tenantCfgDb)) {
        $driverSup = $tenantCfgDb['driver'] ?? 'sqlite';
        $dbSuppr['driver'] = $driverSup;
        try {
            if ($driverSup === 'sqlite') {
                $dbPath = _sa_resolve_path($tenantCfgDb['path'] ?? '');
                if ($dbPath && is_file($dbPath)) {
                    // Sentinelle de schéma invalidée : sinon un tenant recréé
                    // sur ce chemin hériterait d'un drapeau « à jour ».
                    try { (new \Database($tenantCfgDb))->invalidateSchemaSentinel(); } catch (\Throwable $_) {}
                    foreach ([$dbPath, $dbPath . '-wal', $dbPath . '-shm', $dbPath . '-journal'] as $f) {
                        if (is_file($f)) @unlink($f);
                    }
                    $dbSuppr['details'] = 'Fichier SQLite supprimé : ' . basename($dbPath);
                } else {
                    $dbSuppr['details'] = 'Fichier SQLite introuvable (déjà absent) — rien à supprimer.';
                }
            } else {
                // PG / MariaDB : purge du schéma via la même logique que l'import
                try {
                    $dbDel = new \Database($tenantCfgDb);
                    _sa_purge_database($dbDel->getPdo(), $driverSup);
                    $dbDel->invalidateSchemaSentinel(); // éviter un flag orphelin « à jour »
                    unset($dbDel);
                    $dbSuppr['details'] = 'Toutes les tables du schéma ont été supprimées (DROP CASCADE).';
                } catch (\Throwable $e) {
                    $dbSuppr['erreurs'][] = 'Purge ' . strtoupper($driverSup) . ' : ' . $e->getMessage();
                }
            }
        } catch (\Throwable $e) {
            $dbSuppr['erreurs'][] = $e->getMessage();
        }
    }

    $ok = TenantResolver::deleteTenant($key);
    if (!$ok) json_error('Erreur lors de la suppression du tenant (sa BDD a peut-être déjà été purgée).');

    json_ok([
        'message'   => $_baseProtegee !== null
            ? 'Tenant supprimé (comptes locaux retirés du registre). Base de données CONSERVÉE : ' . $_baseProtegee . '.'
            : 'Tenant supprimé (comptes locaux retirés du registre, base de données détruite).',
        'bdd'       => $dbSuppr,
    ]);
}

// ── Purger la base d'un tenant (vide la BDD mais garde le tenant) ─────────────
if ($action === 'superadmin_tenant_purge_db' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $key = trim($body['key'] ?? '');
    if ($key === '') json_error('Clé tenant manquante.');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key]) || !isset($tenants[$key]['base_de_donnees'])) {
        json_error('Tenant introuvable : ' . $key);
    }
    $tenantCfgDb = $tenants[$key]['base_de_donnees'];
    $driverSup = $tenantCfgDb['driver'] ?? 'sqlite';

    // Purger une base partagée viderait celle de l'installation, du registre
    // ou d'un autre client : refus net (voir _sa_base_partagee()).
    $_partage = _sa_base_partagee($key, $tenantCfgDb);
    if ($_partage === null && $driverSup === 'sqlite'
        && !_sa_chemin_sqlite_valide((string)($tenantCfgDb['path'] ?? ''))) {
        $_partage = 'son chemin n\'est pas un fichier de base autorisé';
    }
    if ($_partage !== null) {
        json_error("Purge refusée : $_partage.", 409);
    }

    $result = ['driver' => $driverSup, 'message' => '', 'erreurs' => [], 'comptesLocauxNettoyes' => 0];

    // ─── ÉTAPE 1 : Nettoyer le registre des comptes locaux du tenant ───
    // Important AVANT la purge : sinon les logins resteraient enregistrés
    // dans `sa_comptes_locaux` mais seraient absents de la base purgée,
    // ce qui empêcherait de recréer un compte avec le même nom.
    try {
        $localLogins = TenantResolver::getLocalAccountsForTenant($key);
        foreach ($localLogins as $login) {
            TenantResolver::unregisterLocalAccount($login);
            $result['comptesLocauxNettoyes']++;
        }
    } catch (\Throwable $e) {
        $result['erreurs'][] = 'Nettoyage registre comptes locaux : ' . $e->getMessage();
    }

    // ─── ÉTAPE 2 : Purger physiquement la base ───
    try {
        if ($driverSup === 'sqlite') {
            // SQLite : supprimer le fichier puis le recréer vide
            $dbPath = _sa_resolve_path($tenantCfgDb['path'] ?? '');
            if ($dbPath && is_file($dbPath)) {
                // Sans invalidation, la sentinelle disait encore « schéma à
                // jour » : la base recréée restait SANS TABLES (« no such
                // table: Utilisateurs »), contrairement au message ci-dessous.
                // (Database vérifie aussi désormais l'inode du fichier.)
                try { (new \Database($tenantCfgDb))->invalidateSchemaSentinel(); } catch (\Throwable $_) {}
                foreach ([$dbPath, $dbPath . '-wal', $dbPath . '-shm', $dbPath . '-journal'] as $f) {
                    if (is_file($f)) @unlink($f);
                }
                $result['message'] = 'Base SQLite supprimée. Une nouvelle base vide sera recréée à la prochaine connexion.';
            } else {
                $result['message'] = 'Fichier SQLite déjà absent.';
            }
        } else {
            // PG / MariaDB : DROP de tout puis recréation du schéma vide
            $dbDel = new \Database($tenantCfgDb);
            _sa_purge_database($dbDel->getPdo(), $driverSup);
            // La sentinelle de schéma de cette base dit encore « à jour » alors
            //    qu'on vient de DROP toutes les tables. Sans invalidation, le
            //    new Database() ci-dessous court-circuiterait initTables() et les
            //    tables ne seraient JAMAIS recréées → « relation utilisateurs
            //    does not exist » au prochain accès. On invalide donc d'abord.
            $dbDel->invalidateSchemaSentinel();
            unset($dbDel);
            // Recréer le schéma vide + seeds (admin) en se reconnectant via Database.
            new \Database($tenantCfgDb);
            $result['message'] = 'Base purgée et schéma recréé vide.';
        }
        // Compléter le message avec l'info des comptes nettoyés
        if ($result['comptesLocauxNettoyes'] > 0) {
            $result['message'] .= ' ' . $result['comptesLocauxNettoyes']
                . ' compte(s) local/aux retiré(s) du registre des super-admins.';
        }
    } catch (\Throwable $e) {
        $result['erreurs'][] = $e->getMessage();
        json_error('Erreur lors de la purge : ' . $e->getMessage());
    }

    // ─── ÉTAPE 3 : Si la session courante était sur ce tenant, la réinitialiser ───
    // (sinon le user reste connecté avec un compte qui n'existe plus)
    if (($_SESSION['forced_tenant'] ?? '') === $key) {
        unset($_SESSION['user']);
    }

    json_ok($result);
}

// ── Modules activés/désactivés du tenant ─────────────────────────────────────
// GET  : { disabled: ['energie',…] }
// POST : { key: 'tenant_key', disabled: [...], extensions: [...] }
//
// DEUX LOGIQUES OPPOSÉES, ET C'EST VOULU :
//   • modules du cœur   → liste des DÉSACTIVÉS (opt-out). Notre code, actif par
//                         défaut : un nouveau tenant a tout, on retire ensuite.
//   • modules externes  → liste des ACTIVÉS (opt-in). Du code tiers ne doit
//                         JAMAIS arriver chez un tenant sans que quelqu'un l'ait
//                         explicitement voulu pour LUI. Un nouveau tenant part
//                         donc sans aucune extension, même si le serveur en a
//                         installé dix pour d'autres clients.
// ── Modules du CŒUR désactivables par client ────────────────────────────────
//
// Cet écran ne portait pas que les modules du cœur : il servait aussi à
// affecter les EXTENSIONS à chaque client, en opt-in. Ce contrôle a été retiré.
//
// Il n'isolait rien — le code et l'état d'installation étaient partagés, la
// liste ne faisait que masquer à l'exécution un module installé pour tous. Et
// il faisait valider par l'hébergeur une décision d'administrateur déjà prise
// à l'installation, ce qui produisait surtout des modules affichés « Actifs »
// et pourtant invisibles pour leurs utilisateurs.
//
// Une extension s'installe désormais pour le client chez qui on est connecté,
// et pour lui seul : data/extensions/tenants/<client>/.
if ($action === 'superadmin_tenant_modules') {
    require_superadmin();

    if ($method === 'GET') {
        $key = trim($_GET['key'] ?? '');
        if ($key === '') json_error('Clé tenant manquante.');
        $tenants = TenantResolver::getAllTenants();
        if (!isset($tenants[$key]) || !isset($tenants[$key]['base_de_donnees'])) {
            json_error('Tenant introuvable : ' . $key);
        }
        try {
            $tdb = new \Database($tenants[$key]['base_de_donnees']);
            $row = $tdb->fetchOne("SELECT Valeur FROM Configuration WHERE Cle = :k", ['k' => 'modules_disabled']);
            $val = $row['Valeur'] ?? '';
            $list = [];
            if ($val) {
                $decoded = json_decode($val, true);
                if (is_array($decoded)) $list = $decoded;
            }
            // ── L'AFFECTATION DES EXTENSIONS N'EXISTE PLUS ICI ───────────
            //
            // Le super admin cochait quelles extensions un client pouvait
            // utiliser. Ce contrôle a été retiré pour deux raisons.
            //
            // Il n'isolait rien : le code et l'état d'installation étaient
            // partagés entre tous les clients, et la liste ne faisait que
            // masquer à l'exécution un module installé pour tout le monde.
            // L'isolation se fait désormais par le chemin — chaque client a son
            // dossier — et un module absent de chez lui n'existe pas chez lui.
            //
            // Et il faisait valider par l'hébergeur une décision qui ne lui
            // revient pas : installer un module est déjà un choix
            // d'administrateur, fait après lecture des permissions demandées.
            // La double approbation produisait surtout des modules affichés
            // « Actifs » et pourtant invisibles pour leurs utilisateurs.
            //
            // « modules_disabled » reste : il concerne les modules du CŒUR,
            // que l'hébergeur a de bonnes raisons de pouvoir couper.
            json_ok(['disabled' => $list]);
        } catch (\Throwable $e) {
            json_error('Erreur lecture : ' . $e->getMessage());
        }
    }
    if ($method === 'POST') {
        $body = get_body();
        $key = trim($body['key'] ?? '');
        $disabled = $body['disabled'] ?? [];
        if (!is_array($disabled)) $disabled = [];
        // Filtrer aux modules connus uniquement
        $known = ['dashboard','biens','equipements','stock','plans','interventions','contrats',
                  'gestion_materiel','historique','demandes','energie','carbone','mobilite_carbone',
                  'archives','statsAvancees','legifrance','chorus','configuration','connect'];
        $disabled = array_values(array_filter($disabled, fn($m) => in_array($m, $known, true)));

        // Extensions : on ne retient que celles réellement installées et non
        $tenants = TenantResolver::getAllTenants();
        if (!isset($tenants[$key]) || !isset($tenants[$key]['base_de_donnees'])) {
            json_error('Tenant introuvable : ' . $key);
        }
        try {
            $tdb = new \Database($tenants[$key]['base_de_donnees']);

            $upsert = function (\Database $tdb, string $cle, string $valeur): void {
                $exists = $tdb->fetchOne("SELECT Id FROM Configuration WHERE Cle = :k", ['k' => $cle]);
                if ($exists) {
                    $tdb->execute("UPDATE Configuration SET Valeur = :v WHERE Cle = :k",
                                  ['v' => $valeur, 'k' => $cle]);
                } else {
                    $tdb->execute("INSERT INTO Configuration (Cle, Valeur) VALUES (:k, :v)",
                                  ['k' => $cle, 'v' => $valeur]);
                }
            };

            $upsert($tdb, 'modules_disabled', json_encode($disabled, JSON_UNESCAPED_UNICODE));

            json_ok(['disabled' => $disabled,
                     'message' => count($disabled) . ' module(s) désactivé(s).']);
        } catch (\Throwable $e) {
            json_error('Erreur écriture : ' . $e->getMessage());
        }
    }
}

// ── Switcher de tenant (super admin) ──────────────────────────────────────────
if ($action === 'superadmin_switch_tenant' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $key = trim($body['key'] ?? '');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    // Vérifier que le tenant est actif
    if (isset($tenants[$key]['actif']) && !$tenants[$key]['actif']) {
        json_error('Ce tenant est inactif. Activez-le d\'abord dans la configuration.', 403);
    }

    $_SESSION['forced_tenant'] = $key;

    // Créer ou trouver un compte Demandeur pour le super admin dans ce tenant
    $saLogin = $_SESSION['superadmin']['login'] ?? 'superadmin';
    $saProfile = TenantResolver::getSuperAdminProfile();
    $saEmail = $saProfile['email'] ?: $saLogin;
    if (!str_contains($saEmail, '@')) {
        $saEmail = $saLogin . '@superadmin.local';
    }
    $saNom = $saProfile['nom'] ?: 'Super Admin';
    $saPrenom = $saProfile['prenom'] ?: '';

    try {
        $tenantDb = new Database($tenants[$key]['base_de_donnees']);
        // FIX PERFS : lookup direct au lieu de full-scan + foreach.
        $saUser = $tenantDb->findUtilisateurByLoginOrEmail($saLogin, $saEmail);

        if (!$saUser) {
            // FIX BUG : créer un compte Admin (accès complet) cohérent avec
            // le statut super-admin. Auparavant le rôle était 'Demandeur' alors
            // que le commentaire disait "accès complet" — un super-admin
            // basculant sur un tenant se retrouvait avec des droits de simple
            // demandeur, ce qui est à la fois incohérent et inutilisable.
            $tenantDb->addUtilisateur([
                'nom'       => $saNom,
                'prenom'    => $saPrenom,
                'login'     => $saLogin,
                'email'     => $saEmail,
                'tel'       => '',
                'service'   => 'Administration',
                'poste'     => 'Super Admin',
                'motDePasse'=> bin2hex(random_bytes(16)),
                'role'      => 'Admin',
                'provider'  => 'local',
            ]);
            $saUser = $tenantDb->findUtilisateurByLogin($saLogin);
        }

        if ($saUser) {
            $_SESSION['user'] = $saUser;
            $_SESSION['tenant_key'] = $key;
        }
    } catch (\Throwable $e) {
        // Si la DB du tenant n'est pas accessible, on bascule quand même
        // mais sans compte utilisateur — le super admin verra les erreurs
    }

    if (class_exists('SecurityLog')) {
        SecurityLog::superAdminAction('switch_tenant', ['target_tenant' => $key]);
    }
    json_ok(['message' => 'Basculé sur le tenant : ' . ($tenants[$key]['nom'] ?? $key), 'key' => $key, '_tenant' => $key]);
}

// ── Tester la connexion DB d'un tenant ────────────────────────────────────────
// Si `force_drop` est passé à true ET que la base existe, on la supprime AVANT
// de répondre. C'est utile quand le superadmin veut repartir d'une base
// totalement vide alors qu'une précédente version existe encore (notamment
// si un DROP DATABASE manuel a échoué silencieusement faute d'avoir tué
// les connexions actives, ce qui arrive souvent).
if ($action === 'superadmin_test_db' && $method === 'POST') {
    require_superadmin();
    $body = get_body();

    $driver = $body['driver'] ?? 'sqlite';
    $forceDrop = (bool)($body['force_drop'] ?? false);
    try {
        if ($driver === 'sqlite') {
            $pathBrut = (string)($body['path'] ?? '');
            // RÉSOLU DEPUIS api/ AU LIEU DE LA RACINE : « __DIR__ . '/../' »
            // vaut api/ ici (on est dans api/routes). Tester « data/x.db »
            // créait api/data/x.db, et force_drop supprimait ce mauvais fichier.
            // Même résolution et mêmes bornes que l'enregistrement du tenant.
            if (!_sa_chemin_sqlite_valide($pathBrut)) {
                json_error('Chemin SQLite refusé : un fichier .db, .sqlite ou .sqlite3, placé sous data/ '
                    . '(ou hors du dossier de l\'application) est attendu.');
            }
            if ($forceDrop && _sa_base_partagee(trim((string)($body['key'] ?? '')), ['driver' => 'sqlite', 'path' => $pathBrut]) !== null) {
                json_error('Suppression refusée : ce fichier est la base principale, le registre ou celle d\'un tenant existant.', 409);
            }
            $path = _sa_resolve_path($pathBrut);
            $dir = dirname($path);
            if (!is_dir($dir)) mkdir($dir, 0755, true);

            // Force drop SQLite : supprimer le fichier .db et ses fichiers WAL/SHM/journal
            // associés AVANT de tester. PDO recréera un fichier vide automatiquement
            // au premier INSERT par la suite, donc on touche() pour produire un fichier
            // vide propre. Le tableau couvre les 4 types de fichiers que SQLite peut
            // laisser (WAL mode, rollback journal, shared memory).
            $dropMsg = '';
            if ($forceDrop && is_file($path)) {
                foreach ([$path, $path . '-wal', $path . '-shm', $path . '-journal'] as $f) {
                    if (is_file($f)) @unlink($f);
                }
                $dropMsg = ' (fichier précédent supprimé)';
            }

            $pdo = new PDO('sqlite:' . $path);
            $pdo->exec("SELECT 1");
            json_ok(['status' => 'ok', 'message' => 'Connexion SQLite réussie.' . $dropMsg]);
        } else {
            $host = $body['host'] ?? '127.0.0.1';
            $port = $body['port'] ?? ($driver === 'pgsql' ? 5432 : 3306);
            $dbname = trim($body['dbname'] ?? '');
            $user = $body['user'] ?? '';
            $password = $body['password'] ?? '';
            // Fiche d'un tenant existant : champ mot de passe laissé vide
            // (« inchangé si vide ») → tester avec le mot de passe enregistré.
            if ($password === '' && ($body['key'] ?? '') !== '') {
                $password = (string)(TenantResolver::getAllTenants()[trim((string)$body['key'])]['base_de_donnees']['password'] ?? '');
            }

            // DROP DATABASE sur la base principale, le registre ou celle d'un
            // autre tenant : refusé (voir _sa_base_partagee()).
            if ($forceDrop) {
                $_cible = ['driver' => $driver, 'host' => $host, 'port' => $port, 'dbname' => $dbname];
                $_motif = _sa_base_partagee(trim((string)($body['key'] ?? '')), $_cible);
                if ($_motif !== null) {
                    json_error("Suppression refusée : $_motif.", 409);
                }
            }

            // 1) Tester d'abord la connexion au SERVEUR (sans base spécifique)
            //    La base peut ne pas exister encore — elle sera créée à l'enregistrement.
            if ($driver === 'pgsql') {
                // Sur PostgreSQL il faut toujours une base pour se connecter ; on utilise "postgres".
                // connect_timeout borne la connexion (PG ignore PDO::ATTR_TIMEOUT au connect).
                $adminDsn = sprintf('pgsql:host=%s;port=%d;dbname=postgres;sslmode=%s;connect_timeout=5',
                    $host, $port, $body['sslmode'] ?? 'prefer');
            } else {
                // MySQL/MariaDB : on peut se connecter sans base
                $adminDsn = sprintf('mysql:host=%s;port=%d;charset=utf8mb4', $host, $port);
            }
            $adminPdo = new PDO($adminDsn, $user, $password, [PDO::ATTR_TIMEOUT => 5]);
            $adminPdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

            // 2) Vérifier si la base cible existe déjà
            $dbExists = false;
            if ($dbname) {
                if ($driver === 'pgsql') {
                    $stmt = $adminPdo->prepare("SELECT 1 FROM pg_database WHERE datname = ?");
                    $stmt->execute([$dbname]);
                    $dbExists = (bool)$stmt->fetchColumn();
                } else {
                    $stmt = $adminPdo->prepare("SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?");
                    $stmt->execute([$dbname]);
                    $dbExists = (bool)$stmt->fetchColumn();
                }
            }

            // 3) Si force_drop demandé ET base existante → DROP FORCÉ
            //    PostgreSQL refuse DROP DATABASE si des connexions sont actives :
            //    on les tue d'abord. Sur PG 13+, on pourrait utiliser WITH (FORCE),
            //    mais la double approche pg_terminate_backend() + DROP est portable
            //    et marche depuis PG 9.x. On échappe le nom via guillemets.
            $dropMsg = '';
            if ($forceDrop && $dbExists && $dbname) {
                try {
                    if ($driver === 'pgsql') {
                        // Tuer les connexions actives sur cette base (sauf la nôtre)
                        $kill = $adminPdo->prepare(
                            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                             WHERE datname = ? AND pid <> pg_backend_pid()"
                        );
                        $kill->execute([$dbname]);
                        // Puis drop
                        $adminPdo->exec('DROP DATABASE IF EXISTS ' . TenantResolver::identifiantSql($dbname, 'pgsql'));
                    } else {
                        // MySQL/MariaDB : pas de connexion bloquante, DROP direct
                        $adminPdo->exec('DROP DATABASE IF EXISTS ' . TenantResolver::identifiantSql($dbname, 'mysql'));
                    }
                    $dbExists = false;
                    $dropMsg = " — base précédente supprimée";

                    // Nettoyer les fichiers sentinelle de schéma : sans ce nettoyage,
                    // la prochaine instanciation Database croirait que les tables
                    // existent déjà (le flag est sur disque) et NE recréerait PAS
                    // le schéma → erreur "relation does not exist" au premier accès.
                    try {
                        $sentinelDir = __DIR__ . '/../../data/.schema';
                        if (is_dir($sentinelDir)) {
                            foreach (glob($sentinelDir . '/*.flag') ?: [] as $flag) {
                                @unlink($flag);
                            }
                        }
                    } catch (\Throwable $_) {}
                } catch (\Throwable $e) {
                    // On ne fait pas échouer le test : on signale juste l'échec du drop.
                    // L'utilisateur saura qu'il doit vérifier les connexions manuellement.
                    json_ok(['status' => 'error',
                        'message' => "Impossible de supprimer la base existante : " . $e->getMessage()
                            . " — Vérifiez qu'aucune autre application n'est connectée à « {$dbname} »."]);
                }
            }

            if (!$dbname) {
                json_ok(['status' => 'ok', 'message' => 'Serveur accessible. Renseignez un nom de base.']);
            }
            // PostgreSQL : joindre le serveur ne suffit pas — vérifier que Larka
            // pourra créer la base, ou y créer ses tables si elle existe.
            if ($driver === 'pgsql') {
                $_diag = TenantResolver::diagnosticPg(['host' => $host, 'port' => $port, 'dbname' => $dbname,
                    'user' => $user, 'password' => $password, 'sslmode' => $body['sslmode'] ?? 'prefer']);
                if (!$_diag['ok']) json_ok(['status' => 'error', 'message' => '' . $_diag['message']]);
            }
            if ($dbExists) {
                $_avert = ($driver === 'pgsql' && !empty($_diag['avertissement'])) ? ' ' . $_diag['avertissement'] : '';
                json_ok(['status' => 'ok', 'message' => "Serveur OK. La base « {$dbname} » existe déjà — elle sera réutilisée." . $_avert]);
            } else {
                $createMsg = $forceDrop && $dropMsg
                    ? "Serveur OK{$dropMsg}. La base « {$dbname} » sera recréée à l'enregistrement."
                    : "Serveur OK. La base « {$dbname} » sera créée à l'enregistrement.";
                json_ok(['status' => 'ok', 'message' => $createMsg]);
            }
        }
    } catch (\Exception $e) {
        json_ok(['status' => 'error', 'message' => $e->getMessage()]);
    }
}

// ── Registre centralisé des comptes locaux ────────────────────────────────────
if ($action === 'superadmin_local_accounts' && $method === 'GET') {
    require_superadmin();
    $accounts = TenantResolver::getAllLocalAccounts();
    $tenants = TenantResolver::getAllTenants();
    $result = [];
    foreach ($accounts as $login => $tenantKey) {
        if ($login === '_comment') continue;
        $result[] = [
            'login' => $login,
            'tenant_key' => $tenantKey,
            'tenant_nom' => $tenants[$tenantKey]['nom'] ?? $tenantKey,
            'tenant_couleur' => $tenants[$tenantKey]['couleur'] ?? '#6b7280',
        ];
    }
    json_ok($result);
}

// ── Synchroniser le registre avec les DB de tous les tenants ──────────────────
if ($action === 'superadmin_sync_accounts' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $singleKey = trim($body['key'] ?? '');           // si fourni : cibler 1 seul tenant
    $tenants = TenantResolver::getAllTenants();
    $totalChanges = 0;
    $errors = [];
    foreach ($tenants as $key => $tenant) {
        if ($singleKey !== '' && $key !== $singleKey) continue;
        if (!($tenant['actif'] ?? true)) continue;
        try {
            $tenantDb = new Database($tenant['base_de_donnees']);
            $users = $tenantDb->getAllUtilisateurs();
            $changes = TenantResolver::syncLocalAccountsForTenant($key, $users);
            $totalChanges += $changes;
        } catch (\Throwable $e) {
            // Si la BDD est inaccessible, on retire les orphelins du registre quand même
            // (cas d'une BDD purgée mais pas le tenant)
            if ($singleKey === $key || $singleKey === '') {
                try {
                    $regLogins = TenantResolver::getLocalAccountsForTenant($key);
                    foreach ($regLogins as $login) {
                        TenantResolver::unregisterLocalAccount($login);
                        $totalChanges++;
                    }
                } catch (\Throwable $_) {}
            }
            $errors[] = $key . ': ' . $e->getMessage();
        }
    }
    json_ok([
        'changes' => $totalChanges,
        'errors' => $errors,
        'message' => $totalChanges > 0
            ? "{$totalChanges} compte(s) synchronisé(s)."
            : 'Registre déjà à jour.',
    ]);
}

// ── Monitoring : stats de tous les tenants ────────────────────────────────────
if ($action === 'superadmin_monitoring' && $method === 'GET') {
    require_superadmin();
    $tenants = TenantResolver::getAllTenants();
    $result = [];

    foreach ($tenants as $key => $tenant) {
        $entry = [
            'key' => $key,
            'nom' => $tenant['nom'] ?? $key,
            'couleur' => $tenant['couleur'] ?? '#6b7280',
            'actif' => $tenant['actif'] ?? true,
            'driver' => $tenant['base_de_donnees']['driver'] ?? 'sqlite',
            'db_status' => 'unknown',
            'db_size' => null,
            'stats' => null,
            'error' => null,
        ];

        try {
            $dbCfg = $tenant['base_de_donnees'] ?? null;
            if (!$dbCfg) throw new \Exception('Pas de config DB');

            // Taille fichier SQLite
            $driver = $dbCfg['driver'] ?? 'sqlite';
            if ($driver === 'sqlite') {
                $path = $dbCfg['path'] ?? '';
                if (!larka_chemin_absolu($path)) $path = __DIR__ . '/../../' . $path;
                if (file_exists($path)) {
                    $entry['db_size'] = filesize($path);
                } else {
                    $entry['db_status'] = 'missing';
                    $result[$key] = $entry;
                    continue;
                }
            }

            $tenantDb = new Database($dbCfg);
            $entry['db_status'] = 'ok';

            // Collecter les stats via le getter PDO public
            $pdoObj = $tenantDb->getPdo();

            $count = function(string $table, string $where = '1=1') use ($pdoObj) {
                try {
                    return (int) $pdoObj->query("SELECT COUNT(*) FROM {$table} WHERE {$where}")->fetchColumn();
                } catch (\Throwable $e) { return 0; }
            };

            $entry['stats'] = [
                'utilisateurs_actifs' => $count('Utilisateurs', 'Actif=1'),
                'utilisateurs_total'  => $count('Utilisateurs'),
                'biens'               => $count('Biens', "DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu'))"),
                'equipements'         => $count('Equipements', "DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu'))"),
                'interventions'       => $count('Interventions'),
                'interventions_actives' => $count('Interventions', "Statut IN ('Planifiée','En cours')"),
                'contrats'            => $count('Contrats'),
                'contrats_actifs'     => $count('Contrats', "Statut='Actif'"),
                'stock_articles'      => $count('Stock'),
                'stock_alertes'       => $count('Stock', 'Quantite <= SeuilAlerte'),
                'demandes'            => $count('DemandesIntervention'),
                'demandes_nouvelles'  => $count('DemandesIntervention', "Statut IN ('Nouveau','Demandeur')"),
                'gestion_materiel'        => $count('GestionMateriel'),
                'documents'           => $count('Documents'),
            ];

            // Dernière activité (dernier utilisateur créé ou dernière intervention)
            try {
                $lastActivity = $pdoObj->query("SELECT MAX(d) FROM (SELECT MAX(DateCreation) as d FROM Utilisateurs UNION SELECT MAX(CreatedAt) as d FROM Interventions)")->fetchColumn();
                $entry['stats']['derniere_activite'] = $lastActivity;
            } catch (\Throwable $e) {
                $entry['stats']['derniere_activite'] = null;
            }

        } catch (\Throwable $e) {
            $entry['db_status'] = 'error';
            $entry['error'] = $e->getMessage();
        }

        $result[$key] = $entry;
    }

    // Stats globales
    $global = [
        'total_tenants' => count($tenants),
        'tenants_actifs' => count(array_filter($tenants, fn($t) => $t['actif'] ?? true)),
        'total_comptes_locaux' => count(TenantResolver::getAllLocalAccounts()),
        'superadmin_db' => TenantResolver::getSuperAdminDbInfo(),
    ];

    json_ok(['tenants' => $result, 'global' => $global]);
}

// ── Initialiser les tables d'un tenant ────────────────────────────────────────
if ($action === 'superadmin_provision' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $key = trim($body['key'] ?? '');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    // 1. Provisionner (créer le fichier SQLite ou CREATE DATABASE PG/MariaDB)
    $provision = TenantResolver::provisionDatabase($key);

    // 2. Tester la connexion et créer les tables
    $dbCfg = $tenants[$key]['base_de_donnees'];
    try {
        $tenantDb = new Database($dbCfg);
        $msg = $provision['message'] ?? 'OK';
        json_ok(['message' => "Base provisionnée. {$msg} — Les tables ont été créées."]);
    } catch (\Throwable $e) {
        json_ok([
            'message' => ($provision['message'] ?? '') . ' — Erreur connexion : ' . $e->getMessage(),
            'provision' => $provision,
        ]);
    }
}

// ── Modifier le mot de passe super admin ──────────────────────────────────────
if ($action === 'superadmin_change_password' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $oldPwd = $body['oldPassword'] ?? '';
    $newPwd = $body['newPassword'] ?? '';

    if (!$oldPwd || !$newPwd) json_error('Ancien et nouveau mot de passe requis.');
    // 8 caractères, comme à la configuration initiale et à l'ajout d'un compte (il en suffisait de 6 ici).
    if (strlen($newPwd) < 8) json_error('Le mot de passe doit contenir au moins 8 caractères.');
    if (($faible = LarkaProduction::motDePasseFaible((string)$newPwd, (string)($_SESSION['superadmin']['login'] ?? ''))) !== null) json_error($faible);
    check_rate_limit('sa_chgpwd_' . client_ip(), 5, 600);

    $sa = TenantResolver::getSuperAdmin();
    if (!$sa || !password_verify($oldPwd, $sa['mot_de_passe'])) {
        json_error('Ancien mot de passe incorrect.');
    }

    $nouveau = password_hash($newPwd, PASSWORD_BCRYPT);
    $ok = TenantResolver::updateSuperAdmin(
        $sa['login'],
        $nouveau,
        $sa['email'] ?? ''
    );
    if (!$ok) json_error('Erreur lors de la mise à jour.');
    // Cette session reste ouverte ; les autres sessions du compte tombent (api/index.php).
    if (($_SESSION['superadmin']['login'] ?? '') === $sa['login'] && ($_SESSION['superadmin']['provider'] ?? 'local') !== 'microsoft') {
        $_SESSION['superadmin']['empreinte'] = TenantResolver::empreinteSuperAdmin($nouveau);
    }
    if (class_exists('SecurityLog')) SecurityLog::audit('password_changed', ['login' => 'superadmin:' . $sa['login']]);
    json_ok('Mot de passe super admin modifié.');
}

// ── Gérer les emails super admin autorisés (Microsoft OAuth) ──────────────────
if ($action === 'superadmin_emails' && $method === 'GET') {
    require_superadmin();
    json_ok(TenantResolver::getSuperAdminEmails());
}

if ($action === 'superadmin_emails_save' && $method === 'POST') {
    // AJOUTER UNE ADRESSE ICI, C'EST CRÉER UN SUPER ADMIN.
    // Toute adresse de cette liste ouvre la session super admin via la
    // connexion Microsoft. La route n'exigeait que require_superadmin() : un
    // compte SECONDAIRE, à qui superadmin_account_add est refusé, pouvait donc
    // s'octroyer (ou octroyer à un tiers) un accès super admin par ce biais.
    // Vérifié : refus sur account_add, succès sur emails_save. Même règle que
    // la gestion des comptes : compte principal uniquement.
    require_primary_superadmin();
    $body = get_body();
    $emails = $body['emails'] ?? [];
    if (!is_array($emails)) json_error('Liste d\'emails requise.');
    // Adresses valides uniquement (une entrée vide ou mal formée ne doit pas
    // pouvoir correspondre à un e-mail Microsoft vide ou tronqué).
    $emails = array_values(array_filter(array_map(
        static fn($e) => strtolower(trim((string)$e)), $emails),
        static fn($e) => filter_var($e, FILTER_VALIDATE_EMAIL) !== false));
    TenantResolver::setSuperAdminEmails($emails);
    json_ok(['message' => 'Emails super admin mis à jour.', 'emails' => TenantResolver::getSuperAdminEmails()]);
}

// ── Profil Larka du super admin (nom/prénom/email pour le compte Demandeur) ────
if ($action === 'superadmin_profile' && $method === 'GET') {
    require_superadmin();
    json_ok(TenantResolver::getSuperAdminProfile());
}

if ($action === 'superadmin_profile_save' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    TenantResolver::setSuperAdminProfile([
        'nom'    => trim($body['nom'] ?? ''),
        'prenom' => trim($body['prenom'] ?? ''),
        'email'  => trim($body['email'] ?? ''),
    ]);
    json_ok(['message' => 'Profil mis à jour.']);
}

// ── Personnalisation de l'écran de connexion (logo + texte) ───────────────────
if ($action === 'superadmin_branding' && $method === 'GET') {
    require_superadmin();
    json_ok(TenantResolver::getBranding());
}

if ($action === 'superadmin_branding_save' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $mode = $body['mode'] ?? 'default';

    // Validation de l'image (mode "image") : data URL image, taille raisonnable.
    $logo = (string)($body['logo_image'] ?? '');
    if ($logo !== '' && !preg_match('#^data:image/(png|jpe?g|gif|webp|svg\+xml);base64,#i', $logo)) {
        json_error("Format d'image non supporté (PNG, JPEG, GIF, WEBP ou SVG attendu).");
    }
    if (strlen($logo) > 700000) { // ~512 Ko binaire ≈ 700 Ko encodés en base64
        json_error("Image trop volumineuse (≈ 500 Ko max). Réduisez-la avant l'envoi.");
    }

    // Les couleurs sont validées (hex strict) dans setBranding ; une valeur
    // invalide est silencieusement ramenée au thème de base.
    // Le CSS personnalisé est filtré : on remonte une erreur claire au SA.
    $css = (string)($body['custom_css'] ?? '');
    $cssErr = TenantResolver::loginCssError($css);
    if ($cssErr !== null) json_error($cssErr);

    TenantResolver::setBranding([
        'mode'         => $mode,
        'title'        => trim($body['title'] ?? ''),
        'subtitle'     => trim($body['subtitle'] ?? ''),
        'logo_image'   => $logo,
        'theme_accent' => $body['theme_accent'] ?? '',
        'bg_mode'      => $body['bg_mode'] ?? 'animated',
        'theme_bg1'    => $body['theme_bg1'] ?? '',
        'theme_bg2'    => $body['theme_bg2'] ?? '',
        'custom_mode'  => $body['custom_mode'] ?? 'classic',
        'custom_css'   => $css,
        'kofi_enabled' => !empty($body['kofi_enabled']),
        'app_android'  => !array_key_exists('app_android', $body) || !empty($body['app_android']),
    ]);
    json_ok(['message' => 'Apparence de la connexion mise à jour.']);
}

// ── Branding PUBLIC : lu par l'écran de connexion, AUCUNE authentification ─────
if ($action === 'superadmin_branding_public' && $method === 'GET') {
    try {
        $b = TenantResolver::getBranding();
        // Cache HTTP : le branding change rarement. Un ETag + max-age court évitent
        // une requête DB (et le renvoi du logo base64) à chaque affichage du login.
        $payload = json_encode(['success' => true, 'data' => $b], JSON_UNESCAPED_UNICODE);
        $etag    = '"' . md5($payload) . '"';
        header('Cache-Control: private, max-age=60');
        header('ETag: ' . $etag);
        $inm = trim($_SERVER['HTTP_IF_NONE_MATCH'] ?? '');
        if ($inm !== '' && $inm === $etag) {
            http_response_code(304);
            exit;
        }
        if (ob_get_level()) ob_clean();
        echo $payload;
        exit;
    } catch (\Throwable $e) {
        json_ok(['mode' => 'default']); // ne jamais bloquer le login
    }
}

// ── Setup initial du super admin (première utilisation) ───────────────────────
if ($action === 'superadmin_setup' && $method === 'POST') {
    // FIX SÉCURITÉ : le setup initial est NON authentifié (il faut bien
    // pouvoir créer le premier compte). Sur une installation fraîche encore au
    // mot de passe par défaut, n'importe qui pouvait donc appeler cette action
    // à distance, fixer SES propres identifiants super-admin et verrouiller
    // l'administrateur légitime. On restreint désormais le setup aux requêtes
    // provenant du serveur lui-même (IP de confiance / proxy local). Pour un
    // setup à distance délibéré, activer temporairement
    // securite.allow_remote_setup=true dans config.json.
    //
    // FIX SÉCURITÉ : le contrôle portait sur REMOTE_ADDR. Derrière un
    // reverse proxy local (Caddy, tunnel, nginx devant « php -S »), REMOTE_ADDR
    // vaut 127.0.0.1 pour tous les visiteurs : le setup redevenait ouvert à
    // Internet. On regarde désormais l'IP réelle du client (client_ip) et on
    // exige la boucle locale — un proxy de confiance distant (répartiteur de
    // charge) n'est pas « le serveur lui-même ».
    $__ip = client_ip();
    $__allowRemote = (bool)(cfg('securite', 'allow_remote_setup') ?? false);
    if (!$__allowRemote && !requete_locale()) {
        error_log('[SECURITY] superadmin_setup refusé depuis une IP non locale (' . $__ip . '). '
            . 'Activez securite.allow_remote_setup pour autoriser un setup à distance.');
        json_error("Configuration initiale autorisée uniquement depuis le serveur. Pour un setup à distance, activez temporairement \"securite.allow_remote_setup\": true dans config.json.", 403);
    }

    $sa = TenantResolver::getSuperAdmin();
    // Autoriser le setup si :
    // 1. Pas de super admin configuré
    // 2. Le mot de passe est encore le mot de passe par défaut
    if ($sa && $sa['mot_de_passe']) {
        $isDefault = password_verify('SuperAdmin2025!', $sa['mot_de_passe']);
        if (!$isDefault) {
            json_error('Le super admin est déjà configuré. Connectez-vous avec vos identifiants puis changez le mot de passe depuis l\'interface.');
        }
    }

    $body = get_body();
    $login = trim($body['login'] ?? 'superadmin');
    $password = $body['password'] ?? '';
    $email = trim($body['email'] ?? '');

    if (!$login) json_error('Login requis.');
    if (strlen($password) < 8) json_error('Mot de passe de 8 caractères minimum.');
    // Jamais de mot de passe par défaut (SuperAdmin2025!…) ni trivial pour le Super Admin.
    if (($faible = LarkaProduction::motDePasseFaible((string)$password, (string)$login)) !== null) json_error($faible);

    $ok = TenantResolver::updateSuperAdmin(
        $login,
        password_hash($password, PASSWORD_BCRYPT),
        $email
    );
    if (!$ok) json_error('Erreur lors de la configuration.');
    json_ok('Super admin configuré avec succès.');
}

// ═══════════════════════════════════════════════════════════════════════════════
// ── SAUVEGARDES PAR TENANT ────────────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Résout un chemin relatif au projet. Retourne un chemin absolu normalisé.
 */
function _sa_resolve_path(string $p): string {
    $p = trim($p);
    if ($p === '') return '';
    // Windows drive letter (C:\...) ou chemin absolu unix (/...)
    if (str_starts_with($p, '/') || preg_match('/^[A-Za-z]:[\\\\\/]/', $p)) return $p;
    return __DIR__ . '/../../' . $p;
}

/**
 * Instantané COHÉRENT d'une base SQLite vers un nouveau fichier.
 *
 * UNE SIMPLE copy() DU .db N'EST PAS UNE SAUVEGARDE FIABLE.
 * La base tourne en mode WAL (PRAGMA journal_mode=WAL) : les dernières écritures
 * vivent dans le fichier « .db-wal » tant qu'un checkpoint ne les a pas repliées.
 * Copier le seul « .db » pendant que l'application tourne rend donc une
 * sauvegarde AMPUTÉE des dernières transactions — parfois sans la moindre table.
 * Reproduit : une copie à chaud d'une base WAL « active » ne contenait aucune
 * donnée.
 *
 * « VACUUM INTO » (SQLite ≥ 3.27, intégré à PHP 8.1+) écrit une copie compacte
 * et transactionnellement cohérente, WAL replié compris, sans verrouiller la
 * base en écriture. Le fichier cible ne doit pas exister.
 *
 * @throws \RuntimeException si l'instantané échoue (l'appelant doit alors
 *         renoncer à la sauvegarde plutôt que de livrer un fichier tronqué).
 */
function _sa_snapshot_sqlite(string $src, string $destDb): void {
    if (!is_file($src)) throw new \RuntimeException("Fichier SQLite introuvable : {$src}");
    foreach ([$destDb, $destDb . '-wal', $destDb . '-shm', $destDb . '-journal'] as $f) {
        if (is_file($f)) @unlink($f);
    }
    $pdo = new \PDO('sqlite:' . $src);
    $pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
    // Un checkpoint préalable réduit le WAL ; sans effet si rien à replier.
    try { $pdo->exec('PRAGMA wal_checkpoint(PASSIVE)'); } catch (\Throwable $_) {}
    $pdo->exec("VACUUM INTO " . $pdo->quote($destDb));
    $pdo = null;
    if (!is_file($destDb) || filesize($destDb) === 0) {
        throw new \RuntimeException("Instantané SQLite vide : {$destDb}");
    }
}

// ══════════════════════════════════════════════════════════════════════════════
//  GARDE-FOUS : BASES PARTAGÉES
// ══════════════════════════════════════════════════════════════════════════════
//
// SUPPRIMER UN TENANT DÉTRUISAIT SA BASE, MÊME PARTAGÉE.
// Aucune vérification n'empêchait un tenant de pointer sur la base principale
// (config.json), sur le registre super admin, ou sur la base d'un autre
// tenant — une faute de frappe dans le nom de base suffit. Reproduit : un
// tenant SQLite déclaré sur « data/gmao.db », puis supprimé, a effacé la base
// principale. En PostgreSQL, la purge (DROP de toutes les tables) aurait de
// même vidé le registre (sa_tenants, sa_config…) ou les données d'un autre
// client. Et le chemin SQLite n'était pas borné : « config.json » ou un
// fichier système passaient tels quels jusqu'à unlink().

/** Chemin normalisé (sans « . » ni « .. »), même si le fichier n'existe pas. */
function _sa_chemin_normalise(string $p): string {
    $p = str_replace('\\', '/', $p);
    // Toujours des « / » : sous Windows, realpath() rend des « \ » pour un
    // fichier existant, alors que la normalisation manuelle (fichier encore
    // absent) rend des « / ». Les comparaisons qui suivent (base sous data/,
    // base partagée entre deux tenants) mettaient donc face à face deux
    // écritures du même chemin, jamais égales.
    // Et sans casse : NTFS tient « C:/Larka/data/x.db » et « c:/larka/DATA/x.db »
    // pour le même fichier. Le résultat ne sert qu'à des comparaisons.
    $win = PHP_OS_FAMILY === 'Windows';
    $r = realpath($p);
    if ($r !== false) {
        $r = str_replace('\\', '/', $r);
        return $win ? strtolower($r) : $r;
    }
    $abs = str_starts_with($p, '/');
    $out = [];
    foreach (explode('/', $p) as $seg) {
        if ($seg === '' || $seg === '.') continue;
        if ($seg === '..') { array_pop($out); continue; }
        $out[] = $seg;
    }
    $r = ($abs ? '/' : '') . implode('/', $out);
    return $win ? strtolower($r) : $r;
}

/** Identité d'une base physique : « sqlite:/chemin » ou « pilote://hôte:port/base ». */
function _sa_identite_base(?array $c, string $cheminDefaut = 'data/gmao.db'): string {
    if (!is_array($c)) return '';
    $drv = strtolower((string)($c['driver'] ?? 'sqlite'));
    if ($drv === 'sqlite') {
        $p = (string)($c['path'] ?? '') ?: $cheminDefaut;
        return 'sqlite:' . _sa_chemin_normalise(_sa_resolve_path($p));
    }
    if ($drv === 'mariadb') $drv = 'mysql';
    $hote = strtolower(trim((string)($c['host'] ?? '127.0.0.1')));
    if ($hote === 'localhost' || $hote === '::1' || $hote === '') $hote = '127.0.0.1';
    $port = (int)($c['port'] ?? 0) ?: ($drv === 'pgsql' ? 5432 : 3306);
    $base = strtolower(trim((string)($c['dbname'] ?? '')));
    return $drv . '://' . $hote . ':' . $port . '/' . $base;
}

/**
 * Un chemin SQLite de tenant doit désigner un fichier de base (.db, .sqlite,
 * .sqlite3) et, s'il est DANS l'application, se trouver sous data/ — jamais
 * sur config.json, .env ou le code. Hors de l'application (ex.
 * /var/lib/larka/client.db), il reste permis.
 */
function _sa_chemin_sqlite_valide(string $p): bool {
    $racine = _sa_chemin_normalise(__DIR__ . '/../..');
    $data   = $racine . '/data';
    $abs    = _sa_chemin_normalise(_sa_resolve_path($p));
    if (!preg_match('/\.(db|sqlite3?)$/i', $abs)) return false;
    if (str_starts_with($abs, $racine . '/')) return str_starts_with($abs, $data . '/');
    return true;
}

/**
 * Raison pour laquelle la base du tenant $cle ne doit PAS être détruite
 * (purge, suppression), ou null si elle lui appartient en propre.
 * $avecPrincipale = false : on tolère la base principale (enregistrement).
 */
function _sa_base_partagee(string $cle, array $cfgDb, bool $avecPrincipale = true): ?string {
    $id = _sa_identite_base($cfgDb);
    if ($id === '' || str_ends_with($id, '/')) return null;   // base non renseignée
    // Sections absentes de config.json : mêmes défauts que l'application
    // (TenantResolver::readSuperAdminDbConfig et api/config.php), sans quoi
    // la protection disparaîtrait justement sur une installation par défaut.
    $registre  = function_exists('cfg') ? cfg('superadmin_db')   : null;
    $principal = function_exists('cfg') ? cfg('base_de_donnees') : null;
    if (!is_array($registre))  $registre  = ['driver' => 'sqlite', 'path' => 'data/superadmin.db'];
    if (!is_array($principal)) $principal = ['driver' => 'sqlite', 'path' => 'data/gmao.db'];
    if (_sa_identite_base($registre, 'data/superadmin.db') === $id) {
        return 'c\'est la base du registre super admin';
    }
    if ($avecPrincipale && _sa_identite_base($principal) === $id) {
        return 'c\'est la base principale de l\'installation (config.json)';
    }
    foreach (TenantResolver::getAllTenants() as $autre => $t) {
        if ((string)$autre === $cle) continue;
        if (_sa_identite_base($t['base_de_donnees'] ?? null) === $id) {
            return 'elle est aussi utilisée par le tenant « ' . ($t['nom'] ?? $autre) . ' »';
        }
    }
    return null;
}

/**
 * Construit un nom de fichier de sauvegarde pour un tenant.
 * Ex: tenant_default_20260421_143022.db
 */
function _sa_backup_filename(string $tenantKey, string $driver, bool $compress): string {
    $stamp = date('Ymd_His');
    $safeKey = preg_replace('/[^a-z0-9_.-]/i', '_', $tenantKey);
    $ext = ($driver === 'sqlite') ? 'db' : 'sql';
    $name = "tenant_{$safeKey}_{$stamp}.{$ext}";
    if ($compress) $name .= '.gz';
    return $name;
}

/**
 * Effectue une sauvegarde d'un tenant.
 * - SQLite  → copie du fichier .db (+ gzip optionnel)
 * - PostgreSQL / MariaDB → dump SQL via PDO (+ gzip optionnel)
 *
 * @return array{path: string, size: int, name: string}
 */
/**
 * Dossiers de FICHIERS d'un client — ce que le SQL ne contient pas.
 *
 * UNE SAUVEGARDE SQL N'EST PAS UNE SAUVEGARDE.
 * Le dump couvre toutes les tables, y compris celles créées par les modules
 * (« ext_… ») et les documents, stockés en base dans une colonne. Mais six
 * familles de fichiers vivent SUR LE DISQUE et n'y figurent pas :
 *
 *   data/plans/          images de fond des plans
 *   data/fonds/          fonds d'écran personnels
 *   data/extensions/     déclarations des modules, paquets reçus, état
 *   data/thematiques/    thèmes et packs de langue installés
 *   data/urgences/       pièces jointes des procédures d'urgence
 *   extensions/config/   configuration des modules, dont leurs listes
 *
 * Restaurer le seul SQL rendait donc une base complète et des plans sans image,
 * des modules « installés » dont le code manquait, des listes vides. Le défaut
 * ne se voit qu'au moment de la restauration — le pire moment.
 *
 * Rend la liste des chemins existants, chacun avec sa taille.
 */
function _sa_dossiers_fichiers(string $tenantKey): array
{
    require_once __DIR__ . '/../extensions/Paquet.php';
    $racine = dirname(__DIR__, 2);

    // Le sous-chemin par client s'applique aux dossiers isolés.
    $t = '';
    // FIX : le client « default » d'une installation multi-tenant était exclu
    // de cette règle, alors que ses fichiers vivent, comme ceux des autres, sous
    // tenants/default/ (ExtPaquet::sousCheminTenant). Sa sauvegarde archivait
    // donc les dossiers ENTIERS — fichiers de tous les clients compris — et sa
    // restauration les aurait tous écrasés.
    if (class_exists('TenantResolver') && TenantResolver::isMultiTenant() && $tenantKey !== '') {
        $t = '/tenants/' . preg_replace('/[^A-Za-z0-9_\-]/', '_', $tenantKey);
    }

    $candidats = [
        'data/plans' . $t,
        'data/fonds' . $t,
        'data/extensions' . $t,
        // « data/thematiques » MANQUAIT : c'est là que vivent les thèmes et
        // les packs de langue installés, isolés par client comme les modules.
        // Une restauration rendait donc une interface revenue à l'habillage
        // d'origine, sans que rien ne dise pourquoi.
        'data/thematiques' . $t,
        // Ces deux-là ne portent PAS de sous-chemin par client : data/urgences
        // est un dossier unique dans le produit, et extensions/config isole ses
        // clients à l'intérieur. L'archive d'un client embarque donc les médias
        // d'urgence et les configurations de tous — à savoir avant de restaurer
        // une sauvegarde sur une installation qui en sert plusieurs.
        // Médias d'urgence : dossier propre au client depuis 2.1.0. L'ancien
        // dossier commun n'est archivé qu'en mono-tenant (il appartient alors à
        // l'unique client) — en multi-tenant il mêle les médias de tous.
        'data/urgences' . $t,
        'extensions/config',
    ];
    // extensions/config range les réglages de chaque client dans
    // <module>/<client>/ : en multi-tenant, ceux des AUTRES clients sont exclus.
    $autres = [];
    if ($t !== '') {
        foreach (array_keys(TenantResolver::getAllTenants()) as $k) {
            $k = preg_replace('/[^A-Za-z0-9_\-]/', '_', (string)$k);
            if ($k !== preg_replace('/[^A-Za-z0-9_\-]/', '_', $tenantKey)) $autres[$k] = true;
        }
    }
    $exclu = static function (string $rel, string $sousChemin) use ($autres, $t): bool {
        if ($t === '') return false;
        // data/urgences du client : rien à exclure (dossier propre).
        if ($rel !== 'extensions/config') return false;
        $parts = explode('/', ltrim(str_replace('\\', '/', $sousChemin), '/'));
        return count($parts) >= 3 && isset($autres[$parts[1]]);   // <module>/<autre>/fichier
    };
    $out = [];
    foreach ($candidats as $rel) {
        $abs = $racine . '/' . $rel;
        if (!is_dir($abs)) continue;
        $taille = 0; $n = 0; $fichiers = [];
        foreach (new RecursiveIteratorIterator(
                     new RecursiveDirectoryIterator($abs, FilesystemIterator::SKIP_DOTS)) as $f) {
            if (!$f->isFile()) continue;
            $sous = substr($f->getPathname(), strlen($abs));
            if ($exclu($rel, $sous)) continue;
            $taille += $f->getSize(); $n++; $fichiers[] = $f->getPathname();
        }
        if ($n > 0) $out[] = ['chemin' => $rel, 'absolu' => $abs,
                              'fichiers' => $n, 'octets' => $taille, 'liste' => $fichiers];
    }
    return $out;
}

/**
 * Archive les fichiers à côté du dump SQL.
 *
 * Un .tar.gz porté par le même horodatage que le .sql.gz : les deux se
 * retrouvent ensemble dans le dossier de sauvegarde, et l'on voit du premier
 * coup d'œil s'il en manque un.
 *
 * CETTE SAUVEGARDE NE SE FAISAIT PRESQUE JAMAIS, ET LE DISAIT À PEINE.
 *
 * Elle appelait « tar » par exec(), après avoir testé sa présence par
 * shell_exec(). Or le pool PHP-FPM livré avec Larka désactive les deux :
 * `disable_functions = exec,passthru,shell_exec,system,…`. Sur toute
 * installation suivant la procédure documentée, le test échouait donc au
 * premier coup, la fonction répondait « tar absent — fichiers NON
 * sauvegardés », et la sauvegarde repartait avec le seul .sql.gz.
 *
 * Vu de l'exploitant, c'était une sauvegarde réussie avec une mention discrète.
 * Vu du jour de la restauration : une base complète, et des plans, des fonds,
 * des médias d'urgence et des configurations de modules disparus. Un défaut de
 * sauvegarde ne se découvre qu'au pire moment — c'est ce qui le rend grave.
 *
 * On passe donc par PharData, intégré à PHP : pas de shell, rien à installer,
 * et le pool peut rester durci. « tar » ne sert plus que de secours quand
 * l'extension Phar n'est pas là.
 */
function _sa_archiver_fichiers(string $tenantKey, string $dir, string $baseNom): array
{
    $dossiers = _sa_dossiers_fichiers($tenantKey);
    if ($dossiers === []) {
        return ['fait' => false, 'raison' => 'aucun fichier à sauvegarder'];
    }

    $racine = dirname(__DIR__, 2);
    $cible  = rtrim($dir, '/\\') . DIRECTORY_SEPARATOR . $baseNom . '-fichiers.tar.gz';
    $resume = ['dossiers' => array_column($dossiers, 'chemin'),
               'total_fichiers' => array_sum(array_column($dossiers, 'fichiers'))];

    // ── Voie normale : PharData ──────────────────────────────────────────
    // phar.readonly ne s'applique qu'aux archives EXÉCUTABLES (.phar) ; un
    // .tar reste inscriptible même quand il vaut 1, ce qui est le cas par
    // défaut et doit le rester.
    if (class_exists('PharData')) {
        $tar = substr($cible, 0, -3);           // …-fichiers.tar
        try {
            if (is_file($tar))   @unlink($tar);
            if (is_file($cible)) @unlink($cible);

            $phar = new PharData($tar);
            foreach ($dossiers as $d) {
                // Chemins RELATIFS à la racine : l'archive se déplie là où on
                // la déplie, et non dans un /var/www/… figé à la sauvegarde.
                // (buildFromDirectory() rangerait tout à plat, en perdant le
                //  « data/plans/ » qui dit où le fichier doit revenir.)
                $base = rtrim($d['chemin'], '/');
                // Liste filtrée par _sa_dossiers_fichiers (réglages des autres
                // clients exclus) — on n'archive QUE celle-ci.
                foreach ($d['liste'] as $chemin) {
                    $interne = $base . '/' . ltrim(str_replace('\\', '/',
                        substr($chemin, strlen($d['absolu']))), '/');
                    $phar->addFile($chemin, $interne);
                }
            }
            $phar->compress(Phar::GZ);
            unset($phar);
            if (is_file($tar)) @unlink($tar);

            if (is_file($cible)) {
                @chmod($cible, 0600);
                return ['fait' => true, 'fichier' => basename($cible),
                        'octets' => filesize($cible), 'moyen' => 'phardata'] + $resume;
            }
        } catch (\Throwable $e) {
            if (isset($tar) && is_file($tar)) @unlink($tar);
            // On retombe sur « tar », s'il est joignable.
        }
    }

    // ── Secours : le tar du système, si le shell est ouvert ──────────────
    if (function_exists('exec') && function_exists('shell_exec')
        && trim((string)@shell_exec('command -v tar')) !== '') {
        // tar archive des dossiers ENTIERS : en multi-tenant, extensions/config
        // mêlerait les réglages des autres clients — on l'en retire.
        if (TenantResolver::isMultiTenant() && $tenantKey !== '') {
            $dossiers = array_values(array_filter($dossiers, fn($d) => $d['chemin'] !== 'extensions/config'));
            if ($dossiers === []) return ['fait' => false, 'raison' => 'aucun fichier propre au client'] + $resume;
        }
        $args = implode(' ', array_map(fn($d) => escapeshellarg($d['chemin']), $dossiers));
        @exec(sprintf('tar -C %s -czf %s %s 2>&1',
            escapeshellarg($racine), escapeshellarg($cible), $args), $sortie, $code);
        if ($code === 0 && is_file($cible)) {
            @chmod($cible, 0600);
                return ['fait' => true, 'fichier' => basename($cible),
                    'octets' => filesize($cible), 'moyen' => 'tar'] + $resume;
        }
        return ['fait' => false,
                'raison' => 'tar a échoué : ' . implode(' ', array_slice($sortie ?? [], 0, 2))]
               + $resume;
    }

    return ['fait' => false,
            'raison' => 'ni l\'extension Phar ni « tar » ne sont disponibles — '
                      . 'fichiers NON sauvegardés'] + $resume;
}

function _sa_do_backup(array $tenant, ?string $customDir, ?bool $overrideCompress = null): array {
    $dbCfg = $tenant['base_de_donnees'] ?? [];
    $driver = $dbCfg['driver'] ?? 'sqlite';
    $sv = $tenant['sauvegarde'] ?? [];
    $compress = $overrideCompress !== null ? $overrideCompress : (bool)($sv['compresser'] ?? true);

    // Dossier de destination
    $dir = $customDir ?: ($sv['dossier'] ?? 'data/backups');
    $dir = _sa_resolve_path($dir);
    if (!is_dir($dir) && !@mkdir($dir, 0750, true)) {
        throw new \RuntimeException("Impossible de créer le dossier : {$dir}");
    }
    if (!is_writable($dir)) {
        throw new \RuntimeException("Dossier non inscriptible : {$dir}");
    }
    // Une sauvegarde contient TOUTE la base (comptes, empreintes, secrets chiffrés) :
    // dossier fermé aux autres comptes du serveur, et jamais servi par le web, même
    // sous Apache ou un dossier personnalisé placé dans la racine du site.
    @chmod($dir, 0750);
    if (!is_file($dir . '/.htaccess')) @file_put_contents($dir . '/.htaccess', "Require all denied\nDeny from all\n");
    if (!is_file($dir . '/index.html')) @file_put_contents($dir . '/index.html', '');

    $tenantKey = $tenant['_key'] ?? 'tenant';
    $fname = _sa_backup_filename($tenantKey, $driver, $compress);
    $outPath = rtrim($dir, '/\\') . DIRECTORY_SEPARATOR . $fname;
    // Écrite sous un nom provisoire, renommée une fois complète : une
    // sauvegarde interrompue (arrêt du serveur, disque plein) ne laisse pas un
    // fichier tronqué qui porte le nom d'une sauvegarde valable. Le provisoire
    // restant est retiré par la rotation (même horodatage) ou au prochain essai.
    $final = $outPath;
    $outPath .= '.partiel';
    @unlink($outPath);

    if ($driver === 'sqlite') {
        $src = $dbCfg['path'] ?? '';
        $src = _sa_resolve_path($src);
        if (!is_file($src)) throw new \RuntimeException("Fichier SQLite introuvable : {$src}");

        // Instantané cohérent (WAL replié) plutôt qu'une copie à chaud du .db.
        if ($compress) {
            $snap = $final . '.tmpdb';
            @unlink($snap);
            _sa_snapshot_sqlite($src, $snap);
            $in = fopen($snap, 'rb');
            $out = gzopen($outPath, 'wb9');
            if (!$in || !$out) { @unlink($snap); throw new \RuntimeException("Impossible d'ouvrir les fichiers pour compression."); }
            $ecrit = true;
            while (!feof($in)) { if (gzwrite($out, (string)fread($in, 65536)) === false) { $ecrit = false; break; } }
            fclose($in); $ferme = gzclose($out);
            @unlink($snap);
            if (!$ecrit || !$ferme) { @unlink($outPath); throw new \RuntimeException("Échec de l'écriture → {$final} (disque plein ?)"); }
        } else {
            _sa_snapshot_sqlite($src, $outPath);
        }
    } else {
        // pgsql / mariadb : dump SQL via PDO (fallback universel sans dépendre de pg_dump/mysqldump)
        $db = new \Database($dbCfg);
        $db->ensureFullSchema(); // s'assurer que toutes les colonnes lazy sont présentes
        // [] : une sauvegarde doit pouvoir restaurer une installation entière,
        // comptes compris. L'export entre clients, lui, garde l'exclusion.
        $sql = _sa_dump_sql_via_pdo($db->getPdo(), $driver, []);
        if ($compress) {
            $gz = gzopen($outPath, 'wb9');
            if (!$gz) throw new \RuntimeException("Impossible d'ouvrir {$final}");
            $ecrit = gzwrite($gz, $sql);
            if (!gzclose($gz) || $ecrit === false) {
                @unlink($outPath);
                throw new \RuntimeException("Échec de l'écriture → {$final} (disque plein ?)");
            }
        } else {
            if (file_put_contents($outPath, $sql) !== strlen($sql)) {
                @unlink($outPath);
                throw new \RuntimeException("Échec de l'écriture → {$final} (disque plein ?)");
            }
        }
    }
    if (!@rename($outPath, $final)) {
        @unlink($outPath);
        throw new \RuntimeException("Impossible de nommer la sauvegarde → {$final}");
    }
    $outPath = $final;
    @chmod($outPath, 0600);   // lisible du seul compte du serveur web

    // ── Les fichiers, à côté du SQL ──────────────────────────────────────
    // Le dump ne les contient pas : ils vivent sur le disque. Une sauvegarde
    // qui les oublie restaure une base complète et des plans sans image.
    // « .db » aussi : une sauvegarde SQLite produisait sinon
    // « tenant_x_….db.gz-fichiers.tar.gz » au lieu de « tenant_x_…-fichiers.tar.gz ».
    $base = preg_replace('/\.(sql|db)(\.gz)?$/', '', $fname);
    $fichiers = _sa_archiver_fichiers($tenantKey, $dir, $base);

    return [
        'path' => $outPath,
        'size' => filesize($outPath) ?: 0,
        'name' => $fname,
        'fichiers' => $fichiers,
    ];
}

/**
 * Tables exclues des imports/exports BDD. Les comptes ne sont jamais ni
 * exportés ni importés — si besoin, l'admin les recrée manuellement après
 * un import. Ça évite tous les conflits de Login / Email / Id entre deux
 * bases qui partageraient certains comptes.
 *
 * - Utilisateurs     : les comptes eux-mêmes (login/mdp/rôle/email…)
 * - PushSubscriptions: abonnements Web Push liés à un UserId — deviendraient
 *                      orphelins sans les comptes correspondants.
 */
const SA_TABLES_EXCLUES_IMPORT_EXPORT = ['Utilisateurs', 'PushSubscriptions'];

/**
 * Dump minimaliste compatible pgsql/mariadb via PDO (INSERT statements).
 * Produit des INSERT simples + des SETVAL pour recaler les séquences Postgres.
 *
 * IMPORTANT : ce dump ne contient pas de DROP/TRUNCATE/SET privilégiés.
 * C'est le CODE D'IMPORT qui vide la base cible au préalable via
 * _sa_purge_database() et recrée le schéma vide via `new Database($dbCfg)`.
 * Cela permet de fonctionner avec un utilisateur PostgreSQL non-superuser.
 *
 * Les tables listées dans SA_TABLES_EXCLUES_IMPORT_EXPORT ne sont PAS dumpées
 * afin que les comptes de la base cible soient préservés à l'import.
 */
function _sa_dump_sql_via_pdo(PDO $pdo, string $driver, ?array $exclure = null): string {
    // L'EXCLUSION DÉPEND DE L'USAGE, ET ELLE ÉTAIT FIGÉE.
    //
    // « Utilisateurs » et « PushSubscriptions » sont écartés d'un EXPORT : on
    // transfère des données d'un client à un autre sans écraser ses comptes.
    // C'est juste pour un export ; c'était une faute pour une SAUVEGARDE.
    //
    // Une sauvegarde qui omet les comptes ne restaure pas une installation :
    // après une perte de disque, on retrouve ses équipements, ses contrats et
    // cinq ans de factures — et plus personne pour se connecter. Le défaut ne
    // se voit qu'au moment où l'on en a besoin.
    //
    // L'appelant décide donc : null = comportement d'export, [] = tout.
    $exclure = $exclure ?? SA_TABLES_EXCLUES_IMPORT_EXPORT;

    $out = "-- Larka dump tenant — " . date('Y-m-d H:i:s') . "\n";
    $out .= "-- Driver: {$driver}\n";
    $out .= "-- IMPORTANT : l'import via Larka purge la base avant d'exécuter ce script.\n";
    $out .= $exclure === []
        ? "-- Sauvegarde COMPLÈTE : toutes les tables, comptes compris.\n\n"
        : "-- Tables exclues (comptes utilisateurs préservés côté cible) : "
          . implode(', ', $exclure) . "\n\n";

    // Lister les tables
    if ($driver === 'pgsql') {
        $tables = $pdo->query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")->fetchAll(PDO::FETCH_COLUMN);
    } else {
        $tables = $pdo->query("SHOW TABLES")->fetchAll(PDO::FETCH_COLUMN);
    }

    // Filtrer les tables exclues (case-insensitive pour robustesse)
    $exclusLower = array_map('strtolower', $exclure);
    $tables = array_values(array_filter($tables, function($t) use ($exclusLower) {
        return !in_array(strtolower((string)$t), $exclusLower, true);
    }));

    // Dump des données
    foreach ($tables as $table) {
        $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $table);
        $out .= "-- Table: {$safe}\n";
        // LE DUMP NE PORTAIT QUE DES INSERT.
        // L'import recrée le schéma avec Database — qui ignore les tables des
        // modules (ext_*) et le journal. Leurs INSERT échouaient donc tous, et
        // l'import s'arrêtait… après avoir purgé la base cible. Chaque table
        // emporte désormais sa structure (sans effet sur une table existante).
        $ddl = _sa_ddl_table($pdo, $driver, (string)$table);
        if ($ddl !== null) $out .= $ddl . ";\n";
        $quoteTbl = ($driver === 'pgsql') ? "\"{$safe}\"" : "`{$safe}`";
        $rows = $pdo->query("SELECT * FROM {$quoteTbl}")->fetchAll(PDO::FETCH_ASSOC);
        if (empty($rows)) { $out .= "-- (vide)\n\n"; continue; }
        $cols = array_keys($rows[0]);
        if ($driver === 'pgsql') {
            $colList = '"' . implode('","', $cols) . '"';
        } else {
            $colList = '`' . implode('`,`', $cols) . '`';
        }
        foreach ($rows as $row) {
            $vals = array_map(function($v) use ($pdo) {
                if ($v === null) return 'NULL';
                if (is_int($v) || is_float($v)) return (string)$v;
                return $pdo->quote((string)$v);
            }, array_values($row));
            $out .= "INSERT INTO {$quoteTbl} ({$colList}) VALUES (" . implode(',', $vals) . ");\n";
        }
        $out .= "\n";
    }

    // Resync des séquences Postgres : après les INSERT explicites avec id forcé,
    // on pousse la séquence au MAX(id)+1 pour que les prochains INSERT sans id
    // ne génèrent pas de doublons. Ne nécessite AUCUN privilège spécial.
    if ($driver === 'pgsql') {
        $out .= "-- Resync des séquences après réinsertion (pas de privilège requis)\n";
        foreach ($tables as $table) {
            $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $table);
            try {
                $seqRow = $pdo->query("SELECT column_name, pg_get_serial_sequence('\"{$safe}\"', column_name) AS seq
                    FROM information_schema.columns
                    WHERE table_schema='public' AND table_name='{$safe}'
                    AND pg_get_serial_sequence('\"{$safe}\"', column_name) IS NOT NULL
                    LIMIT 1")->fetch(PDO::FETCH_ASSOC);
                if ($seqRow && !empty($seqRow['seq'])) {
                    $col = $seqRow['column_name'];
                    $out .= "SELECT setval('{$seqRow['seq']}', COALESCE((SELECT MAX(\"{$col}\") FROM \"{$safe}\"), 1), true);\n";
                }
            } catch (\Throwable $_) { /* table sans séquence, on ignore */ }
        }
    }

    return $out;
}

// _sa_ddl_table() : api/SauvegardeSql.php (partagée avec la sauvegarde d'avant mise à jour).

/**
 * Avant d'exécuter un dump : crée les tables et les colonnes qu'il remplit mais
 * que ni le schéma de Larka ni le dump lui-même (CREATE TABLE) ne créent —
 * tables de modules et colonnes ajoutées à la volée (par un écran, par un
 * module), quand le dump est antérieur à 3.0.0 et n'en porte pas la structure.
 * Les types sont déduits des valeurs : entiers, décimaux, sinon texte.
 *
 * @param string[] $stmts ordres du dump
 * @return string[] tables et colonnes créées
 */
function _sa_preparer_tables_import(PDO $pdo, string $driver, array $stmts): array {
    $pg = ($driver === 'pgsql');
    $q = fn(string $n): string => $pg ? '"' . str_replace('"', '""', $n) . '"' : '`' . str_replace('`', '``', $n) . '`';
    $sansCommentaires = fn(string $x): string => trim(preg_replace('/\A(?:[ \t]*(?:--[^\n]*)?\n)+/', '', $x));
    $nomCol = fn(string $c): string => trim($c, " \t\n\r\"`");

    $existantes = [];   // minuscules => nom réel
    $sql = $pg ? "SELECT tablename FROM pg_tables WHERE schemaname = current_schema()" : "SHOW TABLES";
    foreach ($pdo->query($sql)->fetchAll(PDO::FETCH_COLUMN) as $t) $existantes[strtolower((string)$t)] = (string)$t;

    // 1. En-têtes des INSERT : tables visées et colonnes citées (début de l'ordre
    //    seulement — un INSERT de document peut peser plusieurs Mo).
    $creesParLeDump = [];
    $entetes = [];   // minuscules => ['nom' => …, 'cols' => [colonne => true], 'ordres' => [indices]]
    foreach ($stmts as $k => $brut) {
        $s = $sansCommentaires($brut);
        if (preg_match('/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z0-9_]+)/i', $s, $m)) {
            $creesParLeDump[strtolower($m[1])] = true;
            continue;
        }
        if (!preg_match('/^INSERT\s+INTO\s+["`]?([A-Za-z0-9_]+)["`]?\s*\(([^)]*)\)\s*VALUES/i', substr($s, 0, 20000), $m)) continue;
        $l = strtolower($m[1]);
        if (isset($creesParLeDump[$l])) continue;   // structure exacte fournie par le dump
        $entetes[$l]['nom'] = $m[1];
        foreach (explode(',', $m[2]) as $c) $entetes[$l]['cols'][$nomCol($c)] = true;
        $entetes[$l]['ordres'][] = $k;
    }

    // 2. Colonnes à créer : toutes pour une table absente, les manquantes sinon.
    $aCreer = [];
    foreach ($entetes as $l => $e) {
        $cols = array_keys($e['cols']);
        if (isset($existantes[$l])) {
            $t = $existantes[$l];
            try {
                if ($pg) {
                    $st = $pdo->prepare("SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?");
                    $st->execute([$t]);
                    $dejaLa = $st->fetchAll(PDO::FETCH_COLUMN);
                } else {
                    $dejaLa = $pdo->query('SHOW COLUMNS FROM ' . $q($t))->fetchAll(PDO::FETCH_COLUMN);
                }
            } catch (\Throwable $x) { continue; }
            $dejaLa = array_map('strtolower', array_map('strval', $dejaLa));
            $cols = array_values(array_filter($cols, fn($c) => !in_array(strtolower($c), $dejaLa, true)));
            if ($cols === []) continue;
        }
        $aCreer[$l] = array_fill_keys($cols, ['int' => true, 'num' => true, 'vu' => false]);
    }
    if ($aCreer === []) return [];

    // 3. Types déduits des valeurs, pour ces seules tables.
    $motif = '/^INSERT\s+INTO\s+["`]?[A-Za-z0-9_]+["`]?\s*\(([^)]*)\)\s*VALUES\s*\((.*)\)\s*$/is';
    foreach ($aCreer as $l => $cols) {
        foreach ($entetes[$l]['ordres'] as $k) {
            if (!preg_match($motif, $sansCommentaires($stmts[$k]), $m)) continue;
            $cs = array_map($nomCol, explode(',', $m[1]));
            $vs = _sa_valeurs_insert($m[2], !$pg);
            if (count($vs) !== count($cs)) continue;
            foreach ($cs as $i => $c) {
                if (!isset($cols[$c]) || $vs[$i] === null) continue;
                $v = $vs[$i];
                $cols[$c]['vu'] = true;
                if ($v[0] === "'" || !is_numeric($v)) { $cols[$c]['int'] = false; $cols[$c]['num'] = false; }
                elseif (!preg_match('/^-?\d+$/', $v)) { $cols[$c]['int'] = false; }
            }
        }
        $aCreer[$l] = $cols;
    }

    // 4. Création.
    $type = function (array $e) use ($pg): string {
        if (!$e['vu'] || (!$e['int'] && !$e['num'])) return $pg ? 'TEXT' : 'LONGTEXT';
        if ($e['int']) return 'BIGINT';
        return $pg ? 'DOUBLE PRECISION' : 'DOUBLE';
    };
    $faits = [];
    foreach ($aCreer as $l => $cols) {
        try {
            if (!isset($existantes[$l])) {
                $defs = [];
                $pk = false;
                foreach ($cols as $c => $e) {
                    if (!$pk && strtolower($c) === 'id' && $e['int']) {
                        $defs[] = $q($c) . ($pg ? ' SERIAL PRIMARY KEY' : ' INT AUTO_INCREMENT PRIMARY KEY');
                        $pk = true;
                    } else {
                        $defs[] = $q($c) . ' ' . $type($e);
                    }
                }
                $pdo->exec('CREATE TABLE IF NOT EXISTS ' . $q($entetes[$l]['nom']) . ' (' . implode(', ', $defs) . ')');
                $faits[] = $entetes[$l]['nom'];
            } else {
                foreach ($cols as $c => $e) {
                    $pdo->exec('ALTER TABLE ' . $q($existantes[$l]) . ' ADD COLUMN ' . $q($pg ? strtolower($c) : $c) . ' ' . $type($e));
                    $faits[] = $existantes[$l] . '.' . $c;
                }
            }
        } catch (\Throwable $x) { /* l'INSERT échouera et sera rapporté */ }
    }
    return $faits;
}

/**
 * Valeurs littérales de la liste VALUES d'un INSERT de dump : NULL, nombres,
 * chaînes entre apostrophes ('' échappé ; \' aussi pour MariaDB). Les chaînes
 * sont rendues AVEC leur apostrophe initiale, pour les distinguer des nombres.
 *
 * @return array<int, ?string>
 */
function _sa_valeurs_insert(string $liste, bool $antislash = false): array {
    $out = [];
    $n = strlen($liste);
    $i = 0;
    while ($i < $n) {
        while ($i < $n && ($liste[$i] === ' ' || $liste[$i] === ',' || $liste[$i] === "\n")) $i++;
        if ($i >= $n) break;
        if ($liste[$i] === "'") {
            $j = $i + 1;
            while ($j < $n) {
                if ($antislash && $liste[$j] === '\\') { $j += 2; continue; }
                if ($liste[$j] === "'") { if ($j + 1 < $n && $liste[$j + 1] === "'") { $j += 2; continue; } break; }
                $j++;
            }
            $out[] = "'" . substr($liste, $i + 1, max(0, $j - $i - 1));
            $i = $j + 1;
        } else {
            $j = strpos($liste, ',', $i);
            if ($j === false) $j = $n;
            $brut = trim(substr($liste, $i, $j - $i));
            $out[] = strcasecmp($brut, 'NULL') === 0 ? null : $brut;
            $i = $j + 1;
        }
    }
    return $out;
}

/**
 * Découpe un script SQL en instructions individuelles, en respectant les
 * chaînes littérales. Bien plus robuste qu'un simple explode(';') qui casse dès
 * qu'une valeur texte contient ";".
 *
 * LES ÉCHAPPEMENTS PAR ANTISLASH DE MARIADB N'ÉTAIENT PAS COMPRIS.
 * Notre propre dump MariaDB passe par PDO::quote(), qui échappe l'apostrophe en
 * « \' » (et non « '' »). Le découpage ne connaissait que « '' » : sur la
 * première valeur contenant une apostrophe (« l'équipement »), il croyait la
 * chaîne terminée, coupait au « ; » suivant au milieu d'un texte, et l'import
 * échouait — alors que la base cible venait d'être purgée. Reproduit.
 *
 * On traite donc l'antislash comme échappement DANS une chaîne pour MySQL/MariaDB
 * ($antislash = true). Pour PostgreSQL (standard_conforming_strings), l'antislash
 * est littéral et seul « '' » échappe : $antislash = false conserve ce comportement.
 *
 * @param bool $antislash true pour MySQL/MariaDB (antislash échappe dans une chaîne)
 * @return string[]
 */
function _sa_split_sql_statements(string $sql, bool $antislash = false): array {
    $stmts = [];
    $buf = '';
    $len = strlen($sql);
    $inString = false;     // true si on est dans une ' ... '
    $inLineComment = false; // true si on est dans -- ... \n
    $i = 0;
    while ($i < $len) {
        $c = $sql[$i];
        $next = $i + 1 < $len ? $sql[$i + 1] : '';

        if ($inLineComment) {
            $buf .= $c;
            if ($c === "\n") $inLineComment = false;
            $i++; continue;
        }

        if (!$inString && $c === '-' && $next === '-') {
            $inLineComment = true;
            $buf .= $c;
            $i++; continue;
        }

        // Antislash dans une chaîne MySQL : le caractère suivant est littéral
        // (\' \" \\ …), il ne peut donc ni fermer la chaîne ni couper l'ordre.
        if ($inString && $antislash && $c === '\\' && $next !== '') {
            $buf .= $c . $next;
            $i += 2; continue;
        }

        if ($c === "'") {
            if ($inString && $next === "'") {
                // '' échappé = un seul ' dans la chaîne
                $buf .= "''";
                $i += 2; continue;
            }
            $inString = !$inString;
            $buf .= $c;
            $i++; continue;
        }

        if ($c === ';' && !$inString) {
            $stmts[] = $buf;
            $buf = '';
            $i++; continue;
        }

        $buf .= $c;
        $i++;
    }
    if (trim($buf) !== '') $stmts[] = $buf;
    return $stmts;
}

/**
 * Vide totalement une base PG/MariaDB : DROP de toutes les tables et séquences
 * du schéma courant. À utiliser avant un import de BDD complet.
 *
 * Stratégie : on évite SET session_replication_role (réservé au superuser PG)
 * et SET FOREIGN_KEY_CHECKS=0 (nécessite FILE/SUPER privilege sur certains MySQL).
 * À la place on boucle : on essaye DROP ... CASCADE en plusieurs passes pour
 * absorber les dépendances circulaires.
 *
 * Pour SQLite : n/a — on écrase le fichier directement.
 */
function _sa_purge_database(PDO $pdo, string $driver): void {
    if ($driver === 'pgsql') {
        // 1. DROP des tables (CASCADE pour gérer les FK) — boucle jusqu'à épuisement
        $maxPasses = 5;
        for ($pass = 0; $pass < $maxPasses; $pass++) {
            $tables = $pdo->query("SELECT tablename FROM pg_tables WHERE schemaname='public'")->fetchAll(PDO::FETCH_COLUMN);
            if (empty($tables)) break;
            $dropped = 0;
            foreach ($tables as $t) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $t);
                try {
                    $pdo->exec("DROP TABLE IF EXISTS \"{$safe}\" CASCADE");
                    $dropped++;
                } catch (\Throwable $_) { /* réessayer à la passe suivante */ }
            }
            if ($dropped === 0) break;
        }

        // 2. Séquences orphelines
        try {
            $seqs = $pdo->query("SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema='public'")->fetchAll(PDO::FETCH_COLUMN);
            foreach ($seqs as $s) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $s);
                try { $pdo->exec("DROP SEQUENCE IF EXISTS \"{$safe}\" CASCADE"); } catch (\Throwable $_) {}
            }
        } catch (\Throwable $_) {}

        // 3. Vues éventuelles
        try {
            $views = $pdo->query("SELECT viewname FROM pg_views WHERE schemaname='public'")->fetchAll(PDO::FETCH_COLUMN);
            foreach ($views as $v) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $v);
                try { $pdo->exec("DROP VIEW IF EXISTS \"{$safe}\" CASCADE"); } catch (\Throwable $_) {}
            }
        } catch (\Throwable $_) {}

        // 4. Fonctions / procédures stockées
        try {
            $funs = $pdo->query("
                SELECT n.nspname || '.' || p.proname || '(' ||
                       pg_get_function_identity_arguments(p.oid) || ')' AS sig
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public'
                  AND p.prokind IN ('f', 'p')
            ")->fetchAll(PDO::FETCH_COLUMN);
            foreach ($funs as $sig) {
                try { $pdo->exec("DROP FUNCTION IF EXISTS $sig CASCADE"); } catch (\Throwable $_) {}
            }
        } catch (\Throwable $_) {}

        // 5. Types personnalisés / ENUMs / domaines
        try {
            $types = $pdo->query("
                SELECT t.typname FROM pg_type t
                JOIN pg_namespace n ON n.oid = t.typnamespace
                WHERE n.nspname = 'public'
                  AND t.typtype IN ('e', 'c', 'd')
                  AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relname = t.typname)
            ")->fetchAll(PDO::FETCH_COLUMN);
            foreach ($types as $tname) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $tname);
                try { $pdo->exec("DROP TYPE IF EXISTS \"{$safe}\" CASCADE"); } catch (\Throwable $_) {}
            }
        } catch (\Throwable $_) {}

        // 6. Vérification finale : il ne doit rester aucune table
        try {
            $remaining = $pdo->query("SELECT COUNT(*) FROM pg_tables WHERE schemaname='public'")->fetchColumn();
            if ($remaining > 0) {
                throw new \RuntimeException("$remaining table(s) restante(s) après purge — vérifiez les permissions de l'utilisateur PostgreSQL.");
            }
        } catch (\Throwable $e) {
            // Remonte l'erreur pour information
            throw $e;
        }

    } elseif ($driver === 'mariadb' || $driver === 'mysql') {
        // Essayer SET FOREIGN_KEY_CHECKS (session-level, normalement dispo sans privilège spécial)
        try { $pdo->exec("SET FOREIGN_KEY_CHECKS = 0"); } catch (\Throwable $_) {}
        $maxPasses = 5;
        for ($pass = 0; $pass < $maxPasses; $pass++) {
            $tables = $pdo->query("SHOW TABLES")->fetchAll(PDO::FETCH_COLUMN);
            if (empty($tables)) break;
            $dropped = 0;
            foreach ($tables as $t) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $t);
                try { $pdo->exec("DROP TABLE IF EXISTS `{$safe}`"); $dropped++; } catch (\Throwable $_) {}
            }
            if ($dropped === 0) break;
        }
        try { $pdo->exec("SET FOREIGN_KEY_CHECKS = 1"); } catch (\Throwable $_) {}
    }
    // SQLite : cette fonction n'est pas appelée (on écrase le fichier)
}

/**
 * Applique la rotation : au-delà de « garder » SAUVEGARDES, les plus anciennes
 * sont supprimées.
 *
 * ELLE COMPTAIT DES FICHIERS, PAS DES SAUVEGARDES. Chaque sauvegarde en
 * produit deux (la base, et « …-fichiers.tar.gz ») : « garder 30 » n'en
 * gardait que 15, et pouvait séparer une base de ses fichiers. Et le préfixe
 * « tenant_alpha_ » attrapait aussi les sauvegardes d'un tenant « alpha_b » :
 * la rotation de l'un supprimait celles de l'autre. Les fichiers sont désormais
 * groupés par horodatage, exigé juste après la clé.
 */
function _sa_rotate_backups(string $dir, string $tenantKey, int $keep): array {
    if (!is_dir($dir)) return [];
    $safeKey = preg_replace('/[^a-z0-9_.-]/i', '_', $tenantKey);
    $motif = '/^tenant_' . preg_quote($safeKey, '/') . '_(\d{8}_\d{6})(?:\.|-fichiers)/';
    $groupes = [];
    foreach (scandir($dir) ?: [] as $f) {
        if (preg_match($motif, $f, $m)) $groupes[$m[1]][] = $f;
    }
    krsort($groupes);   // horodatage AAAAMMJJ_HHMMSS : l'ordre alphabétique est l'ordre chronologique
    $removed = [];
    foreach (array_slice($groupes, max(1, $keep), null, true) as $fichiers) {
        foreach ($fichiers as $f) {
            if (@unlink($dir . DIRECTORY_SEPARATOR . $f)) $removed[] = $f;
        }
    }
    return $removed;
}

// ── Sauvegarde manuelle (à la demande) ────────────────────────────────────────
if ($action === 'superadmin_tenant_backup_now' && $method === 'POST') {
    require_superadmin();
    $body = get_body();
    $key = trim($body['key'] ?? '');
    $destination = $body['destination'] ?? null; // dossier personnalisé optionnel
    $compress = isset($body['compresser']) ? (bool)$body['compresser'] : null;

    if (!$key) json_error('Clé du tenant requise.');
    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    $tenant = $tenants[$key];
    $tenant['_key'] = $key;

    try {
        $result = _sa_do_backup($tenant, $destination, $compress);
        // Rotation (basée sur le dossier effectif utilisé)
        $keep = (int)($tenant['sauvegarde']['garder'] ?? 30);
        $dirUsed = dirname($result['path']);
        $removed = _sa_rotate_backups($dirUsed, $key, $keep);

        // Mémoriser la date de la dernière sauvegarde dans le tenant
        $tenant['sauvegarde']['derniere'] = date('Y-m-d H:i:s');
        TenantResolver::upsertTenant($key, $tenant);

        json_ok([
            'message'  => 'Sauvegarde créée.',
            'fichier'  => $result['name'],
            'chemin'   => $result['path'],
            'taille'   => $result['size'],
            'rotation' => $removed,
        ]);
    } catch (\Throwable $e) {
        json_error('Erreur sauvegarde : ' . $e->getMessage(), 500);
    }
}

// ── Lister les sauvegardes existantes d'un tenant ─────────────────────────────
if ($action === 'superadmin_tenant_backup_list' && $method === 'GET') {
    require_superadmin();
    $key = trim($_GET['key'] ?? '');
    if (!$key) json_error('Clé du tenant requise.');
    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    $tenant = $tenants[$key];
    $dir = _sa_resolve_path($tenant['sauvegarde']['dossier'] ?? 'data/backups');
    $safeKey = preg_replace('/[^a-z0-9_.-]/i', '_', $key);
    // Horodatage exigé juste après la clé (« alpha » ne liste pas les
    // sauvegardes d'« alpha_b ») ; fichiers en cours d'écriture écartés.
    $motif = '/^tenant_' . preg_quote($safeKey, '/') . '_\d{8}_\d{6}(?:\.|-fichiers)/';

    $files = [];
    if (is_dir($dir)) {
        foreach (scandir($dir) as $f) {
            if (!preg_match($motif, $f) || preg_match('/\.(partiel|tmpdb|tar)$/', $f)) continue;
            $full = $dir . DIRECTORY_SEPARATOR . $f;
            $files[] = [
                'nom'     => $f,
                'taille'  => filesize($full) ?: 0,
                'date'    => date('Y-m-d H:i:s', filemtime($full)),
            ];
        }
    }
    usort($files, fn($a, $b) => strcmp($b['date'], $a['date']));

    json_ok([
        'dossier'    => $dir,
        'fichiers'   => $files,
        'derniere'   => $tenant['sauvegarde']['derniere'] ?? null,
    ]);
}

// ── Export de la BDD complète (téléchargement direct) ─────────────────────────
if ($action === 'superadmin_tenant_export_db' && $method === 'GET') {
    require_superadmin();
    $key = trim($_GET['key'] ?? '');
    $compress = ($_GET['compress'] ?? '1') === '1';
    if (!$key) json_error('Clé du tenant requise.');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    $tenant = $tenants[$key];
    $tenant['_key'] = $key;
    $dbCfg = $tenant['base_de_donnees'];
    $driver = $dbCfg['driver'] ?? 'sqlite';
    $fname = _sa_backup_filename($key, $driver, $compress);

    // Reset output buffer
    while (ob_get_level()) ob_end_clean();

    if ($driver === 'sqlite') {
        $src = _sa_resolve_path($dbCfg['path'] ?? '');
        if (!is_file($src)) json_error('Fichier SQLite introuvable.', 404);

        // On ne peut pas streamer le fichier source directement car il contient
        // les comptes (Utilisateurs + PushSubscriptions). On en fait un INSTANTANÉ
        // cohérent (WAL replié — une simple copy() à chaud serait tronquée), on y
        // vide ces tables, puis on streame la copie — la base d'origine n'est pas
        // touchée.
        $tmp = tempnam(sys_get_temp_dir(), 'gmao_exp_');
        @unlink($tmp); // VACUUM INTO exige un fichier cible absent
        try { _sa_snapshot_sqlite($src, $tmp); }
        catch (\Throwable $e) { @unlink($tmp); json_error('Échec instantané pour export : ' . $e->getMessage(), 500); }
        try {
            $tmpPdo = new PDO('sqlite:' . $tmp);
            $tmpPdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            foreach (SA_TABLES_EXCLUES_IMPORT_EXPORT as $tbl) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $tbl);
                try { $tmpPdo->exec("DELETE FROM \"{$safe}\""); } catch (\Throwable $_) { /* table absente : ignorer */ }
            }
            // VACUUM pour réduire la taille du fichier exporté (facultatif mais propre)
            try { $tmpPdo->exec('VACUUM'); } catch (\Throwable $_) {}
            $tmpPdo = null;
        } catch (\Throwable $e) {
            @unlink($tmp);
            json_error('Erreur lors du filtrage des comptes à l\'export : ' . $e->getMessage(), 500);
        }

        header('Content-Type: application/octet-stream');
        header('Content-Disposition: attachment; filename="' . $fname . '"');
        if ($compress) {
            // Streamer gzippé depuis la copie filtrée
            $in = fopen($tmp, 'rb');
            $gz = gzopen('php://output', 'wb9');
            while (!feof($in)) { gzwrite($gz, fread($in, 65536)); }
            fclose($in); gzclose($gz);
        } else {
            header('Content-Length: ' . filesize($tmp));
            readfile($tmp);
        }
        @unlink($tmp);
    } else {
        try {
            $db = new \Database($dbCfg);
            $db->ensureFullSchema();
            $sql = _sa_dump_sql_via_pdo($db->getPdo(), $driver);
            header('Content-Type: application/octet-stream');
            header('Content-Disposition: attachment; filename="' . $fname . '"');
            if ($compress) echo gzencode($sql, 9);
            else echo $sql;
        } catch (\Throwable $e) {
            json_error('Erreur export : ' . $e->getMessage(), 500);
        }
    }
    exit;
}

// ── Import de la BDD complète (upload d'un fichier) ───────────────────────────
if ($action === 'superadmin_tenant_import_db' && $method === 'POST') {
    require_superadmin();
    $key = trim($_POST['key'] ?? $_GET['key'] ?? '');
    if (!$key) json_error('Clé du tenant requise.');

    $tenants = TenantResolver::getAllTenants();
    if (!isset($tenants[$key])) json_error('Tenant inconnu.');

    if (!isset($_FILES['fichier']) || $_FILES['fichier']['error'] !== UPLOAD_ERR_OK) {
        $err = $_FILES['fichier']['error'] ?? 'aucun fichier';
        json_error('Upload échoué (code ' . $err . '). Vérifiez post_max_size / upload_max_filesize.', 400);
    }

    $tenant = $tenants[$key];
    $dbCfg = $tenant['base_de_donnees'];
    $driver = $dbCfg['driver'] ?? 'sqlite';

    $tmpFile = $_FILES['fichier']['tmp_name'];
    $origName = $_FILES['fichier']['name'] ?? 'import';
    $isGz = str_ends_with(strtolower($origName), '.gz');

    // Sauvegarde de sûreté AVANT l'import (automatique).
    // L'IMPORT CONTINUAIT MÊME QUAND ELLE AVAIT ÉCHOUÉ.
    // Un import purge la base cible avant d'écrire : sans filet, une sauvegarde
    // ratée transforme la moindre erreur d'import en perte définitive. On refuse
    // donc l'import si la sauvegarde ne s'est pas faite, sauf override explicite
    // (?sans_sauvegarde=1) assumé par l'exploitant.
    $safetyBackup = null;
    $sansSauvegarde = !empty($_POST['sans_sauvegarde']) || !empty($_GET['sans_sauvegarde']);
    try {
        $tenantWithKey = $tenant; $tenantWithKey['_key'] = $key;
        $safetyBackup = _sa_do_backup($tenantWithKey, null, true);
    } catch (\Throwable $e) {
        if (!$sansSauvegarde) {
            json_error('Import annulé : la sauvegarde de sûreté préalable a échoué (' . $e->getMessage()
                . '). Aucune donnée n\'a été touchée. Corrigez la sauvegarde, ou relancez avec '
                . '« sans_sauvegarde » si vous assumez l\'absence de filet.', 500);
        }
        // Override explicite : on continue sans filet.
    }

    try {
        if ($driver === 'sqlite') {
            $dest = _sa_resolve_path($dbCfg['path'] ?? '');
            if (!$dest) json_error('Chemin SQLite non configuré.', 500);
            $dir = dirname($dest);
            if (!is_dir($dir)) @mkdir($dir, 0755, true);

            // ── Snapshot des comptes de la base cible AVANT écrasement ────────
            // On écrase le fichier SQLite en bloc, ce qui efface aussi les comptes
            // actuels. On les mémorise pour les restaurer juste après, afin que
            // l'import ne touche PAS aux comptes (ni import, ni perte).
            $comptesSnap = [];
            $debug = ['snapshot_avant' => [], 'vidage_apres' => [], 'reinjection' => []];
            if (is_file($dest)) {
                try {
                    $snapPdo = new PDO('sqlite:' . $dest);
                    $snapPdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
                    foreach (SA_TABLES_EXCLUES_IMPORT_EXPORT as $tbl) {
                        $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $tbl);
                        try {
                            $rows = $snapPdo->query("SELECT * FROM \"{$safe}\"")->fetchAll(PDO::FETCH_ASSOC);
                            if (is_array($rows) && !empty($rows)) {
                                $comptesSnap[$safe] = [
                                    'cols' => array_keys($rows[0]),
                                    'rows' => array_map('array_values', $rows),
                                ];
                                $debug['snapshot_avant'][$safe] = count($rows);
                            } else {
                                $debug['snapshot_avant'][$safe] = 0;
                            }
                        } catch (\Throwable $e) {
                            $debug['snapshot_avant'][$safe] = 'err:' . substr($e->getMessage(), 0, 80);
                        }
                    }
                    $snapPdo = null;
                } catch (\Throwable $e) {
                    $debug['snapshot_avant']['_ouverture'] = 'err:' . substr($e->getMessage(), 0, 80);
                }
            } else {
                $debug['snapshot_avant']['_fichier'] = 'absent (nouvelle base)';
            }

            // Écraser le .db en laissant un ancien WAL/SHM à côté corrompt la
            // base rouverte (SQLite rejoue un journal qui n'est plus le sien).
            // On invalide la sentinelle de schéma et on retire les fichiers
            // annexes AVANT de poser le nouveau fichier.
            try { (new \Database($dbCfg))->invalidateSchemaSentinel(); } catch (\Throwable $_) {}
            foreach ([$dest . '-wal', $dest . '-shm', $dest . '-journal'] as $f) {
                if (is_file($f)) @unlink($f);
            }

            if ($isGz) {
                // Décompresser
                $in = gzopen($tmpFile, 'rb');
                $out = fopen($dest, 'wb');
                if (!$in || !$out) json_error("Impossible d'ouvrir les fichiers.", 500);
                while (!gzeof($in)) { fwrite($out, gzread($in, 65536)); }
                gzclose($in); fclose($out);
            } else {
                if (!copy($tmpFile, $dest)) json_error('Échec copie.', 500);
            }
            // Vérif minimale : entête SQLite
            $fh = fopen($dest, 'rb');
            $magic = fread($fh, 16); fclose($fh);
            if (!str_starts_with($magic, 'SQLite format 3')) {
                json_error('Fichier invalide (en-tête SQLite non détecté). La sauvegarde de sûreté a été conservée : ' . ($safetyBackup['name'] ?? 'n/a'), 400);
            }

            // ── Restauration des comptes cibles ───────────────────────────────
            // 1) On garantit que les tables de comptes existent (au cas où le
            //    dump importé était filtré sans ces tables).
            // 2) On vide tout ce que le dump aurait pu y mettre.
            // 3) On réinjecte le snapshot pris AVANT l'écrasement.
            // Les comptes de la base cible sont ainsi STRICTEMENT les mêmes
            // qu'avant l'import — rien n'a été importé, rien n'a été perdu.
            $comptesRestaures = [];
            try {
                $dbImp = new \Database($dbCfg);
                $dbImp->ensureFullSchemaWithoutSeeds();
                $pdoImp = $dbImp->getPdo();

                foreach (SA_TABLES_EXCLUES_IMPORT_EXPORT as $tbl) {
                    $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $tbl);

                    // (2) Vider la table dans le fichier importé
                    try {
                        // Compter avant DELETE pour debug
                        $nbAvant = (int)$pdoImp->query("SELECT COUNT(*) FROM \"{$safe}\"")->fetchColumn();
                        $pdoImp->exec("DELETE FROM \"{$safe}\"");
                        $debug['vidage_apres'][$safe] = "vidé ({$nbAvant} ligne(s) du dump importé supprimée(s))";
                    } catch (\Throwable $e) {
                        $debug['vidage_apres'][$safe] = 'err:' . substr($e->getMessage(), 0, 80);
                        continue;
                    }

                    // (3) Réinjecter le snapshot cible, s'il y en avait un
                    if (empty($comptesSnap[$safe])) {
                        $debug['reinjection'][$safe] = 'aucun snapshot (base cible était vide)';
                        continue;
                    }
                    $snap = $comptesSnap[$safe];
                    $colList = '"' . implode('","', $snap['cols']) . '"';
                    $nbOk = 0; $nbErr = 0;
                    foreach ($snap['rows'] as $row) {
                        $placeholders = implode(',', array_fill(0, count($row), '?'));
                        try {
                            $stmt = $pdoImp->prepare("INSERT INTO \"{$safe}\" ({$colList}) VALUES ({$placeholders})");
                            $stmt->execute($row);
                            $nbOk++;
                        } catch (\Throwable $_) { $nbErr++; /* skip */ }
                    }
                    $debug['reinjection'][$safe] = "{$nbOk} ligne(s) réinjectée(s)" . ($nbErr > 0 ? ", {$nbErr} skippée(s) pour incompatibilité schéma" : '');
                    if ($nbOk > 0) $comptesRestaures[] = "{$safe} ({$nbOk})";
                }
                unset($dbImp);
            } catch (\Throwable $e) {
                $debug['reinjection']['_erreur_globale'] = $e->getMessage();
            }

            // ── Synchroniser le registre sa_comptes_locaux ────────────────────
            // Les comptes actuels viennent d'être réinjectés. Le registre peut
            // contenir des entrées fantômes venues du dump importé ou manquer
            // des comptes locaux. On resynchronise avec la BDD qui est la vérité.
            try {
                $dbFinal = new \Database($dbCfg);
                $usersFinal = $dbFinal->getAllUtilisateurs();
                $nbSync = TenantResolver::syncLocalAccountsForTenant($key, $usersFinal);
                $debug['registre_sync'] = "{$nbSync} entrée(s) modifiée(s) dans sa_comptes_locaux";
                unset($dbFinal);
            } catch (\Throwable $e) {
                $debug['registre_sync'] = 'err:' . substr($e->getMessage(), 0, 80);
            }

            json_ok([
                'message'           => 'Import SQLite réussi. Les comptes de cette base ont été conservés (l\'import n\'a pas touché aux comptes).',
                'sauvegarde_avant'  => $safetyBackup['name'] ?? null,
                'comptes_preserves' => $comptesRestaures,
                'debug'             => $debug,
            ]);
        } else {
            // pgsql / mariadb : exécuter le SQL
            $sql = $isGz
                ? gzdecode(file_get_contents($tmpFile))
                : file_get_contents($tmpFile);
            if ($sql === false || $sql === null) json_error('Fichier illisible ou corrompu.', 400);

            $db = new \Database($dbCfg);
            $pdo = $db->getPdo();

            // ── Snapshot des comptes de la base cible AVANT purge ─────────────
            // La purge qui suit va tout DROP, y compris les comptes. On les
            // mémorise pour les réinjecter après import — ainsi les comptes
            // de la base cible ne sont PAS impactés (ni par perte, ni par
            // import depuis le dump source).
            $comptesSnap = [];
            foreach (SA_TABLES_EXCLUES_IMPORT_EXPORT as $tbl) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $tbl);
                $quoteTbl = ($driver === 'pgsql') ? "\"{$safe}\"" : "`{$safe}`";
                try {
                    $rows = $pdo->query("SELECT * FROM {$quoteTbl}")->fetchAll(PDO::FETCH_ASSOC);
                    if (is_array($rows) && !empty($rows)) {
                        $comptesSnap[$safe] = [
                            'cols' => array_keys($rows[0]),
                            'rows' => array_map('array_values', $rows),
                        ];
                    }
                } catch (\Throwable $_) { /* table absente : ignorer */ }
            }

            // ── PURGE : vider complètement la base cible avant d'importer ────
            // Principe : DROP toutes les tables du schéma public (PG) ou de la DB (MariaDB).
            // Le SQL importé doit contenir les CREATE TABLE (via pg_dump/mysqldump) OU nos
            // dumps internes qui s'appuient sur des tables déjà présentes — donc on laisse
            // Database->initTables() recréer le schéma via le ctor \Database ci-dessus si besoin.
            try {
                _sa_purge_database($pdo, $driver);
                // Recréer le schéma COMPLET SANS SEEDS : tables principales +
                // migrations lazy (Energie, Carbone…), mais AUCUN INSERT de
                // données par défaut (Listes, Configuration, admin) car le dump
                // importé fournira ses propres données avec des ids précis
                // qui entreraient en collision avec les seeds.
                // Le 2e paramètre `true` désactive les seeds dès le ctor.
                $db2 = new \Database($dbCfg, true);
                $db2->ensureFullSchemaWithoutSeeds();
                unset($db2);
            } catch (\Throwable $e) {
                json_error('Erreur lors de la purge de la base avant import : ' . $e->getMessage()
                    . '. La sauvegarde de sûreté est conservée : ' . ($safetyBackup['name'] ?? 'n/a'), 500);
            }

            // Parser SQL qui respecte les chaînes (single quote doublé = échappé en SQL standard)
            // MariaDB/MySQL échappent par antislash (PDO::quote) ; PostgreSQL non.
            $stmts = _sa_split_sql_statements($sql, $driver !== 'pgsql');

            // Tables que le schéma de Larka ne crée pas : le journal, et celles
            // des modules ou d'autres tables encore, quand le dump (antérieur à
            // 3.0.0) n'en porte pas la structure.
            try { Journal::creerTable($pdo); } catch (\Throwable $_) {}
            try { _sa_preparer_tables_import($pdo, $driver, $stmts); } catch (\Throwable $_) {}

            // Note : on NE peut PAS mettre SET session_replication_role dans une transaction
            // côté Postgres — il doit s'exécuter au niveau session. Donc pas de beginTransaction
            // pour pgsql. Pour MariaDB on exécute séquentiellement aussi (TRUNCATE autocommit).
            $errors = [];
            $executed = 0;
            try {
                foreach ($stmts as $s) {
                    // UN COMMENTAIRE EN TÊTE FAISAIT SAUTER L'ORDRE QUI SUIT.
                    //
                    // Le découpage se fait sur « ; », donc un fichier commenté
                    // produit des morceaux de la forme :
                    //
                    //     -- Equipements (10)
                    //     INSERT INTO Equipements ...
                    //
                    // « str_starts_with($s, '--') » écartait le morceau ENTIER,
                    // INSERT compris. Sur un export commenté, une ligne par
                    // section disparaissait — sans erreur, sans avertissement,
                    // et sans que le compteur d'ordres exécutés le laisse voir.
                    //
                    // On retire donc les lignes de commentaire en tête, puis on
                    // regarde s'il reste quelque chose à exécuter.
                    // Le motif tolère les lignes VIDES entre les commentaires :
                    // un en-tête de fichier en comporte toujours, et s'arrêter
                    // à la première laissait le reste du bloc — donc l'ordre
                    // qui suit — considéré comme un commentaire.
                    $s = trim(preg_replace('/\A(?:[ \t]*(?:--[^\n]*)?\n)+/', '', $s));
                    if ($s === '' || str_starts_with($s, '--')) continue;
                    try {
                        $pdo->exec($s);
                        $executed++;
                    } catch (\Throwable $e) {
                        // Conserver la trace mais continuer pour les warnings non bloquants
                        $errors[] = substr($e->getMessage(), 0, 200) . ' // stmt=' . substr($s, 0, 120);
                        if (count($errors) > 5) {
                            throw new \RuntimeException("Trop d'erreurs SQL lors de l'import. Première : " . $errors[0]);
                        }
                    }
                }
            } catch (\Throwable $e) {
                // Réactiver les FK au cas où (MariaDB uniquement — PG n'en a pas besoin)
                try {
                    if ($driver !== 'pgsql') $pdo->exec("SET FOREIGN_KEY_CHECKS = 1");
                } catch (\Throwable $_) {}
                json_error('Erreur SQL à l\'import : ' . $e->getMessage() . '. La sauvegarde de sûreté est conservée : ' . ($safetyBackup['name'] ?? 'n/a'), 500);
            }

            // S'assurer que les FK MariaDB sont réactivées (PG : rien à faire)
            try {
                if ($driver !== 'pgsql') $pdo->exec("SET FOREIGN_KEY_CHECKS = 1");
            } catch (\Throwable $_) {}

            // ── Restauration des comptes cibles APRÈS import ─────────────────
            // 1) Vider les tables de comptes (enlève tout ce que l'import
            //    aurait pu y écrire en cas de dump non filtré).
            // 2) Réinjecter le snapshot pris AVANT la purge.
            // 3) Resync des séquences Postgres pour éviter les collisions.
            $comptesRestaures = [];
            foreach (SA_TABLES_EXCLUES_IMPORT_EXPORT as $tbl) {
                $safe = preg_replace('/[^a-zA-Z0-9_]/', '', $tbl);
                $quoteTbl = ($driver === 'pgsql') ? "\"{$safe}\"" : "`{$safe}`";

                // (1) Vider
                try { $pdo->exec("DELETE FROM {$quoteTbl}"); }
                catch (\Throwable $_) { continue; }

                // (2) Réinjecter
                if (empty($comptesSnap[$safe])) continue;
                $snap = $comptesSnap[$safe];
                $colList = ($driver === 'pgsql')
                    ? '"' . implode('","', $snap['cols']) . '"'
                    : '`' . implode('`,`', $snap['cols']) . '`';
                $nbOk = 0;
                foreach ($snap['rows'] as $row) {
                    $placeholders = implode(',', array_fill(0, count($row), '?'));
                    try {
                        $stmt = $pdo->prepare("INSERT INTO {$quoteTbl} ({$colList}) VALUES ({$placeholders})");
                        $stmt->execute($row);
                        $nbOk++;
                    } catch (\Throwable $_) { /* incompatibilité de schéma : skip */ }
                }
                if ($nbOk > 0) $comptesRestaures[] = "{$safe} ({$nbOk})";

                // (3) Resync séquence Postgres sur MAX(id)+1
                if ($driver === 'pgsql') {
                    try {
                        $seqRow = $pdo->query("SELECT column_name, pg_get_serial_sequence('\"{$safe}\"', column_name) AS seq
                            FROM information_schema.columns
                            WHERE table_schema='public' AND table_name='{$safe}'
                            AND pg_get_serial_sequence('\"{$safe}\"', column_name) IS NOT NULL
                            LIMIT 1")->fetch(PDO::FETCH_ASSOC);
                        if ($seqRow && !empty($seqRow['seq'])) {
                            $col = $seqRow['column_name'];
                            $pdo->exec("SELECT setval('{$seqRow['seq']}', COALESCE((SELECT MAX(\"{$col}\") FROM \"{$safe}\"), 1), true)");
                        }
                    } catch (\Throwable $_) {}
                }
            }

            // ── Synchroniser le registre sa_comptes_locaux ────────────────────
            // Même logique que pour SQLite (voir commentaire ci-dessus).
            $registreSync = null;
            try {
                $dbFinal = new \Database($dbCfg);
                $usersFinal = $dbFinal->getAllUtilisateurs();
                $nbSync = TenantResolver::syncLocalAccountsForTenant($key, $usersFinal);
                $registreSync = "{$nbSync} entrée(s) modifiée(s)";
                unset($dbFinal);
            } catch (\Throwable $e) {
                $registreSync = 'err:' . substr($e->getMessage(), 0, 80);
            }

            json_ok([
                'message'           => 'Import ' . strtoupper($driver) . ' réussi (' . $executed . ' instructions). Les comptes de cette base ont été conservés (l\'import n\'a pas touché aux comptes).',
                'sauvegarde_avant'  => $safetyBackup['name'] ?? null,
                'avertissements'    => $errors,
                'comptes_preserves' => $comptesRestaures,
                'registre_sync'     => $registreSync,
            ]);
        }
    } catch (\Throwable $e) {
        json_error('Erreur import : ' . $e->getMessage(), 500);
    }
}

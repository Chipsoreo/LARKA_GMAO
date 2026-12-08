<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Routes : Chorus Pro (proxy PISTE)
 *
 * Actions : chorus_visibility, chorus_status, chorus_token_test, chorus_call
 *           chorus_recues, chorus_recue_detail, chorus_recue_pdf,
 *           chorus_recue_importer, chorus_facture_pdf
 * Proxy sécurisé vers l'API Chorus Pro (facturation publique).
 *
 * Côté métier : Larka est DESTINATAIRE des factures (la collectivité reçoit
 * celles de ses prestataires). Les services utilisés sont ceux du
 * « récipiendaire » : rechercher/recipiendaire, consulter/recipiendaire,
 * telecharger/groupe. Une facture reçue peut être importée dans la
 * facturation de Larka (table Factures, colonne ChorusId) et rattachée à une
 * ou plusieurs interventions ; son PDF est alors conservé dans Documents
 * (EntiteType « Facture »).
 *
 * Pour tester sans compte PISTE : api/outils/chorus-simulateur.php.
 *
 * SÉCURITÉ — LARKA NE FAIT QUE LIRE DANS CHORUS PRO.
 * Le compte technique a les droits du gestionnaire principal de la structure
 * (et de ses autres structures). Toute opération qui modifierait Chorus —
 * traiter, rejeter, déposer, compléter… — est refusée par cpro_appel(),
 * console technique comprise : le circuit de la facture reste celui du
 * portail, Larka n'y bloque ni n'y change rien. Autres garde-fous :
 *   - hôtes : PISTE / Chorus officiels ; boucle locale (simulateur) en sandbox seulement ;
 *   - aucune redirection suivie (l'en-tête cpro-account ne part que vers l'hôte configuré) ;
 *   - TLS toujours vérifié en production ;
 *   - console technique désactivée par défaut, et en lecture seule elle aussi ;
 *   - quota par compte, et chaque appel inscrit au journal de sécurité.
 */

// ── Helpers Chorus ──────────────────────────────────────────────────────────
if (!function_exists('cpro_cfg')) {
function cpro_cfg(string $key, $default = null) {
    static $cfg = null;
    if ($cfg === null) {
        // Priorité au $_cfg global (config.php) : secrets déjà déchiffrés et
        // surchargés par .env. Relire config.json brut contournait les deux
        // (secrets chiffrés illisibles, variables .env ignorées).
        global $_cfg;
        if (isset($_cfg['chorus_pro']) && is_array($_cfg['chorus_pro'])) {
            $cfg = $_cfg['chorus_pro'];
        } else {
            $cfgFile = __DIR__ . '/../../config.json';
            if (!file_exists($cfgFile)) json_error('config.json introuvable.', 404);
            $all = json_decode(file_get_contents($cfgFile), true);
            if ($all === null) json_error('config.json invalide : ' . json_last_error_msg(), 500);
            $cfg = $all['chorus_pro'] ?? [];
            if (class_exists('ConfigCrypto')) {
                $tmp = ['chorus_pro' => $cfg];
                try { ConfigCrypto::decryptSensitiveFields($tmp); } catch (\Throwable $e) {}
                $cfg = $tmp['chorus_pro'];
            }
        }
        // Multi-organisation : une organisation peut avoir SA configuration Chorus Pro
        // (Configuration → API → Chorus Pro), avec son propre compte technique.
        $propre = cpro_config_organisation();
        if ($propre !== null) {
            $GLOBALS['_cpro_config_propre'] = true;
            // Adresses : celles saisies dans l'organisation (PISTE, ou simulateur pour
            // l'exploitant), sinon déduites de l'environnement. TLS et CA : les siens, sinon ceux du serveur.
            $cfg = $propre + ['api_base_url' => '', 'oauth_url' => '',
                              'tls_verify' => $cfg['tls_verify'] ?? true, 'ca_bundle_path' => $cfg['ca_bundle_path'] ?? ''];
        }
    }
    return $cfg[$key] ?? $default;
}

/**
 * Configuration Chorus Pro propre à l'organisation courante (registre du Super
 * Admin, secrets déchiffrés), ou null si elle n'en a pas (configuration du serveur).
 */
function cpro_config_organisation(): ?array {
    if (!class_exists('TenantResolver', false)) return null;
    try {
        // Installation simple : une seule organisation, « default ».
        $org = TenantResolver::isMultiTenant() ? (string)($GLOBALS['_currentTenantKey'] ?? '') : 'default';
        if ($org === '') return null;
        $c = TenantResolver::getApiConfig('chorus', 'org_' . $org);
    } catch (\Throwable $e) {
        return null;
    }
    if (!is_array($c) || empty($c['utiliser'])) return null;
    foreach (['client_secret', 'technical_password'] as $k) {
        $v = (string)($c[$k] ?? '');
        if ($v !== '' && class_exists('ConfigCrypto') && ConfigCrypto::isEncrypted($v)) {
            try { $c[$k] = ConfigCrypto::decrypt($v); } catch (\Throwable $e) { $c[$k] = ''; }
        }
    }
    unset($c['utiliser']);
    return $c;
}

function cpro_is_active(): bool {
    return (bool)cpro_cfg('actif', false);
}

function cpro_is_client_configured(): bool {
    return trim((string)cpro_cfg('client_id', '')) !== ''
        && trim((string)cpro_cfg('client_secret', '')) !== '';
}

function cpro_is_technical_configured(): bool {
    return trim((string)cpro_cfg('technical_login', '')) !== ''
        && trim((string)cpro_cfg('technical_password', '')) !== '';
}

function cpro_resolve_hosts(): array {
    $env = strtolower((string)cpro_cfg('environnement', 'sandbox'));
    $apiBase  = trim((string)cpro_cfg('api_base_url', ''));
    $oauthUrl = trim((string)cpro_cfg('oauth_url', ''));

    // Si les URLs ne sont pas renseignées, déduire depuis l'environnement
    if ($apiBase === '') {
        $apiBase = $env === 'production'
            ? 'https://api.piste.gouv.fr'
            : 'https://sandbox-api.piste.gouv.fr';
    }
    if ($oauthUrl === '') {
        $oauthUrl = $env === 'production'
            ? 'https://oauth.piste.gouv.fr/api/oauth/token'
            : 'https://sandbox-oauth.piste.gouv.fr/api/oauth/token';
    }

    $apiHost   = parse_url($apiBase, PHP_URL_HOST) ?: '';
    $oauthHost = parse_url($oauthUrl, PHP_URL_HOST) ?: '';

    $official = (
        ($env === 'sandbox'    && $apiHost === 'sandbox-api.piste.gouv.fr' && $oauthHost === 'sandbox-oauth.piste.gouv.fr') ||
        ($env === 'production' && $apiHost === 'api.piste.gouv.fr'         && $oauthHost === 'oauth.piste.gouv.fr')
    );

    return compact('env', 'apiBase', 'oauthUrl', 'apiHost', 'oauthHost', 'official');
}

function cpro_tls_config(): array {
    // En production, la vérification TLS ne se désactive pas : un compte aux
    // droits de gestionnaire principal ne transite pas sur un canal non vérifié.
    $verify = (bool)cpro_cfg('tls_verify', true)
        || strtolower((string)cpro_cfg('environnement', 'sandbox')) === 'production';
    $cafile = trim((string)cpro_cfg('ca_bundle_path', ''));
    if ($cafile !== '' && !str_starts_with($cafile, '/') && !preg_match('~^[A-Za-z]:~', $cafile)) {
        $base = realpath(__DIR__ . '/../../') ?: (__DIR__ . '/../../');
        $cafile = rtrim(str_replace('\\', '/', $base), '/') . '/' . ltrim(str_replace('\\', '/', $cafile), '/');
    }
    return ['verify' => $verify, 'cafile' => $cafile];
}

/**
 * Échec d'un appel Chorus. Par défaut, répond tout de suite (json_error) ;
 * sous cpro_sans_couper(), lève une exception que l'appelant peut traiter —
 * l'import d'une facture ne doit pas échouer parce que son PDF manque.
 */
class CproErreur extends \RuntimeException {}
function cpro_erreur(string $message, int $code = 400): void {
    if (!empty($GLOBALS['_cpro_lever'])) throw new CproErreur($message, $code);
    json_error($message, $code);
}
function cpro_sans_couper(callable $f) {
    $avant = $GLOBALS['_cpro_lever'] ?? false;
    $GLOBALS['_cpro_lever'] = true;
    try { return $f(); } finally { $GLOBALS['_cpro_lever'] = $avant; }
}

/** Hôtes officiels de PISTE et de Chorus Pro. */
function cpro_hote_officiel(string $hote): bool {
    return (bool)preg_match('/(^|\.)(piste\.gouv\.fr|aife\.economie\.gouv\.fr|aife\.finances\.rie\.gouv\.fr|chorus-pro\.gouv\.fr)$/i', $hote);
}
/**
 * URL autorisée : HTTPS vers un hôte officiel ; ou, en sandbox seulement, la
 * boucle locale (simulateur). Les secrets ne partent nulle part ailleurs,
 * même si la configuration a été modifiée.
 */
function cpro_url_autorisee(string $url): ?string {
    $p = parse_url($url);
    $schema = strtolower((string)($p['scheme'] ?? '')); $hote = strtolower((string)($p['host'] ?? ''));
    if ($hote === '' || isset($p['user']) || isset($p['pass'])) return 'adresse invalide';
    $local = in_array($hote, ['127.0.0.1', 'localhost', '[::1]', '::1'], true);
    if ($local) {
        return strtolower((string)cpro_cfg('environnement', 'sandbox')) === 'production'
            ? 'la boucle locale (simulateur) n\'est admise qu\'en environnement sandbox' : null;
    }
    if ($schema !== 'https') return 'HTTPS obligatoire';
    if (!cpro_hote_officiel($hote)) return 'hôte « ' . $hote . ' » hors de PISTE / Chorus Pro';
    return null;
}

/** Trace de chaque appel à Chorus Pro (journal de sécurité, visible dans le Journal). */
function cpro_audit(string $quoi, bool $succes, string $detail = ''): void {
    if (!class_exists('SecurityLog')) return;
    $u = $GLOBALS['_cpro_user'] ?? [];
    SecurityLog::audit('chorus_appel', [
        'login' => (string)($u['Login'] ?? '?'), 'role' => (string)($u['Role'] ?? ''),
        'tenant' => (string)($GLOBALS['_currentTenantKey'] ?? ''),
        'action' => defined('LARKA_ACTION_COURANTE') ? LARKA_ACTION_COURANTE : 'chorus',
        'target_action' => mb_substr($quoi, 0, 200), 'success' => $succes, 'reason' => mb_substr($detail, 0, 200),
    ]);
}

/**
 * Opérations de LECTURE de l'API Chorus Pro. Tout le reste est refusé : Larka
 * ne modifie jamais rien dans Chorus (statut, rejet, dépôt…).
 */
function cpro_chemin_lecture(string $path): bool {
    $p = '/' . ltrim($path, '/');
    if (!preg_match('~^/cpro/[a-z]+/v1/(rechercher|consulter|telecharger|recuperer|lister|monCompte/recuperer)(/[A-Za-z0-9_\-]+)*$~', $p)) return false;
    return !preg_match('~/(traiter|soumettre|deposer|completer|recycler|corriger|ajouter|creer|modifier|supprimer|rejeter|valider|suspendre|mettre|demander|transmettre|synchroniser)~i', $p);
}

function cpro_http(string $method, string $url, array $headers = [], $body = null): array {
    if (($refus = cpro_url_autorisee($url)) !== null) {
        cpro_audit('appel refusé : ' . (parse_url($url, PHP_URL_HOST) ?: '?'), false, $refus);
        cpro_erreur('Adresse Chorus Pro refusée : ' . $refus . '. Vérifiez Configuration → API → Chorus Pro.', 400);
    }
    $tls = cpro_tls_config();

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER         => true,
            CURLOPT_CUSTOMREQUEST  => strtoupper($method),
            // Aucune redirection : l'en-tête cpro-account (login et mot de
            // passe du compte technique) partirait vers l'hôte de destination.
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS | CURLPROTO_HTTP, // http : boucle locale seulement (cpro_url_autorisee)
            CURLOPT_CONNECTTIMEOUT => 12,
            CURLOPT_TIMEOUT        => 45,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_SSL_VERIFYPEER => $tls['verify'],
            CURLOPT_SSL_VERIFYHOST => $tls['verify'] ? 2 : 0,
        ]);
        if ($tls['verify'] && $tls['cafile'] !== '') {
            curl_setopt($ch, CURLOPT_CAINFO, $tls['cafile']);
        }
        if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        $raw = curl_exec($ch);
        if ($raw === false) {
            $err = curl_error($ch);
            cpro_erreur('Erreur réseau Chorus Pro : ' . $err, 502);
        }
        $headerSize = (int)curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        $status     = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $respBody   = substr($raw, $headerSize);
    } else {
        $ssl = [
            'verify_peer'      => $tls['verify'],
            'verify_peer_name' => $tls['verify'],
            'allow_self_signed' => !$tls['verify'],
        ];
        if ($tls['verify'] && $tls['cafile'] !== '') $ssl['cafile'] = $tls['cafile'];
        $opts = [
            'http' => [
                'method'        => strtoupper($method),
                'header'        => implode("\r\n", $headers),
                'ignore_errors' => true,
                'follow_location' => 0,
                'timeout'       => 45,
            ],
            'ssl' => $ssl,
        ];
        if ($body !== null) $opts['http']['content'] = $body;
        $ctx = stream_context_create($opts);
        $respBody = @file_get_contents($url, false, $ctx);
        if ($respBody === false) {
            cpro_erreur('Erreur réseau Chorus Pro : échec de connexion.', 502);
        }
        $status = 0;
        global $http_response_header;
        if (is_array($http_response_header ?? null)) {
            if (preg_match('#HTTP/\S+\s+(\d{3})#', implode("\n", $http_response_header), $m)) {
                $status = (int)$m[1];
            }
        }
    }

    return ['status' => $status, 'body' => $respBody];
}

function cpro_get_token(): string {
    $cacheDir  = __DIR__ . '/../../data';
    if (!is_dir($cacheDir)) @mkdir($cacheDir, 0755, true);
    // Le secret entre dans la clé : changer de secret invalide le jeton en cache.
    $cacheFile = $cacheDir . '/chorus_token_' . sha1(cpro_resolve_hosts()['oauthUrl'] . '|' . (string)cpro_cfg('client_id', '') . '|' . hash('sha256', (string)cpro_cfg('client_secret', ''))) . '.json';

    if (file_exists($cacheFile)) {
        $cached = json_decode((string)file_get_contents($cacheFile), true);
        if (is_array($cached) && !empty($cached['access_token']) && (int)($cached['expires_at'] ?? 0) > time() + 30) {
            return (string)$cached['access_token'];
        }
    }

    $hosts = cpro_resolve_hosts();
    $form  = http_build_query([
        'grant_type'    => 'client_credentials',
        'client_id'     => (string)cpro_cfg('client_id', ''),
        'client_secret' => (string)cpro_cfg('client_secret', ''),
        'scope'         => 'openid',
    ], '', '&', PHP_QUERY_RFC3986);

    $res = cpro_http('POST', $hosts['oauthUrl'], [
        'Accept: application/json',
        'Content-Type: application/x-www-form-urlencoded',
    ], $form);

    $json = json_decode((string)$res['body'], true);
    if ($res['status'] < 200 || $res['status'] >= 300 || !is_array($json) || empty($json['access_token'])) {
        $msg = is_array($json) ? ($json['error_description'] ?? $json['error'] ?? '') : '';
        cpro_erreur('Échec OAuth Chorus Pro' . ($msg ? ' : ' . $msg : '.'), 502);
    }

    $ttl = max(60, ((int)($json['expires_in'] ?? 3600)) - 60);
    @file_put_contents($cacheFile, json_encode([
        'access_token' => (string)$json['access_token'],
        'expires_at'   => time() + $ttl,
    ], JSON_UNESCAPED_UNICODE), LOCK_EX);
    @chmod($cacheFile, 0600);
    // Jetons d'une configuration précédente (autre secret, autre client) : supprimés.
    foreach (glob($cacheDir . '/chorus_token_*.json') ?: [] as $ancien) {
        if ($ancien !== $cacheFile) @unlink($ancien);
    }

    return (string)$json['access_token'];
}

/**
 * Droit d'utiliser le proxy Chorus Pro.
 *
 * FIX SÉCURITÉ : chorus_call et chorus_token_test n'exigeaient qu'une
 * session. N'importe quel compte — Demandeur compris — pouvait donc appeler
 * N'IMPORTE QUEL point d'API /cpro/ (dépôt et traitement de factures inclus)
 * avec le COMPTE TECHNIQUE de l'organisation. Et les règles de visibilité
 * (domaines autorisés, connexion Microsoft exigée) n'étaient appliquées
 * qu'à l'affichage, côté navigateur.
 * Désormais : Administrateur / Gestionnaire uniquement, et mêmes règles de
 * visibilité que chorus_visibility, vérifiées ici.
 */
function cpro_exiger_acces(array $user, array $roles = ['Admin', 'Gestionnaire']): void {
    require_role($user, $roles);
    $GLOBALS['_cpro_user'] = $user;
    $raison = cpro_refus_visibilite($user);
    if ($raison !== '') { cpro_audit('accès refusé', false, $raison); cpro_erreur($raison, 403); }
    // Quota par compte : 120 appels par minute couvrent largement l'usage de
    // l'écran, pas une aspiration des factures de la structure.
    if (function_exists('check_rate_limit') && function_exists('cle_debit_compte')) {
        check_rate_limit(cle_debit_compte('chorus_', $user), 120, 60);
    }
}

/** Console technique : désactivée par défaut (gestionnaires seulement, comme tout l'écran). */
function cpro_console_active(): bool {
    return (bool)cpro_cfg('console_technique', false);
}

/** Raison du refus selon chorus_pro.visibility, ou '' si l'accès est permis. */
function cpro_refus_visibilite(array $user): string {
    // Multi-tenant : la configuration Chorus est unique (config.json) et
    // porte UN compte technique, donc les factures d'UNE structure. Sans
    // rattachement explicite, tous les tenants voyaient les factures de cette
    // structure. Il faut désormais désigner l'organisation qui l'utilise.
    if (class_exists('TenantResolver', false) && TenantResolver::isMultiTenant() && !cpro_config_organisation()) {
        $org = trim((string)cpro_cfg('organisation', ''));
        $cur = (string)($GLOBALS['_currentTenantKey'] ?? '');
        if ($org === '') return "Chorus Pro n'est pas configuré pour cette organisation (Configuration → API → Chorus Pro).";
        if ($org !== $cur) return "Chorus Pro est rattaché à une autre organisation.";
    }
    $vis = cpro_cfg('visibility', []);
    if (!is_array($vis)) return '';
    $domains = $vis['allowed_domains'] ?? [];
    if (!empty($domains) && is_array($domains)) {
        // Comptes Google et nombre de comptes locaux n'ont que leur login
        // comme adresse : on s'y rabat quand il en est une.
        $email  = (string)($user['Email'] ?? '');
        if ($email === '' && str_contains((string)($user['Login'] ?? ''), '@')) $email = (string)$user['Login'];
        $domain = strtolower(substr(strrchr($email, '@') ?: '', 1));
        // Sans adresse, le domaine ne peut pas être vérifié : refus (le
        // contrôle d'origine laissait passer les comptes sans email).
        if ($domain === '' || !in_array($domain, array_map('strtolower', $domains), true)) {
            return $domain === ''
                ? "Chorus Pro est réservé aux comptes d'un domaine autorisé (aucune adresse email sur ce compte)."
                : 'Votre domaine email (' . $domain . ') n\'est pas autorisé pour Chorus Pro.';
        }
    }
    if (!empty($vis['require_microsoft'])) {
        $provider = (string)($user['Provider'] ?? 'local');
        if (strtolower($provider) !== 'microsoft') {
            return 'L\'accès Chorus Pro nécessite une connexion Microsoft (actuellement : ' . $provider . ').';
        }
    }
    return '';
}

/**
 * Appel POST à un service Chorus Pro. Renvoie la réponse JSON décodée.
 * Coupe la requête (json_error) sur erreur HTTP ou sur codeRetour ≠ 0, sauf
 * pour les codes listés dans $codesTolere (renvoyés tels quels à l'appelant).
 */
function cpro_appel(string $path, array $payload, array $codesTolere = [], bool $brut = false): array {
    if (!cpro_is_active()) cpro_erreur('Le proxy Chorus Pro est désactivé.', 400);
    if (!cpro_is_client_configured()) cpro_erreur('Client PISTE non configuré.', 400);
    if (!cpro_is_technical_configured()) cpro_erreur('Compte technique Chorus non configuré.', 400);
    if (!cpro_chemin_lecture($path)) {
        cpro_audit('écriture refusée : ' . $path, false, 'lecture seule');
        cpro_erreur('Larka ne fait que lire dans Chorus Pro : cette opération (' . $path . ') se fait sur le portail Chorus Pro.', 403);
    }

    $hosts = cpro_resolve_hosts();
    $token = cpro_get_token();
    $cproAccount = base64_encode((string)cpro_cfg('technical_login', '') . ':' . (string)cpro_cfg('technical_password', ''));
    $url  = rtrim($hosts['apiBase'], '/') . '/' . ltrim($path, '/');
    $body = json_encode($payload === [] ? new \stdClass() : $payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

    $res = cpro_http('POST', $url, [
        'Accept: application/json',
        'Content-Type: application/json;charset=utf-8',
        'Authorization: Bearer ' . $token,
        'cpro-account: ' . $cproAccount,
    ], $body);

    $json = json_decode((string)$res['body'], true);
    cpro_audit($path . (isset($payload['identifiantFactureCPP']) ? ' #' . $payload['identifiantFactureCPP'] : (isset($payload['listeFacture'][0]['idFacture']) ? ' #' . $payload['listeFacture'][0]['idFacture'] : '')),
        $res['status'] >= 200 && $res['status'] < 300, 'HTTP ' . $res['status']);
    if ($res['status'] === 401) {
        // Jeton refusé (révoqué, secret changé) : on l'oublie pour le prochain appel.
        foreach (glob(__DIR__ . '/../../data/chorus_token_*.json') ?: [] as $f) @unlink($f);
    }
    if ($res['status'] < 200 || $res['status'] >= 300) {
        $msg = is_array($json) ? ($json['libelle'] ?? $json['message'] ?? $json['error'] ?? '') : '';
        if ($msg === '' ) $msg = mb_substr(trim(strip_tags((string)$res['body'])), 0, 300);
        cpro_erreur('Erreur Chorus Pro (HTTP ' . $res['status'] . ')' . ($msg !== '' ? ' : ' . $msg : ''), 502);
    }
    if (!is_array($json)) {
        if ($brut) return ['raw' => (string)$res['body']];
        cpro_erreur('Réponse Chorus Pro illisible.', 502);
    }
    if ($brut) return $json;
    $code = (int)($json['codeRetour'] ?? 0);
    if ($code !== 0 && !in_array($code, $codesTolere, true)) {
        cpro_erreur('Chorus Pro a refusé la demande (code ' . $code . ') : ' . (string)($json['libelle'] ?? 'sans détail'), 502);
    }
    return $json;
}

/** Identifiant de l'utilisateur Chorus (compte technique), s'il est renseigné. */
function cpro_id_utilisateur(): int {
    return max(0, (int)cpro_cfg('id_utilisateur_courant', 0));
}

/** Date Chorus (« 2026-03-14 », « 2026-03-14T10:00:00.000+0100 », timestamp ms) → AAAA-MM-JJ. */
function cpro_date($v): string {
    if ($v === null || $v === '') return '';
    if (is_numeric($v)) {
        $n = (float)$v; if ($n > 1e11) $n /= 1000;
        return date('Y-m-d', (int)$n);
    }
    $v = (string)$v;
    return preg_match('/^(\d{4}-\d{2}-\d{2})/', $v, $m) ? $m[1] : '';
}

/** Ligne de la liste des factures reçues, réduite aux champs utiles à l'écran. */
function cpro_normaliser_recue(array $f): array {
    $num = static fn($v) => is_numeric($v) ? (float)$v : 0.0;
    return [
        'idFacture'          => (string)($f['idFacture'] ?? $f['identifiantFactureCPP'] ?? ''),
        'numeroFacture'      => (string)($f['numeroFacture'] ?? ''),
        'dateFacture'        => cpro_date($f['dateFacture'] ?? ''),
        'dateDepot'          => cpro_date($f['dateDepot'] ?? ''),
        'fournisseur'        => (string)($f['designationFournisseur'] ?? ''),
        'codeFournisseur'    => (string)($f['codeFournisseur'] ?? ''),
        'serviceExecutant'   => (string)($f['nomServiceExecutant'] ?? $f['codeServiceExecutant'] ?? ''),
        'montantHT'          => $num($f['montantHT'] ?? 0),
        'montantTTC'         => $num($f['montantTTC'] ?? 0),
        'montantAPayer'      => $num($f['montantAPayer'] ?? 0),
        'devise'             => (string)($f['devise'] ?? 'EUR'),
        'statut'             => (string)($f['statut'] ?? ''),
        'numeroBonCommande'  => (string)($f['numeroBonCommande'] ?? ''),
        'numeroMarche'       => (string)($f['numeroMarche'] ?? ''),
        'typeFacture'        => (string)($f['typeFacture'] ?? ''),
        'telechargee'        => !empty($f['factureTelechargeeParDestinataire']),
    ];
}

/**
 * PDF d'une facture reçue. telecharger/groupe renvoie le fichier en base64 :
 * un PDF nu, ou une archive ZIP (facture + pièces jointes). Dans l'archive, la
 * facture est PJ00FAC…, à défaut PJ00XFAC… (Factur-X), à défaut le seul PDF.
 * Le code 20006 (« SMA indisponible ») se contourne souvent en redemandant
 * avec les pièces jointes complémentaires : on réessaie une fois ainsi.
 */
function cpro_pdf_facture(string $idFacture): string {
    if (!preg_match('/^\d{1,20}$/', $idFacture)) cpro_erreur('Identifiant de facture Chorus invalide.', 400);
    $payload = [
        'format' => 'PDF',
        'avecPiecesJointesComplementaires' => 'Non',
        'listeFacture' => [['idFacture' => (int)$idFacture]],
    ];
    if (($uid = cpro_id_utilisateur()) > 0) $payload['idUtilisateurCourant'] = $uid;
    $r = cpro_appel('/cpro/factures/v1/telecharger/groupe', $payload, [20006]);
    if ((int)($r['codeRetour'] ?? 0) === 20006) {
        $payload['avecPiecesJointesComplementaires'] = 'Oui';
        $r = cpro_appel('/cpro/factures/v1/telecharger/groupe', $payload);
    }
    $bin = base64_decode((string)($r['fichierResultat'] ?? ''), true);
    if ($bin === false || $bin === '') cpro_erreur('Chorus Pro n\'a renvoyé aucun fichier pour cette facture.', 502);

    if (str_starts_with($bin, '%PDF')) return $bin;
    if (!str_starts_with($bin, "PK")) cpro_erreur('Fichier Chorus Pro inattendu (ni PDF ni archive).', 502);
    if (!class_exists('ZipArchive')) cpro_erreur('Chorus Pro a renvoyé une archive : extension PHP zip requise pour en extraire la facture.', 500);

    $tmp = tempnam(sys_get_temp_dir(), 'cpro');
    file_put_contents($tmp, $bin);
    $zip = new \ZipArchive();
    if ($zip->open($tmp) !== true) { @unlink($tmp); cpro_erreur('Archive Chorus Pro illisible.', 502); }
    $choix = null; $pdfs = [];
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $nom = (string)$zip->getNameIndex($i);
        if (!preg_match('/\.pdf$/i', $nom)) continue;
        $pdfs[] = $i;
        $base = basename($nom);
        if (stripos($base, 'PJ00FAC') === 0) { $choix = $i; break; }
        if ($choix === null && stripos($base, 'PJ00XFAC') === 0) $choix = $i;
    }
    if ($choix === null && count($pdfs) === 1) $choix = $pdfs[0];
    $pdf = $choix !== null ? $zip->getFromIndex($choix, 30 * 1024 * 1024) : false;
    $zip->close(); @unlink($tmp);
    if (!is_string($pdf) || !str_starts_with($pdf, '%PDF')) cpro_erreur('Facture introuvable dans l\'archive Chorus Pro.', 502);
    return $pdf;
}

function cpro_envoyer_pdf(string $bin, string $nom): void {
    $nom = preg_replace('/[^A-Za-z0-9._-]+/', '_', $nom) ?: 'facture';
    if (!str_ends_with(strtolower($nom), '.pdf')) $nom .= '.pdf';
    if (ob_get_level()) ob_end_clean();
    header('Content-Type: application/pdf');
    header('Content-Disposition: ' . (($_GET['inline'] ?? '') === '1' ? 'inline' : 'attachment') . '; filename="' . $nom . '"');
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'; sandbox");
    header('Content-Length: ' . strlen($bin));
    header('Cache-Control: private, no-store');
    echo $bin;
    exit;
}
} // end function_exists('cpro_cfg')

// ── Visibilité (accès conditionnel) ─────────────────────────────────────────
if ($action === 'chorus_visibility') {
    $user = require_auth();
    $vis  = cpro_cfg('visibility', []);
    // Même règle que celle appliquée aux appels (cpro_exiger_acces).
    $reason = in_array($user['Role'] ?? '', ['Admin', 'Gestionnaire'], true)
        ? cpro_refus_visibilite($user)
        : 'Chorus Pro est réservé aux administrateurs et gestionnaires.';
    $allowed = $reason === '';

    json_ok([
        'allowed'          => $allowed,
        'reason'           => $reason,
        'current_email'    => $user['Email'] ?? '',
        'current_provider' => $user['Provider'] ?? 'local',
        'current_domain'   => strtolower(substr(strrchr($user['Email'] ?? '', '@') ?: '', 1)),
    ]);
}

// ── Statut de configuration ──────────────────────────────────────────────────
if ($action === 'chorus_status') {
    $user  = require_auth();
    require_role($user, ['Admin', 'Gestionnaire']);
    $hosts = cpro_resolve_hosts();

    json_ok([
        'service_active'               => cpro_is_active(),
        'client_configured'            => cpro_is_client_configured(),
        'technical_account_configured' => cpro_is_technical_configured(),
        'environment'                  => $hosts['env'],
        'api_host'                     => $hosts['apiHost'],
        'oauth_host'                   => $hosts['oauthHost'],
        'official_mode'                => $hosts['official'],
        'tls_verify'                   => (bool)cpro_cfg('tls_verify', true),
        'ca_bundle_configured'         => trim((string)cpro_cfg('ca_bundle_path', '')) !== '',
        'lecture_seule'                => true,
        'console_technique'            => cpro_console_active(),
        'structure_filtree'            => (int)cpro_cfg('id_structure', 0) > 0,
        'adresse_refusee'              => cpro_url_autorisee($hosts['apiBase']) ?? cpro_url_autorisee($hosts['oauthUrl']),
    ]);
}

// ── Test du token OAuth2 ─────────────────────────────────────────────────────
if ($action === 'chorus_token_test' && $method === 'POST') {
    $user = require_auth();
    cpro_exiger_acces($user);
    if (!cpro_is_active()) json_error('Le proxy Chorus Pro est désactivé.', 400);
    if (!cpro_is_client_configured()) json_error('Client PISTE non configuré.', 400);

    $token = cpro_get_token();
    json_ok([
        'success'      => true,
        'token_prefix' => substr($token, 0, 12) . '…',
        'message'      => 'Token OAuth2 obtenu avec succès.',
    ]);
}

// ── Appel proxy Chorus Pro (POST) ───────────────────────────────────────────
if ($action === 'chorus_call' && $method === 'POST') {
    $user = require_auth();
    cpro_exiger_acces($user);
    if (!cpro_console_active()) json_error('Console technique désactivée (Configuration → API → Chorus Pro).', 403);
    if (!cpro_is_active()) json_error('Le proxy Chorus Pro est désactivé.', 400);
    if (!cpro_is_client_configured()) json_error('Client PISTE non configuré.', 400);
    if (!cpro_is_technical_configured()) json_error('Compte technique Chorus non configuré.', 400);

    $body    = get_body();
    $path    = trim((string)($body['path'] ?? ''));
    $payload = $body['payload'] ?? [];

    if (!$path) json_error('Chemin API Chorus manquant.');
    // Sécurité : ne permettre que des chemins /cpro/...
    if (!str_starts_with($path, '/cpro/') && !str_starts_with($path, 'cpro/')) {
        json_error('Chemin API Chorus invalide (doit commencer par /cpro/).');
    }
    // Pas de « .. », de requête ni de fragment : « /cpro/../autre » sortait
    // du périmètre une fois le chemin normalisé par curl.
    if (!preg_match('~^/?cpro/[A-Za-z0-9_\-./]*$~', $path)
        || preg_match('~(^|/)\.{1,2}(/|$)~', $path)) {
        json_error('Chemin API Chorus invalide.');
    }
    if (!is_array($payload)) json_error('Payload JSON invalide.');

    // Console de test : la réponse est rendue telle quelle, même avec un
    // codeRetour d'erreur (c'est ce qu'on vient y lire).
    json_ok(cpro_appel($path, $payload, [], true));
}


// ═══════════════════════════════════════════════════════════════════════════
//  Factures reçues (Larka destinataire)
// ═══════════════════════════════════════════════════════════════════════════

/** Factures de Larka déjà importées depuis Chorus : ChorusId => [Id, Numero]. */
function cpro_deja_importees($db, array $ids): array {
    $ids = array_values(array_filter(array_map('strval', $ids), fn($v) => $v !== ''));
    if (!$ids) return [];
    $ph = []; $p = [];
    foreach ($ids as $i => $v) { $ph[] = ':c' . $i; $p['c' . $i] = $v; }
    $termines = [];
    foreach (Database::STATUTS_TERMINES as $i => $st) { $termines[] = ':t' . $i; $p['t' . $i] = $st; }
    $out = [];
    $sql = 'SELECT f.Id, f.Numero, f.ChorusId, f.DateServiceFait, f.ServiceFaitPar,
                   (SELECT COUNT(*) FROM FactureInterventions fi WHERE fi.FactureId = f.Id) AS NbInterv,
                   (SELECT COUNT(*) FROM FactureInterventions fi JOIN Interventions i ON i.Id = fi.InterventionId
                     WHERE fi.FactureId = f.Id AND i.Statut IN (' . implode(',', $termines) . ')) AS NbTerminees
            FROM Factures f WHERE f.ChorusId IN (' . implode(',', $ph) . ')';
    foreach ($db->fetchAll($sql, $p) as $r) {
        $n = (int)($r['NbInterv'] ?? 0); $t = (int)($r['NbTerminees'] ?? 0); $d = (string)($r['DateServiceFait'] ?? '');
        $out[(string)$r['ChorusId']] = [
            'id' => (int)$r['Id'], 'numero' => (string)$r['Numero'],
            'sf' => [
                'etat' => $d !== '' ? 'constate' : ($n === 0 ? 'sans_intervention' : ($t === $n ? 'pret' : 'en_cours')),
                'date' => $d !== '' ? $d : null, 'par' => (string)($r['ServiceFaitPar'] ?? ''), 'nb' => $n, 'terminees' => $t,
            ],
        ];
    }
    return $out;
}

if ($action === 'chorus_recues' && $method === 'POST') {
    $user = require_auth();
    cpro_exiger_acces($user);
    $b = get_body();
    $page = max(1, min(500, (int)($b['page'] ?? 1)));
    $parPage = max(5, min(100, (int)($b['par_page'] ?? 25)));
    $payload = [
        'paramRecherche' => [
            'pageResultatDemandee' => $page,
            'nbResultatsParPage'   => $parPage,
            'triColonne'           => 'DateDepot',
            'triSens'              => 'Descendant',
        ],
    ];
    $dateOk = static fn($v) => is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $v);
    if ($dateOk($b['du'] ?? null)) $payload['periodeDateDepotDu'] = $b['du'];
    if ($dateOk($b['au'] ?? null)) $payload['periodeDateDepotAu'] = $b['au'];
    foreach (['numeroFacture' => 'numero', 'numeroBonCommande' => 'ej', 'numeroMarche' => 'marche'] as $cle => $champ) {
        $v = trim((string)($b[$champ] ?? ''));
        if ($v !== '') $payload[$cle] = mb_substr($v, 0, 60);
    }
    if (($uid = cpro_id_utilisateur()) > 0) $payload['idUtilisateurCourant'] = $uid;
    if (($dest = (int)cpro_cfg('id_structure', 0)) > 0) $payload['idDestinataire'] = $dest;

    $r = cpro_appel('/cpro/factures/v1/rechercher/recipiendaire', $payload);
    $liste = array_map('cpro_normaliser_recue', array_values(array_filter((array)($r['listeFactures'] ?? []), 'is_array')));
    $deja = cpro_deja_importees($db, array_column($liste, 'idFacture'));
    foreach ($liste as &$f) $f['larka'] = $deja[$f['idFacture']] ?? null;
    unset($f);
    json_ok([
        'factures' => $liste,
        'total'    => (int)($r['total'] ?? count($liste)),
        'page'     => (int)($r['pageCourante'] ?? $page),
        'pages'    => max(1, (int)($r['pages'] ?? 1)),
    ]);
}

if ($action === 'chorus_recue_detail' && $method === 'POST') {
    $user = require_auth();
    cpro_exiger_acces($user);
    $idF = (string)(get_body()['idFacture'] ?? '');
    if (!preg_match('/^\d{1,20}$/', $idF)) json_error('Identifiant de facture Chorus invalide.', 400);
    $payload = ['identifiantFactureCPP' => (int)$idF];
    if (($uid = cpro_id_utilisateur()) > 0) $payload['idUtilisateurCourant'] = $uid;
    $r = cpro_appel('/cpro/factures/v1/consulter/recipiendaire', $payload);
    json_ok(['facture' => $r['facture'] ?? $r, 'larka' => cpro_deja_importees($db, [$idF])[$idF] ?? null]);
}

if ($action === 'chorus_recue_pdf' && $method === 'GET') {
    $user = require_auth();
    cpro_exiger_acces($user);
    $idF = (string)($_GET['idFacture'] ?? '');
    $bin = cpro_pdf_facture($idF);
    error_log('[Larka][AUDIT] chorus_recue_pdf id=' . $idF . ' user=' . ($user['Login'] ?? '?'));
    cpro_envoyer_pdf($bin, 'chorus_' . $idF . '.pdf');
}

/**
 * Importe une facture reçue dans la facturation de Larka.
 * Corps : { facture: {ligne de chorus_recues}, typeBudget, interventions:
 *           [{id, montant}], joindre_pdf: bool }
 * Une facture Chorus n'est importée qu'une fois (ChorusId) ; un nouvel appel
 * ajoute seulement les interventions manquantes.
 */
if ($action === 'chorus_recue_importer' && $method === 'POST') {
    $user = require_auth();
    cpro_exiger_acces($user);
    $b = get_body();
    $f = is_array($b['facture'] ?? null) ? $b['facture'] : [];
    $idF = (string)($f['idFacture'] ?? '');
    if (!preg_match('/^\d{1,20}$/', $idF)) json_error('Identifiant de facture Chorus invalide.', 400);
    require_once __DIR__ . '/../FacturesVentilation.php';
    $txt = static fn($v, int $n) => mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]/u', ' ', (string)$v)), 0, $n);
    // Montants de Chorus (relus côté serveur) : lus en centimes entiers, jamais en flottants.
    $mtC = static function ($v, string $quoi): int {
        $c = Montant::centimes($v ?? 0);
        if ($c === null) json_error("Montant $quoi illisible dans la réponse de Chorus Pro : import refusé.", 502);
        return $c;
    };
    $date = static fn($v) => (is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) ? $v : '';
    $typeBudget = $txt($b['typeBudget'] ?? '', 20);

    // ⚠️ SÉCURITÉ (intégrité des factures) : le navigateur ne transmet que la
    // RÉPARTITION. Chaque part est relue en centimes et contrôlée ici, contre le
    // montant relu sur Chorus Pro : montant décimal valide, signe de la facture,
    // somme jamais supérieure au TTC, interventions distinctes et existantes.
    $lignesBrutes = $b['interventions'] ?? [];
    if (!is_array($lignesBrutes) || count($lignesBrutes) > 200) json_error('Liste d\'interventions invalide (200 au plus).', 400);
    $interv = [];
    foreach ($lignesBrutes as $l) {
        if (!is_array($l)) json_error('Ligne de répartition invalide.', 400);
        $iid = filter_var($l['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if ($iid === false) json_error('Identifiant d\'intervention invalide.', 400);
        if (isset($interv[$iid])) json_error("Intervention $iid citée deux fois dans la répartition.", 400);
        $c = Montant::centimes($l['montant'] ?? null);
        if ($c === null) json_error("Montant de l'intervention $iid invalide : un nombre avec 2 décimales au plus est attendu.", 400);
        $interv[$iid] = $c;
    }
    foreach (array_keys($interv) as $iid) {
        if (!$db->fetchOne('SELECT Id FROM Interventions WHERE Id = :id', ['id' => $iid])) json_error("Intervention $iid introuvable.", 404);
    }

    // Montants, fournisseur et numéros sont relus sur Chorus Pro : ce qui entre
    // dans la facturation de Larka est ce que Chorus affiche, pas ce que le
    // navigateur a transmis.
    $deja = cpro_deja_importees($db, [$idF])[$idF] ?? null;
    if (!$deja) {
        $num = trim((string)($f['numeroFacture'] ?? ''));
        if ($num === '') json_error('Numéro de facture manquant.', 400);
        $q = ['paramRecherche' => ['pageResultatDemandee' => 1, 'nbResultatsParPage' => 50], 'numeroFacture' => mb_substr($num, 0, 60)];
        if (($uid = cpro_id_utilisateur()) > 0) $q['idUtilisateurCourant'] = $uid;
        if (($dest = (int)cpro_cfg('id_structure', 0)) > 0) $q['idDestinataire'] = $dest;
        $trouve = null;
        foreach ((array)(cpro_appel('/cpro/factures/v1/rechercher/recipiendaire', $q)['listeFactures'] ?? []) as $l) {
            if (is_array($l) && (string)($l['idFacture'] ?? '') === $idF) { $trouve = cpro_normaliser_recue($l); break; }
        }
        if (!$trouve) json_error('Facture introuvable parmi les factures reçues sur Chorus Pro.', 404);
        $f = $trouve;
    }

    // Montants de référence : ceux de Chorus (nouvelle facture) ou ceux déjà enregistrés (relus sur Chorus à l'import).
    if ($deja) {
        $fxDeja = $db->fetchOne('SELECT Id, MontantHT, MontantTTC FROM Factures WHERE Id = :id', ['id' => (int)$deja['id']]) ?: [];
        $ttcC = FacturesVentilation::ttcCentimes($fxDeja);
        $htC = Montant::centimes(round((float)($fxDeja['MontantHT'] ?? $fxDeja['montantht'] ?? 0), 2)) ?? 0;
    } else {
        $ttcC = $mtC($f['montantTTC'] ?? 0, 'TTC');
        $htC = $mtC($f['montantHT'] ?? 0, 'HT');
        if (abs($htC) > abs($ttcC) && $ttcC !== 0) json_error('Montants Chorus Pro incohérents (HT supérieur au TTC) : import refusé.', 502);
    }
    $dejaVentile = 0;
    if ($deja) {
        foreach ($db->fetchAll('SELECT InterventionId FROM FactureInterventions WHERE FactureId = :f', ['f' => (int)$deja['id']]) as $r) {
            $iidDeja = (int)($r['InterventionId'] ?? $r['interventionid'] ?? 0);
            // Un nouvel import AJOUTE des interventions ; il ne réécrit pas la part de celles déjà rattachées.
            if (isset($interv[$iidDeja])) {
                json_error("L'intervention $iidDeja est déjà rattachée à cette facture : modifiez sa part depuis la fiche de l'intervention.", 409);
            }
        }
        $dejaVentile = FacturesVentilation::totalLignes($db, (int)$deja['id']);
    }
    foreach ($interv as $iid => $c) {
        if ($ttcC >= 0 && $c < 0) json_error("Montant négatif refusé pour l'intervention $iid : cette facture n'est pas un avoir.", 422);
        if ($ttcC < 0 && $c > 0) json_error("Cette facture est un avoir : la part de l'intervention $iid doit être négative ou nulle.", 422);
    }
    $totalC = $dejaVentile + Montant::somme($interv);
    if (abs($totalC) > abs($ttcC)) {
        json_error(sprintf('Répartition refusée : %s € ventilés pour une facture de %s € TTC (montant relu sur Chorus Pro).',
            number_format(Montant::euros($totalC), 2, ',', ' '), number_format(Montant::euros($ttcC), 2, ',', ' ')), 422);
    }
    $ecartC = $ttcC - $totalC;
    if ($interv && $ecartC !== 0 && filter_var(cpro_cfg('ventilation_complete', false), FILTER_VALIDATE_BOOLEAN)) {
        json_error(sprintf('La répartition doit couvrir exactement le TTC de la facture : il reste %s € à ventiler.',
            number_format(Montant::euros($ecartC), 2, ',', ' ')), 422);
    }

    $avert = [];
    if ($interv && $ecartC !== 0) {
        $avert[] = sprintf('Il reste %s € de la facture non ventilés sur des interventions.', number_format(Montant::euros($ecartC), 2, ',', ' '));
    }
    $pdo = $db->getPdo();
    $pdo->beginTransaction();
    try {
        if ($deja) {
            $factureId = $deja['id'];
        } else {
            $factureId = $db->addFacture([
                'numero'      => $txt($f['numeroFacture'] ?? '', 60) ?: ('CHORUS-' . $idF),
                'typeBudget'  => $typeBudget,
                'numeroEJ'    => $txt($f['numeroBonCommande'] ?? '', 60),
                'montantHT'   => Montant::euros($htC),
                'montantTTC'  => Montant::euros($ttcC),
                'fournisseur' => $txt($f['fournisseur'] ?? '', 200),
                'dateFacture' => $date($f['dateFacture'] ?? ''),
                'commentaire' => $txt('Importée de Chorus Pro (n° ' . $idF . (($f['statut'] ?? '') !== '' ? ', statut ' . $f['statut'] : '') . ')', 300),
            ], (string)($user['Login'] ?? ''));
            $db->execute('UPDATE Factures SET ChorusId = :c WHERE Id = :id', ['c' => $idF, 'id' => $factureId]);
        }
        // Suivi administratif des interventions : CBDC/CHMA de la facture et
        // prix HT (part TTC imputée ramenée au HT de la facture), seulement
        // dans les champs vides, avec l'origine « Chorus Pro ».
        $fx = $db->fetchOne('SELECT Numero, TypeBudget, MontantHT, MontantTTC FROM Factures WHERE Id = :id', ['id' => $factureId]) ?: [];
        $remplis = [];
        foreach ($interv as $iid => $partC) {
            $db->attachFactureToIntervention($iid, ['factureId' => $factureId, 'montantLigne' => Montant::euros($partC), '__login' => $user['Login'] ?? '']);
            // Prorata HT de la part TTC, au centime (calcul entier).
            $htPart = ($ttcC !== 0 && $htC !== 0) ? Montant::prorata($partC, $htC, $ttcC) : null;
            $ht = $htPart === null ? null : Montant::euros($htPart);
            $champs = $db->suiviAdminDepuisChorus($iid, (string)($fx['TypeBudget'] ?? ''), $ht, (string)($fx['Numero'] ?? $idF), (string)($user['Login'] ?? ''));
            if ($champs) $remplis[$iid] = $champs;
        }
        $pdo->commit();
    } catch (\Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }

    // PDF : hors transaction (appel réseau). Un échec n'annule pas l'import.
    $pdfJoint = false;
    if (!empty($b['joindre_pdf'])) {
        $existe = $db->fetchOne("SELECT Id FROM Documents WHERE EntiteType = 'Facture' AND EntiteId = :id", ['id' => $factureId]);
        if ($existe) {
            $pdfJoint = true;
        } else {
            try {
                $bin = cpro_sans_couper(fn() => cpro_pdf_facture($idF));
                $max = defined('DOC_TAILLE_MAX_MO') ? (int)(DOC_TAILLE_MAX_MO * 1024 * 1024) : 25 * 1024 * 1024;
                if (strlen($bin) > $max) {
                    $avert[] = 'PDF trop volumineux pour être conservé (consultable depuis Chorus Pro).';
                } else {
                    $db->addDocument('Facture', $factureId, 'chorus_' . $idF . '.pdf', 'application/pdf', 'facture',
                        strlen($bin), base64_encode($bin), (string)($user['Login'] ?? ''));
                    $pdfJoint = true;
                }
            } catch (\Throwable $e) {
                $avert[] = 'PDF non récupéré : ' . $e->getMessage();
            }
        }
    }
    json_ok(['facture_id' => $factureId, 'deja_importee' => (bool)$deja, 'pdf' => $pdfJoint, 'avertissements' => $avert, 'suivi_admin' => $remplis]);
}

/** PDF d'une facture de Larka importée de Chorus : copie conservée, sinon Chorus. */
if ($action === 'chorus_facture_pdf' && $method === 'GET') {
    $user = require_auth();
    require_role($user, ['Admin', 'Gestionnaire']);
    $fid = (int)($_GET['facture_id'] ?? 0);
    $f = $fid > 0 ? $db->getFactureById($fid) : null;
    $cid = (string)($f['ChorusId'] ?? $f['chorusid'] ?? '');
    if (!$f || $cid === '') json_error('Facture Chorus introuvable.', 404);
    $doc = $db->fetchOne("SELECT Id FROM Documents WHERE EntiteType = 'Facture' AND EntiteId = :id ORDER BY Id DESC", ['id' => $fid]);
    if ($doc) {
        $d = $db->getDocumentData((int)$doc['Id']);
        $bin = base64_decode((string)($d['Donnees'] ?? $d['donnees'] ?? ''), true);
        if (is_string($bin) && str_starts_with($bin, '%PDF')) cpro_envoyer_pdf($bin, 'chorus_' . $cid . '.pdf');
    }
    cpro_exiger_acces($user);
    cpro_envoyer_pdf(cpro_pdf_facture($cid), 'chorus_' . $cid . '.pdf');
}

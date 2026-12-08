<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — API de l'organisation (onglet Configuration → API)
 *
 * Chaque organisation règle elle-même ses API : Chorus Pro, Légifrance et des
 * API ajoutées à la main (adresse, identifiant, clé…). L'onglet n'est ouvert
 * qu'aux comptes que le Super Admin a autorisés (Super Admin → API &
 * intégrations → Accès), et le serveur le revérifie à chaque requête.
 *
 * Tout est rangé dans le registre du Super Admin (sa_config), par organisation :
 *   api_chorus_org_<clé>      configuration Chorus Pro propre
 *   api_legifrance_org_<clé>  configuration Légifrance propre
 *   api_perso_org_<clé>       API ajoutées à la main
 *   api_acces_org_<clé>       comptes autorisés à l'onglet (écrit par le Super Admin seul)
 * Les secrets sont chiffrés (ConfigCrypto) et ne sont jamais renvoyés au navigateur.
 *
 * Ce qui reste au Super Admin : la politique réseau (liste blanche anti-SSRF) et
 * la liste des comptes autorisés. Une API ajoutée ici n'est jointe qu'à travers
 * la politique réseau de l'organisation (Internet public, plus les plages que le
 * Super Admin a listées).
 */

declare(strict_types=1);

require_once __DIR__ . '/ApiSecurite.php';

final class ApiOrg
{
    /** Rôles qui peuvent recevoir l'accès à l'onglet API. */
    public const ROLES_ELIGIBLES = ['Admin', 'Gestionnaire'];

    /** Authentifications d'une API ajoutée à la main. */
    public const AUTHS = [
        'aucune'        => 'Aucune',
        'cle_entete'    => 'Clé dans un en-tête',
        'cle_parametre' => 'Clé dans l\'adresse (paramètre)',
        'bearer'        => 'Jeton (Authorization: Bearer)',
        'basic'         => 'Identifiant et mot de passe (Basic)',
        'oauth2'        => 'OAuth 2 — client_credentials (identifiant client + secret)',
    ];

    /** Hôtes officiels de PISTE pour Légifrance, par environnement. */
    public const LEGIFRANCE_HOTES = [
        'sandbox'    => ['oauth_url' => 'https://sandbox-oauth.piste.gouv.fr/api/oauth/token',
                         'api_base_url' => 'https://sandbox-api.piste.gouv.fr/dila/legifrance/lf-engine-app'],
        'production' => ['oauth_url' => 'https://oauth.piste.gouv.fr/api/oauth/token',
                         'api_base_url' => 'https://api.piste.gouv.fr/dila/legifrance/lf-engine-app'],
    ];

    public const MAX_PERSO = 50;

    // ── Organisation et accès ───────────────────────────────────────────────

    /** Clé de l'organisation courante ('default' en installation simple). */
    public static function org(): string
    {
        if (class_exists('TenantResolver') && TenantResolver::isMultiTenant()) {
            $k = (string)($GLOBALS['_currentTenantKey'] ?? $_SESSION['tenant_key'] ?? $_SESSION['forced_tenant'] ?? '');
            return $k !== '' ? $k : 'default';
        }
        return 'default';
    }

    /** Comptes autorisés : [['id' => int, 'login' => string], …]. */
    public static function comptesAutorises(string $org): array
    {
        $a = TenantResolver::getApiConfig('acces', 'org_' . $org);
        $out = [];
        foreach ((array)($a['comptes'] ?? []) as $c) {
            if (is_array($c) && (int)($c['id'] ?? 0) > 0) $out[] = ['id' => (int)$c['id'], 'login' => mb_strtolower((string)($c['login'] ?? ''))];
        }
        return $out;
    }

    /**
     * L'utilisateur a-t-il l'onglet API ? Il faut : une session Super Admin, ou
     * un compte actif, de rôle gestionnaire, désigné par le Super Admin — par son
     * numéro ET son identifiant (un compte supprimé puis recréé sous le même
     * numéro ne récupère pas l'accès).
     */
    public static function autorise(?array $user, ?string $org = null): bool
    {
        if (!empty($_SESSION['superadmin']['authenticated'])) return true;
        if (!$user || !in_array((string)($user['Role'] ?? ''), self::ROLES_ELIGIBLES, true)) return false;
        if (isset($user['Actif']) && (int)$user['Actif'] !== 1) return false;
        $id = (int)($user['Id'] ?? 0);
        $login = mb_strtolower((string)($user['Login'] ?? ''));
        foreach (self::comptesAutorises($org ?? self::org()) as $c) {
            if ($c['id'] === $id && $c['login'] === $login) return true;
        }
        return false;
    }

    // ── Secrets ─────────────────────────────────────────────────────────────

    public static function chiffrer(string $clair): string
    {
        if (!class_exists('ConfigCrypto') && is_file(__DIR__ . '/ConfigCrypto.php')) require_once __DIR__ . '/ConfigCrypto.php';
        if (!class_exists('ConfigCrypto')) throw new RuntimeException('Chiffrement indisponible : secret non enregistré.');
        return ConfigCrypto::encrypt(mb_substr($clair, 0, 2000));
    }

    public static function dechiffrer(?string $v): string
    {
        $v = (string)$v;
        if ($v === '') return '';
        if (!class_exists('ConfigCrypto') && is_file(__DIR__ . '/ConfigCrypto.php')) require_once __DIR__ . '/ConfigCrypto.php';
        if (!class_exists('ConfigCrypto')) return '';
        try { return (string)ConfigCrypto::decrypt($v); } catch (\Throwable $e) { return ''; }
    }

    /**
     * Secret saisi : nouvelle valeur chiffrée, ancienne conservée si le champ est
     * vide, effacée si demandé.
     */
    public static function secretSaisi(array $d, string $cle, ?string $avant): string
    {
        if (!empty($d[$cle . '_effacer'])) return '';
        $nouveau = (string)($d[$cle] ?? '');
        if ($nouveau === '') return (string)$avant;
        return self::chiffrer($nouveau);
    }

    private static function texte($v, int $n): string
    {
        return mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]/u', '', (string)$v)), 0, $n);
    }

    // ── PISTE (Chorus Pro, Légifrance) : réglages avancés ───────────────────

    /**
     * Adresse OAuth / API saisie dans l'organisation : vide (déduite de
     * l'environnement), ou HTTPS vers PISTE / Chorus Pro. La boucle locale (le
     * simulateur Chorus) n'est admise que pour l'exploitant du serveur, en sandbox.
     */
    public static function urlPiste(string $u, string $quoi, bool $exploitant, string $env): string
    {
        $u = trim($u);
        if ($u === '') return '';
        $p = parse_url($u);
        $hote = strtolower((string)($p['host'] ?? ''));
        if (!$p || $hote === '' || isset($p['user']) || isset($p['pass']) || strlen($u) > 300 || preg_match('/[\s\x00-\x1f]/', $u)) throw new InvalidArgumentException("$quoi invalide.");
        if (in_array($hote, ['127.0.0.1', 'localhost', '::1', '[::1]'], true)) {
            if (!$exploitant) throw new InvalidArgumentException("$quoi : la boucle locale du serveur (simulateur) est réservée à l'exploitant du serveur.");
            if ($env === 'production') throw new InvalidArgumentException("$quoi : la boucle locale (simulateur) n'est admise qu'en sandbox.");
            return $u;
        }
        if (strtolower((string)($p['scheme'] ?? '')) !== 'https') throw new InvalidArgumentException("$quoi : HTTPS obligatoire.");
        if (!preg_match('/(^|\.)(piste\.gouv\.fr|chorus-pro\.gouv\.fr)$/', $hote)) throw new InvalidArgumentException("$quoi : hôte « $hote » hors de PISTE / Chorus Pro.");
        return $u;
    }

    /** Vérification TLS et bundle CA : réglages du serveur ; propres à l'organisation pour l'exploitant seulement. */
    private static function tlsSaisi(array $d, array $avant, bool $exploitant): array
    {
        if (!$exploitant) return array_intersect_key($avant, ['tls_verify' => 1, 'ca_bundle_path' => 1]);
        $ca = trim((string)($d['ca_bundle_path'] ?? ''));
        if ($ca !== '' && (strlen($ca) > 300 || !preg_match('/\.(pem|crt|cer)$/i', $ca) || preg_match('/[\x00-\x1f]/', $ca))) throw new InvalidArgumentException('Bundle CA : chemin d\'un fichier .pem, .crt ou .cer attendu.');
        return ['tls_verify' => !array_key_exists('tls_verify', $d) || !empty($d['tls_verify']), 'ca_bundle_path' => $ca];
    }

    // ── Légifrance ──────────────────────────────────────────────────────────

    public static function legifranceOrg(string $org): ?array
    {
        return TenantResolver::getApiConfig('legifrance', 'org_' . $org);
    }

    /**
     * Configuration effective de Légifrance pour l'organisation courante : la
     * sienne si elle en a une (hôtes officiels de l'environnement choisi ; TLS et
     * bundle CA du serveur), sinon celle du serveur, héritée.
     */
    public static function legifranceEffective(array $serveur, ?string $org = null): array
    {
        try { $c = self::legifranceOrg($org ?? self::org()); } catch (\Throwable $e) { $c = null; }
        if (!is_array($c) || empty($c['utiliser'])) return $serveur;
        $env = ($c['environnement'] ?? 'sandbox') === 'production' ? 'production' : 'sandbox';
        $hotes = self::LEGIFRANCE_HOTES[$env];
        return [
            'actif'         => !empty($c['actif']),
            'environnement' => $env,
            'client_id'     => (string)($c['client_id'] ?? ''),
            'client_secret' => self::dechiffrer($c['client_secret'] ?? ''),
            'scope'         => (string)($c['scope'] ?? 'openid') ?: 'openid',
            'oauth_url'     => trim((string)($c['oauth_url'] ?? '')) ?: $hotes['oauth_url'],
            'api_base_url'  => trim((string)($c['api_base_url'] ?? '')) ?: $hotes['api_base_url'],
            'tls_verify'    => array_key_exists('tls_verify', $c) ? (bool)$c['tls_verify'] : ($serveur['tls_verify'] ?? true),
            'ca_bundle_path'=> array_key_exists('ca_bundle_path', $c) ? (string)$c['ca_bundle_path'] : ($serveur['ca_bundle_path'] ?? ''),
            '_propre'       => true,
        ];
    }

    public static function legifrancePublic(?array $c): array
    {
        $c = is_array($c) ? $c : [];
        return [
            'utiliser'             => !empty($c['utiliser']),
            'actif'                => !empty($c['actif']),
            'environnement'        => ($c['environnement'] ?? 'sandbox') === 'production' ? 'production' : 'sandbox',
            'client_id'            => (string)($c['client_id'] ?? ''),
            'client_secret_defini' => (string)($c['client_secret'] ?? '') !== '',
            'scope'                => (string)($c['scope'] ?? 'openid'),
            'oauth_url'            => (string)($c['oauth_url'] ?? ''),
            'api_base_url'         => (string)($c['api_base_url'] ?? ''),
            'tls_verify'           => array_key_exists('tls_verify', $c) ? (bool)$c['tls_verify'] : null,
            'ca_bundle_path'       => (string)($c['ca_bundle_path'] ?? ''),
            'mise_a_jour'          => $c['mise_a_jour'] ?? null,
            'par'                  => $c['par'] ?? null,
        ];
    }

    public static function legifranceNormaliser(array $d, ?array $avant, bool $exploitant = false): array
    {
        $avant = $avant ?? [];
        $env = ($d['environnement'] ?? 'sandbox') === 'production' ? 'production' : 'sandbox';
        $c = [
            'utiliser'      => !empty($d['utiliser']),
            'actif'         => !empty($d['actif']),
            'environnement' => $env,
            'oauth_url'     => self::urlPiste((string)($d['oauth_url'] ?? ''), 'URL OAuth', $exploitant, $env),
            'api_base_url'  => self::urlPiste((string)($d['api_base_url'] ?? ''), 'URL API de base', $exploitant, $env),
            'client_id'     => self::texte($d['client_id'] ?? '', 200),
            'client_secret' => self::secretSaisi($d, 'client_secret', $avant['client_secret'] ?? null),
            'scope'         => preg_match('/^[A-Za-z0-9_.:\- ]{1,100}$/', (string)($d['scope'] ?? '')) ? (string)$d['scope'] : 'openid',
        ] + self::tlsSaisi($d, $avant, $exploitant);
        if ($c['actif'] && ($c['client_id'] === '' || $c['client_secret'] === '')) {
            throw new InvalidArgumentException('Pour activer Légifrance, renseignez l\'identifiant et le secret du client PISTE.');
        }
        return $c;
    }

    // ── Chorus Pro ──────────────────────────────────────────────────────────

    public const CHORUS_SECRETS = ['client_secret', 'technical_password'];

    public static function chorusPublic(?array $c): array
    {
        $c = is_array($c) ? $c : [];
        $vis = is_array($c['visibility'] ?? null) ? $c['visibility'] : [];
        return [
            'utiliser'                  => !empty($c['utiliser']),
            'actif'                     => !empty($c['actif']),
            'environnement'             => ($c['environnement'] ?? 'sandbox') === 'production' ? 'production' : 'sandbox',
            'client_id'                 => (string)($c['client_id'] ?? ''),
            'client_secret_defini'      => (string)($c['client_secret'] ?? '') !== '',
            'technical_login'           => (string)($c['technical_login'] ?? ''),
            'technical_password_defini' => (string)($c['technical_password'] ?? '') !== '',
            'id_structure'              => (int)($c['id_structure'] ?? 0),
            'id_utilisateur_courant'    => (int)($c['id_utilisateur_courant'] ?? 0),
            'console_technique'         => !empty($c['console_technique']),
            'ventilation_complete'      => !empty($c['ventilation_complete']),
            'oauth_url'                 => (string)($c['oauth_url'] ?? ''),
            'api_base_url'              => (string)($c['api_base_url'] ?? ''),
            'tls_verify'                => array_key_exists('tls_verify', $c) ? (bool)$c['tls_verify'] : null,
            'ca_bundle_path'            => (string)($c['ca_bundle_path'] ?? ''),
            'allowed_domains'           => array_values(array_map('strval', (array)($vis['allowed_domains'] ?? []))),
            'require_microsoft'         => !empty($vis['require_microsoft']),
            'mise_a_jour'               => $c['mise_a_jour'] ?? null,
            'par'                       => $c['par'] ?? null,
        ];
    }

    public static function chorusNormaliser(array $d, ?array $avant, bool $exploitant = false): array
    {
        $avant = $avant ?? [];
        $domaines = [];
        $brut = is_array($d['allowed_domains'] ?? null) ? implode(' ', $d['allowed_domains']) : (string)($d['allowed_domains'] ?? '');
        foreach (preg_split('/[\s,;]+/', $brut, -1, PREG_SPLIT_NO_EMPTY) ?: [] as $dom) {
            $dom = strtolower(trim($dom, " @\t"));
            if (!preg_match('/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/', $dom)) throw new InvalidArgumentException("Domaine « $dom » invalide.");
            $domaines[$dom] = true;
        }
        $c = [
            'utiliser'               => !empty($d['utiliser']),
            'actif'                  => !empty($d['actif']),
            'environnement'          => ($d['environnement'] ?? 'sandbox') === 'production' ? 'production' : 'sandbox',
            'client_id'              => self::texte($d['client_id'] ?? '', 200),
            'technical_login'        => self::texte($d['technical_login'] ?? '', 200),
            'id_structure'           => max(0, (int)($d['id_structure'] ?? 0)),
            'id_utilisateur_courant' => max(0, (int)($d['id_utilisateur_courant'] ?? 0)),
            'console_technique'      => !empty($d['console_technique']),
            'ventilation_complete'   => !empty($d['ventilation_complete']),
            'visibility'             => ['allowed_domains' => array_keys($domaines), 'require_microsoft' => !empty($d['require_microsoft'])],
        ];
        $c['oauth_url'] = self::urlPiste((string)($d['oauth_url'] ?? ''), 'URL OAuth', $exploitant, $c['environnement']);
        $c['api_base_url'] = self::urlPiste((string)($d['api_base_url'] ?? ''), 'URL API de base', $exploitant, $c['environnement']);
        $c += self::tlsSaisi($d, $avant, $exploitant);
        foreach (self::CHORUS_SECRETS as $k) $c[$k] = self::secretSaisi($d, $k, $avant[$k] ?? null);
        if ($c['actif'] && ($c['client_id'] === '' || $c['client_secret'] === '' || $c['technical_login'] === '' || $c['technical_password'] === '')) {
            throw new InvalidArgumentException('Pour activer Chorus Pro, renseignez le client PISTE (identifiant et secret) et le compte technique (identifiant et mot de passe).');
        }
        return $c;
    }

    // ── API ajoutées à la main ──────────────────────────────────────────────

    public static function persoListe(string $org): array
    {
        $l = TenantResolver::getApiConfig('perso', 'org_' . $org);
        return array_values(array_filter((array)($l['api'] ?? []), 'is_array'));
    }

    public static function persoTrouver(string $org, string $id): ?array
    {
        foreach (self::persoListe($org) as $e) if (($e['id'] ?? '') === $id) return $e;
        return null;
    }

    public static function persoEnregistrer(string $org, array $liste): void
    {
        TenantResolver::setApiConfig('perso', 'org_' . $org, ['api' => array_values($liste)]);
    }

    public static function persoPublic(array $e): array
    {
        return [
            'id'              => (string)($e['id'] ?? ''),
            'nom'             => (string)($e['nom'] ?? ''),
            'url'             => (string)($e['url'] ?? ''),
            'url_demo'        => (string)($e['url_demo'] ?? ''),
            'mode'            => ($e['mode'] ?? 'demo') === 'reel' ? 'reel' : 'demo',
            'page_active'     => ($e['page_active'] ?? true) !== false,
            'page_titre'      => (string)($e['page']['titre'] ?? ''),
            'chemin_test'     => (string)($e['chemin_test'] ?? ''),
            'auth'            => (string)($e['auth'] ?? 'aucune'),
            'nom_cle'         => (string)($e['nom_cle'] ?? ''),
            'client_id'       => (string)($e['client_id'] ?? ''),
            'secret_defini'   => (string)($e['secret'] ?? '') !== '',
            'token_url'       => (string)($e['token_url'] ?? ''),
            'scope'           => (string)($e['scope'] ?? ''),
            'verifier_certificat' => true,   // toujours : plus de réglage
            'catalogue'       => ($c = ApiSecurite::entreePourHote((string)ApiSecurite::hoteNormalise((string)parse_url((string)($e['url'] ?? ''), PHP_URL_HOST)))) ? ['id' => $c['id'], 'nom' => $c['nom']] : null,
            'risques'         => ApiSecurite::risques($e),
            'risques_acceptes'=> ApiSecurite::risquesAcceptes($e),
            'acceptation'     => is_array($e['risques_acceptes'] ?? null) ? ['par' => $e['risques_acceptes']['par'] ?? null, 'le' => $e['risques_acceptes']['le'] ?? null] : null,
            'blocage'         => ApiSecurite::blocage($e),
            'actif'           => !empty($e['actif']),
            'notes'           => (string)($e['notes'] ?? ''),
            'mise_a_jour'     => $e['mise_a_jour'] ?? null,
            'par'             => $e['par'] ?? null,
            'dernier_test'    => is_array($e['dernier_test'] ?? null) ? $e['dernier_test'] : null,
            'modules_autorises' => array_map(fn($a) => ['par' => is_array($a) ? ($a['par'] ?? null) : null, 'le' => is_array($a) ? ($a['le'] ?? null) : null],
                                             is_array($e['modules'] ?? null) ? $e['modules'] : []),
        ];
    }

    /** Adresse https:// absolue, d'un domaine autorisé (catalogue ou liste blanche du Super Admin). */
    private static function urlValide(string $u, string $quoi, bool $requise): string
    {
        $u = trim($u);
        if ($u === '') {
            if ($requise) throw new InvalidArgumentException("$quoi requise.");
            return '';
        }
        return ApiSecurite::verifierUrl($u, $quoi)['url'];
    }

    public static function persoNormaliser(array $d, ?array $avant, string $qui): array
    {
        $avant = $avant ?? [];
        $nom = self::texte($d['nom'] ?? '', 80);
        if ($nom === '') throw new InvalidArgumentException('Nom de l\'API requis.');
        $auth = (string)($d['auth'] ?? 'aucune');
        if (!isset(self::AUTHS[$auth])) throw new InvalidArgumentException('Authentification inconnue.');
        $chemin = self::texte($d['chemin_test'] ?? '', 300);
        if ($chemin !== '' && (preg_match('#^[a-z][a-z0-9+.-]*:#i', $chemin) || str_starts_with($chemin, '//') || preg_match('/[\s\\#]/', $chemin)
                               || preg_match('#(^|/)\.\.?(/|\?|$)#', $chemin))) {
            throw new InvalidArgumentException('Chemin de test : un chemin relatif à l\'adresse de l\'API est attendu (ex. /status), sans « .. ».');
        }
        if (str_contains($chemin, '?') && ($sens = ApiSecurite::parametreSensibleDans((string)substr($chemin, strpos($chemin, '?') + 1))) !== null) {
            throw new InvalidArgumentException("Chemin de test : le paramètre « $sens » ressemble à une clé — mettez-la dans le champ « Clé » (chiffré, jamais affiché), pas dans le chemin.");
        }
        $nomCle = trim((string)($d['nom_cle'] ?? ''));
        if (in_array($auth, ['cle_entete', 'cle_parametre'], true)) {
            if ($nomCle === '') $nomCle = $auth === 'cle_entete' ? 'X-API-Key' : 'api_key';
            if (!preg_match('/^[A-Za-z0-9_.\-]{1,60}$/', $nomCle)) throw new InvalidArgumentException('Nom de la clé invalide (lettres, chiffres, - _ . seulement).');
            if ($auth === 'cle_entete' && in_array(strtolower($nomCle), ['host', 'content-length', 'transfer-encoding', 'connection', 'cookie'], true)) {
                throw new InvalidArgumentException('Cet en-tête ne peut pas porter la clé.');
            }
        } else {
            $nomCle = '';
        }
        // Une clé ou un jeton collé avec une espace ou un retour à la ligne en bout : l'API le refuse
        // (401) sans que rien ne se voie à l'écran. Ces secrets n'ont jamais de blanc légitime aux extrémités.
        if (in_array($auth, ['cle_entete', 'cle_parametre', 'bearer'], true) && isset($d['secret']) && is_string($d['secret'])) {
            $d['secret'] = trim($d['secret']);
        }
        $e = [
            'id'          => (string)($avant['id'] ?? bin2hex(random_bytes(6))),
            'nom'         => $nom,
            'url'         => self::urlValide((string)($d['url'] ?? ''), 'Adresse de l\'API', true),
            'url_demo'    => self::urlValide((string)($d['url_demo'] ?? ''), 'Adresse de démo', false),
            'mode'        => ($d['mode'] ?? 'demo') === 'reel' ? 'reel' : 'demo',
            'page_active' => !array_key_exists('page_active', $d) || !empty($d['page_active']),
            'chemin_test' => $chemin,
            'auth'        => $auth,
            'nom_cle'     => $nomCle,
            'client_id'   => in_array($auth, ['basic', 'oauth2'], true) ? self::texte($d['client_id'] ?? '', 300) : '',
            'secret'      => $auth === 'aucune' ? '' : self::secretSaisi($d, 'secret', $avant['secret'] ?? null),
            'token_url'   => $auth === 'oauth2' ? self::urlValide((string)($d['token_url'] ?? ''), 'Adresse du jeton OAuth', true) : '',
            'scope'       => $auth === 'oauth2' ? self::texte($d['scope'] ?? '', 200) : '',
            'verifier_certificat' => true,   // HTTPS : certificat toujours vérifié (plus d'exception possible)
            'actif'       => !array_key_exists('actif', $d) || !empty($d['actif']),
            'notes'       => mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u', '', (string)($d['notes'] ?? ''))), 0, 1000),
            'mise_a_jour' => date('Y-m-d H:i'),
            'par'         => $qui,
            'dernier_test'=> $avant['dernier_test'] ?? null,
            // Modules autorisés à appeler cette API (Configuration → API, un par un) : conservés.
            'modules'     => is_array($avant['modules'] ?? null) ? $avant['modules'] : [],
        ];
        // Un secret gardé (champ laissé vide) ne part que là où il partait déjà. Sans cette règle, un
        // compte de l'onglet API pouvait, sans connaître la clé, la faire envoyer à un autre serveur
        // (adresse, adresse de démo ou du jeton déplacées, autre façon de l'envoyer) puis la lire là-bas.
        if ($avant && (string)($avant['secret'] ?? '') !== '' && $e['secret'] !== '' && $e['secret'] === (string)$avant['secret']) {
            $ancien = self::destinationsSecret($avant);
            $nouveau = self::destinationsSecret($e);
            if ($nouveau['mode'] !== $ancien['mode'] || array_diff($nouveau['origines'], $ancien['origines'])) {
                throw new InvalidArgumentException('La clé enregistrée ne part que là où elle partait : vous changez '
                    . ($nouveau['mode'] !== $ancien['mode'] ? 'la façon de l\'envoyer' : 'le serveur qui la reçoit (' . implode(', ', array_diff($nouveau['origines'], $ancien['origines'])) . ')')
                    . '. Ressaisissez la clé (ou le secret) dans le formulaire pour confirmer, ou effacez-la.');
            }
        }
        // Risques : moyens ou élevés → acceptation explicite, liée à cette configuration.
        $risques = ApiSecurite::risques($e);
        $e['risques_acceptes'] = $avant['risques_acceptes'] ?? null;
        if (ApiSecurite::acquittementRequis($risques) && !ApiSecurite::risquesAcceptes($e, $risques)) {
            if (empty($d['accepter_risques'])) {
                $l = array_map(fn($x) => $x['titre'], array_filter($risques, fn($x) => $x['niveau'] !== 'faible'));
                throw new InvalidArgumentException('Risques à accepter avant d\'enregistrer : ' . implode(' ; ', $l)
                    . '. Lisez-les sous le formulaire et cochez « J\'ai pris connaissance de ces risques ».');
            }
            $e['risques_acceptes'] = ['signature' => ApiSecurite::signature($e, $risques), 'par' => $qui, 'le' => date('Y-m-d H:i'),
                                      'codes' => array_values(array_map(fn($x) => $x['code'], array_filter($risques, fn($x) => $x['niveau'] !== 'faible')))];
        } elseif (!ApiSecurite::acquittementRequis($risques)) {
            $e['risques_acceptes'] = null;
        }
        // Page de l'API : conservée ; générée à la création (requête d'essai + réponse brute).
        require_once __DIR__ . '/ApiPage.php';
        if (is_array($avant['page'] ?? null)) $e['page'] = $avant['page'];
        else {
            // Ajoutée depuis le catalogue : sa page modèle, si l'adresse est bien celle de l'entrée.
            $cat = ($d['catalogue'] ?? '') !== '' ? ApiSecurite::entreePourHote((string)ApiSecurite::hoteNormalise((string)parse_url($e['url'], PHP_URL_HOST))) : null;
            $e['page'] = $cat && $cat['id'] === (string)$d['catalogue'] && isset($cat['page'])
                ? $cat['page'] : ApiPage::valider(ApiPage::parDefaut($e))[0];
        }
        if ($auth === 'oauth2' && $e['client_id'] === '') throw new InvalidArgumentException('OAuth 2 : identifiant client requis.');
        if ($auth === 'basic' && $e['client_id'] === '') throw new InvalidArgumentException('Basic : identifiant requis.');
        return $e;
    }

    /** Origine https://hôte:port d'une adresse ('' si illisible). */
    public static function origine(string $u): string
    {
        $u = trim($u);
        if ($u === '') return '';
        $h = ApiSecurite::hoteNormalise((string)parse_url($u, PHP_URL_HOST));
        return $h === null ? '' : strtolower((string)parse_url($u, PHP_URL_SCHEME)) . '://' . $h . ':' . (int)(parse_url($u, PHP_URL_PORT) ?: 443);
    }

    /**
     * Où et comment le secret d'une API part : origines (adresse, adresse de démo, adresse du
     * jeton OAuth) et mode d'envoi (authentification, nom de la clé).
     * @return array{mode: string, origines: list<string>}
     */
    public static function destinationsSecret(array $e): array
    {
        $o = [self::origine((string)($e['url'] ?? ''))];
        if (trim((string)($e['url_demo'] ?? '')) !== '') $o[] = self::origine((string)$e['url_demo']);
        if (($e['auth'] ?? '') === 'oauth2') $o[] = self::origine((string)($e['token_url'] ?? ''));
        $o = array_values(array_unique(array_filter($o, fn($x) => $x !== '')));
        sort($o);
        return ['mode' => (string)($e['auth'] ?? '') . '|' . strtolower((string)($e['nom_cle'] ?? '')), 'origines' => $o];
    }

    // ── Modules déclaratifs qui appellent les API de l'organisation ─────────

    /**
     * Ce qu'un module fait avec les API de l'organisation : ses alias, et pour chaque page
     * « api » ses rôles, ses variables et ses requêtes (méthode, chemin, paramètres, en-têtes,
     * corps). L'autorisation donnée à un module y est liée : une mise à jour du module qui
     * change l'une de ces choses la redemande.
     */
    public static function empreinteModule(array $declaration): string
    {
        $pages = [];
        foreach ((array)($declaration['pages'] ?? []) as $p) {
            if (!is_array($p) || (($p['vue']['type'] ?? '') !== 'api')) continue;
            $roles = array_values(array_map('strval', (array)($p['roles'] ?? [])));
            sort($roles);
            $pages[] = ['cle' => (string)($p['cle'] ?? ''), 'roles' => $roles,
                        'variables' => $p['vue']['variables'] ?? [], 'requetes' => $p['vue']['requetes'] ?? []];
        }
        return hash('sha256', (string)json_encode(['apis' => $declaration['apis'] ?? [], 'pages' => $pages], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }

    /**
     * API de l'organisation désignée par un alias de module : par son nom (sans tenir compte de
     * la casse), sinon par l'entrée du catalogue vérifié dont elle a été ajoutée.
     */
    public static function apiPourAlias(array $decl, array $liste): ?array
    {
        $nom = mb_strtolower(trim((string)($decl['nom'] ?? '')));
        foreach ($liste as $e) if ($nom !== '' && mb_strtolower(trim((string)($e['nom'] ?? ''))) === $nom) return $e;
        $cat = (string)($decl['catalogue'] ?? '');
        if ($cat === '') return null;
        $trouve = null;
        foreach ($liste as $e) {
            $c = ApiSecurite::entreePourHote((string)ApiSecurite::hoteNormalise((string)parse_url((string)($e['url'] ?? ''), PHP_URL_HOST)));
            if ($c && $c['id'] === $cat && (!$trouve || (empty($trouve['actif']) && !empty($e['actif'])))) $trouve = $e;
        }
        return $trouve;
    }

    /**
     * Le module peut-il appeler cette API ? Il faut qu'un compte de l'onglet API l'y ait
     * autorisé (Configuration → API), pour ce que le module fait aujourd'hui (empreinte).
     * @return ?string raison du refus, ou null
     */
    public static function refusModule(array $api, string $module, string $empreinte): ?string
    {
        $a = $api['modules'][$module] ?? null;
        $nom = (string)($api['nom'] ?? '');
        if (!is_array($a)) {
            return "« $nom » : ce module n'est pas autorisé à l'utiliser. Un compte qui a l'onglet API l'autorise dans "
                 . "Configuration → API → « $nom » → Modules (la clé de l'API reste invisible pour le module).";
        }
        if (!hash_equals((string)($a['empreinte'] ?? ''), $empreinte)) {
            return "« $nom » : le module a changé depuis qu'il a été autorisé (requêtes, rôles ou variables). "
                 . "Un compte qui a l'onglet API doit l'autoriser de nouveau dans Configuration → API → « $nom » → Modules.";
        }
        return null;
    }

    /**
     * Modules actifs qui veulent appeler les API de l'organisation, rangés par API :
     * [idApi => [['module', 'nom', 'empreinte', 'methodes', 'pages' => [['titre', 'roles']], 'etat'], …]].
     * etat : « autorise », « a_renouveler » (le module a changé) ou « en_attente ».
     */
    public static function modulesDemandeurs(array $actives, array $liste): array
    {
        $out = [];
        foreach ($actives as $id => $man) {
            if (!is_object($man) || !method_exists($man, 'declaration')) continue;
            $d = $man->declaration();
            if (empty($d['apis']) || !is_array($d['apis'])) continue;
            $emp = self::empreinteModule($d);
            foreach ($d['apis'] as $alias => $decl) {
                $e = self::apiPourAlias((array)$decl, $liste);
                if (!$e) continue;
                $methodes = []; $pages = [];
                foreach ((array)($d['pages'] ?? []) as $p) {
                    if (!is_array($p) || ($p['vue']['type'] ?? '') !== 'api') continue;
                    $utilise = false;
                    foreach ((array)($p['vue']['requetes'] ?? []) as $r) {
                        if (($r['api'] ?? '') !== $alias) continue;
                        $utilise = true;
                        $methodes[strtoupper((string)($r['methode'] ?? 'GET'))] = true;
                    }
                    if ($utilise) $pages[] = ['titre' => mb_substr((string)($p['titre'] ?? $p['cle'] ?? ''), 0, 80), 'roles' => array_values(array_map('strval', (array)($p['roles'] ?? [])))];
                }
                $a = $e['modules'][(string)$id] ?? null;
                $etat = !is_array($a) ? 'en_attente' : (hash_equals((string)($a['empreinte'] ?? ''), $emp) ? 'autorise' : 'a_renouveler');
                $deja = $out[(string)$e['id']][(string)$id] ?? null;   // deux alias du module vers la même API
                $out[(string)$e['id']][(string)$id] = ['module' => (string)$id, 'nom' => mb_substr((string)$man->nom(), 0, 80), 'empreinte' => $emp,
                    'methodes' => array_values(array_unique(array_merge($deja['methodes'] ?? [], array_keys($methodes)))),
                    'pages' => array_merge($deja['pages'] ?? [], $pages), 'etat' => $etat,
                    'par' => is_array($a) ? ($a['par'] ?? null) : null, 'le' => is_array($a) ? ($a['le'] ?? null) : null];
            }
        }
        return array_map('array_values', $out);
    }

    /**
     * Essai d'une API ajoutée à la main, PAR LE SERVEUR, pour l'organisation :
     *   - OAuth 2 : demande d'un jeton (client_credentials) ;
     *   - puis GET de l'adresse (ou du chemin de test), avec l'authentification.
     * ⚠️ SÉCURITÉ (SSRF) : chaque adresse passe par la politique réseau de
     * l'organisation (ConnectReseau : Internet public + liste blanche du Super
     * Admin), est épinglée, et aucune redirection n'est suivie (elle est rapportée).
     * Le corps de la réponse n'est jamais renvoyé : code, type, taille, durée.
     */
    public static function tester(array $e, string $org): array
    {
        $etapes = [];
        if (($bloc = ApiSecurite::blocage($e)) !== null) return ['ok' => false, 'etapes' => [['etape' => 'Contrôle', 'ok' => false, 'code' => 0, 'ms' => 0, 'message' => $bloc]]];
        // Chemin d'essai enregistré avant ces règles, avec une clé en clair (?appid=…) : à nettoyer d'abord.
        $ct = (string)($e['chemin_test'] ?? '');
        if (str_contains($ct, '?') && ($sens = ApiSecurite::parametreSensibleDans((string)substr($ct, strpos($ct, '?') + 1))) !== null) {
            return ['ok' => false, 'etapes' => [['etape' => 'Contrôle', 'ok' => false, 'code' => 0, 'ms' => 0,
                'message' => "Le chemin d'essai contient une clé en clair (« $sens ») : retirez-la du chemin ; la clé se met dans le champ « Clé » (chiffré)."]]];
        }
        $auth = self::preparerAuth($e, $org);
        if ($auth['etape'] !== null) $etapes[] = $auth['etape'];
        if ($auth['erreur'] !== null) return ['ok' => false, 'etapes' => ApiSecurite::masquer($etapes, ApiSecurite::formesSecretes($auth['secrets']))];
        require_once __DIR__ . '/ApiPage.php';
        [$base, $demo] = ApiPage::base($e);
        $url = rtrim($base, '/');
        if (($e['chemin_test'] ?? '') !== '') $url .= '/' . ltrim((string)$e['chemin_test'], '/');
        if ($url === '') $url = $base;
        if ($auth['parametres']) $url .= (str_contains($url, '?') ? '&' : '?') . http_build_query($auth['parametres'], '', '&', PHP_QUERY_RFC3986);
        $h = array_merge(['Accept: application/json, */*;q=0.5', 'User-Agent: Larka-API/1'], $auth['entetes']);
        $r = self::requete('GET', $url, $h, null, $org, true);
        $ok = $r['erreur'] === null && $r['code'] >= 200 && $r['code'] < 400;
        if ($ok && trim($r['corps']) !== '' && !ApiSecurite::typeJson($r['type'])) {
            $ok = false;
            $r['erreur'] = self::messageCode($r['code']) . ' — mais la réponse n\'est pas du JSON (« ' . mb_substr($r['type'] ?: 'sans type', 0, 60) . ' ») : les pages l\'ignoreront (JSON strict).';
        }
        $msg = $r['erreur'] ?? (self::messageCode($r['code'])
            . ($r['type'] !== '' ? ' — ' . $r['type'] : '') . ' — ' . number_format(strlen($r['corps']), 0, ',', ' ') . ' octets'
            . ($r['redirection'] !== '' ? ' — redirige vers ' . mb_substr($r['redirection'], 0, 120) . ' (non suivie)' : ''));
        // Aucun message ne porte la clé (une redirection ou une erreur pourrait la recopier).
        $formes = ApiSecurite::formesSecretes($auth['secrets']);
        $etapes[] = ['etape' => $demo ? 'Appel (adresse de démo)' : 'Appel', 'ok' => $ok, 'code' => $r['code'], 'ms' => $r['ms'], 'message' => ApiSecurite::masquer($msg, $formes)];
        return ['ok' => $ok, 'etapes' => ApiSecurite::masquer($etapes, $formes)];
    }

    /**
     * Authentification d'une API ajoutée : en-têtes et paramètres à poser, après
     * demande du jeton pour OAuth 2. Le secret ne sort jamais de cette fonction
     * autrement que vers l'API elle-même.
     * @return array{entetes: list<string>, parametres: array<string,string>, erreur: ?string, etape: ?array}
     */
    public static function preparerAuth(array $e, string $org): array
    {
        require_once __DIR__ . '/connect/Connect.php';   // réglages serveur (boucle locale) lus par ConnectReseau
        require_once __DIR__ . '/connect/Reseau.php';
        $r = ['entetes' => [], 'parametres' => [], 'erreur' => null, 'etape' => null, 'secrets' => []];
        $secret = self::dechiffrer($e['secret'] ?? '');
        // Tout ce qui doit être masqué s'il revenait dans une réponse ou un message.
        if ($secret !== '') $r['secrets'][] = $secret;
        if (($e['auth'] ?? '') === 'basic') $r['secrets'][] = base64_encode((string)$e['client_id'] . ':' . $secret);
        switch ($e['auth'] ?? 'aucune') {
            case 'cle_entete':    if ($secret !== '') $r['entetes'][] = $e['nom_cle'] . ': ' . $secret; break;
            case 'cle_parametre': if ($secret !== '') $r['parametres'][(string)$e['nom_cle']] = $secret; break;
            case 'bearer':        if ($secret !== '') $r['entetes'][] = 'Authorization: Bearer ' . $secret; break;
            case 'basic':         $r['entetes'][] = 'Authorization: Basic ' . base64_encode((string)$e['client_id'] . ':' . $secret); break;
            case 'oauth2':
                $corps = http_build_query(array_filter([
                    'grant_type' => 'client_credentials', 'client_id' => (string)$e['client_id'],
                    'client_secret' => $secret, 'scope' => (string)($e['scope'] ?? ''),
                ], fn($v) => $v !== ''), '', '&', PHP_QUERY_RFC3986);
                $q = self::requete('POST', (string)$e['token_url'], ['Accept: application/json', 'Content-Type: application/x-www-form-urlencoded'], $corps, $org, true);
                $jeton = null;
                if ($q['erreur'] === null && $q['code'] >= 200 && $q['code'] < 300) {
                    $j = json_decode($q['corps'], true);
                    $jeton = is_array($j) && is_string($j['access_token'] ?? null) ? $j['access_token'] : null;
                }
                $r['etape'] = ['etape' => 'Jeton OAuth', 'ok' => $jeton !== null, 'code' => $q['code'], 'ms' => $q['ms'],
                               'message' => $q['erreur'] ?? ($jeton !== null ? 'jeton obtenu' : self::messageCode($q['code']) . self::erreurOauth($q['corps']))];
                if ($jeton === null) { $r['erreur'] = 'Jeton OAuth : ' . $r['etape']['message']; break; }
                $r['entetes'][] = 'Authorization: Bearer ' . $jeton;
                $r['secrets'][] = $jeton;
                break;
        }
        return $r;
    }

    /** Requête vers une API ajoutée (pages d'API) : mêmes garde-fous que l'essai. */
    public static function requetePublique(string $methode, string $url, array $entetes, ?string $corps, string $org, bool $verif): array
    {
        require_once __DIR__ . '/connect/Connect.php';
        require_once __DIR__ . '/connect/Reseau.php';
        return self::requete($methode, $url, $entetes, $corps, $org, $verif);
    }

    private static function messageCode(int $c): string
    {
        $l = [200 => 'OK', 201 => 'créé', 204 => 'sans contenu', 301 => 'déplacé', 302 => 'redirection', 304 => 'non modifié',
              400 => 'requête refusée', 401 => 'authentification refusée', 403 => 'accès interdit', 404 => 'introuvable',
              405 => 'méthode refusée', 429 => 'trop de requêtes', 500 => 'erreur du service', 502 => 'passerelle en erreur',
              503 => 'service indisponible', 504 => 'délai de la passerelle'];
        return 'HTTP ' . $c . (isset($l[$c]) ? ' (' . $l[$c] . ')' : '');
    }

    private static function erreurOauth(string $corps): string
    {
        $j = json_decode($corps, true);
        if (!is_array($j)) return '';
        $m = (string)($j['error_description'] ?? $j['error'] ?? '');
        return $m !== '' ? ' — ' . mb_substr($m, 0, 160) : '';
    }

    /**
     * Une requête vers une adresse vérifiée par la politique réseau de
     * l'organisation. @return array{code:int, corps:string, type:string, redirection:string, erreur:?string, ms:int}
     */
    /**
     * Téléchargement d'un document JSON public par le serveur (annuaires d'API, catalogue
     * en ligne) : mêmes garde-fous (HTTPS, politique réseau, DNS épinglé, pas de redirection).
     */
    public static function telecharger(string $url, string $org, int $max): array
    {
        require_once __DIR__ . '/connect/Connect.php';
        require_once __DIR__ . '/connect/Reseau.php';
        return self::requete('GET', $url, ['Accept: application/json', 'User-Agent: Larka-API/1'], null, $org, true, $max);
    }

    private static function requete(string $methode, string $url, array $entetes, ?string $corps, string $org, bool $verif, int $max = 1000000): array
    {
        $t0 = microtime(true);
        $fin = fn(array $r) => $r + ['code' => 0, 'corps' => '', 'type' => '', 'redirection' => '', 'erreur' => null, 'ms' => (int)round((microtime(true) - $t0) * 1000)];
        if (strtolower((string)parse_url($url, PHP_URL_SCHEME)) !== 'https') return $fin(['erreur' => 'Destination refusée : https:// obligatoire.']);
        [$cible, $refus] = ConnectReseau::verifierUrl($url, $org);
        if ($refus !== null) return $fin(['erreur' => 'Destination refusée : ' . $refus]);
        if (!function_exists('curl_init')) return $fin(['erreur' => 'extension cURL absente sur le serveur']);
        $ipUrl = str_contains($cible['ip'], ':') ? '[' . $cible['ip'] . ']' : $cible['ip'];
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $methode, CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => $entetes,
            CURLOPT_CONNECTTIMEOUT => 6, CURLOPT_TIMEOUT => 15, CURLOPT_FOLLOWLOCATION => false, CURLOPT_MAXREDIRS => 0,
            // HTTPS seulement, certificat et nom toujours vérifiés, TLS 1.2 au moins ($verif n'est plus écouté).
            CURLOPT_SSL_VERIFYPEER => true, CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_SSLVERSION => CURL_SSLVERSION_TLSv1_2,
            CURLOPT_HEADER => false,
        ]);
        // Réponse plafonnée à 2 Mo : au-delà, le transfert est interrompu.
        curl_setopt($ch, CURLOPT_NOPROGRESS, false);
        $plafond = max(2000000, $max);
        curl_setopt($ch, CURLOPT_PROGRESSFUNCTION, function ($c, $dlTotal, $dl) use ($plafond) { return $dl > $plafond ? 1 : 0; });
        if (!filter_var($cible['hote'], FILTER_VALIDATE_IP)) curl_setopt($ch, CURLOPT_RESOLVE, [$cible['hote'] . ':' . $cible['port'] . ':' . $ipUrl]);
        if (defined('CURLOPT_DNS_CACHE_TIMEOUT')) curl_setopt($ch, CURLOPT_DNS_CACHE_TIMEOUT, 0);
        // Une adresse interne (liste blanche) n'emprunte jamais le mandataire Internet du serveur.
        if (ConnectReseau::categorie($cible['ip']) !== 'publique') {
            curl_setopt($ch, CURLOPT_PROXY, '');
            curl_setopt($ch, CURLOPT_NOPROXY, '*');
        }
        if ($corps !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $corps);
        $rep = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $type = (string)(curl_getinfo($ch, CURLINFO_CONTENT_TYPE) ?: '');
        $redir = (string)(curl_getinfo($ch, CURLINFO_REDIRECT_URL) ?: '');
        $ipReelle = (string)curl_getinfo($ch, CURLINFO_PRIMARY_IP);
        $proxy = ConnectReseau::categorie($cible['ip']) === 'publique'
            ? (string)(getenv('HTTPS_PROXY') ?: getenv('https_proxy') ?: getenv('HTTP_PROXY') ?: getenv('http_proxy') ?: '') : '';
        if ($rep === false) {
            $err = curl_errno($ch) === CURLE_OPERATION_TIMEDOUT ? 'délai de réponse dépassé' : curl_error($ch);
            return $fin(['erreur' => 'Connexion impossible : ' . $err]);
        }
        // Défense en profondeur : l'adresse jointe est celle vérifiée (sauf passage par le mandataire du serveur).
        if ($proxy === '' && $ipReelle !== '' && @inet_pton($ipReelle) !== @inet_pton($cible['ip'])) {
            return $fin(['erreur' => "adresse jointe ($ipReelle) différente de l'adresse vérifiée"]);
        }
        return $fin(['code' => $code, 'corps' => mb_strcut((string)$rep, 0, $max), 'type' => mb_substr($type, 0, 80), 'redirection' => $redir]);
    }
}

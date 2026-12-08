<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Sécurité des API ajoutées par les organisations (Configuration → API),
 * de leurs pages et des pages « api » des modules déclaratifs.
 *
 * Règles, toutes appliquées par le serveur, à l'enregistrement ET à chaque appel :
 *
 *   1. HTTPS seulement, certificat toujours vérifié, TLS 1.2 au moins.
 *   2. Liste blanche des domaines : ceux du CATALOGUE vérifié de Larka, plus ceux
 *      que le Super Admin a listés (Super Admin → API & intégrations → Domaines),
 *      après avoir coché qu'il en connaît les risques. Rien d'autre n'est joint.
 *   3. Risques expliqués : chaque API reçoit la liste de ses risques (hors
 *      catalogue, clé dans l'adresse, port inhabituel…). Dès qu'un risque moyen ou
 *      élevé existe, l'administrateur doit cocher qu'il en a pris connaissance ;
 *      l'acceptation est liée à la configuration (signature) : changer d'adresse ou
 *      d'authentification la redemande. Sans elle, l'API est bloquée.
 *   4. JSON strict : une réponse n'est lue que si elle est déclarée JSON
 *      (Content-Type) et en est réellement (objet ou tableau, UTF-8, profondeur
 *      bornée). Rien d'autre n'est transmis aux pages.
 *   5. Clé jamais exposée : le secret n'est posé que vers l'API elle-même ; il est
 *      MASQUÉ partout où il pourrait revenir (réponse qui le recopierait, message
 *      d'erreur, adresse de redirection) ; une page ne peut pas contenir de clé en
 *      clair (paramètre ou en-tête de nom sensible avec une valeur écrite en dur).
 *   6. Aucune exécution : pages et modules sont des descriptions JSON validées
 *      clé par clé ; les réponses ne sont que des données, affichées en texte.
 *
 * La politique réseau (anti-SSRF : adresses internes, métadonnées d'hébergeur,
 * épinglage DNS, redirections non suivies) s'applique en plus (ConnectReseau).
 */

declare(strict_types=1);

final class ApiSecurite
{
    // Catalogue d'API vérifiées : livré avec Larka (api/catalogue-api.json, ApiCatalogue).

    public const NIVEAUX = ['faible' => 1, 'moyen' => 2, 'eleve' => 3];

    /**
     * Domaines où n'importe qui peut obtenir un sous-domaine (hébergeurs, tunnels, suffixes
     * publics à deux niveaux). « *.herokuapp.com » dans la liste blanche, c'est autoriser
     * le serveur de n'importe qui : la clé d'une API pourrait y être envoyée. Un joker y est
     * refusé ; l'adresse exacte d'un service (monapi.herokuapp.com) reste possible.
     */
    public const SUFFIXES_PARTAGES = [
        'herokuapp.com', 'herokudns.com', 'azurewebsites.net', 'cloudapp.net', 'cloudapp.azure.com', 'azurestaticapps.net',
        'azure-api.net', 'azurefd.net', 'trafficmanager.net', 'blob.core.windows.net', 'web.core.windows.net',
        'amazonaws.com', 'cloudfront.net', 'elasticbeanstalk.com', 'awsapprunner.com', 'on.aws', 'appspot.com',
        'cloudfunctions.net', 'run.app', 'web.app', 'firebaseapp.com', 'firebaseio.com', 'googleusercontent.com',
        'github.io', 'githubusercontent.com', 'gitlab.io', 'vercel.app', 'now.sh', 'netlify.app', 'netlify.com',
        'pages.dev', 'workers.dev', 'r2.dev', 'onrender.com', 'fly.dev', 'railway.app', 'up.railway.app', 'glitch.me',
        'repl.co', 'replit.dev', 'replit.app', 'deno.dev', 'surge.sh', 'supabase.co', 'scw.cloud', 'cleverapps.io',
        'ngrok.io', 'ngrok.app', 'ngrok-free.app', 'ngrok-free.dev', 'loca.lt', 'trycloudflare.com', 'serveo.net',
        'localhost.run', 'lhr.life', 'pipedream.net', 'beeceptor.com', 'mockapi.io', 'requestcatcher.com', 'webhook.site',
        'ddns.net', 'duckdns.org', 'no-ip.org', 'hopto.org', 'zapto.org', 'sytes.net', 'dyndns.org', 'myftp.org',
        'blogspot.com', 'wordpress.com', 'wixsite.com', '000webhostapp.com', 'infinityfreeapp.com', 'free.fr',
    ];
    /** Services faits pour recevoir et montrer les requêtes d'autrui : jamais autorisés, même à l'adresse exacte. */
    public const CAPTURE_REQUETES = ['webhook.site', 'requestcatcher.com', 'pipedream.net', 'beeceptor.com', 'requestbin.com',
        'requestbin.net', 'hookbin.com', 'ngrok.io', 'ngrok.app', 'ngrok-free.app', 'ngrok-free.dev', 'loca.lt',
        'trycloudflare.com', 'serveo.net', 'localhost.run', 'lhr.life', 'interact.sh', 'oast.fun', 'oast.me', 'oast.pro',
        'oast.live', 'oast.site', 'oast.online', 'burpcollaborator.net', 'canarytokens.com', 'dnslog.cn'];

    /** Le domaine est-il (ou est-il sous) un des domaines de la liste ? */
    private static function sous(string $h, array $liste): bool
    {
        foreach ($liste as $s) if ($h === $s || str_ends_with($h, '.' . $s)) return true;
        return false;
    }

    /**
     * Raison de refuser une entrée de la liste blanche (null si elle est acceptable) :
     * joker sur un hébergeur partagé ou un suffixe public, service de capture de requêtes.
     */
    public static function entreeDangereuse(string $entree): ?string
    {
        $joker = str_starts_with($entree, '*.');
        $h = $joker ? substr($entree, 2) : $entree;
        if (self::sous($h, self::CAPTURE_REQUETES)) {
            return "« $entree » est un service qui enregistre et montre les requêtes reçues : une clé y serait lisible par d'autres. Refusé.";
        }
        if ($joker && (in_array($h, self::SUFFIXES_PARTAGES, true) || preg_match('/^(co|com|org|net|ac|edu|or|ne|go|nic|ltd|plc|sch|me)\.[a-z]{2}$/', $h))) {
            return "« $entree » : n'importe qui peut ouvrir un sous-domaine de « $h ». Listez l'adresse exacte du service (ex. monapi.$h), pas un joker.";
        }
        return null;
    }
    public const MAX_DOMAINES = 200;
    /** Taille et profondeur maximales d'une réponse JSON lue. */
    public const JSON_PROFONDEUR = 64;
    /** Un secret plus court n'est pas masqué dans les réponses (risque d'abîmer les données). */
    public const SECRET_MIN_MASQUE = 6;
    public const MASQUE = '[clé masquée]';

    // ── Catalogue ────────────────────────────────────────────────────────────

    public static function catalogue(): array
    {
        require_once __DIR__ . '/ApiCatalogue.php';
        $out = [];
        foreach (ApiCatalogue::entrees() as $id => $c) {
            $x = ['id' => $id] + $c;
            unset($x['page']);
            $x['page_modele'] = isset($c['page']) ? (string)($c['page']['titre'] ?? '') : '';
            $out[] = $x;
        }
        return $out;
    }

    /** Entrée du catalogue d'un hôte (nom de domaine exact), ou null. */
    public static function entreePourHote(string $hote): ?array
    {
        require_once __DIR__ . '/ApiCatalogue.php';
        foreach (ApiCatalogue::entrees() as $id => $c) if (($c['hote'] ?? '') === $hote) return ['id' => $id] + $c;
        return null;
    }


    // ── Domaines ─────────────────────────────────────────────────────────────

    /**
     * Nom d'hôte en minuscules ASCII (IDN converti), ou adresse IP ; null si invalide.
     * Un nom sans point (« localhost », « intranet ») est refusé.
     */
    public static function hoteNormalise(string $h): ?string
    {
        $h = strtolower(rtrim(trim($h, " \t[]"), '.'));
        if ($h === '' || strlen($h) > 253) return null;
        if (filter_var($h, FILTER_VALIDATE_IP)) return $h;
        if (preg_match('/[^\x20-\x7e]/', $h)) {
            if (!function_exists('idn_to_ascii')) return null;
            $a = idn_to_ascii($h, IDNA_DEFAULT, INTL_IDNA_VARIANT_UTS46);
            if (!is_string($a) || $a === '') return null;
            $h = strtolower($a);
        }
        return preg_match('/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/', $h) ? $h : null;
    }

    /** Liste blanche des domaines tenue par le Super Admin (pour toutes les organisations). */
    public static function domaines(): array
    {
        $d = TenantResolver::getApiConfig('domaines', 'defaut') ?? [];
        return ['entrees' => array_values(array_filter((array)($d['entrees'] ?? []), 'is_string')),
                'acceptation' => is_array($d['acceptation'] ?? null) ? $d['acceptation'] : null,
                'mise_a_jour' => $d['mise_a_jour'] ?? null, 'par' => $d['par'] ?? null];
    }

    /**
     * Lit une liste de domaines (une entrée par ligne, # pour un commentaire) :
     *   api.exemple.fr   le domaine exact ;
     *   *.exemple.fr     ses sous-domaines (pas exemple.fr lui-même) ;
     *   203.0.113.10     une adresse IP exacte (déconseillé).
     * @return array{0: list<string>, 1: list<string>} [entrées, erreurs]
     */
    public static function lireDomaines(string $texte): array
    {
        $out = []; $err = [];
        foreach (preg_split('/\r\n|\r|\n/', $texte) as $n => $ligne) {
            $l = trim(preg_replace('/#.*/', '', $ligne));
            if ($l === '') continue;
            $joker = str_starts_with($l, '*.');
            $h = self::hoteNormalise($joker ? substr($l, 2) : $l);
            if ($h === null) { $err[] = 'ligne ' . ($n + 1) . ' : « ' . mb_substr($l, 0, 80) . ' » n\'est pas un nom de domaine valide.'; continue; }
            if ($joker && (filter_var($h, FILTER_VALIDATE_IP) || substr_count($h, '.') < 1)) {
                $err[] = 'ligne ' . ($n + 1) . ' : « *. » s\'emploie devant un domaine d\'au moins deux niveaux (*.exemple.fr).'; continue;
            }
            $e = ($joker ? '*.' : '') . $h;
            if (($danger = self::entreeDangereuse($e)) !== null) { $err[] = 'ligne ' . ($n + 1) . ' : ' . $danger; continue; }
            if (!in_array($e, $out, true)) $out[] = $e;
        }
        if (count($out) > self::MAX_DOMAINES) $err[] = 'Trop de domaines (' . self::MAX_DOMAINES . ' au plus).';
        return [$out, $err];
    }

    // ── Demandes d'autorisation d'un domaine (organisation → Super Admin) ────

    public const MAX_DEMANDES = 200;

    /** Demandes en attente (celles dont le domaine est devenu permis sont retirées à la lecture). */
    public static function demandes(): array
    {
        $l = (array)((TenantResolver::getApiConfig('demandes', 'defaut') ?? [])['liste'] ?? []);
        return array_values(array_filter($l, fn($x) => is_array($x) && ($x['hote'] ?? '') !== '' && self::hoteAutorise((string)$x['hote'])[0] === null));
    }

    /** Demande en attente pour ce domaine et cette organisation, ou null. */
    public static function demandeEnAttente(string $hote, string $org): ?array
    {
        foreach (self::demandes() as $x) if ($x['hote'] === $hote && $x['org'] === $org) return $x;
        return null;
    }

    public static function enregistrerDemandes(array $liste): void
    {
        TenantResolver::setApiConfig('demandes', 'defaut', ['liste' => array_values(array_slice($liste, -self::MAX_DEMANDES))]);
    }

    /** @return array{0: ?string, 1: ?string} [source « catalogue » | « liste », raison du refus] */
    public static function hoteAutorise(string $hote): array
    {
        $h = self::hoteNormalise($hote);
        if ($h === null) return [null, "« $hote » n'est pas un nom de domaine valide (un nom complet est attendu, ex. api.exemple.fr)."];
        if (self::entreePourHote($h)) return ['catalogue', null];
        if (self::sous($h, self::CAPTURE_REQUETES)) {
            return [null, "« $h » est un service de capture de requêtes : jamais autorisé (une clé y serait lisible par d'autres)."];
        }
        foreach (self::domaines()['entrees'] as $e) {
            // Entrée enregistrée avant ces règles (joker sur un hébergeur partagé…) : ignorée.
            if (self::entreeDangereuse($e) !== null) continue;
            if ($e === $h) return ['liste', null];
            if (str_starts_with($e, '*.') && str_ends_with($h, substr($e, 1))) return ['liste', null];
        }
        return [null, "« $h » n'est ni dans le catalogue d'API vérifiées, ni dans la liste blanche des domaines "
                    . '(Super Admin → API & intégrations → Domaines autorisés).'];
    }

    /**
     * Adresse d'API acceptable : https://, sans identifiants ni fragment, domaine
     * autorisé, et — pour une adresse de base — sans paramètre de nom sensible.
     * @return array{url: string, hote: string, port: int, source: string}
     */
    public static function verifierUrl(string $u, string $quoi): array
    {
        $u = trim($u);
        if ($u === '' || strlen($u) > 500 || preg_match('/[\s\x00-\x1f\x7f\\\\]/', $u)) throw new InvalidArgumentException("$quoi invalide.");
        $p = parse_url($u);
        if (!$p || empty($p['host'])) throw new InvalidArgumentException("$quoi invalide : une adresse https:// complète est attendue.");
        if (strtolower((string)($p['scheme'] ?? '')) !== 'https') {
            throw new InvalidArgumentException("$quoi : https:// obligatoire — les échanges en clair (http) sont refusés (clé et données lisibles sur le réseau).");
        }
        if (isset($p['user']) || isset($p['pass'])) throw new InvalidArgumentException("$quoi : pas d'identifiants dans l'adresse (utilisez l'authentification).");
        if (isset($p['fragment'])) throw new InvalidArgumentException("$quoi : pas de fragment (#…).");
        if (isset($p['query']) && ($s = self::parametreSensibleDans((string)$p['query'])) !== null) {
            throw new InvalidArgumentException("$quoi : le paramètre « $s » ressemble à une clé — mettez-la dans le champ « Clé » (chiffré), pas dans l'adresse.");
        }
        [$source, $refus] = self::hoteAutorise((string)$p['host']);
        if ($refus !== null) throw new InvalidArgumentException("$quoi : $refus");
        return ['url' => $u, 'hote' => (string)self::hoteNormalise((string)$p['host']), 'port' => (int)($p['port'] ?? 443), 'source' => (string)$source];
    }

    // ── Clés : noms sensibles ────────────────────────────────────────────────

    /** Nom de paramètre ou d'en-tête qui porte habituellement un secret. */
    public static function nomSensible(string $nom): bool
    {
        $n = strtolower(str_replace(['-', '.'], '_', $nom));
        if (preg_match('/^x_/', $n)) $n = substr($n, 2);
        return (bool)preg_match('/^(app_?id|api_?key|apikey|key|cle|clef|token|access_?token|refresh_?token|id_?token|auth|auth_?token|authorization|bearer'
            . '|password|passwd|pwd|pass|mot_?de_?passe|secret|client_?secret|api_?secret|private_?key|signature|sig|session_?id|sessionid|jwt|subscription_?key)$/', $n);
    }

    /** Premier paramètre de nom sensible d'une chaîne de requête, ou null. */
    public static function parametreSensibleDans(string $query): ?string
    {
        foreach (explode('&', $query) as $paire) {
            $nom = urldecode(explode('=', $paire, 2)[0]);
            if ($nom !== '' && self::nomSensible($nom)) return $nom;
        }
        return null;
    }

    /** Valeur écrite en dur (pas seulement une ou des {{variables}}). */
    public static function valeurEnDur(string $v): bool
    {
        return trim(preg_replace('/\{\{[^}]*\}\}/', '', $v)) !== '';
    }

    // ── Risques ──────────────────────────────────────────────────────────────

    /**
     * Risques d'une API configurée, du plus grave au plus léger.
     * @return list<array{code: string, niveau: string, titre: string, detail: string}>
     */
    public static function risques(array $e): array
    {
        $r = [];
        $hotes = [];
        foreach (['url' => 'adresse', 'url_demo' => 'adresse de démo', 'token_url' => 'adresse du jeton'] as $k => $lib) {
            $u = trim((string)($e[$k] ?? ''));
            if ($u === '' || ($k === 'token_url' && ($e['auth'] ?? '') !== 'oauth2')) continue;
            $h = self::hoteNormalise((string)parse_url($u, PHP_URL_HOST));
            if ($h !== null) $hotes[$k] = ['hote' => $h, 'port' => (int)(parse_url($u, PHP_URL_PORT) ?: 443), 'lib' => $lib];
        }
        $hors = array_values(array_unique(array_map(fn($x) => $x['hote'], array_filter($hotes, fn($x) => !self::entreePourHote($x['hote'])))));
        if ($hors) {
            $r[] = ['code' => 'hors_catalogue', 'niveau' => 'eleve', 'titre' => 'Service hors du catalogue vérifié',
                    'detail' => '« ' . implode(' », « ', $hors) . ' » n\'a pas été vérifié par Larka. Vous lui confiez la clé de l\'API et tout ce que '
                              . 'les utilisateurs saisissent dans ses pages. Ses réponses s\'affichent dans Larka (comme du texte, jamais exécutées).'];
        }
        foreach ($hotes as $x) {
            if (filter_var($x['hote'], FILTER_VALIDATE_IP)) {
                $r[] = ['code' => 'adresse_ip', 'niveau' => 'eleve', 'titre' => 'Adresse IP au lieu d\'un nom de domaine',
                        'detail' => $x['lib'] . ' : ' . $x['hote'] . '. Le certificat est plus difficile à contrôler et l\'adresse peut changer de propriétaire.'];
                break;
            }
        }
        foreach ($hotes as $x) {
            if ($x['port'] !== 443) {
                $r[] = ['code' => 'port', 'niveau' => 'moyen', 'titre' => 'Port inhabituel',
                        'detail' => $x['lib'] . ' sur le port ' . $x['port'] . ' (443 attendu pour HTTPS) : service souvent non public ou de test.'];
                break;
            }
        }
        if (isset($hotes['url_demo'], $hotes['url']) && $hotes['url_demo']['hote'] !== $hotes['url']['hote']) {
            $r[] = ['code' => 'demo_autre_hote', 'niveau' => 'moyen', 'titre' => 'Adresse de démo sur un autre domaine',
                    'detail' => 'La clé est aussi envoyée à « ' . $hotes['url_demo']['hote'] . ' » tant que l\'API est en mode démo.'];
        }
        if (isset($hotes['token_url'], $hotes['url']) && $hotes['token_url']['hote'] !== $hotes['url']['hote'] && !self::entreePourHote($hotes['token_url']['hote'])) {
            $r[] = ['code' => 'jeton_autre_hote', 'niveau' => 'moyen', 'titre' => 'Jeton délivré par un autre domaine',
                    'detail' => 'L\'identifiant client et son secret partent vers « ' . $hotes['token_url']['hote'] . ' ».'];
        }
        $auth = (string)($e['auth'] ?? 'aucune');
        if ($auth === 'cle_parametre') {
            $cat = isset($hotes['url']) ? self::entreePourHote($hotes['url']['hote']) : null;
            $impose = $cat && ($cat['auth'] ?? '') === 'cle_parametre' && strcasecmp((string)($cat['nom_cle'] ?? ''), (string)($e['nom_cle'] ?? '')) === 0;
            $r[] = ['code' => 'cle_adresse', 'niveau' => $impose ? 'faible' : 'moyen', 'titre' => 'Clé dans l\'adresse appelée',
                    'detail' => 'Le fournisseur (et ses éventuels intermédiaires) peut garder l\'adresse, donc la clé, dans ses journaux.'
                              . ($impose ? ' Imposé par ce fournisseur.' : ' Préférez un en-tête si le service le permet.')];
        }
        if ($auth === 'basic') {
            $r[] = ['code' => 'mot_de_passe', 'niveau' => 'moyen', 'titre' => 'Mot de passe envoyé à chaque appel',
                    'detail' => 'Identifiant et mot de passe partent avec chaque requête (chiffrés par HTTPS). Préférez une clé ou un jeton dédié, révocable.'];
        }
        $r[] = ['code' => 'saisies', 'niveau' => 'faible', 'titre' => 'Saisies transmises au service',
                'detail' => 'Ce que les utilisateurs saisissent dans les pages de cette API (ville, numéro…) est envoyé au service.'];
        usort($r, fn($a, $b) => self::NIVEAUX[$b['niveau']] <=> self::NIVEAUX[$a['niveau']]);
        return $r;
    }

    public static function acquittementRequis(array $risques): bool
    {
        foreach ($risques as $x) if (self::NIVEAUX[$x['niveau']] >= self::NIVEAUX['moyen']) return true;
        return false;
    }

    /** Signature de la configuration à risque : la changer redemande l'acceptation. */
    public static function signature(array $e, array $risques): string
    {
        $codes = array_values(array_map(fn($x) => $x['code'], array_filter($risques, fn($x) => self::NIVEAUX[$x['niveau']] >= self::NIVEAUX['moyen'])));
        sort($codes);
        $h = fn($k) => (string)self::hoteNormalise((string)parse_url(trim((string)($e[$k] ?? '')), PHP_URL_HOST)) . ':' . (int)(parse_url(trim((string)($e[$k] ?? '')), PHP_URL_PORT) ?: 443);
        return hash('sha256', json_encode([$codes, $h('url'), $h('url_demo'), ($e['auth'] ?? '') === 'oauth2' ? $h('token_url') : '',
                                           (string)($e['auth'] ?? ''), strtolower((string)($e['nom_cle'] ?? ''))]));
    }

    /** Les risques de cette configuration ont-ils été acceptés (et pour cette configuration-là) ? */
    public static function risquesAcceptes(array $e, ?array $risques = null): bool
    {
        $risques ??= self::risques($e);
        if (!self::acquittementRequis($risques)) return true;
        $a = $e['risques_acceptes'] ?? null;
        return is_array($a) && hash_equals(self::signature($e, $risques), (string)($a['signature'] ?? ''));
    }

    /**
     * L'API peut-elle être appelée maintenant ? (règles relues à chaque appel : le
     * Super Admin a pu retirer un domaine, la configuration a pu changer.)
     * @return ?string raison du blocage, ou null
     */
    public static function blocage(array $e): ?string
    {
        foreach (['url' => 'Adresse', 'url_demo' => 'Adresse de démo', 'token_url' => 'Adresse du jeton'] as $k => $lib) {
            $u = trim((string)($e[$k] ?? ''));
            if ($u === '' || ($k === 'token_url' && ($e['auth'] ?? '') !== 'oauth2')) continue;
            try { self::verifierUrl($u, $lib); }
            catch (InvalidArgumentException $x) { return 'API bloquée — ' . $x->getMessage(); }
        }
        if (!self::risquesAcceptes($e)) {
            return 'API bloquée — ses risques n\'ont pas été acceptés pour cette configuration (Configuration → API : modifier, lire les risques, cocher la case).';
        }
        return null;
    }

    // ── Réponses : JSON strict, secrets masqués ──────────────────────────────

    /** Le type de contenu annonce-t-il du JSON ? */
    public static function typeJson(string $type): bool
    {
        return (bool)preg_match('#^\s*(application/(?:[a-z0-9.\-]+\+)?json|text/json)\s*(;|$)#i', $type);
    }

    /**
     * Lecture stricte d'une réponse : déclarée JSON, objet ou tableau, UTF-8 valide.
     * @return array{0: mixed, 1: ?string} [données | null, erreur]
     */
    public static function lireJson(string $corps, string $type, int $code): array
    {
        if (trim($corps) === '') return [null, null];   // sans contenu (204, erreur sans corps)
        if (!self::typeJson($type)) {
            return [null, 'réponse ignorée : JSON attendu, le service a répondu « ' . mb_substr($type !== '' ? $type : 'sans type', 0, 60) . ' » (JSON strict).'];
        }
        try {
            $j = json_decode($corps, true, self::JSON_PROFONDEUR, JSON_THROW_ON_ERROR | JSON_BIGINT_AS_STRING);
        } catch (JsonException $x) {
            return [null, 'réponse ignorée : JSON invalide (' . $x->getMessage() . ').'];
        }
        if (!is_array($j)) return [null, 'réponse ignorée : objet ou tableau JSON attendu.'];
        return [$j, null];
    }

    /** Formes sous lesquelles un secret peut réapparaître (brut, encodé dans une adresse). */
    public static function formesSecretes(array $secrets): array
    {
        $out = [];
        foreach ($secrets as $s) {
            $s = (string)$s;
            if (strlen($s) < self::SECRET_MIN_MASQUE) continue;
            $b64 = base64_encode($s);
            $formes = [$s, rawurlencode($s), urlencode($s), trim((string)json_encode($s), '"'), trim((string)json_encode($s, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), '"'),
                       htmlspecialchars($s, ENT_QUOTES | ENT_HTML5, 'UTF-8'),
                       // %2f au lieu de %2F : certains services réécrivent l'adresse reçue en minuscules
                       (string)preg_replace_callback('/%[0-9A-F]{2}/', fn($m) => strtolower($m[0]), rawurlencode($s)),
                       // base64 (un service qui renvoie l'en-tête reçu, ou l'encode), avec et sans « = », et sa variante d'URL
                       $b64, rtrim($b64, '='), rtrim(strtr($b64, '+/', '-_'), '=')];
            foreach ($formes as $f) {
                if (strlen($f) >= self::SECRET_MIN_MASQUE && !in_array($f, $out, true)) $out[] = $f;
            }
        }
        usort($out, fn($a, $b) => strlen($b) <=> strlen($a));
        return $out;
    }

    /** Remplace toute occurrence d'un secret (valeurs et clés, à toute profondeur). */
    public static function masquer($x, array $formes)
    {
        if (!$formes) return $x;
        if (is_string($x)) return str_replace($formes, self::MASQUE, $x);
        if (is_array($x)) {
            $o = [];
            foreach ($x as $k => $v) $o[is_string($k) ? str_replace($formes, self::MASQUE, $k) : $k] = self::masquer($v, $formes);
            return $o;
        }
        return $x;
    }
}

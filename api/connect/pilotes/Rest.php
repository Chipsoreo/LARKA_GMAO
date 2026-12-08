<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka Connect — pilote API REST (superviseur de GTB, plateforme de
 * télérelève, supervision de bornes…).
 *
 * Deux façons de lire, au choix de la connexion :
 *   - « liste »    : une requête rend tous les points (tableau JSON) ; chaque
 *                    point est retrouvé par son identifiant. Une requête par
 *                    collecte, quel que soit le nombre de points ;
 *   - « par point » : une requête par point (gabarit d'URL avec {id}).
 * Les alarmes du superviseur peuvent aussi être importées (URL d'alarmes).
 *
 * Authentification : aucune, jeton « Bearer », Basic, ou clé dans un en-tête.
 * Les erreurs passagères (5xx, délai) sont retentées une fois : un superviseur
 * capricieux ne doit pas produire de fausses alertes « injoignable ».
 */

declare(strict_types=1);

require_once __DIR__ . '/../Modeles.php';

final class ConnectPiloteRest extends ConnectPiloteBase
{
    private ?array $cacheListe = null;
    /** Pendant un test lancé depuis l'écran : pas de second essai (la réponse doit venir vite). */
    private bool $sansReessai = false;
    /** Type du corps envoyé (lecture en POST : formulaire ou texte possibles). */
    private string $typeCorps = 'application/json';
    /** Essai « équipement ancien » forcé par le test (diagnostic), sans toucher au réglage. */
    private ?bool $tlsAncienForce = null;

    public static function description(): array
    {
        return [
            'protocole' => 'rest',
            'libelle' => 'API REST / page web (JSON, XML, HTML)',
            'resume' => 'Superviseurs de GTB récents, plateformes de télérelève, supervisions de bornes de recharge.',
            'collecte' => 'interrogation',
            'port_defaut' => null,
            'intervalle_defaut' => 60,
            'hote' => null,
            'identifiant' => null,
            'champs' => [
                ['cle' => 'url_base', 'libelle' => 'Adresse de l\'API', 'type' => 'texte', 'requis' => true,
                 'aide' => 'Ex. http://10.0.12.5:8080/api/v1'],
                ['cle' => 'auth', 'libelle' => 'Authentification', 'type' => 'choix', 'defaut' => 'aucune',
                 'options' => [['aucune', 'Aucune'], ['bearer', 'Jeton (Authorization: Bearer)'], ['basic', 'Identifiant et mot de passe (Basic ou Digest)'],
                               ['entete', 'Clé dans un en-tête']]],
                ['cle' => 'entete_cle', 'libelle' => 'Nom de l\'en-tête de la clé', 'type' => 'texte', 'defaut' => 'X-API-Key'],
                ['cle' => 'modele', 'libelle' => 'Modèle d\'équipement', 'type' => 'choix', 'defaut' => '',
                 'options' => ConnectModeles::options('rest'),
                 'aide' => 'Équipement connu : la façon de lire ses valeurs est réglée d\'office (les champs de lecture ci-dessous sont alors ignorés), et « Découvrir » propose ses points.'],
                ['cle' => 'format', 'libelle' => 'Format des réponses', 'type' => 'choix', 'defaut' => 'auto',
                 'options' => [['auto', 'Deviner (JSON, XML ou page web)'], ['json', 'JSON'], ['xml', 'XML'], ['texte', 'Page web ou texte']],
                 'aide' => 'Page web : chaque point se trouve par son libellé dans la page (« Soufflage » → le premier nombre qui suit), ou par une expression /…(\\d+)…/.'],
                ['cle' => 'lecture_methode', 'libelle' => 'Requête de lecture', 'type' => 'choix', 'defaut' => 'GET',
                 'options' => [['GET', 'GET (adresse seule)'], ['POST', 'POST (avec un corps de requête)']],
                 'aide' => 'Certaines pages d\'équipements (CGI) demandent leurs valeurs en POST. Le corps est envoyé tel quel : réservé à des lectures.'],
                ['cle' => 'lecture_corps', 'libelle' => 'Corps de la requête de lecture (POST)', 'type' => 'texte', 'defaut' => '',
                 'aide' => 'Ex. {"GetParameters":["SA_TEMP"]} ou a=1&b=2. En lecture « une requête par point », {id} est remplacé par l\'identifiant du point.'],
                ['cle' => 'lecture_type', 'libelle' => 'Type du corps (POST)', 'type' => 'choix', 'defaut' => 'json',
                 'options' => [['json', 'JSON (application/json)'], ['form', 'Formulaire (application/x-www-form-urlencoded)'], ['texte', 'Texte (text/plain)']]],
                ['cle' => 'mode', 'libelle' => 'Lecture', 'type' => 'choix', 'defaut' => 'liste',
                 'options' => [['liste', 'Une requête rend tous les points'], ['par_point', 'Une requête par point']]],
                ['cle' => 'url_liste', 'libelle' => 'Chemin de la liste des points', 'type' => 'texte', 'defaut' => '/points'],
                ['cle' => 'chemin_liste', 'libelle' => 'Chemin du tableau dans la réponse', 'type' => 'texte', 'defaut' => '',
                 'aide' => 'Vide si la réponse est directement un tableau, sinon ex. data.items.'],
                ['cle' => 'cle_id', 'libelle' => 'Champ identifiant d\'un point', 'type' => 'texte', 'defaut' => 'id'],
                ['cle' => 'cle_valeur', 'libelle' => 'Champ valeur', 'type' => 'texte', 'defaut' => 'valeur'],
                ['cle' => 'cle_qualite', 'libelle' => 'Champ qualité (facultatif)', 'type' => 'texte', 'defaut' => 'qualite'],
                ['cle' => 'cle_horodatage', 'libelle' => 'Champ horodatage (facultatif)', 'type' => 'texte', 'defaut' => 'horodatage'],
                ['cle' => 'cle_nom', 'libelle' => 'Champ libellé (découverte)', 'type' => 'texte', 'defaut' => 'nom'],
                ['cle' => 'cle_unite', 'libelle' => 'Champ unité (découverte)', 'type' => 'texte', 'defaut' => 'unite'],
                ['cle' => 'url_point', 'libelle' => 'Gabarit d\'URL d\'un point', 'type' => 'texte', 'defaut' => '/points/{id}'],
                ['cle' => 'ecriture_methode', 'libelle' => 'Méthode d\'écriture', 'type' => 'choix', 'defaut' => 'PUT',
                 'options' => [['PUT', 'PUT'], ['POST', 'POST'], ['PATCH', 'PATCH']]],
                ['cle' => 'ecriture_corps', 'libelle' => 'Corps d\'écriture', 'type' => 'texte', 'defaut' => '{"valeur": {valeur}}'],
                ['cle' => 'url_alarmes', 'libelle' => 'Chemin des alarmes (facultatif)', 'type' => 'texte', 'defaut' => '',
                 'aide' => 'Les alarmes du superviseur deviennent des alarmes Larka (et des demandes si vous le souhaitez).'],
                ['cle' => 'alarmes_vers_demande', 'libelle' => 'Créer une demande pour les alarmes majeures', 'type' => 'booleen', 'defaut' => false],
                ['cle' => 'verifier_certificat', 'libelle' => 'Vérifier le certificat (HTTPS)', 'type' => 'booleen', 'defaut' => true],
                ['cle' => 'tls_ancien', 'libelle' => 'Équipement ancien (HTTPS en TLS 1.0/1.1, anciens chiffrements)', 'type' => 'booleen', 'defaut' => false,
                 'aide' => 'Pour les cartes réseau anciennes (onduleurs, automates) que seul un navigateur réglé par la DSI ouvre encore (Edge). '
                         . 'Chiffrement plus faible : à réserver aux équipements du réseau interne. Le test le propose de lui-même quand il le faut.'],
                ['cle' => 'delai_secondes', 'libelle' => 'Délai de réponse (s)', 'type' => 'nombre', 'defaut' => 8],
            ],
            'secrets' => [
                ['cle' => 'jeton', 'libelle' => 'Jeton ou clé', 'type' => 'secret'],
                ['cle' => 'utilisateur', 'libelle' => 'Identifiant (Basic)', 'type' => 'texte'],
                ['cle' => 'mot_de_passe', 'libelle' => 'Mot de passe (Basic)', 'type' => 'secret'],
            ],
            'adresse' => [
                ['cle' => 'id', 'libelle' => 'Identifiant du point dans l\'API', 'type' => 'texte', 'requis' => true,
                 'aide' => 'Page web : le libellé affiché à côté de la valeur (« Température soufflage »).'],
                ['cle' => 'chemin', 'libelle' => 'Chemin de la valeur (facultatif)', 'type' => 'texte',
                 'aide' => 'Vide : le champ valeur de la connexion. « a.0.b » suit les clés et les rangs ; « a.*.b » additionne les b de tous les éléments de a (les trois phases d\'un départ, par exemple). XML : les attributs sont des clés, le texte d\'un élément « #text ». Page web : un libellé, ou une expression /…(\\d+[.,]?\\d*)…/.'],
            ],
            'ecriture' => true,
            'decouverte' => true,
        ];
    }

    /** Identifiants des points demandés, pour « {ids} » dans le corps de la requête de lecture. */
    private array $idsDemandes = [];

    public function __construct(array $connexion)
    {
        // Modèle d'équipement : ses réglages de lecture remplacent ceux de la connexion.
        $m = ConnectModeles::modele((string)($connexion['params']['modele'] ?? ''));
        if ($m && $m['protocole'] === 'rest') $connexion['params'] = $m['parametres'] + (array)($connexion['params'] ?? []);
        parent::__construct($connexion);
        if ((float)$this->param('delai_secondes', 0) <= 0) $this->delaiReponse = 8.0;
    }

    private function base(): string
    {
        return rtrim(trim((string)$this->param('url_base', '')), '/');
    }

    /** URL complète d'un chemin relatif (ou déjà absolu). */
    private function url(string $chemin): string
    {
        if (preg_match('#^https?://#i', $chemin)) return $chemin;
        return $this->base() . '/' . ltrim($chemin, '/');
    }

    private function entetes(): array
    {
        $h = ['Accept: application/json', 'User-Agent: Larka-Connect/1'];
        $auth = (string)$this->param('auth', 'aucune');
        if ($auth === 'bearer' && $this->secretVal('jeton') !== '') $h[] = 'Authorization: Bearer ' . $this->secretVal('jeton');
        // Basic : posé par cURL (CURLOPT_USERPWD), qui sait aussi répondre en Digest
        // (pages web d'automates). Sans cURL : en-tête Basic.
        if ($auth === 'basic' && !function_exists('curl_init')) $h[] = 'Authorization: Basic ' . base64_encode($this->secretVal('utilisateur') . ':' . $this->secretVal('mot_de_passe'));
        if ($auth === 'entete' && $this->secretVal('jeton') !== '') {
            $nom = preg_replace('/[^A-Za-z0-9\-]/', '', (string)$this->param('entete_cle', 'X-API-Key')) ?: 'X-API-Key';
            $h[] = $nom . ': ' . $this->secretVal('jeton');
        }
        return $h;
    }

    /** Organisation de la connexion : celle de sa base (collecte) ou de la session (écran). */
    private function organisation(): string
    {
        $o = (string)($this->c['_tenant'] ?? '');
        return $o !== '' ? $o : Connect::organisationCourante();
    }

    /** Redirections suivies au plus (GET seulement), chacune revérifiée. */
    private const MAX_REDIRECTIONS = 3;

    /**
     * Requête HTTP. @return array{code: int, corps: string, erreur: ?string, ms: float}
     * Une erreur passagère (5xx, délai, connexion) est retentée une fois si $reessayer.
     *
     * ⚠️ SÉCURITÉ (SSRF). L'adresse est saisie par un gestionnaire et appelée par le
     * SERVEUR. Chaque saut est vérifié par ConnectReseau (api/connect/Reseau.php) :
     *   - après résolution DNS, sur TOUTES les adresses du nom ;
     *   - l'adresse vérifiée est épinglée (CURLOPT_RESOLVE, ou connexion directe à
     *     l'IP sans cURL) : pas de seconde résolution, pas de rebinding DNS ;
     *   - les redirections ne sont jamais suivies par cURL : Larka les suit lui-même
     *     (GET seulement, 3 au plus), en revérifiant la destination, et n'envoie les
     *     identifiants qu'au même hôte, même schéma, même port.
     * Plages privées : seulement celles de la liste blanche de l'organisation.
     */
    public function http(string $methode, string $url, ?string $corps = null, bool $avecAuth = true, bool $reessayer = true): array
    {
        $org = $this->organisation();
        [$cible, $refus] = ConnectReseau::verifierUrl($url, $org);
        if ($refus !== null) return ['code' => 0, 'corps' => '', 'erreur' => $refus, 'ms' => 0.0];
        $origine = $cible;
        $t0 = microtime(true);
        for ($saut = 0; ; $saut++) {
            $essais = ($reessayer && !$this->sansReessai) ? 2 : 1;
            $r = null;
            for ($i = 0; $i < $essais; $i++) {
                $r = $this->httpUneFois($methode, $url, $corps, $avecAuth, $cible);
                if ($r['erreur'] === null && $r['code'] < 500) break;
                if ($i + 1 < $essais) usleep(300000);
            }
            $loc = $r['redirection'] ?? null;
            unset($r['redirection']);
            if (!in_array($r['code'], [301, 302, 303, 307, 308], true) || $loc === null || $loc === '') return $r;
            // Une écriture n'est jamais rejouée ailleurs : la redirection est rendue telle quelle.
            if ($methode !== 'GET') return $r;
            if ($saut + 1 > self::MAX_REDIRECTIONS) {
                return ['code' => 0, 'corps' => '', 'erreur' => 'trop de redirections', 'ms' => self::ms($t0)];
            }
            $suivante = self::urlAbsolue($url, $loc);
            [$c2, $refus] = ConnectReseau::verifierUrl($suivante, $org);
            if ($refus !== null) {
                return ['code' => 0, 'corps' => '', 'erreur' => 'redirection refusée : ' . $refus, 'ms' => self::ms($t0)];
            }
            // Jamais d'https vers http ; identifiants réservés à l'origine exacte.
            if ($cible['schema'] === 'https' && $c2['schema'] !== 'https') {
                return ['code' => 0, 'corps' => '', 'erreur' => 'redirection refusée : passage de HTTPS à HTTP', 'ms' => self::ms($t0)];
            }
            if ($c2['hote'] !== $origine['hote'] || $c2['port'] !== $origine['port'] || $c2['schema'] !== $origine['schema']) $avecAuth = false;
            $url = $suivante;
            $cible = $c2;
        }
    }

    /** URL absolue d'un en-tête Location (absolu, relatif à la racine ou au chemin). */
    private static function urlAbsolue(string $base, string $loc): string
    {
        $loc = trim($loc);
        if (preg_match('#^https?://#i', $loc)) return $loc;
        $p = parse_url($base);
        $racine = strtolower((string)$p['scheme']) . '://' . (str_contains((string)$p['host'], ':') ? '[' . $p['host'] . ']' : $p['host'])
                . (isset($p['port']) ? ':' . $p['port'] : '');
        if (str_starts_with($loc, '//')) return strtolower((string)$p['scheme']) . ':' . $loc;
        if (str_starts_with($loc, '/')) return $racine . $loc;
        $dir = preg_replace('#/[^/]*$#', '/', (string)($p['path'] ?? '/'));
        return $racine . ($dir === '' ? '/' : $dir) . $loc;
    }

    /**
     * Compatibilité (écrans, épreuves) : l'hôte de $url est-il joignable ?
     * [« hôte:port:ip » | null, raison du refus | null].
     */
    public static function cibleAutorisee(string $url, ?string $org = null): array
    {
        [$c, $refus] = ConnectReseau::verifierUrl($url, $org ?? Connect::organisationCourante());
        if ($refus !== null) return [null, $refus];
        return [$c['hote'] . ':' . $c['port'] . ':' . (str_contains($c['ip'], ':') ? '[' . $c['ip'] . ']' : $c['ip']), null];
    }

    /** @param array{hote: string, port: int, ip: string, schema: string} $cible adresse vérifiée */
    private function httpUneFois(string $methode, string $url, ?string $corps, bool $avecAuth, array $cible): array
    {
        $t0 = microtime(true);
        $h = $avecAuth ? $this->entetes() : ['Accept: application/json', 'User-Agent: Larka-Connect/1'];
        if ($corps !== null) $h[] = 'Content-Type: ' . $this->typeCorps;
        $verif = filter_var($this->param('verifier_certificat', true), FILTER_VALIDATE_BOOLEAN);
        $ipUrl = str_contains($cible['ip'], ':') ? '[' . $cible['ip'] . ']' : $cible['ip'];
        if (function_exists('curl_init')) {
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_CUSTOMREQUEST => $methode, CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => $h,
                CURLOPT_CONNECTTIMEOUT => (int)ceil($this->delaiConnexion), CURLOPT_TIMEOUT => (int)ceil($this->delaiReponse),
                CURLOPT_FOLLOWLOCATION => false, CURLOPT_MAXREDIRS => 0,      // (porté à 1 avec un mot de passe : voir plus bas)
                CURLOPT_SSL_VERIFYPEER => $verif, CURLOPT_SSL_VERIFYHOST => $verif ? 2 : 0,
                // Équipements du réseau interne : jamais par un mandataire (proxy) Internet.
                CURLOPT_PROXY => '', CURLOPT_NOPROXY => '*',
                CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
                CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            ]);
            // Adresse vérifiée par ConnectReseau : cURL s'y tient (pas de seconde résolution DNS).
            // (Une adresse IP littérale n'est pas résolue : rien à épingler.)
            if (!filter_var($cible['hote'], FILTER_VALIDATE_IP)) {
                curl_setopt($ch, CURLOPT_RESOLVE, [$cible['hote'] . ':' . $cible['port'] . ':' . $ipUrl]);
            }
            if (defined('CURLOPT_DNS_CACHE_TIMEOUT')) curl_setopt($ch, CURLOPT_DNS_CACHE_TIMEOUT, 0);
            if ($corps !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $corps);
            if ($this->tlsAncien()) {
                // Cartes réseau anciennes : TLS 1.0/1.1 et chiffrements retirés par OpenSSL 3 (niveau 0).
                curl_setopt($ch, CURLOPT_SSLVERSION, CURL_SSLVERSION_TLSv1_0);
                curl_setopt($ch, CURLOPT_SSL_CIPHER_LIST, 'DEFAULT:@SECLEVEL=0');
            }
            if ($avecAuth && (string)$this->param('auth', 'aucune') === 'basic') {
                curl_setopt($ch, CURLOPT_HTTPAUTH, CURLAUTH_BASIC | CURLAUTH_DIGEST);
                // Digest = deux allers-retours (défi, puis réponse) que cURL compte comme un « suivi » :
                // avec 0, il abandonne (« Maximum (0) redirects followed »). Les redirections, elles,
                // restent non suivies (FOLLOWLOCATION à false) : elles sont revérifiées par http().
                curl_setopt($ch, CURLOPT_MAXREDIRS, 1);
                curl_setopt($ch, CURLOPT_USERPWD, $this->secretVal('utilisateur') . ':' . $this->secretVal('mot_de_passe'));
            }
            $rep = curl_exec($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $ipReelle = (string)curl_getinfo($ch, CURLINFO_PRIMARY_IP);
            $redir = (string)(curl_getinfo($ch, CURLINFO_REDIRECT_URL) ?: '');
            $err = $rep === false ? (curl_errno($ch) === CURLE_OPERATION_TIMEDOUT ? 'délai de réponse dépassé' : curl_error($ch)) : null;
            // Défense en profondeur : l'adresse effectivement jointe doit être celle vérifiée.
            if ($rep !== false && $ipReelle !== '' && @inet_pton($ipReelle) !== @inet_pton($cible['ip'])) {
                return ['code' => 0, 'corps' => '', 'erreur' => "adresse jointe ($ipReelle) différente de l'adresse vérifiée", 'ms' => self::ms($t0)];
            }
            return ['code' => $code, 'corps' => $rep === false ? '' : (string)$rep, 'erreur' => $err, 'ms' => self::ms($t0), 'redirection' => $redir];
        }
        // Sans cURL : connexion directe à l'IP vérifiée, nom d'hôte dans « Host » et dans le SNI.
        $p = parse_url($url);
        $urlIp = $cible['schema'] . '://' . $ipUrl . ':' . $cible['port'] . ($p['path'] ?? '/') . (isset($p['query']) ? '?' . $p['query'] : '');
        $hostHdr = (str_contains($cible['hote'], ':') ? '[' . $cible['hote'] . ']' : $cible['hote'])
                 . ((($cible['schema'] === 'https' && $cible['port'] === 443) || ($cible['schema'] === 'http' && $cible['port'] === 80)) ? '' : ':' . $cible['port']);
        $h[] = 'Host: ' . $hostHdr;
        $ctx = stream_context_create([
            'http' => ['method' => $methode, 'header' => implode("\r\n", $h), 'content' => $corps ?? '',
                       'timeout' => $this->delaiReponse, 'ignore_errors' => true, 'follow_location' => 0, 'max_redirects' => 0, 'proxy' => ''],
            'ssl' => ['verify_peer' => $verif, 'verify_peer_name' => $verif, 'peer_name' => $cible['hote'], 'SNI_enabled' => true]
                     + ($this->tlsAncien() ? ['security_level' => 0, 'ciphers' => 'DEFAULT:@SECLEVEL=0',
                                              'crypto_method' => STREAM_CRYPTO_METHOD_TLSv1_0_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_1_CLIENT
                                                               | STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | (defined('STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT') ? STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT : 0)] : []),
        ]);
        $rep = @file_get_contents($urlIp, false, $ctx);
        $code = 0; $redir = '';
        foreach ($http_response_header ?? [] as $l) {
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', $l, $m)) { $code = (int)$m[1]; $redir = ''; }
            elseif (preg_match('#^Location:\s*(\S+)#i', $l, $m)) $redir = self::urlAbsolue($url, $m[1]);
        }
        return ['code' => $code, 'corps' => $rep === false ? '' : $rep,
                'erreur' => $rep === false ? 'connexion impossible ou délai dépassé' : null, 'ms' => self::ms($t0), 'redirection' => $redir];
    }

    private static function messageHttp(array $r): string
    {
        if ($r['erreur'] !== null) {
            return $r['erreur'] . (self::echecTls($r['erreur']) ? ' — chiffrement refusé : si l\'équipement est ancien, cochez « Équipement ancien » dans la connexion' : '');
        }
        return match (true) {
            $r['code'] === 401 => 'HTTP 401 : authentification refusée (jeton ou mot de passe)',
            $r['code'] === 403 => 'HTTP 403 : accès refusé à ce jeton',
            $r['code'] === 404 => 'HTTP 404 : adresse inconnue de l\'API',
            $r['code'] === 422 => 'HTTP 422 : valeur refusée par l\'API',
            $r['code'] === 503 => 'HTTP 503 : superviseur indisponible (maintenance ?)',
            $r['code'] >= 500  => "HTTP {$r['code']} : erreur du superviseur",
            default            => "HTTP {$r['code']}",
        };
    }

    /** Liste des points de l'API (mode liste), en cache le temps d'une collecte. */
    private function liste(): array
    {
        if ($this->cacheListe !== null) return $this->cacheListe;
        $r = $this->lireUrl($this->url((string)$this->param('url_liste', '/points')));
        if ($r['erreur'] !== null || $r['code'] >= 300) return $this->cacheListe = ['erreur' => self::messageHttp($r)];
        if (($e = self::erreurDansReponse((string)$r['corps'])) !== null) return $this->cacheListe = ['erreur' => "l'équipement répond par une erreur : $e"];
        $d = self::decoderDocument((string)$r['corps'], $this->format());
        if ($d['erreur'] !== null) return $this->cacheListe = ['erreur' => $d['erreur']];
        if ($d['format'] === 'texte') return $this->cacheListe = ['texte' => (string)$d['texte'], 'points' => []];
        $doc = $d['doc'];
        if (!is_array($doc)) return $this->cacheListe = ['erreur' => 'la réponse ne contient pas de liste de points'];
        $t = self::suivreChemin($doc, (string)$this->param('chemin_liste', ''));
        if (!is_array($t)) return $this->cacheListe = ['erreur' => 'tableau des points introuvable dans la réponse'];
        if (!array_is_list($t) && isset($t[(string)$this->param('cle_id', 'id')])) $t = [$t];     // XML : un seul élément
        $cle = (string)$this->param('cle_id', 'id');
        $parId = [];
        foreach ($t as $k => $el) {
            if (!is_array($el)) { if (is_scalar($el)) $parId[(string)$k] = $el; continue; }
            $id = array_key_exists($cle, $el) && is_scalar($el[$cle]) ? (string)$el[$cle] : (string)$k;
            $parId[$id] = $el;
        }
        return $this->cacheListe = ['points' => $parId];
    }

    private function tlsAncien(): bool
    {
        return $this->tlsAncienForce ?? filter_var($this->param('tls_ancien', false), FILTER_VALIDATE_BOOLEAN);
    }

    /** Échec de la poignée de main TLS (protocole ou chiffrement refusé de part ou d'autre) ? */
    private static function echecTls(?string $erreur): bool
    {
        return $erreur !== null && (bool)preg_match('/ssl|tls|handshake|protocol version|unsupported protocol|wrong version|dh key too small|no cipher|sslv3|legacy renegotiation/i', $erreur);
    }

    /** Requête de lecture : GET, ou POST avec le corps réglé ({id} remplacé). */
    private function lireUrl(string $url, string $id = ''): array
    {
        if (strtoupper((string)$this->param('lecture_methode', 'GET')) !== 'POST') return $this->http('GET', $url);
        $type = (string)$this->param('lecture_type', 'json');
        $corps = (string)$this->param('lecture_corps', '');
        $val = $type === 'json' ? substr((string)json_encode($id, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 1, -1) : ($type === 'form' ? rawurlencode($id) : $id);
        $corps = str_replace('{id}', $val, $corps);
        if (str_contains($corps, '{ids}')) {
            $ids = array_values(array_unique(array_filter($this->idsDemandes, fn($x) => $x !== '')));
            if (!$ids) foreach (ConnectModeles::points((string)$this->param('modele', '')) as $p) $ids[] = (string)($p['adresse']['id'] ?? '');
            $corps = str_replace('{ids}', $type === 'json' || str_starts_with(ltrim($corps), '{') ? (string)json_encode($ids, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : implode(',', $ids), $corps);
        }
        $avant = $this->typeCorps;
        $this->typeCorps = ['json' => 'application/json', 'form' => 'application/x-www-form-urlencoded', 'texte' => 'text/plain'][$type] ?? 'application/json';
        try { return $this->http('POST', $url, $corps); } finally { $this->typeCorps = $avant; }
    }

    private function format(): string
    {
        $f = (string)$this->param('format', 'auto');
        return in_array($f, ['auto', 'json', 'xml', 'texte'], true) ? $f : 'auto';
    }

    /** Valeur d'un point lue dans le texte d'une page : libellé (id) ou expression (chemin). */
    private function versValeurTexte(string $texte, array $adresse, bool $parLibelle): array
    {
        $ch = trim((string)($adresse['chemin'] ?? ''));
        $cle = $ch !== '' ? $ch : ($parLibelle ? (string)($adresse['id'] ?? '') : '');
        $brut = self::valeurDansTexte($texte, $cle);
        if ($brut === null) return self::enDefaut($cle !== '' ? "« " . mb_substr($cle, 0, 60) . " » introuvable dans la page" : 'aucun nombre dans la page');
        $v = self::nombre($brut);
        return self::valeurLue($v, $v === null ? $brut : null, 'bonne', null);
    }

    private function versValeur($el, array $adresse): array
    {
        $chemin = trim((string)($adresse['chemin'] ?? '')) ?: (string)$this->param('cle_valeur', 'valeur');
        $brut = is_array($el) ? self::sommeSiListe(self::suivreChemin($el, $chemin)) : $el;
        if ($brut === null && is_array($el) && trim((string)($adresse['chemin'] ?? '')) === '' && isset($el['#text'])) $brut = $el['#text'];
        if (is_array($brut) && isset($brut['#text']) && is_scalar($brut['#text'])) $brut = $brut['#text'];   // élément XML avec attributs
        if (is_bool($brut)) $brut = $brut ? 1 : 0;
        $v = self::nombre(is_scalar($brut) ? $brut : null);
        $txt = ($v === null && is_scalar($brut)) ? (string)$brut : null;
        $qualite = 'bonne';
        $cq = (string)$this->param('cle_qualite', 'qualite');
        if (is_array($el) && $cq !== '' && array_key_exists($cq, $el)) {
            $q = strtolower((string)$el[$cq]);
            if (!in_array($q, ['bonne', 'good', 'ok', 'valid', 'valide', '1', 'true', ''], true)) $qualite = 'mauvaise';
        }
        if ($v === null && $txt === null) $qualite = 'mauvaise';
        $horo = null;
        $ch = (string)$this->param('cle_horodatage', 'horodatage');
        if (is_array($el) && $ch !== '' && isset($el[$ch]) && is_string($el[$ch]) && ($t = strtotime($el[$ch])) !== false) {
            $horo = date('Y-m-d H:i:s', $t);
        }
        $r = self::valeurLue($v, $txt, $qualite, $horo);
        if ($qualite === 'mauvaise') $r['erreur'] = 'qualité signalée mauvaise par le superviseur';
        return $r;
    }

    public function lire(array $points): array
    {
        $out = [];
        $mode = (string)$this->param('mode', 'liste');
        if ($mode === 'liste') {
            $ids = array_map(fn($p) => (string)((is_array($p['Adresse'] ?? null) ? $p['Adresse'] : [])['id'] ?? ''), $points);
            if (array_diff($ids, $this->idsDemandes)) { $this->idsDemandes = array_values(array_unique(array_merge($this->idsDemandes, $ids))); $this->cacheListe = null; }
            $l = $this->liste();
            foreach ($points as $p) {
                $a = is_array($p['Adresse'] ?? null) ? $p['Adresse'] : [];
                if (isset($l['erreur'])) { $out[(int)$p['Id']] = self::enDefaut($l['erreur']); continue; }
                if (isset($l['texte'])) { $out[(int)$p['Id']] = $this->versValeurTexte($l['texte'], $a, true); continue; }
                $id = (string)($a['id'] ?? '');
                $out[(int)$p['Id']] = array_key_exists($id, $l['points'])
                    ? $this->versValeur($l['points'][$id], $a)
                    : self::enDefaut("point « $id » absent de la liste de l'API");
            }
            return $out;
        }
        $gabarit = (string)$this->param('url_point', '/points/{id}');
        $deja = [];                                   // même adresse pour plusieurs points : une seule requête
        foreach ($points as $p) {
            $a = is_array($p['Adresse'] ?? null) ? $p['Adresse'] : [];
            $u = $this->url(str_replace('{id}', rawurlencode((string)($a['id'] ?? '')), $gabarit));
            $cleReq = $u . "\n" . (string)($a['id'] ?? '');
            $r = $deja[str_contains((string)$this->param('lecture_corps', ''), '{id}') ? $cleReq : $u] ??= $this->lireUrl($u, (string)($a['id'] ?? ''));
            if ($r['erreur'] !== null || $r['code'] >= 300) { $out[(int)$p['Id']] = self::enDefaut(self::messageHttp($r)); continue; }
            $d = self::decoderDocument((string)$r['corps'], $this->format());
            $out[(int)$p['Id']] = $d['erreur'] !== null ? self::enDefaut($d['erreur'])
                : ($d['format'] === 'texte' ? $this->versValeurTexte((string)$d['texte'], $a, !str_contains($gabarit, '{id}')) : $this->versValeur($d['doc'], $a));
        }
        return $out;
    }

    /**
     * Alarmes actives du superviseur, normalisées :
     * [['code','message','gravite','equipement'], …] ou null si non configuré / illisible.
     */
    public function alarmes(): ?array
    {
        $chemin = trim((string)$this->param('url_alarmes', ''));
        if ($chemin === '') return null;
        $r = $this->http('GET', $this->url($chemin));
        if ($r['erreur'] !== null || $r['code'] >= 300) return null;
        $doc = json_decode($r['corps'], true);
        if (!is_array($doc)) return null;
        $out = [];
        foreach ($doc as $a) {
            if (!is_array($a)) continue;
            $out[] = [
                'code' => mb_substr((string)($a['code'] ?? $a['id'] ?? ''), 0, 80),
                'message' => mb_substr((string)($a['message'] ?? $a['libelle'] ?? $a['description'] ?? 'Alarme'), 0, 300),
                'gravite' => (string)($a['gravite'] ?? $a['severity'] ?? 'mineure'),
                'equipement' => mb_substr((string)($a['equipement'] ?? $a['equipment'] ?? ''), 0, 80),
            ];
        }
        return $out;
    }

    public function ecrire(array $point, $valeur): array
    {
        $a = is_array($point['Adresse'] ?? null) ? $point['Adresse'] : [];
        $v = self::nombre($valeur);
        if ($v === null) return ['ok' => false, 'message' => 'Valeur non numérique.'];
        $coef = (float)($point['Coefficient'] ?? 1) ?: 1.0;
        $brut = ($v - (float)($point['Decalage'] ?? 0)) / $coef;
        $txt = rtrim(rtrim(number_format($brut, 6, '.', ''), '0'), '.');
        $corps = str_replace('{valeur}', $txt, (string)$this->param('ecriture_corps', '{"valeur": {valeur}}'));
        $corps = str_replace('{id}', addslashes((string)($a['id'] ?? '')), $corps);
        if (json_decode($corps) === null) return ['ok' => false, 'message' => 'Le corps d\'écriture n\'est pas du JSON valide.'];
        $m = strtoupper((string)$this->param('ecriture_methode', 'PUT'));
        if (!in_array($m, ['PUT', 'POST', 'PATCH'], true)) $m = 'PUT';
        $url = $this->url(str_replace('{id}', rawurlencode((string)($a['id'] ?? '')), (string)$this->param('url_point', '/points/{id}')));
        $r = $this->http($m, $url, $corps, true, false);
        if ($r['erreur'] !== null || $r['code'] >= 300) {
            $detail = '';
            $doc = json_decode($r['corps'], true);
            if (is_array($doc)) $detail = (string)($doc['erreur'] ?? $doc['error'] ?? $doc['message'] ?? '');
            return ['ok' => false, 'message' => 'Écriture refusée : ' . self::messageHttp($r) . ($detail !== '' ? " — $detail" : '')];
        }
        return ['ok' => true, 'message' => "Valeur écrite (HTTP {$r['code']})."];
    }

    public function tester(array $points = []): array
    {
        $this->sansReessai = true;
        $etapes = [];
        $base = $this->base();
        $u = parse_url($base);
        if (!$u || empty($u['host'])) return [self::etape('reseau', false, 'Adresse de l\'API non renseignée ou invalide.')];
        $port = (int)($u['port'] ?? (strtolower($u['scheme'] ?? '') === 'https' ? 443 : 80));
        [$f, $etape] = $this->ouvrirTcp($u['host'], $port);
        $etapes[] = $etape;
        if (!$f) return $etapes;
        fclose($f);
        $urlListe = $this->url((string)$this->param('url_liste', '/points'));
        if ((string)$this->param('auth', 'aucune') !== 'aucune') {
            $sans = $this->http('GET', $urlListe, null, false, false);
            if ($sans['code'] === 401 || $sans['code'] === 403) {
                $etapes[] = self::etape('protocole', true, "L'API répond et exige bien une authentification (HTTP {$sans['code']} sans jeton).", $sans['ms']);
            }
        }
        $this->cacheListe = null;
        if (strtolower((string)($u['scheme'] ?? '')) === 'https' && !$this->tlsAncien()) {
            $r0 = $this->http('GET', $base . '/', null, false, false);
            if (self::echecTls($r0['erreur'])) {
                $this->tlsAncienForce = true;
                $r1 = $this->http('GET', $base . '/', null, false, false);
                $this->tlsAncienForce = null;
                $etapes[] = self::etape('protocole', false, $r1['erreur'] === null
                    ? 'L\'équipement n\'accepte qu\'un chiffrement ancien (TLS 1.0/1.1 ou algorithmes retirés) : c\'est pour cela que seul un navigateur réglé par la DSI (Edge) l\'ouvre. '
                      . 'Cochez « Équipement ancien » dans la connexion : Larka s\'y connecte alors (essai réussi, HTTP ' . $r1['code'] . ').'
                    : 'Connexion HTTPS refusée (' . $r0['erreur'] . '), même avec les anciens chiffrements. Essayez http:// si l\'équipement le permet.', $r0['ms']);
                return $etapes;
            }
        }
        if ((string)$this->param('mode', 'liste') === 'liste') {
            $r = $this->http('GET', $urlListe);
            if ($r['erreur'] !== null || $r['code'] >= 300) {
                $etapes[] = self::etape(in_array($r['code'], [401, 403], true) ? 'droits' : 'protocole', false, self::messageHttp($r) . '.', $r['ms']);
                return $etapes;
            }
            $l = $this->liste();
            if (isset($l['erreur'])) { $etapes[] = self::etape('protocole', false, ucfirst($l['erreur']) . '.', $r['ms']); return $etapes; }
            $etapes[] = self::etape('droits', true, isset($l['texte'])
                ? 'Accès accordé : page lue (' . count(self::pairesTexte($l['texte'])) . ' valeur(s) avec libellé repérées).'
                : 'Accès accordé : ' . count($l['points']) . ' point(s) publiés par l\'API.', $r['ms']);
        }
        if ($points) {
            $res = $this->lire($points);
            $ok = count(array_filter($res, fn($x) => $x['valeur'] !== null || ($x['texte'] ?? null) !== null));
            $ko = count($res) - $ok;
            $det = [];
            foreach ($points as $p) {
                $x = $res[(int)$p['Id']] ?? null;
                if ($x && $x['valeur'] === null && ($x['texte'] ?? null) === null) $det[] = "« {$p['Nom']} » : " . ($x['erreur'] ?? 'illisible');
            }
            $etapes[] = self::etape('points', $ko === 0, "$ok point(s) lu(s)" . ($ko ? ", $ko en échec — " . implode(' ; ', array_slice($det, 0, 3)) : '.'));
        }
        return $etapes;
    }

    public function decouvrir(): array
    {
        $cleModele = (string)$this->param('modele', '');
        if (($props = ConnectModeles::points($cleModele)) && ConnectModeles::modele($cleModele)['protocole'] === 'rest') {
            $pts = [];
            foreach ($props as $i => $p) $pts[] = ['Id' => $i + 1, 'Nom' => $p['nom'], 'Adresse' => $p['adresse']];
            $lu = $this->lire($pts);
            foreach ($props as $i => &$p) {
                $x = $lu[$i + 1] ?? null;
                $p['valeur'] = $x['valeur'] ?? ($x['texte'] ?? null);
                if ($x && $x['valeur'] === null) $p['erreur'] = (string)($x['erreur'] ?? 'illisible');
            }
            unset($p);
            return $props;
        }
        $this->cacheListe = null;
        $l = $this->liste();
        if (isset($l['erreur'])) return [];
        if (isset($l['texte'])) {
            $props = [];
            foreach (self::pairesTexte($l['texte']) as [$lib, $val, $un]) {
                $props[] = ['nom' => $lib, 'code' => mb_substr($lib, 0, 100), 'adresse' => ['id' => mb_substr($lib, 0, 100)],
                            'unite' => $un, 'nature' => preg_match('/d[ée]faut|alarm|fault/iu', $lib) ? 'alarme' : 'mesure',
                            'valeur' => self::nombre($val) ?? $val, 'ecriture' => false];
            }
            return $props;
        }
        $cn = (string)$this->param('cle_nom', 'nom'); $cu = (string)$this->param('cle_unite', 'unite');
        $props = [];
        foreach ($l['points'] as $id => $el) {
            $v = $this->versValeur($el, []);
            $nom = (string)($el[$cn] ?? $id);
            $ecr = !empty($el['ecriture']) || !empty($el['writable']);
            $nature = $ecr ? 'consigne' : (preg_match('/d[ée]faut|alarm|fault/iu', $nom . $id) ? 'alarme'
                    : (preg_match('/heure|d[ée]marrage|index|compteur/iu', $nom . $id) ? 'compteur'
                    : (is_bool($el[(string)$this->param('cle_valeur', 'valeur')] ?? null) ? 'etat' : 'mesure')));
            $props[] = ['nom' => $nom, 'code' => (string)$id, 'adresse' => ['id' => (string)$id],
                        'unite' => (string)($el[$cu] ?? ''), 'nature' => $nature, 'valeur' => $v['valeur'] ?? $v['texte'],
                        'ecriture' => $ecr];
        }
        return $props;
    }
}

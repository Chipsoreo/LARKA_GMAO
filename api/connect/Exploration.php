<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka Connect — exploration d'un appareil : ce qu'il expose, tous protocoles.
 *
 * Partagé par le PC releveur (appareils hors réseau, sur leur hotspot) et par le
 * serveur (appareils du réseau, bouton « Explorer l'appareil ») : ports ouverts,
 * pages web et ce que leurs scripts interrogent (identifié si l'appareil le
 * demande), registres Modbus, automate BACnet et ses points, identité SNMP et
 * points d'un modèle reconnu. Lecture seule : rien n'est écrit dans l'appareil,
 * et aucune adresse qui ressemble à une action (reset, set…) n'est appelée.
 *
 * Le rapport produit (une entrée par adresse) est analysé par ConnectReconnaissance.
 */

declare(strict_types=1);

const R_EXPLO_PORTS = [80 => 'HTTP', 443 => 'HTTPS', 8080 => 'HTTP', 8000 => 'HTTP', 502 => 'Modbus TCP', 1883 => 'MQTT', 47808 => 'BACnet/IP (UDP)'];

const R_RAISON_BLOQUE = 'bloqué sur ce PC (accès refusé : pare-feu de Windows ou antivirus)';

/**
 * Un port répond-il ? [oui/non, raison lisible]. Délai long (appareils lents sur
 * leur Wi-Fi) ; la raison distingue « fermé », « pas de réponse » et « bloqué ici ».
 */
function r_sonder_port(string $ip, int $port): array
{
    $f = @stream_socket_client("tcp://$ip:$port", $no, $msg, 4.0);
    if ($f) { fclose($f); return [true, '']; }
    $m = mb_strtolower((string)$msg);
    if ($no === 10013 || $no === 13 || str_contains($m, 'permission') || str_contains($m, 'autorisations d\'accès') || str_contains($m, 'access permissions')) return [false, R_RAISON_BLOQUE];
    if ($no === 10061 || $no === 111 || str_contains($m, 'refused') || str_contains($m, 'refus')) return [false, 'fermé (l\'appareil refuse)'];
    if ($no === 10060 || $no === 110 || $no === 0 || str_contains($m, 'timed out') || str_contains($m, 'délai')) return [false, 'pas de réponse (filtré, ou appareil lent)'];
    return [false, trim("erreur $no : $msg")];
}


/** GET HTTP(S) borné : [code, type, corps]. Certificat non vérifié : on lit un appareil local, sans rien lui envoyer. */
/**
 * Identifiants web de l'exploration (connexion REST « Basic » : utilisateur / mot
 * de passe de Larka). Utilisés seulement quand l'appareil répond 401, en Basic ou
 * en Digest selon ce qu'il demande (pages web d'automates : Swegon GOLD…).
 */
$GLOBALS['R_EXPLO_AUTH'] = null;

function r_http_get(string $url, int $max = 400000, string $hote = '', bool $avecAuth = true): array
{
    $base = "User-Agent: Larka-releveur/" . (defined('R_VERSION') ? R_VERSION : 'serveur') . "\r\nAccept: */*\r\n" . ($hote !== '' ? "Host: $hote\r\n" : '');
    $appel = function (string $extra) use ($url, $max, $base): array {
        $ctx = stream_context_create([
            'http' => ['method' => 'GET', 'timeout' => 6, 'ignore_errors' => true, 'follow_location' => 0, 'max_redirects' => 0, 'header' => $base . $extra],
            // Lecture d'un appareil local, rien de secret envoyé : les cartes anciennes (TLS 1.0, chiffrements retirés) sont acceptées.
            'ssl'  => ['verify_peer' => false, 'verify_peer_name' => false, 'security_level' => 0, 'ciphers' => 'DEFAULT:@SECLEVEL=0',
                       'crypto_method' => STREAM_CRYPTO_METHOD_TLSv1_0_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_1_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT
                                        | (defined('STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT') ? STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT : 0)],
        ]);
        $corps = @file_get_contents($url, false, $ctx, 0, $max);
        $code = 0; $type = ''; $defi = '';
        foreach ($http_response_header ?? [] as $h) {
            if (preg_match('#^HTTP/\S+\s+(\d{3})#', $h, $m)) $code = (int)$m[1];
            if (stripos($h, 'content-type:') === 0) $type = trim(substr($h, 13));
            if (stripos($h, 'location:') === 0) $type .= ' → ' . trim(substr($h, 9));
            if (stripos($h, 'www-authenticate:') === 0) $defi = trim(substr($h, 17));
        }
        return [$code, $type, $corps === false ? '' : $corps, $defi];
    };
    [$code, $type, $corps, $defi] = $appel('');
    $auth = $GLOBALS['R_EXPLO_AUTH'] ?? null;
    if ($code === 401 && $defi !== '') $GLOBALS['R_EXPLO_DEFI'] = $defi;
    if ($code === 401 && $avecAuth && is_array($auth)) {
        [$u, $mdp] = $auth;
        if (stripos($defi, 'digest') === 0) {
            preg_match_all('/(\w+)=(?:"([^"]*)"|([^,\s]*))/', substr($defi, 6), $mm, PREG_SET_ORDER);
            $d = [];
            foreach ($mm as $x) $d[strtolower($x[1])] = $x[2] !== '' ? $x[2] : ($x[3] ?? '');
            $chemin = (string)(parse_url($url, PHP_URL_PATH) ?: '/') . (parse_url($url, PHP_URL_QUERY) ? '?' . parse_url($url, PHP_URL_QUERY) : '');
            $ha1 = md5("$u:" . ($d['realm'] ?? '') . ":$mdp");
            $ha2 = md5("GET:$chemin");
            $cnonce = bin2hex(random_bytes(8)); $nc = '00000001';
            $qop = isset($d['qop']) && in_array('auth', array_map('trim', explode(',', $d['qop'])), true) ? 'auth' : '';
            $rep = $qop ? md5("$ha1:{$d['nonce']}:$nc:$cnonce:$qop:$ha2") : md5("$ha1:" . ($d['nonce'] ?? '') . ":$ha2");
            $h = 'Authorization: Digest username="' . $u . '", realm="' . ($d['realm'] ?? '') . '", nonce="' . ($d['nonce'] ?? '') . '", uri="' . $chemin . '", response="' . $rep . '"'
               . (isset($d['opaque']) ? ', opaque="' . $d['opaque'] . '"' : '') . ($qop ? ", qop=$qop, nc=$nc, cnonce=\"$cnonce\"" : '') . "\r\n";
        } else {
            $h = 'Authorization: Basic ' . base64_encode("$u:$mdp") . "\r\n";
        }
        [$code, $type, $corps] = $appel($h);
        $type .= ' [identifié]';
    }
    return [$code, $type, $corps];
}

/** Lecture Modbus TCP brute (03/04) : liste de mots, ou message d'erreur. */
function r_modbus_lire($sock, int &$tid, int $unite, int $fc, int $debut, int $nb)
{
    $tid = ($tid + 1) & 0xFFFF;
    $req = pack('nnnCCnn', $tid, 0, 6, $unite, $fc, $debut, $nb);
    if (@fwrite($sock, $req) === false) return 'écriture impossible';
    $tete = @fread($sock, 7);
    if (!is_string($tete) || strlen($tete) < 7) return 'pas de réponse';
    $h = unpack('ntid/nproto/nlong/Cunite', $tete);
    $reste = '';
    while (strlen($reste) < $h['long'] - 1) {
        $b = @fread($sock, $h['long'] - 1 - strlen($reste));
        if (!is_string($b) || $b === '') return 'réponse tronquée';
        $reste .= $b;
    }
    $f = ord($reste[0]);
    if ($f & 0x80) {
        $code = ord($reste[1] ?? "\0");
        return "exception $code" . ([1 => ' (fonction non gérée)', 2 => ' (adresse illégale)', 3 => ' (valeur illégale)', 4 => ' (erreur de l\'appareil)'][$code] ?? '');
    }
    $data = substr($reste, 2);
    return array_values(unpack('n*', $data) ?: []);
}


/** Adresses qui ressemblent à une action : jamais appelées par l'exploration. */
const R_EXPLO_ACTIONS = '#(?:generate|modify|change|reset|reboot|restart|factory|delete|remove|erase|clear|format|update|upgrade|firmware|write|set[A-Z_/]|/set\b|save|apply|commit|login|logout|password|passwd|pwd|code|token|key|license|licence|command|cmd|exec|action|start|stop)#i';

/** « /a/b/../c » → « /a/c » (liens relatifs des pages). */
function r_chemin_normal(string $p): string
{
    $out = [];
    foreach (explode('/', $p) as $s) {
        if ($s === '' || $s === '.') continue;
        if ($s === '..') { array_pop($out); continue; }
        $out[] = $s;
    }
    return '/' . implode('/', $out);
}

function r_explorer_web(string $base, string $hoteNom, callable $note, array &$docs = [], array $connus = []): void
{
    [$code, $type, $html] = r_http_get("$base/", 400000, $hoteNom);
    $titre = preg_match('#<title[^>]*>(.*?)</title>#is', $html, $m) ? trim(html_entity_decode(strip_tags($m[1]))) : '';
    $note("  $base/ → HTTP $code" . ($type ? " ($type)" : '') . ($titre !== '' ? " — « $titre »" : '') . ' — ' . strlen($html) . ' octets');
    if ($code === 0) return;
    // Pages et scripts de l'appareil, de proche en proche : les mesures s'affichent
    // souvent sur une autre page que l'accueil (« visualisation.html »), avec son
    // propre script. Bibliothèques connues ignorées (jquery, bootstrap…).
    $textes = ['/' => $html];
    $typesPages = ['/' => $type];
    $GLOBALS['R_EXPLO_TITRE'] = $titre;
    $file = ['/' => $html];
    $vus = ['/' => true];
    while ($file && count($vus) < 40) {
        $page = array_key_first($file); $contenu = array_shift($file);
        if (!preg_match_all('#(?:src|href)\s*=\s*["\']([^"\'\#?]+)(?:\?[^"\']*)?["\']#i', $contenu, $m)) continue;
        foreach (array_unique($m[1]) as $l) {
            if (preg_match('#^(?:[a-z]+:)?//#i', $l) || !preg_match('/\.(?:js|s?html?|php|cgi|asp|aspx|xml|json|txt)$/i', $l)) continue;
            if (preg_match('#(?:jquery|bootstrap|i18next|moment|chart|d3|highcharts|plotly)[^/]*\.js$#i', $l)) continue;
            // Chemin relatif résolu à la main : dirname() rend « \ » sous Windows (« \/visualisation.html »).
            $chemin = r_chemin_normal(str_starts_with($l, '/') ? $l : substr($page, 0, strrpos($page, '/') + 1) . $l);
            if (isset($vus[$chemin]) || count($vus) >= 40) continue;
            $vus[$chemin] = true;
            [$c2, $t2, $b2] = r_http_get($base . $chemin, 600000, $hoteNom);
            $note("    $chemin → HTTP $c2" . ($t2 ? " ($t2)" : '') . ' — ' . strlen($b2) . ' octets');
            if ($c2 >= 200 && $c2 < 300) {
                $textes[$chemin] = $b2; $typesPages[$chemin] = $t2;
                if (preg_match('/\.s?html?$|\.php$|\.asp/i', $chemin)) $file[$chemin] = $b2;
            }
        }
    }

    // Comment les pages obtiennent leurs mesures : adresses d'API (même assemblées
    // par le script : « /api/connector/ » + n), WebSocket, EventSource.
    $cands = []; $contextes = []; $appelsCgi = [];
    $motif = '#["\'`](/?(?:[\w\-]+/)*[\w\-]*(?:api|json|cgi|data|donnee|mesure|measure|metering|value|valeur|live|realtime|instant|energ|power|puiss|meter|compteur|status|statut|ajax|get|read|lecture|sensor|channel|depart|circuit|connector|connecteur)[\w\-/.]*(?:\?[\w=&\-]*)?)["\'`]#i';
    foreach ($textes as $origine => $t) {
        if (preg_match_all($motif, $t, $m)) foreach ($m[1] as $p) {
            if (preg_match('/\.(?:js|css|png|jpe?g|gif|svg|ico|woff2?|ttf|map|html?)$/i', $p) || strlen($p) > 120 || !preg_match('#/|\.json|\.cgi#', $p)) continue;
            $p = '/' . ltrim($p, '/');
            $cands[$p] = true;
            if (str_ends_with($p, '/')) { $cands[$p . '1'] = true; $cands[$p . '0'] = true; }   // « /api/x/ » + numéro
        }
        // « "/api/connector/" + i + "/measures" » : reconstitué avec 1 (et 0) à la place de la variable.
        if (preg_match_all('#["\'](/[\w\-/.]*)["\']\s*\+\s*[\w.$\[\]()]+\s*\+\s*["\']([\w\-/.?=&]*)["\']#', $t, $m, PREG_SET_ORDER)) {
            foreach ($m as $x) foreach (['1', '0'] as $num) $cands[$x[1] . $num . $x[2]] = true;
        }
        // Contexte sur une seule ligne : un appel jQuery s'étale souvent sur plusieurs.
        $plat = preg_replace('/\s+/', ' ', $t);
        if (preg_match('/\.js$|\.html?$|^\/$/i', $origine) && preg_match_all('#.{0,60}(?:/api/|WebSocket\s*\(|wss?://|EventSource\s*\(|socket\.io).{0,140}#', $plat, $m)) {
            foreach ($m[0] as $x) {
                $x = trim(preg_replace('/\s+/', ' ', $x));
                if (count($contextes) < 40 && !in_array($x, $contextes, true)) $contextes[] = "[$origine] $x";
            }
        }
        // Pages CGI (automates, CTA) : elles se lisent souvent en POST, avec un corps que seul le
        // script connaît. Chaque appel est cité avec ce qui l'entoure, pour reconstituer la requête.
        if (preg_match('/\.js$|\.html?$/i', $origine) && preg_match_all('#.{0,160}[\w/\-]+\.cgi\b.{0,320}#', $plat, $m)) {
            foreach ($m[0] as $x) {
                $x = trim(preg_replace('/\s+/', ' ', $x));
                if (count($appelsCgi) < 80 && !in_array($x, $appelsCgi, true)) $appelsCgi[] = "[$origine] $x";
            }
        }
    }
    if ($contextes) {
        $note('  Appels repérés dans les scripts (pour reconstituer les adresses) :');
        foreach ($contextes as $x) $note("    $x");
    }
    if ($appelsCgi) {
        $note('  Appels de pages CGI dans les scripts (' . count($appelsCgi) . ') — de quoi reconstituer les requêtes de lecture :');
        foreach ($appelsCgi as $x) $note("    $x");
    }
    // Pages et scripts de l'appareil gardés à côté du rapport : s'il faut aller plus loin, il suffit de les envoyer.
    $dossier = $GLOBALS['R_EXPLO_DOSSIER'] ?? null;
    if (is_string($dossier) && $dossier !== '' && count($textes) > 1) {
        @mkdir($dossier, 0700, true);
        $total = 0; $n = 0;
        foreach ($textes as $chemin => $t) {
            if ($total + strlen($t) > 3000000) break;
            $nom = trim(preg_replace('/[^A-Za-z0-9._-]+/', '_', ltrim($chemin, '/')), '_') ?: 'index.html';
            if (@file_put_contents("$dossier/$nom", $t) !== false) { $total += strlen($t); $n++; }
        }
        if ($n) $note("  $n page(s) et script(s) de l'appareil enregistrés dans « " . basename($dossier) . " » (dossier du collecteur) : à envoyer avec ce rapport si les valeurs ne sont pas trouvées.");
    }
    foreach ($connus as $g) $cands[$g] = true;                              // adresses déjà réglées dans Larka
    foreach (['/api', '/api/data', '/api/values', '/api/measures', '/data.json', '/values.json', '/status.json', '/api/status'] as $g) $cands[$g] ??= true;
    // Lecture seule, vraiment : une adresse qui ressemble à une action (générer un
    // code, changer un mot de passe, redémarrer…) n'est PAS appelée, même en GET —
    // certains appareils agissent sur un simple GET. Elle est seulement citée.
    $actions = array_values(array_filter(array_keys($cands), fn($p) => (bool)preg_match(R_EXPLO_ACTIONS, $p)));
    foreach ($actions as $p) unset($cands[$p]);
    if ($actions) $note('  Non appelées (ressemblent à des actions) : ' . implode(', ', $actions));
    $note('  Adresses essayées en GET (' . count($cands) . ') :');
    $n = 0; $pareil = 0; $absentes = 0;
    foreach (array_keys($cands) as $p) {
        if (++$n > 60) { $note('    … (liste tronquée)'); break; }
        [$c3, $t3, $b3] = r_http_get($base . $p, 400000, $hoteNom);
        if ($c3 === 404 || $c3 === 0 || $c3 >= 500) { $absentes++; continue; }
        if ($b3 === $html) { $pareil++; continue; }                          // l'appareil renvoie sa page d'accueil pour tout
        $extrait = trim(preg_replace('/\s+/', ' ', mb_substr($b3, 0, 700)));
        $dec = ConnectPiloteBase::decoderDocument($b3);
        $lisible = $dec['format'] !== 'texte' && is_array($dec['doc']) && ConnectPiloteBase::erreurDansReponse($b3) === null;
        if ($lisible && $c3 >= 200 && $c3 < 300 && count($docs) < 12) $docs[] = ['url' => $base . $p, 'code' => $c3, 'type' => $t3, 'corps' => $b3];
        $note("    $p → HTTP $c3" . ($t3 ? " ($t3)" : '') . ($lisible ? ' — ' . strtoupper($dec['format']) : '') . ($extrait !== '' ? "\n        $extrait" : ''));
    }
    if ($pareil) $note("    ($pareil autre(s) adresse(s) renvoient simplement la page d'accueil)");
    // Fichiers XML/JSON liés par les pages, et pages qui affichent elles-mêmes leurs valeurs
    // (« Soufflage 19,8 °C ») : de quoi proposer des points même sans API.
    foreach ($textes as $chemin => $t) {
        if (count($docs) >= 12) break;
        $dec = ConnectPiloteBase::decoderDocument($t);
        if ($dec['format'] !== 'texte') {
            if (is_array($dec['doc']) && !preg_match('/\.js$/i', $chemin) && !in_array($base . $chemin, array_column($docs, 'url'), true)) {
                $docs[] = ['url' => $base . $chemin, 'code' => 200, 'type' => (string)($typesPages[$chemin] ?? ''), 'corps' => $t];
                $note("  $chemin : données " . strtoupper($dec['format']) . ' lisibles');
            }
            continue;
        }
        if (preg_match('/\.js$/i', $chemin)) continue;
        $paires = ConnectPiloteBase::pairesTexte((string)$dec['texte']);
        if (count($paires) < 2) continue;
        $docs[] = ['url' => $base . $chemin, 'code' => 200, 'type' => (string)($typesPages[$chemin] ?? ''), 'corps' => $t];
        $note("  $chemin : " . count($paires) . ' valeur(s) affichée(s) dans la page, ex. '
            . implode(' ; ', array_map(fn($x) => "{$x[0]} = {$x[1]}" . ($x[2] !== '' ? " {$x[2]}" : ''), array_slice($paires, 0, 4))));
    }
    if ($absentes) $note("    ($absentes adresse(s) sans réponse utile : 404 ou erreur du serveur)");
}

/**
 * SNMP (UDP 161) : onduleurs, PDU, climatisation de salle. Identité de l'équipement (sysDescr,
 * sysObjectID, sysName), puis les OID du modèle reconnu. Communautés essayées : celle de la
 * connexion, puis « public » ; v2c puis v1. Lecture seule (GET), jamais d'écriture.
 */
function r_explorer_snmp(string $ip, array $c, callable $note, ?array &$res = null): void
{
    $res = null;
    $propre = (string)(($c['secrets'] ?? [])['communaute'] ?? '');
    $essais = [];
    foreach (array_values(array_unique(array_filter([$propre, 'public']))) as $com) foreach (['v2c', 'v1'] as $ver) $essais[] = [$com, $ver];
    foreach ($essais as [$com, $ver]) {
        $port = ($c['protocole'] ?? '') === 'snmp' && (int)($c['port'] ?? 0) > 0 ? (int)$c['port'] : 161;
        $d = ConnectPilotes::creer(['Id' => 0, 'Nom' => 'exploration', 'Protocole' => 'snmp', 'Hote' => $ip, 'Port' => $port, '_tenant' => '',
                                    'params' => ['version' => $ver, 'modele' => 'auto', 'delai_secondes' => 1], 'secret' => ['communaute' => $com]]);
        if (!$d instanceof ConnectPiloteSnmp) return;
        try {
            [$v, $err] = $d->get(['1.3.6.1.2.1.1.1.0', '1.3.6.1.2.1.1.2.0', '1.3.6.1.2.1.1.5.0']);
            if ($err !== null) continue;
            $descr = (string)($v['1.3.6.1.2.1.1.1.0']['valeur'] ?? '');
            $oid = (string)($v['1.3.6.1.2.1.1.2.0']['valeur'] ?? '');
            $nom = (string)($v['1.3.6.1.2.1.1.5.0']['valeur'] ?? '');
            $qui = $com === $propre ? 'communauté de la connexion' : 'communauté « public »';
            $note("  SNMP $ver ($qui) : « $nom » — " . mb_substr(preg_replace('/\s+/', ' ', $descr), 0, 120) . ($oid !== '' ? " [$oid]" : ''));
            $modele = $d->choisirModele($v);
            $valeurs = [];
            if ($modele !== null) {
                $oids = array_map(fn($p) => (string)$p['adresse']['oid'], ConnectModeles::points($modele));
                [$lu] = $d->get($oids);
                foreach ($lu as $o => $x) if (!isset($x['absent'])) $valeurs[$o] = $x['valeur'];
                $note('    modèle reconnu : ' . ConnectModeles::modele($modele)['libelle'] . ' — ' . count($valeurs) . ' valeur(s) lue(s)');
            } else {
                $note('    aucun modèle connu : saisissez les OID de la documentation de l\'équipement.');
            }
            $res = ['version' => $ver, 'nom' => $nom, 'descr' => $descr, 'oid' => $oid, 'modele' => (string)$modele, 'valeurs' => $valeurs,
                    'communaute' => $com === $propre ? 'connexion' : 'public'];
            return;
        } finally {
            $d->fermer();
        }
    }
    $note('  SNMP (UDP 161) : pas de réponse' . ($propre === '' ? ' avec la communauté « public »' : ' (communauté de la connexion, puis « public »)'));
}

/**
 * BACnet/IP : qui est l'automate (n°, nom, fabricant, modèle) et la liste de ses points
 * (nom, unité, valeur), lue en lui avec le pilote de Larka. Lecture seule (ReadProperty).
 */
function r_explorer_bacnet(string $ip, int $port, string $instance, callable $note, ?array &$res = null): void
{
    if (!class_exists('ConnectPiloteBacnet')) return;
    $p = new ConnectPiloteBacnet(['Id' => 0, 'Nom' => 'détection', 'Protocole' => 'bacnet', 'Hote' => $ip, 'Port' => $port,
                                  'Identifiant' => ctype_digit($instance) ? $instance : '', 'params' => ['delai_secondes' => 1.5], 'secret' => []]);
    try {
        $id = $p->identite();
        if ($id['numero'] === null) { $note("  BACnet/IP (UDP $port) : pas de réponse"); return; }
        $note("  BACnet/IP (UDP $port) : automate n° {$id['numero']}" . ($id['nom'] !== '' ? " « {$id['nom']} »" : '')
              . (trim($id['fabricant'] . ' ' . $id['modele']) !== '' ? ' — ' . trim($id['fabricant'] . ' ' . $id['modele']) : '')
              . ($id['emplacement'] !== '' ? " — {$id['emplacement']}" : ''));
        $t0 = microtime(true);
        $objets = $p->decouvrir();
        $note('    ' . count($objets) . ' point(s) lu(s) en ' . round(microtime(true) - $t0) . ' s');
        foreach (array_slice($objets, 0, 400) as $o) {
            $v = $o['valeur'];
            $note('    ' . str_pad((string)$o['code'], 24) . ' ' . $o['nom'] . ' = ' . (is_float($v) ? round($v, 3) : (is_scalar($v) ? (string)$v : '—'))
                  . ($o['unite'] !== '' ? ' ' . $o['unite'] : ''));
        }
        $res = ['port' => $port, 'instance' => (int)$id['numero'], 'nom' => (string)$id['nom'], 'fabricant' => (string)$id['fabricant'],
                'modele' => (string)$id['modele'], 'emplacement' => (string)$id['emplacement'], 'objets' => $objets];
    } catch (Throwable $e) {
        $note("  BACnet/IP (UDP $port) : " . $e->getMessage());
    } finally {
        try { $p->fermer(); } catch (Throwable $e) {}
    }
}

function r_explorer_modbus(string $ip, int $unite, callable $note, ?array &$res = null): void
{
    $unites = array_values(array_unique([$unite, 1, 255, 0]));
    $note('  Modbus TCP : lecture des registres 0 à 1999 (03 et 04), unit id ' . implode(', puis ', $unites) . ' si besoin');
    $sock = @stream_socket_client("tcp://$ip:502", $en, $es, 3);
    if (!$sock) { $note('    connexion refusée'); return; }
    stream_set_timeout($sock, 3);
    $tid = 0;
    foreach ([3 => 'de maintien (03)', 4 => 'd\'entrée (04)'] as $fc => $nomFc) {
        $mots = []; $erreurs = []; $uOk = null;
        foreach ($unites as $u) {
            $r = r_modbus_lire($sock, $tid, $u, $fc, 0, 10);
            if (is_array($r)) { $uOk = $u; break; }
            $erreurs[] = "unit $u : $r";
            if ($r === 'pas de réponse' || $r === 'réponse tronquée') { @fclose($sock); $sock = @stream_socket_client("tcp://$ip:502", $en, $es, 3); if (!$sock) return; stream_set_timeout($sock, 3); }
        }
        if ($uOk === null) { $note("    registres $nomFc : " . implode(' ; ', $erreurs)); continue; }
        for ($d = 0; $d < 2000; $d += 100) {
            $r = r_modbus_lire($sock, $tid, $uOk, $fc, $d, 100);
            if (is_array($r)) { foreach ($r as $i => $v) $mots[$d + $i] = $v; continue; }
            if ($r === 'pas de réponse' || $r === 'réponse tronquée') break;
            // Bloc refusé (trou dans la table) : par 10, pour ne pas perdre ce qui l'entoure.
            for ($e = $d; $e < $d + 100; $e += 10) { $r2 = r_modbus_lire($sock, $tid, $uOk, $fc, $e, 10); if (is_array($r2)) foreach ($r2 as $i => $v) $mots[$e + $i] = $v; }
        }
        $nonNuls = array_filter($mots, fn($v) => $v !== 0);
        $note("    registres $nomFc (unit $uOk) : " . count($mots) . ' lus, ' . count($nonNuls) . ' non nuls');
        if ($res === null && $nonNuls) $res = ['unite' => $uOk, 'table' => $fc === 4 ? 'input' : 'holding', 'registres' => $mots];
        if (!$mots) continue;
        $cand = [];
        foreach ($mots as $i => $v) {
            if ($v >= 2100 && $v <= 2550) $cand[] = "$i : $v → tension ×0,1 ? (" . ($v / 10) . ' V)';
            elseif ($v >= 210 && $v <= 255) $cand[] = "$i : $v → tension (V) ?";
            elseif ($v >= 4950 && $v <= 5050) $cand[] = "$i : $v → fréquence ×0,01 ? (" . ($v / 100) . ' Hz)';
            elseif ($v >= 495 && $v <= 505) $cand[] = "$i : $v → fréquence ×0,1 ? (" . ($v / 10) . ' Hz)';
            if (isset($mots[$i + 1])) {
                foreach (['ABCD' => [$v, $mots[$i + 1]], 'CDAB' => [$mots[$i + 1], $v]] as $ordre => [$a, $b]) {
                    $f = unpack('G', pack('nn', $a, $b))[1];
                    if (is_finite($f) && (($f >= 200 && $f <= 260) || ($f >= 49.5 && $f <= 50.5)))
                        $cand[] = "$i-" . ($i + 1) . " : réel 32 bits $ordre = " . round($f, 2) . ($f > 100 ? ' → tension ?' : ' → fréquence ?');
                }
            }
        }
        if ($cand) { $note('    ⇒ candidats :'); foreach (array_slice($cand, 0, 40) as $l) $note("       $l"); }
        $note('    premiers registres non nuls : ' . implode(', ', array_map(fn($k, $v) => "$k=$v", array_slice(array_keys($nonNuls), 0, 60), array_slice($nonNuls, 0, 60))));
    }
    if ($sock) @fclose($sock);
}


/**
 * Une adresse, tous protocoles : ports, web, Modbus, BACnet, SNMP. $c : la connexion (protocole,
 * paramètres, secrets) ; $connus : chemins déjà réglés dans Larka ; $hoteNom : nom à envoyer
 * dans « Host » quand la connexion vise un nom. Rend l'entrée du rapport pour cette adresse.
 */
function r_explorer_adresse(string $ip, array $c, callable $note, array $connus = [], string $hoteNom = ''): array
{
    $h = $hoteNom;
    $prm = (array)($c['parametres'] ?? []);
    $note("\n══ $ip ══");
    $ouverts = []; $raisons = [];
    // Sur le serveur : seulement ce que la liste blanche réseau de l'organisation autorise.
    $permis = is_callable($GLOBALS['R_EXPLO_PERMIS'] ?? null) ? $GLOBALS['R_EXPLO_PERMIS'] : fn(string $i, int $p): bool => true;
    // Ports sondés : les habituels, plus celui de la connexion (interface web sur :8081, Modbus sur :5020…).
    $sondes = R_EXPLO_PORTS;
    $uBase = parse_url((string)($prm['url_base'] ?? ''));
    $portWeb = (int)($uBase['port'] ?? 0);
    $schemaWeb = strtolower((string)($uBase['scheme'] ?? 'http'));
    if ($portWeb > 0 && !isset($sondes[$portWeb])) $sondes[$portWeb] = $schemaWeb === 'https' ? 'HTTPS (connexion)' : 'HTTP (connexion)';
    $portCx = (int)($c['port'] ?? 0);
    if ($portCx > 0 && !isset($sondes[$portCx]) && ($c['protocole'] ?? '') === 'modbus') $sondes[$portCx] = 'Modbus TCP (connexion)';
    foreach ($sondes as $port => $quoi) {
        if ($port === 47808) continue;
        if (!$permis($ip, $port)) { $raisons['non sondé : hors de la liste blanche réseau (Super Admin)'][] = $port; continue; }
        [$okP, $raison] = r_sonder_port($ip, $port);
        if ($okP) { $ouverts[] = $port; $note("  port $port ($quoi) : ouvert"); }
        else { $raisons[$raison][] = $port; }
    }
    foreach ($raisons as $raison => $ports) $note('  port(s) ' . implode(', ', $ports) . " : $raison");
    if (!$ouverts && isset($raisons[R_RAISON_BLOQUE])) {
        $note('  ⚠ Windows (pare-feu ou antivirus) empêche le PHP du collecteur de joindre cet appareil, alors que');
        $note('    PowerShell y arrive peut-être (Test-NetConnection). Faites autoriser « php\\php.exe » du dossier du collecteur');
        $note('    (règle de pare-feu sortante, ou exception de l\'antivirus), ou demandez-le au service informatique.');
    }
    $docs = []; $mb = null; $GLOBALS['R_EXPLO_TITRE'] = '';
    // Web : pages, scripts, et les adresses que ces scripts interrogent. HTTPS seulement si HTTP ne répond pas.
    $webs = array_values(array_intersect([80, 8080, 8000], $ouverts));
    if (!$webs && in_array(443, $ouverts, true)) $webs = [443];
    if ($portWeb > 0 && in_array($portWeb, $ouverts, true) && !in_array($portWeb, $webs, true)) array_unshift($webs, $portWeb);
    foreach ($webs as $port) {
        $tls = $port === 443 || ($port === $portWeb && $schemaWeb === 'https');
        $base = ($tls ? 'https' : 'http') . "://$ip" . (($port === 80 && !$tls) || ($port === 443 && $tls) ? '' : ":$port");
        $hoteNom = ($h !== '' && !filter_var($h, FILTER_VALIDATE_IP)) ? $h : '';
        r_explorer_web($base, $hoteNom, $note, $docs, $connus);
        if (($GLOBALS['R_EXPLO_DEFI'] ?? '') !== '') {
            $note('  Pages protégées : l\'appareil demande « ' . mb_substr(preg_replace('/nonce="[^"]*"/', 'nonce="…"', $GLOBALS['R_EXPLO_DEFI']), 0, 120) . ' »'
                . ($GLOBALS['R_EXPLO_AUTH'] ? ' — identifiants de la connexion utilisés (pages marquées [identifié]).'
                   : ' — aucun identifiant fourni : dans Larka, connexion en REST, authentification « Identifiant et mot de passe », puis relancer la détection.'));
        }
    }
    if (in_array(502, $ouverts, true)) r_explorer_modbus($ip, (int)($prm['unite_defaut'] ?? 1), $note, $mb);
    // BACnet/IP (UDP : pas de port « ouvert » à sonder) : l'automate dit lui-même qui il est et
    // quels sont ses points (nom, unité, valeur) — de quoi tout proposer dans Larka.
    $bn = null;
    $portBn = ($c['protocole'] ?? '') === 'bacnet' && (int)($c['port'] ?? 0) > 0 ? (int)$c['port'] : 47808;
    if ($permis($ip, $portBn)) r_explorer_bacnet($ip, $portBn, (string)($c['identifiant'] ?? ''), $note, $bn);
    else $note("  BACnet/IP (UDP $portBn) : non sondé (hors de la liste blanche réseau)");
    $sn = null;
    $portSn = ($c['protocole'] ?? '') === 'snmp' && (int)($c['port'] ?? 0) > 0 ? (int)$c['port'] : 161;
    if ($permis($ip, $portSn)) r_explorer_snmp($ip, $c, $note, $sn);
    else $note("  SNMP (UDP $portSn) : non sondé (hors de la liste blanche réseau)");
    return ['ip' => $ip, 'ports' => $ouverts, 'documents' => $docs, 'modbus' => $mb, 'bacnet' => $bn,
            'titre' => mb_substr((string)($GLOBALS['R_EXPLO_TITRE'] ?? ''), 0, 120), 'snmp' => $sn];
}

<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka Connect — capture du navigateur (.har) → rapport de détection.
 *
 * Quand un appareil ne publie ses valeurs que pour sa propre page web (requêtes
 * POST d'une CGI, API non documentée), le plus sûr est de regarder ce que fait
 * cette page : on l'ouvre dans le navigateur, F12 → Réseau, « Enregistrer au
 * format HAR ». Ce fichier liste chaque requête et sa réponse.
 *
 * On n'en garde que ce qui sert à relever : les réponses JSON ou XML qui
 * contiennent des nombres, avec la méthode, l'adresse et le corps de la
 * requête, et le titre des pages (pour reconnaître un modèle d'équipement).
 * JAMAIS d'en-tête : ni cookie, ni « Authorization », ni jeton. Un corps de
 * requête qui parle de mot de passe ou de jeton est écarté. Le rapport obtenu
 * passe ensuite par la même analyse que la détection du PC releveur.
 */

declare(strict_types=1);

final class ConnectHar
{
    public const MAX_OCTETS = 40000000;
    private const MAX_DOCS = 16;

    /** Texte du .har → [rapport (format de ConnectReconnaissance::normaliser), erreur|null]. */
    public static function versRapport(string $har, string $fichier = ''): array
    {
        if (strlen($har) > self::MAX_OCTETS) return [null, 'Capture trop volumineuse (40 Mo au plus) : enregistrez seulement la page de l\'appareil, quelques secondes.'];
        $j = json_decode($har, true, 64, JSON_INVALID_UTF8_SUBSTITUTE);
        $entrees = is_array($j) ? ($j['log']['entries'] ?? null) : null;
        if (!is_array($entrees)) return [null, 'Ce fichier n\'est pas une capture HAR (F12 → Réseau → « Enregistrer au format HAR »).'];
        $parHote = [];
        $vues = 0;
        foreach ($entrees as $e) {
            if (!is_array($e) || !is_array($e['request'] ?? null) || !is_array($e['response'] ?? null)) continue;
            $vues++;
            $url = (string)($e['request']['url'] ?? '');
            $u = parse_url($url);
            if (!$u || !in_array(strtolower($u['scheme'] ?? ''), ['http', 'https'], true) || empty($u['host'])) continue;
            $hote = strtolower((string)$u['host']);
            $base = strtolower($u['scheme']) . '://' . $hote . (isset($u['port']) ? ':' . (int)$u['port'] : '');
            $a = &$parHote[$base];
            $a ??= ['ip' => $hote, 'base' => $base, 'ports' => [(int)($u['port'] ?? (strtolower($u['scheme']) === 'https' ? 443 : 80))],
                    'documents' => [], 'modbus' => null, 'bacnet' => null, 'snmp' => null, 'titre' => '', 'identifie' => false, 'n' => 0];
            $a['n']++;
            $code = (int)($e['response']['status'] ?? 0);
            $entetesQ = self::entetes($e['request']['headers'] ?? []);
            $entetesR = self::entetes($e['response']['headers'] ?? []);
            // Identifiant exigé par l'appareil (défi 401) ou envoyé par le navigateur : à reprendre dans la connexion.
            if ($code === 401 || isset($entetesR['www-authenticate']) || isset($entetesQ['authorization'])) $a['identifie'] = true;
            $contenu = is_array($e['response']['content'] ?? null) ? $e['response']['content'] : [];
            $corps = (string)($contenu['text'] ?? '');
            if (($contenu['encoding'] ?? '') === 'base64') $corps = (string)base64_decode($corps, true);
            $mime = strtolower((string)($contenu['mimeType'] ?? ($entetesR['content-type'] ?? '')));
            if ($a['titre'] === '' && str_contains($mime, 'html') && preg_match('#<title[^>]*>\s*([^<]{1,120}?)\s*</title>#i', $corps, $m)) {
                $a['titre'] = html_entity_decode($m[1], ENT_QUOTES | ENT_HTML5, 'UTF-8');
            }
            if ($code < 200 || $code >= 300 || $corps === '' || strlen($corps) > 2000000) continue;
            if (!preg_match('/json|xml|javascript|text\/plain|octet-stream/', $mime) && !preg_match('/^\s*[\[{<]/', $corps)) continue;
            if (preg_match('/^\s*</', $corps) && str_contains($mime, 'html')) continue;              // pages : seulement le titre
            $dec = ConnectPiloteBase::decoderDocument($corps);
            if ($dec['format'] === 'texte' || !is_array($dec['doc'])) continue;
            if (ConnectPiloteBase::erreurDansReponse($corps) !== null) continue;
            $n = self::nombres($dec['doc']);
            if ($n === 0) continue;
            $methode = strtoupper((string)($e['request']['method'] ?? 'GET'));
            if (!in_array($methode, ['GET', 'POST'], true)) continue;                            // jamais PUT/DELETE : écritures
            $post = is_array($e['request']['postData'] ?? null) ? $e['request']['postData'] : [];
            $doc = ConnectReconnaissance::requeteDoc(['methode' => $methode, 'requete' => (string)($post['text'] ?? ''),
                                                      'type_requete' => (string)($post['mimeType'] ?? ($entetesQ['content-type'] ?? ''))]);
            // Corps écarté (mot de passe, jeton) : la requête ne se rejouerait pas, on l'ignore.
            if ($methode === 'POST' && ($doc['requete'] ?? '') === '' && trim((string)($post['text'] ?? '')) !== '') continue;
            $a['documents'][] = ['url' => mb_substr($url, 0, 300), 'code' => $code, 'type' => mb_substr($mime, 0, 80), 'corps' => mb_substr($corps, 0, 400000),
                                 'n' => $n] + $doc;
        }
        unset($a);
        if (!$vues) return [null, 'La capture ne contient aucune requête : rechargez la page de l\'appareil avec l\'onglet Réseau ouvert, puis enregistrez.'];
        // L'appareil : l'adresse qui a le plus de réponses de données (puis le plus de requêtes).
        uasort($parHote, fn($x, $y) => [count($y['documents']), $y['n']] <=> [count($x['documents']), $x['n']]);
        $adresses = [];
        foreach (array_slice($parHote, 0, 3) as $a) {
            if (!$a['documents'] && $a['titre'] === '') continue;
            // Les plus riches d'abord ; une seule réponse par requête identique (la page interroge en boucle),
            // sauf pour les POST dont le corps change (paquets de paramètres différents).
            usort($a['documents'], fn($x, $y) => $y['n'] <=> $x['n']);
            $docs = []; $vus = [];
            foreach ($a['documents'] as $d) {
                $cle = $d['methode'] . ' ' . $d['url'] . ' ' . md5((string)($d['requete'] ?? ''));
                if (isset($vus[$cle])) continue;
                $vus[$cle] = true;
                if ($a['identifie']) $d['type'] .= ' [identifié]';
                unset($d['n']);
                $docs[] = $d;
                if (count($docs) >= self::MAX_DOCS) break;
            }
            $a['documents'] = $docs;
            unset($a['identifie'], $a['n']);
            $adresses[] = $a;
        }
        if (!$adresses) return [null, 'Aucune réponse avec des valeurs dans cette capture : laissez la page de l\'appareil afficher ses mesures quelques secondes avant d\'enregistrer.'];
        $rapport = ['quand' => date('Y-m-d H:i:s'), 'version' => 'capture', 'source' => 'har', 'fichier' => mb_substr(basename($fichier), 0, 120), 'adresses' => $adresses];
        // Taille bornée comme un rapport du PC : on retire les réponses les moins riches d'abord.
        while (strlen((string)json_encode($rapport, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) > ConnectReconnaissance::MAX_OCTETS) {
            $max = -1; $iMax = null;
            foreach ($rapport['adresses'] as $i => $ad) if (count($ad['documents']) > $max) { $max = count($ad['documents']); $iMax = $i; }
            if ($iMax === null || $max <= 1) break;
            array_pop($rapport['adresses'][$iMax]['documents']);
        }
        return [$rapport, null];
    }

    /** En-têtes HAR → [nom en minuscules => valeur] (lus pour décider, jamais gardés). */
    private static function entetes($h): array
    {
        $out = [];
        foreach (is_array($h) ? $h : [] as $x) if (is_array($x) && isset($x['name'])) $out[strtolower((string)$x['name'])] = (string)($x['value'] ?? '');
        return $out;
    }

    private static function nombres($doc, int $prof = 0): int
    {
        if (!is_array($doc) || $prof > 30) return 0;
        $n = 0;
        foreach ($doc as $v) {
            if (is_int($v) || is_float($v) || (is_string($v) && preg_match('/^\s*-?\d+(?:[.,]\d+)?\s*$/', $v))) $n++;
            elseif (is_array($v)) $n += self::nombres($v, $prof + 1);
            if ($n > 5000) break;
        }
        return $n;
    }
}

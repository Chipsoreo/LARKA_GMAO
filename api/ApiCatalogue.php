<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Catalogue d'API vérifiées.
 *
 * Livré avec Larka (api/catalogue-api.json, format « larka-catalogue/1 ») et mis à
 * jour avec lui : les mises à jour de Larka l'enrichissent. Pour TROUVER d'autres
 * API, voir les sources d'API (ApiAnnuaires) ; pour en AUTORISER d'autres, la liste
 * des domaines autorisés du Super Admin.
 *
 * Une entrée : nom, éditeur, catégorie, description, adresse (HTTPS), façon de
 * s'identifier, chemin d'essai, documentation, et une PAGE MODÈLE (api-page/1)
 * installée avec l'API. Un domaine du catalogue est autorisé sans liste blanche.
 */

declare(strict_types=1);

final class ApiCatalogue
{
    public const FORMAT = 'larka-catalogue/1';
    public const MAX_ENTREES = 300;
    public const TAILLE_MAX = 3000000;
    public const AUTHS = ['aucune', 'cle_entete', 'cle_parametre', 'bearer', 'basic', 'oauth2'];

    private static ?array $cache = null;

    /** Catalogue effectif (celui livré avec Larka). */
    public static function entrees(): array
    {
        if (self::$cache !== null) return self::$cache;
        $out = [];
        foreach (self::integre()['entrees'] as $id => $e) $out[$id] = $e + ['origine' => 'integre'];
        return self::$cache = $out;
    }

    public static function oublier(): void { self::$cache = null; }

    public static function integre(): array
    {
        static $c = null;
        if ($c !== null) return $c;
        $brut = @file_get_contents(__DIR__ . '/catalogue-api.json');
        [$cat, $err] = is_string($brut) ? self::valider($brut) : [null, ['fichier absent']];
        // Le catalogue intégré fait partie du code : invalide, c'est une erreur de livraison.
        if ($cat === null) { error_log('Larka : catalogue d\'API intégré invalide — ' . implode(' · ', array_slice($err, 0, 5))); $cat = ['version' => 0, 'date' => '', 'entrees' => []]; }
        return $c = $cat;
    }

    // ── Validation ───────────────────────────────────────────────────────────

    /**
     * Catalogue JSON (octets) → catalogue normalisé, ou erreurs. JSON strict : clés inconnues refusées.
     * @return array{0: ?array, 1: list<string>}
     */
    public static function valider(string $json): array
    {
        if (strlen($json) > self::TAILLE_MAX) return [null, ['catalogue trop volumineux']];
        try { $c = json_decode($json, true, 64, JSON_THROW_ON_ERROR); }
        catch (JsonException $x) { return [null, ['JSON invalide : ' . $x->getMessage()]]; }
        $e = [];
        if (!is_array($c) || ($c['format'] ?? '') !== self::FORMAT) return [null, ['format « ' . self::FORMAT . ' » attendu']];
        foreach (array_keys($c) as $k) if (!in_array($k, ['format', 'version', 'date', 'editeur', 'entrees'], true)) $e[] = "clé « $k » inconnue";
        $version = $c['version'] ?? null;
        if (!is_int($version) || $version < 1) $e[] = 'version : entier positif attendu';
        $entrees = $c['entrees'] ?? null;
        if (!is_array($entrees) || array_is_list($entrees) || count($entrees) > self::MAX_ENTREES) return [null, array_merge($e, ['entrees : objet { identifiant: entrée } attendu'])];
        require_once __DIR__ . '/ApiSecurite.php';
        require_once __DIR__ . '/ApiPage.php';
        $out = [];
        $permises = ['nom', 'editeur', 'categorie', 'description', 'url', 'chemin_test', 'auth', 'nom_cle', 'cle', 'doc', 'note', 'page'];
        foreach ($entrees as $id => $x) {
            $o = "entrees.$id";
            if (!is_string($id) || !preg_match('/^[a-z0-9][a-z0-9-]{1,49}$/', $id)) { $e[] = "$o : identifiant invalide"; continue; }
            if (!is_array($x)) { $e[] = "$o : objet attendu"; continue; }
            foreach (array_keys($x) as $k) if (!in_array($k, $permises, true)) $e[] = "$o : clé « $k » inconnue";
            $t = fn($k, $n, $req = true) => is_string($x[$k] ?? null) && trim($x[$k]) !== '' ? mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]/u', ' ', $x[$k])), 0, $n) : ($req ? null : '');
            $n = ['nom' => $t('nom', 80), 'editeur' => $t('editeur', 80), 'categorie' => $t('categorie', 40), 'description' => $t('description', 300),
                  'cle' => $t('cle', 160, false), 'note' => $t('note', 200, false)];
            foreach (['nom', 'editeur', 'categorie', 'description'] as $k) if ($n[$k] === null) { $e[] = "$o.$k : texte obligatoire"; continue 2; }
            $url = (string)($x['url'] ?? '');
            $p = parse_url($url);
            $h = ApiSecurite::hoteNormalise((string)($p['host'] ?? ''));
            if (!$p || strtolower((string)($p['scheme'] ?? '')) !== 'https' || $h === null || filter_var($h, FILTER_VALIDATE_IP) || isset($p['user']) || isset($p['query']) || isset($p['fragment'])
                || strlen($url) > 300 || preg_match('/[\s\\\\]/', $url)) {
                $e[] = "$o.url : adresse https:// d'un nom de domaine, sans paramètre"; continue;
            }
            $n['url'] = $url;
            $doc = (string)($x['doc'] ?? '');
            if (!preg_match('#^https://[^\s"<>\\\\]{4,300}$#', $doc)) { $e[] = "$o.doc : adresse https:// de la documentation"; continue; }
            $n['doc'] = $doc;
            $auth = (string)($x['auth'] ?? 'aucune');
            if (!in_array($auth, self::AUTHS, true)) { $e[] = "$o.auth : " . implode(', ', self::AUTHS); continue; }
            $n['auth'] = $auth;
            $nc = (string)($x['nom_cle'] ?? '');
            if (in_array($auth, ['cle_entete', 'cle_parametre'], true) && !preg_match('/^[A-Za-z0-9_.\-]{1,60}$/', $nc)) { $e[] = "$o.nom_cle : nom de la clé attendu"; continue; }
            $n['nom_cle'] = in_array($auth, ['cle_entete', 'cle_parametre'], true) ? $nc : '';
            $ct = (string)($x['chemin_test'] ?? '');
            if ($ct !== '' && (!str_starts_with($ct, '/') || preg_match('#[\s\\\\@\#]|(^|/)\.\.?(/|\?|$)#', $ct) || strlen($ct) > 300
                || (str_contains($ct, '?') && ApiSecurite::parametreSensibleDans((string)substr($ct, strpos($ct, '?') + 1)) !== null))) {
                $e[] = "$o.chemin_test : chemin relatif, sans clé"; continue;
            }
            $n['chemin_test'] = $ct;
            if (isset($x['page'])) {
                [$pg, $err] = ApiPage::valider($x['page']);
                if ($pg === null) { $e[] = "$o.page : " . implode(' · ', array_slice($err, 0, 4)); continue; }
                if (array_filter($pg['requetes'], fn($r) => isset($r['api']))) { $e[] = "$o.page : une page modèle n'appelle que son API"; continue; }
                $n['page'] = $pg;
            }
            $n['hote'] = $h;
            $out[$id] = $n;
        }
        $hotes = array_count_values(array_column($out, 'hote'));
        foreach ($hotes as $h => $nb) if ($nb > 1) $e[] = "domaine « $h » présent dans plusieurs entrées";
        return [$e ? null : ['version' => (int)$version, 'date' => mb_substr((string)($c['date'] ?? ''), 0, 20), 'entrees' => $out], $e];
    }
}

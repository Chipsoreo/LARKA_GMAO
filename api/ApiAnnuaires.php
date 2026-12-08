<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Sources d'API (annuaires) : pour TROUVER une API, pas pour lui faire confiance.
 *
 * Une source est un site qui publie une liste d'API dans un format lisible :
 *   udata      API « dataservices » de data.gouv.fr (et des autres portails udata), paginée par le site ;
 *   opendatasoft  catalogue d'un portail Opendatasoft (data.ratp.fr, data.economie.gouv.fr…) : chaque
 *              jeu de données devient une API, avec une page générée depuis la liste de ses champs ;
 *   apisguru   liste d'APIs.guru (descriptions OpenAPI) ;
 *   larka      catalogue au format Larka (signé ou non : ici, simple liste de suggestions) ;
 *   linkset    RFC 9727 : /.well-known/api-catalog d'un site ;
 *   openapi    une description OpenAPI (une seule API) ;
 *   liste      tableau JSON d'API (nom + adresse, et si possible description, catégorie…) ;
 *   markdown   liste Markdown (README GitHub, « awesome lists ») : tableaux et listes de liens ;
 *   page       page web : fiches d'API qui se répètent dans le HTML (nom, description, liens, adresse).
 * Le HTML et le JavaScript d'un site sont LUS COMME DU TEXTE, jamais exécutés ni affichés :
 * pour une page sans fiches (application JavaScript), Larka cherche dans le texte de ses
 * scripts l'adresse d'où elle charge sa liste, puis essaie /.well-known/api-catalog,
 * /openapi.json, /swagger.json et /api/1/dataservices/ sur le même site.
 *
 * Sources intégrées : data.gouv.fr, APIs.guru, et public-apis (désactivée par défaut).
 * Le Super Admin en active, en désactive, et en ajoute en collant l'adresse d'un site
 * (Super Admin → API & intégrations → Sources d'API).
 *
 * Une API trouvée ici n'est qu'une suggestion : elle préremplit le formulaire, et
 * toutes les règles s'appliquent comme pour une saisie à la main (HTTPS, domaine du
 * catalogue ou des domaines autorisés, risques à accepter). Lire une source ne rend
 * pas son domaine joignable par les API des organisations.
 */

declare(strict_types=1);

require_once __DIR__ . '/ApiSecurite.php';

final class ApiAnnuaires
{
    public const FORMATS = [
        'udata'    => 'Portail udata (data.gouv.fr…)',
        'gravitee' => 'Portail développeur Gravitee (INSEE…)',
        'opendatasoft' => 'Portail de données Opendatasoft (data.ratp.fr…)',
        'apisguru' => 'Liste APIs.guru (OpenAPI)',
        'larka'    => 'Catalogue au format Larka',
        'linkset'  => 'Catalogue d\'API standard (RFC 9727, api-catalog)',
        'openapi'  => 'Description OpenAPI (une API)',
        'liste'    => 'Liste JSON d\'API',
        'markdown' => 'Liste Markdown (README GitHub…)',
        'page'     => 'Page web (fiches d\'API lues dans le HTML)',
    ];
    public const INTEGREES = [
        'datagouv' => ['nom' => 'API publiques (data.gouv.fr)', 'url' => 'https://www.data.gouv.fr/api/1/dataservices/', 'format' => 'udata',
                       'aide' => 'API de l\'État, des opérateurs et des collectivités, référencées sur data.gouv.fr.'],
        'apisguru' => ['nom' => 'APIs.guru (OpenAPI)', 'url' => 'https://api.apis.guru/v2/list.json', 'format' => 'apisguru',
                       'aide' => 'Annuaire ouvert de milliers d\'API décrites en OpenAPI, classées par catégorie.'],
        'publicapis' => ['nom' => 'API gratuites (public-apis)', 'url' => 'https://raw.githubusercontent.com/marcelscruz/public-apis/main/db/resources.json',
                         'format' => 'liste', 'actif' => false,
                         'aide' => 'Environ 2 000 API gratuites du monde entier, par catégorie : liste communautaire (public-apis), non vérifiée par Larka.'],
    ];
    /** Sites connus dont la liste est servie à une autre adresse (application JavaScript). */
    private const CONNUS = [
        'apivault.dev' => 'https://api.apivault.dev/api/all',
    ];
    /** Sites qui affichent la liste d'une source intégrée (souvent depuis une adresse qui ne répond plus). */
    private const EQUIVALENTS = [
        'free-apis.github.io' => 'publicapis', 'publicapis.org' => 'publicapis', 'api.publicapis.org' => 'publicapis',
        'github.com/public-apis/public-apis' => 'publicapis', 'github.com/marcelscruz/public-apis' => 'publicapis',
        'apis.guru' => 'apisguru', 'www.data.gouv.fr/dataservices' => 'datagouv', 'www.data.gouv.fr/fr/dataservices' => 'datagouv',
    ];
    public const PAR_PAGE = 24;
    public const MAX_SOURCES = 30;
    private const CACHE = 86400;
    private const TAILLE = ['apisguru' => 12000000, 'udata' => 3000000, 'page' => 4000000, 'markdown' => 4000000];
    private const TAILLE_DEFAUT = 6000000;
    /** Façons de s'identifier connues du formulaire (Configuration → API). */
    private const AUTHS = ['aucune' => 1, 'cle_entete' => 1, 'cle_parametre' => 1, 'bearer' => 1, 'basic' => 1, 'oauth2' => 1];
    private const DECOUVERTE = ['/.well-known/api-catalog', '/openapi.json', '/swagger.json', '/api/1/dataservices/', '/api/explore/v2.1/catalog/datasets?limit=100'];

    // ── Sources ──────────────────────────────────────────────────────────────

    /** Réglage du Super Admin : sources ajoutées, sources intégrées désactivées. */
    public static function reglage(): array
    {
        $r = TenantResolver::getApiConfig('sources', 'defaut') ?? [];
        $etats = [];
        foreach ((array)($r['etats'] ?? []) as $k => $v) $etats[(string)$k] = (bool)$v;
        foreach ((array)($r['desactivees'] ?? []) as $k) $etats[(string)$k] ??= false;   // ancien réglage
        return ['ajoutees' => array_values(array_filter((array)($r['ajoutees'] ?? []), 'is_array')), 'etats' => $etats,
                'mise_a_jour' => $r['mise_a_jour'] ?? null, 'par' => $r['par'] ?? null];
    }

    /** Toutes les sources (intégrées puis ajoutées), avec leur état. */
    public static function toutes(): array
    {
        $rg = self::reglage();
        $out = [];
        foreach (self::INTEGREES as $id => $s) $out[$id] = array_diff_key($s, ['actif' => 1]) + ['id' => $id, 'integree' => true, 'active' => $rg['etats'][$id] ?? ($s['actif'] ?? true)];
        foreach ($rg['ajoutees'] as $s) {
            $id = (string)($s['id'] ?? '');
            if ($id === '' || isset($out[$id]) || !isset(self::FORMATS[$s['format'] ?? ''])) continue;
            $out[$id] = ['id' => $id, 'nom' => (string)$s['nom'], 'url' => (string)$s['url'], 'format' => (string)$s['format'],
                         'aide' => self::FORMATS[$s['format']] . ' — ' . (string)(parse_url((string)$s['url'], PHP_URL_HOST) ?? ''),
                         'integree' => false, 'active' => $rg['etats'][$id] ?? true,
                         'ajoutee_le' => $s['le'] ?? null, 'par' => $s['par'] ?? null, 'api' => $s['api'] ?? null];
        }
        return $out;
    }

    /** Sources proposées aux organisations (actives seulement). */
    public static function actives(): array
    {
        $out = [];
        foreach (self::toutes() as $id => $s) if ($s['active']) $out[$id] = ['nom' => $s['nom'], 'aide' => $s['aide'], 'format' => $s['format']];
        return $out;
    }

    private static function source(string $id): array
    {
        $s = self::toutes()[$id] ?? null;
        if (!$s || !$s['active']) throw new InvalidArgumentException('Source d\'API inconnue ou désactivée.');
        return $s;
    }

    /**
     * Analyse l'adresse d'un site : trouve où et sous quel format il publie sa liste d'API.
     * @return array{url: string, format: string, format_nom: string, nom: string, total: ?int, categories: int, exemples: list<string>, equivalent: ?string, explication: string}
     */
    public static function detecter(string $url, string $org): array
    {
        $url = trim($url);
        $p = parse_url($url);
        if (!$p || strtolower((string)($p['scheme'] ?? '')) !== 'https' || empty($p['host']) || isset($p['user']) || isset($p['pass']) || strlen($url) > 500) {
            throw new InvalidArgumentException('Adresse du site : https://… attendue (sans identifiant ni mot de passe).');
        }
        $url = preg_replace('/#.*$/', '', $url);
        $hote = strtolower((string)$p['host']);
        $chemin = strtolower(rtrim((string)($p['path'] ?? ''), '/'));

        // Site qui affiche la liste d'une source intégrée.
        foreach (self::EQUIVALENTS as $motif => $id) {
            if ($hote . $chemin === $motif || str_starts_with($hote . $chemin . '/', $motif . '/') || $hote === $motif) {
                $s = self::INTEGREES[$id];
                return ['url' => $s['url'], 'format' => $s['format'], 'format_nom' => self::FORMATS[$s['format']], 'nom' => $s['nom'], 'total' => null,
                        'categories' => 0, 'exemples' => [], 'equivalent' => $id,
                        'explication' => "Ce site affiche la liste « {$s['nom']} », que Larka sait déjà lire : elle est fournie avec Larka, désactivée tant que vous ne l'activez pas."];
            }
        }
        $essais = [];
        $trouve = null;   // [format, adresse, données (JSON) ou texte, explication]
        $essayer = function (string $u, string $pourquoi = '') use ($org, &$essais, &$trouve): bool {
            [$corps, $type, $finale, $err] = self::brut($u, $org, self::TAILLE_DEFAUT * 2);
            $aff = preg_replace('/#.*$/', '', $u);
            if ($err !== null) { $essais[] = "$aff : $err"; return false; }
            [$fo, $donnees] = self::reconnaitre($corps, $type, $finale);
            if ($fo === null) { $essais[] = "$aff : aucune liste d'API reconnue"; return false; }
            $trouve = [$fo, $finale, $donnees, $pourquoi];
            return true;
        };

        // Portail Opendatasoft (console d'API, page « explore ») : catalogue des jeux de données.
        if (preg_match('#^/(api-console|explore|api/explore/v2\.1|api/records/1\.0)(/|$)#', (string)($p['path'] ?? '/'))) {
            $essayer('https://' . $p['host'] . (isset($p['port']) ? ':' . (int)$p['port'] : '') . '/api/explore/v2.1/catalog/datasets?limit=100',
                     'Portail Opendatasoft : chaque jeu de données est proposé comme une API, avec une page générée à partir de ses champs.');
        }
        // Site connu : sa liste est servie à une autre adresse.
        if (!$trouve) {
        $connu = self::CONNUS[preg_replace('/^www\./', '', $hote)] ?? null;
        if ($connu !== null) $essayer($connu, 'Ce site charge sa liste depuis ' . $connu . ' : Larka lit directement cette liste.');
        }
        // Dépôt GitHub : sa liste est dans le README.
        if (!$trouve && $hote === 'github.com' && preg_match('#^/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)(?:/blob/([^/]+)/(.+\.md))?/?$#i', (string)($p['path'] ?? ''), $g)) {
            $raw = 'https://raw.githubusercontent.com/' . $g[1] . '/' . $g[2] . '/' . (isset($g[4]) ? $g[3] . '/' . $g[4] : 'HEAD/README.md');
            $essayer($raw, 'Liste lue dans le fichier ' . (isset($g[4]) ? $g[4] : 'README.md') . ' du dépôt GitHub.');
        }
        if (!$trouve) {
            [$corps, $type, $finale, $err] = self::brut($url, $org, self::TAILLE_DEFAUT * 2);
            if ($err !== null) $essais[] = "$url : $err";
            else {
                [$fo, $donnees] = self::reconnaitre($corps, $type, $finale);
                if ($fo !== null) $trouve = [$fo, $finale, $donnees, ''];
                elseif (self::estHtml($corps, $type)) {
                    // Page web sans fiches lisibles : liens déclarés, puis adresses trouvées dans le texte de ses scripts.
                    $pistes = array_merge(self::pistesGravitee($corps, $finale, $org), self::pistes($corps, $finale, $org));
                    foreach (array_slice($pistes, 0, 18) as $u) {
                        if ($essayer($u, 'Cette page charge sa liste depuis ' . preg_replace('/#.*$/', '', $u) . ' : Larka lit directement cette liste.')) break;
                    }
                    if (!$trouve && $pistes) $essais[] = 'adresses trouvées dans la page, sans liste lisible : ' . implode(', ', array_map(fn($x) => preg_replace('/#.*$/', '', $x), array_slice($pistes, 0, 4)));
                } else $essais[] = "$finale : aucune liste d'API reconnue";
            }
        }
        if (!$trouve) {
            $racine = 'https://' . $p['host'] . (isset($p['port']) ? ':' . (int)$p['port'] : '');
            foreach (self::DECOUVERTE as $c) if ($essayer($racine . $c)) break;
        }
        if (!$trouve) {
            throw new RuntimeException('Larka n\'a pas trouvé de liste d\'API sur ce site. Il sait lire : '
                . implode(', ', self::FORMATS) . '. Essais : ' . implode(' ; ', array_slice($essais, 0, 6)) . '.');
        }
        [$format, $finale, $donnees, $explication] = $trouve;
        if ($format === 'udata') $finale = preg_replace('/\?.*$/', '', $finale);
        $index = $format === 'udata' ? self::udataIndex($donnees, $finale) : self::indexer($format, $donnees, $finale);
        $cats = [];
        foreach ($index as $x) foreach ($x['c'] as $c) $cats[$c] = true;
        $nom = '';
        if (is_array($donnees)) $nom = $format === 'openapi' ? ($index[0]['t'] ?? '') : (string)($donnees['info']['title'] ?? $donnees['titre'] ?? $donnees['title'] ?? '');
        elseif ($format === 'page' && preg_match('#<title[^>]*>(.*?)</title>#is', $donnees, $m)) $nom = html_entity_decode($m[1], ENT_QUOTES | ENT_HTML5, 'UTF-8');
        elseif ($format === 'markdown' && preg_match('/^#\s+(.+)$/m', $donnees, $m)) $nom = self::sansMarkdown($m[1]);
        $nom = self::propre($nom, 80);
        return ['url' => $finale, 'format' => $format, 'format_nom' => self::FORMATS[$format],
                'nom' => $nom !== '' ? $nom : (string)parse_url($url, PHP_URL_HOST),
                'total' => $format === 'udata' ? (isset($donnees['total']) ? (int)$donnees['total'] : null) : count($index),
                'categories' => count($cats), 'exemples' => array_slice(array_map(fn($x) => $x['t'], $index), 0, 5),
                'equivalent' => null, 'explication' => $explication];
    }

    /**
     * Format d'une réponse (JSON, Markdown ou page web) et ses données (tableau JSON, ou texte).
     * @return array{0: ?string, 1: array|string|null}
     */
    private static function reconnaitre(string $corps, string $type, string $url): array
    {
        $j = self::jsonDe($corps, $type);
        if ($j !== null) { $f = self::format($j); return [$f, $f !== null ? $j : null]; }
        if (self::estHtml($corps, $type)) return count(self::page($corps, $url)) >= 3 ? ['page', $corps] : [null, null];
        if (preg_match('#^\s*text/(plain|markdown|x-markdown)\s*(;|$)#i', $type) || preg_match('/\.(md|markdown)$/i', (string)parse_url($url, PHP_URL_PATH))) {
            return count(self::markdown($corps)) >= 3 ? ['markdown', $corps] : [null, null];
        }
        return [null, null];
    }

    private static function jsonDe(string $corps, string $type): ?array
    {
        // Une liste publiée sur un dépôt (GitHub…) est souvent servie en text/plain : acceptée si c'est du JSON valide.
        if (preg_match('#^\s*text/plain\s*(;|$)#i', $type)) {
            $t = ltrim($corps);
            if ($t === '' || ($t[0] !== '{' && $t[0] !== '[')) return null;
            $type = 'application/json';
        }
        if (!ApiSecurite::typeJson($type)) return null;
        [$j, $err] = ApiSecurite::lireJson($corps, $type, 200);
        return $err === null && is_array($j) ? $j : null;
    }

    private static function estHtml(string $corps, string $type): bool
    {
        return (bool)preg_match('#^\s*(text/html|application/xhtml\+xml)\s*(;|$)#i', $type)
            || ($type === '' && preg_match('/^\s*(<!doctype html|<html)/i', $corps));
    }

    // ── Parcours ─────────────────────────────────────────────────────────────

    /**
     * Une page de la liste d'une source, filtrée par catégorie et/ou par texte (facultatifs).
     * @return array{source: string, page: int, pages: int, total: int, categories: list<array{nom: string, n: int}>, categorie: string, q: string, resultats: list<array>}
     */
    public static function parcourir(string $sourceId, string $categorie, string $q, int $page, string $org): array
    {
        $s = self::source($sourceId);
        $q = trim(preg_replace('/[\x00-\x1f\x7f]/u', ' ', $q));
        if (mb_strlen($q) > 80) throw new InvalidArgumentException('Filtre : 80 caractères au plus.');
        $categorie = mb_substr(trim($categorie), 0, 80);
        $page = max(1, min(10000, $page));
        if ($s['format'] === 'udata') {
            // Paginé par le site lui-même.
            $j = self::json($s['url'] . '?' . http_build_query(array_filter(['q' => $q, 'page' => $page, 'page_size' => self::PAR_PAGE]), '', '&', PHP_QUERY_RFC3986), $org, self::TAILLE['udata']);
            $total = (int)($j['total'] ?? 0);
            $res = [];
            foreach (self::udataIndex($j, $s['url']) as $x) $res[] = self::item($sourceId, $x);
            return ['source' => $sourceId, 'page' => $page, 'pages' => max(1, (int)ceil($total / self::PAR_PAGE)), 'total' => $total,
                    'categories' => [], 'categorie' => '', 'q' => $q, 'resultats' => $res];
        }
        $index = self::index($s, $org);
        $compte = [];
        foreach ($index as $x) foreach ($x['c'] as $c) $compte[$c] = ($compte[$c] ?? 0) + 1;
        ksort($compte, SORT_NATURAL | SORT_FLAG_CASE);
        $mots = array_filter(explode(' ', mb_strtolower($q)));
        $l = [];
        foreach ($index as $x) {
            if ($categorie !== '' && !in_array($categorie, $x['c'], true)) continue;
            if ($mots) {
                $texte = mb_strtolower($x['t'] . ' ' . $x['p'] . ' ' . implode(' ', $x['c']) . ' ' . $x['d'] . ' ' . $x['i']);
                foreach ($mots as $m) if (!str_contains($texte, $m)) continue 2;
            }
            $l[] = $x;
        }
        $pages = max(1, (int)ceil(count($l) / self::PAR_PAGE));
        $page = min($page, $pages);
        return ['source' => $sourceId, 'page' => $page, 'pages' => $pages, 'total' => count($l),
                'categories' => array_map(fn($k, $n) => ['nom' => (string)$k, 'n' => $n], array_keys($compte), $compte),
                'categorie' => $categorie, 'q' => $q,
                'resultats' => array_map(fn($x) => self::item($sourceId, $x), array_slice($l, ($page - 1) * self::PAR_PAGE, self::PAR_PAGE))];
    }

    /** Fiche à préremplir : adresse et façon de s'identifier, lues dans la description OpenAPI si la source en donne une. */
    public static function detail(string $sourceId, string $id, string $org): array
    {
        $s = self::source($sourceId);
        if ($s['format'] === 'udata') throw new InvalidArgumentException('Pas de détail pour cette source : la fiche suffit.');
        foreach (self::index($s, $org) as $x) {
            if ($x['i'] !== $id) continue;
            $it = self::item($sourceId, $x);
            if ($s['format'] === 'opendatasoft') {
                $racine = self::racineOds($s['url']);
                $ds = self::json($racine . '/api/explore/v2.1/catalog/datasets/' . rawurlencode($id), $org, 2000000);
                $page = self::pageOds($ds);
                return $it + ['auth' => 'aucune', 'nom_cle' => '', 'token_url' => '', 'nom_api' => mb_substr($x['t'], 0, 80),
                              'chemin_test' => '/catalog/datasets/' . $id . '/records?limit=1', 'page' => $page];
            }
            if ($x['s'] === '') return $it + ['auth' => $x['au'], 'nom_cle' => $x['nc'], 'token_url' => ''];
            if (!preg_match('#^https://[^\s"<>\\\\]{4,500}$#', $x['s'])) throw new InvalidArgumentException('Description OpenAPI introuvable.');
            $spec = $x['s'] === $s['url'] && $s['format'] === 'openapi' ? self::json($s['url'], $org, self::TAILLE_DEFAUT) : self::json($x['s'], $org, 3000000);
            $d = self::depuisSpec($spec, $x['s']);
            if ($d['base'] !== '') { $x['u'] = $d['base']; $it = self::item($sourceId, $x); }
            return $it + ['auth' => $d['auth'], 'nom_cle' => $d['nom_cle'], 'token_url' => $d['token_url']];
        }
        throw new InvalidArgumentException('API introuvable dans cette source.');
    }

    /** Vide le cache d'une source (après ajout, retrait ou changement). */
    public static function oublier(string $url): void
    {
        @unlink(self::fichierCache($url));
    }

    // ── Formats ──────────────────────────────────────────────────────────────

    /** Format d'un document JSON, ou null si ce n'est pas une liste d'API reconnue. */
    public static function format(array $j): ?string
    {
        if (in_array($j['format'] ?? null, ['larka-catalogue/1', 'larka-catalogue-signe/1'], true)) return 'larka';
        if (isset($j['linkset']) && is_array($j['linkset'])) return 'linkset';
        if ((isset($j['openapi']) || isset($j['swagger'])) && (isset($j['paths']) || isset($j['info']))) return 'openapi';
        if (isset($j['results']) && is_array($j['results']) && array_key_exists('total_count', $j)) {
            foreach (array_slice($j['results'], 0, 5) as $x) if (is_array($x) && isset($x['dataset_id'])) return 'opendatasoft';
        }
        if (isset($j['data']) && is_array($j['data']) && array_is_list($j['data']) && isset($j['metadata'])) {
            foreach (array_slice($j['data'], 0, 5) as $x) if (is_array($x) && isset($x['id'], $x['name']) && (isset($x['entrypoints']) || isset($x['_links']) || isset($x['definitionVersion']) || isset($x['apiVersion']) || isset($x['version']))) return 'gravitee';
        }
        if (isset($j['data']) && is_array($j['data']) && array_key_exists('total', $j) && (array_key_exists('page', $j) || array_key_exists('next_page', $j))) {
            foreach (array_slice($j['data'], 0, 5) as $x) if (is_array($x) && (isset($x['base_api_url']) || isset($x['title']))) return 'udata';
        }
        if (!array_is_list($j) && $j) {
            $n = 0;
            foreach (array_slice($j, 0, 20, true) as $v) if (is_array($v) && isset($v['preferred'], $v['versions'])) $n++;
            if ($n >= 1 && $n >= min(3, count($j))) return 'apisguru';
        }
        return self::tableau($j) !== null ? 'liste' : null;
    }

    /** Index réduit : i id, t titre, p éditeur, d description, c catégories, u adresse, o doc, a accès, s spec, au auth, nc nom de clé. */
    private static function indexer(string $format, array|string $j, string $url): array
    {
        $out = [];
        $ajouter = function (array $x) use (&$out) {
            $x += ['i' => '', 't' => '', 'p' => '', 'd' => '', 'c' => [], 'u' => '', 'o' => '', 'a' => '', 's' => '', 'au' => 'aucune', 'nc' => ''];
            $x['t'] = self::propre($x['t'], 120);
            if ($x['t'] === '') return;
            $x['i'] = mb_substr($x['i'] !== '' ? (string)$x['i'] : (string)count($out), 0, 200);
            $x['p'] = self::propre($x['p'], 80); $x['d'] = self::propre($x['d'], 300); $x['a'] = self::propre($x['a'], 60);
            $x['c'] = array_values(array_unique(array_filter(array_map(fn($c) => self::propre((string)$c, 60), array_slice((array)$x['c'], 0, 5)))));
            foreach (['u', 'o', 's'] as $k) $x[$k] = self::adresse((string)$x[$k], '');
            if (!isset(self::AUTHS[$x['au']])) $x['au'] = 'aucune';
            if (!preg_match('/^[A-Za-z0-9_.\-]{1,60}$/', (string)$x['nc'])) $x['nc'] = '';
            $out[] = $x;
        };
        if ($format === 'page' || $format === 'markdown') {
            foreach ($format === 'page' ? self::page((string)$j, $url) : self::markdown((string)$j) as $x) $ajouter($x);
        } elseif ($format === 'apisguru') {
            foreach ($j as $id => $api) {
                if (!is_array($api)) continue;
                $v = $api['versions'][$api['preferred'] ?? ''] ?? null;
                if (!is_array($v)) continue;
                $info = (array)($v['info'] ?? []);
                $ajouter(['i' => (string)$id, 't' => (string)($info['title'] ?? $id), 'p' => (string)($info['x-providerName'] ?? ''),
                          'c' => array_map('strval', (array)($info['x-apisguru-categories'] ?? [])), 'd' => (string)($info['description'] ?? ''),
                          's' => self::absolue((string)($v['swaggerUrl'] ?? ''), $url), 'o' => (string)($v['link'] ?? ''), 'a' => 'Description OpenAPI']);
            }
        } elseif ($format === 'opendatasoft') {
            $racine = self::racineOds($url);
            foreach ((array)($j['results'] ?? []) as $ds) {
                if (!is_array($ds) || !preg_match('/^[A-Za-z0-9_@.-]{1,150}$/', (string)($ds['dataset_id'] ?? ''))) continue;
                $m = (array)($ds['metas']['default'] ?? []);
                $n = $m['records_count'] ?? null;
                $ajouter(['i' => (string)$ds['dataset_id'], 't' => (string)($m['title'] ?? $ds['dataset_id']), 'p' => (string)($m['publisher'] ?? ''),
                          'd' => html_entity_decode(strip_tags((string)($m['description'] ?? '')), ENT_QUOTES | ENT_HTML5, 'UTF-8'),
                          'c' => array_map('strval', (array)($m['theme'] ?? [])), 'u' => $racine . '/api/explore/v2.1',
                          'o' => $racine . '/explore/dataset/' . $ds['dataset_id'] . '/',
                          'a' => is_numeric($n) ? number_format((float)$n, 0, ',', ' ') . ' enregistrements' : 'Jeu de données']);
            }
        } elseif ($format === 'gravitee') {
            $portail = preg_match('/#portail=(https:\/\/[^\s#]+)$/', $url, $pm) ? rtrim($pm[1], '/') : '';
            foreach ((array)($j['data'] ?? []) as $a) {
                if (!is_array($a)) continue;
                $ep = $a['entrypoints'][0] ?? '';
                if (is_array($ep)) $ep = (string)($ep['target'] ?? $ep['url'] ?? '');
                $cats = array_map(fn($c) => is_array($c) ? (string)($c['name'] ?? $c['key'] ?? '') : (string)$c, (array)($a['categories'] ?? []));
                $ajouter(['i' => (string)($a['id'] ?? ''), 't' => (string)($a['name'] ?? ''), 'p' => (string)($a['owner']['displayName'] ?? ''),
                          'd' => (string)($a['description'] ?? ''), 'c' => $cats, 'u' => (string)$ep,
                          'o' => $portail !== '' && preg_match('/^[A-Za-z0-9-]{1,80}$/', (string)($a['id'] ?? '')) ? $portail . '/catalog/api/' . $a['id'] . '/doc' : '',
                          'a' => 'Souscription sur le portail']);
            }
        } elseif ($format === 'larka') {
            $c = $j;
            if (($j['format'] ?? '') === 'larka-catalogue-signe/1') {
                $c = json_decode((string)base64_decode((string)($j['contenu'] ?? ''), true), true);
                if (!is_array($c)) return [];
            }
            foreach ((array)($c['entrees'] ?? []) as $e) {
                if (!is_array($e)) continue;
                $ajouter(['i' => (string)($e['id'] ?? ''), 't' => (string)($e['nom'] ?? ''), 'p' => (string)($e['editeur'] ?? ''), 'c' => [(string)($e['categorie'] ?? '')],
                          'd' => (string)($e['description'] ?? ''), 'u' => (string)($e['url'] ?? ''), 'o' => (string)($e['doc'] ?? ''),
                          'a' => (string)($e['cle'] ?? ''), 'au' => (string)($e['auth'] ?? 'aucune'), 'nc' => (string)($e['nom_cle'] ?? '')]);
            }
        } elseif ($format === 'linkset') {
            $vus = [];
            foreach ((array)$j['linkset'] as $ctx) {
                if (!is_array($ctx)) continue;
                $ancre = self::absolue((string)($ctx['anchor'] ?? ''), $url);
                $lien = fn(string $rel) => is_array($ctx[$rel] ?? null) && is_array($ctx[$rel][0] ?? null) ? $ctx[$rel][0] : null;
                foreach ((array)($ctx['item'] ?? []) as $it) {
                    if (!is_array($it)) continue;
                    $h = self::absolue((string)($it['href'] ?? ''), $url);
                    if ($h === '' || isset($vus[$h])) continue;
                    $vus[$h] = true;
                    $ajouter(['i' => $h, 't' => (string)($it['title'] ?? self::titreAdresse($h)), 'u' => $h, 'a' => 'Catalogue api-catalog']);
                }
                $desc = $lien('service-desc'); $doc = $lien('service-doc');
                if (($desc || $doc) && $ancre !== '' && !isset($vus[$ancre])) {
                    $vus[$ancre] = true;
                    $ajouter(['i' => $ancre, 't' => (string)($desc['title'] ?? $doc['title'] ?? self::titreAdresse($ancre)), 'u' => $ancre,
                              's' => $desc ? self::absolue((string)($desc['href'] ?? ''), $url) : '', 'o' => $doc ? self::absolue((string)($doc['href'] ?? ''), $url) : '',
                              'a' => $desc ? 'Description OpenAPI' : 'Catalogue api-catalog']);
                }
            }
        } elseif ($format === 'openapi') {
            $d = self::depuisSpec($j, $url);
            $tags = array_map(fn($t) => is_array($t) ? (string)($t['name'] ?? '') : '', array_slice((array)($j['tags'] ?? []), 0, 5));
            $ajouter(['i' => 'openapi', 't' => (string)($j['info']['title'] ?? self::titreAdresse($url)), 'p' => (string)($j['info']['contact']['name'] ?? ''),
                      'd' => (string)($j['info']['description'] ?? ''), 'c' => $tags, 'u' => $d['base'], 's' => $url, 'a' => 'Description OpenAPI',
                      'au' => $d['auth'], 'nc' => $d['nom_cle']]);
        } elseif ($format === 'liste') {
            foreach ((array)self::tableau($j) as $k => $e) {
                if (!is_array($e)) continue;
                $v = fn(array $noms) => self::champ($e, $noms);
                $cat = $v(['category', 'Category', 'categorie', 'catégorie', 'categories', 'tags', 'theme', 'thème']);
                $ajouter(['i' => (string)($v(['id', 'slug']) ?? $k), 't' => (string)($v(['name', 'nom', 'title', 'titre', 'API', 'api']) ?? ''),
                          'p' => (string)($v(['provider', 'publisher', 'editeur', 'éditeur', 'organization', 'organisation', 'owner']) ?? ''),
                          'd' => (string)($v(['description', 'Description', 'desc', 'summary', 'résumé']) ?? ''),
                          'c' => is_array($cat) ? $cat : [(string)$cat],
                          // « Link » (listes public-apis) mène au site ou à la doc, pas à l'adresse de l'API.
                          'u' => (string)($v(['base_url', 'base_api_url', 'api_url', 'url', 'endpoint', 'adresse', 'href']) ?? ''),
                          'o' => (string)($v(['doc', 'docs', 'documentation', 'documentation_url', 'doc_url', 'link', 'Link', 'website', 'site']) ?? ''),
                          'a' => self::acces((string)($v(['auth', 'Auth', 'authentication', 'acces', 'accès', 'access']) ?? ''))]);
            }
        }
        return $out;
    }

    /** Une page de l'API dataservices d'un portail udata. */
    private static function udataIndex(array $j, string $url): array
    {
        $out = [];
        foreach (array_slice((array)($j['data'] ?? []), 0, self::PAR_PAGE) as $x) {
            if (!is_array($x)) continue;
            $acces = (string)($x['access_type'] ?? '');
            $t = self::propre((string)($x['title'] ?? ''), 120);
            if ($t === '') continue;
            $out[] = ['i' => mb_substr((string)($x['id'] ?? ''), 0, 200), 't' => $t, 'p' => self::propre((string)($x['organization']['name'] ?? ''), 80),
                      'd' => self::propre((string)($x['description'] ?? ''), 300), 'c' => [], 'u' => self::adresse((string)($x['base_api_url'] ?? ''), ''),
                      'o' => self::adresse((string)($x['technical_documentation_url'] ?? $x['machine_documentation_url'] ?? ''), ''), 's' => '', 'au' => 'aucune', 'nc' => '',
                      'a' => ['open' => 'Ouverte', 'open_with_account' => 'Compte requis', 'restricted' => 'Accès restreint (habilitation)'][$acces] ?? ($acces !== '' ? self::propre($acces, 60) : '')];
        }
        return $out;
    }

    /** Tableau d'API d'une liste JSON (à la racine, ou sous une clé usuelle), ou null. */
    private static function tableau(array $j): ?array
    {
        $cands = array_is_list($j) ? [$j] : [];
        foreach (['entries', 'apis', 'items', 'data', 'results', 'services', 'api', 'liste', 'entrees'] as $k) if (isset($j[$k]) && is_array($j[$k]) && array_is_list($j[$k])) $cands[] = $j[$k];
        foreach ($cands as $l) {
            $ok = 0;
            foreach (array_slice($l, 0, 20) as $e) {
                if (is_array($e) && self::champ($e, ['name', 'nom', 'title', 'titre', 'API', 'api']) !== null
                    && self::champ($e, ['base_url', 'base_api_url', 'api_url', 'url', 'endpoint', 'adresse', 'link', 'Link', 'href']) !== null) $ok++;
            }
            if ($ok >= 1 && $ok >= min(3, count($l)) / 2) return $l;
        }
        return null;
    }

    private static function champ(array $e, array $noms)
    {
        foreach ($noms as $n) {
            if (!isset($e[$n])) continue;
            if (is_scalar($e[$n]) && trim((string)$e[$n]) !== '') return (string)$e[$n];
            if (is_array($e[$n]) && array_is_list($e[$n]) && $e[$n] && is_scalar($e[$n][0])) return array_map('strval', $e[$n]);
        }
        return null;
    }

    /** Adresse du service et façon de s'identifier, lues dans une description OpenAPI (2 ou 3). */
    public static function depuisSpec(array $spec, string $specUrl): array
    {
        $base = ''; $auth = 'aucune'; $nomCle = ''; $jeton = '';
        if (isset($spec['servers'][0]['url']) && is_string($spec['servers'][0]['url'])) {
            $base = (string)$spec['servers'][0]['url'];
            foreach ((array)($spec['servers'][0]['variables'] ?? []) as $k => $v) $base = str_replace('{' . $k . '}', (string)($v['default'] ?? ''), $base);
            $base = self::absolue($base, $specUrl);
        } elseif (isset($spec['host']) && is_string($spec['host'])) {
            $schemes = (array)($spec['schemes'] ?? ['https']);
            $base = (in_array('https', $schemes, true) ? 'https' : (string)($schemes[0] ?? 'https')) . '://' . $spec['host'] . (string)($spec['basePath'] ?? '');
        }
        foreach ((array)($spec['components']['securitySchemes'] ?? $spec['securityDefinitions'] ?? []) as $sc) {
            if (!is_array($sc)) continue;
            $t = strtolower((string)($sc['type'] ?? ''));
            if ($t === 'apikey' && in_array($sc['in'] ?? '', ['header', 'query'], true) && preg_match('/^[A-Za-z0-9_.\-]{1,60}$/', (string)($sc['name'] ?? ''))) {
                $auth = $sc['in'] === 'header' ? 'cle_entete' : 'cle_parametre'; $nomCle = (string)$sc['name']; break;
            }
            if ($t === 'http' && strtolower((string)($sc['scheme'] ?? '')) === 'bearer') { $auth = 'bearer'; break; }
            if (($t === 'http' && strtolower((string)($sc['scheme'] ?? '')) === 'basic') || $t === 'basic') { $auth = 'basic'; break; }
            if ($t === 'oauth2') {
                $tu = (string)($sc['flows']['clientCredentials']['tokenUrl'] ?? (($sc['flow'] ?? '') === 'application' ? ($sc['tokenUrl'] ?? '') : ''));
                if ($tu !== '') { $auth = 'oauth2'; $jeton = self::absolue($tu, $specUrl); break; }
            }
        }
        return ['base' => mb_substr($base, 0, 500), 'auth' => $auth, 'nom_cle' => $nomCle, 'token_url' => mb_substr($jeton, 0, 500)];
    }

    // ── Interne ──────────────────────────────────────────────────────────────

    /** Une suggestion, avec ce que la sécurité en dit déjà (domaine permis ? du catalogue ?). */
    private static function item(string $source, array $x): array
    {
        $url = $x['u'];
        $p = $url !== '' ? parse_url($url) : null;
        $hote = $p ? (string)ApiSecurite::hoteNormalise((string)($p['host'] ?? '')) : '';
        $https = $p && strtolower((string)($p['scheme'] ?? '')) === 'https';
        [$src, $refus] = $hote !== '' ? ApiSecurite::hoteAutorise($hote) : [null, null];
        return [
            'source' => $source, 'id' => $x['i'], 'nom' => $x['t'], 'editeur' => $x['p'], 'description' => $x['d'], 'categories' => $x['c'],
            'url' => $url, 'doc' => $x['o'], 'acces' => $x['a'], 'spec' => $x['s'] !== '', 'auth_connue' => $x['au'] !== 'aucune' ? $x['au'] : null,
            'hote' => $hote, 'https' => $https, 'catalogue' => $src === 'catalogue', 'autorise' => $src !== null && $https,
            'refus' => $hote === '' ? null : (!$https ? 'Pas de HTTPS : refusée par Larka.' : $refus),
        ];
    }

    /** Accès tel que l'écrivent les listes usuelles (public-apis : No, apiKey, OAuth…). */
    private static function acces(string $a): string
    {
        return ['no' => 'Sans clé', 'none' => 'Sans clé', 'apikey' => 'Clé requise', 'oauth' => 'OAuth', 'x-mashape-key' => 'Clé requise', 'user-agent' => 'En-tête User-Agent']
            [strtolower(trim($a))] ?? $a;
    }

    private static function propre(string $t, int $n): string
    {
        return mb_substr(trim(preg_replace('/\s+/u', ' ', strip_tags(preg_replace('/[\x00-\x1f\x7f]/u', ' ', $t)))), 0, $n);
    }

    /** Adresse https affichable (sinon vide) ; une adresse http est gardée pour être signalée, jamais suivie. */
    private static function adresse(string $u, string $defaut): string
    {
        $u = trim($u);
        return preg_match('#^https?://[^\s"<>\\\\]{3,500}$#i', $u) ? $u : $defaut;
    }

    private static function absolue(string $h, string $base): string
    {
        $h = trim($h);
        if ($h === '') return '';
        if (preg_match('#^https?://#i', $h)) return $h;
        $b = parse_url($base);
        if (!$b || empty($b['host'])) return '';
        $racine = 'https://' . $b['host'] . (isset($b['port']) ? ':' . (int)$b['port'] : '');
        if (str_starts_with($h, '//')) return 'https:' . $h;
        if (str_starts_with($h, '/')) return $racine . $h;
        $dir = preg_replace('#/[^/]*$#', '/', (string)($b['path'] ?? '/'));
        return $racine . $dir . $h;
    }

    private static function titreAdresse(string $u): string
    {
        $p = parse_url($u);
        return trim((string)($p['host'] ?? '') . rtrim((string)($p['path'] ?? ''), '/'));
    }

    /** Index d'une source non paginée, gardé 24 h. */
    private static function index(array $s, string $org): array
    {
        $f = self::fichierCache($s['url']);
        if (is_file($f) && filemtime($f) > time() - self::CACHE) {
            $c = json_decode((string)file_get_contents($f), true);
            if (is_array($c) && ($c['format'] ?? '') === $s['format'] && is_array($c['index'] ?? null)) return $c['index'];
        }
        [$corps, $type, $finale, $err] = self::brut($s['url'], $org, self::TAILLE[$s['format']] ?? self::TAILLE_DEFAUT);
        if ($err !== null) throw new RuntimeException('Source injoignable : ' . $err);
        [$fo, $j] = self::reconnaitre($corps, $type, $finale);
        if ($fo !== $s['format']) throw new RuntimeException('La source ne publie plus sa liste au format attendu (' . self::FORMATS[$s['format']] . ').');
        $index = self::indexer($s['format'], $j, $s['url']);
        if ($s['format'] === 'opendatasoft') {
            // Catalogue paginé par 100 : jusqu'à 1 000 jeux de données.
            $total = min(1000, (int)($j['total_count'] ?? 0));
            for ($off = 100; $off < $total; $off += 100) {
                $suite = preg_replace('/([?&])offset=\d+/', '$1', $s['url']);
                $jj = self::json($suite . (str_contains($suite, '?') ? '&' : '?') . 'offset=' . $off, $org, self::TAILLE_DEFAUT);
                $index = array_merge($index, self::indexer('opendatasoft', $jj, $s['url']));
            }
        }
        @file_put_contents($f, json_encode(['format' => $s['format'], 'index' => $index], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), LOCK_EX);
        @chmod($f, 0600);
        return $index;
    }

    private static function fichierCache(string $url): string
    {
        $dir = dirname(__DIR__) . '/data/cache';
        if (!is_dir($dir)) @mkdir($dir, 0700, true);
        return $dir . '/source-api-' . substr(hash('sha256', $url), 0, 24) . '.json';
    }

    /** Document JSON d'une source, lu en JSON strict (redirections suivies, chacune revérifiée). */
    private static function json(string $url, string $org, int $max): array
    {
        [$corps, $type, , $err] = self::brut($url, $org, $max);
        if ($err !== null) throw new RuntimeException('Source injoignable : ' . $err);
        $j = self::jsonDe($corps, $type);
        if ($j === null) throw new RuntimeException('Source : JSON attendu (' . ($type !== '' ? mb_substr($type, 0, 60) : 'sans type') . ').');
        return $j;
    }

    /**
     * Téléchargement brut : redirections suivies (3 au plus, HTTPS, chacune revérifiée par la politique réseau).
     * @return array{0: string, 1: string, 2: string, 3: ?string} [corps, type, adresse finale, erreur]
     */
    private static function brut(string $url, string $org, int $max): array
    {
        require_once __DIR__ . '/ApiOrg.php';
        for ($i = 0; $i <= 3; $i++) {
            $r = ApiOrg::telecharger($url, $org, $max);
            if ($r['erreur'] !== null) return ['', '', $url, $r['erreur']];
            if (in_array($r['code'], [301, 302, 303, 307, 308], true) && $r['redirection'] !== '') {
                $suite = self::absolue($r['redirection'], $url);
                if (strtolower((string)parse_url($suite, PHP_URL_SCHEME)) !== 'https') return ['', '', $url, 'redirection vers une adresse non HTTPS refusée'];
                $url = $suite;
                continue;
            }
            if ($r['code'] !== 200) return ['', '', $url, self::raisonHttp($r['code'], $r['corps'])];
            if (strlen($r['corps']) >= $max) return ['', '', $url, 'réponse trop volumineuse'];
            if (!mb_check_encoding($r['corps'], 'UTF-8')) $r['corps'] = mb_convert_encoding($r['corps'], 'UTF-8', 'Windows-1252');
            return [$r['corps'], $r['type'], $url, null];
        }
        return ['', '', $url, 'trop de redirections'];
    }

    /** Racine d'un portail Opendatasoft (https://hôte[:port]) depuis l'adresse de son catalogue. */
    private static function racineOds(string $url): string
    {
        $p = parse_url($url);
        return 'https://' . ($p['host'] ?? '') . (isset($p['port']) ? ':' . (int)$p['port'] : '');
    }

    /**
     * Page générée pour un jeu de données Opendatasoft, à partir de la liste de ses champs :
     * nombre de lignes à afficher, tri sur un champ numérique, chiffres clés, graphique, tableau.
     * Validée par ApiPage::valider ; null si rien d'utilisable.
     */
    public static function pageOds(array $ds): ?array
    {
        require_once __DIR__ . '/ApiPage.php';
        $id = (string)($ds['dataset_id'] ?? '');
        if (!preg_match('/^[A-Za-z0-9_@.-]{1,150}$/', $id)) return null;
        $m = (array)($ds['metas']['default'] ?? []);
        $champs = [];
        foreach ((array)($ds['fields'] ?? []) as $f) {
            if (!is_array($f) || !preg_match('/^[A-Za-z0-9_]{1,64}$/', (string)($f['name'] ?? ''))) continue;
            $t = (string)($f['type'] ?? 'text');
            if (in_array($t, ['geo_point_2d', 'geo_shape', 'file', 'json'], true)) continue;
            $champs[] = ['nom' => (string)$f['name'], 'lib' => self::propre((string)($f['label'] ?? $f['name']), 60) ?: (string)$f['name'], 'type' => $t];
        }
        if (!$champs) return null;
        // Mesure : un champ numérique qui n'est ni un rang, ni un code, ni une coordonnée ; libellé : un nom plutôt qu'une catégorie.
        $ordonner = function (array $l, string $bon, string $mauvais): array {
            usort($l, fn($a, $b) => (preg_match($mauvais, $a['nom']) <=> preg_match($mauvais, $b['nom'])) ?: (preg_match($bon, $b['nom']) <=> preg_match($bon, $a['nom'])));
            return $l;
        };
        $nums = $ordonner(array_values(array_filter($champs, fn($c) => in_array($c['type'], ['int', 'double'], true))),
            '/trafic|total|valeur|value|nombre|nb_|count|montant|prix|consommation|quantite|volume|frequentation|population|mesure/i',
            '/^(id|rang|rank|ordre|code|cp|code_postal|annee|year|num|numero|lat|lon|latitude|longitude|x|y)$|_id$|^id_|code/i');
        $dates = array_values(array_filter($champs, fn($c) => in_array($c['type'], ['date', 'datetime'], true)));
        $textes = $ordonner(array_values(array_filter($champs, fn($c) => $c['type'] === 'text')),
            '/nom|name|station|libelle|label|titre|title|commune|ville|gare|lieu|site/i', '/^(id|code|uuid)$|_id$|url|lien/i');
        $dec = fn(array $c) => $c['type'] === 'int' ? 0 : 2;
        $titre = self::propre((string)($m['title'] ?? $id), 80);
        $vars = [['cle' => 'lignes', 'libelle' => 'Lignes', 'type' => 'choix', 'valeurs' => ['20', '50', '100'], 'defaut' => '20']];
        $param = ['limit' => '{{lignes}}'];
        $tris = [];
        foreach (array_slice($nums, 0, 8) as $c) $tris[] = ['libelle' => $c['lib'] . ' (décroissant)', 'valeur' => $c['nom'] . ' desc'];
        foreach (array_slice($nums, 0, 3) as $c) $tris[] = ['libelle' => $c['lib'] . ' (croissant)', 'valeur' => $c['nom'] . ' asc'];
        foreach (array_slice($dates, 0, 3) as $c) $tris[] = ['libelle' => $c['lib'] . ' (plus récent)', 'valeur' => $c['nom'] . ' desc'];
        if ($tris) {
            $vars[] = ['cle' => 'tri', 'libelle' => 'Trier par', 'type' => 'choix', 'valeurs' => $tris, 'defaut' => $tris[0]['libelle']];
            $param['order_by'] = '{{tri}}';
        }
        $blocs = [];
        $ind = [['libelle' => 'Lignes affichées', 'agregat' => 'nombre', 'chemin' => '', 'format' => 'entier']];
        if ($nums) {
            $n = $nums[0];
            $ind[] = ['libelle' => $n['lib'] . ' — total', 'agregat' => 'somme', 'chemin' => $n['nom'], 'format' => 'nombre', 'decimales' => $dec($n)];
            $ind[] = ['libelle' => $n['lib'] . ' — moyenne', 'agregat' => 'moyenne', 'chemin' => $n['nom'], 'format' => 'nombre', 'decimales' => $dec($n) ?: 1];
            $ind[] = ['libelle' => $n['lib'] . ' — maximum', 'agregat' => 'max', 'chemin' => $n['nom'], 'format' => 'nombre', 'decimales' => $dec($n)];
        }
        $blocs[] = ['type' => 'statistiques', 'titre' => '', 'requete' => 'donnees', 'liste' => 'results', 'indicateurs' => $ind];
        if ($nums && ($dates || $textes)) {
            $x = $dates[0] ?? $textes[0];
            $blocs[] = ['type' => 'graphique', 'titre' => $nums[0]['lib'] . ' par ' . mb_strtolower($x['lib']), 'requete' => 'donnees', 'liste' => 'results',
                        'forme' => $dates ? 'courbe' : 'barres_horizontales', 'x' => $x['nom'], 'format_x' => $dates ? 'date' : 'texte', 'max' => 100,
                        'series' => array_map(fn($c) => ['chemin' => $c['nom'], 'libelle' => $c['lib']], array_slice($nums, 0, $dates ? 3 : 1))];
        }
        $cols = [];
        foreach (array_slice($champs, 0, 8) as $c) {
            $col = ['chemin' => $c['nom'], 'libelle' => $c['lib']];
            if (in_array($c['type'], ['int', 'double'], true)) $col['format'] = 'nombre';
            if (in_array($c['type'], ['date', 'datetime'], true)) $col['format'] = 'date';
            $cols[] = $col;
        }
        $blocs[] = ['type' => 'tableau', 'titre' => 'Données', 'requete' => 'donnees', 'liste' => 'results', 'max' => 100, 'colonnes' => $cols];
        $page = ['format' => 'api-page/1', 'titre' => $titre !== '' ? $titre : $id, 'icone' => 'database',
                 'description' => self::propre(html_entity_decode(strip_tags((string)($m['description'] ?? '')), ENT_QUOTES | ENT_HTML5, 'UTF-8'), 240),
                 'variables' => $vars,
                 'requetes' => [['cle' => 'donnees', 'methode' => 'GET', 'chemin' => '/catalog/datasets/' . $id . '/records', 'parametres' => $param]],
                 'blocs' => $blocs];
        [$ok] = ApiPage::valider($page);
        return $ok;
    }

    /** Code HTTP d'échec, expliqué quand il est parlant. */
    private static function raisonHttp(int $code, string $corps): string
    {
        $cf = stripos($corps, 'cloudflare') !== false;
        return 'HTTP ' . $code . match (true) {
            in_array($code, [521, 522, 523, 524, 530], true) => ' (site hors ligne : son serveur ne répond pas derrière Cloudflare — à réessayer plus tard)',
            in_array($code, [403, 503], true) && ($cf || stripos($corps, 'captcha') !== false || stripos($corps, 'challenge') !== false) => ' (le site bloque les lectures automatiques : protection anti-robot)',
            $code === 401 || $code === 403 => ' (accès refusé : compte ou autorisation exigés)',
            $code === 404 => ' (introuvable)',
            $code === 429 => ' (trop de demandes : à réessayer plus tard)',
            $code >= 500 => ' (erreur du site)',
            default => '',
        };
    }

    /**
     * Portail développeur Gravitee (application JavaScript) : sa liste est servie par l'API du portail.
     * @return list<string> adresses à essayer (l'adresse du portail est gardée après « #portail= » pour les liens de documentation)
     */
    private static function pistesGravitee(string $html, string $url, string $org): array
    {
        $p = parse_url($url);
        $racine = 'https://' . $p['host'] . (isset($p['port']) ? ':' . (int)$p['port'] : '');
        if (!preg_match('/gravitee|gio-|\/catalog\/(all|api)/i', $html . ' ' . (string)($p['path'] ?? ''))) return [];
        $bases = [];
        foreach (['/assets/config.json', '/constants.json', '/next/assets/config.json'] as $c) {
            [$corps, $type, , $err] = self::brut($racine . $c, $org, 200000);
            $j = $err === null ? self::jsonDe($corps, $type) : null;
            $b = is_array($j) ? (string)($j['baseURL'] ?? $j['baseUrl'] ?? $j['portalApiUrl'] ?? '') : '';
            if ($b !== '') $bases[] = rtrim(self::absolue($b, $racine . '/'), '/');
        }
        $bases[] = $racine . '/portal/environments/DEFAULT';
        $bases[] = $racine . '/api/portal/environments/DEFAULT';
        $out = [];
        foreach (array_unique($bases) as $b) {
            if (!preg_match('#/environments/[^/]+$#', $b)) $b .= '/environments/DEFAULT';
            $out[] = $b . '/apis?page=1&size=100#portail=' . $racine;
        }
        return $out;
    }

    // ── Pages web et Markdown : lus comme du texte, jamais exécutés ──────────

    /** Document HTML analysé sans réseau ni exécution (libxml) ; scripts, styles et menus retirés. */
    private static function dom(string $html): array
    {
        $html = mb_strcut($html, 0, 4000000);
        $dom = new DOMDocument();
        $avant = libxml_use_internal_errors(true);
        $dom->loadHTML('<?xml encoding="UTF-8">' . $html, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING | LIBXML_COMPACT);
        libxml_clear_errors();
        libxml_use_internal_errors($avant);
        return [$dom, new DOMXPath($dom)];
    }

    /** Fiches d'API d'une page web : le groupe d'éléments semblables qui se répète le plus (nom, description, lien, adresse). */
    public static function page(string $html, string $url): array
    {
        [$dom, $xp] = self::dom($html);
        $retirer = [];
        foreach ($xp->query('//script|//style|//noscript|//template|//svg|//nav|//header|//footer|//form') as $n) $retirer[] = $n;
        foreach ($retirer as $n) if ($n->parentNode) $n->parentNode->removeChild($n);
        $sig = function (?DOMNode $n): string {
            if (!$n instanceof DOMElement) return '';
            $cl = preg_split('/\s+/', trim(preg_replace('/\d+/', '', $n->getAttribute('class'))), -1, PREG_SPLIT_NO_EMPTY);
            sort($cl);
            return $n->nodeName . ($cl ? '.' . implode('.', array_slice($cl, 0, 3)) : '');
        };
        $groupes = [];
        $n = 0;
        foreach ($xp->query('//body//*[self::article or self::li or self::div or self::section or self::tr or self::dl][.//a[@href]]') as $el) {
            if (++$n > 6000) break;
            $len = mb_strlen(trim(preg_replace('/\s+/u', ' ', $el->textContent)));
            if ($len < 8 || $len > 3000) continue;
            $groupes[$sig($el) . '<' . $sig($el->parentNode)][] = $el;
        }
        $meilleur = null; $score = 0;
        foreach ($groupes as $g) {
            if (count($g) < 3) continue;
            $titres = []; $texte = 0; $avecTitre = 0;
            foreach ($g as $el) {
                $t = self::titreFiche($xp, $el);
                $titres[] = mb_strtolower($t);
                if ($t !== '') $avecTitre++;
                $texte += min(400, mb_strlen(trim(preg_replace('/\s+/u', ' ', $el->textContent))));
            }
            if (count(array_unique($titres)) < 0.6 * count($g) || $avecTitre < 0.8 * count($g)) continue;
            $moy = $texte / count($g);
            if ($moy < 25) continue;   // menus, listes de liens courts
            $sc = count($g) * $moy * ($xp->query('.//h1|.//h2|.//h3|.//h4|.//h5|.//h6', $g[0])->length ? 1.5 : 1);
            if ($sc > $score) { $score = $sc; $meilleur = $g; }
        }
        if (!$meilleur) return [];
        $out = [];
        foreach (array_slice($meilleur, 0, 3000) as $k => $el) {
            $t = self::titreFiche($xp, $el);
            $texte = self::texte($el);
            $doc = '';
            $lienTitre = $xp->query('(.//h1|.//h2|.//h3|.//h4|.//h5|.//h6)//a[@href] | (.//h1|.//h2|.//h3|.//h4|.//h5|.//h6)/ancestor::a[@href]', $el);
            foreach ($lienTitre->length ? $lienTitre : $xp->query('.//a[@href]', $el) as $a) {
                $h = trim($a->getAttribute('href'));
                if ($h === '' || $h[0] === '#' || preg_match('/^(javascript|mailto|data|tel):/i', $h)) continue;
                $doc = self::absolue($h, $url); break;
            }
            $desc = '';
            foreach ($xp->query('.//p', $el) as $pp) {
                $d = self::texte($pp);
                if (mb_strlen($d) > 10 && $d !== $t) { $desc = $d; break; }
            }
            if ($desc === '') $desc = trim(mb_substr(str_replace($t, '', $texte), 0, 300));
            $cats = [];
            foreach ($xp->query('.//*[contains(@class,"tag") or contains(@class,"categor") or contains(@class,"badge") or contains(@class,"chip")]', $el) as $c) {
                $ct = self::texte($c);
                if ($ct !== '' && mb_strlen($ct) <= 40 && $ct !== $t) $cats[] = $ct;
                if (count($cats) >= 3) break;
            }
            $acces = '';
            foreach ($xp->query('.//a|.//button', $el) as $a) {
                if (preg_match('/demander l.acc[eè]s|request access|souscri|subscribe|habilitation/iu', $a->textContent)) { $acces = 'Accès sur demande'; break; }
            }
            $out[] = ['i' => $doc !== '' ? $doc . '#' . $k : (string)$k, 't' => $t, 'd' => $desc, 'c' => $cats, 'u' => self::adresseDansTexte($texte, $doc), 'o' => $doc, 'a' => $acces];
        }
        return $out;
    }

    /** Texte d'un élément, avec un espace entre ses morceaux (un bloc ne colle pas au suivant). */
    private static function texte(DOMNode $n): string
    {
        $t = [];
        foreach ((new DOMXPath($n->ownerDocument))->query('.//text()', $n) as $x) $t[] = $x->nodeValue;
        return trim(preg_replace('/\s+/u', ' ', implode(' ', $t)));
    }

    private static function titreFiche(DOMXPath $xp, DOMElement $el): string
    {
        foreach (['.//h1|.//h2|.//h3|.//h4|.//h5|.//h6', './/a[normalize-space(.)!=""]', './/strong|.//b|.//dt|.//th'] as $q) {
            $n = $xp->query($q, $el)->item(0);
            if ($n) { $t = self::texte($n); if ($t !== '' && mb_strlen($t) <= 150) return $t; }
        }
        return '';
    }

    /** Adresse d'API écrite dans le texte d'une fiche (« url_prod:api.exemple.fr », « https://api… », « api.exemple.fr »). */
    private static function adresseDansTexte(string $t, string $doc): string
    {
        $hote = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+';
        foreach (['url_prod', 'prod', 'base_?url', 'api_?url', 'endpoint', 'url'] as $cle) {
            if (preg_match('#\b' . $cle . '\s*[:=]\s*(https?://)?(' . $hote . ')(/[^\s"<>]*)?#i', $t, $m)) return 'https://' . strtolower($m[2]) . ($m[3] ?? '');
        }
        $docHote = strtolower((string)parse_url($doc, PHP_URL_HOST));
        if (preg_match_all('#https://(' . $hote . ')(/[^\s"<>]*)?#i', $t, $mm, PREG_SET_ORDER)) {
            foreach ($mm as $m) if (strtolower($m[1]) !== $docHote && stripos($m[1], 'api') !== false) return 'https://' . strtolower($m[1]) . ($m[2] ?? '');
        }
        if (preg_match('#\b(api[a-z0-9-]*\.' . $hote . ')\b#i', $t, $m)) return 'https://' . strtolower($m[1]);
        return '';
    }

    /**
     * Pistes d'une page web sans fiches : liens déclarés (api-catalog, service-desc, JSON),
     * puis adresses écrites dans le TEXTE de ses scripts (jamais exécutés).
     */
    private static function pistes(string $html, string $url, string $org): array
    {
        [, $xp] = self::dom($html);
        $out = [];
        $ajouter = function (string $u) use (&$out, $url) {
            if (preg_match('/\$\{|\{\{|[{}]/', $u)) return;   // adresse construite par le script (gabarit) : illisible sans l'exécuter
            $u = self::absolue(html_entity_decode($u, ENT_QUOTES | ENT_HTML5, 'UTF-8'), $url);
            if ($u === '' || strtolower((string)parse_url($u, PHP_URL_SCHEME)) !== 'https' || in_array($u, $out, true) || rtrim($u, '/') === rtrim($url, '/')) return;
            if (preg_match('#(googleapis|gstatic|googletagmanager|google-analytics|doubleclick|facebook|twitter|sentry|cloudflareinsights|unpkg\.com|jsdelivr|cdnjs|w3\.org|schema\.org|reactjs\.org|fontawesome|hotjar|matomo|plausible)#i', $u)) return;
            if (preg_match('#\.(js|css|png|jpe?g|gif|svg|ico|woff2?|ttf|map|webp)(\?|$)#i', $u)) return;
            $out[] = $u;
        };
        foreach ($xp->query('//link[@href][contains(@rel,"api-catalog") or contains(@rel,"service-desc") or contains(@type,"json")]|//a[@href][contains(@href,".json") or contains(@href,"openapi") or contains(@href,"swagger")]') as $l) $ajouter($l->getAttribute('href'));
        $textes = [];
        foreach ($xp->query('//script[not(@src)]') as $sc) $textes[] = $sc->textContent;
        // Scripts de la page et morceaux préchargés (applications Vue, React, Nuxt…) : lus comme du texte.
        $n = 0; $total = 0; $vus = [];
        foreach ($xp->query('//script[@src]|//link[@href][contains(@rel,"modulepreload") or (contains(@rel,"preload") and @as="script")]') as $sc) {
            if ($n >= 12 || $total > 12000000) break;
            $src = self::absolue($sc->getAttribute($sc->nodeName === 'link' ? 'href' : 'src'), $url);
            if ($src === '' || isset($vus[$src]) || preg_match('#(googletagmanager|google-analytics|cloudflareinsights|hotjar|matomo|plausible|recaptcha|stripe)#i', $src)) continue;
            $vus[$src] = true; $n++;
            [$corps, , , $err] = self::brut($src, $org, 6000000);
            if ($err === null) { $textes[] = $corps; $total += strlen($corps); }
        }
        $cands = [];
        foreach ($textes as $t) {
            preg_match_all('#["\'`](https://[^"\'`\s<>\\\\]{6,300}|/[A-Za-z0-9_\-./]{2,200}\.json|/api/[A-Za-z0-9_\-./]{1,200})["\'`]#', $t, $m);
            foreach ($m[1] as $u) {
                $sc = (preg_match('/\.json(\?|$)/i', $u) ? 3 : 0) + (preg_match('#/(api|entries|catalog|apis|services|data)\b#i', $u) ? 2 : 0) + (stripos($u, 'api') !== false ? 1 : 0);
                // Racine d'un service sur le même domaine que la page, ou en « api. » (adresse de base d'une application).
                if ($sc === 0 && preg_match('#^https://([^/:]+)(?::\d+)?/?$#', $u, $ru)) {
                    $hp = strtolower((string)parse_url($url, PHP_URL_HOST));
                    $base = implode('.', array_slice(explode('.', $hp), -2));
                    if (str_starts_with(strtolower($ru[1]), 'api.') || strtolower($ru[1]) === $hp || str_ends_with(strtolower($ru[1]), '.' . $base)) $sc = 1;
                }
                if ($sc > 0) $cands[$u] = max($cands[$u] ?? 0, $sc);
            }
        }
        arsort($cands);
        foreach (array_keys($cands) as $u) $ajouter((string)$u);
        // Racine d'un service (« https://api.site.fr/ ») : chemins usuels d'une liste d'API.
        foreach ($out as $u) {
            $pu = parse_url($u);
            $chemin = rtrim((string)($pu['path'] ?? ''), '/');
            if (isset($pu['query']) || !($chemin === '' || $chemin === '/api' || (str_starts_with((string)($pu['host'] ?? ''), 'api.') && substr_count($chemin, '/') <= 1 && !str_contains($chemin, '.')))) continue;
            $r = 'https://' . $pu['host'] . (isset($pu['port']) ? ':' . (int)$pu['port'] : '') . ($chemin === '/api' ? '' : $chemin);
            foreach (['/api/all', '/api/apis', '/apis', '/api/v1/apis', '/all', '/api/list'] as $c) $ajouter($r . $c);
        }
        return array_slice($out, 0, 24);
    }

    /** API d'une liste Markdown : tableaux (| [Nom](lien) | Description | Auth |…) et listes (- [Nom](lien) - description), par titre de section. */
    public static function markdown(string $md): array
    {
        $out = []; $cat = ''; $cols = null; $ignorer = false;
        foreach (preg_split('/\R/', mb_strcut($md, 0, 4000000)) as $l) {
            if (preg_match('/^\s{0,3}#{1,4}\s+(.+?)\s*#*\s*$/', $l, $m)) {
                $cat = self::sansMarkdown($m[1]); $cols = null;
                $ignorer = (bool)preg_match('/^(index|contents|table of contents|sommaire|license|licence|contributing|contribute|contributors|related|see also|footnotes|credits|sponsors?|support)$/i', trim($cat));
                continue;
            }
            if ($ignorer) continue;
            if (preg_match('/^\s*\|(.+)\|\s*$/', $l, $m)) {
                $cells = array_map('trim', explode('|', $m[1]));
                if (preg_match('/^:?-{2,}:?$/', $cells[0] ?? '')) continue;                 // ligne de séparation
                if (!str_contains($l, '](')) { $cols = array_map(fn($c) => strtolower(self::sansMarkdown($c)), $cells); continue; }   // en-tête
                $nomCol = 0; $lien = '';
                foreach ($cells as $k => $c) if (preg_match('/\[([^\]]+)\]\((https?:[^)\s]+)\)/', $c, $lm)) { $nomCol = $k; $lien = $lm[2]; break; }
                if ($lien === '') continue;
                $col = fn(array $noms) => ($cols && ($k = array_search(true, array_map(fn($c) => in_array($c, $noms, true), $cols), true)) !== false) ? ($cells[$k] ?? '') : '';
                $desc = $col(['description', 'desc', 'résumé', 'about']) ?: ($cells[$nomCol + 1] ?? '');
                $out[] = ['i' => $lien . '#' . count($out), 't' => self::sansMarkdown($cells[$nomCol]), 'd' => self::sansMarkdown($desc), 'c' => $cat !== '' ? [$cat] : [],
                          'o' => $lien, 'a' => self::acces(self::sansMarkdown($col(['auth', 'authentication', 'accès', 'acces']))), 'u' => ''];
                continue;
            }
            if (preg_match('/^\s*[-*+]\s+\[([^\]]+)\]\((https?:[^)\s]+)\)\s*(?:[-–—:]\s*)?(.*)$/u', $l, $m)) {
                $out[] = ['i' => $m[2] . '#' . count($out), 't' => self::sansMarkdown($m[1]), 'd' => self::sansMarkdown($m[3]), 'c' => $cat !== '' ? [$cat] : [], 'o' => $m[2], 'a' => '', 'u' => ''];
            }
        }
        return $out;
    }

    private static function sansMarkdown(string $t): string
    {
        $t = preg_replace('/!\[[^\]]*\]\([^)]*\)/', '', $t);           // images
        $t = preg_replace('/\[([^\]]*)\]\([^)]*\)/', '$1', $t);         // liens
        $t = preg_replace('/[*_`~]+/', '', $t);
        return trim(preg_replace('/\s+/u', ' ', strip_tags($t)));
    }
}

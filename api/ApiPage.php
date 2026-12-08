<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Pages d'API (format déclaratif « api-page/1 »)
 *
 * Chaque API ajoutée dans Configuration → API reçoit une page, dans le menu des
 * comptes autorisés. La page est DÉCRITE en JSON, comme un module d'extension
 * déclaratif : aucun code n'est fourni, c'est Larka qui exécute les requêtes et
 * dessine. Une page est générée à la création de l'API (requête d'essai +
 * réponse brute) ; une personne la complète ensuite :
 *
 *   {
 *     "format": "api-page/1",
 *     "titre": "Observations météo",
 *     "icone": "plug",
 *     "description": "Texte d'introduction (facultatif)",
 *     "variables": [                     ← champs saisis en haut de la page
 *       { "cle": "station", "libelle": "Station", "type": "texte", "defaut": "47091001" }
 *     ],
 *     "requetes": [                      ← appels à l'API, {{variable}} remplacées
 *       { "cle": "obs", "methode": "GET", "chemin": "/station/{{station}}",
 *         "parametres": { "format": "json", "jour": "{{date}}" } }
 *     ],
 *     "blocs": [                         ← ce qui s'affiche, dans l'ordre
 *       { "type": "texte",   "contenu": "…" },
 *       { "type": "valeurs", "requete": "obs", "base": "0",
 *         "champs": [ { "chemin": "t", "libelle": "Température", "unite": "°C", "format": "nombre" } ] },
 *       { "type": "tableau", "requete": "obs", "liste": "data.items",
 *         "colonnes": [ { "chemin": "nom", "libelle": "Nom" } ], "max": 100 },
 *       { "type": "brut",    "requete": "obs" }
 *     ]
 *   }
 *
 * Adresse appelée : celle de DÉMO de l'API tant qu'elle est en mode démo (si
 * elle en a une), sinon l'adresse réelle. L'authentification est appliquée par
 * Larka (jamais écrite dans la page). Chaque appel passe par la politique
 * réseau de l'organisation (ApiOrg::requete).
 */

declare(strict_types=1);

require_once __DIR__ . '/ApiOrg.php';
require_once __DIR__ . '/ApiSecurite.php';

final class ApiPage
{
    public const FORMAT = 'api-page/1';
    public const TYPES_VARIABLE = ['texte', 'nombre', 'date', 'choix'];
    public const METHODES = ['GET', 'POST'];
    public const TYPES_BLOC = ['texte', 'valeurs', 'tableau', 'graphique', 'statistiques', 'brut', 'carte'];
    public const FORMES = ['courbe', 'aire', 'barres', 'barres_horizontales', 'secteurs', 'anneau'];
    public const AGREGATS = ['nombre', 'somme', 'moyenne', 'min', 'max', 'premier', 'dernier'];
    public const FORMATS_STAT = ['nombre', 'entier', 'monnaie', 'pourcentage', 'duree'];
    public const CALCULS = ['moyenne', 'ecart', 'somme', 'min', 'max'];
    public const FORMATS_VALEUR = ['texte', 'nombre', 'date', 'oui_non', 'heure', 'delai', 'duree'];
    public const MAX = ['variables' => 16, 'requetes' => 8, 'blocs' => 20, 'champs' => 30, 'parametres' => 30, 'taille' => 60000];
    /** En-têtes que la page ne peut pas poser : Larka les gère (authentification, transport). */
    public const ENTETES_INTERDITS = ['authorization', 'proxy-authorization', 'host', 'cookie', 'content-length', 'transfer-encoding', 'connection', 'te', 'upgrade'];

    /** Page générée à la création d'une API : la requête d'essai et sa réponse brute. */
    public static function parDefaut(array $api): array
    {
        return [
            'format' => self::FORMAT,
            'titre' => (string)($api['nom'] ?? 'API'),
            'icone' => 'plug',
            'description' => 'Page générée à la création de l\'API. Complétez-la dans Configuration → API → Page : variables, requêtes, valeurs et tableaux.',
            'variables' => [],
            'requetes' => [['cle' => 'principale', 'methode' => 'GET', 'chemin' => (string)($api['chemin_test'] ?? ''), 'parametres' => []]],
            'blocs' => [['type' => 'brut', 'requete' => 'principale', 'titre' => 'Réponse de l\'API']],
        ];
    }

    /** JSON strict : toute clé non prévue est une erreur (pas d'option inconnue ignorée en silence). */
    public const CLES = [
        'variable'   => ['cle', 'libelle', 'type', 'obligatoire', 'exemple', 'valeurs', 'correspondances', 'defaut', 'masquee', 'defaut_depuis'],
        'valeur'     => ['libelle', 'valeur', 'valeurs'],
        'requete'    => ['cle', 'methode', 'chemin', 'parametres', 'entetes', 'corps', 'api', 'si'],
        'bloc'       => ['type', 'titre', 'si', 'requete'],
        'texte'      => ['contenu'],
        'brut'       => [],
        'valeurs'    => ['base', 'champs'],
        'tableau'    => ['liste', 'colonnes', 'max'],
        'champ'      => ['chemin', 'libelle', 'unite', 'format', 'couleur'],
        'carte'      => ['liste', 'lat', 'lon', 'libelle', 'info', 'action', 'hauteur', 'zoom', 'trace', 'couleur', 'pointer', 'centre'],
        'pointeur'   => ['libelle', 'variable', 'texte'],
        'action'     => ['variable', 'chemin'],
        'graphique'  => ['liste', 'forme', 'x', 'format_x', 'series', 'max', 'historique', 'fuseau_x', 'format', 'unite', 'decimales', 'regrouper'],
        'statistiques' => ['liste', 'indicateurs', 'historique', 'fuseau_x', 'format', 'unite', 'decimales'],
        'serie'      => ['chemin', 'libelle', 'couleur', 'requete', 'liste', 'x', 'fuseau_x', 'masquer', 'si', 'connect', 'calcul', 'de', 'ecart'],
        'indicateur' => ['libelle', 'agregat', 'chemin', 'connect', 'couleur', 'requete', 'liste', 'format', 'unite', 'decimales'],
        'si'         => ['variable', 'valeurs', 'rempli'],
    ];

    private static function inconnues($x, string $quoi, string $o, array &$e): void
    {
        if (!is_array($x) || array_is_list($x) && $x !== []) return;
        foreach (array_keys($x) as $k) {
            if (!in_array($k, self::CLES[$quoi], true)) $e[] = "$o : clé « $k » inconnue" . (self::CLES[$quoi] ? ' (permises : ' . implode(', ', self::CLES[$quoi]) . ')' : '') . '.';
        }
    }

    private static function cle($v): bool { return is_string($v) && preg_match('/^[a-z][a-z0-9_]{0,39}$/', $v) === 1; }
    private static function chemin($v): bool { return is_string($v) && preg_match('/^[A-Za-z0-9_\-\[\]]+(\.[A-Za-z0-9_\-\[\]]+)*$|^$/', $v) === 1 && strlen($v) <= 200; }
    private static function libelle($v, int $max = 120): string { return mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]/u', '', (string)$v)), 0, $max); }

    /**
     * Valide et normalise une description de page.
     * @return array{0: ?array, 1: list<string>} [page normalisée | null, erreurs]
     */
    /**
     * @param ?array $alias  page d'un module : alias des API qu'il déclare (« owm » => …) ;
     *                       chaque requête doit alors en nommer un dans « api ».
     */
    public static function valider($p, ?array $alias = null): array
    {
        $e = [];
        if (is_string($p)) {
            if (strlen($p) > self::MAX['taille']) return [null, ['Description trop longue (60 000 caractères au plus).']];
            $p = json_decode($p, true, 32);
            if (!is_array($p)) return [null, ['JSON invalide : ' . json_last_error_msg() . '.']];
        }
        if (!is_array($p)) return [null, ['Description de page attendue (objet JSON).']];
        if (($p['format'] ?? self::FORMAT) !== self::FORMAT) $e[] = 'format : « ' . self::FORMAT . ' » attendu.';
        $connus = ['format', 'titre', 'icone', 'description', 'variables', 'requetes', 'blocs'];
        foreach (array_keys($p) as $k) if (!in_array($k, $connus, true)) $e[] = "clé « $k » inconnue (attendues : " . implode(', ', $connus) . ').';
        $out = ['format' => self::FORMAT];
        $out['titre'] = self::libelle($p['titre'] ?? '', 60);
        if ($out['titre'] === '') $e[] = 'titre : obligatoire.';
        $out['icone'] = is_string($p['icone'] ?? null) && preg_match('/^[a-z0-9-]{1,40}$/', $p['icone']) ? $p['icone'] : 'plug';
        $out['description'] = mb_substr(trim((string)($p['description'] ?? '')), 0, 2000);

        // Variables
        $vars = [];
        $listeV = $p['variables'] ?? [];
        if (!is_array($listeV) || count($listeV) > self::MAX['variables']) { $e[] = 'variables : liste de ' . self::MAX['variables'] . ' au plus.'; $listeV = []; }
        foreach (array_values($listeV) as $i => $v) {
            $o = 'variables[' . $i . ']';
            if (!is_array($v)) { $e[] = "$o : objet attendu."; continue; }
            self::inconnues($v, 'variable', $o, $e);
            if (!self::cle($v['cle'] ?? null)) { $e[] = "$o.cle : minuscules, chiffres et _ (commence par une lettre)."; continue; }
            if (isset($vars[$v['cle']])) { $e[] = "$o.cle : « {$v['cle']} » déjà utilisée."; continue; }
            $type = $v['type'] ?? 'texte';
            if (!in_array($type, self::TYPES_VARIABLE, true)) { $e[] = "$o.type : " . implode(', ', self::TYPES_VARIABLE) . '.'; continue; }
            $n = ['cle' => $v['cle'], 'libelle' => self::libelle($v['libelle'] ?? $v['cle'], 60), 'type' => $type, 'obligatoire' => !empty($v['obligatoire'])];
            if (isset($v['exemple'])) $n['exemple'] = self::libelle($v['exemple'], 80);   // texte grisé du champ (ex. « Toulouse, FR »)
            // Variable choisie ailleurs (clic sur une carte) : pas de champ affiché.
            if (!empty($v['masquee'])) $n['masquee'] = true;
            // Vide : prise dans la réponse d'une requête précédente (« requete.chemin »), ex. le premier arrêt trouvé.
            if (isset($v['defaut_depuis'])) {
                if (!is_string($v['defaut_depuis']) || !preg_match('/^[a-z][a-z0-9_]{0,39}(\.[A-Za-z0-9_\-\[\]]+)+$/', $v['defaut_depuis']) || strlen($v['defaut_depuis']) > 200) {
                    $e[] = "$o.defaut_depuis : « requete.chemin.dans.la.reponse » attendu."; continue;
                }
                $n['defaut_depuis'] = $v['defaut_depuis'];
            }
            if ($type === 'choix') {
                // Une valeur est un libellé, ou {libelle, valeur} (ce qui part dans la requête),
                // ou {libelle, valeurs: {cle: …}} (une valeur par usage : {{variable.cle}}).
                $vals = []; $corr = [];
                foreach (array_values((array)($v['valeurs'] ?? [])) as $j => $x) {
                    if (is_array($x)) {
                        self::inconnues($x, 'valeur', "$o.valeurs[$j]", $e);
                        $lib = self::libelle($x['libelle'] ?? '', 100);
                        if ($lib === '') { $e[] = "$o.valeurs[$j].libelle : obligatoire."; continue 2; }
                        if (isset($x['valeurs']) && is_array($x['valeurs'])) {
                            $m = [];
                            foreach ($x['valeurs'] as $k => $val) {
                                if (!is_string($k) || !preg_match('/^[a-z][a-z0-9_]{0,30}$/', $k) || !is_scalar($val)) { $e[] = "$o.valeurs[$j].valeurs : {cle: valeur} (clés en minuscules)."; continue 3; }
                                $m[$k] = mb_substr((string)$val, 0, 200);
                            }
                            $corr[$lib] = $m;
                        } elseif (array_key_exists('valeur', $x) && is_scalar($x['valeur'])) {
                            $corr[$lib] = mb_substr((string)$x['valeur'], 0, 200);
                        }
                        $vals[] = $lib;
                    } else {
                        $lib = self::libelle($x, 100);
                        if ($lib !== '') $vals[] = $lib;
                    }
                }
                if (!$vals || count($vals) > 50) { $e[] = "$o.valeurs : 1 à 50 valeurs pour un choix."; continue; }
                // Forme enregistrée (libellés + correspondances à part) : relue telle quelle.
                if (is_array($v['correspondances'] ?? null)) {
                    foreach ($v['correspondances'] as $lib => $c) {
                        if (!in_array((string)$lib, $vals, true)) { $e[] = "$o.correspondances : « $lib » n'est pas une des valeurs."; continue 2; }
                        if (is_scalar($c)) { $corr[(string)$lib] = mb_substr((string)$c, 0, 200); continue; }
                        if (!is_array($c)) { $e[] = "$o.correspondances.$lib : valeur ou {cle: valeur} attendu."; continue 2; }
                        $m = [];
                        foreach ($c as $k => $val) {
                            if (!is_string($k) || !preg_match('/^[a-z][a-z0-9_]{0,30}$/', $k) || !is_scalar($val)) { $e[] = "$o.correspondances.$lib : {cle: valeur} (clés en minuscules)."; continue 3; }
                            $m[$k] = mb_substr((string)$val, 0, 200);
                        }
                        $corr[(string)$lib] = $m;
                    }
                }
                $n['valeurs'] = $vals;
                if ($corr) $n['correspondances'] = $corr;
            }
            if (array_key_exists('defaut', $v)) {
                [$d, $err] = self::valeurVariable($n, $v['defaut']);
                if ($err !== null) $e[] = "$o.defaut : $err"; else $n['defaut'] = $d;
            }
            $vars[$n['cle']] = $n;
        }
        $out['variables'] = array_values($vars);

        // Requêtes
        $reqs = [];
        $listeR = $p['requetes'] ?? [];
        if (!is_array($listeR) || !$listeR || count($listeR) > self::MAX['requetes']) { $e[] = 'requetes : 1 à ' . self::MAX['requetes'] . ' requêtes.'; $listeR = []; }
        foreach (array_values($listeR) as $i => $r) {
            $o = 'requetes[' . $i . ']';
            if (!is_array($r)) { $e[] = "$o : objet attendu."; continue; }
            self::inconnues($r, 'requete', $o, $e);
            if (!self::cle($r['cle'] ?? null)) { $e[] = "$o.cle : minuscules, chiffres et _."; continue; }
            if (isset($reqs[$r['cle']]) || isset($vars[$r['cle']])) { $e[] = "$o.cle : « {$r['cle']} » déjà utilisée (requête ou variable)."; continue; }
            $m = strtoupper((string)($r['methode'] ?? 'GET'));
            if (!in_array($m, self::METHODES, true)) { $e[] = "$o.methode : GET ou POST."; continue; }
            $ch = (string)($r['chemin'] ?? '');
            if (strlen($ch) > 300 || preg_match('#^[a-z][a-z0-9+.-]*:#i', $ch) || str_starts_with($ch, '//') || preg_match('/[\s\x00-\x1f\x7f#\\@]/', $ch)
                || preg_match('#(^|/)\.\.?(/|\?|$)#', $ch) || preg_match('/%2e|%2f|%5c/i', $ch)) {
                $e[] = "$o.chemin : chemin relatif à l'adresse de l'API (ex. /v1/mesures/{{station}}), sans « .. » ni adresse complète.";
                continue;
            }
            $n = ['cle' => $r['cle'], 'methode' => $m, 'chemin' => $ch, 'parametres' => [], 'entetes' => []];
            // Requête faite seulement si une variable est remplie (ou a l'une des valeurs) : ex. l'étape « via ».
            if (isset($r['si'])) {
                $siR = self::validerSi($r['si'], $vars, "$o.si", $e);
                if ($siR === null) continue;
                $n['si'] = $siR;
            }
            // Requête vers une AUTRE API de l'organisation (son adresse, son authentification) : id ou nom,
            // ramené à l'id à l'enregistrement (routes/api-org.php).
            if ($alias !== null) {
                $a = (string)($r['api'] ?? '');
                if (!isset($alias[$a])) { $e[] = "$o.api : une des API déclarées par le module (" . implode(', ', array_keys($alias)) . ').'; continue; }
                $n['api'] = $a;
            } elseif (isset($r['api']) && $r['api'] !== '') {
                $a = self::libelle($r['api'], 80);
                if ($a === '') { $e[] = "$o.api : identifiant ou nom d'une API de l'organisation attendu."; continue; }
                $n['api'] = $a;
            }
            // Aucune clé en clair dans une page (elle serait envoyée au navigateur avec la description) :
            // la clé se règle dans Configuration → API, chiffrée, et Larka l'ajoute lui-même.
            if (str_contains($ch, '?') && ($sens = ApiSecurite::parametreSensibleDans((string)substr($ch, strpos($ch, '?') + 1))) !== null) {
                $e[] = "$o.chemin : le paramètre « $sens » ressemble à une clé — elle se règle dans Configuration → API (champ « Clé », chiffré), jamais dans une page."; continue;
            }
            $params = $r['parametres'] ?? [];
            if (!is_array($params) || count($params) > self::MAX['parametres']) { $e[] = "$o.parametres : objet de " . self::MAX['parametres'] . ' entrées au plus.'; continue; }
            foreach ($params as $k => $val) {
                if (!is_string($k) || !preg_match('/^[A-Za-z0-9_.\-\[\]]{1,60}$/', $k)) { $e[] = "$o.parametres : nom « $k » invalide."; continue 2; }
                if (!is_scalar($val)) { $e[] = "$o.parametres.$k : texte ou nombre attendu."; continue 2; }
                if (ApiSecurite::nomSensible($k) && ApiSecurite::valeurEnDur((string)$val)) {
                    $e[] = "$o.parametres.$k : valeur écrite en dur dans un paramètre de clé — la clé se règle dans Configuration → API (chiffrée), jamais dans une page."; continue 2;
                }
                $n['parametres'][$k] = mb_substr((string)$val, 0, 500);
            }
            $ent = $r['entetes'] ?? [];
            if (!is_array($ent) || count($ent) > 10) { $e[] = "$o.entetes : objet de 10 entrées au plus."; continue; }
            foreach ($ent as $k => $val) {
                if (!is_string($k) || !preg_match('/^[A-Za-z0-9\-]{1,60}$/', $k) || in_array(strtolower($k), self::ENTETES_INTERDITS, true)) {
                    $e[] = "$o.entetes : « $k » interdit (l'authentification est appliquée par Larka)."; continue 2;
                }
                if (!is_scalar($val) || preg_match('/[\r\n\x00]/', (string)$val)) { $e[] = "$o.entetes.$k : valeur sur une ligne attendue."; continue 2; }
                if (ApiSecurite::nomSensible($k) && ApiSecurite::valeurEnDur((string)$val)) {
                    $e[] = "$o.entetes.$k : clé écrite en dur dans une page — elle se règle dans Configuration → API (chiffrée)."; continue 2;
                }
                $n['entetes'][$k] = mb_substr((string)$val, 0, 300);
            }
            if ($m === 'POST' && array_key_exists('corps', $r)) {
                $c = json_encode($r['corps'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                if ($c === false || strlen($c) > 10000) { $e[] = "$o.corps : objet JSON de 10 000 caractères au plus."; continue; }
                $n['corps'] = $r['corps'];
            }
            // Variables citées : doivent exister.
            $texte = $ch . ' ' . json_encode([$n['parametres'], $n['entetes'], $n['corps'] ?? null], JSON_UNESCAPED_UNICODE);
            preg_match_all(self::MOTIF, $texte, $mm, PREG_SET_ORDER);
            foreach ($mm as $x) {
                if (($x[2] ?? '') === '') { if (!isset($vars[$x[1]])) $e[] = "$o : variable « {{{$x[1]}}} » non déclarée dans « variables »."; }
                elseif (isset($vars[$x[1]])) {
                    // {{variable.cle}} : la valeur « cle » du choix retenu.
                    $sous = substr($x[2], 1);
                    $corr = $vars[$x[1]]['correspondances'] ?? [];
                    foreach ($vars[$x[1]]['valeurs'] ?? [] as $lib) {
                        if (!is_array($corr[$lib] ?? null) || !array_key_exists($sous, $corr[$lib])) { $e[] = "$o : « {{{$x[1]}{$x[2]}}} » — chaque valeur du choix « {$x[1]} » doit donner « $sous » (valeurs: {…})."; break; }
                    }
                }
                elseif (!isset($reqs[$x[1]])) $e[] = "$o : « {{{$x[1]}{$x[2]}}} » — « {$x[1]} » doit être une requête déclarée AVANT celle-ci (valeur reprise de sa réponse).";
            }
            $reqs[$n['cle']] = $n;
        }
        $out['requetes'] = array_values($reqs);

        // Blocs
        $blocs = [];
        $listeB = $p['blocs'] ?? [];
        if (!is_array($listeB) || !$listeB || count($listeB) > self::MAX['blocs']) { $e[] = 'blocs : 1 à ' . self::MAX['blocs'] . ' blocs.'; $listeB = []; }
        foreach (array_values($listeB) as $i => $b) {
            $o = 'blocs[' . $i . ']';
            if (!is_array($b)) { $e[] = "$o : objet attendu."; continue; }
            $type = $b['type'] ?? '';
            if (!in_array($type, self::TYPES_BLOC, true)) { $e[] = "$o.type : " . implode(', ', self::TYPES_BLOC) . '.'; continue; }
            foreach (array_keys($b) as $k) {
                if (!in_array($k, self::CLES['bloc'], true) && !in_array($k, self::CLES[$type], true)) {
                    $e[] = "$o : clé « $k » inconnue pour un bloc « $type » (permises : " . implode(', ', array_merge(self::CLES['bloc'], self::CLES[$type])) . ').';
                }
            }
            $n = ['type' => $type, 'titre' => self::libelle($b['titre'] ?? '', 120)];
            if (isset($b['si'])) {
                $si = self::validerSi($b['si'], $vars, "$o.si", $e);
                if ($si === null) continue;
                $n['si'] = $si;
            }
            if ($type === 'texte') {
                $n['contenu'] = mb_substr(trim((string)($b['contenu'] ?? '')), 0, 4000);
                $blocs[] = $n; continue;
            }
            // Graphique ou indicateurs sur les seuls points Larka Connect : pas de requête d'API.
            $seulConnect = in_array($type, ['graphique', 'statistiques'], true) && ($b['requete'] ?? '') === '' && self::sansRequeteDeBloc($b, $type);
            if (!$seulConnect && !isset($reqs[$b['requete'] ?? ''])) { $e[] = "$o.requete : clé d'une requête déclarée attendue" . (in_array($type, ['graphique', 'statistiques'], true) ? ' (ou des séries qui portent chacune leur « requete » ou « connect »).' : '.'); continue; }
            $n['requete'] = $seulConnect ? '' : $b['requete'];
            if ($type === 'brut') { $blocs[] = $n; continue; }
            if ($type === 'carte') {
                // Points d'une liste (latitude, longitude, libellé) sur un fond de carte servi par Larka ;
                // un clic peut choisir une variable (ex. l'arrêt dont on veut les prochains passages).
                // trace : coordonnées GeoJSON [[lon, lat], …] de chaque élément (tracé d'un trajet) ; couleur : RRGGBB de l'élément.
                foreach (['liste', 'lat', 'lon', 'libelle', 'info', 'trace', 'couleur'] as $k) {
                    $x = (string)($b[$k] ?? '');
                    if (!self::chemin($x) || (in_array($k, ['lat', 'lon'], true) && $x === '' && (string)($b['trace'] ?? '') === '')) { $e[] = "$o.$k : chemin pointé attendu."; continue 2; }
                    $n[$k] = $x;
                }
                if (isset($b['action'])) {
                    $a = $b['action'];
                    self::inconnues($a, 'action', "$o.action", $e);
                    if (!is_array($a) || !isset($vars[$a['variable'] ?? '']) || !self::chemin($a['chemin'] ?? null) || ($a['chemin'] ?? '') === '') {
                        $e[] = "$o.action : {variable: clé d'une variable déclarée, chemin: valeur à lui donner} attendu."; continue;
                    }
                    if ($vars[$a['variable']]['type'] !== 'texte') { $e[] = "$o.action.variable : variable de type texte attendue."; continue; }
                    $n['action'] = ['variable' => $a['variable'], 'chemin' => $a['chemin']];
                }
                // Pointer sur la carte : un clic donne « lon;lat » à la variable choisie (départ, arrivée…), et un texte lisible à « texte ».
                if (isset($b['pointer'])) {
                    $pt = $b['pointer'];
                    if (!is_array($pt) || !array_is_list($pt) || !$pt || count($pt) > 4) { $e[] = "$o.pointer : 1 à 4 [{libelle, variable, texte}]."; continue; }
                    $n['pointer'] = [];
                    foreach ($pt as $j => $x) {
                        self::inconnues($x, 'pointeur', "$o.pointer[$j]", $e);
                        if (!is_array($x) || !isset($vars[$x['variable'] ?? '']) || $vars[$x['variable']]['type'] !== 'texte'
                            || (isset($x['texte']) && (!isset($vars[$x['texte']]) || $vars[$x['texte']]['type'] !== 'texte'))) {
                            $e[] = "$o.pointer[$j] : {libelle, variable (texte), texte (variable texte, facultatif)} attendu."; continue 2;
                        }
                        $n['pointer'][] = ['libelle' => self::libelle($x['libelle'] ?? $x['variable'], 30), 'variable' => $x['variable']] + (isset($x['texte']) ? ['texte' => $x['texte']] : []);
                    }
                }
                if (isset($b['centre'])) {
                    $c = $b['centre'];
                    if (!is_array($c) || count($c) !== 2 || !is_numeric($c[0] ?? null) || !is_numeric($c[1] ?? null) || abs((float)$c[0]) > 90 || abs((float)$c[1]) > 180) { $e[] = "$o.centre : [latitude, longitude]."; continue; }
                    $n['centre'] = [(float)$c[0], (float)$c[1]];
                }
                $n['hauteur'] = max(200, min(800, (int)($b['hauteur'] ?? 380)));
                $n['zoom'] = max(3, min(18, (int)($b['zoom'] ?? 14)));
                $blocs[] = $n; continue;
            }
            if ($type === 'graphique' || $type === 'statistiques') {
                [$g, $err] = self::validerGraphique($b, $type, $o, array_keys($reqs), $vars);
                if ($err) { array_push($e, ...$err); continue; }
                $blocs[] = $n + $g; continue;
            }
            $base = (string)($b[$type === 'tableau' ? 'liste' : 'base'] ?? '');
            if (!self::chemin($base)) { $e[] = "$o." . ($type === 'tableau' ? 'liste' : 'base') . ' : chemin pointé (ex. data.items) attendu.'; continue; }
            $n[$type === 'tableau' ? 'liste' : 'base'] = $base;
            $cols = $b[$type === 'tableau' ? 'colonnes' : 'champs'] ?? [];
            if (!is_array($cols) || !$cols || count($cols) > self::MAX['champs']) { $e[] = "$o : 1 à " . self::MAX['champs'] . ' ' . ($type === 'tableau' ? 'colonnes' : 'champs') . '.'; continue; }
            $lst = [];
            foreach (array_values($cols) as $j => $c) {
                if (is_string($c)) $c = ['chemin' => $c];
                self::inconnues($c, 'champ', "{$o}[$j]", $e);
                if (!is_array($c) || !self::chemin($c['chemin'] ?? null) || ($c['chemin'] ?? '') === '') { $e[] = "$o[$j].chemin : chemin pointé attendu."; continue 2; }
                $f = $c['format'] ?? 'texte';
                if (!in_array($f, self::FORMATS_VALEUR, true)) { $e[] = "$o[$j].format : " . implode(', ', self::FORMATS_VALEUR) . '.'; continue 2; }
                $col = ['chemin' => $c['chemin'], 'libelle' => self::libelle($c['libelle'] ?? $c['chemin'], 60), 'unite' => self::libelle($c['unite'] ?? '', 20), 'format' => $f];
                // Pastille colorée : chemin d'une couleur (#RRGGBB ou RRGGBB) dans la même ligne (ex. couleur d'une ligne de métro).
                if (isset($c['couleur'])) {
                    if (!self::chemin($c['couleur']) || $c['couleur'] === '') { $e[] = "$o[$j].couleur : chemin pointé attendu."; continue 2; }
                    $col['couleur'] = $c['couleur'];
                }
                $lst[] = $col;
            }
            $n[$type === 'tableau' ? 'colonnes' : 'champs'] = $lst;
            if ($type === 'tableau') $n['max'] = max(1, min(500, (int)($b['max'] ?? 100)));
            $blocs[] = $n;
        }
        $out['blocs'] = $blocs;
        return [$e ? null : $out, $e];
    }

    /**
     * Graphique : séries lues dans la réponse, de deux façons —
     *   liste d'éléments : « liste » (chemin du tableau), « x » et « series[].chemin » relatifs à
     *   chaque élément (prévisions OpenWeatherMap : list[].dt_txt, list[].main.temp) ;
     *   colonnes : pas de « liste », « x » et « series[].chemin » désignent des tableaux
     *   parallèles (Open-Meteo : hourly.time, hourly.temperature_2m).
     * Statistiques : indicateurs calculés sur une liste (nombre, somme, moyenne, min, max, premier, dernier).
     */
    /**
     * Le bloc se passe de « requete » : chaque série (ou indicateur) dit d'où elle vient —
     * un point Larka Connect, sa propre requête, ou l'écart entre deux autres séries.
     */
    private static function sansRequeteDeBloc(array $b, string $type): bool
    {
        $l = $b[$type === 'statistiques' ? 'indicateurs' : 'series'] ?? [];
        if (!is_array($l) || !$l) return false;
        foreach ($l as $x) {
            if (!is_array($x)) return false;
            if (isset($x['connect']) || isset($x['ecart']) || isset($x['calcul'])) continue;
            if (($x['requete'] ?? '') !== '') continue;
            return false;
        }
        return true;
    }

    /**
     * Affichage conditionnel d'un bloc ou d'une série : {variable, valeurs: [libellés du choix]}.
     * Rien n'est demandé de plus à l'API : l'écran masque ou montre.
     */
    private static function validerSi($si, array $vars, string $o, array &$e): ?array
    {
        // Plusieurs conditions (toutes requises) : [ {variable, rempli}, {variable, valeurs} … ].
        if (is_array($si) && array_is_list($si) && $si !== []) {
            if (count($si) > 4) { $e[] = "$o : 4 conditions au plus."; return null; }
            $tous = [];
            foreach ($si as $k => $x) { $c = self::validerSi($x, $vars, "{$o}[$k]", $e); if ($c === null) return null; $tous[] = $c; }
            return ['tous' => $tous];
        }
        self::inconnues($si, 'si', $o, $e);
        $cle = is_array($si) ? (string)($si['variable'] ?? '') : '';
        // { variable, rempli: true|false } : selon que la variable a une valeur ou non (tout type).
        if (is_array($si) && array_key_exists('rempli', $si)) {
            if (!isset($vars[$cle]) || isset($si['valeurs'])) { $e[] = "$o : {variable: variable déclarée, rempli: true ou false} attendu."; return null; }
            return ['variable' => $cle, 'rempli' => (bool)$si['rempli']];
        }
        if (!isset($vars[$cle]) || $vars[$cle]['type'] !== 'choix') { $e[] = "$o.variable : une variable de type « choix » déclarée."; return null; }
        $vals = array_values(array_map('strval', (array)($si['valeurs'] ?? [])));
        if (!$vals || array_diff($vals, $vars[$cle]['valeurs'])) { $e[] = "$o.valeurs : une ou plusieurs valeurs du choix « $cle » (" . implode(', ', $vars[$cle]['valeurs']) . ').'; return null; }
        return ['variable' => $cle, 'valeurs' => $vals];
    }

    /** Identifiant d'un point Larka Connect (entier positif), ou null. */
    private static function pointConnect($v): ?int
    {
        return (is_int($v) || (is_string($v) && ctype_digit($v))) && (int)$v > 0 && (int)$v < 2147483647 ? (int)$v : null;
    }

    /** Points Larka Connect cités par une page (pour vérifier qu'ils existent). */
    public static function pointsConnect(array $page): array
    {
        $ids = [];
        foreach ($page['blocs'] ?? [] as $b) {
            foreach (array_merge($b['series'] ?? [], $b['indicateurs'] ?? []) as $x) if (!empty($x['connect'])) $ids[(int)$x['connect']] = true;
        }
        return array_keys($ids);
    }

    private static function validerGraphique(array $b, string $type, string $o, array $requetes = [], array $vars = []): array
    {
        $e = [];
        $seulConnect = ($b['requete'] ?? '') === '' && self::sansRequeteDeBloc($b, $type);
        // Source propre à une série ou à un indicateur (fusion de plusieurs réponses) : requête déclarée.
        $source = function (array $x, string $q) use (&$e, $requetes): ?array {
            $rq = (string)($x['requete'] ?? '');
            if ($rq === '') return null;
            if (!in_array($rq, $requetes, true)) { $e[] = "$q.requete : « $rq » n'est pas une requête déclarée."; return null; }
            $l = (string)($x['liste'] ?? '');
            if (!self::chemin($l)) { $e[] = "$q.liste : chemin pointé attendu."; return null; }
            return ['requete' => $rq, 'liste' => $l];
        };
        // Mesures Larka Connect : période lue quand l'axe ne vient pas de l'API (heures), fuseau des dates de l'API.
        $hist = max(1, min(24 * 31, (int)($b['historique'] ?? 24)));
        $fz = (string)($b['fuseau_x'] ?? 'local');
        if (!in_array($fz, ['local', 'utc'], true)) $e[] = "$o.fuseau_x : local ou utc.";
        $commun = ['historique' => $hist, 'fuseau_x' => $fz];
        $liste = (string)($b['liste'] ?? '');
        if (!self::chemin($liste)) $e[] = "$o.liste : chemin pointé attendu.";
        $fmt = function (array $x, string $q) use (&$e): array {
            $f = (string)($x['format'] ?? 'nombre');
            if (!in_array($f, self::FORMATS_STAT, true)) { $e[] = "$q.format : " . implode(', ', self::FORMATS_STAT) . '.'; $f = 'nombre'; }
            return ['format' => $f, 'unite' => self::libelle($x['unite'] ?? '', 20), 'decimales' => max(0, min(4, (int)($x['decimales'] ?? 1)))];
        };
        $couleur = fn($c) => is_string($c) && preg_match('/^#[0-9a-fA-F]{6}$/', $c) ? strtolower($c) : null;
        if ($type === 'statistiques') {
            $inds = $b['indicateurs'] ?? [];
            if (!is_array($inds) || !$inds || count($inds) > 12) return [null, ["$o.indicateurs : 1 à 12 indicateurs."]];
            $out = [];
            foreach (array_values($inds) as $j => $i) {
                $q = "$o.indicateurs[$j]";
                if (!is_array($i)) { $e[] = "$q : objet attendu."; continue; }
                self::inconnues($i, 'indicateur', $q, $e);
                $ag = (string)($i['agregat'] ?? 'nombre');
                if (!in_array($ag, self::AGREGATS, true)) { $e[] = "$q.agregat : " . implode(', ', self::AGREGATS) . '.'; continue; }
                if (isset($i['connect'])) {
                    $pt = self::pointConnect($i['connect']);
                    if ($pt === null) { $e[] = "$q.connect : identifiant du point Larka Connect attendu (nombre)."; continue; }
                    $out[] = ['libelle' => self::libelle($i['libelle'] ?? '', 60) ?: 'Indicateur ' . ($j + 1), 'agregat' => $ag, 'connect' => $pt,
                              'couleur' => $couleur($i['couleur'] ?? null)] + $fmt($i, $q);
                    continue;
                }
                $ch = (string)($i['chemin'] ?? '');
                // Chemin vide : les éléments de la liste sont eux-mêmes les valeurs (tableau de nombres).
                $listeI = (string)($i['liste'] ?? $liste);
                if (!self::chemin($ch) || ($ag !== 'nombre' && $ch === '' && $listeI === '')) { $e[] = "$q.chemin : chemin de la valeur dans chaque élément attendu (vide si la liste est un tableau de nombres)."; continue; }
                $out[] = ['libelle' => self::libelle($i['libelle'] ?? '', 60) ?: 'Indicateur ' . ($j + 1), 'agregat' => $ag, 'chemin' => $ch,
                          'couleur' => $couleur($i['couleur'] ?? null)] + ($source($i, $q) ?? []) + $fmt($i, $q);
            }
            return [$e ? null : ['liste' => $liste, 'indicateurs' => $out] + $commun, $e];
        }
        $forme = (string)($b['forme'] ?? 'courbe');
        if (!in_array($forme, self::FORMES, true)) $e[] = "$o.forme : " . implode(', ', self::FORMES) . '.';
        $x = (string)($b['x'] ?? '');
        if ($seulConnect) $x = '';
        elseif ($x === '' || !self::chemin($x)) $e[] = "$o.x : chemin des étiquettes (dates, noms) attendu.";
        $fx = (string)($b['format_x'] ?? 'texte');
        if (!in_array($fx, ['texte', 'date', 'heure', 'jour', 'date_heure'], true)) $e[] = "$o.format_x : texte, date, heure, jour, date_heure.";
        $series = $b['series'] ?? [];
        if (!is_array($series) || !$series || count($series) > 8) return [null, array_merge($e, ["$o.series : 1 à 8 séries [{chemin, libelle}]."])];
        $ss = [];
        foreach (array_values($series) as $j => $sr) {
            if (is_string($sr)) $sr = ['chemin' => $sr];
            self::inconnues($sr, 'serie', "$o.series[$j]", $e);
            if (is_array($sr) && isset($sr['connect'])) {
                $pt = self::pointConnect($sr['connect']);
                if ($pt === null) { $e[] = "$o.series[$j].connect : identifiant du point Larka Connect attendu (nombre)."; continue; }
                $ss[] = ['connect' => $pt, 'libelle' => self::libelle($sr['libelle'] ?? '', 60) ?: 'Point ' . $pt, 'couleur' => $couleur($sr['couleur'] ?? null)];
                continue;
            }
            $siS = null;
            if (is_array($sr) && isset($sr['si'])) { $siS = self::validerSi($sr['si'], $vars, "$o.series[$j].si", $e); if ($siS === null) continue; }
            // Série calculée : {calcul: moyenne|ecart|somme|min|max, de: [numéros de séries]} ; « ecart: [i, j] » en raccourci.
            if (is_array($sr) && isset($sr['ecart'])) $sr = ['calcul' => 'ecart', 'de' => $sr['ecart']] + $sr;
            if (is_array($sr) && isset($sr['calcul'])) {
                $calc = (string)$sr['calcul'];
                $de = $sr['de'] ?? null;
                if (!in_array($calc, self::CALCULS, true)) { $e[] = "$o.series[$j].calcul : " . implode(', ', self::CALCULS) . '.'; continue; }
                if (!is_array($de) || count($de) < 2 || count($de) > 8 || ($calc === 'ecart' && count($de) !== 2)
                    || array_filter($de, fn($k) => !is_int($k)) || count(array_unique($de)) !== count($de)) {
                    $e[] = "$o.series[$j].de : numéros (à partir de 0) d'autres séries du bloc — deux pour un écart, 2 à 8 sinon."; continue;
                }
                $lib = ['moyenne' => 'Moyenne', 'ecart' => 'Écart', 'somme' => 'Somme', 'min' => 'Minimum', 'max' => 'Maximum'][$calc];
                $ss[] = ['calcul' => $calc, 'de' => array_values($de), 'libelle' => self::libelle($sr['libelle'] ?? '', 60) ?: $lib,
                         'couleur' => $couleur($sr['couleur'] ?? null)] + (!empty($sr['masquer']) ? ['masquer' => true] : []) + ($siS ? ['si' => $siS] : []);
                continue;
            }
            // Regroupement : chemin vide = nombre d'éléments par valeur de « x », sinon somme du chemin.
            if (!is_array($sr) || !self::chemin($sr['chemin'] ?? null) || (($sr['chemin'] ?? '') === '' && empty($b['regrouper']))) { $e[] = "$o.series[$j].chemin : chemin attendu."; continue; }
            $n = ['chemin' => $sr['chemin'], 'libelle' => self::libelle($sr['libelle'] ?? $sr['chemin'], 60), 'couleur' => $couleur($sr['couleur'] ?? null)];
            $src = $source($sr, "$o.series[$j]");
            if ($src !== null) {
                // Série d'une autre réponse : son propre axe (x), posé sur celui du graphique par la date.
                $sx = (string)($sr['x'] ?? '');
                if ($sx === '' || !self::chemin($sx)) { $e[] = "$o.series[$j].x : chemin des dates de cette réponse attendu."; continue; }
                $sf = (string)($sr['fuseau_x'] ?? $fz);
                if (!in_array($sf, ['local', 'utc'], true)) { $e[] = "$o.series[$j].fuseau_x : local ou utc."; continue; }
                $n += $src + ['x' => $sx, 'fuseau_x' => $sf];
            }
            if (!empty($sr['masquer'])) $n['masquer'] = true;   // sert à un calcul, sans être tracée
            if ($siS) $n['si'] = $siS;
            $ss[] = $n;
        }
        if ($ss && !array_filter($ss, fn($x) => empty($x['masquer']))) $e[] = "$o.series : au moins une série visible (sans « masquer »).";
        // Calculs : sur des séries de données (pas sur d'autres calculs).
        foreach ($ss as $j => $sr) {
            if (!isset($sr['calcul'])) continue;
            foreach ($sr['de'] as $k) {
                if (!isset($ss[$k]) || isset($ss[$k]['calcul'])) $e[] = "$o.series[$j].de : la série n° $k n'existe pas ou est elle-même calculée.";
            }
        }
        if (in_array($forme, ['secteurs', 'anneau'], true) && count($ss) > 1) $e[] = "$o : un graphique en secteurs n'a qu'une série.";
        if (in_array($forme, ['secteurs', 'anneau'], true) && array_filter($ss, fn($x) => isset($x['connect']) || isset($x['calcul']))) $e[] = "$o : les mesures Larka Connect et les séries calculées se tracent en courbe, aire ou barres.";
        if (!empty($b['regrouper']) && array_filter($ss, fn($x) => isset($x['connect']) || isset($x['calcul']) || isset($x['requete']))) $e[] = "$o.regrouper : séries de la liste du bloc seulement.";
        return [$e ? null : ['liste' => $liste, 'forme' => $forme, 'x' => $x, 'format_x' => $fx, 'series' => $ss,
                             'max' => max(2, min(1000, (int)($b['max'] ?? 200)))] + (!empty($b['regrouper']) ? ['regrouper' => true] : []) + $commun + $fmt($b, $o), $e];
    }

    /** Condition « si » remplie ? $valeurs : valeurs envoyées ; libellés lus dans les saisies. */
    private static function siVrai(array $si, array $page, array $saisies, array $valeurs): bool
    {
        if (isset($si['tous'])) { foreach ($si['tous'] as $c) if (!self::siVrai($c, $page, $saisies, $valeurs)) return false; return true; }
        if (array_key_exists('rempli', $si)) {
            $v = $valeurs[$si['variable']] ?? '';
            $v = is_array($v) ? (string)($v[''] ?? '') : (string)$v;
            return ($v !== '') === $si['rempli'];
        }
        return in_array(self::saisieBrute($page, $saisies, $si['variable']), $si['valeurs'], true);
    }

    /** Libellé saisi (avant correspondance) d'une variable, ou son défaut. */
    private static function saisieBrute(array $page, array $saisies, string $cle): string
    {
        foreach ($page['variables'] as $v) if ($v['cle'] === $cle) return trim((string)(array_key_exists($cle, $saisies) && is_scalar($saisies[$cle]) ? $saisies[$cle] : ($v['defaut'] ?? '')));
        return '';
    }

    /** Valeur saisie pour une variable : contrôlée selon son type. @return array{0: string, 1: ?string} */
    public static function valeurVariable(array $v, $val): array
    {
        if ($val === null || (is_string($val) && trim($val) === '')) {
            return !empty($v['obligatoire']) ? ['', '« ' . $v['libelle'] . ' » est obligatoire.'] : ['', null];
        }
        if (!is_scalar($val)) return ['', 'valeur simple attendue.'];
        $s = trim((string)$val);
        switch ($v['type']) {
            case 'nombre':
                return is_numeric($s) && strlen($s) <= 30 ? [$s, null] : ['', '« ' . $v['libelle'] . ' » : nombre attendu.'];
            case 'date':
                return preg_match('/^\d{4}-\d{2}-\d{2}$/', $s) && checkdate((int)substr($s, 5, 2), (int)substr($s, 8, 2), (int)substr($s, 0, 4))
                    ? [$s, null] : ['', '« ' . $v['libelle'] . ' » : date AAAA-MM-JJ attendue.'];
            case 'choix':
                return in_array($s, $v['valeurs'] ?? [], true) ? [$s, null] : ['', '« ' . $v['libelle'] . ' » : valeur hors liste.'];
            default:
                return mb_strlen($s) <= 200 && !preg_match('/[\x00-\x1f\x7f]/', $s) ? [$s, null] : ['', '« ' . $v['libelle'] . ' » : texte d\'une ligne, 200 caractères au plus.'];
        }
    }

    /** {{variable}} ou {{requete.chemin.dans.sa.reponse}} (requête exécutée avant). */
    public const MOTIF = '/\{\{\s*([a-z][a-z0-9_]*)((?:\.[A-Za-z0-9_\-\[\]]+)*)\s*\}\}/';

    /** Valeur simple au bout d'un chemin pointé, ou null. */
    private static function lire($o, string $chemin)
    {
        foreach (explode('.', ltrim($chemin, '.')) as $k) {
            if ($k === '') continue;
            $k = preg_replace('/^\[(\d+)\]$/', '$1', $k);
            if (!is_array($o) || !array_key_exists($k, $o)) return null;
            $o = $o[$k];
        }
        return is_scalar($o) ? $o : null;
    }

    /**
     * Remplace les {{variables}} et les {{requete.chemin}} ; $encoder pour un segment de chemin.
     * $manque reçoit la première valeur reprise d'une réponse introuvable.
     */
    private static function remplacer(string $t, array $valeurs, bool $encoder, array $reponses = [], ?string &$manque = null): string
    {
        return preg_replace_callback(self::MOTIF, function ($m) use ($valeurs, $encoder, $reponses, &$manque) {
            if (($m[2] ?? '') === '') { $v = $valeurs[$m[1]] ?? ''; $v = is_array($v) ? (string)($v[''] ?? '') : (string)$v; }
            elseif (is_array($valeurs[$m[1]] ?? null)) $v = (string)($valeurs[$m[1]][substr($m[2], 1)] ?? '');
            else {
                $x = array_key_exists($m[1], $reponses) ? self::lire($reponses[$m[1]], $m[2]) : null;
                if ($x === null) { $manque ??= $m[1] . $m[2]; $x = ''; }
                // Valeur venue d'un service tiers : une ligne, sans caractère de contrôle (en-têtes).
                $v = is_bool($x) ? ($x ? 'true' : 'false') : mb_substr(preg_replace('/[\x00-\x1f\x7f]/u', '', (string)$x), 0, 500);
            }
            return $encoder ? rawurlencode($v) : $v;
        }, $t);
    }

    private static function remplacerProfond($x, array $valeurs, array $reponses = [], ?string &$manque = null)
    {
        if (is_string($x)) return self::remplacer($x, $valeurs, false, $reponses, $manque);
        if (is_array($x)) { foreach ($x as $k => $v) $x[$k] = self::remplacerProfond($v, $valeurs, $reponses, $manque); }
        return $x;
    }

    /** Exécutions de pages d'API en même temps : par compte, et pour toute l'organisation. */
    public const SIMULTANEES = ['compte' => 2, 'org' => 6];
    /** Durée totale d'une page (secondes) : au-delà, les requêtes suivantes ne partent pas. */
    public const DUREE_MAX = 40;
    private static array $verrous = [];

    /**
     * Prend une place d'exécution (fichiers verrous dans data/run/) pour ce compte et cette
     * organisation. Rend false si toutes sont prises : une page qui attend un service lent
     * occupe un processus du serveur, et sans borne quelques comptes suffiraient à le saturer.
     * Les places se libèrent à la fin de la requête.
     */
    public static function verrouiller(string $org, string $qui): bool
    {
        $dir = dirname(__DIR__) . '/data/run';
        if (!is_dir($dir)) @mkdir($dir, 0700, true);
        $pris = [];
        foreach (['compte' => $org . '|' . $qui, 'org' => $org] as $portee => $cle) {
            $ok = false;
            for ($i = 0; $i < self::SIMULTANEES[$portee]; $i++) {
                $h = @fopen($dir . '/api-' . $portee . '-' . substr(hash('sha256', $cle), 0, 24) . '-' . $i . '.lock', 'c');
                if ($h && flock($h, LOCK_EX | LOCK_NB)) { $pris[] = $h; $ok = true; break; }
                if ($h) fclose($h);
            }
            if (!$ok) { foreach ($pris as $h) { flock($h, LOCK_UN); fclose($h); } return false; }
        }
        array_push(self::$verrous, ...$pris);
        return true;
    }

    public static function deverrouiller(): void
    {
        foreach (self::$verrous as $h) { @flock($h, LOCK_UN); @fclose($h); }
        self::$verrous = [];
    }

    /** Adresse de base : démo tant que l'API est en mode démo (si elle en a une), sinon réelle. */
    public static function base(array $api): array
    {
        $demo = trim((string)($api['url_demo'] ?? ''));
        $enDemo = ($api['mode'] ?? 'demo') !== 'reel' && $demo !== '';
        return [$enDemo ? $demo : (string)$api['url'], $enDemo];
    }

    /**
     * Exécute les requêtes de la page avec les valeurs saisies.
     * @return array{demo: bool, base_hote: string, requetes: array<string, array>, erreurs: list<string>}
     */
    public static function executer(array $api, array $page, array $saisies, string $org): array
    {
        $valeurs = []; $erreurs = [];
        foreach ($page['variables'] as $v) {
            $brut = array_key_exists($v['cle'], $saisies) ? $saisies[$v['cle']] : ($v['defaut'] ?? '');
            [$val, $err] = self::valeurVariable($v, $brut);
            if ($err !== null) $erreurs[] = $err;
            // Choix : ce qui part dans la requête est la valeur associée au libellé retenu.
            $c = $v['correspondances'][$val] ?? null;
            $valeurs[$v['cle']] = is_array($c) ? $c + ['' => $val] : ($c ?? $val);
        }
        [$base, $demo] = self::base($api);
        $sortie = ['demo' => $demo, 'base_hote' => (string)parse_url($base, PHP_URL_HOST), 'requetes' => [], 'erreurs' => $erreurs];
        require_once __DIR__ . '/ApiSecurite.php';
        if ($erreurs) return $sortie;

        // Chaque API citée : adresse et jeton préparés une fois pour toute la page.
        $apis = [];
        $cible = function (?string $id) use ($api, $org, &$apis): array {
            $id = ($id === null || $id === '' || $id === ($api['id'] ?? null)) ? (string)($api['id'] ?? '') : $id;
            if (isset($apis[$id])) return $apis[$id];
            $e = $id === (string)($api['id'] ?? '') ? $api : ApiOrg::persoTrouver($org, $id);
            if (!$e) return $apis[$id] = ['erreur' => 'API de l\'organisation introuvable (supprimée ?).'];
            if (empty($e['actif'])) return $apis[$id] = ['erreur' => '« ' . ($e['nom'] ?? $id) . ' » est désactivée (Configuration → API).'];
            // Règles relues à chaque appel : HTTPS, domaine autorisé, risques acceptés.
            if (($bloc = ApiSecurite::blocage($e)) !== null) return $apis[$id] = ['erreur' => '« ' . ($e['nom'] ?? $id) . ' » : ' . $bloc];
            $auth = ApiOrg::preparerAuth($e, $org);
            $formes = ApiSecurite::formesSecretes($auth['secrets']);
            if ($auth['erreur'] !== null) return $apis[$id] = ['erreur' => ApiSecurite::masquer($auth['erreur'], $formes)];
            $base = self::base($e)[0];
            return $apis[$id] = ['api' => $e, 'base' => $base, 'auth' => $auth, 'formes' => $formes,
                                 'hote' => (string)ApiSecurite::hoteNormalise((string)parse_url($base, PHP_URL_HOST)),
                                 'port' => (int)(parse_url($base, PHP_URL_PORT) ?: 443)];
        };
        $reponses = [];
        $depuis = [];
        $debut = microtime(true);
        foreach ($page['variables'] as $v) if (!empty($v['defaut_depuis']) && ($valeurs[$v['cle']] ?? '') === '') $depuis[$v['cle']] = $v;
        foreach ($page['requetes'] as $r) {
            if (microtime(true) - $debut > self::DUREE_MAX) {
                $sortie['requetes'][$r['cle']] = ['ok' => false, 'erreur' => 'non appelée : la page dépasse ' . self::DUREE_MAX . ' s (services trop lents).'];
                continue;
            }
            // Variables vides reprises d'une réponse déjà reçue (contrôlées comme une saisie).
            foreach ($depuis as $k => $v) {
                [$req, $ch] = explode('.', $v['defaut_depuis'], 2);
                if (!array_key_exists($req, $reponses)) continue;
                $x = self::lire($reponses[$req], $ch);
                unset($depuis[$k]);
                if ($x === null) continue;
                [$val, $err] = self::valeurVariable($v, mb_substr(preg_replace('/[\x00-\x1f\x7f]/u', '', (string)$x), 0, 200));
                if ($err === null && $val !== '') { $valeurs[$k] = $val; $sortie['variables'][$k] = $val; }
            }
            if (isset($r['si']) && !self::siVrai($r['si'], $page, $saisies, $valeurs)) { $sortie['requetes'][$r['cle']] = ['ok' => false, 'ignoree' => true]; continue; }
            $c = $cible($r['api'] ?? null);
            if (isset($c['erreur'])) { $sortie['requetes'][$r['cle']] = ['ok' => false, 'erreur' => $c['erreur']]; continue; }
            $auth = $c['auth'];
            $manque = null;
            $url = rtrim($c['base'], '/');
            $ch = self::remplacer($r['chemin'], $valeurs, true, $reponses, $manque);
            if ($ch !== '') $url .= '/' . ltrim($ch, '/');
            $params = [];
            foreach ($r['parametres'] as $k => $v) {
                // Paramètre omis s'il est vide, ou si une variable qu'il cite est vide (ex. « {{jour}}T{{heure}} » sans date).
                if (preg_match_all(self::MOTIF, $v, $mm, PREG_SET_ORDER)) {
                    foreach ($mm as $x) {
                        if (($x[2] ?? '') !== '' || !array_key_exists($x[1], $valeurs)) continue;
                        $vv = $valeurs[$x[1]];
                        if ((is_array($vv) ? (string)($vv[''] ?? '') : (string)$vv) === '') continue 2;
                    }
                }
                $val = self::remplacer($v, $valeurs, false, $reponses, $manque);
                if ($val !== '') $params[$k] = $val;   // paramètre vide : omis
            }
            // Adresse affichée en cas d'échec : construite sans la clé (pas seulement masquée — une clé
            // courte, en dessous du seuil de masquage, y serait sinon lisible).
            $urlAffichee = $params ? $url . (str_contains($url, '?') ? '&' : '?') . http_build_query($params, '', '&', PHP_QUERY_RFC3986) : $url;
            $params += $auth['parametres'];
            if ($params) $url .= (str_contains($url, '?') ? '&' : '?') . http_build_query($params, '', '&', PHP_QUERY_RFC3986);
            $h = array_merge(['Accept: application/json, */*;q=0.5', 'User-Agent: Larka-API/1'], $auth['entetes']);
            foreach ($r['entetes'] as $k => $v) $h[] = $k . ': ' . self::remplacer($v, $valeurs, false, $reponses, $manque);
            $corps = null;
            if ($r['methode'] === 'POST') {
                $corps = json_encode(self::remplacerProfond($r['corps'] ?? new stdClass(), $valeurs, $reponses, $manque), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                $h[] = 'Content-Type: application/json';
            }
            if ($manque !== null) {
                $prec = $sortie['requetes'][strtok($manque, '.')] ?? null;
                $sortie['requetes'][$r['cle']] = ['ok' => false, 'erreur' => $prec !== null && empty($prec['ok'])
                    ? 'non appelée : « ' . $manque . ' » manque, la requête « ' . strtok($manque, '.') . ' » dont elle dépend a échoué — ' . ($prec['erreur'] ?? ('HTTP ' . ($prec['code'] ?? '?')))
                      . (isset($prec['adresse']) ? ' (adresse appelée : ' . $prec['adresse'] . ')' : '') . '.'
                    : 'non appelée : « ' . $manque . ' » absent de la réponse précédente (aucun résultat ?).'];
                continue;
            }
            // Défense en profondeur : l'adresse construite reste sur l'hôte et le port de l'API, en HTTPS.
            $pu = parse_url($url);
            if (!$pu || strtolower((string)($pu['scheme'] ?? '')) !== 'https' || ApiSecurite::hoteNormalise((string)($pu['host'] ?? '')) !== $c['hote']
                || (int)($pu['port'] ?? 443) !== $c['port'] || isset($pu['user']) || isset($pu['pass'])) {
                $sortie['requetes'][$r['cle']] = ['ok' => false, 'erreur' => 'non appelée : l\'adresse construite sort de l\'API déclarée.'];
                continue;
            }
            $res = ApiOrg::requetePublique($r['methode'], $url, $h, $corps, $org, true);
            $o = ['ok' => $res['erreur'] === null && $res['code'] >= 200 && $res['code'] < 300, 'code' => $res['code'], 'ms' => $res['ms'], 'type' => $res['type']];
            if ($res['erreur'] !== null) $o['erreur'] = $res['erreur'];
            elseif ($res['redirection'] !== '') $o['erreur'] = 'redirection vers ' . mb_substr($res['redirection'], 0, 120) . ' (non suivie)';
            if ($res['erreur'] === null) {
                // JSON strict : déclaré JSON et réellement JSON, sinon rien n'est transmis à la page.
                [$j, $errJ] = ApiSecurite::lireJson($res['corps'], $res['type'], $res['code']);
                if ($errJ !== null) {
                    // Page web au lieu de JSON : son titre aide à comprendre (page d'erreur, portail, connexion…). Texte seul.
                    if (preg_match('#<title[^>]*>(.*?)</title>#is', substr($res['corps'], 0, 20000), $tm)) {
                        $titre = trim(preg_replace('/\s+/u', ' ', html_entity_decode(strip_tags($tm[1]), ENT_QUOTES | ENT_HTML5, 'UTF-8')));
                        if ($titre !== '') $errJ .= ' — page reçue : « ' . mb_substr($titre, 0, 120) . ' » (HTTP ' . $res['code'] . ')';
                    }
                    $o['ok'] = false; $o['erreur'] = ($o['erreur'] ?? '') !== '' ? $o['erreur'] . ' — ' . $errJ : $errJ;
                }
                elseif ($j !== null) $o['donnees'] = $j;
                if (strlen($res['corps']) >= 1000000) $o['tronque'] = true;
            }
            // Échec : adresse appelée (sans la clé), pour vérifier l'adresse de l'API et le chemin.
            if (!$o['ok']) $o['adresse'] = $r['methode'] . ' ' . mb_substr($urlAffichee, 0, 400);
            // Clé jamais exposée : un service qui la recopierait (écho de la requête, erreur) la voit masquée.
            $o = ApiSecurite::masquer($o, $c['formes']);
            $sortie['requetes'][$r['cle']] = $o;
            if (($o['ok'] ?? false) && is_array($o['donnees'] ?? null)) $reponses[$r['cle']] = $o['donnees'];
        }
        return $sortie;
    }
}

<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka Connect — ce que le PC releveur a trouvé sur un appareil hors réseau.
 *
 * Le serveur ne joint pas ces appareils. Le PC releveur, une fois sur leur
 * hotspot (ou branché dessus), regarde ce qu'ils exposent et envoie un
 * rapport brut (op « reconnaissance ») : ports ouverts, réponses JSON des
 * adresses que leurs pages web interrogent, registres Modbus non nuls, et,
 * pour un automate BACnet/IP, ce qu'il dit de lui et de ses points.
 * Ici, on en tire :
 *   - le protocole et les réglages à proposer (API REST : adresse, chemin ;
 *     Modbus : unit id) ;
 *   - les points à proposer, chacun avec son adresse, un nom lisible, une
 *     unité et une nature devinées — et, pour les listes d'éléments qui se
 *     somment (les trois phases d'un départ), le total en un point (« * »).
 *
 * Rien n'est appliqué sans l'accord d'un gestionnaire (écran « Détection »).
 */

declare(strict_types=1);

require_once __DIR__ . '/Modeles.php';

final class ConnectReconnaissance
{
    /** Taille maximale d'un rapport (le PC tronque déjà chaque réponse). */
    public const MAX_OCTETS = 1500000;
    public const MAX_POINTS = 400;
    /** Clés qui portent « la » valeur d'un élément ({ "Value": 22.68, "Show": true }). */
    private const CLES_VALEUR = ['Value' => 1, 'value' => 1, 'valeur' => 1, 'Valeur' => 1, 'presentValue' => 1, 'val' => 1];

    /** Clés de réglage ou d'état, pas des mesures. */
    private const IGNORER = '/^(enable|enabled|actif|active|mode|phase|id|slot|startup|powernoload|connectors|setupconnectors|partition|hw|sw\d*|swrelease|serial.*|language|lang)$/i';
    /** Grandeurs qui s'additionnent d'un élément à l'autre (énergie, puissance, volume). */
    private const SOMMABLE = '/(energ|index|puiss|power|conso|kwh|wh$|volume|debit|flow)/i';
    private const NON_SOMMABLE = '/(factor|^pf$|cos|volt|tension|freq|courant|current|thd|temp|humid|pression|pressure|percent|taux|ratio)/i';

    private const LIBELLES = [
        'indexenergyactimport' => 'Énergie active', 'indexenergyactexport' => 'Énergie active exportée',
        'indexenergyreactimportpositive' => 'Énergie réactive +', 'indexenergyreactimportnegative' => 'Énergie réactive −',
        'puissanceactive' => 'Puissance active', 'puissancereactive' => 'Puissance réactive', 'puissanceapparente' => 'Puissance apparente',
        'voltage' => 'Tension', 'tension' => 'Tension', 'current' => 'Intensité', 'courant' => 'Intensité',
        'freq' => 'Fréquence', 'frequency' => 'Fréquence', 'pf' => 'Facteur de puissance', 'thd' => 'Taux d\'harmoniques',
        'operatingtime' => 'Durée de fonctionnement', 'temperature' => 'Température', 'temp' => 'Température',
    ];

    /**
     * Exploration d'un appareil du réseau, depuis le serveur : les sondes du PC releveur
     * (api/connect/Exploration.php), limitées aux ports que la liste blanche réseau de
     * l'organisation autorise, avec les identifiants de la connexion. Rend [rapport, journal, erreur].
     */
    public static function explorerDepuisServeur(ConnectDepot $depot, int $id, string $org): array
    {
        require_once __DIR__ . '/Exploration.php';
        $brut = $depot->db()->fetchOne("SELECT * FROM ConnectPasserelles WHERE Id = :id", ['id' => $id]);
        if (!$brut) return [null, [], 'Connexion introuvable.'];
        $c = $depot->connexionPilote($brut, $org);
        $prm = (array)$c['params'];
        $hote = $c['Protocole'] === 'rest' ? (string)parse_url((string)($prm['url_base'] ?? ''), PHP_URL_HOST) : (string)$c['Hote'];
        $hote = trim($hote, '[] ');
        if ($hote === '') return [null, [], 'Renseignez d\'abord l\'adresse de l\'appareil dans la connexion (IP ou nom).'];
        [$ip, $refus] = ConnectReseau::verifierHote($hote, 0, $org);
        if ($ip === null) return [null, [], 'Adresse refusée : ' . $refus . '.'];
        $GLOBALS['R_EXPLO_PERMIS'] = fn(string $i, int $p): bool => ConnectReseau::verifierHote($i, $p, $org)[0] !== null;
        $sec = (array)($c['secret'] ?? []);
        $GLOBALS['R_EXPLO_AUTH'] = (($sec['utilisateur'] ?? '') !== '') ? [(string)$sec['utilisateur'], (string)($sec['mot_de_passe'] ?? '')] : null;
        $GLOBALS['R_EXPLO_DEFI'] = '';
        $GLOBALS['R_EXPLO_DOSSIER'] = null;
        $journal = [];
        $note = function (string $l) use (&$journal) { if (count($journal) < 800) $journal[] = $l; };
        $connus = array_values(array_filter([(string)($prm['url_liste'] ?? ''), str_contains((string)($prm['url_point'] ?? ''), '{') ? '' : (string)($prm['url_point'] ?? '')],
                                            fn($p) => $p !== '' && str_starts_with($p, '/')));
        @set_time_limit(180);
        $cx = ['nom' => $c['Nom'], 'protocole' => $c['Protocole'], 'port' => $c['Port'], 'identifiant' => $c['Identifiant'], 'parametres' => $prm, 'secrets' => $sec];
        try {
            $adresse = r_explorer_adresse($ip, $cx, $note, $connus, filter_var($hote, FILTER_VALIDATE_IP) ? '' : $hote);
        } finally {
            unset($GLOBALS['R_EXPLO_PERMIS']);
            $GLOBALS['R_EXPLO_AUTH'] = null;
        }
        [$rapport, $err] = self::normaliser(['version' => 'serveur', 'adresses' => [$adresse]], true);
        if ($err !== null) return [null, $journal, $err];
        $rapport['source'] = 'serveur';
        return [$rapport, $journal, null];
    }

    /** Valide et réduit un rapport reçu du PC ; rend [rapport, erreur]. */
    public static function normaliser($r, bool $reseau = false): array
    {
        if (!is_array($r)) return [null, 'Rapport illisible.'];
        $json = json_encode($r, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false || strlen($json) > self::MAX_OCTETS) return [null, 'Rapport trop volumineux.'];
        $txt = fn($v, int $n) => mb_substr((string)$v, 0, $n);
        $out = ['quand' => date('Y-m-d H:i:s'), 'version' => $txt($r['version'] ?? '', 20), 'adresses' => []];
        foreach (array_slice((array)($r['adresses'] ?? []), 0, 4) as $a) {
            if (!is_array($a)) continue;
            $ip = (string)($a['ip'] ?? '');
            // Jamais d'adresse publique depuis un PC releveur ; depuis le serveur, la liste blanche a déjà tranché.
            if (!filter_var($ip, FILTER_VALIDATE_IP) || (!$reseau && !ConnectDepot::adresseHotspot($ip))) continue;
            $docs = [];
            foreach (array_slice((array)($a['documents'] ?? []), 0, 12) as $d) {
                if (!is_array($d)) continue;
                $url = (string)($d['url'] ?? '');
                if (!preg_match('~^https?://[^/\s]+(/[^\s]*)?$~i', $url)) continue;
                $docs[] = ['url' => $txt($url, 300), 'code' => (int)($d['code'] ?? 0), 'type' => $txt($d['type'] ?? '', 100),
                           'corps' => $txt($d['corps'] ?? '', 400000)] + self::requeteDoc($d);
            }
            $mb = is_array($a['modbus'] ?? null) ? $a['modbus'] : null;
            if ($mb) {
                $regs = [];
                foreach ((array)($mb['registres'] ?? []) as $k => $v) {
                    if (count($regs) >= 4000) break;
                    if (is_numeric($k) && is_numeric($v)) $regs[(int)$k] = (int)$v & 0xFFFF;
                }
                $mb = ['unite' => (int)($mb['unite'] ?? 1), 'table' => ($mb['table'] ?? 'holding') === 'input' ? 'input' : 'holding', 'registres' => $regs];
            }
            $out['adresses'][] = ['ip' => $ip, 'ports' => array_values(array_filter(array_map('intval', (array)($a['ports'] ?? [])), fn($p) => $p > 0 && $p < 65536)),
                                  'documents' => $docs, 'modbus' => $mb, 'bacnet' => self::normaliserBacnet($a['bacnet'] ?? null),
                                  'titre' => $txt(is_scalar($a['titre'] ?? null) ? $a['titre'] : '', 120),
                                  'snmp' => self::normaliserSnmp($a['snmp'] ?? null)];
        }
        return [$out, null];
    }

    /** Requête qui a produit un document (POST d'une CGI, capture du navigateur) : méthode, corps, type. */
    public static function requeteDoc(array $d): array
    {
        $m = strtoupper((string)($d['methode'] ?? 'GET'));
        if (!in_array($m, ['GET', 'POST'], true)) $m = 'GET';
        if ($m === 'GET') return ['methode' => 'GET'];
        $corps = (string)($d['requete'] ?? '');
        // Jamais de mot de passe dans un corps gardé (formulaire de connexion…).
        // (des noms de mesures comme « ByPass » ne comptent pas : seuls les champs d'identification).
        if (preg_match('/(^|[^a-z0-9])(passw(or)?d|passwd|pwd|mot_?de_?passe|secret|token|jeton|session_?id|api_?key|apikey|auth)([^a-z]|$)|(^|["&?\s{,])pass["=:]/i', $corps)) $corps = '';
        return ['methode' => 'POST', 'requete' => mb_substr($corps, 0, 20000), 'type_requete' => mb_substr((string)($d['type_requete'] ?? ''), 0, 100)];
    }

    /** Identité SNMP d'un équipement et valeurs des OID connus (rien d'autre). */
    private static function normaliserSnmp($s): ?array
    {
        if (!is_array($s)) return null;
        $txt = fn($v, int $n) => mb_substr(trim((string)(is_scalar($v) ? $v : '')), 0, $n);
        $vals = [];
        foreach (array_slice((array)($s['valeurs'] ?? []), 0, 300, true) as $oid => $v) {
            if (!preg_match('/^[0-2](\.\d{1,10}){1,60}$/', (string)$oid)) continue;
            $vals[(string)$oid] = is_int($v) || is_float($v) ? $v : $txt($v, 100);
        }
        $oid = $txt($s['oid'] ?? '', 120);
        return ['version' => ($s['version'] ?? '') === 'v1' ? 'v1' : 'v2c', 'nom' => $txt($s['nom'] ?? '', 120), 'descr' => $txt($s['descr'] ?? '', 250),
                'oid' => preg_match('/^[0-2](\.\d+)*$/', $oid) ? $oid : '', 'modele' => $txt($s['modele'] ?? '', 40), 'valeurs' => $vals,
                'communaute' => ($s['communaute'] ?? '') === 'public' ? 'public' : 'connexion'];
    }

    /** Automate BACnet décrit par le PC : n°, identité, points (adresses BACnet seulement, rien d'autre). */
    private static function normaliserBacnet($b): ?array
    {
        if (!is_array($b) || !isset($b['instance']) || !is_numeric($b['instance'])) return null;
        $instance = (int)$b['instance'];
        if ($instance < 0 || $instance > 4194303) return null;
        $txt = fn($v, int $n) => mb_substr(trim((string)(is_scalar($v) ? $v : '')), 0, $n);
        $objets = [];
        foreach (array_slice((array)($b['objets'] ?? []), 0, self::MAX_POINTS) as $o) {
            if (!is_array($o) || !is_array($o['adresse'] ?? null)) continue;
            $type = (string)($o['adresse']['objet'] ?? '');
            $inst = $o['adresse']['instance'] ?? null;
            if (ConnectPiloteBacnet::typeObjet($type) === null || !is_numeric($inst) || (int)$inst < 0 || (int)$inst > 4194303) continue;
            $v = $o['valeur'] ?? null;
            $objets[] = ['nom' => $txt($o['nom'] ?? '', 150) ?: "$type $inst", 'code' => "$type," . (int)$inst,
                         'adresse' => ['objet' => $type, 'instance' => (int)$inst, 'propriete' => 'present-value'],
                         'unite' => $txt($o['unite'] ?? '', 20), 'nature' => in_array($o['nature'] ?? '', ['mesure', 'consigne', 'etat', 'alarme', 'compteur'], true) ? $o['nature'] : 'mesure',
                         'valeur' => is_int($v) || is_float($v) ? $v : (is_scalar($v) ? $txt($v, 100) : null)];
        }
        $port = (int)($b['port'] ?? 47808);
        return ['instance' => $instance, 'port' => $port > 0 && $port < 65536 ? $port : 47808, 'nom' => $txt($b['nom'] ?? '', 150),
                'fabricant' => $txt($b['fabricant'] ?? '', 100), 'modele' => $txt($b['modele'] ?? '', 100), 'emplacement' => $txt($b['emplacement'] ?? '', 150),
                'objets' => $objets];
    }

    /**
     * Ce que l'écran propose. Toutes les pistes trouvées, tous protocoles confondus, sont
     * gardées (« options »), la plus sûre d'abord :
     *   modèle d'équipement reconnu (points connus, échelle, règles d'alarme)
     *   > automate BACnet (il nomme lui-même ses points)
     *   > requête qui rend une table de valeurs (API, CGI interrogée en POST, capture du navigateur)
     *   > page web qui affiche ses valeurs > registres Modbus bruts.
     * $choix : clé d'une option (sinon la première). Rend suggestion et points de l'option
     * retenue, le résumé, et la liste des options [cle, libelle, protocole, nb].
     */
    public static function analyser(?array $r, array $existants = [], ?array $pa = null, string $choix = ''): array
    {
        if (!$r) return ['suggestion' => null, 'points' => [], 'resume' => [], 'options' => [], 'option' => null];
        $options = [];
        $resume = [];
        $authActuelle = (string)(($pa['Parametres'] ?? [])['auth'] ?? '');
        // Pages lues avec des identifiants : on les garde (pas d'« aucune » qui les effacerait).
        $auth = function (bool $identifie) use ($authActuelle): array {
            if ($identifie) return ['auth' => ($authActuelle !== '' && $authActuelle !== 'aucune') ? $authActuelle : 'basic'];
            return ($authActuelle === '' || $authActuelle === 'aucune') ? ['auth' => 'aucune'] : [];
        };
        foreach ($r['adresses'] as $a) {
            $resume[] = $a['ip'] . ' : ' . ($a['ports'] ? 'ports ' . implode(', ', $a['ports']) : 'aucun port ouvert')
                      . (($a['titre'] ?? '') !== '' ? ' — « ' . $a['titre'] . ' »' : '');
            // 1. Réponses de données (GET, ou POST pour les CGI et les captures du navigateur).
            foreach (self::regrouperDocuments($a['documents']) as $g) {
                $o = self::optionDocument($g, $a, $auth);
                if ($o) $options[] = $o;
            }
            // 2. Équipement connu par le titre de sa page : la lecture réglée par son modèle d'interface web.
            if (($a['titre'] ?? '') !== '' || $a['documents'] || in_array(80, $a['ports'], true) || in_array(443, $a['ports'], true)) {
                $cle = ConnectModeles::reconnaitre((string)($a['titre'] ?? ''), 'rest');
                foreach ($a['documents'] as $d) { if ($cle !== null) break; $cle = ConnectModeles::reconnaitreRequete((string)$d['url'], (string)($d['requete'] ?? ''), 'rest'); }
                if ($cle !== null) {
                    $m = ConnectModeles::modele($cle);
                    $base = $a['base'] ?? null;
                    if ($base === null && $a['documents'] && preg_match('#^(https?://[^/]+)#i', (string)$a['documents'][0]['url'], $mb)) $base = $mb[1];
                    $base ??= (in_array(80, $a['ports'], true) || !in_array(443, $a['ports'], true) ? 'http://' : 'https://') . $a['ip'];
                    $identifie = (bool)array_filter($a['documents'], fn($d) => str_contains((string)$d['type'], '[identifié]'));
                    $pts = ConnectModeles::points($cle);
                    $vals = self::valeursConnues($a['documents']);
                    foreach ($pts as &$pm) $pm['valeur'] = $vals[(string)($pm['adresse']['id'] ?? '')] ?? null;
                    unset($pm);
                    $options[] = ['cle' => "modele:$cle", 'score' => 10000 + count($pts),
                                  'suggestion' => ['protocole' => 'rest', 'hote' => '', 'port' => null,
                                                   'parametres' => ['url_base' => $base, 'modele' => $cle, 'delai_secondes' => 10] + $auth($identifie),
                                                   'libelle' => $m['libelle'] . " — $base" . ($identifie ? ' (avec identifiant)' : '')],
                                  'points' => $pts];
                }
            }
            // 3. Automate BACnet : il dit lui-même qui il est et quels sont ses points.
            if (!empty($a['bacnet'])) {
                $bn = $a['bacnet'];
                $qui = trim($bn['nom'] . ($bn['fabricant'] !== '' || $bn['modele'] !== '' ? ' — ' . trim($bn['fabricant'] . ' ' . $bn['modele']) : ''));
                $resume[] = "BACnet : automate n° {$bn['instance']}" . ($qui !== '' ? " ($qui)" : '') . ', ' . count($bn['objets']) . ' point(s)';
                $pts = [];
                // Rien n'est coché d'office, sauf les compteurs (index d'énergie, heures de marche) : ce qui sert au module Énergie.
                foreach ($bn['objets'] as $o) $pts[] = $o + ['coche' => $o['nature'] === 'compteur'];
                $options[] = ['cle' => "bacnet:{$a['ip']}:{$bn['instance']}", 'score' => 5000 + count($pts),
                              'suggestion' => ['protocole' => 'bacnet', 'hote' => $a['ip'], 'port' => $bn['port'], 'identifiant' => (string)$bn['instance'],
                                               'parametres' => ['priorite_ecriture' => 8, 'lecture_groupee' => true, 'delai_secondes' => 3],
                                               'libelle' => "BACnet/IP — {$a['ip']}, automate n° {$bn['instance']}" . ($bn['nom'] !== '' ? " « {$bn['nom']} »" : '')],
                              'points' => $pts];
            }
            // 4. SNMP : identité de l'équipement, points du modèle reconnu (onduleur…).
            if (!empty($a['snmp'])) {
                $sn = $a['snmp'];
                $resume[] = 'SNMP ' . $sn['version'] . ' : ' . ($sn['nom'] !== '' ? "« {$sn['nom']} » " : '') . mb_substr($sn['descr'], 0, 80);
                $cle = $sn['modele'] !== '' && ConnectModeles::modele($sn['modele']) ? $sn['modele'] : ConnectModeles::reconnaitre($sn['oid'] . ' ' . $sn['descr'], 'snmp');
                if ($cle !== null) {
                    $m = ConnectModeles::modele($cle);
                    $pts = [];
                    foreach (ConnectModeles::points($cle) as $pm) {
                        $oid = (string)$pm['adresse']['oid'];
                        if ($sn['valeurs'] && !array_key_exists($oid, $sn['valeurs'])) continue;      // pas publié par cet équipement
                        $v = $sn['valeurs'][$oid] ?? null;
                        $pm['valeur'] = is_int($v) || is_float($v) ? round($v * (float)$pm['coefficient'], (int)$pm['decimales'] + 1) : $v;
                        if (is_int($v) && ($pm['adresse']['etats'] ?? '') !== '' && ($t = ConnectModeles::libelleEtat((string)$pm['adresse']['etats'], $v)) !== null) $pm['valeur'] = "$t ($v)";
                        $pts[] = $pm;
                    }
                    $options[] = ['cle' => "snmp:{$a['ip']}:$cle", 'score' => 9000 + count($pts),
                                  'suggestion' => ['protocole' => 'snmp', 'hote' => $a['ip'], 'port' => 161,
                                                   'parametres' => ['version' => $sn['version'], 'modele' => $cle, 'delai_secondes' => 3],
                                                   'libelle' => "SNMP {$sn['version']} — {$a['ip']} — {$m['libelle']}" . (($sn['communaute'] ?? '') === 'public' ? ' (communauté « public »)' : '')],
                                  'points' => $pts];
                }
            }
            // 5. Modbus : modèle reconnu (titre de la page web), sinon registres bruts.
            if (in_array(502, $a['ports'], true) && $a['modbus'] && $a['modbus']['registres']) {
                $sug = ['protocole' => 'modbus', 'hote' => $a['ip'], 'port' => 502,
                        'parametres' => ['unite_defaut' => $a['modbus']['unite'], 'base_adresse' => '0', 'ordre_defaut' => 'ABCD', 'delai_secondes' => 6],
                        'libelle' => "Modbus TCP — {$a['ip']}:502, unit id {$a['modbus']['unite']}"];
                $modele = ConnectModeles::reconnaitre((string)($a['titre'] ?? ''), 'modbus');
                if ($modele !== null) {
                    $m = ConnectModeles::modele($modele);
                    $sug['parametres'] = ['modele' => $modele] + $m['parametres'] + ['unite_defaut' => $a['modbus']['unite']];
                    $sug['libelle'] .= ' — ' . $m['libelle'];
                    $pts = ConnectModeles::points($modele);
                    $tableLue = $a['modbus']['table'];
                    foreach ($pts as &$pm) {
                        $reg = (int)$pm['adresse']['registre'];
                        $off = ['input' => 30001, 'holding' => 40001][$pm['adresse']['table']] ?? null;
                        $brut = ($off !== null && $pm['adresse']['table'] === $tableLue) ? ($a['modbus']['registres'][$reg - $off] ?? null) : null;
                        if ($brut !== null && ($pm['adresse']['type'] ?? '') === 'int16' && $brut >= 0x8000) $brut -= 0x10000;
                        $pm['valeur'] = $brut === null ? null : round($brut * (float)$pm['coefficient'], (int)$pm['decimales'] + 1);
                    }
                    unset($pm);
                    $options[] = ['cle' => "modbus:{$a['ip']}:$modele", 'score' => 9500 + count($pts), 'suggestion' => $sug, 'points' => $pts];
                } else {
                    $pts = self::pointsModbus($a['modbus']);
                    $options[] = ['cle' => "modbus:{$a['ip']}", 'score' => 10 + count($pts) / 4, 'suggestion' => $sug, 'points' => $pts];
                }
            }
        }
        usort($options, fn($x, $y) => $y['score'] <=> $x['score']);
        $vus = []; $uniques = [];
        foreach ($options as $o) { if (isset($vus[$o['cle']])) continue; $vus[$o['cle']] = true; $uniques[] = $o; }
        $options = array_slice($uniques, 0, 12);
        $retenue = null;
        foreach ($options as $o) if ($o['cle'] === $choix) { $retenue = $o; break; }
        $retenue ??= $options[0] ?? null;
        $points = $retenue ? $retenue['points'] : [];
        // Déjà suivis : même code ou même adresse.
        foreach ($points as &$p) {
            $p['deja'] = false;
            foreach ($existants as $ex) {
                $ea = is_array($ex['Adresse'] ?? null) ? $ex['Adresse'] : [];
                if ((string)($ex['Code'] ?? '') === $p['code']
                    || (isset($p['adresse']['chemin']) && (string)($ea['chemin'] ?? '') === $p['adresse']['chemin'] && (string)($ea['id'] ?? '') === (string)($p['adresse']['id'] ?? ''))
                    || (isset($p['adresse']['objet']) && (string)($ea['objet'] ?? '') === $p['adresse']['objet'] && (int)($ea['instance'] ?? -1) === (int)$p['adresse']['instance'])
                    || (isset($p['adresse']['oid']) && (string)($ea['oid'] ?? '') === (string)$p['adresse']['oid'])
                    || (isset($p['adresse']['registre']) && (int)($ea['registre'] ?? -1) === (int)$p['adresse']['registre'])) { $p['deja'] = true; break; }
            }
        }
        unset($p);
        // Réglages proposés différents de ceux de la connexion (autre piste, autre adresse) : à appliquer d'office.
        $differe = false;
        if ($retenue && $pa) {
            if (($retenue['suggestion']['protocole'] ?? '') !== ($pa['Protocole'] ?? '')) $differe = true;
            foreach ((array)($retenue['suggestion']['parametres'] ?? []) as $k => $v) {
                if (in_array($k, ['delai_secondes', 'auth'], true)) continue;
                if ((string)(is_scalar($v) ? $v : json_encode($v)) !== (string)(is_scalar($pa['Parametres'][$k] ?? null) ? $pa['Parametres'][$k] : json_encode($pa['Parametres'][$k] ?? null))) { $differe = true; break; }
            }
        }
        return ['suggestion' => $retenue['suggestion'] ?? null, 'points' => array_slice($points, 0, self::MAX_POINTS), 'resume' => $resume, 'differe' => $differe,
                'option' => $retenue['cle'] ?? null,
                'options' => array_map(fn($o) => ['cle' => $o['cle'], 'libelle' => (string)($o['suggestion']['libelle'] ?? ''),
                                                  'protocole' => (string)($o['suggestion']['protocole'] ?? ''), 'nb' => count($o['points'])], $options)];
    }

    /** Valeurs « id → nombre » lues dans les réponses (table de paramètres d'une CGI, d'une capture…). */
    private static function valeursConnues(array $docs): array
    {
        $out = [];
        foreach ($docs as $d) {
            $doc = json_decode((string)$d['corps'], true);
            if (!is_array($doc)) continue;
            $pile = [$doc];
            while ($pile && count($out) < 5000) {
                $n = array_pop($pile);
                foreach ($n as $k => $v) {
                    if (is_array($v)) {
                        foreach (['Value', 'value', 'valeur', 'Valeur', 'presentValue', 'v'] as $cv) {
                            if (is_string($k) && (is_int($v[$cv] ?? null) || is_float($v[$cv] ?? null))) { $out[$k] = $v[$cv]; break; }
                        }
                        $pile[] = $v;
                    } elseif (is_string($k) && (is_int($v) || is_float($v)) && !isset($out[$k])) {
                        $out[$k] = $v;
                    }
                }
            }
        }
        return $out;
    }

    /**
     * Réponses regroupées par requête : même méthode, même adresse, même forme de corps
     * (la page d'une CTA demande ses paramètres par paquets : un seul groupe, toutes leurs valeurs).
     * Rend [['doc' => premier, 'docs' => [...], 'gabarit' => corps avec {ids} ou null, 'ids' => [...]], …].
     */
    private static function regrouperDocuments(array $docs): array
    {
        $groupes = [];
        foreach ($docs as $d) {
            if ($d['code'] < 200 || $d['code'] >= 300) continue;
            if (ConnectPiloteBase::erreurDansReponse((string)$d['corps']) !== null) continue;      // « Not a POST request »…
            $methode = strtoupper((string)($d['methode'] ?? 'GET'));
            [$gabarit, $ids] = $methode === 'POST' ? self::gabaritCorps((string)($d['requete'] ?? ''), (string)$d['corps']) : [null, []];
            $cle = $methode . ' ' . preg_replace('/[?#].*$/', '', (string)$d['url']) . ' ' . ($gabarit ?? ($methode === 'POST' ? md5((string)($d['requete'] ?? '')) : ''));
            if (!isset($groupes[$cle])) $groupes[$cle] = ['doc' => $d, 'docs' => [], 'gabarit' => $gabarit, 'ids' => []];
            $groupes[$cle]['docs'][] = $d;
            $groupes[$cle]['ids'] = array_values(array_unique(array_merge($groupes[$cle]['ids'], $ids)));
        }
        return array_values($groupes);
    }

    /**
     * Corps de requête POST qui énumère ce qu'il demande (« Parameters »: ["DS_SA_Temp", …]) et
     * réponse qui rend une table indexée par ces mêmes noms : le corps devient un gabarit où
     * {ids} sera remplacé par les points à lire. Rend [gabarit|null, ids].
     */
    public static function gabaritCorps(string $requete, string $reponse): array
    {
        $q = json_decode($requete, true);
        $r = json_decode($reponse, true);
        if (!is_array($q) || !is_array($r)) return [null, []];
        // Noms qui, dans la réponse, portent une valeur numérique (directement, ou dans « Value »…).
        $numeriques = [];
        $pile = [$r];
        while ($pile) {
            $n = array_pop($pile);
            foreach ($n as $k => $v) {
                if (is_string($k) && (is_int($v) || is_float($v))) $numeriques[$k] = true;
                if (!is_array($v)) continue;
                if (is_string($k)) foreach (['Value', 'value', 'valeur', 'Valeur', 'presentValue', 'v', 'val'] as $cv) {
                    if (is_int($v[$cv] ?? null) || is_float($v[$cv] ?? null)) { $numeriques[$k] = true; break; }
                }
                $pile[] = $v;
            }
        }
        // La liste de chaînes du corps dont le plus d'éléments reviennent avec une valeur numérique.
        $meilleure = null;
        $chercher = function ($n, array $chemin) use (&$chercher, &$meilleure, $numeriques) {
            if (!is_array($n)) return;
            if (array_is_list($n) && $n && count(array_filter($n, 'is_string')) === count($n)) {
                $score = count(array_filter(array_unique($n), fn($x) => isset($numeriques[$x])));
                if ($score >= 1 && $score >= count(array_unique($n)) * 0.3 && (!$meilleure || $score > $meilleure[2])) $meilleure = [$chemin, $n, $score];
                return;
            }
            foreach ($n as $k => $v) $chercher($v, array_merge($chemin, [$k]));
        };
        $chercher($q, []);
        if (!$meilleure) return [null, []];
        $marque = '__LARKA_IDS__';
        $ref = &$q;
        foreach ($meilleure[0] as $k) $ref = &$ref[$k];
        $ref = $marque;
        unset($ref);
        $gabarit = str_replace('"' . $marque . '"', '{ids}', (string)json_encode($q, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        return [$gabarit, array_values(array_unique($meilleure[1]))];
    }

    /** Une piste « requête de données » : réglages REST et points. */
    private static function optionDocument(array $g, array $a, callable $auth): ?array
    {
        $d = $g['doc'];
        $methode = strtoupper((string)($d['methode'] ?? 'GET'));
        $u = parse_url((string)$d['url']);
        $base = strtolower($u['scheme'] ?? 'http') . '://' . ($u['host'] ?? $a['ip']) . (isset($u['port']) ? ':' . $u['port'] : '');
        $chemin = ($u['path'] ?? '/') . (isset($u['query']) ? '?' . $u['query'] : '');
        $identifie = (bool)array_filter($g['docs'], fn($x) => str_contains((string)$x['type'], '[identifié]'));
        $typeReq = (string)($d['type_requete'] ?? '');
        $lecture = $methode === 'POST'
            ? ['lecture_methode' => 'POST', 'lecture_type' => str_contains($typeReq, 'x-www-form-urlencoded') ? 'form' : (str_contains($typeReq, 'json') || $typeReq === '' ? 'json' : 'texte')]
            : [];
        // a) Corps-gabarit + table « nom → valeur » : un point par nom, lus en une requête.
        if ($g['gabarit'] !== null) {
            $table = null;
            foreach ($g['docs'] as $x) {
                $t = self::tableDesIds(json_decode((string)$x['corps'], true), $g['ids']);
                if ($t) { $table ??= ['chemin' => $t['chemin'], 'cle_valeur' => $t['cle_valeur'], 'valeurs' => []]; $table['valeurs'] += $t['valeurs']; }
            }
            if ($table && $table['valeurs']) {
                $pts = [];
                foreach ($table['valeurs'] as $id => $v) {
                    if (count($pts) >= self::MAX_POINTS) break;
                    $pts[] = ['nom' => self::libelleCle((string)$id), 'code' => mb_substr((string)$id, 0, 100), 'nature' => self::natureDe((string)$id),
                              'unite' => self::uniteDe((string)$id), 'adresse' => ['id' => mb_substr((string)$id, 0, 100)] + ($table['cle_valeur'] !== '' ? ['chemin' => $table['cle_valeur']] : []),
                              'valeur' => $v, 'coche' => self::uniteDe((string)$id) !== ''];
                }
                return ['cle' => "req:$methode:$base$chemin:" . md5($g['gabarit']), 'score' => 3 * count($pts),
                        'suggestion' => ['protocole' => 'rest', 'hote' => '', 'port' => null,
                                         'parametres' => ['url_base' => $base, 'format' => 'json', 'mode' => 'liste', 'url_liste' => $chemin,
                                                          'chemin_liste' => $table['chemin'], 'cle_valeur' => $table['cle_valeur'] !== '' ? $table['cle_valeur'] : 'valeur',
                                                          'lecture_corps' => $g['gabarit'], 'delai_secondes' => 10] + $lecture + $auth($identifie),
                                         'libelle' => "Requête $methode qui rend une table de valeurs — $base$chemin (" . count($pts) . ' valeurs)' . ($identifie ? ' (avec identifiant)' : '')],
                        'points' => $pts];
            }
        }
        // b) Document lu tel quel (JSON, XML, page web).
        $dec = ConnectPiloteBase::decoderDocument((string)$d['corps']);
        if ($dec['format'] === 'texte') {
            $pts = [];
            foreach (ConnectPiloteBase::pairesTexte((string)$dec['texte']) as [$lib, $val, $un]) {
                $pts[] = ['nom' => $lib, 'code' => mb_substr($lib, 0, 100), 'unite' => $un, 'valeur' => ConnectPiloteBase::nombre($val) ?? $val,
                          'nature' => preg_match('/d[ée]faut|alarm|fault/iu', $lib) ? 'alarme' : 'mesure', 'adresse' => ['id' => mb_substr($lib, 0, 100)], 'coche' => false];
            }
            if (!$pts) return null;
            return ['cle' => "page:$base$chemin", 'score' => count($pts) / 2,
                    'suggestion' => ['protocole' => 'rest', 'hote' => '', 'port' => null,
                                     'parametres' => ['url_base' => $base, 'format' => 'texte', 'mode' => 'liste', 'url_liste' => $chemin, 'delai_secondes' => 10] + $lecture + $auth($identifie)
                                                     + ($methode === 'POST' ? ['lecture_corps' => (string)($d['requete'] ?? '')] : []),
                                     'libelle' => "Page web — $base$chemin" . ($identifie ? ' (avec identifiant)' : '')],
                    'points' => $pts];
        }
        if (!is_array($dec['doc'])) return null;
        $brut = self::pointsJson($dec['format'] === 'xml' ? self::nombresXml($dec['doc']) : $dec['doc']);
        $n = count(array_filter($brut, fn($p) => empty($p['total'])));
        if ($n <= 0) return null;
        $pts = [];
        foreach ($brut as $p) {
            $pts[] = ['nom' => $p['nom'], 'code' => mb_substr($p['chemin'], 0, 100), 'nature' => $p['nature'], 'unite' => $p['unite'],
                      'adresse' => ['id' => mb_substr($p['chemin'], 0, 100), 'chemin' => $p['chemin']], 'valeur' => $p['valeur'],
                      'coche' => !empty($p['total']) || !empty($p['seul'])];
        }
        $fmt = $dec['format'];
        return ['cle' => "doc:$methode:$base$chemin", 'score' => 2 * $n,
                'suggestion' => ['protocole' => 'rest', 'hote' => '', 'port' => null,
                                 'parametres' => ['url_base' => $base, 'format' => $fmt, 'mode' => 'par_point', 'url_point' => $chemin, 'delai_secondes' => 10]
                                                 + $lecture + $auth($identifie) + ($methode === 'POST' ? ['lecture_corps' => (string)($d['requete'] ?? '')] : []),
                                 'libelle' => ['json' => 'API REST (JSON)', 'xml' => 'Données XML', 'texte' => 'Page web'][$fmt] . ($methode === 'POST' ? ' en POST' : '')
                                              . " — $base$chemin" . ($identifie ? ' (avec identifiant)' : '')],
                'points' => $pts];
    }

    /**
     * Dans une réponse, la table indexée par les noms demandés : son chemin, la clé de la valeur
     * dans chaque élément (« Value »), et les valeurs numériques. null si absente.
     */
    private static function tableDesIds($doc, array $ids): ?array
    {
        if (!is_array($doc) || !$ids) return null;
        $voulus = array_flip($ids);
        $pile = [[$doc, '']];
        while ($pile) {
            [$n, $ch] = array_pop($pile);
            if (!array_is_list($n)) {
                $communs = array_intersect_key($n, $voulus);
                if ($communs && count($communs) >= max(1, (int)ceil(min(count($n), count($ids)) * 0.5))) {
                    $cleValeur = ''; $vals = [];
                    foreach ($n as $k => $v) {
                        if (is_int($v) || is_float($v)) { $vals[(string)$k] = $v; continue; }
                        if (!is_array($v)) continue;
                        foreach ($cleValeur !== '' ? [$cleValeur] : ['Value', 'value', 'valeur', 'Valeur', 'presentValue', 'v', 'val'] as $cv) {
                            if (is_int($v[$cv] ?? null) || is_float($v[$cv] ?? null)) { $cleValeur = $cv; $vals[(string)$k] = $v[$cv]; break; }
                        }
                    }
                    return ['chemin' => $ch, 'cle_valeur' => $cleValeur, 'valeurs' => $vals];
                }
            }
            foreach ($n as $k => $v) if (is_array($v)) $pile[] = [$v, ($ch === '' ? '' : "$ch.") . $k];
        }
        return null;
    }

    /** Points d'un document JSON : chaque valeur numérique, et les totaux des listes qui se somment. */
    public static function pointsJson(array $doc): array
    {
        $out = [];
        self::parcourir($doc, '', '', '', $out);
        // Un seul élément utile dans un document : coché d'office.
        if (count($out) === 1) $out[0]['seul'] = true;
        return $out;
    }

    private static function nomDans(array $el): string
    {
        foreach (['Name', 'name', 'Nom', 'nom', 'Label', 'label', 'Libelle', 'libelle', 'Description'] as $k) {
            if (isset($el[$k]) && is_string($el[$k]) && trim($el[$k]) !== '') return trim($el[$k]);
        }
        // Élément XML (« <value id="SA_TEMP">19.8</value> ») : son identifiant le nomme.
        if (isset($el['#text']) && isset($el['id']) && is_string($el['id']) && trim($el['id']) !== '') return trim($el['id']);
        return '';
    }

    /** XML : tout y est texte ; les nombres (« 19.8 ») redeviennent des nombres, les identifiants restent du texte. */
    private static function nombresXml($n, string $cle = '')
    {
        if (is_array($n)) { $o = []; foreach ($n as $k => $v) $o[$k] = self::nombresXml($v, (string)$k); return $o; }
        if (!is_string($n) || preg_match('/^(id|name|nom|label|unit|unite)$/i', $cle) || !preg_match('/^\s*-?\d+(?:[.,]\d+)?\s*$/', $n)) return $n;
        $v = ConnectPiloteBase::nombre($n);
        return $v === null ? $n : (floor($v) == $v && !str_contains($n, '.') && !str_contains($n, ',') ? (int)$v : $v);
    }

    private static function inactif($el): bool
    {
        if (!is_array($el)) return false;
        foreach (['Enable', 'enable', 'Enabled', 'enabled', 'Actif', 'actif'] as $k) {
            if (array_key_exists($k, $el) && ($el[$k] === 0 || $el[$k] === false || $el[$k] === '0')) return true;
        }
        return false;
    }

    private static function libelleCle(string $cle): string
    {
        $k = strtolower($cle);
        if (isset(self::LIBELLES[$k])) return self::LIBELLES[$k];
        $t = trim(preg_replace('/(?<=[a-z0-9])(?=[A-Z])|[_\-]+/', ' ', $cle));
        return mb_strtoupper(mb_substr($t, 0, 1)) . mb_substr($t, 1);
    }

    public static function uniteDe(string $cle): string
    {
        $k = strtolower($cle);
        if (preg_match('/energ.*react|react.*energ/', $k)) return 'kVArh';
        if (preg_match('/energ|kwh/', $k)) return 'kWh';
        if (preg_match('/(puiss|power).*react|react/', $k)) return 'VAr';
        if (preg_match('/apparent/', $k)) return 'VA';
        if (preg_match('/puiss|power/', $k)) return 'W';
        if (preg_match('/volt|tension/', $k)) return 'V';
        if (preg_match('/current|courant|intens/', $k)) return 'A';
        if (preg_match('/freq/', $k)) return 'Hz';
        if (preg_match('/temp/', $k)) return '°C';
        if (preg_match('/humid/', $k)) return '%';
        return '';
    }

    private static function natureDe(string $cle): string
    {
        return preg_match('/energ|index|kwh|compteur|counter|totali/i', $cle) ? 'compteur' : 'mesure';
    }

    /**
     * $chemin : chemin du nœud ; $nom : nom de l'élément porteur (« Comptage général ») ;
     * $suffixe : rang dans une liste (« L2 », « 3 »).
     */
    private static function parcourir($noeud, string $chemin, string $nom, string $suffixe, array &$out): void
    {
        if (count($out) >= self::MAX_POINTS || !is_array($noeud) || self::inactif($noeud)) return;
        $nomIci = self::nomDans($noeud) ?: $nom;
        if (array_is_list($noeud)) {
            // Liste d'objets : un rang par élément ; et, pour les clés qui se somment, le total.
            $objets = array_values(array_filter($noeud, fn($e) => is_array($e) && !array_is_list($e) && !self::inactif($e)));
            $parent = strtolower(basename(str_replace('.', '/', $chemin)));
            $phases = count($noeud) === 3 && preg_match('/channel|phase|voie/', $parent);
            // Le nom du premier élément nomme souvent tout le groupe (« Comptage general » sur la phase 1).
            $nomGroupe = $nomIci ?: ($objets ? self::nomDans($objets[0]) : '');
            if (count($objets) >= 2) {
                $cles = [];
                foreach ($objets as $o) foreach ($o as $k => $v) if (is_int($v) || is_float($v)) $cles[$k] = ($cles[$k] ?? 0) + 1;
                foreach ($cles as $k => $n) {
                    $k = (string)$k;
                    if ($n < 2 || preg_match(self::IGNORER, $k) || !preg_match(self::SOMMABLE, $k) || preg_match(self::NON_SOMMABLE, $k)) continue;
                    $somme = 0.0;
                    foreach ($objets as $o) if (is_int($o[$k] ?? null) || is_float($o[$k] ?? null)) $somme += (float)$o[$k];
                    $out[] = ['chemin' => ($chemin === '' ? '' : "$chemin.") . "*.$k", 'nom' => trim(($nomGroupe ? "$nomGroupe — " : '') . self::libelleCle($k) . ' (total)'),
                              'unite' => self::uniteDe($k), 'nature' => self::natureDe($k), 'valeur' => round($somme, 4), 'total' => true];
                }
            }
            foreach ($noeud as $i => $e) {
                if (self::inactif($e)) continue;
                self::parcourir($e, ($chemin === '' ? '' : "$chemin.") . $i, $nomGroupe, $phases ? 'L' . ($i + 1) : (string)($i + 1), $out);
            }
            return;
        }
        foreach ($noeud as $k => $v) {
            $k = (string)$k;
            $c = ($chemin === '' ? '' : "$chemin.") . $k;
            if (is_array($v)) {
                // { "DS_SA_Temp": { "Value": 22.68 } } : l'élément est nommé par sa clé.
                $porteValeur = !array_is_list($v) && (bool)array_intersect_key($v, self::CLES_VALEUR);
                self::parcourir($v, $c, $porteValeur && self::nomDans($v) === '' ? self::libelleCle($k) : $nomIci, $suffixe, $out);
                continue;
            }
            if (!(is_int($v) || is_float($v)) || preg_match(self::IGNORER, $k)) continue;
            if (count($out) >= self::MAX_POINTS) return;
            $lib = ($k === '#text' || isset(self::CLES_VALEUR[$k])) ? '' : self::libelleCle($k);
            $out[] = ['chemin' => $c, 'nom' => trim(implode(' — ', array_filter([$nomIci, $lib], fn($x) => $x !== '')) . ($suffixe !== '' && $lib !== '' ? " ($suffixe)" : '')),
                      'unite' => self::uniteDe($k), 'nature' => self::natureDe($k), 'valeur' => is_float($v) ? round($v, 4) : $v];
        }
    }

    /** Registres Modbus qui ressemblent à une tension ou une fréquence (le reste se lit dans le rapport). */
    public static function pointsModbus(array $mb): array
    {
        $r = $mb['registres']; $out = [];
        $ajouter = function (string $nom, int $reg, string $type, string $ordre, string $unite, float $coef, float $v) use (&$out, $mb) {
            $out[] = ['nom' => $nom, 'code' => "mb-$reg-$type" . ($ordre !== 'ABCD' ? "-$ordre" : ''), 'nature' => 'mesure', 'unite' => $unite,
                      'adresse' => ['table' => $mb['table'], 'registre' => $reg, 'type' => $type, 'ordre' => $ordre],
                      'valeur' => round($v, 3), 'coche' => false, 'coefficient' => $coef];
        };
        foreach ($r as $i => $v) {
            if ($v >= 2100 && $v <= 2550) $ajouter("Tension ? (registre $i, ×0,1)", $i, 'uint16', 'ABCD', 'V', 0.1, $v / 10);
            elseif ($v >= 4950 && $v <= 5050) $ajouter("Fréquence ? (registre $i, ×0,01)", $i, 'uint16', 'ABCD', 'Hz', 0.01, $v / 100);
            if (isset($r[$i + 1])) {
                foreach (['ABCD' => [$v, $r[$i + 1]], 'CDAB' => [$r[$i + 1], $v]] as $ordre => [$a, $b]) {
                    $f = unpack('G', pack('nn', $a, $b))[1];
                    if (!is_finite($f)) continue;
                    if ($f >= 200 && $f <= 260) $ajouter("Tension ? (registres $i-" . ($i + 1) . ", réel $ordre)", $i, 'float32', $ordre, 'V', 1, $f);
                    elseif ($f >= 49.5 && $f <= 50.5) $ajouter("Fréquence ? (registres $i-" . ($i + 1) . ", réel $ordre)", $i, 'float32', $ordre, 'Hz', 1, $f);
                }
            }
            if (count($out) >= 60) break;
        }
        return $out;
    }
}

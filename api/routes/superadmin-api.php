<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Routes : Super Admin → API & intégrations (réglages par organisation)
 *
 *   GET  superadmin_api                          vue d'ensemble : organisations, réglages par défaut, état du serveur
 *   GET  superadmin_api&famille=reseau&cle=…     politique réseau d'une organisation + audit de ses connexions
 *   GET  superadmin_api&famille=acces&cle=…      comptes autorisés à l'onglet Configuration → API de l'organisation
 *   POST superadmin_api                          {famille: reseau|acces, portee: 'defaut'|'org', cle?, donnees | reinitialiser}
 *   POST superadmin_api_tester                   {cle, cible} : la politique accepterait-elle cette destination ?
 *                                                (résolution DNS seulement : aucune connexion n'est ouverte)
 *
 * Tout est rangé dans le registre du Super Admin (sa_config), jamais dans la
 * base d'une organisation : un gestionnaire ne peut ni lire ni modifier ces
 * réglages, qui fixent précisément ce qu'il a le droit de joindre.
 *
 * Chorus Pro, Légifrance et les API ajoutées à la main se règlent désormais
 * dans chaque organisation (Configuration → API, api/routes/api-org.php). Le
 * Super Admin garde la politique réseau et décide QUI a cet onglet (« acces »).
 */

if (!in_array($action, ['superadmin_api', 'superadmin_api_tester'], true)) return;

require_superadmin();
require_once __DIR__ . '/../connect/Connect.php';
require_once __DIR__ . '/../connect/Reseau.php';
if (is_file(__DIR__ . '/../ConfigCrypto.php')) require_once __DIR__ . '/../ConfigCrypto.php';
require_once __DIR__ . '/../ApiOrg.php';
require_once __DIR__ . '/../ApiSecurite.php';
require_once __DIR__ . '/../ApiCatalogue.php';
require_once __DIR__ . '/../ApiAnnuaires.php';

$saApiMulti = TenantResolver::isMultiTenant();
$saApiOrgs = [];
if ($saApiMulti) {
    foreach (TenantResolver::getAllTenants() as $k => $t) $saApiOrgs[(string)$k] = ['nom' => (string)($t['nom'] ?? $k), 'actif' => !empty($t['actif']), 'base' => $t['base_de_donnees'] ?? null];
} else {
    $saApiOrgs['default'] = ['nom' => 'Cette installation', 'actif' => true, 'base' => null];
}
$saApiQui = (string)($_SESSION['superadmin']['login'] ?? 'superadmin');

/** Comptes d'une organisation qui peuvent recevoir l'onglet API (rôle gestionnaire). */
$saApiComptes = static function (string $cle) use (&$saApiOrgs): array {
    $tdb = $saApiOrgs[$cle]['base'] ? new Database($saApiOrgs[$cle]['base']) : new Database();
    $roles = ApiOrg::ROLES_ELIGIBLES;
    $rows = $tdb->fetchAll('SELECT Id, Login, Nom, Prenom, Role, Actif FROM Utilisateurs WHERE Role IN (:r0, :r1) ORDER BY Nom, Prenom',
        ['r0' => $roles[0], 'r1' => $roles[1]]);
    return array_map(fn($u) => array_change_key_case($u, CASE_LOWER), $rows);
};

/** Hôte et port d'une connexion Larka Connect (pour l'audit). */
$saApiDestination = static function (array $pa): ?array {
    $params = json_decode((string)($pa['Parametres'] ?? ''), true);
    $params = is_array($params) ? $params : [];
    $proto = (string)($pa['Protocole'] ?? '');
    if ($proto === 'rest') {
        $u = parse_url(trim((string)($params['url_base'] ?? '')));
        if (!$u || empty($u['host'])) return null;
        $sch = strtolower((string)($u['scheme'] ?? 'http'));
        return ['hote' => trim((string)$u['host'], '[]'), 'port' => (int)($u['port'] ?? ($sch === 'https' ? 443 : 80))];
    }
    $defauts = ['modbus' => 502, 'bacnet' => 47808, 'mqtt' => !empty($params['tls']) ? 8883 : 1883];
    if (!isset($defauts[$proto])) return null;
    $hote = trim((string)($pa['Hote'] ?? ''));
    if ($hote === '') return null;
    $port = (int)($pa['Port'] ?? 0);
    return ['hote' => $hote, 'port' => $port > 0 && $port < 65536 ? $port : $defauts[$proto]];
};

if ($action === 'superadmin_api_tester') {
    if ($method !== 'POST') json_error('Méthode non supportée.', 405);
    $b = get_body();
    $cle = (string)($b['cle'] ?? '');
    if (!isset($saApiOrgs[$cle])) json_error('Organisation inconnue.', 404);
    $cible = trim((string)($b['cible'] ?? ''));
    if ($cible === '' || strlen($cible) > 300) json_error('Indiquez une adresse (URL, hôte:port ou IP).', 400);
    check_rate_limit('sa_api_tester_' . $saApiQui, 60, 300);
    ConnectReseau::oublierCache();
    if (preg_match('#^https?://#i', $cible)) {
        [$c, $refus] = ConnectReseau::verifierUrl($cible, $cle);
        json_ok(['autorise' => $refus === null, 'raison' => $refus, 'ip' => $c['ip'] ?? null,
                 'adresses' => isset($c['hote']) ? ConnectReseau::resoudre($c['hote']) : []]);
    }
    $hote = $cible; $port = 0;
    if (preg_match('/^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i', $cible, $m)) { $hote = $m[1]; $port = (int)($m[2] ?? 0); }
    elseif (substr_count($cible, ':') === 1) { [$hote, $p] = explode(':', $cible, 2); $port = (int)$p; }
    [$ip, $refus] = ConnectReseau::verifierHote($hote, $port, $cle);
    $adresses = $refus === null || !str_contains((string)$refus, 'introuvable') ? ConnectReseau::resoudre($hote) : [];
    json_ok(['autorise' => $refus === null, 'raison' => $refus, 'ip' => $ip, 'adresses' => $adresses,
             'categories' => array_map(fn($a) => ['ip' => $a, 'categorie' => ConnectReseau::categorie($a)], $adresses)]);
}

if ($method === 'GET') {
    $famille = (string)($_GET['famille'] ?? '');
    $cle = (string)($_GET['cle'] ?? '');

    if ($famille === '') {
        $liste = [];
        foreach ($saApiOrgs as $k => $o) {
            $r = TenantResolver::getApiConfig('reseau', 'org_' . $k);
            $pol = ConnectReseau::normaliser($r ?? TenantResolver::getApiConfig('reseau', 'defaut') ?? []);
            $liste[] = [
                'cle' => $k, 'nom' => $o['nom'], 'actif' => $o['actif'],
                'reseau' => ['propre' => $r !== null, 'mode' => $pol['mode'], 'entrees' => count($pol['entrees']),
                             'boucle_locale' => $pol['boucle_locale'], 'detection' => $pol['detection']],
                'perso' => count(ApiOrg::persoListe($k)),
                'acces' => count(ApiOrg::comptesAutorises($k)),
            ];
        }
        json_ok([
            'multi' => $saApiMulti,
            'organisations' => $liste,
            'defaut' => [
                'reseau' => ConnectReseau::normaliser(TenantResolver::getApiConfig('reseau', 'defaut') ?? []),
                'reseau_texte' => ConnectReseau::versTexte(ConnectReseau::normaliser(TenantResolver::getApiConfig('reseau', 'defaut') ?? [])['entrees']),
            ],
            'serveur' => [
                'connect_actif' => Connect::actifServeur(),
                'boucle_locale_serveur' => filter_var(Connect::reglage('autoriser_boucle_locale', false), FILTER_VALIDATE_BOOLEAN),
            ],
            'modes' => ConnectReseau::MODES,
            // Garde-fous de production (api/Production.php) : ce qui reste à corriger sur ce serveur.
            'production' => LarkaProduction::diagnostic(dirname(__DIR__, 2), [
                'env' => APP_ENV,
                'debug_demande' => (bool)(cfg('securite', 'debug_errors') ?? false),
                'cle_generee' => defined('SECRET_KEY_FAIBLE') && SECRET_KEY_FAIBLE,
                'cors_ecartees' => defined('CORS_ORIGINES_ECARTEES') ? CORS_ORIGINES_ECARTEES : [],
            ]),
        ]);
    }

    // Domaines autorisés (liste blanche, toutes organisations) et catalogue vérifié.
    if ($famille === 'domaines') {
        $dom = ApiSecurite::domaines();
        // Où chaque domaine est utilisé, et les API devenues bloquées.
        $usages = [];
        foreach ($saApiOrgs as $k => $o) {
            foreach (ApiOrg::persoListe($k) as $e) {
                $h = (string)ApiSecurite::hoteNormalise((string)parse_url((string)($e['url'] ?? ''), PHP_URL_HOST));
                $usages[] = ['org' => $o['nom'], 'api' => (string)($e['nom'] ?? ''), 'hote' => $h,
                             'catalogue' => ApiSecurite::entreePourHote($h) !== null, 'blocage' => ApiSecurite::blocage($e)];
                if (count($usages) >= 500) break 2;
            }
        }
        json_ok(['texte' => implode("\n", $dom['entrees']), 'entrees' => $dom['entrees'], 'acceptation' => $dom['acceptation'],
                 'mise_a_jour' => $dom['mise_a_jour'], 'par' => $dom['par'], 'catalogue' => ApiSecurite::catalogue(), 'usages' => $usages,
                 'demandes' => array_map(fn($x) => $x + ['org_nom' => (string)($saApiOrgs[$x['org']]['nom'] ?? $x['org'])], ApiSecurite::demandes())]);
    }

    // Sources d'API : sites où les organisations parcourent des listes d'API.
    if ($famille === 'sources') {
        $rg = ApiAnnuaires::reglage();
        json_ok(['sources' => array_values(ApiAnnuaires::toutes()), 'formats' => ApiAnnuaires::FORMATS,
                 'max' => ApiAnnuaires::MAX_SOURCES, 'mise_a_jour' => $rg['mise_a_jour'], 'par' => $rg['par']]);
    }

    // Catalogue vérifié : livré avec Larka.
    if ($famille === 'catalogue') {
        $int = ApiCatalogue::integre();
        json_ok([
            'integre' => ['version' => $int['version'], 'date' => $int['date'], 'entrees' => count($int['entrees'])],
            'effectif' => array_map(fn($x) => ['id' => $x['id'], 'nom' => $x['nom'], 'hote' => $x['hote'], 'categorie' => $x['categorie'] ?? '',
                                               'page' => $x['page_modele'] !== ''], ApiSecurite::catalogue()),
        ]);
    }

    if (!isset($saApiOrgs[$cle])) json_error('Organisation inconnue.', 404);

    if ($famille === 'reseau') {
        $propre = TenantResolver::getApiConfig('reseau', 'org_' . $cle);
        ConnectReseau::oublierCache();
        $pol = ConnectReseau::politique($cle);
        // Audit : les connexions de l'organisation passeraient-elles la politique ?
        $connexions = [];
        $erreurAudit = null;
        try {
            $tdb = $saApiOrgs[$cle]['base'] ? new Database($saApiOrgs[$cle]['base']) : new Database();
            $rows = $tdb->fetchAll('SELECT Id, Nom, Protocole, Hote, Port, Parametres FROM ConnectPasserelles ORDER BY Nom');
            foreach ($rows as $pa) {
                $d = $saApiDestination($pa);
                $ligne = ['id' => (int)$pa['Id'], 'nom' => (string)$pa['Nom'], 'protocole' => (string)$pa['Protocole']];
                if ($d === null) { $connexions[] = $ligne + ['destination' => null, 'autorise' => null, 'raison' => 'sans destination réseau']; continue; }
                [$ip, $refus] = ConnectReseau::verifierHote($d['hote'], $d['port'], $cle);
                $connexions[] = $ligne + ['destination' => $d['hote'] . ':' . $d['port'], 'ip' => $ip, 'autorise' => $refus === null, 'raison' => $refus];
                if (count($connexions) >= 300) break;
            }
        } catch (\Throwable $e) {
            $erreurAudit = 'Connexions illisibles (Larka Connect jamais ouvert, ou base injoignable).';
        }
        json_ok([
            'cle' => $cle, 'nom' => $saApiOrgs[$cle]['nom'],
            'propre' => $propre !== null,
            'politique' => $pol,
            'texte' => ConnectReseau::versTexte($pol['entrees']),
            'mise_a_jour' => $propre['mise_a_jour'] ?? null, 'par' => $propre['par'] ?? null,
            'connexions' => $connexions, 'erreur_audit' => $erreurAudit,
        ]);
    }

    if ($famille === 'acces') {
        $autorises = ApiOrg::comptesAutorises($cle);
        $comptes = []; $erreur = null;
        try {
            foreach ($saApiComptes($cle) as $u) {
                $ok = false;
                foreach ($autorises as $a) if ($a['id'] === (int)$u['id'] && $a['login'] === mb_strtolower((string)$u['login'])) $ok = true;
                $comptes[] = ['id' => (int)$u['id'], 'login' => (string)$u['login'], 'nom' => trim((string)$u['prenom'] . ' ' . (string)$u['nom']),
                              'role' => (string)$u['role'], 'actif' => (int)$u['actif'] === 1, 'autorise' => $ok];
            }
        } catch (\Throwable $e) {
            $erreur = 'Comptes illisibles (base de l\'organisation injoignable).';
        }
        $connus = array_map(fn($c) => $c['id'] . '|' . mb_strtolower($c['login']), $comptes);
        $orphelins = array_values(array_filter($autorises, fn($a) => !in_array($a['id'] . '|' . $a['login'], $connus, true)));
        $reg = TenantResolver::getApiConfig('acces', 'org_' . $cle) ?? [];
        json_ok(['cle' => $cle, 'nom' => $saApiOrgs[$cle]['nom'], 'comptes' => $comptes, 'erreur' => $erreur,
                 'orphelins' => count($orphelins), 'mise_a_jour' => $reg['mise_a_jour'] ?? null, 'par' => $reg['par'] ?? null]);
    }
    json_error('Famille de réglages inconnue.', 400);
}

if ($method !== 'POST') json_error('Méthode non supportée.', 405);
$b = get_body();
$famille = (string)($b['famille'] ?? '');
$portee = (string)($b['portee'] ?? '');
// Chorus Pro, Légifrance et API ajoutées : réglées dans l'organisation (Configuration → API).
// ── Sources d'API : ajout par l'adresse d'un site, format reconnu par le serveur ──
if ($famille === 'sources') {
    $d = is_array($b['donnees'] ?? null) ? $b['donnees'] : [];
    $op = (string)($b['op'] ?? '');
    $rg = ApiAnnuaires::reglage();
    $toutes = ApiAnnuaires::toutes();
    $orgLecture = array_key_first($saApiOrgs) ?? 'default';
    $ecrire = static function (array $rg) use ($saApiQui) {
        TenantResolver::setApiConfig('sources', 'defaut', ['ajoutees' => array_values($rg['ajoutees']), 'etats' => $rg['etats'],
                                                           'mise_a_jour' => date('Y-m-d H:i'), 'par' => $saApiQui]);
    };
    $journal = static fn(string $quoi) => class_exists('SecurityLog') ? SecurityLog::superAdminAction('api_sources', ['portee' => 'defaut', 'detail' => $quoi]) : null;
    try {
        if ($op === 'detecter' || $op === 'ajouter') {
            check_rate_limit('sa_sources_' . $saApiQui, 20, 300);
            @set_time_limit(150);   // un site en JavaScript demande plusieurs lectures (page, scripts, pistes)
            $det = ApiAnnuaires::detecter((string)($d['url'] ?? ''), $orgLecture);
            if ($op === 'detecter') json_ok(['detection' => $det]);
            if ($det['equivalent'] !== null) {
                $rg['etats'][$det['equivalent']] = true;
                $ecrire($rg);
                $journal('source intégrée activée : ' . $det['nom'] . ' (adresse saisie : ' . (string)($d['url'] ?? '') . ')');
                json_ok(['message' => 'Source « ' . $det['nom'] . ' » activée : proposée aux organisations.']);
            }
            foreach ($toutes as $x) if ($x['url'] === $det['url']) json_error('Cette source est déjà dans la liste (« ' . $x['nom'] . ' »).', 409);
            if (count($rg['ajoutees']) >= ApiAnnuaires::MAX_SOURCES) json_error(ApiAnnuaires::MAX_SOURCES . ' sources ajoutées au plus.', 422);
            $nom = trim(preg_replace('/[\x00-\x1f\x7f]/u', ' ', (string)($d['nom'] ?? '')));
            $nom = mb_substr($nom !== '' ? $nom : $det['nom'], 0, 80);
            $id = 's' . substr(hash('sha256', $det['url']), 0, 10);
            $rg['ajoutees'][] = ['id' => $id, 'nom' => $nom, 'url' => $det['url'], 'format' => $det['format'], 'api' => $det['total'], 'le' => date('Y-m-d H:i'), 'par' => $saApiQui];
            ApiAnnuaires::oublier($det['url']);
            $ecrire($rg);
            $journal('source ajoutée : ' . $nom . ' — ' . $det['url'] . ' (' . $det['format'] . ')');
            json_ok(['message' => 'Source « ' . $nom . ' » ajoutée : ' . ($det['total'] !== null ? $det['total'] . ' API' : 'liste paginée par le site') . '.']);
        }
        $id = (string)($d['id'] ?? '');
        if (!isset($toutes[$id])) json_error('Source inconnue.', 404);
        if ($op === 'activer') {
            $on = !empty($d['active']);
            $rg['etats'][$id] = $on;
            $ecrire($rg);
            $journal('source ' . ($on ? 'activée' : 'désactivée') . ' : ' . $toutes[$id]['nom']);
            json_ok(['message' => 'Source « ' . $toutes[$id]['nom'] . ' » ' . ($on ? 'proposée aux organisations.' : 'masquée aux organisations.')]);
        }
        if ($op === 'actualiser') {
            ApiAnnuaires::oublier($toutes[$id]['url']);
            json_ok(['message' => 'Liste « ' . $toutes[$id]['nom'] . ' » : elle sera relue à la prochaine consultation.']);
        }
        if ($op === 'retirer') {
            if ($toutes[$id]['integree']) json_error('Une source intégrée se désactive, elle ne se retire pas.', 422);
            $rg['ajoutees'] = array_values(array_filter($rg['ajoutees'], fn($x) => ($x['id'] ?? '') !== $id));
            unset($rg['etats'][$id]);
            ApiAnnuaires::oublier($toutes[$id]['url']);
            $ecrire($rg);
            $journal('source retirée : ' . $toutes[$id]['nom'] . ' — ' . $toutes[$id]['url']);
            json_ok(['message' => 'Source « ' . $toutes[$id]['nom'] . ' » retirée.']);
        }
    } catch (\InvalidArgumentException $e) {
        json_error($e->getMessage(), 422);
    } catch (\RuntimeException $e) {
        json_error($e->getMessage(), 502);
    }
    json_error('Opération inconnue.', 400);
}

// ── Domaines autorisés : liste blanche commune, acceptée en connaissance de cause ──
if ($famille === 'domaines') {
    $d = is_array($b['donnees'] ?? null) ? $b['donnees'] : [];
    if (($b['op'] ?? '') === 'refuser_demande') {
        $h = (string)($d['hote'] ?? ''); $o = (string)($d['org'] ?? '');
        ApiSecurite::enregistrerDemandes(array_values(array_filter(ApiSecurite::demandes(), fn($x) => !($x['hote'] === $h && $x['org'] === $o))));
        if (class_exists('SecurityLog')) SecurityLog::superAdminAction('api_domaines', ['portee' => 'defaut', 'detail' => "demande refusée : $h ($o)"]);
        json_ok(['message' => 'Demande refusée : « ' . $h . ' » reste non autorisé.']);
    }
    [$entrees, $erreurs] = ApiSecurite::lireDomaines((string)($d['texte'] ?? ''));
    if ($erreurs) json_error("Liste refusée :\n" . implode("\n", array_slice($erreurs, 0, 20)), 422);
    $avant = ApiSecurite::domaines();
    $nouveaux = array_values(array_diff($entrees, $avant['entrees']));
    if ($nouveaux && empty($d['accepter_risques'])) {
        json_error('Cochez « J\'ai pris connaissance des risques » : ' . implode(', ', $nouveaux) . ' ne sont pas vérifiés par Larka. '
            . 'Les organisations pourront y envoyer leurs clés et les saisies de leurs utilisateurs.', 422);
    }
    TenantResolver::setApiConfig('domaines', 'defaut', [
        'entrees' => $entrees, 'mise_a_jour' => date('Y-m-d H:i'), 'par' => $saApiQui,
        'acceptation' => $nouveaux ? ['par' => $saApiQui, 'le' => date('Y-m-d H:i'), 'ajouts' => $nouveaux] : $avant['acceptation'],
    ]);
    // Demandes satisfaites : retirées pour de bon (elles ne reviennent pas si le domaine est retiré plus tard).
    ApiSecurite::enregistrerDemandes(ApiSecurite::demandes());
    if (class_exists('SecurityLog')) SecurityLog::superAdminAction('api_domaines', ['portee' => 'defaut',
        'detail' => count($entrees) . ' domaine(s)' . ($nouveaux ? ' ; ajoutés (risques acceptés) : ' . implode(', ', $nouveaux) : '')]);
    json_ok(['message' => 'Liste blanche des domaines enregistrée (' . count($entrees) . ' domaine(s), en plus du catalogue).', 'entrees' => $entrees]);
}
if (!in_array($famille, ['reseau', 'acces'], true)) json_error('Famille de réglages inconnue (Chorus Pro, Légifrance et les API ajoutées se règlent dans chaque organisation : Configuration → API).', 400);
if ($portee === 'defaut') {
    if ($famille !== 'reseau') json_error('Pas de réglage par défaut pour cette famille.', 400);
    $cleReg = 'defaut';
    $libelle = 'réglage par défaut';
} elseif ($portee === 'org') {
    $cle = (string)($b['cle'] ?? '');
    if (!isset($saApiOrgs[$cle])) json_error('Organisation inconnue.', 404);
    $cleReg = 'org_' . $cle;
    $libelle = '« ' . $saApiOrgs[$cle]['nom'] . ' »';
} else {
    json_error('Portée invalide.', 400);
}

$journaliser = static function (string $quoi) use ($famille, $cleReg) {
    if (class_exists('SecurityLog')) SecurityLog::superAdminAction('api_' . $famille, ['portee' => $cleReg, 'detail' => $quoi]);
};

if (!empty($b['reinitialiser'])) {
    TenantResolver::setApiConfig($famille, $cleReg, null);
    ConnectReseau::oublierCache();
    $journaliser('réinitialisé');
    json_ok(['message' => $portee === 'org' ? "Réglages retirés : $libelle hérite désormais du réglage par défaut." : 'Réglage par défaut retiré.']);
}

$d = is_array($b['donnees'] ?? null) ? $b['donnees'] : [];

if ($famille === 'reseau') {
    [$pol, $erreurs] = ConnectReseau::normaliserAvecErreurs([
        'mode' => $d['mode'] ?? null,
        'entrees' => (string)($d['texte'] ?? ''),
        'boucle_locale' => $d['boucle_locale'] ?? false,
        'detection' => $d['detection'] ?? false,
    ]);
    if ($erreurs) json_error("Liste blanche refusée :\n" . implode("\n", array_slice($erreurs, 0, 20)), 422);
    $pol['mise_a_jour'] = date('Y-m-d H:i');
    $pol['par'] = $saApiQui;
    TenantResolver::setApiConfig('reseau', $cleReg, $pol);
    ConnectReseau::oublierCache();
    $journaliser(count($pol['entrees']) . ' entrée(s), mode ' . $pol['mode'] . ($pol['boucle_locale'] ? ', boucle locale' : '') . ($pol['detection'] ? ', détection' : ''));
    json_ok(['message' => "Politique réseau enregistrée pour $libelle (" . count($pol['entrees']) . ' entrée(s)).',
             'politique' => $pol, 'texte' => ConnectReseau::versTexte($pol['entrees'])]);
}

// ── Accès à l'onglet Configuration → API ─────────────────────────────────────
// Comptes désignés par numéro ET identifiant, de rôle gestionnaire, existants
// dans la base de l'organisation au moment de l'enregistrement.
$ids = array_values(array_unique(array_map('intval', (array)($d['ids'] ?? []))));
if (count($ids) > 200) json_error('Trop de comptes.', 422);
try {
    $parId = [];
    foreach ($saApiComptes($cle) as $u) $parId[(int)$u['id']] = $u;
} catch (\Throwable $e) {
    json_error('Comptes de l\'organisation illisibles : accès non modifié.', 502);
}
$comptes = [];
foreach ($ids as $id) {
    if (!isset($parId[$id])) json_error("Compte n° $id introuvable, ou sans rôle gestionnaire, dans cette organisation.", 422);
    $comptes[] = ['id' => $id, 'login' => mb_strtolower((string)$parId[$id]['login'])];
}
TenantResolver::setApiConfig('acces', $cleReg, ['comptes' => $comptes, 'mise_a_jour' => date('Y-m-d H:i'), 'par' => $saApiQui]);
$journaliser(count($comptes) . ' compte(s) : ' . implode(', ', array_column($comptes, 'login')));
json_ok(['message' => "Onglet API : " . count($comptes) . " compte(s) autorisé(s) pour $libelle."]);

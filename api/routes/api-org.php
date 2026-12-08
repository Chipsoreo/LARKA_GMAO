<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Routes : Configuration → API (API de l'organisation, voir api/ApiOrg.php)
 *
 *   GET  org_api_acces     l'utilisateur a-t-il l'onglet ? (tout compte connecté)
 *   GET  org_api           état : Chorus Pro, Légifrance, API ajoutées (secrets masqués)
 *   POST org_api           {famille: chorus|legifrance|perso, donnees}
 *                          {famille, reinitialiser: true}        revenir à la configuration du serveur
 *                          {famille, reprendre_serveur: true}    copier ici la configuration du serveur
 *                          {famille: 'perso', supprimer: id}
 *   POST org_api           {famille: 'page', id, page}           description JSON de la page de l'API (api/ApiPage.php)
 *   POST org_api           {famille: 'module', id, module, accorder}   module autorisé (ou non) à appeler l'API
 *   POST org_api_tester    {famille: chorus|legifrance|perso, id?}
 *   GET  org_api_pages     pages d'API du menu ([] pour un compte non autorisé)
 *   GET  org_api_page&id=  description d'une page
 *   POST org_api_page_executer {id, variables}   exécute les requêtes de la page
 *
 * Réservé aux comptes autorisés par le Super Admin (ApiOrg::autorise), revérifié
 * à chaque requête.
 */

if (!in_array($action, ['org_api_acces', 'org_api', 'org_api_tester', 'org_api_pages', 'org_api_page', 'org_api_page_executer', 'org_api_points_connect',
                         'org_api_catalogue', 'org_api_risques', 'org_api_annuaire', 'org_api_annuaire_detail', 'org_api_demande_domaine', 'carte_tuile'], true)) return;

require_once __DIR__ . '/../ApiOrg.php';
require_once __DIR__ . '/../ApiPage.php';
if (is_file(__DIR__ . '/../ConfigCrypto.php')) require_once __DIR__ . '/../ConfigCrypto.php';

$aoUser = require_auth();
$aoOrg = ApiOrg::org();

// ── Fond de carte des pages d'API (bloc « carte ») : tuiles du Plan IGN, servies par Larka ──
// Le navigateur ne joint jamais de serveur extérieur (politique de sécurité du contenu : « self ») :
// Larka télécharge la tuile (politique réseau appliquée), la garde 30 jours et la renvoie.
if ($action === 'carte_tuile') {
    $z = (int)($_GET['z'] ?? -1); $x = (int)($_GET['x'] ?? -1); $y = (int)($_GET['y'] ?? -1);
    if ((string)$z !== (string)($_GET['z'] ?? '') || (string)$x !== (string)($_GET['x'] ?? '') || (string)$y !== (string)($_GET['y'] ?? '')
        || $z < 0 || $z > 19 || $x < 0 || $y < 0 || $x >= (1 << $z) || $y >= (1 << $z)) json_error('Tuile inconnue.', 400);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    $dir = dirname(__DIR__, 2) . "/data/cache/tuiles/$z/$x";
    $f = "$dir/$y.png";
    if (!is_file($f) || filemtime($f) < time() - 30 * 86400) {
        check_rate_limit('carte_tuile_' . $aoOrg . '_' . (string)($aoUser['Login'] ?? '?'), 1200, 300);
        $url = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal'
             . "&TILEMATRIXSET=PM&FORMAT=image/png&TILEMATRIX=$z&TILEROW=$y&TILECOL=$x";
        // Autre fond de carte (config.json : "carte_tuiles": "https://…/{z}/{x}/{y}.png") ; la politique réseau s'applique.
        $cfgT = json_decode((string)@file_get_contents(dirname(__DIR__, 2) . '/config.json'), true);
        $u = is_array($cfgT) ? (string)($cfgT['carte_tuiles'] ?? '') : '';
        if (str_starts_with($u, 'https://') && str_contains($u, '{z}') && str_contains($u, '{x}') && str_contains($u, '{y}') && strlen($u) < 300) {
            $url = str_replace(['{z}', '{x}', '{y}'], [$z, $x, $y], $u);
        }
        $r = ApiOrg::telecharger($url, $aoOrg, 600000);
        if ($r['erreur'] !== null || $r['code'] !== 200 || !preg_match('#^image/(png|jpeg)#i', $r['type']) || strlen($r['corps']) >= 600000
            || !(str_starts_with($r['corps'], "\x89PNG") || str_starts_with($r['corps'], "\xFF\xD8"))) {
            http_response_code(404); header('Content-Type: text/plain; charset=utf-8'); echo 'Tuile indisponible.'; exit;
        }
        // Cache borné : au plus 40 000 tuiles (~1 Go). Au-delà, les tuiles de plus de 30 jours sont
        // purgées (une fois par heure au plus) ; s'il est encore plein, la tuile est servie sans être gardée.
        $racineT = dirname(__DIR__, 2) . '/data/cache/tuiles';
        $compte = $racineT . '/.compte';
        $n = is_file($compte) ? (int)@file_get_contents($compte) : 0;
        if ($n >= 40000 && (!is_file($compte) || filemtime($compte) < time() - 3600)) {
            $n = 0;
            $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($racineT, FilesystemIterator::SKIP_DOTS));
            foreach ($it as $fi) {
                if (!$fi->isFile() || $fi->getFilename() === '.compte') continue;
                if ($fi->getMTime() < time() - 30 * 86400) @unlink($fi->getPathname()); else $n++;
            }
            @file_put_contents($compte, (string)$n, LOCK_EX);
        }
        if ($n < 40000) {
            if (!is_dir($dir)) @mkdir($dir, 0700, true);
            if (@file_put_contents($f, $r['corps'], LOCK_EX) !== false) @file_put_contents($compte, (string)($n + 1), LOCK_EX);
        }
        $corps = $r['corps'];
    } else {
        $corps = (string)file_get_contents($f);
    }
    header('Content-Type: ' . (str_starts_with($corps, "\xFF\xD8") ? 'image/jpeg' : 'image/png'));
    header('Cache-Control: private, max-age=604800');
    header('X-Content-Type-Options: nosniff');
    echo $corps;
    exit;
}

if ($action === 'org_api_acces') {
    json_ok(['autorise' => ApiOrg::autorise($aoUser, $aoOrg)]);
}

// Menu : une page par API active (comptes autorisés seulement ; les autres reçoivent une liste vide).
if ($action === 'org_api_pages') {
    if (!ApiOrg::autorise($aoUser, $aoOrg)) json_ok(['pages' => []]);
    $pages = [];
    foreach (ApiOrg::persoListe($aoOrg) as $e) {
        if (empty($e['actif']) || ($e['page_active'] ?? true) === false || !is_array($e['page'] ?? null)) continue;
        $pages[] = ['id' => (string)$e['id'], 'titre' => (string)$e['page']['titre'], 'icone' => (string)($e['page']['icone'] ?? 'plug'),
                    'demo' => ApiPage::base($e)[1]];
    }
    json_ok(['pages' => $pages]);
}

if (!ApiOrg::autorise($aoUser, $aoOrg)) {
    refuser_acces($aoUser, 'api_org_non_autorise', 'Onglet API : accès non accordé à ce compte (Super Admin → API & intégrations → Accès).');
}

$aoQui = (string)($aoUser['Login'] ?? (!empty($_SESSION['superadmin']['authenticated']) ? 'superadmin:' . ($_SESSION['superadmin']['login'] ?? '?') : '?'));
$aoMulti = TenantResolver::isMultiTenant();
$aoJournal = static function (string $famille, string $quoi) use ($aoUser, $aoOrg, $aoQui): void {
    if (class_exists('SecurityLog')) {
        SecurityLog::audit('api_org', ['login' => $aoQui, 'tenant' => $aoOrg, 'famille' => $famille, 'detail' => mb_substr($quoi, 0, 200)]);
    }
    if (class_exists('Journal')) Journal::log(Journal::AUDIT, 'api', "API de l'organisation — $famille : $quoi");
};

/** Configuration du serveur (config.json + .env, secrets en clair en mémoire), et s'applique-t-elle ici ? */
$aoServeur = static function (string $famille) use ($aoMulti, $aoOrg): array {
    if ($famille === 'chorus') {
        $c = function_exists('cfg') ? (cfg('chorus_pro') ?? []) : [];
        $c = is_array($c) ? $c : [];
        $pourElle = !$aoMulti || trim((string)($c['organisation'] ?? '')) === $aoOrg;
        return ['config' => $c, 'pour_elle' => $pourElle];
    }
    $c = function_exists('cfg') ? (cfg('legifrance') ?? []) : [];
    return ['config' => is_array($c) ? $c : [], 'pour_elle' => true];   // Légifrance : données publiques, héritées partout
};
$aoResumeServeur = static function (string $famille) use ($aoServeur): array {
    $s = $aoServeur($famille);
    $c = $s['config'];
    $hotesOfficiels = true;
    foreach (['api_base_url', 'oauth_url'] as $k) {
        $u = trim((string)($c[$k] ?? ''));
        if ($u === '') continue;
        $h = strtolower((string)parse_url($u, PHP_URL_HOST));
        if (!preg_match('/(^|\.)piste\.gouv\.fr$/', $h)) $hotesOfficiels = false;
    }
    return [
        's_applique'    => $s['pour_elle'],
        'actif'         => !empty($c['actif']),
        'environnement' => ($c['environnement'] ?? 'sandbox') === 'production' ? 'production' : 'sandbox',
        'configure'     => trim((string)($c['client_id'] ?? '')) !== '' && trim((string)($c['client_secret'] ?? '')) !== '',
        'hotes_officiels' => $hotesOfficiels,
    ];
};

/** Modules actifs qui déclarent des API de l'organisation, rangés par API (Configuration → API → Modules). */
$aoModules = static function () use ($db, $aoUser, $aoOrg): array {
    try {
        require_once __DIR__ . '/../extensions/Registre.php';
        return ApiOrg::modulesDemandeurs(ExtRegistre::pourBase($db, $aoUser)->actives(), ApiOrg::persoListe($aoOrg));
    } catch (\Throwable $e) {
        return [];
    }
};
$aoEtat = static function () use ($aoOrg, $aoMulti, $aoResumeServeur, $aoUser, $aoModules): array {
    $nom = 'Cette installation';
    if ($aoMulti) {
        try { $t = TenantResolver::getAllTenants()[$aoOrg] ?? null; if ($t) $nom = (string)($t['nom'] ?? $aoOrg); } catch (\Throwable $e) {}
    }
    return [
        'org' => $aoOrg, 'nom' => $nom, 'multi' => $aoMulti, 'exploitant' => est_exploitant_serveur($aoUser),
        'chorus' => ['config' => ApiOrg::chorusPublic(TenantResolver::getApiConfig('chorus', 'org_' . $aoOrg)), 'serveur' => $aoResumeServeur('chorus')],
        'legifrance' => ['config' => ApiOrg::legifrancePublic(ApiOrg::legifranceOrg($aoOrg)), 'serveur' => $aoResumeServeur('legifrance')],
        'perso' => array_map([ApiOrg::class, 'persoPublic'], ApiOrg::persoListe($aoOrg)),
        'modules' => $aoModules(),
        'auths' => ApiOrg::AUTHS,
        'max_perso' => ApiOrg::MAX_PERSO,
    ];
};

$aoViderJetons = static function (string $famille): void {
    $motif = $famille === 'chorus' ? 'chorus_token_*.json' : 'legifrance_*token*.json';
    foreach (glob(dirname(__DIR__, 2) . '/data/' . $motif) ?: [] as $f) @unlink($f);
};

// ── Pages d'API ──────────────────────────────────────────────────────────────
/**
 * Points Larka Connect cités par une page : ils doivent exister dans CETTE organisation
 * (la lecture des mesures repasse de toute façon par connect_mesures, avec ses contrôles).
 */
$aoVerifierPoints = static function (array $page) use ($db): void {
    $ids = ApiPage::pointsConnect($page);
    if (!$ids) return;
    require_once __DIR__ . '/../connect/Connect.php';
    require_once __DIR__ . '/../SupervisionLien.php';
    Connect::charger();
    if (!Connect::actifServeur() || !Connect::actifPour($db)) json_error('Page non enregistrée — séries « connect » : Larka Connect n\'est pas activé pour votre organisation.', 422);
    if (SupervisionLien::distante($db)) return;   // points sur le serveur de supervision : vérifiés à la lecture
    $manquants = array_values(array_filter($ids, fn($id) => !(new ConnectDepot($db))->point($id)));
    if ($manquants) json_error('Page non enregistrée — point(s) Larka Connect introuvable(s) : n° ' . implode(', ', $manquants) . '.', 422);
};
/** Points Larka Connect de l'organisation, pour l'aide de l'éditeur (n°, nom, unité, passerelle). */
if ($action === 'org_api_points_connect') {
    require_once __DIR__ . '/../connect/Connect.php';
    require_once __DIR__ . '/../SupervisionLien.php';
    Connect::charger();
    if (!Connect::actifServeur() || !Connect::actifPour($db) || SupervisionLien::distante($db)) json_ok(['points' => [], 'actif' => Connect::actifServeur() && Connect::actifPour($db)]);
    $rows = $db->fetchAll("SELECT pt.Id, pt.Nom, pt.Unite, pa.Nom AS Passerelle FROM ConnectPoints pt JOIN ConnectPasserelles pa ON pa.Id = pt.PasserelleId
                            ORDER BY pa.Nom, pt.Nom", []);
    json_ok(['actif' => true, 'points' => array_map(fn($r) => ['id' => (int)$r['Id'], 'nom' => (string)$r['Nom'], 'unite' => (string)($r['Unite'] ?? ''),
                                                              'passerelle' => (string)$r['Passerelle']], array_slice($rows, 0, 2000))]);
}
$aoApiDePage = static function (string $id) use ($aoOrg): array {
    $e = ApiOrg::persoTrouver($aoOrg, $id);
    if (!$e || !is_array($e['page'] ?? null)) json_error('Page d\'API introuvable.', 404);
    if (empty($e['actif'])) json_error('Cette API est désactivée (Configuration → API).', 409);
    return $e;
};
if ($action === 'org_api_page') {
    $e = $aoApiDePage((string)($_GET['id'] ?? ''));
    [$base, $demo] = ApiPage::base($e);
    json_ok(['id' => $e['id'], 'nom' => $e['nom'], 'page' => $e['page'], 'demo' => $demo, 'base_hote' => (string)parse_url($base, PHP_URL_HOST),
             'demo_disponible' => trim((string)($e['url_demo'] ?? '')) !== '']);
}
if ($action === 'org_api_page_executer') {
    if ($method !== 'POST') json_error('Méthode non supportée.', 405);
    check_rate_limit('org_api_page_' . $aoOrg . '_' . $aoQui, 60, 300);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    if (!ApiPage::verrouiller($aoOrg, $aoQui)) json_error('Trop de pages d\'API en cours en même temps (' . ApiPage::SIMULTANEES['compte'] . ' par compte, '
        . ApiPage::SIMULTANEES['org'] . ' pour l\'organisation) : attendez la fin des précédentes.', 429);
    $b = get_body();
    $e = $aoApiDePage((string)($b['id'] ?? ''));
    $r = ApiPage::executer($e, $e['page'], is_array($b['variables'] ?? null) ? $b['variables'] : [], $aoOrg);
    if (class_exists('SecurityLog')) SecurityLog::audit('api_org_page', ['login' => $aoQui, 'tenant' => $aoOrg, 'api' => (string)$e['nom'],
        'demo' => $r['demo'], 'success' => !$r['erreurs'] && !array_filter($r['requetes'], fn($x) => !$x['ok'])]);
    json_ok($r);
}

if ($action === 'org_api' && $method === 'GET') {
    json_ok($aoEtat());
}

// ── Catalogue d'API vérifiées et liste blanche (lecture) ─────────────────────
if ($action === 'org_api_catalogue') {
    $dom = ApiSecurite::domaines();
    require_once __DIR__ . '/../ApiAnnuaires.php';
    json_ok(['catalogue' => ApiSecurite::catalogue(), 'domaines' => $dom['entrees'], 'annuaires' => ApiAnnuaires::actives(),
             'regles' => ['HTTPS seulement, certificat toujours vérifié (TLS 1.2 au moins).',
                          'Domaines du catalogue, ou listés par le Super Admin ; aucun autre.',
                          'Risques expliqués, acceptés par case à cocher pour chaque configuration.',
                          'Réponses lues en JSON strict ; jamais exécutées, affichées en texte.',
                          'Clé chiffrée, jamais renvoyée, masquée si un service la recopie ; interdite en clair dans une page.']]);
}

// ── Sources d'API (annuaires) : listes à parcourir, des suggestions, jamais de confiance ──
if ($action === 'org_api_annuaire' || $action === 'org_api_annuaire_detail') {
    require_once __DIR__ . '/../ApiAnnuaires.php';
    check_rate_limit('org_api_annuaire_' . $aoOrg . '_' . $aoQui, 60, 300);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    try {
        $src = (string)($_GET['source'] ?? '');
        if ($action === 'org_api_annuaire') {
            json_ok(ApiAnnuaires::parcourir($src, (string)($_GET['categorie'] ?? ''), (string)($_GET['q'] ?? ''), (int)($_GET['page'] ?? 1), $aoOrg));
        }
        json_ok(['api' => ApiAnnuaires::detail($src, (string)($_GET['id'] ?? ''), $aoOrg)]);
    } catch (\InvalidArgumentException $e) {
        json_error($e->getMessage(), 422);
    } catch (\RuntimeException $e) {
        json_error($e->getMessage(), 502);
    }
}

// ── Risques d'une configuration en cours de saisie (formulaire) ──────────────
if ($action === 'org_api_risques') {
    if ($method !== 'POST') json_error('Méthode non supportée.', 405);
    check_rate_limit('org_api_risques_' . $aoOrg . '_' . $aoQui, 120, 300);
    $b = get_body();
    $d = is_array($b['donnees'] ?? null) ? $b['donnees'] : [];
    $avant = ($d['id'] ?? '') !== '' ? ApiOrg::persoTrouver($aoOrg, (string)$d['id']) : null;
    $auth = isset(ApiOrg::AUTHS[(string)($d['auth'] ?? '')]) ? (string)$d['auth'] : 'aucune';
    $e = ['url' => trim((string)($d['url'] ?? '')), 'url_demo' => trim((string)($d['url_demo'] ?? '')), 'token_url' => trim((string)($d['token_url'] ?? '')),
          'auth' => $auth, 'nom_cle' => trim((string)($d['nom_cle'] ?? '')) ?: ($auth === 'cle_parametre' ? 'api_key' : ($auth === 'cle_entete' ? 'X-API-Key' : '')),
          'risques_acceptes' => $avant['risques_acceptes'] ?? null];
    $refus = [];
    foreach (['url' => 'Adresse de l\'API', 'url_demo' => 'Adresse de démo', 'token_url' => 'Adresse du jeton OAuth'] as $k => $lib) {
        if ($e[$k] === '' || ($k === 'token_url' && $auth !== 'oauth2')) continue;
        try { ApiSecurite::verifierUrl($e[$k], $lib); } catch (\InvalidArgumentException $x) { $refus[] = $x->getMessage(); }
    }
    $hote = (string)ApiSecurite::hoteNormalise((string)parse_url($e['url'], PHP_URL_HOST));
    $risques = $e['url'] !== '' ? ApiSecurite::risques($e) : [];
    $cat = $hote !== '' ? ApiSecurite::entreePourHote($hote) : null;
    // Domaine refusé (hors catalogue et hors liste) : seul le Super Admin peut l'autoriser ; une demande peut lui être faite.
    $aDemander = $hote !== '' && ApiSecurite::hoteAutorise($hote)[0] === null && strtolower((string)parse_url($e['url'], PHP_URL_SCHEME)) === 'https';
    json_ok(['refus' => $refus, 'risques' => $risques, 'requis' => ApiSecurite::acquittementRequis($risques),
             'deja_acceptes' => $risques && ApiSecurite::risquesAcceptes($e, $risques) && ApiSecurite::acquittementRequis($risques),
             'catalogue' => $cat ? ['id' => $cat['id'], 'nom' => $cat['nom']] : null,
             'a_demander' => $aDemander ? $hote : null, 'demande' => $aDemander ? ApiSecurite::demandeEnAttente($hote, $aoOrg) : null]);
}

// ── Demande d'autorisation d'un domaine au Super Admin ───────────────────────
if ($action === 'org_api_demande_domaine') {
    if ($method !== 'POST') json_error('Méthode non supportée.', 405);
    check_rate_limit('org_api_demande_' . $aoOrg . '_' . $aoQui, 10, 3600);
    $b = get_body();
    $url = trim((string)($b['url'] ?? ''));
    $hote = (string)ApiSecurite::hoteNormalise((string)parse_url($url, PHP_URL_HOST));
    if ($hote === '' || strtolower((string)parse_url($url, PHP_URL_SCHEME)) !== 'https') json_error('Adresse https:// attendue.', 422);
    if (ApiSecurite::hoteAutorise($hote)[0] !== null) json_error('Ce domaine est déjà autorisé : rechargez le formulaire.', 409);
    if (ApiSecurite::demandeEnAttente($hote, $aoOrg)) json_ok(['message' => 'Demande déjà envoyée : en attente du Super Admin.']);
    $propre = fn($t, $n) => mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]+/u', ' ', strip_tags((string)$t))), 0, $n);
    $l = ApiSecurite::demandes();
    $l[] = ['hote' => $hote, 'org' => $aoOrg, 'par' => $aoQui, 'le' => date('Y-m-d H:i'), 'api' => $propre($b['nom'] ?? '', 80), 'motif' => $propre($b['motif'] ?? '', 300)];
    ApiSecurite::enregistrerDemandes($l);
    if (class_exists('SecurityLog')) SecurityLog::audit('api_domaine_demande', ['org' => $aoOrg, 'hote' => $hote, 'par' => $aoQui]);
    json_ok(['message' => 'Demande envoyée au Super Admin pour « ' . $hote . ' ». Revenez à ce formulaire une fois le domaine autorisé : la case des risques apparaîtra.']);
}

if ($action === 'org_api') {
    if ($method !== 'POST') json_error('Méthode non supportée.', 405);
    check_rate_limit('org_api_' . $aoOrg . '_' . $aoQui, 60, 300);
    $b = get_body();
    $famille = (string)($b['famille'] ?? '');
    if (!in_array($famille, ['chorus', 'legifrance', 'perso', 'page', 'module'], true)) json_error('Famille d\'API inconnue.', 400);
    $cleReg = 'org_' . $aoOrg;
    $nomF = ['chorus' => 'Chorus Pro', 'legifrance' => 'Légifrance', 'perso' => 'API ajoutée', 'page' => 'Page d\'API', 'module' => 'Module'][$famille];

    try {
        // ── Page d'une API (description JSON) ────────────────────────────────
        if ($famille === 'page') {
            $id = (string)($b['id'] ?? '');
            $liste = ApiOrg::persoListe($aoOrg);
            $i = array_search($id, array_map(fn($x) => (string)($x['id'] ?? ''), $liste), true);
            if ($i === false) json_error('API introuvable.', 404);
            if (!empty($b['regenerer'])) {
                $page = ApiPage::valider(ApiPage::parDefaut($liste[$i]))[0];
            } else {
                [$page, $erreurs] = ApiPage::valider($b['page'] ?? null);
                if ($page === null) json_error('Page non enregistrée — ' . implode(' · ', array_slice($erreurs, 0, 12)), 422);
                // Une clé d'API de l'organisation écrite en clair dans la page (qui part vers le navigateur) : refusée.
                $texteP = json_encode($page, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                foreach ($liste as $x) {
                    $sec = ApiOrg::dechiffrer($x['secret'] ?? '');
                    foreach (ApiSecurite::formesSecretes([$sec]) as $f) {
                        if (str_contains($texteP, $f)) json_error('Page non enregistrée — elle contient en clair la clé de l\'API « ' . $x['nom'] . ' ». Les clés se règlent dans Configuration → API (chiffrées) ; Larka les ajoute lui-même.', 422);
                    }
                }
                $aoVerifierPoints($page);
                // Requêtes vers une autre API de l'organisation : citée par son id ou son nom, gardée par son id.
                foreach ($page['requetes'] as $k => $rq) {
                    if (!isset($rq['api'])) continue;
                    $trouve = null;
                    foreach ($liste as $x) {
                        if (($x['id'] ?? '') === $rq['api'] || mb_strtolower(trim((string)($x['nom'] ?? ''))) === mb_strtolower($rq['api'])) { $trouve = $x; break; }
                    }
                    if (!$trouve) json_error('Page non enregistrée — requetes[' . $k . '].api : « ' . $rq['api'] . ' » n\'est pas une API de l\'organisation (Configuration → API).', 422);
                    if (($trouve['id'] ?? '') === $id) unset($page['requetes'][$k]['api']);
                    else $page['requetes'][$k]['api'] = (string)$trouve['id'];
                }
            }
            $liste[$i]['page'] = $page;
            if (array_key_exists('page_active', $b)) $liste[$i]['page_active'] = !empty($b['page_active']);
            ApiOrg::persoEnregistrer($aoOrg, $liste);
            $aoJournal('page', '« ' . $liste[$i]['nom'] . ' » : page ' . (!empty($b['regenerer']) ? 'régénérée' : 'modifiée'));
            json_ok(['message' => 'Page « ' . $page['titre'] . ' » enregistrée.', 'page' => $page] + $aoEtat());
        }

        // ── Module autorisé (ou non) à appeler une API de l'organisation ──────
        // Seul un compte de l'onglet API le décide (cette route), pour ce que le module fait
        // aujourd'hui : l'empreinte est recalculée ici, d'après le module installé, jamais reçue.
        if ($famille === 'module') {
            $id = (string)($b['id'] ?? '');
            $mod = (string)($b['module'] ?? '');
            $liste = ApiOrg::persoListe($aoOrg);
            $i = array_search($id, array_map(fn($x) => (string)($x['id'] ?? ''), $liste), true);
            if ($i === false) json_error('API introuvable.', 404);
            if (!preg_match('/^[a-z0-9.\-]{3,80}$/', $mod)) json_error('Module invalide.', 422);
            $nomApi = (string)$liste[$i]['nom'];
            if (empty($b['accorder'])) {
                if (!isset($liste[$i]['modules'][$mod])) json_error('Ce module n\'était pas autorisé.', 404);
                unset($liste[$i]['modules'][$mod]);
                ApiOrg::persoEnregistrer($aoOrg, $liste);
                $aoJournal('module', "« $mod » n'est plus autorisé à appeler « $nomApi »");
                json_ok(['message' => "Le module « $mod » ne peut plus appeler « $nomApi »."] + $aoEtat());
            }
            $x = null;
            foreach ($aoModules()[$id] ?? [] as $y) if ($y['module'] === $mod) $x = $y;
            if (!$x) json_error("Ce module n'est pas actif, ou ne déclare pas l'API « $nomApi ».", 422);
            if (!is_array($liste[$i]['modules'] ?? null)) $liste[$i]['modules'] = [];
            $liste[$i]['modules'][$mod] = ['empreinte' => $x['empreinte'], 'par' => $aoQui, 'le' => date('Y-m-d H:i')];
            ApiOrg::persoEnregistrer($aoOrg, $liste);
            $roles = array_values(array_unique(array_merge(...array_map(fn($p) => $p['roles'], $x['pages'] ?: [['roles' => []]]))));
            $aoJournal('module', "« $mod » autorisé à appeler « $nomApi » (" . implode('/', $x['methodes']) . ', rôles : ' . implode(', ', $roles) . ')');
            json_ok(['message' => "Le module « {$x['nom']} » peut appeler « $nomApi »."] + $aoEtat());
        }

        // ── API ajoutées à la main ───────────────────────────────────────────
        if ($famille === 'perso') {
            $liste = ApiOrg::persoListe($aoOrg);
            if (isset($b['supprimer'])) {
                $id = (string)$b['supprimer'];
                $avant = count($liste);
                $nomSup = '';
                $liste = array_values(array_filter($liste, function ($e) use ($id, &$nomSup) {
                    if (($e['id'] ?? '') === $id) { $nomSup = (string)($e['nom'] ?? ''); return false; }
                    return true;
                }));
                if (count($liste) === $avant) json_error('API introuvable.', 404);
                ApiOrg::persoEnregistrer($aoOrg, $liste);
                $aoJournal('perso', "« $nomSup » supprimée");
                json_ok(['message' => "API « $nomSup » supprimée."] + $aoEtat());
            }
            $d = is_array($b['donnees'] ?? null) ? $b['donnees'] : [];
            $id = (string)($d['id'] ?? '');
            $avant = $id !== '' ? ApiOrg::persoTrouver($aoOrg, $id) : null;
            if ($id !== '' && !$avant) json_error('API introuvable.', 404);
            if (!$avant && count($liste) >= ApiOrg::MAX_PERSO) json_error('Nombre maximal d\'API atteint (' . ApiOrg::MAX_PERSO . ').', 422);
            $e = ApiOrg::persoNormaliser($d, $avant, $aoQui);
            // Si l'adresse ou l'authentification changent, l'ancien résultat d'essai ne vaut plus.
            if ($avant && (($avant['url'] ?? '') !== $e['url'] || ($avant['auth'] ?? '') !== $e['auth'] || ($avant['token_url'] ?? '') !== $e['token_url'])) $e['dernier_test'] = null;
            foreach (ApiOrg::persoListe($aoOrg) as $x) {
                if (($x['id'] ?? '') !== $e['id'] && mb_strtolower((string)$x['nom']) === mb_strtolower($e['nom'])) json_error("Une API porte déjà le nom « {$e['nom']} ».", 422);
            }
            $trouve = false;
            foreach ($liste as $i => $x) { if (($x['id'] ?? '') === $e['id']) { $liste[$i] = $e; $trouve = true; } }
            if (!$trouve) $liste[] = $e;
            ApiOrg::persoEnregistrer($aoOrg, $liste);
            $aoJournal('perso', '« ' . $e['nom'] . ' » ' . ($avant ? 'modifiée' : 'ajoutée') . ' (' . parse_url($e['url'], PHP_URL_HOST) . ', ' . $e['auth'] . ')');
            json_ok(['message' => 'API « ' . $e['nom'] . ' » enregistrée.', 'id' => $e['id']] + $aoEtat());
        }

        // ── Chorus Pro / Légifrance ──────────────────────────────────────────
        if (!empty($b['reinitialiser'])) {
            TenantResolver::setApiConfig($famille, $cleReg, null);
            $aoViderJetons($famille);
            $aoJournal($famille, 'configuration propre retirée');
            json_ok(['message' => "$nomF : configuration propre retirée."] + $aoEtat());
        }

        $avant = TenantResolver::getApiConfig($famille, $cleReg);

        if (!empty($b['reprendre_serveur'])) {
            $s = $aoServeur($famille);
            $r = $aoResumeServeur($famille);
            if (!$s['pour_elle']) json_error("$nomF : la configuration du serveur n'est pas rattachée à cette organisation.", 409);
            if (!$r['configure']) json_error("$nomF : la configuration du serveur n'a pas d'identifiants à reprendre.", 409);
            $c = $s['config'];
            $donnees = ['utiliser' => true] + $c;
            if ($famille === 'chorus') {
                $donnees['allowed_domains'] = (array)($c['visibility']['allowed_domains'] ?? []);
                $donnees['require_microsoft'] = !empty($c['visibility']['require_microsoft']);
                $nouv = ApiOrg::chorusNormaliser($donnees, null, est_exploitant_serveur($aoUser));
            } else {
                $nouv = ApiOrg::legifranceNormaliser($donnees, null, est_exploitant_serveur($aoUser));
            }
        } else {
            $d = is_array($b['donnees'] ?? null) ? $b['donnees'] : [];
            $expl = est_exploitant_serveur($aoUser);
            $nouv = $famille === 'chorus' ? ApiOrg::chorusNormaliser($d, $avant, $expl) : ApiOrg::legifranceNormaliser($d, $avant, $expl);
        }
        $nouv['mise_a_jour'] = date('Y-m-d H:i');
        $nouv['par'] = $aoQui;
        TenantResolver::setApiConfig($famille, $cleReg, $nouv);
        $aoViderJetons($famille);
        $aoJournal($famille, (!empty($b['reprendre_serveur']) ? 'reprise de la configuration du serveur, ' : '')
            . ($nouv['utiliser'] ? 'configuration propre' : 'configuration du serveur') . ', ' . ($nouv['actif'] ? 'actif' : 'inactif') . ', ' . $nouv['environnement']);
        json_ok(['message' => "$nomF enregistré pour cette organisation."] + $aoEtat());
    } catch (\InvalidArgumentException $e) {
        json_error($e->getMessage(), 422);
    }
}

if ($action === 'org_api_tester') {
    if ($method !== 'POST') json_error('Méthode non supportée.', 405);
    check_rate_limit('org_api_tester_' . $aoOrg . '_' . $aoQui, 30, 300);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    $b = get_body();
    $famille = (string)($b['famille'] ?? '');

    if ($famille === 'perso') {
        $id = (string)($b['id'] ?? '');
        $e = ApiOrg::persoTrouver($aoOrg, $id);
        if (!$e) json_error('API introuvable.', 404);
        $r = ApiOrg::tester($e, $aoOrg);
        // Résultat conservé avec l'API (sans aucun contenu de réponse).
        $liste = ApiOrg::persoListe($aoOrg);
        foreach ($liste as $i => $x) {
            if (($x['id'] ?? '') === $id) $liste[$i]['dernier_test'] = ['ok' => $r['ok'], 'le' => date('Y-m-d H:i'), 'par' => $aoQui,
                'message' => (string)(end($r['etapes'])['message'] ?? '')];
        }
        ApiOrg::persoEnregistrer($aoOrg, $liste);
        $aoJournal('perso', 'essai de « ' . $e['nom'] . ' » : ' . ($r['ok'] ? 'réussi' : 'échec'));
        json_ok($r);
    }

    if ($famille === 'legifrance') {
        if (!function_exists('lf_get_token')) json_error('Client Légifrance indisponible.', 500);
        lf_require_ready();
        $t0 = microtime(true);
        $jeton = lf_get_token();   // json_error() en cas d'échec, avec le message de PISTE
        json_ok(['ok' => $jeton !== '', 'etapes' => [['etape' => 'Jeton OAuth (PISTE)', 'ok' => true, 'code' => 200,
                 'ms' => (int)round((microtime(true) - $t0) * 1000), 'message' => 'jeton obtenu (' . (lf_cfg('_propre', false) ? 'configuration de l\'organisation' : 'configuration du serveur') . ')']]]);
    }

    if ($famille === 'chorus') {
        if (!function_exists('cpro_get_token')) json_error('Client Chorus Pro indisponible.', 500);
        if (!cpro_is_active()) json_error('Chorus Pro est désactivé pour cette organisation.', 400);
        if (!cpro_is_client_configured()) json_error('Client PISTE non configuré.', 400);
        $t0 = microtime(true);
        $jeton = cpro_get_token();
        json_ok(['ok' => $jeton !== '', 'etapes' => [['etape' => 'Jeton OAuth (PISTE)', 'ok' => true, 'code' => 200,
                 'ms' => (int)round((microtime(true) - $t0) * 1000), 'message' => 'jeton obtenu']]]);
    }
    json_error('Famille d\'API inconnue.', 400);
}

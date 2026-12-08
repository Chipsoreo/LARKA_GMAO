<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  Chorus Pro — simulateur local (PISTE OAuth + services « récipiendaire »)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *  Pour essayer l'écran Chorus Pro de Larka sans compte PISTE ni structure de
 *  qualification. Données fictives, aucune connexion extérieure.
 *
 *  Lancement :
 *      php api/outils/chorus-simulateur.php            (port 8180)
 *      php api/outils/chorus-simulateur.php 8181
 *
 *  Puis, dans config.json (section chorus_pro, environnement « sandbox ») :
 *      URL OAuth     : http://127.0.0.1:8180/api/oauth/token
 *      URL API       : http://127.0.0.1:8180
 *      Client ID / Secret, login / mot de passe technique : n'importe quelles
 *      valeurs non vides (le simulateur vérifie seulement qu'elles sont là).
 *
 *  Services simulés (POST, JSON) :
 *      /api/oauth/token                                    jeton client_credentials
 *      /cpro/factures/v1/rechercher/recipiendaire          factures reçues (paginées)
 *      /cpro/factures/v1/consulter/recipiendaire           détail d'une facture
 *      /cpro/factures/v1/telecharger/groupe                PDF (base64) ou ZIP
 *      /cpro/utilisateurs/v1/monCompte/recuperer/rattachements
 *
 *  Cas particuliers volontaires, pour éprouver Larka :
 *      - les factures dont l'identifiant finit par 7 répondent 20006 (« SMA
 *        indisponible ») sans pièces jointes : Larka doit réessayer avec ;
 *      - une facture sur trois est livrée dans une archive ZIP (si l'extension
 *        zip est présente) ;
 *      - sans en-tête cpro-account, ou avec un jeton inconnu : HTTP 401.
 *
 *  Le fichier ne répond à rien quand il est appelé par le serveur web de
 *  Larka : il ne sert que sous le serveur qu'il lance lui-même.
 */

if (PHP_SAPI === 'cli') {
    $port = (int)($argv[1] ?? 8180);
    if ($port < 1024 || $port > 65535) { fwrite(STDERR, "Port invalide.\n"); exit(1); }
    echo "Simulateur Chorus Pro sur http://127.0.0.1:$port  (Ctrl+C pour arrêter)\n";
    echo "  URL OAuth : http://127.0.0.1:$port/api/oauth/token\n";
    echo "  URL API   : http://127.0.0.1:$port\n";
    putenv('LARKA_CHORUS_SIMU=1');
    passthru(escapeshellarg(PHP_BINARY) . ' -S 127.0.0.1:' . $port . ' ' . escapeshellarg(__FILE__), $code);
    exit($code);
}
if (PHP_SAPI !== 'cli-server' || getenv('LARKA_CHORUS_SIMU') !== '1') { http_response_code(404); exit; }

// ── Outils ──────────────────────────────────────────────────────────────────
function simu_json(int $code, array $data): void {
    http_response_code($code);
    header('Content-Type: application/json;charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
function simu_jeton(): string { return 'simu-' . substr(sha1('larka-chorus-simu' . date('Y-m-d')), 0, 24); }

/** Douze factures fictives, dates relatives à aujourd'hui (stables sur la journée). */
function simu_factures(): array {
    $fournisseurs = [
        ['Plomberie des Quais SARL', '41234567800019'],
        ['Électricité Générale Moreau', '52345678900021'],
        ['Ascenseurs Delta Maintenance', '63456789000034'],
        ['Chauffage & Clim Services', '74567890100045'],
        ['Menuiserie Artisanale Bernard', '85678901200056'],
        ['Nettoyage Industriel Azur', '96789012300067'],
    ];
    $statuts = ['MISE_A_DISPOSITION', 'MISE_A_DISPOSITION', 'A_RECYCLER', 'MISE_EN_PAIEMENT', 'SERVICE_FAIT', 'MANDATEE'];
    $out = [];
    for ($i = 0; $i < 12; $i++) {
        [$nom, $siret] = $fournisseurs[$i % count($fournisseurs)];
        $ht  = round(380 + ($i * 731.37) % 9200, 2);
        $ttc = round($ht * 1.2, 2);
        $depot = date('Y-m-d', strtotime('-' . ($i * 6 + 1) . ' days'));
        $out[] = [
            'idFacture' => 7100000 + $i * 10 + ($i % 4 === 3 ? 7 : 1),
            'numeroFacture' => 'F-' . date('Y') . '-' . str_pad((string)(140 + $i), 4, '0', STR_PAD_LEFT),
            'dateFacture' => date('Y-m-d', strtotime($depot . ' -2 days')),
            'dateDepot' => $depot,
            'dateHeureEtatCourant' => $depot . 'T09:30:00.000+0100',
            'designationFournisseur' => $nom,
            'codeFournisseur' => $siret,
            'typeIdentifiantFournisseur' => 'SIRET',
            'designationDestinataire' => 'COMMUNE DE DEMONSTRATION',
            'idDestinataire' => 2600001,
            'codeServiceExecutant' => 'SERV_TECH',
            'nomServiceExecutant' => 'Services techniques',
            'montantHT' => $ht,
            'montantTTC' => $ttc,
            'montantAPayer' => $ttc,
            'devise' => 'EUR',
            'statut' => $statuts[$i % count($statuts)],
            'numeroBonCommande' => $i % 3 === 0 ? '' : 'EJ' . (1000450 + $i),
            'numeroMarche' => $i % 2 ? 'M2025-0' . (10 + $i) : '',
            'typeFacture' => $i === 5 ? 'AVOIR' : 'FACTURE',
            'typeDemandePaiement' => 'FACTURE',
            'factureTelechargeeParDestinataire' => $i > 6,
        ];
    }
    return $out;
}

/** Petit PDF valide (une page, texte), sans dépendance. */
function simu_pdf(array $f): string {
    $lignes = [
        'FACTURE ' . $f['numeroFacture'] . '  (document de simulation Chorus Pro)',
        'Fournisseur : ' . $f['designationFournisseur'] . '  SIRET ' . $f['codeFournisseur'],
        'Destinataire : ' . $f['designationDestinataire'],
        'Date de facture : ' . $f['dateFacture'] . '   Depot : ' . $f['dateDepot'],
        'Engagement juridique : ' . ($f['numeroBonCommande'] ?: '-'),
        sprintf('Montant HT : %.2f EUR   TTC : %.2f EUR', $f['montantHT'], $f['montantTTC']),
    ];
    $txt = "BT /F1 12 Tf 50 780 Td 16 TL\n";
    foreach ($lignes as $l) {
        $l = iconv('UTF-8', 'ASCII//TRANSLIT', $l) ?: $l;
        $txt .= '(' . strtr($l, ['\\' => '\\\\', '(' => '\\(', ')' => '\\)']) . ") Tj T*\n";
    }
    $txt .= "ET";
    $objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        "<< /Length " . strlen($txt) . " >>\nstream\n$txt\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    $pdf = "%PDF-1.4\n"; $off = [];
    foreach ($objs as $i => $o) { $off[] = strlen($pdf); $pdf .= ($i + 1) . " 0 obj\n$o\nendobj\n"; }
    $xref = strlen($pdf);
    $pdf .= "xref\n0 " . (count($objs) + 1) . "\n0000000000 65535 f \n";
    foreach ($off as $o) $pdf .= sprintf("%010d 00000 n \n", $o);
    $pdf .= "trailer\n<< /Size " . (count($objs) + 1) . " /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n";
    return $pdf;
}

// ── Requête ─────────────────────────────────────────────────────────────────
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') simu_json(405, ['error' => 'POST attendu']);
$raw = (string)file_get_contents('php://input');

if ($path === '/api/oauth/token') {
    parse_str($raw, $form);
    if (($form['grant_type'] ?? '') !== 'client_credentials' || trim($form['client_id'] ?? '') === '' || trim($form['client_secret'] ?? '') === '') {
        simu_json(401, ['error' => 'invalid_client', 'error_description' => 'client_id / client_secret manquants (simulateur)']);
    }
    simu_json(200, ['access_token' => simu_jeton(), 'token_type' => 'Bearer', 'expires_in' => 3600, 'scope' => 'openid']);
}

$auth = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
if ($auth !== 'Bearer ' . simu_jeton()) simu_json(401, ['message' => 'Jeton PISTE absent ou invalide (simulateur).']);
$compte = base64_decode((string)($_SERVER['HTTP_CPRO_ACCOUNT'] ?? ''), true);
if (!is_string($compte) || !str_contains($compte, ':') || str_starts_with($compte, ':') || str_ends_with($compte, ':')) {
    simu_json(401, ['message' => 'En-tête cpro-account absent ou mal formé (base64 de login:motdepasse).']);
}
$b = json_decode($raw, true);
if (!is_array($b)) simu_json(400, ['codeRetour' => 1, 'libelle' => 'Corps JSON invalide.']);

$factures = simu_factures();
$parId = [];
foreach ($factures as $f) $parId[(string)$f['idFacture']] = $f;

switch ($path) {
    case '/cpro/utilisateurs/v1/monCompte/recuperer/rattachements':
        simu_json(200, ['codeRetour' => 0, 'libelle' => 'GCU_MSG_01_000', 'listeStructures' => [[
            'idStructure' => 2600001, 'identifiantStructure' => '21000000000019', 'designationStructure' => 'COMMUNE DE DEMONSTRATION',
            'typeIdentifiantStructure' => 'SIRET', 'statut' => 'ACTIF',
        ]], 'idUtilisateurCourant' => 50000001]);

    case '/cpro/factures/v1/rechercher/recipiendaire':
        $liste = array_values(array_filter($factures, function ($f) use ($b) {
            if (!empty($b['periodeDateDepotDu']) && $f['dateDepot'] < $b['periodeDateDepotDu']) return false;
            if (!empty($b['periodeDateDepotAu']) && $f['dateDepot'] > $b['periodeDateDepotAu']) return false;
            foreach (['numeroFacture', 'numeroBonCommande', 'numeroMarche'] as $k) {
                if (!empty($b[$k]) && stripos((string)$f[$k], (string)$b[$k]) === false) return false;
            }
            return true;
        }));
        $pr = (array)($b['paramRecherche'] ?? []);
        $n = max(1, (int)($pr['nbResultatsParPage'] ?? 10));
        $p = max(1, (int)($pr['pageResultatDemandee'] ?? 1));
        $pages = max(1, (int)ceil(count($liste) / $n));
        simu_json(200, [
            'codeRetour' => 0, 'libelle' => 'GCU_MSG_01_000',
            'listeFactures' => array_slice($liste, ($p - 1) * $n, $n),
            'total' => count($liste), 'pageCourante' => $p, 'pages' => $pages, 'nbResultatsParPage' => $n,
        ]);

    case '/cpro/factures/v1/consulter/recipiendaire':
        $f = $parId[(string)($b['identifiantFactureCPP'] ?? '')] ?? null;
        if (!$f) simu_json(200, ['codeRetour' => 20001, 'libelle' => 'Facture inconnue (simulateur).']);
        simu_json(200, ['codeRetour' => 0, 'libelle' => 'GCU_MSG_01_000', 'facture' => [
            'identifiantFactureCPP' => $f['idFacture'],
            'numeroFacture' => $f['numeroFacture'],
            'dateFacture' => $f['dateFacture'],
            'dateDepot' => $f['dateDepot'],
            'statutCourant' => ['code' => $f['statut']],
            'fournisseur' => ['designation' => $f['designationFournisseur'], 'identifiant' => $f['codeFournisseur'], 'typeIdentifiant' => 'SIRET'],
            'destinataire' => ['designation' => $f['designationDestinataire'], 'codeServiceExecutant' => $f['codeServiceExecutant']],
            'references' => ['numeroBonCommande' => $f['numeroBonCommande'], 'numeroMarche' => $f['numeroMarche'], 'deviseFacture' => 'EUR', 'typeFacture' => $f['typeFacture']],
            'montantTotal' => ['montantHtTotal' => $f['montantHT'], 'montantTtcTotal' => $f['montantTTC'], 'montantAPayer' => $f['montantAPayer']],
            'commentaire' => 'Facture de simulation.',
        ]]);

    case '/cpro/factures/v1/telecharger/groupe':
        $ids = array_map(fn($x) => (string)($x['idFacture'] ?? ''), (array)($b['listeFacture'] ?? []));
        if (count($ids) !== 1 || !isset($parId[$ids[0]])) simu_json(200, ['codeRetour' => 20001, 'libelle' => 'Facture inconnue (simulateur).']);
        $f = $parId[$ids[0]];
        $avecPj = ($b['avecPiecesJointesComplementaires'] ?? '') === 'Oui';
        if (str_ends_with($ids[0], '7') && !$avecPj) {
            simu_json(200, ['codeRetour' => 20006, 'libelle' => 'TRA_MSG_00.007 : Le SMA est indisponible ou a remonté une erreur']);
        }
        $pdf = simu_pdf($f);
        $fichier = $pdf;
        if (($avecPj || ((int)$ids[0] / 10) % 3 === 0) && class_exists('ZipArchive')) {
            $tmp = tempnam(sys_get_temp_dir(), 'simu');
            $z = new ZipArchive(); $z->open($tmp, ZipArchive::OVERWRITE);
            $z->addFromString('RIB_FOURNISSEUR.pdf', simu_pdf(['numeroFacture' => 'RIB'] + $f));
            $z->addFromString('PJ00FAC' . $f['idFacture'] . $f['numeroFacture'] . '.pdf', $pdf);
            $z->close(); $fichier = (string)file_get_contents($tmp); @unlink($tmp);
        }
        simu_json(200, ['codeRetour' => 0, 'libelle' => 'GCU_MSG_01_000', 'fichierResultat' => base64_encode($fichier)]);
}
simu_json(404, ['message' => 'Service non simulé : ' . $path]);

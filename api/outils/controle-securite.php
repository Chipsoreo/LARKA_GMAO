<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Contrôle de reprise après les correctifs de sécurité (à lancer une fois,
 * puis quand on veut) — en ligne de commande seulement.
 *
 *   php api/outils/controle-securite.php             constat, rien n'est modifié
 *   php api/outils/controle-securite.php --corriger  corrige ce qui peut l'être sans risque
 *   php api/outils/controle-securite.php --prorata   en plus : ramène les factures Chorus
 *                                                    sur-ventilées à leur TTC, au prorata
 *
 * Pour chaque organisation :
 *   1. FACTURES CHORUS PRO dont la ventilation est incohérente (somme des parts
 *      supérieure au TTC, part de signe contraire à la facture). Les nouveaux
 *      contrôles ne s'appliquent qu'aux nouvelles écritures : ces factures-là sont
 *      à revoir à la main : rien n'est corrigé sans --prorata, qui réduit chaque
 *      part dans la même proportion (choix comptable : à faire valider). Une part
 *      de signe contraire n'est jamais corrigée automatiquement.
 *   2. CONNEXIONS LARKA CONNECT que la politique réseau refuse désormais
 *      (métadonnées d'hébergeur, lien local, boucle locale non autorisée…).
 *   3. COULEURS des plans qui ne sont pas des codes #rrggbb (import GeoJSON/KML
 *      d'avant les correctifs) ; --corriger les remet à la couleur par défaut.
 * Pour le serveur :
 *   4. DROITS des sauvegardes et des fichiers sensibles (.env, config.key,
 *      data/security) ; --corriger les ramène à 0600 / 0750.
 *
 * Code de sortie : 0 si rien à signaler, 1 sinon.
 */

declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

define('LARKA_SANS_SESSION', true);
$racine = dirname(__DIR__, 2);
chdir($racine);
require_once $racine . '/api/config.php';
require_once $racine . '/api/SecurityLog.php';
require_once $racine . '/api/Journal.php';
require_once $racine . '/api/Database.php';
require_once $racine . '/api/connect/Connect.php';
require_once $racine . '/api/FacturesVentilation.php';
Connect::charger();

$corriger = in_array('--corriger', $argv, true);
$prorata = in_array('--prorata', $argv, true);
$alertes = 0;
$dire = static function (string $m) { echo $m, "\n"; };

// ── 1 et 2 : par organisation ───────────────────────────────────────────────
foreach (Connect::organisations() as $org) {
    $dire("\n═══ « {$org['nom']} » ({$org['cle']})");
    try {
        $db = $org['base'] === null ? new Database() : new Database($org['base']);
    } catch (\Throwable $e) {
        $dire('   base injoignable : ' . $e->getMessage());
        $alertes++;
        continue;
    }

    // Factures Chorus
    try {
        $factures = $db->fetchAll("SELECT Id, Numero, MontantTTC, ChorusId FROM Factures WHERE ChorusId IS NOT NULL AND ChorusId <> ''");
    } catch (\Throwable $e) {
        $factures = [];
    }
    $n = 0;
    foreach ($factures as $f) {
        $ttc = FacturesVentilation::ttcCentimes($f);
        $total = FacturesVentilation::totalLignes($db, (int)$f['Id']);
        $signe = false;
        foreach ($db->fetchAll('SELECT MontantLigne FROM FactureInterventions WHERE FactureId = :f', ['f' => (int)$f['Id']]) as $l) {
            $c = Montant::centimes(round((float)($l['MontantLigne'] ?? $l['montantligne'] ?? 0), 2)) ?? 0;
            if (($ttc >= 0 && $c < 0) || ($ttc < 0 && $c > 0)) $signe = true;
        }
        if (abs($total) > abs($ttc) || $signe) {
            $n++;
            $dire(sprintf('   ✗ facture %s (#%d, Chorus %s) : %s € ventilés pour %s € TTC%s — %s',
                $f['Numero'], (int)$f['Id'], $f['ChorusId'], number_format(Montant::euros($total), 2, ',', ' '),
                number_format(Montant::euros($ttc), 2, ',', ' '), $signe ? ', part de signe contraire' : '',
                $signe ? 'à revoir à la main' : ($prorata ? 'ramenée au TTC au prorata :' : 'à revoir (ou --prorata)')));
            if ($prorata && !$signe) {
                foreach (FacturesVentilation::reduireAuProrata($db, $f, true) as [$idl, $av, $ap]) {
                    $dire(sprintf('       ligne #%d : %s € → %s €', $idl, number_format(Montant::euros($av), 2, ',', ' '), number_format(Montant::euros($ap), 2, ',', ' ')));
                }
                Journal::log(Journal::AUDIT, 'factures', 'Ventilation ramenée au TTC au prorata (controle-securite --prorata) : facture #' . (int)$f['Id']);
                $n--;
            }
        }
    }
    $dire($n ? "   $n facture(s) Chorus Pro à revoir." : '   ✓ ventilations des factures Chorus Pro cohérentes (' . count($factures) . ' facture(s)).');
    $alertes += $n;

    // Connexions Connect
    try {
        $pas = $db->fetchAll('SELECT Id, Nom, Protocole, Hote, Port, Parametres FROM ConnectPasserelles ORDER BY Nom');
    } catch (\Throwable $e) {
        $pas = [];
    }
    ConnectReseau::oublierCache();
    $refusees = 0;
    foreach ($pas as $pa) {
        $p = json_decode((string)($pa['Parametres'] ?? ''), true) ?: [];
        $proto = (string)$pa['Protocole'];
        if ($proto === 'rest') {
            $u = parse_url(trim((string)($p['url_base'] ?? '')));
            if (empty($u['host'])) continue;
            $hote = trim((string)$u['host'], '[]');
            $port = (int)($u['port'] ?? (strtolower((string)($u['scheme'] ?? 'http')) === 'https' ? 443 : 80));
        } elseif (in_array($proto, ['modbus', 'bacnet', 'mqtt'], true)) {
            $hote = trim((string)($pa['Hote'] ?? ''));
            if ($hote === '') continue;
            $port = (int)($pa['Port'] ?? 0) ?: ['modbus' => 502, 'bacnet' => 47808, 'mqtt' => empty($p['tls']) ? 1883 : 8883][$proto];
        } else {
            continue;
        }
        if (ConnectDepot::enHotspot($pa)) continue;   // relevée par un PC releveur, pas par le serveur
        [, $refus] = ConnectReseau::verifierHote($hote, $port, (string)$org['cle']);
        if ($refus !== null) {
            $refusees++;
            $dire("   ✗ connexion « {$pa['Nom']} » ($proto, $hote:$port) : $refus");
        }
    }
    $dire($refusees ? "   $refusees connexion(s) refusée(s) : corrigez leur adresse (boucle locale : connect.autoriser_boucle_locale)."
                    : '   ✓ toutes les connexions Larka Connect passent la politique réseau (' . count($pas) . ').');
    $alertes += $refusees;

    // Couleurs des plans
    $mauvaises = 0;
    foreach (['PlanBatiments', 'PlanElements'] as $table) {
        try { $rows = $db->fetchAll("SELECT Id, Couleur FROM $table"); } catch (\Throwable $e) { $rows = []; }
        foreach ($rows as $r) {
            $c = $r['Couleur'] ?? null;
            if ($c === null || $c === '' || Database::couleurSure($c, '') !== '') continue;
            $mauvaises++;
            if ($mauvaises <= 10) $dire(sprintf('   ✗ %s #%d : couleur « %s »%s', $table, (int)$r['Id'], mb_substr((string)$c, 0, 40), $corriger ? ' → #3b82f6' : ''));
            if ($corriger) $db->execute("UPDATE $table SET Couleur = '#3b82f6' WHERE Id = :id", ['id' => (int)$r['Id']]);
        }
    }
    $dire($mauvaises ? "   $mauvaises couleur(s) de plan invalide(s)" . ($corriger ? ' corrigée(s).' : ' — relancez avec --corriger.') : '   ✓ couleurs des plans valides.');
    if (!$corriger) $alertes += $mauvaises;
}

// ── 3 : droits des fichiers ─────────────────────────────────────────────────
$dire("\n═══ Fichiers sensibles du serveur");
if (PHP_OS_FAMILY === 'Windows') {
    $dire('   (Windows : droits NTFS non vérifiés ici — vérifiez que seul le compte du service lit data\\ et .env)');
} else {
    $dossiers = [$racine . '/data/backups', $racine . '/data/security'];
    if (defined('BACKUP_DOSSIER')) $dossiers[] = BACKUP_DOSSIER;
    try {
        foreach (TenantResolver::getAllTenants() as $t) {
            $d = (string)($t['sauvegarde']['dossier'] ?? '');
            if ($d !== '') $dossiers[] = larka_chemin_absolu($d) ? $d : $racine . '/' . $d;
        }
    } catch (\Throwable $e) { /* registre absent : installation simple */ }
    $fichiers = [$racine . '/.env', $racine . '/config.key'];
    foreach (array_unique(array_filter($dossiers, 'is_dir')) as $d) {
        if ((fileperms($d) & 0007) !== 0) {
            $alertes++;
            $dire(sprintf('   ✗ dossier %s accessible à tous (%o)%s', $d, fileperms($d) & 0777, $corriger ? ' → 0750' : ''));
            if ($corriger) @chmod($d, 0750);
        }
        foreach (glob($d . '/*') ?: [] as $f) if (is_file($f) && !str_ends_with($f, '.htaccess') && !str_ends_with($f, 'index.html')) $fichiers[] = $f;
    }
    $nf = 0;
    foreach (array_unique($fichiers) as $f) {
        if (!is_file($f) || (fileperms($f) & 0077) === 0) continue;
        $nf++;
        if ($nf <= 20) $dire(sprintf('   ✗ %s lisible par d\'autres comptes (%o)%s', $f, fileperms($f) & 0777, $corriger ? ' → 0600' : ''));
        if ($corriger) @chmod($f, 0600);
    }
    if ($nf > 20) $dire('   … et ' . ($nf - 20) . ' autre(s)');
    $alertes += $nf;
    if (!$nf) $dire('   ✓ sauvegardes et fichiers sensibles en accès restreint.');
}

$dire("\n" . ($alertes ? "$alertes point(s) à traiter" . ($corriger ? ' (droits corrigés ; factures et connexions à traiter à la main).' : ' — relancez avec --corriger pour les droits.') : 'Rien à signaler.'));
exit($alertes ? 1 : 0);

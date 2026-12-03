<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Ventilation d'une facture entre interventions — contrôles côté serveur.
 *
 * Une facture importée de Chorus Pro (Factures.ChorusId renseigné) porte des
 * montants qui font foi : ceux relus sur Chorus. Le navigateur ne choisit que
 * la RÉPARTITION, et cette répartition est contrôlée ici :
 *   - chaque part est un montant décimal valide (2 décimales au plus) ;
 *   - elle a le signe de la facture (positive, ou négative pour un avoir) ;
 *   - la somme des parts ne dépasse jamais le TTC de la facture ;
 *   - avec chorus_pro.ventilation_complete = true, elle doit l'égaler.
 * Les montants d'en-tête (HT, TTC, fournisseur, numéro, date) d'une facture
 * Chorus ne se modifient plus depuis Larka.
 *
 * Une facture saisie à la main garde sa souplesse (parts négatives pour une
 * moins-value), mais ses montants doivent être des nombres lisibles.
 */

declare(strict_types=1);

require_once __DIR__ . '/Montant.php';

final class FacturesVentilation
{
    /** Champs d'en-tête d'une facture Chorus qui font foi (non modifiables). */
    public const CHAMPS_CHORUS = ['numero' => 'Numero', 'montantHT' => 'MontantHT', 'montantTTC' => 'MontantTTC',
                                  'fournisseur' => 'Fournisseur', 'dateFacture' => 'DateFacture'];

    private static function val(array $row, string $col): mixed
    {
        return $row[$col] ?? $row[strtolower($col)] ?? null;
    }

    public static function estChorus(?array $facture): bool
    {
        return $facture !== null && trim((string)(self::val($facture, 'ChorusId') ?? '')) !== '';
    }

    /** TTC d'une facture en centimes (colonne REAL relue au centime). */
    public static function ttcCentimes(array $facture): int
    {
        return Montant::centimes(round((float)(self::val($facture, 'MontantTTC') ?? 0), 2)) ?? 0;
    }

    /**
     * Contrôle une part (création ou modification d'une ligne).
     * @param ?int $ligneExclue ligne en cours de modification (sa part actuelle ne compte pas)
     * @return array{0: ?int, 1: ?string} [part en centimes, raison du refus]
     */
    public static function controlerPart(Database $db, array $facture, mixed $montant, ?int $ligneExclue = null, bool $chorusExacte = false): array
    {
        $c = Montant::centimes($montant ?? 0);
        if ($c === null) return [null, 'Montant invalide : un nombre avec 2 décimales au plus est attendu.'];
        if (!self::estChorus($facture)) return [$c, null];

        $ttc = self::ttcCentimes($facture);
        if ($ttc >= 0 && $c < 0) return [null, 'Montant négatif refusé : cette facture Chorus Pro n\'est pas un avoir.'];
        if ($ttc < 0 && $c > 0) return [null, 'Cette facture Chorus Pro est un avoir : les parts sont négatives ou nulles.'];
        $deja = self::totalLignes($db, (int)self::val($facture, 'Id'), $ligneExclue);
        $total = $deja + $c;
        if (abs($total) > abs($ttc)) {
            return [null, sprintf('Répartition refusée : %s € ventilés pour une facture de %s € TTC (montant relu sur Chorus Pro).',
                number_format(Montant::euros($total), 2, ',', ' '), number_format(Montant::euros($ttc), 2, ',', ' '))];
        }
        return [$c, null];
    }

    /** Somme des parts déjà ventilées d'une facture, en centimes. */
    public static function totalLignes(Database $db, int $factureId, ?int $ligneExclue = null): int
    {
        $rows = $db->fetchAll('SELECT Id, MontantLigne FROM FactureInterventions WHERE FactureId = :f', ['f' => $factureId]);
        $s = 0;
        foreach ($rows as $r) {
            if ($ligneExclue !== null && (int)self::val($r, 'Id') === $ligneExclue) continue;
            $s += Montant::centimes(round((float)(self::val($r, 'MontantLigne') ?? 0), 2)) ?? 0;
        }
        return $s;
    }

    /**
     * Corps d'une modification d'en-tête de facture : pour une facture Chorus, les
     * champs qui font foi sont remis à leur valeur enregistrée (et la tentative est
     * signalée). Pour une autre, les montants doivent être lisibles.
     * @return array{0: array, 1: ?string, 2: bool} [corps corrigé, erreur, champs Chorus ignorés ?]
     */
    public static function corpsModification(array $facture, array $body): array
    {
        $ignores = false;
        if (self::estChorus($facture)) {
            foreach (self::CHAMPS_CHORUS as $cle => $col) {
                $actuel = self::val($facture, $col);
                if (array_key_exists($cle, $body)) {
                    $a = $cle === 'montantHT' || $cle === 'montantTTC'
                        ? Montant::centimes($body[$cle]) !== Montant::centimes(round((float)$actuel, 2))
                        : trim((string)$body[$cle]) !== trim((string)$actuel);
                    if ($a) $ignores = true;
                }
                $body[$cle] = $actuel;
            }
            return [$body, null, $ignores];
        }
        foreach (['montantHT', 'montantTTC'] as $cle) {
            if (!array_key_exists($cle, $body) || $body[$cle] === '' || $body[$cle] === null) continue;
            $c = Montant::centimes($body[$cle]);
            if ($c === null) return [$body, 'Montant ' . ($cle === 'montantHT' ? 'HT' : 'TTC') . ' invalide.', false];
            $body[$cle] = Montant::euros($c);
        }
        return [$body, null, false];
    }

    /**
     * Ramène les parts d'une facture à son TTC, au prorata, au centime près
     * (méthode du plus fort reste : la somme tombe juste). Pour les factures
     * sur-ventilées d'avant les correctifs. Renvoie [ [Id, avant, après] … ]
     * en centimes ; n'écrit rien si $ecrire est faux.
     */
    public static function reduireAuProrata(Database $db, array $facture, bool $ecrire): array
    {
        $ttc = self::ttcCentimes($facture);
        $lignes = $db->fetchAll('SELECT Id, MontantLigne FROM FactureInterventions WHERE FactureId = :f ORDER BY Id', ['f' => (int)$facture['Id']]);
        $parts = [];
        foreach ($lignes as $l) $parts[(int)$l['Id']] = Montant::centimes(round((float)($l['MontantLigne'] ?? 0), 2)) ?? 0;
        $total = Montant::somme(array_values($parts));
        if ($total === 0 || abs($total) <= abs($ttc)) return [];
        foreach ($parts as $c) if (($ttc >= 0 && $c < 0) || ($ttc < 0 && $c > 0)) return [];   // signe contraire : à la main
        $nouv = []; $restes = [];
        foreach ($parts as $id => $c) {
            $exact = $c * $ttc / $total;                   // même signe que le TTC
            $nouv[$id] = (int)($exact >= 0 ? floor($exact) : ceil($exact));
            $restes[$id] = abs($exact - $nouv[$id]);
        }
        $manque = $ttc - Montant::somme(array_values($nouv));
        arsort($restes);
        foreach (array_keys($restes) as $id) {
            if ($manque === 0) break;
            $pas = $manque > 0 ? 1 : -1;
            $nouv[$id] += $pas; $manque -= $pas;
        }
        $r = [];
        foreach ($parts as $id => $c) {
            $r[] = [$id, $c, $nouv[$id]];
            if ($ecrire) $db->execute('UPDATE FactureInterventions SET MontantLigne = :m WHERE Id = :id', ['m' => Montant::euros($nouv[$id]), 'id' => $id]);
        }
        return $r;
    }
}

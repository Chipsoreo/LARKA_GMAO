<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Montants monétaires en CENTIMES ENTIERS.
 *
 * Les factures étaient additionnées en flottants (0,1 + 0,2 ≠ 0,3) et les
 * montants reçus du navigateur pris tels quels (négatifs, « 1e9 », NaN…).
 * Ici, tout montant est lu depuis son écriture décimale (jamais via un
 * flottant intermédiaire quand c'est une chaîne), vérifié, et les calculs se
 * font sur des entiers. Les seuls quotients (prorata HT d'une part TTC) sont
 * arrondis au centime, demi-centime loin de zéro.
 */

declare(strict_types=1);

final class Montant
{
    /** Plafond d'un montant : 10 milliards d'euros (en centimes), bien sous PHP_INT_MAX / 100. */
    public const MAX_CENTIMES = 1_000_000_000_000;

    /**
     * Centimes d'une valeur : 12, 12.5, "12,50", "1 234,56", "-3.10".
     * null si illisible, plus de 2 décimales significatives, ou hors bornes.
     */
    public static function centimes(mixed $v): ?int
    {
        if (is_int($v)) {
            if (abs($v) > intdiv(self::MAX_CENTIMES, 100)) return null;
            return $v * 100;
        }
        if (is_float($v)) {
            if (!is_finite($v)) return null;
            // Un flottant JSON (12.34) : son écriture décimale la plus courte, puis lecture exacte.
            $v = rtrim(rtrim(sprintf('%.6F', $v), '0'), '.');
        }
        if (!is_string($v)) return null;
        $t = str_replace(["\u{00A0}", "\u{202F}", ' ', "'"], '', trim($v));
        if ($t === '') return null;
        if (preg_match('/^[+-]?\d{1,3}(\.\d{3})+(,\d+)?$/', $t)) $t = str_replace('.', '', $t);   // 1.234,56
        $t = str_replace(',', '.', $t);
        if (!preg_match('/^([+-]?)(\d{1,13})(?:\.(\d+))?$/', $t, $m)) return null;
        $dec = rtrim($m[3] ?? '', '0');
        if (strlen($dec) > 2) return null;                       // 12,345 € : refusé plutôt qu'arrondi en silence
        $c = (int)$m[2] * 100 + (int)str_pad($dec, 2, '0');
        if ($c > self::MAX_CENTIMES) return null;
        return $m[1] === '-' ? -$c : $c;
    }

    /** Valeur en euros (pour une colonne REAL / l'affichage). */
    public static function euros(int $centimes): float
    {
        return round($centimes / 100, 2);
    }

    /** Somme exacte. */
    public static function somme(array $centimes): int
    {
        $s = 0;
        foreach ($centimes as $c) $s += (int)$c;
        return $s;
    }

    /**
     * round($a * $b / $c) au centime, demi loin de zéro, sans débordement :
     * décomposition entière, ou flottant seulement si le produit dépasse 2^62.
     */
    public static function prorata(int $a, int $b, int $c): ?int
    {
        if ($c === 0) return null;
        $neg = (($a < 0) xor ($b < 0)) xor ($c < 0);
        $a = abs($a); $b = abs($b); $c = abs($c);
        if ($a === 0 || $b === 0) return 0;
        if ($a <= intdiv(PHP_INT_MAX >> 1, $b)) {
            $p = $a * $b;
            $q = intdiv($p, $c); $r = $p % $c;
            if ($r * 2 >= $c) $q++;
        } else {
            $q = (int)round($a * ($b / $c));
        }
        return $neg ? -$q : $q;
    }
}

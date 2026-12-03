<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
/**
 * Traduction du schéma pour MySQL (et non MariaDB).
 *
 * Larka écrit son schéma une seule fois pour SQLite, PostgreSQL et MariaDB.
 * MySQL 8 refuse trois de ses tournures, que MariaDB accepte :
 *   1. une valeur par défaut littérale sur une colonne TEXT
 *      (« TEXT DEFAULT 'x' » → erreur 1101) ; MySQL 8.0.13+ admet la même
 *      valeur écrite comme expression : « TEXT DEFAULT ('x') » ;
 *   2. une colonne TEXT unique ou clé primaire (erreur 1170 : longueur de clé
 *      manquante) ; elle devient VARCHAR(191), longueur indexable en utf8mb4 ;
 *   3. « CREATE INDEX IF NOT EXISTS » et « ADD COLUMN IF NOT EXISTS », que MySQL
 *      ne connaît pas, et les index sur des colonnes TEXT sans longueur.
 *
 * Seules les instructions de schéma (CREATE TABLE, ALTER TABLE, CREATE INDEX)
 * sont touchées, et seulement sur un serveur MySQL : sur MariaDB, PostgreSQL
 * et SQLite le texte est rendu tel quel.
 */

declare(strict_types=1);

final class DialecteMysql
{
    /** @var array<int,bool> serveur MySQL (et non MariaDB), par connexion */
    private static array $estMysql = [];

    public static function concerne(\PDO $pdo): bool
    {
        $id = spl_object_id($pdo);
        if (!array_key_exists($id, self::$estMysql)) {
            $oui = false;
            try {
                if ($pdo->getAttribute(\PDO::ATTR_DRIVER_NAME) === 'mysql') {
                    $v = (string)$pdo->getAttribute(\PDO::ATTR_SERVER_VERSION);
                    $oui = stripos($v, 'mariadb') === false;
                }
            } catch (\Throwable $e) { $oui = false; }
            self::$estMysql[$id] = $oui;
        }
        return self::$estMysql[$id];
    }

    /** Rend l'instruction à exécuter (inchangée hors MySQL ou hors schéma). */
    public static function traduire(\PDO $pdo, string $sql): string
    {
        if (!preg_match('/^\s*(CREATE\s+(TABLE|UNIQUE\s+INDEX|INDEX)|ALTER\s+TABLE)\b/i', $sql)) return $sql;
        if (!self::concerne($pdo)) return $sql;

        if (preg_match('/^\s*CREATE\s+(UNIQUE\s+)?INDEX\b/i', $sql)) return self::index($pdo, $sql);

        if (preg_match('/^\s*ALTER\s+TABLE\s+[`"]?(\w+)[`"]?\s+ADD\s+(?:COLUMN\s+)?IF\s+NOT\s+EXISTS\s+[`"]?(\w+)[`"]?/i', $sql, $m)) {
            if (self::colonne($pdo, $m[1], $m[2]) !== null) return 'DO 0';
            $sql = (string)preg_replace('/\bIF\s+NOT\s+EXISTS\s+/i', '', $sql, 1);
        }

        $sql = self::clesTexte($sql);
        return self::defautsTexte($sql);
    }

    /** TEXT … DEFAULT 'x' → TEXT … DEFAULT ('x'). */
    private static function defautsTexte(string $sql): string
    {
        return (string)preg_replace_callback(
            "/\\b((?:TINY|MEDIUM|LONG)?TEXT)\\b((?:\\s+(?:NOT\\s+)?NULL)*)\\s+DEFAULT\\s+('(?:[^'\\\\]|''|\\\\.)*'|-?\\d+(?:\\.\\d+)?)/i",
            fn($m) => $m[1] . $m[2] . ' DEFAULT (' . $m[3] . ')',
            $sql);
    }

    /** Colonnes TEXT uniques ou clés (en ligne ou en contrainte de table) → VARCHAR(191). */
    private static function clesTexte(string $sql): string
    {
        // En ligne : « Login TEXT NOT NULL UNIQUE », « Cle TEXT PRIMARY KEY ».
        $sql = (string)preg_replace(
            '/\b(?:TINY|MEDIUM|LONG)?TEXT\b(?=[^,()]*?\b(?:UNIQUE|PRIMARY\s+KEY)\b)/i',
            'VARCHAR(191)', $sql);
        // Contraintes de table : UNIQUE(a, b) / PRIMARY KEY(a, b).
        if (preg_match_all('/\b(?:UNIQUE|PRIMARY\s+KEY)\s*(?:KEY\s+|INDEX\s+)?(?:\w+\s*)?\(([^()]+)\)/i', $sql, $mm)) {
            foreach ($mm[1] as $liste) {
                foreach (array_map('trim', explode(',', $liste)) as $col) {
                    $col = trim($col, '`" ');
                    if ($col === '' || !preg_match('/^\w+$/', $col)) continue;
                    $sql = (string)preg_replace(
                        '/([(,]\s*[`"]?' . preg_quote($col, '/') . '[`"]?\s+)(?:TINY|MEDIUM|LONG)?TEXT\b/i',
                        '$1VARCHAR(191)', $sql);
                }
            }
        }
        return $sql;
    }

    /** CREATE INDEX : sans IF NOT EXISTS, déjà présent → rien, colonnes TEXT → préfixe (191). */
    private static function index(\PDO $pdo, string $sql): string
    {
        if (!preg_match('/^\s*CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?(\w+)[`"]?\s+ON\s+[`"]?(\w+)[`"]?\s*\((.+)\)\s*;?\s*$/is', $sql, $m)) {
            return $sql;
        }
        [, $unique, $nom, $table, $liste] = $m;
        try {
            $st = $pdo->prepare('SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1');
            $st->execute([$table, $nom]);
            if ($st->fetchColumn()) return 'DO 0';
        } catch (\Throwable $e) { /* on tente la création telle quelle */ }
        $cols = [];
        foreach (array_map('trim', explode(',', $liste)) as $c) {
            if (preg_match('/^[`"]?(\w+)[`"]?\s*(ASC|DESC)?$/i', $c, $cm)) {
                $type = self::colonne($pdo, $table, $cm[1]);
                $prefixe = ($type !== null && preg_match('/text|blob/i', $type)) ? '(191)' : '';
                $cols[] = '`' . $cm[1] . '`' . $prefixe . (isset($cm[2]) && $cm[2] !== '' ? ' ' . strtoupper($cm[2]) : '');
            } else {
                $cols[] = $c;
            }
        }
        return 'CREATE ' . ($unique ? 'UNIQUE ' : '') . 'INDEX `' . $nom . '` ON `' . $table . '` (' . implode(', ', $cols) . ')';
    }

    /** Type de la colonne, ou null si elle n'existe pas. */
    private static function colonne(\PDO $pdo, string $table, string $col): ?string
    {
        try {
            $st = $pdo->prepare('SELECT data_type FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? LIMIT 1');
            $st->execute([$table, $col]);
            $t = $st->fetchColumn();
            return $t === false ? null : (string)$t;
        } catch (\Throwable $e) {
            return null;
        }
    }
}

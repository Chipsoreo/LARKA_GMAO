<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Résolveur Multi-Tenant (stockage DB centralisée)
 *
 * Stocke les tenants, comptes locaux et config super admin dans une base
 * PostgreSQL (ou SQLite en fallback). Lit config.json → section "superadmin_db".
 *
 * Bootstrap : si la DB est vide, importe tenants.json comme seed initial.
 * Après ça, tenants.json n'est plus utilisé — tout est géré en DB.
 */

require_once __DIR__ . '/Chemins.php';

class TenantResolver {

    private static ?PDO $pdo = null;
    private static bool $initialized = false;
    private static ?string $resolvedTenantKey = null;
    private static ?array $resolvedTenant = null;

    // ══════════════════════════════════════════════════════════════════════════
    //  CONNEXION DB SUPER ADMIN
    // ══════════════════════════════════════════════════════════════════════════

    /**
     * Retourne la connexion PDO à la base super admin.
     * Crée les tables si nécessaire. Importe tenants.json au premier lancement.
     */
    private static function db(): PDO {
        if (self::$pdo !== null) return self::$pdo;

        $cfg = self::readSuperAdminDbConfig();
        $driver = $cfg['driver'] ?? 'sqlite';

        try {
            if ($driver === 'pgsql') {
                // connect_timeout borne la connexion (PG ignore PDO::ATTR_TIMEOUT au connect).
                $dsn = sprintf('pgsql:host=%s;port=%d;dbname=%s;sslmode=%s;connect_timeout=3',
                    $cfg['host'] ?? '127.0.0.1', $cfg['port'] ?? 5432,
                    $cfg['dbname'] ?? 'gmao_admin', larka_pg_sslmode($cfg['host'] ?? '127.0.0.1', $cfg['sslmode'] ?? 'prefer'));
                self::$pdo = new PDO($dsn, $cfg['user'] ?? '', $cfg['password'] ?? '', [PDO::ATTR_TIMEOUT => 3]);
            } elseif ($driver === 'mariadb' || $driver === 'mysql') {
                $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4',
                    $cfg['host'] ?? '127.0.0.1', $cfg['port'] ?? 3306,
                    $cfg['dbname'] ?? 'gmao_admin');
                self::$pdo = new PDO($dsn, $cfg['user'] ?? '', $cfg['password'] ?? '', [PDO::ATTR_TIMEOUT => 3]);
            } else {
                $path = $cfg['path'] ?? 'data/superadmin.db';
                if (!larka_chemin_absolu($path)) $path = __DIR__ . '/../' . $path;
                $dir = dirname($path);
                if (!is_dir($dir)) mkdir($dir, 0755, true);
                self::$pdo = new PDO('sqlite:' . $path);
                larka_sqlite_reglages(self::$pdo);
            }

            self::$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            self::$pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);

            // Tables, import initial et chiffrement : une fois par base, pas à
            // chaque requête (voir registreAJour()).
            self::preparerRegistre(self::registreAJour($cfg));

        } catch (\Throwable $e) {
            throw new \RuntimeException("Impossible de se connecter à la base super admin : " . $e->getMessage());
        }

        return self::$pdo;
    }

    /**
     * Version du schéma du registre. À INCRÉMENTER à chaque changement de
     * initTables() : les installations rejoueront alors la préparation.
     */
    private const REGISTRE_VERSION = 1;
    private static string $_sentinelle = '';

    /**
     * LE REGISTRE ÉTAIT PRÉPARÉ À CHAQUE REQUÊTE.
     * Trois CREATE TABLE, deux ALTER TABLE et deux lectures de contrôle
     * précédaient toute réponse de l'API — et sous PostgreSQL, ALTER TABLE
     * prend un verrou exclusif sur sa_tenants même quand la colonne existe :
     * les requêtes simultanées s'attendaient les unes les autres. Comme pour
     * la base principale (Database::schemaIsCurrent), une sentinelle par base
     * physique dit « déjà préparé » ; si la base a disparu entre-temps,
     * isMultiTenant() la répare (reparerRegistre()).
     */
    private static function registreAJour(array $cfg): bool {
        $driver = $cfg['driver'] ?? 'sqlite';
        $ident = $driver === 'sqlite'
            ? 'sqlite:' . ($cfg['path'] ?? 'data/superadmin.db')
            : $driver . ':' . ($cfg['host'] ?? '127.0.0.1') . ':' . ($cfg['port'] ?? '') . '/' . ($cfg['dbname'] ?? 'gmao_admin');
        $dossier = __DIR__ . '/../data/.schema';
        self::$_sentinelle = $dossier . '/registre-' . sha1($ident) . '.flag';
        if (trim((string)@file_get_contents(self::$_sentinelle)) !== (string)self::REGISTRE_VERSION) return false;
        if (self::$pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'sqlite') {
            // Fichier SQLite recréé vide : la sentinelle ne suffit pas (même piège
            // que Database::schemaIsCurrent).
            try {
                if (!self::$pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sa_tenants'")->fetchColumn()) return false;
            } catch (\Throwable $e) { return false; }
        }
        self::$initialized = true;
        return true;
    }

    /**
     * Tables (sauf si la sentinelle les dit prêtes), puis import initial et
     * chiffrement des mots de passe — ces deux-là vérifiés à chaque ouverture,
     * en une seule lecture : une sauvegarde ancienne restaurée (mots de passe
     * en clair) doit être chiffrée, sentinelle ou pas.
     */
    private static function preparerRegistre(bool $tablesPretes): void {
        if (!$tablesPretes) self::initTables();
        $faits = self::$pdo->query("SELECT cle FROM sa_config WHERE cle IN ('seeded', 'mdp_tenants_chiffres')")
            ->fetchAll(PDO::FETCH_COLUMN) ?: [];
        if (!in_array('seeded', $faits, true)) self::seedFromJson();
        if (!in_array('mdp_tenants_chiffres', $faits, true)) self::chiffrerMotsDePasseExistants();
        if (!$tablesPretes && self::$_sentinelle !== '') {
            $dossier = dirname(self::$_sentinelle);
            if (is_dir($dossier) || @mkdir($dossier, 0755, true)) {
                @file_put_contents(self::$_sentinelle, (string)self::REGISTRE_VERSION);
            }
        }
    }

    /** Sentinelle présente mais tables absentes (base recréée, purgée) : on reprépare. */
    private static function reparerRegistre(): bool {
        if (self::$pdo === null || self::$_sentinelle === '' || !is_file(self::$_sentinelle)) return false;
        @unlink(self::$_sentinelle);
        self::$initialized = false;
        try { self::preparerRegistre(false); return true; } catch (\Throwable $e) { return false; }
    }

    /**
     * Lit la config superadmin_db depuis config.json
     */
    private static function readSuperAdminDbConfig(): array {
        global $_cfg;
        if (isset($_cfg['superadmin_db'])) return $_cfg['superadmin_db'];

        $file = __DIR__ . '/../config.json';
        if (!file_exists($file)) return ['driver' => 'sqlite'];
        $data = json_decode(file_get_contents($file), true);
        return $data['superadmin_db'] ?? ['driver' => 'sqlite'];
    }

    /**
     * Crée les tables super admin
     */
    private static function initTables(): void {
        if (self::$initialized) return;
        self::$initialized = true;

        // Détecter le driver RÉEL de la connexion (pas celui de la config — peut être en fallback)
        $realDriver = self::$pdo->getAttribute(PDO::ATTR_DRIVER_NAME); // 'sqlite', 'pgsql', 'mysql'
        $isPg = ($realDriver === 'pgsql');
        $isMy = ($realDriver === 'mysql');
        $AI = $isPg ? 'SERIAL PRIMARY KEY' : ($isMy ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');

        self::$pdo->exec("CREATE TABLE IF NOT EXISTS sa_config (
            id $AI,
            cle TEXT NOT NULL UNIQUE,
            valeur TEXT DEFAULT ''
        )");

        self::$pdo->exec("CREATE TABLE IF NOT EXISTS sa_tenants (
            id $AI,
            cle TEXT NOT NULL UNIQUE,
            nom TEXT NOT NULL,
            actif INTEGER DEFAULT 1,
            domaines_web TEXT DEFAULT '[]',
            domaines_email TEXT DEFAULT '[]',
            emails_exceptions TEXT DEFAULT '[]',
            db_driver TEXT DEFAULT 'sqlite',
            db_path TEXT DEFAULT '',
            db_host TEXT DEFAULT '127.0.0.1',
            db_port INTEGER DEFAULT 5432,
            db_dbname TEXT DEFAULT '',
            db_user TEXT DEFAULT '',
            db_password TEXT DEFAULT '',
            db_sslmode TEXT DEFAULT 'prefer',
            couleur TEXT DEFAULT '#3b82f6',
            sauvegarde TEXT DEFAULT '{}',
            date_creation TEXT,
            date_modification TEXT
        )");

        // Migration: ajouter la colonne "sauvegarde" pour les bases créées avant
        // l'introduction de la config de sauvegarde par tenant.
        try {
            if ($isPg) {
                self::$pdo->exec("ALTER TABLE sa_tenants ADD COLUMN IF NOT EXISTS sauvegarde TEXT DEFAULT '{}'");
            } elseif ($isMy) {
                // MySQL/MariaDB ne connaît pas IF NOT EXISTS avant 8.0 → on essaie et on ignore l'erreur si déjà là
                try { self::$pdo->exec("ALTER TABLE sa_tenants ADD COLUMN sauvegarde TEXT DEFAULT ('{}')"); } catch (\Throwable $e) {}
            } else {
                // SQLite : vérifier via PRAGMA
                $cols = self::$pdo->query("PRAGMA table_info(sa_tenants)")->fetchAll();
                $hasCol = false;
                foreach ($cols as $c) { if (($c['name'] ?? '') === 'sauvegarde') { $hasCol = true; break; } }
                if (!$hasCol) {
                    self::$pdo->exec("ALTER TABLE sa_tenants ADD COLUMN sauvegarde TEXT DEFAULT '{}'");
                }
            }
        } catch (\Throwable $e) { /* colonne déjà présente ou erreur non bloquante */ }

        // Migration : « emails_exceptions » — adresses email nominatives autorisées
        // EN PLUS des domaines (prestataires, intervenants externes…).
        try {
            if ($isPg) {
                self::$pdo->exec("ALTER TABLE sa_tenants ADD COLUMN IF NOT EXISTS emails_exceptions TEXT DEFAULT '[]'");
            } elseif ($isMy) {
                try { self::$pdo->exec("ALTER TABLE sa_tenants ADD COLUMN emails_exceptions TEXT DEFAULT ('[]')"); } catch (\Throwable $e) {}
            } else {
                $cols = self::$pdo->query("PRAGMA table_info(sa_tenants)")->fetchAll();
                $hasCol = false;
                foreach ($cols as $c) { if (($c['name'] ?? '') === 'emails_exceptions') { $hasCol = true; break; } }
                if (!$hasCol) {
                    self::$pdo->exec("ALTER TABLE sa_tenants ADD COLUMN emails_exceptions TEXT DEFAULT '[]'");
                }
            }
        } catch (\Throwable $e) { /* colonne déjà présente ou erreur non bloquante */ }

        self::$pdo->exec("CREATE TABLE IF NOT EXISTS sa_comptes_locaux (
            id $AI,
            login TEXT NOT NULL UNIQUE,
            tenant_cle TEXT NOT NULL,
            date_creation TEXT
        )");
    }

    // ── Mots de passe des bases de tenants : chiffrés au repos ──────────────
    // Ils étaient écrits EN CLAIR dans le registre (data/superadmin.db, ou la
    // base PostgreSQL du Super Admin) : quiconque lisait une copie de data/
    // — une sauvegarde, par exemple — obtenait l'accès à toutes les bases.
    // Ils sont désormais chiffrés (AES-256-GCM) avec config.key, la clé qui
    // protège déjà les secrets de config.json et qui vit hors de data/.
    // Plusieurs serveurs partageant le même registre : même config.key partout.

    private static function chiffrerMdp(string $v): string {
        if ($v === '' || str_starts_with($v, 'enc:v1:')) return $v;
        try {
            require_once __DIR__ . '/ConfigCrypto.php';
            return ConfigCrypto::encrypt($v);
        } catch (\Throwable $e) {
            // Pas de clé utilisable (dossier en lecture seule…) : en clair, comme avant.
            error_log('[Larka] Mot de passe de tenant non chiffré : ' . $e->getMessage());
            return $v;
        }
    }

    private static function dechiffrerMdp(string $v): string {
        if ($v === '' || !str_starts_with($v, 'enc:v1:')) return $v;
        try {
            require_once __DIR__ . '/ConfigCrypto.php';
            return ConfigCrypto::decrypt($v);
        } catch (\Throwable $e) {
            error_log('[Larka] Mot de passe de tenant indéchiffrable : config.key n\'est pas la clé qui l\'a chiffré '
                . '(registre partagé entre serveurs : copiez la même config.key sur chacun).');
            return '';
        }
    }

    /** Une fois : chiffre les mots de passe encore en clair (installations antérieures). */
    private static function chiffrerMotsDePasseExistants(): bool {
        try {
            $fait = (int)self::$pdo->query("SELECT COUNT(*) FROM sa_config WHERE cle='mdp_tenants_chiffres'")->fetchColumn();
            if ($fait > 0) return true;
            $maj = self::$pdo->prepare("UPDATE sa_tenants SET db_password=? WHERE cle=?");
            $tous = true;
            foreach (self::$pdo->query("SELECT cle, db_password FROM sa_tenants")->fetchAll() as $r) {
                $v = (string)($r['db_password'] ?? '');
                if ($v === '' || str_starts_with($v, 'enc:v1:')) continue;
                $c = self::chiffrerMdp($v);
                if ($c === $v) { $tous = false; continue; }
                $maj->execute([$c, $r['cle']]);
            }
            if ($tous) self::$pdo->prepare("INSERT INTO sa_config (cle, valeur) VALUES ('mdp_tenants_chiffres', ?)")->execute([date('c')]);
            return $tous;
        } catch (\Throwable $e) { return false; /* nouvel essai à la prochaine ouverture */ }
    }

    /**
     * Import initial depuis tenants.json (une seule fois)
     */
    private static function seedFromJson(): void {
        // Vérifier si déjà seedé
        $count = (int) self::$pdo->query("SELECT COUNT(*) FROM sa_config WHERE cle='seeded'")->fetchColumn();
        if ($count > 0) return;

        $file = __DIR__ . '/../tenants.json';
        if (!file_exists($file)) {
            // Pas de fichier seed — marquer comme seedé avec des valeurs par défaut
            self::setConfig('seeded', '1');
            self::setConfig('sa_login', 'superadmin');
            self::setConfig('sa_password', password_hash('SuperAdmin2025!', PASSWORD_BCRYPT));
            self::setConfig('sa_email', 'admin@gmao.local');
            return;
        }

        $data = json_decode(file_get_contents($file), true);
        if (!$data) { self::setConfig('seeded', '1'); return; }

        // Super admin
        $sa = $data['super_admin'] ?? [];
        self::setConfig('sa_login', $sa['login'] ?? 'superadmin');
        self::setConfig('sa_password', $sa['mot_de_passe'] ?? password_hash('SuperAdmin2025!', PASSWORD_BCRYPT));
        self::setConfig('sa_email', $sa['email'] ?? '');

        // Tenants
        foreach (($data['tenants'] ?? []) as $key => $t) {
            $db = $t['base_de_donnees'] ?? [];
            $stmt = self::$pdo->prepare("INSERT INTO sa_tenants
                (cle, nom, actif, domaines_web, domaines_email, db_driver, db_path, db_host, db_port, db_dbname, db_user, db_password, db_sslmode, couleur, date_creation)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
            try {
                $stmt->execute([
                    $key, $t['nom'] ?? $key, ($t['actif'] ?? true) ? 1 : 0,
                    json_encode($t['domaines_web'] ?? []), json_encode($t['domaines_email'] ?? []),
                    $db['driver'] ?? 'sqlite', $db['path'] ?? '', $db['host'] ?? '127.0.0.1',
                    $db['port'] ?? 5432, $db['dbname'] ?? '', $db['user'] ?? '',
                    $db['password'] ?? '', $db['sslmode'] ?? 'prefer',
                    $t['couleur'] ?? '#3b82f6', date('Y-m-d H:i:s'),
                ]);
            } catch (\PDOException $e) { /* doublon possible */ }
        }

        // Comptes locaux
        foreach (($data['comptes_locaux'] ?? []) as $login => $tenantKey) {
            if ($login === '_comment') continue;
            try {
                $stmt = self::$pdo->prepare("INSERT INTO sa_comptes_locaux (login, tenant_cle, date_creation) VALUES (?,?,?)");
                $stmt->execute([$login, $tenantKey, date('Y-m-d H:i:s')]);
            } catch (\PDOException $e) { /* doublon */ }
        }

        self::setConfig('seeded', '1');
    }

    // ══════════════════════════════════════════════════════════════════════════
    //  CONFIG KEY-VALUE
    // ══════════════════════════════════════════════════════════════════════════

    private static function getConfig(string $cle): ?string {
        $stmt = self::db()->prepare("SELECT valeur FROM sa_config WHERE cle=?");
        $stmt->execute([$cle]);
        $row = $stmt->fetch();
        return $row ? $row['valeur'] : null;
    }

    private static function setConfig(string $cle, string $valeur): void {
        $pdo = self::db();
        $realDriver = $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        if ($realDriver === 'pgsql') {
            $pdo->prepare("INSERT INTO sa_config (cle, valeur) VALUES (?,?) ON CONFLICT(cle) DO UPDATE SET valeur=EXCLUDED.valeur")->execute([$cle, $valeur]);
        } elseif ($realDriver === 'mysql') {
            $pdo->prepare("INSERT INTO sa_config (cle, valeur) VALUES (?,?) ON DUPLICATE KEY UPDATE valeur=VALUES(valeur)")->execute([$cle, $valeur]);
        } else {
            $pdo->prepare("INSERT INTO sa_config (cle, valeur) VALUES (?,?) ON CONFLICT(cle) DO UPDATE SET valeur=excluded.valeur")->execute([$cle, $valeur]);
        }
    }

    // ══════════════════════════════════════════════════════════════════════════
    //  TENANTS
    // ══════════════════════════════════════════════════════════════════════════

    public static function isMultiTenant(): bool {
        try {
            $count = (int) self::db()->query("SELECT COUNT(*) FROM sa_tenants")->fetchColumn();
            return $count > 0;
        } catch (\Throwable $e) {
            if (!self::reparerRegistre()) return false;
            try { return (int) self::db()->query("SELECT COUNT(*) FROM sa_tenants")->fetchColumn() > 0; }
            catch (\Throwable $e2) { return false; }
        }
    }

    /**
     * Retourne tous les tenants sous forme de tableau associatif key → data
     */
    public static function getAllTenants(): array {
        $rows = self::db()->query("SELECT * FROM sa_tenants ORDER BY nom")->fetchAll();
        $result = [];
        foreach ($rows as $r) {
            $result[$r['cle']] = self::rowToTenant($r);
        }
        return $result;
    }

    /**
     * Retourne un tenant par sa clé
     */
    public static function getTenant(string $key): ?array {
        $stmt = self::db()->prepare("SELECT * FROM sa_tenants WHERE cle=?");
        $stmt->execute([$key]);
        $r = $stmt->fetch();
        return $r ? self::rowToTenant($r) : null;
    }

    /**
     * Convertit une ligne DB en format tenant attendu par le reste du code
     */
    private static function rowToTenant(array $r): array {
        $sauvegarde = [];
        if (!empty($r['sauvegarde'])) {
            $decoded = json_decode($r['sauvegarde'], true);
            if (is_array($decoded)) $sauvegarde = $decoded;
        }
        // Valeurs par défaut pour les champs manquants
        $sauvegarde += [
            'actif'              => false,
            'intervalle_minutes' => 360,
            'garder'             => 30,
            'compresser'         => true,
            'dossier'            => 'data/backups',
            'derniere'           => null,
        ];

        return [
            'nom' => $r['nom'],
            'actif' => (bool)$r['actif'],
            'domaines_web' => json_decode($r['domaines_web'] ?? '[]', true) ?: [],
            'domaines_email' => json_decode($r['domaines_email'] ?? '[]', true) ?: [],
            'emails_exceptions' => json_decode($r['emails_exceptions'] ?? '[]', true) ?: [],
            'base_de_donnees' => [
                'driver'   => $r['db_driver'] ?? 'sqlite',
                'path'     => $r['db_path'] ?? '',
                'host'     => $r['db_host'] ?? '127.0.0.1',
                'port'     => (int)($r['db_port'] ?? 5432),
                'dbname'   => $r['db_dbname'] ?? '',
                'user'     => $r['db_user'] ?? '',
                'password' => self::dechiffrerMdp((string)($r['db_password'] ?? '')),
                'sslmode'  => $r['db_sslmode'] ?? 'prefer',
            ],
            'couleur' => $r['couleur'] ?? '#3b82f6',
            'sauvegarde' => $sauvegarde,
        ];
    }

    public static function getDbConfigForTenant(string $key): ?array {
        $t = self::getTenant($key);
        return $t ? $t['base_de_donnees'] : null;
    }

    /**
     * Ajoute ou met à jour un tenant
     */
    public static function upsertTenant(string $key, array $data): bool {
        $db = $data['base_de_donnees'] ?? [];
        $now = date('Y-m-d H:i:s');
        $existing = self::getTenant($key);

        // Config sauvegarde : fusionner avec l'existant si partiel
        $sauvegardeArr = $data['sauvegarde'] ?? null;
        if (!is_array($sauvegardeArr)) {
            $sauvegardeArr = $existing['sauvegarde'] ?? [];
        } elseif ($existing) {
            // Conserver les clés non fournies (ex: "derniere" qui n'est pas dans le form)
            $sauvegardeArr += ($existing['sauvegarde'] ?? []);
        }
        $sauvegardeJson = json_encode($sauvegardeArr);

        if ($existing) {
            $stmt = self::db()->prepare("UPDATE sa_tenants SET
                nom=?, actif=?, domaines_web=?, domaines_email=?, emails_exceptions=?,
                db_driver=?, db_path=?, db_host=?, db_port=?, db_dbname=?, db_user=?, db_password=?, db_sslmode=?,
                couleur=?, sauvegarde=?, date_modification=?
                WHERE cle=?");
            $stmt->execute([
                $data['nom'] ?? $key, ($data['actif'] ?? true) ? 1 : 0,
                json_encode($data['domaines_web'] ?? []), json_encode($data['domaines_email'] ?? []),
                json_encode(self::normalizeEmailExceptions($data['emails_exceptions'] ?? $existing['emails_exceptions'] ?? [])),
                $db['driver'] ?? 'sqlite', $db['path'] ?? '', $db['host'] ?? '127.0.0.1',
                $db['port'] ?? 5432, $db['dbname'] ?? '', $db['user'] ?? '',
                self::chiffrerMdp((string)($db['password'] ?? $existing['base_de_donnees']['password'] ?? '')),
                $db['sslmode'] ?? 'prefer', $data['couleur'] ?? '#3b82f6',
                $sauvegardeJson, $now, $key,
            ]);
        } else {
            $stmt = self::db()->prepare("INSERT INTO sa_tenants
                (cle, nom, actif, domaines_web, domaines_email, emails_exceptions, db_driver, db_path, db_host, db_port, db_dbname, db_user, db_password, db_sslmode, couleur, sauvegarde, date_creation)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
            $stmt->execute([
                $key, $data['nom'] ?? $key, ($data['actif'] ?? true) ? 1 : 0,
                json_encode($data['domaines_web'] ?? []), json_encode($data['domaines_email'] ?? []),
                json_encode(self::normalizeEmailExceptions($data['emails_exceptions'] ?? [])),
                $db['driver'] ?? 'sqlite', $db['path'] ?? '', $db['host'] ?? '127.0.0.1',
                $db['port'] ?? 5432, $db['dbname'] ?? '', $db['user'] ?? '',
                self::chiffrerMdp((string)($db['password'] ?? '')), $db['sslmode'] ?? 'prefer',
                $data['couleur'] ?? '#3b82f6', $sauvegardeJson, $now,
            ]);
        }
        self::$resolvedTenantKey = null;
        self::$resolvedTenant = null;
        return true;
    }

    public static function deleteTenant(string $key): bool {
        if ($key === 'default') return false;
        self::db()->prepare("DELETE FROM sa_tenants WHERE cle=?")->execute([$key]);
        self::db()->prepare("DELETE FROM sa_comptes_locaux WHERE tenant_cle=?")->execute([$key]);
        // Sa politique RGPD personnalisée part avec elle (une organisation
        // recréée sous la même clé repart du modèle commun).
        self::db()->prepare("DELETE FROM sa_config WHERE cle=?")->execute(['rgpd_org_' . $key]);
        // Ses réglages d'API (liste blanche réseau, Chorus Pro) aussi : une organisation
        // recréée sous la même clé ne doit pas hériter des ouvertures de l'ancienne.
        foreach (self::API_FAMILLES as $f) {
            self::db()->prepare("DELETE FROM sa_config WHERE cle=?")->execute(['api_' . $f . '_org_' . $key]);
        }
        self::$resolvedTenantKey = null;
        return true;
    }

    /**
     * Conformité RGPD (voir api/Rgpd.php) : « modele » = modèle commun retouché
     * par le Super Admin, « org_<clé> » = personnalisation d'une organisation.
     * Stockée dans le registre : partagée par tous les serveurs d'une
     * installation multi-tenant, comme le reste du Super Admin.
     */
    public static function getRgpd(string $portee): ?array {
        if (!preg_match('/^(modele|org_[A-Za-z0-9_.-]{1,64})$/', $portee)) return null;
        try {
            $v = self::getConfig('rgpd_' . $portee);
        } catch (\Throwable $e) {
            return null;   // registre injoignable : le modèle Larka s'affiche
        }
        $d = $v !== null ? json_decode($v, true) : null;
        return is_array($d) ? $d : null;
    }

    /** null : supprime (retour au modèle). */
    public static function setRgpd(string $portee, ?array $donnees): void {
        if (!preg_match('/^(modele|org_[A-Za-z0-9_.-]{1,64})$/', $portee)) {
            throw new \InvalidArgumentException('Portée RGPD invalide.');
        }
        if ($donnees === null) {
            self::db()->prepare("DELETE FROM sa_config WHERE cle=?")->execute(['rgpd_' . $portee]);
            return;
        }
        self::setConfig('rgpd_' . $portee, json_encode($donnees, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }

    /**
     * Réglages d'API par organisation (Super Admin → API & intégrations).
     *   $famille : « reseau » (liste blanche Larka Connect), « chorus » (Chorus Pro)
     *   $portee  : « defaut » ou « org_<clé> »
     * Rangés dans le registre (sa_config), jamais dans la base d'une organisation :
     * un gestionnaire ne peut ni les lire ni les modifier.
     */
    public const API_FAMILLES = ['reseau', 'chorus', 'legifrance', 'perso', 'acces', 'domaines', 'catalogue', 'sources', 'demandes'];

    public static function getApiConfig(string $famille, string $portee): ?array {
        if (!in_array($famille, self::API_FAMILLES, true) || !preg_match('/^(defaut|org_[A-Za-z0-9_.-]{1,64})$/', $portee)) return null;
        $v = self::getConfig('api_' . $famille . '_' . $portee);
        $d = $v !== null ? json_decode($v, true) : null;
        return is_array($d) ? $d : null;
    }

    /** null : supprime (l'organisation hérite alors du réglage par défaut). */
    public static function setApiConfig(string $famille, string $portee, ?array $donnees): void {
        if (!in_array($famille, self::API_FAMILLES, true) || !preg_match('/^(defaut|org_[A-Za-z0-9_.-]{1,64})$/', $portee)) {
            throw new \InvalidArgumentException('Portée de réglage d\'API invalide.');
        }
        $cle = 'api_' . $famille . '_' . $portee;
        if ($donnees === null) {
            self::db()->prepare("DELETE FROM sa_config WHERE cle=?")->execute([$cle]);
            return;
        }
        self::setConfig($cle, json_encode($donnees, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }

    /**
     * Nom de base ou de rôle cité tel quel dans une instruction SQL
     * (CREATE / DROP DATABASE n'acceptent pas de paramètre lié).
     *
     * Avant 2.1.0, le nom était « assaini » (tout caractère hors [A-Za-z0-9_]
     * devenait « _ ») : la base « mairie-nord » était créée sous le nom
     * « mairie_nord », puis Larka cherchait « mairie-nord » — tenant en
     * erreur. Le nom est désormais cité exactement, guillemets doublés.
     */
    public static function identifiantSql(string $nom, string $driver): string {
        if ($nom === '' || preg_match('/[\x00-\x1F\x7F]/', $nom) || strlen($nom) > 63) {
            throw new \InvalidArgumentException('Nom de base ou d\'utilisateur invalide.');
        }
        return ($driver === 'pgsql')
            ? '"' . str_replace('"', '""', $nom) . '"'
            : '`' . str_replace('`', '``', $nom) . '`';
    }

    /** Connexion PostgreSQL bornée dans le temps (PG ignore PDO::ATTR_TIMEOUT). */
    private static function connexionPg(array $c, string $base): \PDO {
        $dsn = sprintf('pgsql:host=%s;port=%d;dbname=%s;sslmode=%s;connect_timeout=5',
            $c['host'] ?? '127.0.0.1', (int)($c['port'] ?? 5432), $base, $c['sslmode'] ?? 'prefer');
        $pdo = new \PDO($dsn, (string)($c['user'] ?? ''), (string)($c['password'] ?? ''), [\PDO::ATTR_TIMEOUT => 5]);
        $pdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        return $pdo;
    }

    /**
     * Ce que Larka pourra faire, réellement, avec ces identifiants PostgreSQL.
     *
     * Le test de l'écran Super Admin se contentait de joindre le serveur : il
     * répondait « OK » à un utilisateur sans droit de créer la base, ou sans
     * droit de créer des tables (PostgreSQL 15+ ne l'accorde plus sur le schéma
     * public d'une base qu'on ne possède pas). Le tenant était enregistré quand
     * même, et restait en erreur.
     *
     * @param bool $recreer  la base va être supprimée puis recréée (force_drop)
     * @return array{ok: bool, existe: bool, message: string}
     */
    public static function diagnosticPg(array $c, bool $recreer = false): array {
        $base = (string)($c['dbname'] ?? '');
        $user = (string)($c['user'] ?? '');
        if ($base === '') return ['ok' => false, 'existe' => false, 'message' => 'Nom de la base requis.'];

        $existe = false;
        if (!$recreer) {
            try {
                $pdo = self::connexionPg($c, $base);
                $existe = true;
                $peutCreer = (bool)$pdo->query("SELECT has_schema_privilege(COALESCE(current_schema(), 'public'), 'CREATE')")->fetchColumn();
                if (!$peutCreer) {
                    $schema = (string)($pdo->query("SELECT COALESCE(current_schema(), 'public')")->fetchColumn());
                    return ['ok' => false, 'existe' => true, 'message' =>
                        "Connexion à « {$base} » réussie, mais l'utilisateur « {$user} » n'a pas le droit d'y créer des tables "
                        . "(schéma « {$schema} »). À exécuter en administrateur PostgreSQL : "
                        . "ALTER DATABASE " . self::identifiantSql($base, 'pgsql') . " OWNER TO " . self::identifiantSql($user ?: 'larka', 'pgsql') . ";"
                        . "  (ou bien, connecté à cette base : GRANT CREATE ON SCHEMA {$schema} TO " . self::identifiantSql($user ?: 'larka', 'pgsql') . ";)"];
                }
                return ['ok' => true, 'existe' => true, 'message' => "La base « {$base} » existe et l'utilisateur « {$user} » peut y créer les tables.",
                        'avertissement' => self::avertissementCollation($pdo, $base)];
            } catch (\PDOException $e) {
                // 3D000 : la base n'existe pas — on regarde alors si on peut la créer.
                $absente = str_contains($e->getMessage(), 'does not exist') || str_contains($e->getMessage(), 'n\'existe pas')
                        || str_contains($e->getMessage(), '3D000');
                if (!$absente) {
                    return ['ok' => false, 'existe' => false, 'message' => self::messagePg($e->getMessage(), $base, $user)];
                }
            }
        }

        try {
            $adm = self::connexionPg($c, 'postgres');
        } catch (\PDOException $e) {
            return ['ok' => false, 'existe' => false, 'message' => self::messagePg($e->getMessage(), 'postgres', $user)];
        }
        $droit = (bool)$adm->query("SELECT rolcreatedb OR rolsuper FROM pg_roles WHERE rolname = current_user")->fetchColumn();
        if (!$droit) {
            return ['ok' => false, 'existe' => $existe, 'message' =>
                "Le serveur répond, mais l'utilisateur « {$user} » n'a pas le droit de créer la base « {$base} ». "
                . "À exécuter en administrateur PostgreSQL : CREATE DATABASE " . self::identifiantSql($base, 'pgsql')
                . " OWNER " . self::identifiantSql($user ?: 'larka', 'pgsql') . " ENCODING 'UTF8' TEMPLATE template0;"
                . "  (ou bien : ALTER ROLE " . self::identifiantSql($user ?: 'larka', 'pgsql') . " CREATEDB;)"];
        }
        return ['ok' => true, 'existe' => $existe, 'message' => "La base « {$base} » sera créée par Larka."];
    }

    /**
     * Base créée avant une mise à jour du système qui a changé l'ordre de tri
     * des textes (glibc, ICU) : ses index sur du texte sont à reconstruire.
     * Non bloquant : la base fonctionne, mais un index faux peut ne pas
     * retrouver toutes les lignes. null si tout va bien (ou PostgreSQL < 15).
     */
    public static function avertissementCollation(\PDO $pdo, string $base): ?string {
        try {
            if ((int)$pdo->query('SHOW server_version_num')->fetchColumn() < 150000) return null;
            $v = $pdo->query("SELECT datcollversion, pg_database_collation_actual_version(oid) FROM pg_database WHERE datname = current_database()")->fetch(\PDO::FETCH_NUM);
        } catch (\Throwable $e) {
            return null;
        }
        if (!$v || $v[0] === null || $v[1] === null || $v[0] === $v[1]) return null;
        $id = self::identifiantSql($base, 'pgsql');
        return "Base créée avec la version de collation {$v[0]}, le système fournit la {$v[1]} (mise à jour du système) : "
             . "ses index sur du texte doivent être reconstruits, sans toucher aux données. Sur le serveur : "
             . "./start.sh doctor --fix — ou en SQL : REINDEX DATABASE {$id}; puis ALTER DATABASE {$id} REFRESH COLLATION VERSION;";
    }

    /** Message PDO de connexion, rendu lisible (mot de passe, hôte, droits) — serveur en anglais ou en français. */
    private static function messagePg(string $brut, string $base, string $user): string {
        if (str_contains($brut, 'password authentication failed') || str_contains($brut, 'no password supplied')
            || str_contains($brut, 'authentification par mot de passe')) {
            return "Mot de passe refusé pour l'utilisateur « {$user} ».";
        }
        if (str_contains($brut, 'permission denied for database') || str_contains($brut, 'not permitted to log in')
            || str_contains($brut, 'droit refusé pour la base') || str_contains($brut, "n'est pas autorisé à se connecter")) {
            return "L'utilisateur « {$user} » n'a pas le droit de se connecter à la base « {$base} ».";
        }
        if (str_contains($brut, 'Connection refused') || str_contains($brut, 'timeout expired') || str_contains($brut, 'could not translate host')) {
            return "Serveur PostgreSQL injoignable (hôte, port ou pare-feu) : " . preg_replace('/^SQLSTATE\[\w+\] \[\d+\] /', '', $brut);
        }
        return preg_replace('/^SQLSTATE\[\w+\] \[\d+\] /', '', $brut);
    }

    /**
     * Provisionne la base de données d'un tenant.
     * - SQLite : crée le fichier
     * - PostgreSQL / MariaDB : CREATE DATABASE automatique via la connexion super admin
     * @return array{success: bool, message: string}
     */
    public static function provisionDatabase(string $key): array {
        $dbCfg = self::getDbConfigForTenant($key);
        if (!$dbCfg) return ['success' => false, 'message' => 'Pas de config DB pour ce tenant.'];

        $driver = $dbCfg['driver'] ?? 'sqlite';

        // ── SQLite : créer le fichier ────────────────────────────────────────
        if ($driver === 'sqlite') {
            $path = $dbCfg['path'] ?? '';
            if (!larka_chemin_absolu($path)) $path = __DIR__ . '/../' . $path;
            $dir = dirname($path);
            if (!is_dir($dir)) mkdir($dir, 0755, true);
            if (!file_exists($path)) touch($path);
            return ['success' => true, 'message' => 'Fichier SQLite créé : ' . basename($path)];
        }

        // ── PostgreSQL : CREATE DATABASE via la connexion admin ───────────────
        if ($driver === 'pgsql') {
            $dbname = $dbCfg['dbname'] ?? '';
            if (!$dbname) return ['success' => false, 'message' => 'Nom de base PostgreSQL requis.'];

            $diag = self::diagnosticPg($dbCfg);
            if (!$diag['ok']) return ['success' => false, 'message' => $diag['message']];
            if ($diag['existe']) return ['success' => true, 'message' => "Base PostgreSQL « {$dbname} » existante, réutilisée."];

            try {
                $adminPdo = self::connexionPg($dbCfg, 'postgres');
                // Nom cité exactement (pas de paramètre lié possible dans CREATE DATABASE).
                // TEMPLATE template0 : après une mise à jour du système qui change la
                // version de collation, PostgreSQL REFUSE de copier template1
                // (« template database "template1" has a collation version
                // mismatch ») ; template0 ne porte aucun objet trié et la nouvelle
                // base prend la version actuelle du système.
                $adminPdo->exec('CREATE DATABASE ' . self::identifiantSql($dbname, 'pgsql')
                    . ' OWNER ' . self::identifiantSql((string)($dbCfg['user'] ?? ''), 'pgsql') . " ENCODING 'UTF8' TEMPLATE template0");
                return ['success' => true, 'message' => "Base PostgreSQL « {$dbname} » créée."];
            } catch (\Throwable $e) {
                if (str_contains($e->getMessage(), 'already exists')) {
                    return ['success' => true, 'message' => "Base PostgreSQL « {$dbname} » existante, réutilisée."];
                }
                return ['success' => false, 'message' => "Création de la base « {$dbname} » impossible : " . self::messagePg($e->getMessage(), $dbname, (string)($dbCfg['user'] ?? ''))];
            }
        }

        // ── MariaDB / MySQL : CREATE DATABASE ────────────────────────────────
        if ($driver === 'mariadb' || $driver === 'mysql') {
            $dbname = $dbCfg['dbname'] ?? '';
            if (!$dbname) return ['success' => false, 'message' => 'Nom de base MariaDB requis.'];

            try {
                // Se connecter sans base spécifique
                $adminDsn = sprintf('mysql:host=%s;port=%d;charset=utf8mb4',
                    $dbCfg['host'] ?? '127.0.0.1',
                    $dbCfg['port'] ?? 3306
                );
                $adminPdo = new \PDO($adminDsn, $dbCfg['user'] ?? '', $dbCfg['password'] ?? '');
                $adminPdo->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);

                $adminPdo->exec('CREATE DATABASE IF NOT EXISTS ' . self::identifiantSql($dbname, 'mysql') . ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');

                return ['success' => true, 'message' => "Base MariaDB « {$dbname} » prête."];

            } catch (\Throwable $e) {
                return ['success' => false, 'message' => "Erreur MariaDB : " . $e->getMessage()];
            }
        }

        return ['success' => false, 'message' => "Driver inconnu : {$driver}"];
    }

    // ══════════════════════════════════════════════════════════════════════════
    //  RÉSOLUTION
    // ══════════════════════════════════════════════════════════════════════════

    public static function resolve(): array {
        if (self::$resolvedTenantKey !== null) {
            return ['key' => self::$resolvedTenantKey, 'tenant' => self::$resolvedTenant];
        }

        if (!self::isMultiTenant()) {
            self::$resolvedTenantKey = 'default';
            self::$resolvedTenant = null;
            return ['key' => 'default', 'tenant' => null];
        }

        // 1. Super admin forçage
        if (session_status() === PHP_SESSION_ACTIVE && !empty($_SESSION['forced_tenant'])) {
            $t = self::getTenant($_SESSION['forced_tenant']);
            if ($t) { self::$resolvedTenantKey = $_SESSION['forced_tenant']; self::$resolvedTenant = $t; return ['key' => $_SESSION['forced_tenant'], 'tenant' => $t]; }
        }

        // 2. Session tenant_key (après login par email)
        if (session_status() === PHP_SESSION_ACTIVE && !empty($_SESSION['tenant_key'])) {
            $t = self::getTenant($_SESSION['tenant_key']);
            if ($t) { self::$resolvedTenantKey = $_SESSION['tenant_key']; self::$resolvedTenant = $t; return ['key' => $_SESSION['tenant_key'], 'tenant' => $t]; }
        }

        // 3. Host header
        $host = strtolower(preg_replace('/:\d+$/', '', $_SERVER['HTTP_HOST'] ?? ''));
        $all = self::getAllTenants();
        foreach ($all as $key => $tenant) {
            if (!$tenant['actif']) continue;
            foreach ($tenant['domaines_web'] as $d) {
                if (strtolower($d) === $host) {
                    self::$resolvedTenantKey = $key; self::$resolvedTenant = $tenant;
                    return ['key' => $key, 'tenant' => $tenant];
                }
            }
        }

        // 4. Fallback default
        $def = self::getTenant('default');
        if ($def) { self::$resolvedTenantKey = 'default'; self::$resolvedTenant = $def; return ['key' => 'default', 'tenant' => $def]; }

        // 5. Premier tenant actif
        foreach ($all as $key => $tenant) {
            if ($tenant['actif']) { self::$resolvedTenantKey = $key; self::$resolvedTenant = $tenant; return ['key' => $key, 'tenant' => $tenant]; }
        }

        self::$resolvedTenantKey = 'default';
        self::$resolvedTenant = null;
        return ['key' => 'default', 'tenant' => null];
    }

    public static function getDbConfig(): ?array {
        $result = self::resolve();
        $t = $result['tenant'];
        return $t ? $t['base_de_donnees'] : null;
    }

    /**
     * Nettoie une liste d'adresses d'exception : trim, minuscules, doublons
     * supprimés, entrées vides ou sans « @ » écartées (un domaine seul se met
     * dans domaines_email, pas ici).
     */
    public static function normalizeEmailExceptions($list): array {
        if (is_string($list)) $list = preg_split('/[\s,;]+/', $list);
        if (!is_array($list)) return [];
        $out = [];
        foreach ($list as $e) {
            $e = strtolower(trim((string)$e));
            if ($e === '' || !str_contains($e, '@')) continue;
            if (!in_array($e, $out, true)) $out[] = $e;
        }
        return $out;
    }

    /**
     * Domaines e-mail d'un tenant, nettoyés : minuscules, « @ » de tête retiré,
     * doublons supprimés. Rend [domaines valides, entrées refusées].
     * « * » (toutes les adresses) est accepté.
     */
    public static function normaliserDomainesEmail($liste): array {
        if (is_string($liste)) $liste = preg_split('/[\s,;]+/', $liste);
        if (!is_array($liste)) return [[], []];
        $ok = []; $refus = [];
        foreach ($liste as $d) {
            $d = strtolower(trim((string)$d));
            $d = ltrim($d, '@');
            if ($d === '') continue;
            if ($d === '*' || preg_match('/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/', $d)) {
                if (!in_array($d, $ok, true)) $ok[] = $d;
            } else {
                $refus[] = $d;
            }
        }
        return [$ok, $refus];
    }

    public static function resolveByEmailDomain(string $email): ?string {
        $emailLc = strtolower(trim($email));
        $domain = strtolower(substr(strrchr($email, '@'), 1));
        $all = self::getAllTenants();

        // 1) Exceptions nominatives : une adresse précise autorisée même si son
        //    domaine n'appartient à aucune organisation (prestataires, externes…).
        //    Prioritaires sur les domaines pour rester prévisibles.
        foreach ($all as $key => $tenant) {
            if (!$tenant['actif']) continue;
            foreach (($tenant['emails_exceptions'] ?? []) as $ex) {
                if (strtolower(trim((string)$ex)) === $emailLc) return $key;
            }
        }

        // 2) Correspondance par domaine (comportement historique).
        foreach ($all as $key => $tenant) {
            if (!$tenant['actif']) continue;
            foreach ($tenant['domaines_email'] as $d) {
                if ($d === '*') continue;
                if (strtolower($d) === $domain) return $key;
            }
        }
        return null;
    }

    /**
     * Tenant d'un compte au moment de la CONNEXION (login local, mot de passe
     * oublié, réinitialisation, callbacks OAuth).
     *
     * FIX SÉCURITÉ : les replis (tenant joker « * », registre des comptes
     * locaux) ignoraient l'état « actif » du tenant ; une organisation
     * désactivée restait accessible par ce chemin. Et chaque point d'entrée
     * avait sa propre copie de la logique (mot de passe oublié n'en avait pas).
     *
     * $comptesLocaux : consulter aussi le registre des comptes locaux (pas pour
     * l'OAuth, où seule l'adresse vérifiée par le fournisseur fait foi).
     *
     * Retourne ['cle' => ?string, 'erreur' => ?string, 'code' => int] ;
     * en mono-tenant : cle = null, sans erreur.
     */
    public static function tenantPourConnexion(string $login, bool $comptesLocaux = true): array {
        if (!self::isMultiTenant()) return ['cle' => null, 'erreur' => null, 'code' => 200];
        $desactivee = ['cle' => null, 'erreur' => "Cette organisation est désactivée. Contactez l'administrateur.", 'code' => 403];
        $joker = static function (): ?string {
            foreach (self::getAllTenants() as $k => $t) {
                if (!empty($t['actif']) && in_array('*', $t['domaines_email'] ?? [], true)) return $k;
            }
            return null;
        };
        $estActif = static function (?string $k): bool {
            if (!$k) return false;
            $t = self::getTenant($k);
            return $t && !empty($t['actif']);
        };

        if (str_contains($login, '@')) {
            // Email : domaine / exceptions (tenants actifs) → joker → registre local.
            $cle = self::resolveByEmailDomain($login) ?: $joker();
            if (!$cle && $comptesLocaux) {
                $cle = self::resolveLocalAccount($login);
                if ($cle && !$estActif($cle)) return $desactivee;
            }
            if (!$cle) {
                $domain = strtolower(substr(strrchr($login, '@'), 1));
                return ['cle' => null, 'erreur' => "Aucune organisation trouvée pour le domaine @{$domain}. Contactez l'administrateur.", 'code' => 403];
            }
            return ['cle' => $cle, 'erreur' => null, 'code' => 200];
        }

        // Login sans @ : registre des comptes locaux → joker.
        $cle = $comptesLocaux ? self::resolveLocalAccount($login) : null;
        if ($cle) {
            // Le compte appartient à une organisation précise : si elle est
            // désactivée on refuse — surtout pas de repli sur le joker, qui
            // vérifierait le mot de passe contre les comptes d'un AUTRE tenant.
            return $estActif($cle) ? ['cle' => $cle, 'erreur' => null, 'code' => 200] : $desactivee;
        }
        $cle = $joker();
        if (!$cle) {
            return ['cle' => null, 'erreur' => "Compte \"{$login}\" non rattaché à une base de données. Contactez l'administrateur.", 'code' => 403];
        }
        return ['cle' => $cle, 'erreur' => null, 'code' => 200];
    }

    public static function getTenantPublicInfo(): array {
        $result = self::resolve();
        $t = $result['tenant'];
        if (!$t) return ['key' => 'default', 'nom' => 'Larka', 'couleur' => '#3b82f6'];
        return ['key' => $result['key'], 'nom' => $t['nom'] ?? $result['key'], 'couleur' => $t['couleur'] ?? '#3b82f6'];
    }

    // ══════════════════════════════════════════════════════════════════════════
    //  SUPER ADMIN AUTH
    // ══════════════════════════════════════════════════════════════════════════

    public static function getSuperAdmin(): ?array {
        $login = self::getConfig('sa_login');
        if (!$login) return null;
        return [
            'login' => $login,
            'mot_de_passe' => self::getConfig('sa_password') ?? '',
            'email' => self::getConfig('sa_email') ?? '',
        ];
    }

    /**
     * Retourne tous les comptes super admin locaux.
     * Le compte principal + les comptes supplémentaires stockés dans sa_accounts (JSON).
     * @return array [['login'=>..., 'mot_de_passe'=>..., 'email'=>...], ...]
     */
    public static function getAllSuperAdmins(): array {
        $accounts = [];
        // Compte principal
        $main = self::getSuperAdmin();
        if ($main && $main['login']) $accounts[] = $main;
        // Comptes supplémentaires
        $extra = self::getConfig('sa_accounts');
        if ($extra) {
            $decoded = json_decode($extra, true);
            if (is_array($decoded)) {
                foreach ($decoded as $acc) {
                    if (!empty($acc['login']) && !empty($acc['mot_de_passe'])) {
                        $accounts[] = $acc;
                    }
                }
            }
        }
        return $accounts;
    }

    public static function authenticateSuperAdmin(string $login, string $password): bool {
        // FIX SÉCURITÉ : refuser TOUT login si le compte principal a encore
        // le mot de passe par défaut « SuperAdmin2025! » (binaire connu).
        // Sans ça, n'importe qui qui découvre le projet a immédiatement accès
        // super-admin à toute installation non configurée.
        $main = self::getSuperAdmin();
        if ($main && !empty($main['mot_de_passe']) && password_verify('SuperAdmin2025!', $main['mot_de_passe'])) {
            // L'app DOIT passer par le flow superadmin_setup avant tout login.
            // On loggue mais on ne révèle pas la cause au client.
            error_log('[SECURITY] Tentative de login SA refusée : mot de passe par défaut encore actif. Forcer le setup.');
            if (class_exists('SecurityLog')) {
                SecurityLog::defaultPasswordAttempt($login);
            }
            return false;
        }

        // Vérifier parmi TOUS les comptes super admin (principal + supplémentaires)
        $accounts = self::getAllSuperAdmins();

        // FIX TIMING ATTACK : on parcourt TOUS les comptes même quand un
        // login a matché, et on utilise hash_equals pour la comparaison du
        // login. Sinon, le temps de réponse révèle si un login existe.
        $found = false;
        foreach ($accounts as $sa) {
            // hash_equals : comparaison à temps constant (login)
            $loginMatches = hash_equals((string)($sa['login'] ?? ''), $login);
            // password_verify est déjà à temps quasi-constant pour bcrypt
            $pwMatches = password_verify($password, (string)($sa['mot_de_passe'] ?? ''));
            if ($loginMatches && $pwMatches) {
                $found = true;
                // pas de break : on continue pour égaliser le temps
            }
        }
        return $found;
    }

    /**
     * Ajouter un compte super admin supplémentaire
     */
    public static function addSuperAdminAccount(string $login, string $hashedPassword, string $email = ''): bool {
        $extra = self::getConfig('sa_accounts');
        $accounts = $extra ? (json_decode($extra, true) ?? []) : [];
        // Vérifier doublon
        foreach ($accounts as $acc) {
            if ($acc['login'] === $login) return false; // déjà existant
        }
        // Vérifier aussi le compte principal
        $main = self::getSuperAdmin();
        if ($main && $main['login'] === $login) return false;
        $accounts[] = ['login' => $login, 'mot_de_passe' => $hashedPassword, 'email' => $email];
        self::setConfig('sa_accounts', json_encode($accounts));
        // Ajouter l'email aux emails autorisés Microsoft si fourni
        if ($email) {
            $emails = self::getSuperAdminEmails();
            if (!in_array(strtolower($email), array_map('strtolower', $emails))) {
                $emails[] = $email;
                self::setSuperAdminEmails($emails);
            }
        }
        return true;
    }

    /**
     * Supprimer un compte super admin supplémentaire (pas le principal).
     *
     * SUPPRIMÉ, LE COMPTE SE CONNECTAIT ENCORE PAR MICROSOFT.
     * addSuperAdminAccount() ajoute l'adresse du compte à la liste des adresses
     * autorisées par Microsoft ; la suppression, elle, ne la retirait pas : le
     * compte « supprimé » ouvrait toujours une session super admin par la
     * connexion Microsoft. L'adresse part avec le compte — sauf si elle est
     * celle du compte principal ou d'un autre compte restant.
     */
    public static function removeSuperAdminAccount(string $login): bool {
        $extra = self::getConfig('sa_accounts');
        $accounts = $extra ? (json_decode($extra, true) ?? []) : [];
        $email = '';
        foreach ($accounts as $a) if (($a['login'] ?? null) === $login) $email = strtolower(trim((string)($a['email'] ?? '')));
        $accounts = array_values(array_filter($accounts, fn($a) => $a['login'] !== $login));
        self::setConfig('sa_accounts', json_encode($accounts));
        if ($email !== '') {
            $encore = [strtolower(trim((string)(self::getConfig('sa_email') ?? '')))];
            foreach ($accounts as $a) $encore[] = strtolower(trim((string)($a['email'] ?? '')));
            if (!in_array($email, $encore, true)) {
                self::setSuperAdminEmails(array_values(array_filter(self::getSuperAdminEmails(),
                    fn($e) => strtolower(trim((string)$e)) !== $email)));
            }
        }
        return true;
    }

    /** Compte super admin local de ce login (principal ou supplémentaire), ou null. */
    public static function superAdminParLogin(string $login): ?array {
        foreach (self::getAllSuperAdmins() as $a) {
            if ($login !== '' && hash_equals((string)($a['login'] ?? ''), $login)) return $a;
        }
        return null;
    }

    /** Ce que la session garde du mot de passe d'un compte super admin : une empreinte, jamais le hash. */
    public static function empreinteSuperAdmin(string $hash): string {
        return substr(hash('sha256', 'larka-sa|' . $hash), 0, 32);
    }

    /**
     * Une session super admin vaut-elle encore ? (api/index.php, à chaque requête)
     * Connexion locale : le compte existe toujours et a le mot de passe de la
     * connexion (empreinte posée par superadmin_login ; une session plus ancienne,
     * sans empreinte, n'est jugée que sur l'existence du compte). Connexion
     * Microsoft : l'adresse est toujours dans la liste autorisée.
     */
    public static function sessionSuperAdminValide(array $s): bool {
        $login = (string)($s['login'] ?? '');
        if ($login === '') return false;
        if (($s['provider'] ?? 'local') === 'microsoft') {
            foreach (self::getSuperAdminEmails() as $e) {
                if (strtolower(trim((string)$e)) === strtolower(trim($login))) return true;
            }
            return false;
        }
        $a = self::superAdminParLogin($login);
        if ($a === null) return false;
        $emp = (string)($s['empreinte'] ?? '');
        return $emp === '' || hash_equals(self::empreinteSuperAdmin((string)($a['mot_de_passe'] ?? '')), $emp);
    }

    public static function updateSuperAdmin(string $login, string $hashedPassword, string $email = ''): bool {
        self::setConfig('sa_login', $login);
        self::setConfig('sa_password', $hashedPassword);
        self::setConfig('sa_email', $email);
        return true;
    }

    /**
     * Retourne la liste des emails autorisés comme super admin (Microsoft OAuth)
     * Stockés dans sa_config sous la clé 'sa_emails' (JSON array)
     * L'email principal du super admin est toujours inclus.
     */
    public static function getSuperAdminEmails(): array {
        $emails = [];
        // Email principal
        $mainEmail = self::getConfig('sa_email');
        if ($mainEmail) $emails[] = $mainEmail;
        // Emails supplémentaires (JSON array)
        $extra = self::getConfig('sa_emails');
        if ($extra) {
            $decoded = json_decode($extra, true);
            if (is_array($decoded)) $emails = array_merge($emails, $decoded);
        }
        // Liste (clés 0, 1, 2…) : array_unique gardait les clés d'origine, et une
        // adresse en double faisait partir un OBJET JSON au lieu d'une liste.
        return array_values(array_unique(array_filter($emails)));
    }

    /**
     * Ajouter/remplacer la liste des emails autorisés comme super admin
     */
    public static function setSuperAdminEmails(array $emails): bool {
        self::setConfig('sa_emails', json_encode(array_values(array_unique(array_filter($emails)))));
        return true;
    }

    /**
     * Retourne le profil Larka du super admin (nom, prénom, email pour le compte Demandeur)
     */
    public static function getSuperAdminProfile(): array {
        $json = self::getConfig('sa_profile');
        if ($json) {
            $data = json_decode($json, true);
            if (is_array($data)) return $data;
        }
        return ['nom' => '', 'prenom' => '', 'email' => self::getConfig('sa_email') ?? ''];
    }

    /**
     * Mettre à jour le profil Larka du super admin
     */
    public static function setSuperAdminProfile(array $profile): bool {
        self::setConfig('sa_profile', json_encode($profile));
        return true;
    }

    /**
     * Personnalisation de l'écran de connexion, stockée sous 'sa_branding'.
     * Tous les champs sont publics (affichés sur la page de login).
     *   mode         : 'default' (texte seul) | 'image' (logo téléversé)
     *   theme_accent : couleur d'accentuation (#rrggbb) — vide = thème de base
     *   bg_mode      : 'animated' (fond animé river) | 'gradient' (dégradé fixe)
     *   theme_bg1/2  : dégradé de fond (#rrggbb), utilisé si bg_mode = 'gradient'
     *   custom_css   : CSS décoratif, filtré et scopé à #loginFx (animations perso)
     *
     * Note : la mention légale (auteur / copyright) est affichée en dur côté
     * client (#loginLegal dans index.html, d'après le fichier AUTHORS) et n'est
     * volontairement PAS configurable ici.
     *
     * Note sécurité : l'ancien mode 'html' (HTML brut sur page non authentifiée)
     * a été retiré. Le CSS personnalisé est filtré côté serveur (pas de url(),
     * @import, @font-face, position fixed/sticky, pointer-events…) et appliqué
     * uniquement à une couche décorative non-interactive — pas d'exfiltration
     * de saisie ni de recouvrement du formulaire possible.
     */
    public static function getBranding(): array {
        $defaults = [
            'mode'         => 'default',
            'title'        => '',
            'subtitle'     => '',
            'logo_image'   => '',
            'theme_accent' => '',
            'bg_mode'      => 'animated',
            'theme_bg1'    => '',
            'theme_bg2'    => '',
            'custom_mode'  => 'classic',
            'custom_css'   => '',
            'kofi_enabled' => true,
            // Lien de téléchargement de l'app Android sur l'écran de connexion (si une APK est déposée).
            'app_android'  => true,
        ];
        $data = $defaults;
        $json = self::getConfig('sa_branding');
        if ($json) {
            $stored = json_decode($json, true);
            if (is_array($stored)) {
                // Liste blanche stricte : on ignore toute clé inconnue (ex. ancien
                // 'custom_html' encore en base) pour ne jamais la ré-exposer.
                foreach ($defaults as $k => $_) {
                    if (isset($stored[$k])) $data[$k] = $stored[$k];
                }
            }
        }
        // Garde-fous sur les valeurs énumérées.
        if (!in_array($data['mode'], ['default', 'image'], true)) $data['mode'] = 'default';
        if (!in_array($data['bg_mode'], ['animated', 'gradient'], true)) $data['bg_mode'] = 'animated';
        if (!in_array($data['custom_mode'], ['classic', 'css'], true)) $data['custom_mode'] = 'classic';
        $data['kofi_enabled'] = !empty($data['kofi_enabled']);
        $data['app_android'] = !empty($data['app_android']);
        return $data;
    }

    public static function setBranding(array $b): bool {
        $mode = in_array($b['mode'] ?? 'default', ['default', 'image'], true)
            ? $b['mode'] : 'default';
        $bgMode = in_array($b['bg_mode'] ?? 'animated', ['animated', 'gradient'], true)
            ? $b['bg_mode'] : 'animated';
        $customMode = in_array($b['custom_mode'] ?? 'classic', ['classic', 'css'], true)
            ? $b['custom_mode'] : 'classic';
        // Couleurs : on n'accepte QUE du hex #rgb / #rrggbb. Toute autre valeur
        // (y compris une tentative d'injection CSS) est réduite à '' = thème de base.
        $hex = static function ($v): string {
            $v = trim((string)$v);
            return preg_match('/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/', $v) ? strtolower($v) : '';
        };
        // CSS : on ne stocke que s'il passe le filtre de sécurité, sinon '' .
        $css = (string)($b['custom_css'] ?? '');
        if (self::loginCssError($css) !== null) $css = '';
        $clean = [
            'mode'         => $mode,
            'title'        => (string)($b['title'] ?? ''),
            'subtitle'     => (string)($b['subtitle'] ?? ''),
            'logo_image'   => (string)($b['logo_image'] ?? ''),
            'theme_accent' => $hex($b['theme_accent'] ?? ''),
            'bg_mode'      => $bgMode,
            'theme_bg1'    => $hex($b['theme_bg1'] ?? ''),
            'theme_bg2'    => $hex($b['theme_bg2'] ?? ''),
            'custom_mode'  => $customMode,
            'custom_css'   => $css,
            'kofi_enabled' => !empty($b['kofi_enabled']),
            'app_android'  => !array_key_exists('app_android', $b) || !empty($b['app_android']),
        ];
        self::setConfig('sa_branding', json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        return true;
    }

    /**
     * Filtre de sécurité du CSS personnalisé de la page de connexion.
     * Renvoie null si le CSS est acceptable, sinon un message d'erreur explicite.
     *
     * Le CSS est appliqué scopé à #loginFx (couche décorative, pointer-events:none),
     * ce qui interdit déjà de cibler le formulaire. Ce filtre bloque en plus les
     * vecteurs résiduels : chargements externes (exfiltration de saisie via url()),
     * positionnement fixed/sticky et pointer-events (recouvrement/clickjacking).
     */
    public static function loginCssError(string $css): ?string {
        if ($css === '') return null;
        if (strlen($css) > 8000) return "CSS personnalisé trop long (8 Ko maximum).";
        if (preg_match('/[<>]/', $css)) return "Le CSS ne doit pas contenir « < » ni « > ».";
        $c = preg_replace('/\s+/', '', strtolower($css));
        $forbidden = [
            'url('        => 'url()',
            '@import'     => '@import',
            '@charset'    => '@charset',
            '@font-face'  => '@font-face',
            '@scope'      => '@scope',
            'expression(' => 'expression()',
            'javascript:' => 'javascript:',
            'behavior:'   => 'behavior',
            '-moz-binding'=> '-moz-binding',
            'position:fixed'  => 'position:fixed',
            'position:sticky' => 'position:sticky',
            'pointer-events'  => 'pointer-events',
        ];
        foreach ($forbidden as $needle => $label) {
            if (strpos($c, $needle) !== false) {
                return "Élément CSS interdit pour des raisons de sécurité : « $label ». "
                     . "Les chargements externes (url(), @import, @font-face), le positionnement "
                     . "fixed/sticky et pointer-events ne sont pas autorisés. "
                     . "Utilisez transform / opacity / @keyframes pour vos animations.";
            }
        }
        return null;
    }

    // ══════════════════════════════════════════════════════════════════════════
    //  COMPTES LOCAUX
    // ══════════════════════════════════════════════════════════════════════════

    public static function getAllLocalAccounts(): array {
        $rows = self::db()->query("SELECT login, tenant_cle FROM sa_comptes_locaux ORDER BY login")->fetchAll();
        $result = [];
        foreach ($rows as $r) $result[$r['login']] = $r['tenant_cle'];
        return $result;
    }

    public static function resolveLocalAccount(string $login): ?string {
        $stmt = self::db()->prepare("SELECT tenant_cle FROM sa_comptes_locaux WHERE LOWER(login)=LOWER(?)");
        $stmt->execute([$login]);
        $r = $stmt->fetch();
        return $r ? $r['tenant_cle'] : null;
    }

    public static function isLoginTaken(string $login): bool {
        return self::resolveLocalAccount($login) !== null;
    }

    public static function isLoginTakenByOther(string $login, string $currentTenantKey): bool {
        $existing = self::resolveLocalAccount($login);
        return $existing !== null && $existing !== $currentTenantKey;
    }

    // « bool|string » et non « true|string » : le type « true » n'existe qu'à partir de
    // PHP 8.2 ; Larka en exige 8.1 (version.json) et ce fichier est lu à chaque requête —
    // sous PHP 8.1, toute l'application s'arrêtait sur une erreur de compilation.
    // Rend true, ou le message d'erreur.
    public static function registerLocalAccount(string $login, string $tenantKey): bool|string {
        $existing = self::resolveLocalAccount($login);
        if ($existing !== null && $existing !== $tenantKey) {
            $t = self::getTenant($existing);
            return "Le login \"{$login}\" est déjà utilisé dans le tenant \"" . ($t['nom'] ?? $existing) . "\".";
        }
        if ($existing === $tenantKey) return true; // déjà enregistré
        try {
            self::db()->prepare("INSERT INTO sa_comptes_locaux (login, tenant_cle, date_creation) VALUES (?,?,?)")
                ->execute([$login, $tenantKey, date('Y-m-d H:i:s')]);
        } catch (\PDOException $e) { /* doublon */ }
        return true;
    }

    public static function unregisterLocalAccount(string $login): bool {
        self::db()->prepare("DELETE FROM sa_comptes_locaux WHERE LOWER(login)=LOWER(?)")->execute([$login]);
        return true;
    }

    public static function renameLocalAccount(string $oldLogin, string $newLogin, string $tenantKey): bool|string {   // true, ou le message (cf. ci-dessus)
        if (strtolower($oldLogin) !== strtolower($newLogin)) {
            $taken = self::resolveLocalAccount($newLogin);
            if ($taken !== null && $taken !== $tenantKey) {
                $t = self::getTenant($taken);
                return "Le login \"{$newLogin}\" est déjà utilisé dans \"" . ($t['nom'] ?? $taken) . "\".";
            }
        }
        self::unregisterLocalAccount($oldLogin);
        return self::registerLocalAccount($newLogin, $tenantKey);
    }

    public static function getLocalAccountsForTenant(string $tenantKey): array {
        $stmt = self::db()->prepare("SELECT login FROM sa_comptes_locaux WHERE tenant_cle=? ORDER BY login");
        $stmt->execute([$tenantKey]);
        return array_column($stmt->fetchAll(), 'login');
    }

    public static function syncLocalAccountsForTenant(string $tenantKey, array $dbUsers): int {
        $changes = 0;
        $localLogins = array_filter($dbUsers, fn($u) => ($u['Provider'] ?? 'local') === 'local');

        // Ajouter les manquants
        foreach ($localLogins as $u) {
            $login = $u['Login'] ?? '';
            if (!$login) continue;
            $existing = self::resolveLocalAccount($login);
            if ($existing === null) {
                self::registerLocalAccount($login, $tenantKey);
                $changes++;
            }
        }

        // Supprimer les orphelins de ce tenant
        $dbLoginList = array_map(fn($u) => strtolower($u['Login'] ?? ''), $localLogins);
        $registered = self::getLocalAccountsForTenant($tenantKey);
        foreach ($registered as $regLogin) {
            if (!in_array(strtolower($regLogin), $dbLoginList)) {
                self::unregisterLocalAccount($regLogin);
                $changes++;
            }
        }

        return $changes;
    }

    // ══════════════════════════════════════════════════════════════════════════
    //  COMPAT (méthodes utilisées par les anciennes routes)
    // ══════════════════════════════════════════════════════════════════════════

    /** @deprecated Use getAllTenants() */
    public static function loadConfig(): array {
        return [
            'super_admin' => self::getSuperAdmin(),
            'tenants' => self::getAllTenants(),
            'comptes_locaux' => self::getAllLocalAccounts(),
        ];
    }

    /** @deprecated Use upsertTenant() */
    public static function saveConfig(array $config): bool { return true; }

    /**
     * Info sur la base super admin elle-même (pour le monitoring)
     */
    public static function getSuperAdminDbInfo(): array {
        $cfg = self::readSuperAdminDbConfig();
        return [
            'driver' => $cfg['driver'] ?? 'sqlite',
            'host' => $cfg['host'] ?? '',
            'dbname' => $cfg['dbname'] ?? '',
        ];
    }
}

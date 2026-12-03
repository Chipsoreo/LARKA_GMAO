<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Garde-fous de la configuration de PRODUCTION.
 *
 *   - mode debug : securite.debug_errors n'a d'effet qu'en développement
 *     (serveur.env = "dev"). En production il est ignoré, et signalé ;
 *   - clé secrète : une clé absente, laissée au défaut ou trop courte est
 *     remplacée par une clé aléatoire propre au serveur (data/security/secret_key,
 *     0600), générée une fois. Jamais de secret connu de tous ;
 *   - mots de passe : refus des mots de passe par défaut ou triviaux
 *     (SuperAdmin2025!, admin, password, 12345678…) et de l'identifiant ;
 *   - CORS : jamais « * » ; seules des origines explicites, bien formées ;
 *   - fichiers sensibles : diagnostic des permissions (.env, config.key,
 *     sauvegardes) pour l'écran de diagnostic.
 */

declare(strict_types=1);

final class LarkaProduction
{
    /** Valeurs de clé connues de tous (exemples, défauts historiques). */
    private const CLES_CONNUES = ['', 'GMAO_SECRET_KEY_CHANGE_ME', 'CHANGE_ME', 'changeme', 'change-me', 'secret', 'larka', 'gmao'];

    /** Mots de passe par défaut ou triviaux, refusés partout. */
    private const MDP_INTERDITS = ['superadmin2025!', 'superadmin', 'admin', 'administrateur', 'password', 'motdepasse', 'mot de passe',
                                   'changeme', 'change-me', '12345678', '123456789', '1234567890', 'azerty123', 'azertyuiop',
                                   'qwerty123', 'password1', 'larka', 'larka123', 'gmao', 'gmao1234', 'bienvenue', 'welcome1'];

    /**
     * Message de sécurité au journal PHP, au plus une fois par heure (chaque requête
     * PHP repart de zéro : sans cela, le journal en recevrait un par appel).
     */
    public static function signaler(string $message): void
    {
        $f = dirname(__DIR__) . '/data/run/signal-' . substr(sha1($message), 0, 12);
        $t = @filemtime($f);
        if ($t !== false && time() - $t < 3600) return;
        @touch($f);
        error_log($message);
    }

    /** Environnement : « prod » sauf « dev » explicite (config ou variable GMAO_ENV). */
    public static function environnement(?string $configure): string
    {
        $env = getenv('GMAO_ENV');
        if (!is_string($env) || $env === '') $env = function_exists('env') ? (string)(env('GMAO_ENV', '') ?? '') : '';
        if ($env === '') $env = (string)($configure ?? '');
        $env = strtolower(trim($env));
        return in_array($env, ['dev', 'developpement', 'développement', 'development', 'local'], true) ? 'dev' : 'prod';
    }

    /** Le mode debug demandé est-il permis ? (jamais en production) */
    public static function debugAutorise(bool $demande, string $env): bool
    {
        if (!$demande) return false;
        if ($env !== 'dev') {
            self::signaler('Larka SECURITY: securite.debug_errors=true ignoré — interdit en production (serveur.env = "prod").');
            return false;
        }
        return true;
    }

    public static function cleFaible(string $cle): bool
    {
        return in_array($cle, self::CLES_CONNUES, true) || strlen($cle) < 16 || count(array_unique(str_split($cle))) < 6;
    }

    /**
     * Clé secrète effective. Une clé faible n'est jamais utilisée : une clé
     * aléatoire de 256 bits, propre à ce serveur, la remplace (créée au premier besoin).
     */
    public static function cleSecrete(?string $configuree, ?string $dossierSecurite = null): string
    {
        $c = (string)($configuree ?? '');
        if (!self::cleFaible($c)) return $c;
        $dossier = $dossierSecurite ?? dirname(__DIR__) . '/data/security';
        $fichier = $dossier . '/secret_key';
        $lue = is_file($fichier) ? trim((string)@file_get_contents($fichier)) : '';
        if (preg_match('/^[a-f0-9]{64}$/', $lue)) return $lue;
        $nouvelle = bin2hex(random_bytes(32));
        if (!is_dir($dossier)) @mkdir($dossier, 0700, true);
        $tmp = $fichier . '.' . bin2hex(random_bytes(4));
        if (@file_put_contents($tmp, $nouvelle . "\n", LOCK_EX) !== false) {
            @chmod($tmp, 0600);
            // Deux requêtes simultanées : la première écriture gagne, l'autre relit.
            if (!@link($tmp, $fichier)) {
                @unlink($tmp);
                $lue = trim((string)@file_get_contents($fichier));
                if (preg_match('/^[a-f0-9]{64}$/', $lue)) return $lue;
            } else {
                @unlink($tmp);
            }
            error_log('Larka SECURITY: securite.secret_key absente ou faible — clé aléatoire générée dans data/security/secret_key. '
                . 'Définissez GMAO_SECRET_KEY (.env) pour la fixer vous-même.');
            return $nouvelle;
        }
        // Dossier non inscriptible : clé aléatoire le temps de la requête (jamais la clé connue).
        error_log('Larka SECURITY: impossible d\'écrire data/security/secret_key — définissez GMAO_SECRET_KEY (.env).');
        static $volatile = null;
        return $volatile ??= bin2hex(random_bytes(32));
    }

    /** Raison du refus d'un mot de passe (défaut, trivial, égal à l'identifiant), ou null. */
    public static function motDePasseFaible(string $mdp, string $login = ''): ?string
    {
        if (strlen($mdp) < 8) return 'Le mot de passe doit contenir au moins 8 caractères.';
        $m = mb_strtolower(trim($mdp));
        if (in_array($m, self::MDP_INTERDITS, true)) return 'Ce mot de passe est un mot de passe par défaut ou trop courant : choisissez-en un autre.';
        if ($login !== '' && ($m === mb_strtolower($login) || $m === mb_strtolower(strtok($login, '@') ?: $login))) {
            return 'Le mot de passe ne peut pas être l\'identifiant.';
        }
        if (count(array_unique(mb_str_split($mdp))) < 4) return 'Mot de passe trop répétitif : choisissez-en un autre.';
        return null;
    }

    /**
     * Origines CORS retenues : explicites (schéma://hôte[:port]), sans joker ni chemin.
     * @return array{0: list<string>, 1: list<string>} [origines, écartées]
     */
    public static function originesCors(mixed $configurees): array
    {
        $ok = []; $ko = [];
        foreach ((array)$configurees as $o) {
            $o = rtrim(trim((string)$o), '/');
            if ($o === '') continue;
            if ($o === '*' || str_contains($o, '*') || !preg_match('#^(https?|capacitor|ionic)://[a-z0-9.\-]+(:\d{1,5})?$#i', $o)) { $ko[] = $o; continue; }
            $ok[strtolower($o)] = true;
        }
        if ($ko) self::signaler('Larka SECURITY: origines CORS écartées (joker ou format invalide) : ' . implode(', ', $ko));
        return [array_keys($ok), $ko];
    }

    /** Origines des WebViews de l'app mobile (synchronisation par jeton, sans cookie). */
    public const ORIGINES_MOBILE = ['https://localhost', 'http://localhost', 'capacitor://localhost', 'ionic://localhost'];

    /**
     * Diagnostic de production (écran de diagnostic, Super Admin) :
     * liste de ['niveau' => 'erreur'|'avertissement', 'message' => …].
     */
    public static function diagnostic(string $racine, array $etat): array
    {
        $out = [];
        $ajoute = static function (string $n, string $m) use (&$out) { $out[] = ['niveau' => $n, 'message' => $m]; };
        if (($etat['env'] ?? 'prod') !== 'prod') $ajoute('avertissement', 'serveur.env vaut « dev » : réservé au développement.');
        if (!empty($etat['debug_demande']) && ($etat['env'] ?? 'prod') === 'prod') $ajoute('avertissement', 'securite.debug_errors=true est ignoré en production : retirez-le.');
        if (!empty($etat['cle_generee'])) $ajoute('avertissement', 'Clé secrète générée automatiquement (data/security/secret_key) : sauvegardez-la avec la configuration, ou fixez GMAO_SECRET_KEY dans .env.');
        if (!empty($etat['cors_ecartees'])) $ajoute('avertissement', 'Origines CORS écartées (joker ou format invalide) : ' . implode(', ', (array)$etat['cors_ecartees']));
        if (PHP_OS_FAMILY !== 'Windows') {
            foreach (['.env' => 0077, 'config.key' => 0077, 'config.json' => 0007, 'data/security/secret_key' => 0077] as $f => $masque) {
                $p = $racine . '/' . $f;
                if (is_file($p) && ((fileperms($p) & 0777) & $masque)) {
                    $ajoute('erreur', "$f est lisible par d'autres comptes du serveur (droits " . substr(sprintf('%o', fileperms($p)), -3) . ') : chmod 600.');
                }
            }
            foreach (['data/backups', 'data/security'] as $d) {
                $p = $racine . '/' . $d;
                if (is_dir($p) && ((fileperms($p) & 0777) & 0007)) $ajoute('erreur', "$d est accessible à tous les comptes du serveur : chmod 750 (ou 700).");
            }
        }
        return $out;
    }
}

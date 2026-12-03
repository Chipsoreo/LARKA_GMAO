<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Règles de gestion des comptes — communes au web (routes/gestion.php) et à
 * l'application mobile (api/Synchro.php).
 *
 * Dans Larka, « Gestionnaire » EST le rôle administrateur ; « Admin » en est
 * l'ancien nom, conservé (require_role les traite à égalité). Les règles :
 *   - seuls ces deux rôles gèrent des comptes ;
 *   - le rôle donné doit être l'un des rôles connus (pas de rôle inventé) ;
 *   - personne ne change son propre rôle, ne désactive ni ne supprime son propre
 *     compte (pas de compte orphelin, pas d'auto-promotion par l'API) ;
 *   - le compte qu'utilise le SUPER ADMINISTRATEUR dans une organisation
 *     (créé par « Entrer dans l'organisation ») ne se modifie et ne se supprime
 *     qu'en session Super Admin : un gestionnaire ne peut pas lui fixer un mot de
 *     passe puis agir sous son nom (traces attribuées au Super Admin).
 * Les règles propres au mobile (empreintes de mots de passe, identifiants)
 * sont dans Synchro::gardeComptesMobile.
 */

declare(strict_types=1);

final class ComptesAcl
{
    public const ROLES = ['Admin', 'Gestionnaire', 'Technicien', 'Visionneur', 'Demandeur'];
    public const GERANTS = ['Admin', 'Gestionnaire'];

    private static function v(?array $l, string $col): mixed
    {
        if ($l === null) return null;
        return $l[$col] ?? $l[strtolower($col)] ?? null;
    }

    /** Ce compte est-il celui d'un Super Administrateur dans l'organisation ? */
    public static function compteSuperAdmin(?array $cible): bool
    {
        if ($cible === null || !class_exists('TenantResolver')) return false;
        $login = (string)(self::v($cible, 'Login') ?? '');
        if ($login === '') return false;
        try {
            if (!TenantResolver::isMultiTenant()) return false;   // « Entrer dans l'organisation » n'existe qu'en multi-tenant
            foreach (TenantResolver::getAllSuperAdmins() as $sa) {
                if (strcasecmp((string)($sa['login'] ?? ''), $login) === 0) return true;
                if (($sa['email'] ?? '') !== '' && strcasecmp((string)$sa['email'], $login) === 0) return true;
            }
        } catch (\Throwable $e) { /* registre injoignable : pas de protection supplémentaire */ }
        return false;
    }

    /**
     * Raison du refus d'une opération sur un compte, ou null si elle est permise.
     *
     * @param array  $acteur  compte qui agit (Id, Role)
     * @param ?array $cible   compte visé tel qu'il est en base (null : création)
     * @param ?array $nouveau valeurs demandées (Role, Actif ; null : suppression)
     * @param bool   $sessionSuperAdmin l'acteur agit-il en session Super Admin ?
     * @param ?bool  $cibleSuperAdmin   (tests) force la détection du compte Super Admin
     */
    public static function refus(array $acteur, ?array $cible, ?array $nouveau, bool $sessionSuperAdmin = false, ?bool $cibleSuperAdmin = null): ?string
    {
        $roleActeur = (string)(self::v($acteur, 'Role') ?? '');
        if (!in_array($roleActeur, self::GERANTS, true)) return 'Votre rôle ne permet pas de gérer les comptes.';
        $soi = $cible !== null && (int)(self::v($cible, 'Id') ?? 0) === (int)(self::v($acteur, 'Id') ?? -1);
        $roleCible = $cible !== null ? (string)(self::v($cible, 'Role') ?? '') : null;
        $cibleSA = $cible !== null && ($cibleSuperAdmin ?? self::compteSuperAdmin($cible));

        if ($cibleSA && !$sessionSuperAdmin && !$soi) {
            return 'Ce compte est celui du Super Administrateur dans l\'organisation : il ne se modifie que depuis la console Super Admin.';
        }
        if ($nouveau === null) {   // suppression
            if ($soi) return 'Impossible de supprimer son propre compte.';
            return null;
        }
        $roleNouveau = self::v($nouveau, 'Role');
        if ($roleNouveau !== null && $roleNouveau !== '' && !in_array((string)$roleNouveau, self::ROLES, true)) {
            return 'Rôle inconnu : ' . mb_substr((string)$roleNouveau, 0, 30) . '.';
        }
        if ($cible === null && ($roleNouveau === null || $roleNouveau === '')) return 'Le rôle du compte est obligatoire.';
        if ($soi && $roleNouveau !== null && $roleNouveau !== '' && (string)$roleNouveau !== $roleCible) {
            return 'Vous ne pouvez pas changer votre propre rôle.';
        }
        $actif = self::v($nouveau, 'Actif');
        if ($soi && $actif !== null && $actif !== '' && (int)$actif === 0) return 'Vous ne pouvez pas désactiver votre propre compte.';
        return null;
    }
}

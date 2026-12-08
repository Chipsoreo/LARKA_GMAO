<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
/**
 * Larka — Content-Security-Policy effective (API et page de l'application).
 *
 * Utilisé par api/config.php (réponses de l'API) et router.php (page servie
 * par le serveur PHP intégré). Sous nginx, la page reçoit la CSP écrite dans
 * deploy/nginx.conf.
 *
 * UNE CSP PERSONNALISÉE POUVAIT RENDRE L'INTERFACE INUTILISABLE, SANS RETOUR.
 * L'écran Configuration → Serveur enregistrait « default-src 'self' » dès que
 * son champ CSP était vide (le cas normal) : il suffisait d'y enregistrer
 * autre chose — activer les modules, par exemple. Tant que cette valeur ne
 * touchait que l'API, rien ne se voyait ; depuis que la page reçoit elle aussi
 * la CSP, elle bloquait tous les styles et gestionnaires « inline » dont
 * l'interface est faite : page sans mise en forme, boutons inopérants —
 * y compris ceux qui auraient permis de corriger le réglage.
 * Désormais, une CSP personnalisée qui interdirait les scripts ou les styles
 * inline (ou de même origine) est ignorée au profit de la CSP par défaut.
 */

final class LarkaCsp
{
    /**
     * CSP par défaut (3.0.3) — SANS 'unsafe-inline' POUR LES SCRIPTS.
     *
     *   - plus aucun élément <script> inline : les scripts d'index.html sont des
     *     fichiers (js/boot/) ;
     *   - plus aucun gestionnaire d'évènement inline (onclick="…") : les ~1 400 de
     *     l'interface sont devenus des attributs data-lk-… lus comme des données
     *     par js/boot/00-actions.js (grammaire fermée, jamais eval) ou des
     *     addEventListener. D'où script-src-attr 'none' : un attribut on…="…"
     *     injecté ne s'exécute plus ;
     *   - les pages HTML rendues par PHP (fenêtres OAuth, confirmation d'identité)
     *     ont leur propre CSP stricte à nonce (poserPagePhp()).
     * Reste style-src 'unsafe-inline' : l'interface est faite d'attributs style.
     * Un style injecté ne s'exécute pas ; il peut tout au plus altérer l'affichage.
     *
     * Navigateurs sans CSP de niveau 3 (Firefox < 108, Safari < 15.4) : ils
     * ignorent script-src-elem / script-src-attr et appliquent script-src
     * 'self' blob:, qui interdit lui aussi tout script inline — même protection,
     * même fonctionnement. child-src reprend worker-src pour ceux qui ne
     * connaissent pas worker-src (Safari < 15.5). frame-src : l'aperçu d'un PDF
     * avant envoi s'affiche dans un cadre blob:.
     */
    public const DEFAUT = "default-src 'self'; base-uri 'self'; form-action 'self'; img-src 'self' data: blob:; "
        . "script-src 'self' blob:; script-src-elem 'self' blob:; script-src-attr 'none'; "
        . "style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; child-src 'self' blob:; frame-src 'self' blob:; "
        . "connect-src 'self'; object-src 'none'; frame-ancestors 'self'";

    /** CSP à appliquer : la personnalisée si elle laisse l'interface fonctionner, sinon le défaut. */
    public static function effective(mixed $perso): string
    {
        if (!is_string($perso) || trim($perso) === '' || preg_match('/[\r\n]/', $perso)) return self::DEFAUT;
        if (self::raisonRefus($perso) !== null) return self::DEFAUT;
        // L'aperçu des documents s'affiche dans un cadre de même origine.
        $csp = (string)preg_replace("/frame-ancestors\\s+'none'/i", "frame-ancestors 'self'", trim($perso));
        if (stripos($csp, 'frame-ancestors') === false) $csp = rtrim($csp, '; ') . "; frame-ancestors 'self'";
        return $csp;
    }

    /** Nonce de la requête (une valeur par réponse, 144 bits). */
    public static function nonce(): string
    {
        static $n = null;
        return $n ??= rtrim(strtr(base64_encode(random_bytes(18)), '+/', '-_'), '=');
    }

    /**
     * CSP STRICTE des pages HTML rendues par PHP (fenêtres de connexion OAuth,
     * confirmation d'identité) : aucun script sans le nonce de la réponse, aucune
     * ressource extérieure, aucun formulaire, aucune incrustation. Leurs <script>
     * portent nonce="<?= LarkaCsp::nonce() ?>".
     */
    public static function poserPagePhp(): void
    {
        if (headers_sent()) return;
        // 'unsafe-inline' après le nonce : pour les seuls navigateurs CSP 1 (sans
        // nonce) ; tout navigateur qui connaît les nonces l'ignore alors.
        header("Content-Security-Policy: default-src 'none'; script-src 'nonce-" . self::nonce() . "' 'unsafe-inline'; "
            . "style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; "
            . "base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    }

    /**
     * Pourquoi cette CSP casserait l'interface (null si elle convient).
     * L'interface exige :
     *   - des scripts de même origine (éléments) : 'self' dans script-src-elem,
     *     à défaut script-src, à défaut default-src ;
     *   - des styles de même origine et inline (attributs style).
     * Elle n'a plus besoin d'aucun script inline (ni élément, ni attribut).
     */
    public static function raisonRefus(string $csp): ?string
    {
        $dir = [];
        foreach (explode(';', $csp) as $morceau) {
            $p = preg_split('/\s+/', trim($morceau));
            if (!$p || $p[0] === '') continue;
            $dir[strtolower($p[0])] ??= array_map('strtolower', array_slice($p, 1));
        }
        $sources = static function (array $noms) use ($dir): ?array {
            foreach ($noms as $n) if (isset($dir[$n])) return $dir[$n];
            return null;
        };
        $permetInline = static function (?array $s): bool {
            if ($s === null || in_array('*', $s, true)) return true;
            return in_array("'unsafe-inline'", $s, true) && !preg_grep("/^'(nonce-|sha(256|384|512)-)/", $s);
        };
        $permetSelf = static fn(?array $s): bool => $s === null || in_array('*', $s, true) || in_array("'self'", $s, true);

        if (!$permetSelf($sources(['script-src-elem', 'script-src', 'default-src']))) return "elle bloque les scripts de l'application";
        $styles = $sources(['style-src', 'default-src']);
        if (!$permetSelf($styles)) return "elle bloque les styles de l'application";
        if (!$permetInline($styles)) return "elle bloque les styles inline dont l'interface est faite";
        return null;
    }
}

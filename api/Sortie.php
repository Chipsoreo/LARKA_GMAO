<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Appels sortants des INTÉGRATIONS DU SERVEUR (Légifrance, fournisseur d'IA,
 * SMTP, facteurs carbone, lien de supervision) — garde-fou réseau commun.
 *
 * Ces adresses sont des réglages du serveur (Super Admin en multi-organisation),
 * pas des réglages d'organisation : elles ne passent pas par la liste blanche de
 * Larka Connect. Mais une adresse mal saisie — ou un réglage modifié par un
 * compte compromis — ne doit jamais atteindre :
 *   - les services de métadonnées d'hébergeur (identifiants de la machine) ;
 *   - le lien local, la multidiffusion, les plages réservées ;
 *   - la boucle locale ou le réseau privé, SAUF quand l'intégration l'exige
 *     (moteur d'IA local, serveur SMTP interne, pont de supervision).
 * L'adresse vérifiée est épinglée (CURLOPT_RESOLVE) : pas de seconde résolution
 * DNS, donc pas de rebinding ; aucune redirection n'est suivie par cURL.
 */

declare(strict_types=1);

require_once __DIR__ . '/connect/Reseau.php';

final class LarkaSortie
{
    /** Catégories jamais joignables par une intégration. */
    private const TOUJOURS_REFUSEES = ['metadonnees', 'lien_local', 'multidiffusion', 'reservee', 'non_specifiee', 'invalide'];

    /**
     * Vérifie un hôte (déjà extrait). @return array{0: ?string, 1: ?string} [ip retenue, raison du refus]
     * @param bool $interneAdmis boucle locale et réseau privé admis (moteur local, SMTP interne…)
     */
    public static function hote(string $hote, bool $interneAdmis): array
    {
        $h = strtolower(trim($hote, '[] '));
        if ($h === '') return [null, 'adresse vide'];
        if (!filter_var($h, FILTER_VALIDATE_IP) && !ConnectReseau::nomValide($h)) {
            return [null, "adresse « $hote » invalide (écriture d'adresse non canonique refusée)"];
        }
        $ips = ConnectReseau::resoudre($h);
        if (!$ips) return [null, "nom « $h » introuvable"];
        foreach ($ips as $ip) {
            $cat = ConnectReseau::categorie($ip);
            if (in_array($cat, self::TOUJOURS_REFUSEES, true)) {
                return [null, "adresse $ip refusée (" . ($cat === 'metadonnees' ? 'service de métadonnées d\'hébergeur' : str_replace('_', ' ', $cat)) . ')'];
            }
            if (!$interneAdmis && in_array($cat, ['boucle', 'privee'], true)) {
                return [null, "adresse $ip refusée : service public attendu, pas une adresse du réseau interne"];
            }
        }
        foreach ($ips as $ip) if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) return [$ip, null];
        return [$ips[0], null];
    }

    /**
     * Vérifie une URL http(s). @return array{0: ?array, 1: ?string}
     * [['hote','port','ip','schema'] | null, raison]
     */
    public static function url(string $url, bool $interneAdmis): array
    {
        $p = parse_url($url);
        $schema = strtolower((string)($p['scheme'] ?? ''));
        if (!in_array($schema, ['http', 'https'], true)) return [null, 'adresse invalide (http:// ou https:// attendu)'];
        if (isset($p['user']) || isset($p['pass'])) return [null, 'identifiants dans l\'adresse refusés'];
        $hote = strtolower(trim((string)($p['host'] ?? ''), '[]'));
        $port = (int)($p['port'] ?? ($schema === 'https' ? 443 : 80));
        [$ip, $refus] = self::hote($hote, $interneAdmis);
        if ($refus !== null) return [null, $refus];
        return [['hote' => $hote, 'port' => $port, 'ip' => $ip, 'schema' => $schema], null];
    }

    /** Applique l'adresse vérifiée à une poignée cURL (épinglage, pas de redirection, http(s) seulement). */
    public static function epingler($ch, array $cible): void
    {
        curl_setopt_array($ch, [
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
        ]);
        if (!filter_var($cible['hote'], FILTER_VALIDATE_IP)) {
            $ip = str_contains($cible['ip'], ':') ? '[' . $cible['ip'] . ']' : $cible['ip'];
            curl_setopt($ch, CURLOPT_RESOLVE, [$cible['hote'] . ':' . $cible['port'] . ':' . $ip]);
        }
    }
}

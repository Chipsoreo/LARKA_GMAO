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
 *  Larka Connect — politique réseau des connexions sortantes (anti-SSRF)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *  POURQUOI. Une connexion Larka Connect (REST, Modbus, MQTT, BACnet…) est
 *  ouverte PAR LE SERVEUR vers une adresse saisie par un gestionnaire.
 *
 *  LA RÈGLE (celle de la 3.0.2), ÉVALUÉE APRÈS RÉSOLUTION DNS, SUR CHAQUE
 *  ADRESSE RENVOYÉE :
 *    - le réseau du bâtiment (RFC 1918, 100.64/10, fc00::/7) et les adresses
 *      publiques restent joignables : c'est l'usage ;
 *    - boucle locale (127/8, ::1) : seulement si le serveur l'autorise
 *      (config.json connect.autoriser_boucle_locale, simulateurs) ;
 *    - jamais : adresse non spécifiée, lien local (169.254/16, fe80::/10),
 *      métadonnées cloud (AWS, GCP, Azure, Alibaba, Oracle), multidiffusion,
 *      plages réservées ou de documentation, Teredo.
 *
 *  Correctifs par rapport à la 3.0.2 (failles, sans changer l'usage) :
 *    - Modbus, MQTT et BACnet passent par la même règle que REST (ils n'en
 *      avaient aucune) ;
 *    - métadonnées hors du lien local refusées (100.100.100.200, 168.63.129.16,
 *      192.0.0.192, fd00:ec2::254…) ;
 *    - IPv6 qui portent une IPv4 (::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::/96,
 *      2002::/16) jugées sur l'IPv4 portée ;
 *    - écritures numériques non canoniques refusées (« 2130706433 », « 0x7f.1 ») ;
 *    - la connexion vise l'adresse vérifiée (pas de rebinding DNS) ;
 *    - la détection réseau ne balaie que le réseau interne.
 * ═══════════════════════════════════════════════════════════════════════════
 */

declare(strict_types=1);

final class ConnectReseau
{
    /** Catégories toujours refusées. */
    private const INTERDITES = ['non_specifiee', 'lien_local', 'metadonnees', 'multidiffusion', 'reservee'];

    /** [CIDR, catégorie] — la première plage qui contient l'adresse l'emporte (plus spécifiques d'abord). */
    private const PLAGES = [
        ['0.0.0.0/8', 'non_specifiee'],
        ['10.0.0.0/8', 'privee'],
        ['100.64.0.0/10', 'privee'],          // espace partagé (CGNAT), utilisé par des réseaux internes d'hébergeurs
        ['127.0.0.0/8', 'boucle'],
        ['169.254.0.0/16', 'lien_local'],     // dont 169.254.169.254 (métadonnées)
        ['172.16.0.0/12', 'privee'],
        ['192.0.0.0/24', 'reservee'],         // dont 192.0.0.192 (métadonnées Oracle)
        ['192.0.2.0/24', 'reservee'],
        ['192.88.99.0/24', 'reservee'],
        ['192.168.0.0/16', 'privee'],
        ['198.18.0.0/15', 'reservee'],
        ['198.51.100.0/24', 'reservee'],
        ['203.0.113.0/24', 'reservee'],
        ['224.0.0.0/4', 'multidiffusion'],
        ['240.0.0.0/4', 'reservee'],          // dont 255.255.255.255
        ['::/128', 'non_specifiee'],
        ['::1/128', 'boucle'],
        ['64:ff9b:1::/48', 'reservee'],
        ['100::/64', 'reservee'],
        ['2001::/32', 'reservee'],            // Teredo : l'IPv4 du client y est masquée
        ['2001:2::/48', 'reservee'],
        ['2001:10::/28', 'reservee'],
        ['2001:20::/28', 'reservee'],
        ['2001:db8::/32', 'reservee'],
        ['fc00::/7', 'privee'],
        ['fe80::/10', 'lien_local'],
        ['fec0::/10', 'privee'],
        ['ff00::/8', 'multidiffusion'],
    ];

    /** Services de métadonnées d'hébergeurs (certains hors du lien local) : toujours refusés. */
    private const METADONNEES = ['169.254.169.254', '169.254.169.123', '169.254.170.2', '169.254.169.250',
                                 '100.100.100.200', '168.63.129.16', '192.0.0.192', 'fd00:ec2::254', 'fd00:ec2::23'];

    /** Noms d'hôte refusés d'office (résolus vers des métadonnées ou la machine elle-même). */
    private const NOMS_INTERDITS = ['metadata', 'metadata.google.internal', 'metadata.goog', 'instance-data',
                                    'instance-data.ec2.internal', 'kubernetes.default', 'kubernetes.default.svc'];

    /** Tests : résolveur DNS (fn(string $hote): list<string>) et réglage connect.autoriser_boucle_locale. */
    public static ?\Closure $resolveur = null;
    public static ?bool $boucleServeur = null;

    /** Conservé pour les appelants : la règle ne dépend plus d'un registre. */
    public static function oublierCache(): void {}

    // ══ Classification ══════════════════════════════════════════════════════

    /**
     * Catégorie d'une adresse : publique, privee, boucle, lien_local, metadonnees,
     * multidiffusion, reservee, non_specifiee — ou invalide.
     */
    public static function categorie(string $ip): string
    {
        $ip = trim($ip, '[] ');
        $bin = @inet_pton($ip);
        if ($bin === false) return 'invalide';
        $canon = inet_ntop($bin);
        if (in_array($canon, self::METADONNEES, true)) return 'metadonnees';
        // IPv6 qui porte une IPv4 : jugée sur l'IPv4.
        if (strlen($bin) === 16 && ($v4 = self::ipv4Portee($bin)) !== null) {
            return self::categorie($v4);
        }
        foreach (self::PLAGES as [$cidr, $cat]) {
            if (self::dansPlage($bin, $cidr)) return $cat;
        }
        return 'publique';
    }

    /** IPv4 portée par une IPv6 (mappée, compatible, NAT64, 6to4, SIIT), ou null. */
    public static function ipv4Portee(string $bin): ?string
    {
        if (strlen($bin) !== 16) return null;
        $z10 = str_repeat("\0", 10);
        if (substr($bin, 0, 12) === $z10 . "\xff\xff") return inet_ntop(substr($bin, 12));                  // ::ffff:a.b.c.d
        if (substr($bin, 0, 12) === "\0\0\0\0\0\0\0\0\xff\xff\0\0") return inet_ntop(substr($bin, 12));     // ::ffff:0:a.b.c.d (SIIT)
        if (substr($bin, 0, 12) === str_repeat("\0", 12) && substr($bin, 12) !== "\0\0\0\0" && substr($bin, 12) !== "\0\0\0\1") {
            return inet_ntop(substr($bin, 12));                                                              // ::a.b.c.d (obsolète)
        }
        if (substr($bin, 0, 12) === "\x00\x64\xff\x9b" . str_repeat("\0", 8)) return inet_ntop(substr($bin, 12)); // 64:ff9b::/96 (NAT64)
        if (substr($bin, 0, 2) === "\x20\x02") return inet_ntop(substr($bin, 2, 4));                       // 2002::/16 (6to4)
        return null;
    }

    private static function masquer(string $bin, int $n): string
    {
        $out = '';
        for ($i = 0, $l = strlen($bin); $i < $l; $i++) {
            $bits = max(0, min(8, $n - $i * 8));
            $masque = $bits === 0 ? 0 : (0xFF << (8 - $bits)) & 0xFF;
            $out .= chr(ord($bin[$i]) & $masque);
        }
        return $out;
    }

    /** L'adresse binaire $bin est-elle dans $cidr (même famille) ? */
    public static function dansPlage(string $bin, string $cidr): bool
    {
        [$reseau, $n] = explode('/', $cidr, 2) + [1 => null];
        $r = @inet_pton($reseau);
        if ($r === false || strlen($r) !== strlen($bin)) return false;
        $n = $n === null ? strlen($r) * 8 : (int)$n;
        return self::masquer($bin, $n) === self::masquer($r, $n);
    }

    public static function nomValide(string $nom): bool
    {
        if ($nom === '' || strlen($nom) > 253) return false;
        if (!preg_match('/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?)*$/i', $nom)) return false;
        // Écritures numériques non canoniques (« 2130706433 », « 0x7f.1 », « 127.1 ») : refusées —
        // chaque bibliothèque les interprète à sa façon.
        $tld = strtolower((string)substr(strrchr('.' . $nom, '.'), 1));
        return !preg_match('/^(0x[0-9a-f]*|[0-9]+)$/i', $tld);
    }

    // ══ Décision ════════════════════════════════════════════════════════════

    private static function boucleServeur(): bool
    {
        if (self::$boucleServeur !== null) return self::$boucleServeur;
        return class_exists('Connect') && filter_var(Connect::reglage('autoriser_boucle_locale', false), FILTER_VALIDATE_BOOLEAN);
    }

    /**
     * Cette adresse (déjà résolue) est-elle joignable par une connexion ?
     * $org, $port et $hote sont conservés pour les appelants (règle identique pour tous).
     * @return ?string null si oui, sinon la raison du refus (à afficher).
     */
    public static function refusAdresse(string $ip, string $org = '', int $port = 0, ?string $hote = null): ?string
    {
        $cat = self::categorie($ip);
        switch ($cat) {
            case 'invalide':
                return "adresse « $ip » invalide";
            case 'metadonnees':
                return "adresse $ip refusée : service de métadonnées d'hébergeur";
            case 'non_specifiee':
            case 'lien_local':
            case 'multidiffusion':
            case 'reservee':
                return "adresse $ip refusée (" . str_replace('_', ' ', $cat) . ')';
            case 'boucle':
                if (!self::boucleServeur()) {
                    return "adresse $ip refusée : la boucle locale du serveur n'est pas un équipement du bâtiment "
                        . '(le Super Administrateur peut l\'autoriser : connect.autoriser_boucle_locale)';
                }
                return null;
            default:   // privee (réseau du bâtiment), publique
                return null;
        }
    }

    /** Adresses IPv4 et IPv6 d'un nom (tout ce qu'un client pourrait utiliser). */
    public static function resoudre(string $hote): array
    {
        $hote = strtolower(trim($hote, '[]'));
        if (filter_var($hote, FILTER_VALIDATE_IP)) return [$hote];
        if (self::$resolveur !== null) return array_values(array_unique((self::$resolveur)($hote)));
        $ips = @gethostbynamel($hote) ?: [];               // /etc/hosts compris
        foreach ([DNS_A => 'ip', DNS_AAAA => 'ipv6'] as $type => $champ) {
            $r = @dns_get_record($hote, $type);
            foreach (is_array($r) ? $r : [] as $x) if (!empty($x[$champ])) $ips[] = (string)$x[$champ];
        }
        return array_values(array_unique($ips));
    }

    /**
     * Vérifie un hôte et un port pour une organisation. TOUTES les adresses du
     * nom doivent être permises (un nom qui renvoie une adresse publique et une
     * adresse interne est refusé). Rend l'adresse retenue, à épingler pour la
     * connexion (pas de seconde résolution : pas de rebinding DNS).
     *
     * @return array{0: ?string, 1: ?string} [ip retenue, raison du refus]
     */
    public static function verifierHote(string $hote, int $port, string $org): array
    {
        $h = strtolower(trim($hote, '[] '));
        if ($h === '') return [null, 'adresse non renseignée'];
        if (!filter_var($h, FILTER_VALIDATE_IP)) {
            if (!self::nomValide($h)) return [null, "adresse « $hote » invalide (écriture d'adresse non canonique refusée)"];
            if ($h === 'localhost' || str_ends_with($h, '.localhost') || in_array($h, self::NOMS_INTERDITS, true)) {
                // localhost passe par la règle de la boucle locale (résolu ci-dessous) ; les autres jamais.
                if ($h !== 'localhost') return [null, "nom « $h » refusé (service interne d'hébergeur)"];
            }
        }
        if ($port < 0 || $port > 65535) return [null, 'port invalide'];
        $ips = self::resoudre($h);
        if (!$ips) return [null, "nom d'hôte « $h » introuvable"];
        $nom = filter_var($h, FILTER_VALIDATE_IP) ? null : $h;
        foreach ($ips as $ip) {
            if (($r = self::refusAdresse($ip, $org, $port, $nom)) !== null) return [null, $r];
        }
        // IPv4 de préférence (réseaux techniques), sinon la première.
        foreach ($ips as $ip) if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) return [$ip, null];
        return [$ips[0], null];
    }

    /**
     * Vérifie une URL http(s). @return array{0: ?array, 1: ?string}
     * [['hote','port','ip','schema'] | null, raison du refus]
     */
    public static function verifierUrl(string $url, string $org): array
    {
        $p = parse_url($url);
        $schema = strtolower((string)($p['scheme'] ?? ''));
        if (!in_array($schema, ['http', 'https'], true)) return [null, 'adresse invalide (http://… ou https://…)'];
        if (isset($p['user']) || isset($p['pass'])) return [null, 'identifiants dans l\'adresse refusés (utilisez l\'authentification de la connexion)'];
        $hote = strtolower(trim((string)($p['host'] ?? ''), '[]'));
        if ($hote === '') return [null, 'adresse invalide'];
        $port = (int)($p['port'] ?? ($schema === 'https' ? 443 : 80));
        [$ip, $refus] = self::verifierHote($hote, $port, $org);
        if ($refus !== null) return [null, $refus];
        return [['hote' => $hote, 'port' => $port, 'ip' => $ip, 'schema' => $schema], null];
    }

    /** La détection réseau est-elle permise pour cette adresse ? (réseau interne seulement) */
    public static function refusDetection(string $ip, string $org = ''): ?string
    {
        $cat = self::categorie($ip);
        if ($cat === 'boucle') return self::refusAdresse($ip, $org);
        if ($cat !== 'privee') return "$ip n'est pas une adresse du réseau interne";
        return null;
    }
}

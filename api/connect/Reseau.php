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
 *  ouverte PAR LE SERVEUR vers une adresse saisie par un gestionnaire. En
 *  4.0.0, seules la boucle locale et les adresses de lien local étaient
 *  refusées : les plages privées (10/8, 172.16/12, 192.168/16, fc00::/7)
 *  restaient joignables. Sur un hébergement multi-organisation, le
 *  gestionnaire d'un client pouvait donc interroger les services internes de
 *  l'hébergeur ou les équipements d'un autre client (franchissement du
 *  cloisonnement).
 *
 *  LA RÈGLE, ÉVALUÉE APRÈS RÉSOLUTION DNS, SUR CHAQUE ADRESSE RENVOYÉE :
 *    - jamais : adresse non spécifiée, lien local (169.254/16, fe80::/10),
 *      métadonnées cloud (AWS, GCP, Azure, Alibaba, Oracle), multidiffusion,
 *      plages réservées ou de documentation, Teredo ;
 *    - boucle locale (127/8, ::1) : seulement si le serveur l'autorise
 *      (config.json connect.autoriser_boucle_locale) ET, en multi-organisation,
 *      la politique de l'organisation aussi ;
 *    - adresses privées (RFC 1918, 100.64/10, fc00::/7, fec0::/10) : seulement
 *      si une entrée IP ou CIDR de la liste blanche DE L'ORGANISATION les
 *      couvre (un nom d'hôte n'ouvre jamais une adresse privée : un DNS
 *      malveillant ne peut pas faire pointer un nom autorisé vers le réseau
 *      interne — DNS rebinding) ;
 *    - adresses publiques : selon le mode — « public_et_liste_blanche »
 *      (défaut) les permet toutes, « liste_blanche » n'admet que les entrées.
 *
 *  Les adresses IPv6 qui portent une IPv4 (::ffff:a.b.c.d, ::a.b.c.d,
 *  64:ff9b::/96, 2002::/16) sont jugées sur l'IPv4 portée.
 *
 *  La politique est rangée dans le registre du Super Administrateur
 *  (sa_config, clé api_reseau_org_<clé>), hors de portée des gestionnaires
 *  d'organisation. Une organisation sans politique propre hérite de la
 *  politique par défaut (api_reseau_defaut).
 * ═══════════════════════════════════════════════════════════════════════════
 */

declare(strict_types=1);

final class ConnectReseau
{
    public const MODES = ['public_et_liste_blanche', 'liste_blanche'];
    public const MAX_ENTREES = 200;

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

    /** Services de métadonnées d'hébergeurs : refusés même si une liste blanche les couvrait. */
    private const METADONNEES = ['169.254.169.254', '169.254.169.123', '169.254.170.2', '169.254.169.250',
                                 '100.100.100.200', '168.63.129.16', '192.0.0.192', 'fd00:ec2::254', 'fd00:ec2::23'];

    /** Noms d'hôte refusés d'office (résolus vers des métadonnées ou la machine elle-même). */
    private const NOMS_INTERDITS = ['metadata', 'metadata.google.internal', 'metadata.goog', 'instance-data',
                                    'instance-data.ec2.internal', 'kubernetes.default', 'kubernetes.default.svc'];

    /** Tests : source de politique injectée (fn(string $org): ?array) et résolveur DNS (fn(string $hote): list<string>). */
    public static ?\Closure $sourcePolitique = null;
    public static ?\Closure $resolveur = null;
    /** Tests : réglage serveur connect.autoriser_boucle_locale et mode multi-organisation. */
    public static ?bool $boucleServeur = null;
    public static ?bool $multi = null;

    private static array $cache = [];
    /** D'où vient la politique appliquée : org (réglage propre), defaut (hérité), aucune, test. */
    private static array $sources = [];

    // ══ Politique ═══════════════════════════════════════════════════════════

    /** Politique par défaut d'une installation qui n'a rien réglé. */
    public static function politiqueVide(): array
    {
        return ['mode' => 'public_et_liste_blanche', 'entrees' => [], 'boucle_locale' => false, 'detection' => false];
    }

    /** Politique effective d'une organisation (la sienne, sinon celle par défaut). */
    public static function politique(string $org): array
    {
        if (isset(self::$cache[$org])) return self::$cache[$org];
        $p = null; $src = 'aucune';
        if (self::$sourcePolitique !== null) {
            $p = (self::$sourcePolitique)($org);
            $src = is_array($p) ? 'org' : 'aucune';
        } elseif (class_exists('TenantResolver')) {
            try {
                $p = TenantResolver::getApiConfig('reseau', 'org_' . $org);
                $src = 'org';
                if ($p === null) { $p = TenantResolver::getApiConfig('reseau', 'defaut'); $src = $p === null ? 'aucune' : 'defaut'; }
            } catch (\Throwable $e) {
                $p = null; $src = 'injoignable';   // registre injoignable : politique la plus fermée
            }
        }
        self::$sources[$org] = $src;
        return self::$cache[$org] = self::normaliser(is_array($p) ? $p : []);
    }

    public static function oublierCache(): void { self::$cache = []; self::$sources = []; }

    /**
     * Pourquoi une adresse privée n'est pas couverte : la raison exacte, pour que l'on
     * corrige le bon réglage (port oublié, réglage par défaut masqué par celui de
     * l'organisation, faute de frappe, mauvaise organisation).
     */
    private static function pourquoiRefusee(array $pol, string $org, string $ip, int $port, ?string $hote): string
    {
        $src = self::$sources[$org] ?? 'aucune';
        $qui = $org === 'default' ? 'de l\'installation' : "de l'organisation « $org »";
        $ou = ' (Super Admin → API & intégrations → Larka Connect' . ($org === 'default' ? '' : ", organisation « $org »") . ')';
        if ($src === 'injoignable') return 'le registre du Super Admin est injoignable : réglage réseau illisible, tout est fermé par prudence';
        // 1. Listée, mais pas pour ce port.
        $sansPort = $pol; $ports = [];
        foreach ($sansPort['entrees'] as &$e) { $e['ports'] = []; } unset($e);
        if ($port > 0 && self::entreeCouvre($sansPort, $ip, 0, $hote, false)) {
            foreach ($pol['entrees'] as $e) {
                $un = $pol; $un['entrees'] = [array_merge($e, ['ports' => []])];
                if (self::entreeCouvre($un, $ip, 0, $hote, false)) $ports = array_merge($ports, $e['ports']);
            }
            $ports = array_values(array_unique($ports)); sort($ports);
            return "$ip figure dans la liste blanche $qui, mais seulement pour le(s) port(s) " . implode(', ', $ports)
                 . " ; cette connexion utilise le port $port. Ajoutez-le à la ligne (ex. « $ip " . implode(',', array_merge($ports, [$port])) . ' »)' . $ou;
        }
        // 2. Réglage propre à l'organisation qui masque un réglage par défaut qui, lui, l'autorise.
        if ($src === 'org' && self::$sourcePolitique === null && class_exists('TenantResolver')) {
            try {
                $def = TenantResolver::getApiConfig('reseau', 'defaut');
                if (is_array($def) && self::entreeCouvre(self::normaliser($def), $ip, $port, $hote, false)) {
                    return "$ip:$port est autorisée dans le réglage PAR DÉFAUT, mais l'organisation « $org » a son propre réglage réseau, "
                         . 'qui remplace celui par défaut : ajoutez-y cette adresse, ou retirez ce réglage propre pour hériter du réglage par défaut'
                         . ' (Super Admin → API & intégrations → Larka Connect)';
                }
            } catch (\Throwable $e) { /* rien de plus à dire */ }
        }
        // 3. Faute de frappe probable : une entrée du même /24.
        $proches = [];
        $bin = @inet_pton($ip);
        if ($bin !== false && strlen($bin) === 4) {
            foreach ($pol['entrees'] as $e) {
                if ($e['type'] !== 'ip' && $e['type'] !== 'cidr') continue;
                $b2 = @inet_pton(explode('/', $e['cible'])[0]);
                if ($b2 !== false && strlen($b2) === 4 && substr($b2, 0, 3) === substr($bin, 0, 3)) $proches[] = $e['cible'];
            }
        }
        $n = count($pol['entrees']);
        $etat = match ($src) {
            'org' => "la liste blanche $qui (réglage propre, $n entrée(s))",
            'defaut' => "la liste blanche par défaut ($n entrée(s)), qu'hérite " . ($org === 'default' ? 'l\'installation' : "l'organisation « $org »"),
            default => "la liste blanche $qui : aucun réglage réseau n'est enregistré pour elle" . ($org === 'default' ? '' : ' (vérifiez que le réglage a été fait pour cette organisation-là)'),
        };
        return "$ip" . ($port ? ":$port" : '') . " ne figure pas dans $etat"
             . ($proches ? ' — entrée(s) proche(s) : ' . implode(', ', array_slice($proches, 0, 3)) . ' (faute de frappe ?)' : '') . $ou;
    }

    /**
     * Normalise une politique (venue du registre ou de l'écran). Les entrées
     * invalides sont écartées ; normaliserAvecErreurs() les signale.
     */
    public static function normaliser(array $p): array
    {
        return self::normaliserAvecErreurs($p)[0];
    }

    /** @return array{0: array, 1: list<string>} [politique, erreurs] */
    public static function normaliserAvecErreurs(array $p): array
    {
        $out = self::politiqueVide();
        $err = [];
        if (in_array($p['mode'] ?? null, self::MODES, true)) $out['mode'] = $p['mode'];
        $out['boucle_locale'] = filter_var($p['boucle_locale'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $out['detection'] = filter_var($p['detection'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $entrees = $p['entrees'] ?? [];
        if (is_string($entrees)) $entrees = preg_split('/\R/', $entrees) ?: [];
        $vues = [];
        foreach ((array)$entrees as $i => $e) {
            [$entree, $raison] = self::lireEntree($e);
            if ($entree === null) {
                if ($raison !== null) $err[] = 'Ligne ' . ((int)$i + 1) . ' : ' . $raison;
                continue;
            }
            $k = $entree['cible'] . '|' . implode(',', $entree['ports']);
            if (isset($vues[$k])) continue;
            $vues[$k] = true;
            $out['entrees'][] = $entree;
            if (count($out['entrees']) >= self::MAX_ENTREES) { $err[] = 'Plus de ' . self::MAX_ENTREES . ' entrées : la suite est ignorée.'; break; }
        }
        return [$out, $err];
    }

    /**
     * Une entrée de liste blanche : tableau {cible, ports, note} ou ligne de texte
     * « cible [ports] [# note] » (ex. « 10.0.12.0/24 80,443 # GTB bâtiment A »).
     * @return array{0: ?array, 1: ?string} [entrée normalisée | null, raison du refus | null (ligne vide)]
     */
    public static function lireEntree(mixed $e): array
    {
        $note = '';
        $ports = [];
        if (is_array($e)) {
            $cible = trim((string)($e['cible'] ?? ''));
            $note = trim((string)($e['note'] ?? ''));
            $ports = is_array($e['ports'] ?? null) ? $e['ports'] : preg_split('/[\s,;]+/', (string)($e['ports'] ?? ''), -1, PREG_SPLIT_NO_EMPTY);
        } else {
            $ligne = trim((string)$e);
            if ($ligne === '' || str_starts_with($ligne, '#')) return [null, null];
            if (($h = strpos($ligne, '#')) !== false) { $note = trim(substr($ligne, $h + 1)); $ligne = trim(substr($ligne, 0, $h)); }
            $morceaux = preg_split('/\s+/', $ligne, 2) ?: [];
            $cible = (string)($morceaux[0] ?? '');
            $ports = isset($morceaux[1]) ? (preg_split('/[\s,;]+/', $morceaux[1], -1, PREG_SPLIT_NO_EMPTY) ?: []) : [];
        }
        if ($cible === '') return [null, null];
        $cible = strtolower(trim($cible, '[]'));
        $p = [];
        foreach ($ports as $x) {
            $x = trim((string)$x);
            if ($x === '') continue;
            if (!ctype_digit($x) || (int)$x < 1 || (int)$x > 65535) return [null, "port « $x » invalide"];
            $p[(int)$x] = true;
        }
        $p = array_keys($p);
        sort($p);
        $note = mb_substr(preg_replace('/[\x00-\x1f\x7f]/u', ' ', $note), 0, 120);

        if (str_contains($cible, '/')) {
            [$reseau, $long] = explode('/', $cible, 2);
            $bin = @inet_pton($reseau);
            if ($bin === false || !ctype_digit($long)) return [null, "plage « $cible » invalide"];
            $max = strlen($bin) * 8;
            $n = (int)$long;
            if ($n > $max) return [null, "plage « $cible » invalide"];
            if ($n < ($max === 32 ? 8 : 16)) return [null, "plage « $cible » trop large (/" . ($max === 32 ? 8 : 16) . ' au plus)'];
            $cible = inet_ntop(self::masquer($bin, $n)) . '/' . $n;
            return [['cible' => $cible, 'type' => 'cidr', 'ports' => $p, 'note' => $note], null];
        }
        if (filter_var($cible, FILTER_VALIDATE_IP)) {
            return [['cible' => inet_ntop(inet_pton($cible)), 'type' => 'ip', 'ports' => $p, 'note' => $note], null];
        }
        $nom = str_starts_with($cible, '*.') ? substr($cible, 2) : $cible;
        if (!self::nomValide($nom)) return [null, "« $cible » n'est ni une adresse, ni une plage, ni un nom d'hôte"];
        if (in_array($nom, self::NOMS_INTERDITS, true) || $nom === 'localhost' || str_ends_with($nom, '.localhost')) {
            return [null, "« $cible » ne peut pas être autorisé"];
        }
        return [['cible' => $cible, 'type' => str_starts_with($cible, '*.') ? 'suffixe' : 'nom', 'ports' => $p, 'note' => $note], null];
    }

    /** Liste blanche en texte (une entrée par ligne), pour l'écran. */
    public static function versTexte(array $entrees): string
    {
        $l = [];
        foreach ($entrees as $e) {
            $l[] = $e['cible'] . ($e['ports'] ? ' ' . implode(',', $e['ports']) : '') . ($e['note'] !== '' ? '  # ' . $e['note'] : '');
        }
        return implode("\n", $l);
    }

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

    private static function multi(): bool
    {
        if (self::$multi !== null) return self::$multi;
        return class_exists('TenantResolver') && TenantResolver::isMultiTenant();
    }

    private static function boucleServeur(): bool
    {
        if (self::$boucleServeur !== null) return self::$boucleServeur;
        return class_exists('Connect') && filter_var(Connect::reglage('autoriser_boucle_locale', false), FILTER_VALIDATE_BOOLEAN);
    }

    /** Une entrée de la liste couvre-t-elle cette adresse (et ce port, ce nom) ? */
    private static function entreeCouvre(array $pol, string $ip, int $port, ?string $hote, bool $nomsAdmis): bool
    {
        $bin = @inet_pton(trim($ip, '[]'));
        if ($bin === false) return false;
        $v4 = strlen($bin) === 16 ? self::ipv4Portee($bin) : null;
        $hote = $hote !== null ? strtolower(trim($hote, '[]')) : null;
        foreach ($pol['entrees'] as $e) {
            if ($e['ports'] && $port > 0 && !in_array($port, $e['ports'], true)) continue;
            switch ($e['type']) {
                case 'ip':
                case 'cidr':
                    $c = $e['type'] === 'ip' ? $e['cible'] . '/' . (str_contains($e['cible'], ':') ? 128 : 32) : $e['cible'];
                    if (self::dansPlage($bin, $c) || ($v4 !== null && self::dansPlage((string)inet_pton($v4), $c))) return true;
                    break;
                case 'nom':
                    if ($nomsAdmis && $hote !== null && $hote === $e['cible']) return true;
                    break;
                case 'suffixe':
                    if ($nomsAdmis && $hote !== null && str_ends_with($hote, substr($e['cible'], 1))) return true;
                    break;
            }
        }
        return false;
    }

    /**
     * Cette adresse (déjà résolue) est-elle joignable pour l'organisation ?
     * @return ?string null si oui, sinon la raison du refus (à afficher).
     */
    public static function refusAdresse(string $ip, string $org, int $port = 0, ?string $hote = null): ?string
    {
        $cat = self::categorie($ip);
        $pol = self::politique($org);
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
                if (self::multi() && !$pol['boucle_locale']) {
                    return "adresse $ip refusée : la boucle locale n'est pas ouverte à cette organisation (Super Admin → API & intégrations)";
                }
                return null;
            case 'privee':
                if (self::entreeCouvre($pol, $ip, $port, $hote, false)) return null;
                return "adresse privée $ip" . ($port ? ":$port" : '') . ' refusée : ' . self::pourquoiRefusee($pol, $org, $ip, $port, $hote);
            default:   // publique
                if ($pol['mode'] === 'public_et_liste_blanche') return null;
                if (self::entreeCouvre($pol, $ip, $port, $hote, true)) return null;
                return "destination $ip" . ($port ? ":$port" : '') . ' refusée : hors de la liste blanche réseau de l\'organisation';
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

    /** La détection réseau est-elle permise pour cette adresse (organisation et liste blanche) ? */
    public static function refusDetection(string $ip, string $org): ?string
    {
        $pol = self::politique($org);
        if (!$pol['detection']) return 'la détection réseau n\'est pas ouverte à cette organisation (Super Admin → API & intégrations)';
        $cat = self::categorie($ip);
        if ($cat === 'boucle') return self::refusAdresse($ip, $org);
        if ($cat !== 'privee') return "$ip n'est pas une adresse du réseau interne";
        // Une détection balaie : elle ne vise que des plages explicitement listées (sans restriction de port).
        foreach ($pol['entrees'] as $e) {
            if (!in_array($e['type'], ['ip', 'cidr'], true) || $e['ports']) continue;
            $c = $e['type'] === 'ip' ? $e['cible'] . '/' . (str_contains($e['cible'], ':') ? 128 : 32) : $e['cible'];
            if (self::dansPlage((string)inet_pton($ip), $c)) return null;
        }
        return "$ip est hors des plages de la liste blanche de l'organisation";
    }
}

<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka Connect — pilote SNMP (v1, v2c et v3), en lecture seule.
 *
 * SNMPv3 (RFC 3414, 3826, 7860) : utilisateur, authentification HMAC (MD5, SHA,
 * SHA-256) et chiffrement (AES-128 ; DES si OpenSSL le fournit encore). C'est la
 * seule version où rien ne circule en clair : en v1/v2c la communauté passe en
 * clair sur le réseau. Découverte du moteur (engineID, boots, temps), clés
 * localisées, resynchronisation de l'horloge, et les rapports de l'agent
 * (utilisateur inconnu, mauvais mot de passe…) traduits en clair.
 *
 * Onduleurs, PDU, climatiseurs de salle, équipements réseau : presque tous se
 * relèvent en SNMP. Écrit en PHP pur (pas d'extension « snmp » à installer,
 * ni sur le serveur ni sur le PC releveur) : encodage BER, GET, GETNEXT.
 *
 * Les pièges du terrain gérés ici :
 *   - une communauté fausse ne reçoit AUCUNE réponse (pas d'erreur) : le test
 *     le dit en clair plutôt que « délai dépassé » ;
 *   - en v1, un seul OID absent fait échouer toute la requête (noSuchName) :
 *     il est écarté et la requête rejouée pour les autres ;
 *   - TimeTicks, Gauge, Counter64, nombres envoyés en texte (« 230.5 ») ;
 *   - modèles d'équipements (ConnectModeles) : UPS-MIB normalisée (RFC 1628,
 *     la plupart des onduleurs) et APC PowerNet, reconnus automatiquement.
 *
 * Jamais d'écriture (SET) : l'équipement est seulement lu.
 */

declare(strict_types=1);

require_once __DIR__ . '/../Modeles.php';

final class ConnectPiloteSnmp extends ConnectPiloteBase
{
    private const SYS_DESCR = '1.3.6.1.2.1.1.1.0';
    private const SYS_OBJECT_ID = '1.3.6.1.2.1.1.2.0';
    private const SYS_NAME = '1.3.6.1.2.1.1.5.0';
    /** OID par requête : au-delà, certaines cartes répondent « tooBig » ou rien. */
    private const LOT = 16;

    /** @var resource|null */
    private $flux = null;
    private int $requete = 0;

    /** SNMPv3 : moteur de l'agent (engineID, boots, temps et l'instant où on l'a lu). */
    private ?array $moteur = null;
    /** SNMPv3 : clés localisées pour ce moteur ['auth' => …, 'priv' => …]. */
    private ?array $cles = null;
    private int $sel = 0;
    private const ALGOS_AUTH = ['MD5' => ['md5', 12], 'SHA' => ['sha1', 12], 'SHA-256' => ['sha256', 24]];
    /** Rapports USM (usmStats…) : ce que l'agent reproche à la requête. */
    private const RAPPORTS = [
        '1.3.6.1.6.3.15.1.1.1.0' => "niveau de sécurité refusé par l'équipement (choisissez celui configuré pour cet utilisateur)",
        '1.3.6.1.6.3.15.1.1.2.0' => 'horloge SNMPv3 désynchronisée',
        '1.3.6.1.6.3.15.1.1.3.0' => "utilisateur SNMPv3 inconnu de l'équipement",
        '1.3.6.1.6.3.15.1.1.4.0' => 'moteur SNMPv3 inconnu',
        '1.3.6.1.6.3.15.1.1.5.0' => "mot de passe d'authentification incorrect (ou protocole d'authentification différent : MD5, SHA, SHA-256)",
        '1.3.6.1.6.3.15.1.1.6.0' => 'mot de passe de chiffrement incorrect (ou protocole de chiffrement différent : AES, DES)',
    ];

    public static function description(): array
    {
        return [
            'protocole' => 'snmp',
            'libelle' => 'SNMP (onduleurs, PDU, équipements réseau)',
            'resume' => 'Onduleurs (UPS-MIB, APC), PDU, climatisation de salle informatique : état, charge, autonomie, alarmes.',
            'collecte' => 'interrogation',
            'port_defaut' => 161,
            'intervalle_defaut' => 60,
            'hote' => ['libelle' => 'Adresse IP de l\'équipement', 'requis' => true],
            'identifiant' => null,
            'champs' => [
                ['cle' => 'version', 'libelle' => 'Version SNMP', 'type' => 'choix', 'defaut' => 'v2c',
                 'options' => [['v2c', 'v2c (la plus courante)'], ['v1', 'v1 (équipements anciens)'], ['v3', 'v3 (utilisateur et mots de passe, chiffré)']],
                 'aide' => 'v3 est la seule version où rien ne circule en clair : à préférer quand l\'équipement la propose.'],
                ['cle' => 'v3_utilisateur', 'libelle' => 'Utilisateur SNMPv3', 'type' => 'texte', 'si' => ['version', ['v3']],
                 'aide' => 'Créé sur l\'équipement, en lecture seule (ce n\'est pas le compte de sa page web).'],
                ['cle' => 'v3_securite', 'libelle' => 'Niveau de sécurité', 'type' => 'choix', 'defaut' => 'authPriv', 'si' => ['version', ['v3']],
                 'options' => [['authPriv', 'Authentifié et chiffré (recommandé)'], ['authNoPriv', 'Authentifié, non chiffré'], ['noAuthNoPriv', 'Ni authentifié ni chiffré']]],
                ['cle' => 'v3_auth', 'libelle' => 'Authentification', 'type' => 'choix', 'defaut' => 'SHA', 'si' => ['version', ['v3']],
                 'options' => [['SHA', 'SHA (SHA-1)'], ['SHA-256', 'SHA-256'], ['MD5', 'MD5 (ancien)']]],
                ['cle' => 'v3_priv', 'libelle' => 'Chiffrement', 'type' => 'choix', 'defaut' => 'AES', 'si' => ['version', ['v3']],
                 'options' => [['AES', 'AES-128'], ['DES', 'DES (ancien)']]],
                ['cle' => 'v3_contexte', 'libelle' => 'Contexte (facultatif)', 'type' => 'texte', 'si' => ['version', ['v3']],
                 'aide' => 'Presque toujours vide.'],
                ['cle' => 'modele', 'libelle' => 'Modèle d\'équipement', 'type' => 'choix', 'defaut' => 'auto',
                 'options' => ConnectModeles::options('snmp', true),
                 'aide' => '« Reconnaître » : Larka demande à l\'équipement qui il est et propose les bons points à la découverte.'],
                ['cle' => 'delai_secondes', 'libelle' => 'Délai de réponse (s)', 'type' => 'nombre', 'defaut' => 3],
            ],
            'secrets' => [
                ['cle' => 'communaute', 'libelle' => 'Communauté (lecture)', 'type' => 'secret', 'si' => ['version', ['v1', 'v2c']],
                 'aide' => 'Souvent « public » par défaut. Ce n\'est pas le mot de passe de la page web de l\'équipement.'],
                ['cle' => 'v3_mdp_auth', 'libelle' => 'Mot de passe d\'authentification (v3)', 'type' => 'secret', 'si' => ['version', ['v3']],
                 'aide' => '8 caractères au moins.'],
                ['cle' => 'v3_mdp_priv', 'libelle' => 'Mot de passe de chiffrement (v3)', 'type' => 'secret', 'si' => ['version', ['v3']],
                 'aide' => 'Souvent différent du précédent ; 8 caractères au moins.'],
            ],
            'adresse' => [
                ['cle' => 'oid', 'libelle' => 'OID', 'type' => 'texte', 'requis' => true,
                 'aide' => 'Ex. 1.3.6.1.2.1.33.1.2.4.0 (charge de la batterie d\'un onduleur).'],
                ['cle' => 'etats', 'libelle' => 'Libellés des valeurs (facultatif)', 'type' => 'texte',
                 'aide' => 'Ex. 3=Secteur;5=Sur batterie : la valeur reste un nombre (pour les règles), le libellé s\'affiche à côté.'],
            ],
            'ecriture' => false,
            'decouverte' => true,
            'aide_decouverte' => 'La découverte demande à l\'équipement qui il est (sysDescr) et lit les points du modèle reconnu. '
                               . 'Aucune réponse : communauté fausse, SNMP désactivé, ou port UDP 161 filtré.',
        ];
    }

    public function __construct(array $connexion)
    {
        parent::__construct($connexion);
        if ((float)$this->param('delai_secondes', 0) <= 0) $this->delaiReponse = 3.0;
    }

    public function fermer(): void
    {
        if ($this->flux) { @fclose($this->flux); $this->flux = null; }
    }

    // ══ Lecture ═════════════════════════════════════════════════════════════

    public function lire(array $points): array
    {
        $out = [];
        $oids = [];
        foreach ($points as $p) {
            $a = is_array($p['Adresse'] ?? null) ? $p['Adresse'] : [];
            $oid = self::oidNormal((string)($a['oid'] ?? ''));
            if ($oid === null) { $out[(int)$p['Id']] = self::enDefaut('OID invalide'); continue; }
            $oids[(int)$p['Id']] = $oid;
        }
        if (!$oids) return $out;
        [$vals, $err] = $this->get(array_values(array_unique($oids)));
        foreach ($oids as $id => $oid) {
            if ($err !== null) { $out[$id] = self::enDefaut($err); continue; }
            $v = $vals[$oid] ?? null;
            if ($v === null || isset($v['absent'])) { $out[$id] = self::enDefaut($v['absent'] ?? 'OID absent de l\'équipement'); continue; }
            $out[$id] = $this->versValeur($v, $points, $id);
        }
        return $out;
    }

    private function versValeur(array $v, array $points, int $id): array
    {
        $etats = '';
        foreach ($points as $p) if ((int)$p['Id'] === $id) { $etats = (string)(($p['Adresse'] ?? [])['etats'] ?? ''); break; }
        $n = is_int($v['valeur']) || is_float($v['valeur']) ? $v['valeur'] : self::nombre(is_string($v['valeur']) ? $v['valeur'] : null);
        $texte = null;
        if ($n === null) $texte = mb_substr((string)$v['valeur'], 0, 200);
        elseif ($etats !== '') $texte = self::libelleEtat($etats, $n);
        return self::valeurLue($n, $texte);
    }

    /** « 3=Secteur;5=Sur batterie » + 5 → « Sur batterie ». */
    public static function libelleEtat(string $etats, $n): ?string
    {
        return ConnectModeles::libelleEtat($etats, $n);
    }

    public function tester(array $points = []): array
    {
        $etapes = [];
        $hote = $this->hote();
        $port = $this->port(161);
        if (($e = $this->ouvrir()) !== null) return [$e];
        $t0 = microtime(true);
        [$vals, $err] = $this->get([self::SYS_DESCR, self::SYS_OBJECT_ID, self::SYS_NAME]);
        if ($err !== null) {
            $etapes[] = self::etape('protocole', false, $err, self::ms($t0),
                str_contains($err, 'aucune réponse') ? ['demande_it' => self::demandeIt($hote, $port, 'UDP')] : []);
            return $etapes;
        }
        // Rien de lisible, même pas l'identité : la lecture est refusée (droits, vue, niveau de sécurité).
        if ($vals && !array_filter($vals, fn($v) => !isset($v['absent']))) {
            $etapes[] = self::etape('protocole', true, "L'équipement répond en SNMP " . $this->version() . '.', self::ms($t0));
            $etapes[] = self::etape('droits', false, "Lecture refusée : " . (string)reset($vals)['absent']
                . ($this->version() === 'v3' ? " (en v3 : vérifiez le niveau de sécurité et la vue accordée à cet utilisateur)." : '.'));
            return $etapes;
        }
        $descr = trim((string)($vals[self::SYS_DESCR]['valeur'] ?? ''));
        $nom = trim((string)($vals[self::SYS_NAME]['valeur'] ?? ''));
        $modele = $this->choisirModele($vals);
        $etapes[] = self::etape('protocole', true, "L'équipement répond en SNMP " . $this->version() . ($nom !== '' ? " : « $nom »" : '')
            . ($descr !== '' ? ' — ' . mb_substr(preg_replace('/\s+/', ' ', $descr), 0, 120) : '') . '.', self::ms($t0));
        $etapes[] = self::etape('droits', true, $modele !== null
            ? 'Modèle reconnu : ' . ConnectModeles::modele($modele)['libelle'] . '. « Découvrir » propose ses points.'
            : 'Lecture accordée. Aucun modèle connu reconnu : saisissez les OID de la documentation, ou essayez « Découvrir ».');
        if ($points) {
            $res = $this->lire($points);
            $ok = count(array_filter($res, fn($x) => $x['valeur'] !== null || ($x['texte'] ?? null) !== null));
            $ko = count($res) - $ok;
            $det = [];
            foreach ($points as $p) {
                $x = $res[(int)$p['Id']] ?? null;
                if ($x && $x['valeur'] === null && ($x['texte'] ?? null) === null) $det[] = "« {$p['Nom']} » : " . ($x['erreur'] ?? 'illisible');
            }
            $etapes[] = self::etape('points', $ko === 0, "$ok point(s) lu(s)" . ($ko ? ", $ko en échec — " . implode(' ; ', array_slice($det, 0, 3)) : '.'));
        }
        return $etapes;
    }

    public function decouvrir(): array
    {
        [$vals, $err] = $this->get([self::SYS_DESCR, self::SYS_OBJECT_ID]);
        if ($err !== null) return [];
        $cle = $this->choisirModele($vals);
        if ($cle === null) return $this->decouvrirBrut();
        $props = ConnectModeles::points($cle);
        $pts = [];
        foreach ($props as $i => $p) $pts[] = ['Id' => $i + 1, 'Nom' => $p['nom'], 'Adresse' => $p['adresse']];
        $lu = $this->lire($pts);
        $out = [];
        foreach ($props as $i => $p) {
            $x = $lu[$i + 1] ?? null;
            if (!$x || ($x['valeur'] === null && ($x['texte'] ?? null) === null)) continue;     // pas fourni par cet équipement
            $p['valeur'] = $x['valeur'] !== null ? round($x['valeur'] * (float)$p['coefficient'], (int)$p['decimales'] + 1) : $x['texte'];
            if ($x['valeur'] !== null && ($x['texte'] ?? null) !== null) $p['valeur'] = $x['texte'] . ' (' . $x['valeur'] . ')';
            $out[] = $p;
        }
        return $out;
    }

    /**
     * Modèle choisi dans la connexion ; sinon (« auto ») le premier qui répond vraiment :
     * celui que l'identité désigne d'abord (sysObjectID, sysDescr), puis les autres —
     * une carte peut se dire « Socomec » et ne publier que la norme, ou l'inverse.
     */
    public function choisirModele(array $vals): ?string
    {
        $choix = (string)$this->param('modele', 'auto');
        if ($choix !== 'auto' && $choix !== '' && ConnectModeles::modele($choix)) return $choix;
        if ($choix === '') return null;
        $ident = trim((string)($vals[self::SYS_OBJECT_ID]['valeur'] ?? '')) . ' ' . trim((string)($vals[self::SYS_DESCR]['valeur'] ?? ''));
        $ordre = [];
        if (($r = ConnectModeles::reconnaitre($ident, 'snmp')) !== null) $ordre[] = $r;
        foreach (ConnectModeles::tous() as $k => $m) if ($m['protocole'] === 'snmp' && !in_array($k, $ordre, true)) $ordre[] = $k;
        $sondes = [];
        foreach ($ordre as $k) if (!empty(ConnectModeles::modele($k)['sonde'])) $sondes[$k] = ConnectModeles::modele($k)['sonde'];
        [$v] = $this->get(array_values($sondes));
        foreach ($sondes as $k => $oid) if (isset($v[$oid]) && !isset($v[$oid]['absent'])) return $k;
        return null;
    }

    /** Aucun modèle : les valeurs numériques des arbres d'onduleurs connus, à cocher soi-même. */
    private function decouvrirBrut(): array
    {
        $out = [];
        foreach (['1.3.6.1.2.1.33.1' => 'UPS-MIB', '1.3.6.1.4.1.4555.1.1' => 'Socomec', '1.3.6.1.4.1.318.1.1.1' => 'APC'] as $racine => $quoi) {
            [$arbre] = $this->parcourir($racine, 200);
            foreach ($arbre as $oid => $v) {
                if (!is_int($v['valeur'] ?? null) && !is_float($v['valeur'] ?? null)) continue;
                $out[] = ['nom' => "$quoi " . substr($oid, strlen($racine) + 1), 'code' => $oid, 'nature' => 'mesure', 'unite' => '',
                          'adresse' => ['oid' => $oid], 'valeur' => $v['valeur'], 'coche' => false, 'coefficient' => 1, 'decimales' => 2];
                if (count($out) >= 300) return $out;
            }
        }
        return $out;
    }

    private function version(): string
    {
        $v = (string)$this->param('version', 'v2c');
        return in_array($v, ['v1', 'v3'], true) ? $v : 'v2c';
    }

    // ══ Échanges ═══════════════════════════════════════════════════════════

    private function ouvrir(): ?array
    {
        if ($this->flux) return null;
        $hote = $this->hote();
        if ($hote === '' || !self::hoteValide($hote)) {
            return self::etape('reseau', false, $hote === '' ? "Adresse de l'équipement non renseignée." : "Adresse invalide : « $hote ».");
        }
        // Politique réseau de l'organisation (anti-SSRF), adresse épinglée.
        [$ip, $refus] = $this->destinationAutorisee($hote, $this->port(161));
        if ($refus !== null) return self::etape('reseau', false, 'Destination refusée : ' . $refus . '.');
        $errno = 0; $errstr = '';
        $f = @stream_socket_client('udp://' . (str_contains($ip, ':') ? "[$ip]" : $ip) . ':' . $this->port(161), $errno, $errstr, 2);
        if (!$f) return self::etape('reseau', false, "Impossible d'ouvrir une socket UDP vers $hote : $errstr");
        stream_set_blocking($f, false);
        $this->flux = $f;
        return null;
    }

    /**
     * GET de plusieurs OID (par lots). Rend [oid => ['type', 'valeur'] | ['absent' => raison], erreur globale|null].
     * @return array{0: array, 1: ?string}
     */
    public function get(array $oids): array
    {
        $out = [];
        foreach (array_chunk($oids, self::LOT) as $lot) {
            $reste = $lot;
            for ($tour = 0; $reste && $tour < self::LOT; $tour++) {
                [$rep, $err] = $this->echange(0xA0, $reste);
                if ($err !== null) return [$out, $err];
                if ($rep['erreur'] === 2 && $rep['index'] >= 1 && $rep['index'] <= count($reste)) {
                    // v1 : « noSuchName » pour un OID → écarté, requête rejouée pour les autres.
                    $out[$reste[$rep['index'] - 1]] = ['absent' => 'OID absent de l\'équipement'];
                    array_splice($reste, $rep['index'] - 1, 1);
                    continue;
                }
                if ($rep['erreur'] === 1 && count($reste) > 1) {
                    // tooBig : un par un.
                    foreach ($reste as $o) { [$u, $e] = $this->get([$o]); if ($e !== null) return [$out, $e]; $out += $u; }
                    $reste = [];
                    break;
                }
                if ($rep['erreur'] !== 0) {
                    foreach ($reste as $o) $out[$o] = ['absent' => 'erreur SNMP ' . self::nomErreur($rep['erreur'])];
                    break;
                }
                foreach ($rep['liaisons'] as [$o, $v]) $out[$o] = $v;
                foreach ($reste as $o) $out[$o] ??= ['absent' => 'OID absent de l\'équipement'];
                $reste = [];
            }
        }
        return [$out, null];
    }

    /** Parcours d'un sous-arbre (GETNEXT), borné. @return array{0: array, 1: ?string} [oid => valeur] */
    public function parcourir(string $racine, int $max = 300): array
    {
        $racine = self::oidNormal($racine) ?? '';
        if ($racine === '') return [[], 'OID invalide'];
        $out = []; $courant = $racine;
        while (count($out) < $max) {
            [$rep, $err] = $this->echange(0xA1, [$courant]);
            if ($err !== null) return [$out, $err];
            if ($rep['erreur'] !== 0 || !$rep['liaisons']) break;
            [$o, $v] = $rep['liaisons'][0];
            if (isset($v['absent']) || !str_starts_with($o . '.', $racine . '.') || $o === $courant) break;
            $out[$o] = $v;
            $courant = $o;
        }
        return [$out, null];
    }

    /** Une requête, sa réponse décodée : [['erreur', 'index', 'liaisons' => [[oid, valeur]]], erreur]. */
    private function echange(int $pdu, array $oids): array
    {
        if (($e = $this->ouvrir()) !== null) return [null, $e['message']];
        if ($this->version() === 'v3') return $this->echangeV3($pdu, $oids);
        $communaute = $this->secretVal('communaute');
        if ($communaute === '') $communaute = 'public';
        $derniere = "aucune réponse SNMP : communauté « lecture » incorrecte (l'équipement ignore alors la demande sans rien dire), "
                  . 'SNMP ' . $this->version() . ' désactivé sur l\'équipement, ou port UDP ' . $this->port(161) . ' filtré';
        for ($essai = 0; $essai < 2; $essai++) {
            $this->requete = ($this->requete + 1 + random_int(1, 1000)) & 0x7FFFFFFF;
            $vb = '';
            foreach ($oids as $o) $vb .= self::tlv(0x30, self::tlv(0x06, self::oidBer($o)) . "\x05\x00");
            $msg = self::tlv(0x30, self::entier($this->version() === 'v1' ? 0 : 1) . self::tlv(0x04, $communaute)
                 . self::tlv($pdu, self::entier($this->requete) . self::entier(0) . self::entier(0) . self::tlv(0x30, $vb)));
            @fwrite($this->flux, $msg);
            $echeance = microtime(true) + $this->delaiReponse;
            while (($reste = $echeance - microtime(true)) > 0) {
                $r = [$this->flux]; $w = null; $x = null;
                if (@stream_select($r, $w, $x, (int)floor($reste), (int)(($reste - floor($reste)) * 1e6)) < 1) break;
                $dg = @fread($this->flux, 65535);
                if ($dg === false || $dg === '') {
                    $derniere = 'aucun service SNMP sur ce port (port UDP fermé)';
                    usleep(20000);
                    continue;
                }
                $rep = self::decoderReponse($dg);
                if ($rep === null || $rep['id'] !== $this->requete) continue;        // trame étrangère ou ancienne
                return [$rep, null];
            }
        }
        return [null, $derniere];
    }

    /**
     * Trame GET toute faite (détection : une seule socket pour tout un réseau).
     * Identité de l'équipement : sysDescr, sysObjectID, sysName.
     */
    public static function trameIdentite(string $communaute, string $version, int $id): string
    {
        $vb = '';
        foreach ([self::SYS_DESCR, self::SYS_OBJECT_ID, self::SYS_NAME] as $o) $vb .= self::tlv(0x30, self::tlv(0x06, self::oidBer($o)) . "\x05\x00");
        return self::tlv(0x30, self::entier($version === 'v1' ? 0 : 1) . self::tlv(0x04, $communaute)
             . self::tlv(0xA0, self::entier($id & 0x7FFFFFFF) . self::entier(0) . self::entier(0) . self::tlv(0x30, $vb)));
    }

    /** Identité lue dans une réponse : ['descr', 'oid', 'nom'] (vides si absents). */
    public static function identiteLue(array $rep): array
    {
        $out = ['descr' => '', 'oid' => '', 'nom' => ''];
        foreach ($rep['liaisons'] ?? [] as [$oid, $v]) {
            $val = is_array($v) ? ($v['valeur'] ?? $v['texte'] ?? ($v[1] ?? '')) : $v;
            if (is_array($val)) $val = '';
            $val = trim((string)$val);
            if ($oid === self::SYS_DESCR) $out['descr'] = $val;
            elseif ($oid === self::SYS_OBJECT_ID) $out['oid'] = $val;
            elseif ($oid === self::SYS_NAME) $out['nom'] = $val;
        }
        return $out;
    }

    // ══ BER ═════════════════════════════════════════════════════════════════

    private static function longueur(int $n): string
    {
        if ($n < 0x80) return chr($n);
        $o = '';
        while ($n > 0) { $o = chr($n & 0xFF) . $o; $n >>= 8; }
        return chr(0x80 | strlen($o)) . $o;
    }

    public static function tlv(int $type, string $contenu): string
    {
        return chr($type) . self::longueur(strlen($contenu)) . $contenu;
    }

    private static function entier(int $v, int $type = 0x02): string
    {
        $o = '';
        do { $o = chr($v & 0xFF) . $o; $v >>= 8; } while ($v !== 0 && $v !== -1);
        if ($v === 0 && (ord($o[0]) & 0x80)) $o = "\x00" . $o;
        if ($v === -1 && !(ord($o[0]) & 0x80)) $o = "\xFF" . $o;
        return self::tlv($type, $o);
    }

    /** « .1.3.6.1.2.1.1.1.0 » → « 1.3.6.1.2.1.1.1.0 », ou null si ce n'est pas un OID. */
    public static function oidNormal(string $oid): ?string
    {
        $oid = trim($oid, " \t.");
        if (!preg_match('/^[0-2](\.\d{1,10}){1,127}$/', $oid)) return null;
        return $oid;
    }

    public static function oidBer(string $oid): string
    {
        $p = array_map('intval', explode('.', $oid));
        $o = chr(40 * $p[0] + ($p[1] ?? 0));
        for ($i = 2, $n = count($p); $i < $n; $i++) {
            $v = $p[$i]; $b = chr($v & 0x7F); $v >>= 7;
            while ($v > 0) { $b = chr(0x80 | ($v & 0x7F)) . $b; $v >>= 7; }
            $o .= $b;
        }
        return $o;
    }

    private static function oidTexte(string $b): string
    {
        if ($b === '') return '';
        $p = [intdiv(ord($b[0]), 40), ord($b[0]) % 40];
        if (ord($b[0]) >= 80) $p = [2, ord($b[0]) - 80];
        $v = 0;
        for ($i = 1, $n = strlen($b); $i < $n; $i++) {
            $c = ord($b[$i]);
            $v = ($v << 7) | ($c & 0x7F);
            if (!($c & 0x80)) { $p[] = $v; $v = 0; }
        }
        return implode('.', $p);
    }

    /** Un élément TLV à la position $pos : [type, contenu, position suivante] ou null. */
    private static function lireTlv(string $d, int $pos): ?array
    {
        if ($pos + 2 > strlen($d)) return null;
        $type = ord($d[$pos]); $l = ord($d[$pos + 1]); $pos += 2;
        if ($l & 0x80) {
            $nb = $l & 0x7F;
            if ($nb < 1 || $nb > 4 || $pos + $nb > strlen($d)) return null;
            $l = 0;
            for ($i = 0; $i < $nb; $i++) $l = ($l << 8) | ord($d[$pos + $i]);
            $pos += $nb;
        }
        if ($pos + $l > strlen($d)) return null;
        return [$type, substr($d, $pos, $l), $pos + $l];
    }

    private static function entierLu(string $c, bool $signe = true)
    {
        if ($c === '') return 0;
        $neg = $signe && (ord($c[0]) & 0x80);
        if (strlen($c) > 8 || (strlen($c) === 8 && !$neg && (ord($c[0]) & 0x80)) || (strlen($c) === 9 && $c[0] === "\x00")) {
            $f = 0.0;                                                   // Counter64 au-delà de PHP_INT_MAX
            foreach (str_split($c) as $o) $f = $f * 256 + ord($o);
            return $f;
        }
        $v = 0;
        foreach (str_split($c) as $o) $v = ($v << 8) | ord($o);
        if ($neg) $v -= (1 << (8 * strlen($c)));
        return $v;
    }

    /** Valeur d'une liaison : ['type', 'valeur'] ou ['absent' => raison]. */
    private static function valeur(int $type, string $c): array
    {
        switch ($type) {
            case 0x02: return ['type' => 'integer', 'valeur' => self::entierLu($c)];
            case 0x04:
                $ok = mb_check_encoding($c, 'UTF-8') && !preg_match('/[\x00-\x08\x0E-\x1F]/', $c);
                return ['type' => 'texte', 'valeur' => $ok ? rtrim($c, "\0") : bin2hex($c)];
            case 0x05: return ['absent' => 'valeur vide (NULL)'];
            case 0x06: return ['type' => 'oid', 'valeur' => self::oidTexte($c)];
            case 0x40: return ['type' => 'ip', 'valeur' => strlen($c) === 4 ? implode('.', array_map('ord', str_split($c))) : bin2hex($c)];
            case 0x41: case 0x42: case 0x46: return ['type' => 'compteur', 'valeur' => self::entierLu($c, false)];
            case 0x43: return ['type' => 'timeticks', 'valeur' => self::entierLu($c, false)];
            case 0x44:
                // Opaque net-snmp : flottant (9F 78 04 + 4 octets).
                if (strlen($c) >= 7 && substr($c, 0, 3) === "\x9F\x78\x04") return ['type' => 'float', 'valeur' => self::arrondiFloat32(unpack('G', substr($c, 3, 4))[1])];
                return ['type' => 'opaque', 'valeur' => bin2hex($c)];
            case 0x80: return ['absent' => 'OID absent de l\'équipement (noSuchObject)'];
            case 0x81: return ['absent' => 'OID absent de l\'équipement (noSuchInstance)'];
            case 0x82: return ['absent' => 'fin de l\'arbre SNMP (endOfMibView)'];
        }
        return ['absent' => sprintf('type SNMP 0x%02X non géré', $type)];
    }

    /** Réponse (GetResponse) → ['id', 'erreur', 'index', 'liaisons'] ou null si illisible. */
    public static function decoderReponse(string $d): ?array
    {
        $msg = self::lireTlv($d, 0);
        if (!$msg || $msg[0] !== 0x30) return null;
        $c = $msg[1];
        $ver = self::lireTlv($c, 0); if (!$ver || $ver[0] !== 0x02) return null;
        $com = self::lireTlv($c, $ver[2]); if (!$com || $com[0] !== 0x04) return null;
        $pdu = self::lireTlv($c, $com[2]); if (!$pdu || $pdu[0] !== 0xA2) return null;
        return self::lirePdu($pdu[1]);
    }

    /** Contenu d'une PDU (réponse ou rapport) → ['id', 'erreur', 'index', 'liaisons']. */
    private static function lirePdu(string $p): ?array
    {
        $id = self::lireTlv($p, 0); if (!$id) return null;
        $es = self::lireTlv($p, $id[2]); if (!$es) return null;
        $ei = self::lireTlv($p, $es[2]); if (!$ei) return null;
        $vbl = self::lireTlv($p, $ei[2]); if (!$vbl || $vbl[0] !== 0x30) return null;
        $liaisons = [];
        $pos = 0;
        while ($pos < strlen($vbl[1]) && count($liaisons) < 200) {
            $vb = self::lireTlv($vbl[1], $pos);
            if (!$vb || $vb[0] !== 0x30) break;
            $o = self::lireTlv($vb[1], 0);
            $v = $o ? self::lireTlv($vb[1], $o[2]) : null;
            if (!$o || !$v || $o[0] !== 0x06) break;
            $liaisons[] = [self::oidTexte($o[1]), self::valeur($v[0], $v[1])];
            $pos = $vb[2];
        }
        return ['id' => (int)self::entierLu($id[1]), 'erreur' => (int)self::entierLu($es[1]), 'index' => (int)self::entierLu($ei[1]), 'liaisons' => $liaisons];
    }

    // ══ SNMPv3 (USM) ═══════════════════════════════════════════════════════

    private function cfgV3(): array
    {
        $niv = (string)$this->param('v3_securite', 'authPriv');
        if (!in_array($niv, ['authPriv', 'authNoPriv', 'noAuthNoPriv'], true)) $niv = 'authPriv';
        $auth = (string)$this->param('v3_auth', 'SHA');
        return ['user' => trim((string)$this->param('v3_utilisateur', '')), 'niveau' => $niv,
                'auth' => isset(self::ALGOS_AUTH[$auth]) ? $auth : 'SHA', 'priv' => (string)$this->param('v3_priv', 'AES') === 'DES' ? 'DES' : 'AES',
                'contexte' => (string)$this->param('v3_contexte', ''),
                'mdpAuth' => $this->secretVal('v3_mdp_auth'), 'mdpPriv' => $this->secretVal('v3_mdp_priv')];
    }

    /** RFC 3414 A.2 : mot de passe → clé (1 Mo haché), puis localisée pour le moteur de l'agent. */
    public static function cleLocalisee(string $mdp, string $engineId, string $algo): string
    {
        $ku = hash($algo, substr(str_repeat($mdp, intdiv(1048576, max(1, strlen($mdp))) + 1), 0, 1048576), true);
        return hash($algo, $ku . $engineId . $ku, true);
    }

    /** Erreur de configuration v3 avant tout envoi, ou null. */
    private function erreurCfgV3(array $c): ?string
    {
        if ($c['user'] === '') return 'SNMPv3 : utilisateur non renseigné.';
        if ($c['niveau'] !== 'noAuthNoPriv' && strlen($c['mdpAuth']) < 8) return "SNMPv3 : mot de passe d'authentification manquant ou trop court (8 caractères au moins).";
        if ($c['niveau'] === 'authPriv' && strlen($c['mdpPriv']) < 8) return 'SNMPv3 : mot de passe de chiffrement manquant ou trop court (8 caractères au moins).';
        if ($c['niveau'] === 'authPriv' && $c['priv'] === 'DES' && !in_array('des-cbc', openssl_get_cipher_methods(), true)) {
            return "SNMPv3 : le chiffrement DES n'est plus fourni par OpenSSL sur ce serveur ; choisissez AES sur l'équipement.";
        }
        if (!function_exists('openssl_encrypt') && $c['niveau'] === 'authPriv') return "SNMPv3 : l'extension OpenSSL de PHP est nécessaire au chiffrement.";
        return null;
    }

    private function tempsMoteur(): int
    {
        return (int)$this->moteur['temps'] + (int)floor(microtime(true) - (float)$this->moteur['t0']);
    }

    /** Message v3 : [octets, msgID]. Sans moteur connu : message de découverte (non authentifié). */
    private function messageV3(int $pdu, array $oids, int $reqId, array $c, bool $decouverte): array
    {
        $msgId = random_int(1, 0x7FFFFFFF);
        $vb = '';
        foreach ($oids as $o) $vb .= self::tlv(0x30, self::tlv(0x06, self::oidBer($o)) . "\x05\x00");
        $pduBer = self::tlv($pdu, self::entier($reqId) . self::entier(0) . self::entier(0) . self::tlv(0x30, $vb));
        $eng = $decouverte ? '' : (string)$this->moteur['id'];
        $boots = $decouverte ? 0 : (int)$this->moteur['boots'];
        $temps = $decouverte ? 0 : $this->tempsMoteur();
        $auth = !$decouverte && $c['niveau'] !== 'noAuthNoPriv';
        $priv = !$decouverte && $c['niveau'] === 'authPriv';
        $scoped = self::tlv(0x30, self::tlv(0x04, $eng) . self::tlv(0x04, $decouverte ? '' : $c['contexte']) . $pduBer);
        $privParams = '';
        if ($priv) {
            [$chiffre, $privParams] = $this->chiffrer($scoped, $boots, $temps, $c);
            $donnees = self::tlv(0x04, $chiffre);
        } else {
            $donnees = $scoped;
        }
        $lgAuth = $auth ? self::ALGOS_AUTH[$c['auth']][1] : 0;
        $avant = self::tlv(0x04, $eng) . self::entier($boots) . self::entier($temps) . self::tlv(0x04, $decouverte ? '' : $c['user']);
        $usm = self::tlv(0x30, $avant . self::tlv(0x04, str_repeat("\0", $lgAuth)) . self::tlv(0x04, $privParams));
        $flags = $decouverte ? 0x04 : (0x04 | ($auth ? 0x01 : 0) | ($priv ? 0x02 : 0));
        $global = self::tlv(0x30, self::entier($msgId) . self::entier(65507) . self::tlv(0x04, chr($flags)) . self::entier(3));
        $corps = self::entier(3) . $global . self::tlv(0x04, $usm) . $donnees;
        $msg = self::tlv(0x30, $corps);
        if ($auth) {
            // Le condensé remplace les zéros réservés, calculé sur le message entier.
            $posUsm = strlen($msg) - strlen($corps) + strlen(self::entier(3) . $global) + (strlen(self::tlv(0x04, $usm)) - strlen($usm));
            $posAuth = $posUsm + (strlen($usm) - strlen($avant . self::tlv(0x04, str_repeat("\0", $lgAuth)) . self::tlv(0x04, $privParams))) + strlen($avant) + 2;
            $mac = substr(hash_hmac(self::ALGOS_AUTH[$c['auth']][0], $msg, $this->cles['auth'], true), 0, $lgAuth);
            $msg = substr_replace($msg, $mac, $posAuth, $lgAuth);
        }
        return [$msg, $msgId];
    }

    private function chiffrer(string $clair, int $boots, int $temps, array $c): array
    {
        $this->sel = ($this->sel ?: random_int(1, 0x3FFFFFFF)) + 1;
        if ($c['priv'] === 'DES') {
            $sel = pack('N', $boots) . pack('N', $this->sel);
            $iv = substr($this->cles['priv'], 8, 8) ^ $sel;
            $clair .= str_repeat("\0", (8 - strlen($clair) % 8) % 8);
            return [(string)openssl_encrypt($clair, 'des-cbc', substr($this->cles['priv'], 0, 8), OPENSSL_RAW_DATA | OPENSSL_ZERO_PADDING, $iv), $sel];
        }
        $sel = pack('N', random_int(0, 0x7FFFFFFF)) . pack('N', $this->sel);
        $iv = pack('N', $boots) . pack('N', $temps) . $sel;
        return [(string)openssl_encrypt($clair, 'aes-128-cfb', substr($this->cles['priv'], 0, 16), OPENSSL_RAW_DATA, $iv), $sel];
    }

    private function dechiffrer(string $chiffre, int $boots, int $temps, string $sel, array $c): ?string
    {
        if (strlen($sel) !== 8) return null;
        if ($c['priv'] === 'DES') {
            $r = openssl_decrypt($chiffre, 'des-cbc', substr($this->cles['priv'], 0, 8), OPENSSL_RAW_DATA | OPENSSL_ZERO_PADDING, substr($this->cles['priv'], 8, 8) ^ $sel);
        } else {
            $r = openssl_decrypt($chiffre, 'aes-128-cfb', substr($this->cles['priv'], 0, 16), OPENSSL_RAW_DATA, pack('N', $boots) . pack('N', $temps) . $sel);
        }
        return $r === false ? null : $r;
    }

    /**
     * Message v3 reçu → ['msgId', 'flags', 'engineId', 'boots', 'temps', 'authPos', 'authLg', 'privParams', 'donnees', 'chiffre'].
     * authPos : position absolue du condensé dans le message (pour le vérifier).
     */
    public static function lireV3(string $d): ?array
    {
        $msg = self::lireTlv($d, 0);
        if (!$msg || $msg[0] !== 0x30) return null;
        $debut = strlen($d) - strlen($msg[1]) - (strlen($d) - $msg[2]);   // en-tête de la SEQUENCE
        $c = $msg[1];
        $ver = self::lireTlv($c, 0); if (!$ver || $ver[0] !== 0x02 || (int)self::entierLu($ver[1]) !== 3) return null;
        $glob = self::lireTlv($c, $ver[2]); if (!$glob || $glob[0] !== 0x30) return null;
        $g = $glob[1];
        $mid = self::lireTlv($g, 0); $max = $mid ? self::lireTlv($g, $mid[2]) : null; $fl = $max ? self::lireTlv($g, $max[2]) : null;
        if (!$fl) return null;
        $sec = self::lireTlv($c, $glob[2]); if (!$sec || $sec[0] !== 0x04) return null;
        $posSec = $debut + $sec[2] - strlen($sec[1]);
        $usm = self::lireTlv($sec[1], 0); if (!$usm || $usm[0] !== 0x30) return null;
        $posUsm = $posSec + $usm[2] - strlen($usm[1]);
        $u = $usm[1];
        $eng = self::lireTlv($u, 0); $bo = $eng ? self::lireTlv($u, $eng[2]) : null; $ti = $bo ? self::lireTlv($u, $bo[2]) : null;
        $us = $ti ? self::lireTlv($u, $ti[2]) : null; $au = $us ? self::lireTlv($u, $us[2]) : null; $pr = $au ? self::lireTlv($u, $au[2]) : null;
        if (!$pr) return null;
        $don = self::lireTlv($c, $sec[2]); if (!$don) return null;
        return ['msgId' => (int)self::entierLu($mid[1]), 'flags' => ord($fl[1][0] ?? "\0"), 'engineId' => $eng[1],
                'boots' => (int)self::entierLu($bo[1], false), 'temps' => (int)self::entierLu($ti[1], false), 'user' => $us[1],
                'authPos' => $posUsm + $au[2] - strlen($au[1]), 'authLg' => strlen($au[1]), 'privParams' => $pr[1],
                // En clair : la ScopedPDU entière (SEQUENCE) ; chiffrée : les octets à déchiffrer.
                'donnees' => $don[0] === 0x04 ? $don[1] : self::tlv($don[0], $don[1]), 'chiffre' => $don[0] === 0x04];
    }

    /** ScopedPDU → [type de PDU, PDU lue]. */
    private static function lireScoped(string $s): ?array
    {
        $sq = self::lireTlv($s, 0); if (!$sq || $sq[0] !== 0x30) return null;
        $ce = self::lireTlv($sq[1], 0); $cn = $ce ? self::lireTlv($sq[1], $ce[2]) : null; $pdu = $cn ? self::lireTlv($sq[1], $cn[2]) : null;
        if (!$pdu || !in_array($pdu[0], [0xA2, 0xA8], true)) return null;
        $p = self::lirePdu($pdu[1]);
        return $p === null ? null : [$pdu[0], $p];
    }

    /** Trame de découverte v3 (détection : l'agent répond par un rapport, sans identifiants). */
    public static function trameDecouverteV3(int $id): string
    {
        $pdu = self::tlv(0xA0, self::entier($id & 0x7FFFFFFF) . self::entier(0) . self::entier(0) . self::tlv(0x30, ''));
        $usm = self::tlv(0x30, self::tlv(0x04, '') . self::entier(0) . self::entier(0) . self::tlv(0x04, '') . self::tlv(0x04, '') . self::tlv(0x04, ''));
        $global = self::tlv(0x30, self::entier($id & 0x7FFFFFFF) . self::entier(65507) . self::tlv(0x04, "\x04") . self::entier(3));
        return self::tlv(0x30, self::entier(3) . $global . self::tlv(0x04, $usm) . self::tlv(0x30, self::tlv(0x04, '') . self::tlv(0x04, '') . $pdu));
    }

    /** Envoie un message v3 et attend la réponse au même msgID : [message lu, octets bruts] ou [null, null]. */
    private function allerRetourV3(string $msg, int $msgId): array
    {
        @fwrite($this->flux, $msg);
        $echeance = microtime(true) + $this->delaiReponse;
        while (($reste = $echeance - microtime(true)) > 0) {
            $r = [$this->flux]; $w = null; $x = null;
            if (@stream_select($r, $w, $x, (int)floor($reste), (int)(($reste - floor($reste)) * 1e6)) < 1) break;
            $dg = @fread($this->flux, 65535);
            if ($dg === false || $dg === '') { usleep(20000); continue; }
            $m = self::lireV3($dg);
            if ($m !== null && $m['msgId'] === $msgId) return [$m, $dg];
        }
        return [null, null];
    }

    private function echangeV3(int $pdu, array $oids): array
    {
        $c = $this->cfgV3();
        if (($e = $this->erreurCfgV3($c)) !== null) return [null, $e];
        $silence = "aucune réponse SNMPv3 : SNMPv3 désactivé sur l'équipement, ou port UDP " . $this->port(161) . ' filtré';
        for ($essai = 0; $essai < 3; $essai++) {
            if ($this->moteur === null) {
                // Découverte : l'agent répond par un rapport qui donne son engineID, ses boots et son temps.
                [$m] = $this->allerRetourV3(...$this->messageV3(0xA0, [], 0, $c, true));
                if ($m === null || $m['engineId'] === '') return [null, $silence];
                $this->moteur = ['id' => $m['engineId'], 'boots' => $m['boots'], 'temps' => $m['temps'], 't0' => microtime(true)];
                $algo = self::ALGOS_AUTH[$c['auth']][0];
                $this->cles = ['auth' => $c['niveau'] !== 'noAuthNoPriv' ? self::cleLocalisee($c['mdpAuth'], $m['engineId'], $algo) : '',
                               'priv' => $c['niveau'] === 'authPriv' ? self::cleLocalisee($c['mdpPriv'], $m['engineId'], $algo) : ''];
            }
            $this->requete = ($this->requete + 1 + random_int(1, 1000)) & 0x7FFFFFFF;
            [$m, $brut] = $this->allerRetourV3(...$this->messageV3($pdu, $oids, $this->requete, $c, false));
            // L'équipement a répondu à la découverte, plus à la requête : il l'a jetée sans rien dire,
            // ce qu'il fait surtout quand il ne peut pas la déchiffrer.
            if ($m === null) return [null, $c['niveau'] === 'authPriv'
                ? "SNMPv3 : l'équipement répond à la découverte mais ignore la requête — mot de passe ou protocole de chiffrement (AES, DES) différent, le plus souvent"
                : "SNMPv3 : l'équipement répond à la découverte mais ignore la requête (utilisateur, mot de passe ou niveau de sécurité à vérifier)"];
            // Réponse authentifiée : le condensé doit être juste (sinon on l'ignore comme une trame étrangère).
            if (($m['flags'] & 0x01) && $c['niveau'] !== 'noAuthNoPriv') {
                [$algo, $lg] = self::ALGOS_AUTH[$c['auth']];
                $zero = substr_replace($brut, str_repeat("\0", $m['authLg']), $m['authPos'], $m['authLg']);
                if ($m['authLg'] !== $lg || !hash_equals(substr(hash_hmac($algo, $zero, $this->cles['auth'], true), 0, $lg), substr($brut, $m['authPos'], $lg))) {
                    return [null, "SNMPv3 : réponse dont l'authentification ne se vérifie pas (mot de passe ou protocole d'authentification différent)"];
                }
            }
            // L'agent fait foi pour son horloge.
            if ($m['engineId'] !== '' && $m['boots'] > 0) $this->moteur = ['id' => $m['engineId'], 'boots' => $m['boots'], 'temps' => $m['temps'], 't0' => microtime(true)];
            $scoped = $m['donnees'];
            if ($m['chiffre']) {
                $scoped = $this->dechiffrer($m['donnees'], $m['boots'], $m['temps'], $m['privParams'], $c);
                if ($scoped === null) return [null, 'SNMPv3 : réponse indéchiffrable (mot de passe ou protocole de chiffrement différent)'];
            }
            $lu = self::lireScoped($scoped);
            if ($lu === null) return [null, 'SNMPv3 : réponse illisible (mot de passe ou protocole de chiffrement différent ?)'];
            [$type, $rep] = $lu;
            if ($type === 0xA8) {
                $oid = $rep['liaisons'][0][0] ?? '';
                if ($oid === '1.3.6.1.6.3.15.1.1.2.0') continue;                       // horloge : resynchronisée, on recommence
                if ($oid === '1.3.6.1.6.3.15.1.1.4.0') { $this->moteur = null; continue; }   // moteur changé : redécouverte
                return [null, 'SNMPv3 : ' . (self::RAPPORTS[$oid] ?? "requête refusée par l'équipement (rapport $oid)")];
            }
            if ($rep['id'] !== $this->requete) continue;
            return [$rep, null];
        }
        return [null, "SNMPv3 : l'équipement refuse de se synchroniser (horloge ou moteur instable)"];
    }

    private static function nomErreur(int $e): string
    {
        return [1 => 'tooBig', 2 => 'noSuchName', 3 => 'badValue', 4 => 'readOnly', 5 => 'genErr', 6 => 'noAccess',
                16 => 'authorizationError : droits ou niveau de sécurité insuffisants pour cet utilisateur'][$e] ?? (string)$e;
    }
}

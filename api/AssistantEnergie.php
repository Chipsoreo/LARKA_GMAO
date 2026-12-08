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
 * Larka — Assistant : le module Énergie (compteurs, relevés, factures)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * L'assistant ne connaissait de l'énergie que la supervision (Larka Connect) :
 * « dernier relevé électrique » devenait une recherche de fiches (« prise
 * électrique hors service »). Il répond désormais sur les relevés et les
 * factures saisis dans le module Énergie :
 *
 *   « dernier relevé électrique »                          → dernier
 *   « index du compteur d'eau de la mairie »               → dernier
 *   « dernière facture de gaz du gymnase »                 → dernier (factures)
 *   « conso d'électricité en septembre », « … en 2025 »    → conso (+ même période un an plus tôt)
 *   « combien a coûté le gaz l'an dernier ? »              → cout
 *   « prix moyen du kWh », « tarif de l'eau »              → prix
 *   « quel bâtiment consomme le plus d'électricité ? »     → classement
 *   « émissions de CO2 du chauffage cette année »          → carbone
 *   « compteurs sans relevé depuis 2 mois »                → retard
 *   « combien de compteurs d'eau ? »                       → compteurs
 *   « et pour le gaz ? », « et en août ? »                 (suites : AssistantComprehension)
 *
 * Même principe que le reste du moteur : la question est comprise sans modèle
 * (même question → même réponse), les chiffres sont lus dans la base, la phrase
 * est un gabarit. Une consommation se lit sur les FACTURES d'un compteur quand
 * il en a sur la période, sinon sur ses RELEVÉS — jamais les deux additionnés
 * (l'écran Énergie les tient aussi séparés). Mêmes droits que l'écran Énergie.
 * ═══════════════════════════════════════════════════════════════════════════
 */

declare(strict_types=1);

require_once __DIR__ . '/AssistantLangue.php';
require_once __DIR__ . '/AssistantSupervision.php';

final class AssistantEnergie
{
    /** Rôles qui lisent le module Énergie (require_lecture de api/routes/energie.php). */
    public const ROLES = ['Admin', 'Gestionnaire', 'Visionneur', 'Technicien'];

    /** Type de compteur → [libellé, motif dans la question préparée (sans accents)]. */
    private const TYPES = [
        'Electricite' => ['électricité', '/\b(?:electricite|electrique\w*|elec|edf|enedis|linky)\b/'],
        'Gaz'         => ['gaz', '/\b(?:gaz|grdf|gazpar)\b/'],
        'Eau'         => ['eau', '/\b(?:eau|eaux|m3|metres? cubes?)\b/'],
        'Chauffage'   => ['chauffage', '/\b(?:chauffage|chaleur|calories|reseau de chaleur)\b/'],
    ];
    /** Énergie citée comme un NOM (« l'électricité », « le gaz ») : un adjectif (« prise électrique ») ne suffit pas pour un coût. */
    private const ENERGIE_NOM = '/\b(?:electricite|elec|edf|enedis|gaz|grdf|eau|chauffage|chaleur|energ\w*|fluides?)\b/';
    private const MOIS_COURTS = [1 => 'janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
    private const NOMS_MOIS = [1 => 'janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
    private const SYNONYMES_SITE = [
        'mairie' => 'hotel ville', 'ecole' => 'scolaire maternelle elementaire', 'ecoles' => 'scolaire maternelle elementaire',
        'piscine' => 'aquatique nautique', 'gymnase' => 'sportif sports gymnase', 'creche' => 'petite enfance creche',
        'police' => 'police', 'ctm' => 'centre technique municipal', 'bibliotheque' => 'mediatheque', 'eclairage' => 'eclairage public',
    ];
    /** Mots trop communs pour désigner un site ou un compteur. */
    private const MOTS_VIDES = ['electricite', 'electrique', 'compteur', 'compteurs', 'batiment', 'groupe', 'centre', 'maison', 'salle',
                                'site', 'chauffage', 'general', 'principal', 'releve', 'releves', 'facture', 'factures', 'des', 'les'];

    // ════════════════════════════════════════════════════════════════════════
    //  Compréhension
    // ════════════════════════════════════════════════════════════════════════

    /** La question porte-t-elle sur le module Énergie ? Renvoie ce qu'elle demande, ou null. */
    public static function detecter(string $t0): ?string
    {
        $t = ' ' . $t0 . ' ';
        $has = static fn(string $re): bool => (bool)preg_match($re, $t);
        $energie  = self::energieCitee($t) !== null || $has('/\benerg\w*\b/');
        $nom      = $has(self::ENERGIE_NOM);
        $releve   = $has('/\b(?:releves?|relevees?|relever|index|indexes)\b/');
        $compteur = $has('/\b(?:compteurs?|pdl|pce|sous compteurs?)\b/');
        $facture  = $has('/\bfactur\w*\b/');
        $conso    = $has('/\b(?:consomm\w*|conso|consos|kwh|mwh|m3|metres? cubes?)\b/')
                 || $has('/\bcombien (?:d |de |du )(?:electricite|gaz|eau|chauffage|energie)\b/');
        $cout     = $has('/\b(?:cout\w*|coute\w*|montants?|depens\w*|budget\w*|euros?|prix|tarifs?|paye\w*|cher\w*)\b/');
        $carbone  = $has('/\b(?:carbone|emissions?|ges|co2e?|kgco2|teqco2|empreinte)\b/') && ($energie || $conso || $has('/\b(?:carbone|emissions?)\b/'));
        $mesure = $releve || $compteur || $conso || $carbone || ($facture && $energie) || ($cout && $nom);
        if (!$mesure) return null;
        // Une autre grandeur que l'énergie (« dernière température relevée à la CTA ») : la supervision.
        if (!$conso && !$cout && $has('/\b(?:temperature|humidite|hygrometrie|pression|debit|consigne|vitesse|degres?|ppm|lux|frequence|tension|intensite)\b/')) return null;
        // Une fiche de la GMAO, ou un incident : « interventions sur le compteur », « coût de la fuite d'eau ».
        if ($has('/\b(?:interventions?|demandes?|contrats?|devis|documents?|archives?|stocks?|articles?|biens?|plans?|bons? de commande)\b/')) return null;
        if ($has('/\b(?:fuite\w*|panne\w*|repar\w*|remplac\w*|degats?|inond\w*|coupure\w*)\b/') && !$releve && !$conso) return null;
        // Un compteur à localiser (« où est le compteur d'eau ? ») : la recherche de fiches s'en charge.
        if ($compteur && !$releve && !$conso && !$cout && !$facture && $has('/^ (?:et )?ou\b|\bou (?:est|sont|se trouve\w*)\b/')) return null;
        if ($has('/\b(?:sans releves?|pas (?:de|eu de|ete) releve\w*|non releve\w*|jamais releve\w*|pas releve\w*|releves? (?:en )?retard|retard (?:de |des )?releves?|oubli\w*|a relever)\b/')) return 'retard';
        if ($carbone) return 'carbone';
        if ($has('/\b(?:le plus|le moins|la plus|la moins|classement|top|palmares|plus gros\w*|plus gourmand\w*|energivore\w*|qui consomme)\b/')) return 'classement';
        if ($has('/\b(?:prix|cout|tarif)s? (?:moyens? )?(?:du |de l |d un |au |par )?(?:kwh|mwh|m3|metre cube)\b/')
            || $has('/\b(?:prix|tarifs?) (?:moyens? )?(?:de l |du |de la |d )?(?:electricite|gaz|eau|chauffage|energie)\b/')) return 'prix';
        if ($compteur && !$releve && !$conso && !$cout && !$facture) return 'compteurs';
        $dernier = $has('/\b(?:dernier|derniere|plus recente?|recente?|actuel\w*|en ce moment|a jour)\b/') && !$has('/\b\d+ dern\w*\b|\bdernier\w* (?:mois|semaine|annee|an|trimestre|semestre)\b|\b(?:mois|semaine|annee|an|trimestre|semestre) dernier\w*\b/');
        if (($releve || ($facture && $energie) || $compteur) && $dernier) return 'dernier';
        $periodeCitee = $has('/\b(?:20\d{2}|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|mois|annee|an|ans|trimestre|semestre|ete|hiver|printemps|automne|depuis|entre|semaine)\b/');
        // « facture EDF » : la dernière facture ; « factures d'électricité de 2025 » : le total.
        if ($facture && $energie && !$cout && !$conso && !$periodeCitee) return 'dernier';
        if ($cout && ($nom || $facture)) return 'cout';
        if ($conso) return 'conso';
        if ($releve || $compteur) return 'dernier';
        return $facture ? 'cout' : 'conso';
    }

    /** Paramètres lus dans la question : énergie, factures ou relevés, période, comparaison, seuil de retard. */
    public static function parametres(string $t0, array $filtres): array
    {
        $t = ' ' . $t0 . ' ';
        $p = ['energie' => self::energieCitee($t), 'saisie' => null, 'periode' => self::periode($t, $filtres),
              'comparer' => (bool)preg_match('/\b(?:compar\w*|par rapport|evolution|evolue\w*|vs|versus|augment\w*|baiss\w*|hausse|diminu\w*|progress\w*)\b/', $t),
              'par_mois' => (bool)preg_match('/\b(?:par mois|mois par mois|mensuel\w*|chaque mois|detail\w*)\b/', $t),
              'moins' => (bool)preg_match('/\b(?:le moins|la moins|plus faibles?|plus sobres?)\b/', $t),
              'par_an' => (bool)preg_match('/\b(?:par an|par annee|chaque annee|annee par annee|annuel\w*|d une annee sur l autre|sur plusieurs annees|depuis \d+ ans)\b/', $t),
              'annees' => preg_match_all('/\b(20\d{2})\b/', $t, $ya) >= 2 ? array_values(array_unique(array_map('intval', $ya[1]))) : [],
              'unite' => preg_match('/\bkwh\b/', $t) ? 'kWh' : (preg_match('/\b(?:m3|metres? cubes?)\b/', $t) ? 'm³' : null),
              'jours' => null];
        if (preg_match('/\bfactur\w*\b/', $t)) $p['saisie'] = 'Facture';
        elseif (preg_match('/\b(?:releves?|relevees?|index)\b/', $t)) $p['saisie'] = 'Releve';
        if (preg_match('/\b(?:depuis|plus de|de plus de|il y a)\s+(\d{1,3})\s+(jours?|semaines?|mois|ans?)\b/', $t, $m)) {
            $n = (int)$m[1];
            $p['jours'] = str_starts_with($m[2], 'jour') ? $n : (str_starts_with($m[2], 'semaine') ? 7 * $n : (str_starts_with($m[2], 'mois') ? 30 * $n : 365 * $n));
        } elseif (preg_match('/\bdepuis (?:un|1) mois\b/', $t)) $p['jours'] = 30;
        return $p;
    }

    private static function energieCitee(string $t): ?string
    {
        foreach (self::TYPES as $k => [, $re]) if (preg_match($re, $t)) return $k;
        return null;
    }

    /**
     * Période dite dans la question : celles de la supervision, plus les trimestres,
     * semestres et saisons (« le 3e trimestre 2025 », « cet hiver »).
     */
    public static function periode(string $t, array $f): ?array
    {
        $an = (int)date('Y'); $moisAuj = (int)date('n');
        $anCite = preg_match('/\b(20\d{2})\b/', $t, $y) ? (int)$y[1] : null;
        $rangs = ['1er' => 1, 'premier' => 1, '1e' => 1, '1' => 1, 't1' => 1, '2e' => 2, '2eme' => 2, 'deuxieme' => 2, 'second' => 2, '2' => 2, 't2' => 2,
                  '3e' => 3, '3eme' => 3, 'troisieme' => 3, '3' => 3, 't3' => 3, '4e' => 4, '4eme' => 4, 'quatrieme' => 4, 'dernier' => 4, '4' => 4, 't4' => 4];
        $trim = static function (int $q, int $a): array {
            $d = sprintf('%04d-%02d-01', $a, 3 * $q - 2);
            return [$d, date('Y-m-t', strtotime(sprintf('%04d-%02d-01', $a, 3 * $q))), $q . ($q === 1 ? 'er' : 'e') . " trimestre $a"];
        };
        $qAuj = intdiv($moisAuj - 1, 3) + 1;
        if (preg_match('/\b(?:le |au |du )?trimestre (?:dernier|precedent|passe)\b|\bdernier trimestre\b(?! 20)/', $t)) {
            [$q, $a] = $qAuj === 1 ? [4, $an - 1] : [$qAuj - 1, $an];
            return $trim($q, $a);
        }
        if (preg_match('/\bce trimestre\b|\btrimestre (?:en cours|actuel)\b/', $t)) { $r = $trim($qAuj, $an); $r[1] = date('Y-m-d'); return $r; }
        if (preg_match('/\b(1er|premier|1e|2e|2eme|deuxieme|second|3e|3eme|troisieme|4e|4eme|quatrieme|dernier) trimestre\b|\b(t[1-4])\b/', $t, $m)) {
            $q = $rangs[$m[1] !== '' ? $m[1] : $m[2]] ?? null;
            if ($q !== null) {
                $a = $anCite ?? (($q > $qAuj) ? $an - 1 : $an);
                return $trim($q, $a);
            }
        }
        if (preg_match('/\b(1er|premier|2e|2eme|deuxieme|second|dernier) semestre\b/', $t, $m)) {
            $s = in_array($m[1], ['1er', 'premier'], true) ? 1 : 2;
            $a = $anCite ?? (($s === 2 && $moisAuj <= 6) ? $an - 1 : $an);
            return $s === 1 ? ["$a-01-01", "$a-06-30", "1er semestre $a"] : ["$a-07-01", "$a-12-31", "2e semestre $a"];
        }
        if (preg_match('/\b(?:cet |l |en |pendant l )?(ete|hiver|printemps|automne)(?: (dernier|passe))?\b/', $t, $m)) {
            [$md, $mf] = ['printemps' => [3, 5], 'ete' => [6, 8], 'automne' => [9, 11], 'hiver' => [12, 2]][$m[1]];
            $a = $anCite ?? $an;
            if ($m[1] === 'hiver') {
                // « cet hiver » : celui en cours (ou le dernier commencé) ; décembre → février.
                $a = $anCite !== null ? $anCite - 1 : ($moisAuj >= 12 ? $an : $an - 1);
                if (!empty($m[2])) $a--;
                $d = "$a-12-01"; $e = date('Y-m-t', strtotime(($a + 1) . '-02-01'));
                return [$d, min($e, date('Y-m-d')), 'l\'hiver ' . $a . '-' . ($a + 1)];
            }
            if ($anCite === null && ($md > $moisAuj || !empty($m[2]))) $a--;
            $d = sprintf('%04d-%02d-01', $a, $md);
            return [$d, min(date('Y-m-t', strtotime(sprintf('%04d-%02d-01', $a, $mf))), date('Y-m-d')), ['printemps' => 'le printemps', 'ete' => 'l\'été', 'automne' => 'l\'automne'][$m[1]] . " $a"];
        }
        return AssistantSupervision::periode($t, $f);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Données
    // ════════════════════════════════════════════════════════════════════════

    /** @return array<int, array> compteurs du module Énergie, par Id */
    private static function compteurs(Database $db): array
    {
        $out = [];
        try {
            foreach ($db->getEnergieCompteurs() as $c) $out[(int)$c['Id']] = $c;
        } catch (\Throwable $e) {
            return [];
        }
        return $out;
    }

    /** Saisies d'un compteur, les plus récentes d'abord, avec leur date de rattachement. */
    private static function saisies(Database $db, int $id): array
    {
        static $cache = [];
        if (isset($cache[spl_object_id($db)][$id])) return $cache[spl_object_id($db)][$id];
        $rows = [];
        foreach ($db->getEnergieReleves($id) as $r) {
            $r['_type'] = ($r['Type'] ?? '') === 'Facture' ? 'Facture' : 'Releve';
            // Une facture vaut pour sa période de consommation (septembre, facturé le 14 octobre).
            $r['_date'] = substr((string)($r['_type'] === 'Facture' && !empty($r['PeriodeFin']) ? $r['PeriodeFin'] : ($r['Date'] ?? '')), 0, 10);
            $rows[] = $r;
        }
        return $cache[spl_object_id($db)][$id] = $rows;
    }

    private static function maj(string $s): string
    {
        return mb_strtoupper(mb_substr($s, 0, 1)) . mb_substr($s, 1);
    }

    private static function libType(string $type): string
    {
        // Type ou unité saisis à la main : neutralisés comme tout libellé (pas de [PAGE:…] ni de **).
        return self::TYPES[$type][0] ?? mb_strtolower(AssistantLangue::libelle($type, 40));
    }

    private static function deType(string $type): string
    {
        $l = self::libType($type);
        return (preg_match('/^[aeiouyéè]/u', $l) ? "d'" : 'de ') . $l;
    }

    /** « de l'électricité », « du gaz », « de l'eau », « du chauffage » */
    private static function duType(string $type): string
    {
        return ['Electricite' => "de l'électricité", 'Gaz' => 'du gaz', 'Eau' => "de l'eau", 'Chauffage' => 'du chauffage'][$type] ?? self::deType($type);
    }

    private static function unite(array $cpt): string
    {
        $u = AssistantLangue::libelle((string)($cpt['Unite'] ?? ''), 12);
        return $u !== '' ? $u : (['Eau' => 'm³', 'Chauffage' => 'MWh'][(string)($cpt['Type'] ?? '')] ?? 'kWh');
    }

    private static function euros(float $v): string
    {
        return number_format($v, abs($v) >= 1000 ? 0 : 2, ',', "\u{202F}") . "\u{00A0}€";
    }

    private static function kgCo2(float $kg): string
    {
        return $kg >= 1000 ? AssistantSupervision::nombre($kg / 1000, 1) . "\u{00A0}t\u{00A0}CO₂e" : AssistantSupervision::nombre($kg, 0) . "\u{00A0}kg\u{00A0}CO₂e";
    }

    private static function nomCompteur(array $cpt): string
    {
        $nom = trim((string)($cpt['Nom'] ?? ''));
        $site = trim((string)($cpt['Site'] ?? ''));
        if ($nom === '') $nom = self::maj(self::libType((string)($cpt['Type'] ?? ''))) . ($site !== '' ? " — $site" : '');
        return AssistantLangue::texte($nom);
    }

    /**
     * Compteurs visés : énergie citée, site ou compteur nommé (« la mairie », « gymnase »,
     * n° de compteur), à défaut celui de la question précédente.
     * @return array{0: array<int,array>, 1: ?string, 2: ?string, 3?: string} [compteurs, site retenu, site cité mais inconnu, nom cité inconnu]
     */
    private static function cibles(array $compteurs, array $c, ?string $type): array
    {
        $parType = $type === null ? $compteurs : array_filter($compteurs, fn($x) => (string)($x['Type'] ?? '') === $type);
        $q = ' ' . AssistantLangue::preparer((string)($c['question'] ?? '')) . ' ';
        // N° de compteur (PDL, PCE…) cité tel quel.
        foreach ($compteurs as $id => $x) {
            $num = AssistantLangue::preparer((string)($x['NumeroCompteur'] ?? ''));
            if (strlen($num) >= 4 && str_contains($q, ' ' . $num . ' ')) return [[$id => $x], (string)($x['Site'] ?? ''), null];
        }
        $choisir = function (string $texte, ?array $parmi = null) use ($parType): ?array {
            $parType = $parmi ?? $parType;
            $q = ' ' . AssistantLangue::preparer($texte) . ' ';
            foreach (self::SYNONYMES_SITE as $mot => $ajout) if (str_contains($q, ' ' . $mot . ' ')) $q .= $ajout . ' ';
            $scores = [];
            foreach ($parType as $id => $x) {
                $mots = array_values(array_unique(array_filter(explode(' ', AssistantLangue::preparer(($x['Site'] ?? '') . ' ' . ($x['Nom'] ?? ''))),
                    fn($w) => strlen($w) > 3 && !in_array($w, self::MOTS_VIDES, true))));
                $n = count(array_filter($mots, fn($w) => str_contains($q, ' ' . $w . ' ')));
                if ($n) $scores[$id] = $n;
            }
            if (!$scores) return null;
            $max = max($scores);
            $ids = array_keys(array_filter($scores, fn($s) => $s === $max));
            $sites = array_unique(array_map(fn($id) => (string)($parType[$id]['Site'] ?? ''), $ids));
            // Plusieurs compteurs à égalité sur des sites différents : la question n'en désigne aucun.
            if (count($sites) > 1) return null;
            return [array_intersect_key($parType, array_flip($ids)), reset($sites)];
        };
        $r = $choisir((string)($c['question'] ?? ''));
        if ($r === null && !empty($c['filtres']['batiment'])) $r = $choisir((string)$c['filtres']['batiment']);
        if ($r === null && !empty($c['suite'])) {
            foreach ((array)($c['questions_prec'] ?? []) as $qp) if (($r = $choisir((string)$qp)) !== null) break;
        }
        if ($r !== null) {
            // Le site retenu : tous ses compteurs de l'énergie demandée (un site peut en avoir plusieurs).
            $site = $r[1];
            $tous = $site !== '' ? array_filter($parType, fn($x) => (string)($x['Site'] ?? '') === $site) : $r[0];
            return [$tous ?: $r[0], $site !== '' ? $site : null, null];
        }
        // Le site existe, mais sans compteur de cette énergie (« le gaz de la mairie ») : on le dit.
        if ($type !== null) {
            $autre = $choisir((string)($c['question'] ?? ''), $compteurs);
            if ($autre === null && !empty($c['suite']) && !empty($c['questions_prec'])) $autre = $choisir((string)$c['questions_prec'][0], $compteurs);
            if ($autre !== null && $autre[1] !== '') return [[], $autre[1], null];
        }
        // Un nom précis que ne porte aucun compteur (« le powerelec 6 (droite) ») : le dire, plutôt que
        // de répondre sur un autre compteur comme s'il s'agissait de lui.
        $nom = self::nomCite((string)($c['question'] ?? ''), $compteurs);
        if ($nom !== null) return [[], null, null, $nom];
        $inconnu = !empty($c['filtres']['batiment']) ? (string)$c['filtres']['batiment'] : null;
        // « quel bâtiment consomme le plus » : « consomme » n'est pas un nom de bâtiment.
        if ($inconnu !== null && (($c['en']['quoi'] ?? '') === 'classement'
                || preg_match('/^(?:consomm\w*|coute\w*|depens\w*|paye\w*|qui|le|la|les|plus|moins)$/', AssistantLangue::preparer($inconnu)))) $inconnu = null;
        return [$parType, null, $inconnu];
    }

    /** Mots qui ne désignent pas un compteur : la question, le vocabulaire de l'énergie, les périodes. */
    private const MOTS_QUESTION = ['c', 'est', 'quoi', 'quel', 'quelle', 'quels', 'quelles', 'le', 'la', 'les', 'l', 'd', 'de', 'du', 'des', 'un', 'une',
        'au', 'aux', 'a', 'en', 'sur', 'pour', 'par', 'et', 'ou', 'qu', 'que', 'qui', 'ce', 'cet', 'cette', 'ces', 'mon', 'ma', 'mes', 'nos', 'notre', 'vos',
        'moi', 'me', 'donne', 'donner', 'montre', 'affiche', 'peux', 'peut', 'tu', 'vous', 'pouvez', 'stp', 'svp', 'merci', 'bonjour', 'je', 'voudrais',
        'veux', 'besoin', 'savoir', 'connaitre', 'avoir', 'il', 'y', 'combien', 'quand', 'date', 'depuis', 'entre', 'avant', 'apres', 'jusqu',
        'dernier', 'derniere', 'derniers', 'dernieres', 'recent', 'recente', 'plus', 'moins', 'actuel', 'actuelle', 'valeur', 'lecture', 'saisi', 'saisie',
        'releve', 'releves', 'relevee', 'relevees', 'relever', 'index', 'compteur', 'compteurs', 'facture', 'factures', 'facturation',
        'electricite', 'electrique', 'elec', 'edf', 'enedis', 'gaz', 'eau', 'chauffage', 'chaleur', 'energie', 'energies', 'energetique', 'energetiques',
        'consommation', 'consommations', 'conso', 'consos', 'consomme', 'consommes', 'consommee', 'kwh', 'mwh', 'm3', 'cout', 'coute', 'montant',
        'prix', 'tarif', 'depense', 'depenses', 'total', 'totale', 'global', 'globale', 'moyen', 'moyenne', 'mensuel', 'mensuelle', 'annuel', 'annuelle',
        'general', 'generale', 'tous', 'toutes', 'tout', 'site', 'sites', 'batiment', 'batiments', 'mois', 'annee', 'an', 'ans', 'jour', 'jours',
        'semaine', 'semaines', 'trimestre', 'semestre', 'trimestres', 'semestres', 'premier', 'premiere', 'deuxieme', 'second', 'seconde',
        'troisieme', 'quatrieme', '1er', '1e', '2e', '3e', '4e', '2eme', '3eme', '4eme', 'precedent', 'precedente', 'passe', 'passee', 'courant', 'cours', 'debut', 'aujourd', 'hui', 'hier', 'numero', 'n', 'no', 'janvier', 'fevrier', 'mars', 'avril', 'mai',
        'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre', 'ete', 'hiver', 'printemps', 'automne', 'evolution', 'compare',
        'comparer', 'classement', 'carbone', 'co2', 'emissions', 'emission', 'sans', 'retard', 'liste',
        'avec', 'dans', 'chez', 'sont', 'fait', 'faire', 'voir', 'aussi', 'bien', 'tres', 'donc', 'mais', 'elle', 'nous', 'leur', 'leurs',
        'cela', 'ceci', 'quel', 'veut', 'faut', 'etre', 'svp', 'ville', 'commune', 'chaque', 'detail', 'details', 'detaille'];

    /**
     * Nom précis cité dans la question (« powerelec 6 (droite) ») qu'aucun compteur ne porte, sinon null.
     * Seuls comptent les mots hors vocabulaire de la question ; un chiffre (hors année) ou un mot
     * de cinq lettres au moins désigne alors quelque chose de précis.
     */
    private static function nomCite(string $question, array $compteurs): ?string
    {
        $q = AssistantLangue::preparer($question);
        $connus = [];
        foreach ($compteurs as $x) foreach (explode(' ', AssistantLangue::preparer(($x['Site'] ?? '') . ' ' . ($x['Nom'] ?? '') . ' ' . ($x['NumeroCompteur'] ?? ''))) as $w) $connus[$w] = true;
        foreach (array_keys(self::SYNONYMES_SITE) as $w) $connus[$w] = true;
        $reste = array_values(array_filter(explode(' ', $q), fn($w) => $w !== '' && !in_array($w, self::MOTS_QUESTION, true)
            && !preg_match('/^(?:19|20)\d{2}$/', $w)));
        if (!$reste) return null;
        // Un mot du nom d'un compteur ou d'un site : la question le désigne (même partiellement).
        if (array_filter($reste, fn($w) => isset($connus[$w]))) return null;
        // Un nombre seul (« le 01/12 ») n'est pas un nom ; « pe6 », « tgbt2 » ou « powerelec » en sont.
        $reste = array_values(array_filter($reste, fn($w) => !preg_match('~^\d{1,2}(?:[/.-]\d{1,2}(?:[/.-]\d{2,4})?)?$~', $w)));   // dates
        $precis = array_filter($reste, fn($w) => preg_match('/\d/', $w) || strlen($w) >= 4);
        if (!$precis) return null;
        // Le nom tel qu'écrit, à partir du premier mot inconnu (« powerelec 6 (droite) »).
        $brut = trim(preg_replace('/\s+/', ' ', $question));
        $pos = mb_stripos(AssistantLangue::norm($brut), $reste[0]);
        $nom = $pos !== false ? mb_substr($brut, $pos) : implode(' ', $reste);
        return mb_substr(trim($nom, " ?!.\t"), 0, 60);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Réponses
    // ════════════════════════════════════════════════════════════════════════

    /** Le module Énergie a-t-il des compteurs ? (sinon la supervision peut répondre aux consommations) */
    public static function aDesCompteurs(Database $db): bool
    {
        return self::compteurs($db) !== [];
    }

    /** @return array{texte:string, trouve:bool} */
    public static function repondre(Database $db, array $c): array
    {
        $e = (array)($c['en'] ?? []);
        $quoi = (string)($e['quoi'] ?? 'conso');
        $compteurs = self::compteurs($db);
        if (!$compteurs) {
            return ['texte' => "Aucun compteur n'est déclaré dans le module Énergie : les relevés et les factures s'y saisissent compteur par compteur."
                . self::lien(), 'trouve' => true];
        }
        $type = $e['energie'] ?? null;
        $r = self::cibles($compteurs, $c, $type);
        [$cibles, $site, $inconnu] = $r;
        if (isset($r[3])) {
            $noms = array_map(fn($x) => self::nomCompteur($x), $compteurs);
            sort($noms);
            return ['texte' => "Je ne trouve pas de compteur « " . AssistantLangue::texte($r[3]) . " » dans le module Énergie. Compteurs suivis : "
                . implode(', ', array_slice($noms, 0, 20)) . (count($noms) > 20 ? '…' : '') . '.' . self::lien(), 'trouve' => true, 'nom_inconnu' => $r[3]];
        }
        if ($inconnu !== null && $site === null) {
            $sites = array_values(array_unique(array_filter(array_map(fn($x) => trim((string)($x['Site'] ?? '')), $compteurs))));
            sort($sites);
            return ['texte' => "Je ne trouve pas de compteur" . ($type ? ' ' . self::deType($type) : '') . " pour « " . AssistantLangue::texte($inconnu) . " ». Sites équipés : "
                . AssistantLangue::texte(implode(', ', array_slice($sites, 0, 20))) . (count($sites) > 20 ? '…' : '') . '.', 'trouve' => true];
        }
        if (!$cibles && $site !== null) {
            $ont = array_values(array_unique(array_map(fn($x) => self::libType((string)($x['Type'] ?? '')),
                array_filter($compteurs, fn($x) => (string)($x['Site'] ?? '') === $site))));
            return ['texte' => "Pas de compteur " . self::deType((string)$type) . " pour **" . AssistantLangue::texte($site) . "**"
                . ($ont ? ' (compteurs de ce site : ' . implode(', ', $ont) . ')' : '') . '.' . self::lien(), 'trouve' => true];
        }
        if (!$cibles) {
            return ['texte' => "Aucun compteur " . self::deType((string)$type) . " dans le module Énergie." . self::lien(), 'trouve' => true];
        }
        if ($type === null && !empty($e['unite'])) {
            $u = array_filter($cibles, fn($x) => self::unite($x) === $e['unite']);
            if ($u) $cibles = $u;
        }
        if ($quoi === 'compteurs' && count($cibles) === 1) $quoi = 'dernier';
        return match ($quoi) {
            'dernier'    => self::dernier($db, $cibles, $e, $site),
            'compteurs'  => self::listeCompteurs($db, $cibles, $type, $site),
            'retard'     => self::retard($db, $cibles, $e, $type, $site),
            'classement' => self::classement($db, $cibles, $e, $type),
            'prix'       => self::prix($db, $cibles, $e, $type, $site),
            default      => self::bilan($db, $cibles, $e, $type, $site, $quoi),
        };
    }

    private static function lien(): string { return "\n[PAGE:energie:Ouvrir le module Énergie]"; }

    // ── Dernier relevé / dernière facture ───────────────────────────────────

    private static function dernier(Database $db, array $cibles, array $e, ?string $site): array
    {
        $saisie = $e['saisie'] ?? null;
        $voulu = $saisie ?? 'Releve';
        $lignes = [];
        foreach ($cibles as $id => $cpt) {
            $rows = self::saisies($db, (int)$id);
            $du = array_values(array_filter($rows, fn($r) => $r['_type'] === $voulu));
            // Sans relevé, un compteur peut n'avoir que des factures (et l'inverse) : on prend ce qu'il a, si rien n'a été précisé.
            if (!$du && $saisie === null) $du = $rows;
            if (!$du) continue;
            $lignes[] = ['cpt' => $cpt, 'r' => $du[0], 'prec' => $du[1] ?? null, 'facture' => $saisie === null
                ? (array_values(array_filter($rows, fn($r) => $r['_type'] === 'Facture'))[0] ?? null) : null];
        }
        $quoiLib = $voulu === 'Facture' ? 'facture' : 'relevé';
        if (!$lignes) {
            return ['texte' => "Aucun" . ($voulu === 'Facture' ? 'e facture' : ' relevé') . " saisi" . ($voulu === 'Facture' ? 'e' : '')
                . ($site ? " pour **" . AssistantLangue::texte($site) . "**" : '') . " sur " . (count($cibles) > 1 ? 'ces compteurs' : 'ce compteur') . '.' . self::lien(), 'trouve' => true];
        }
        usort($lignes, fn($a, $b) => strcmp((string)$b['r']['Date'], (string)$a['r']['Date']) ?: ((int)$b['r']['Id'] <=> (int)$a['r']['Id']));
        $detail = static function (array $l, bool $avecNom): string {
            $r = $l['r']; $cpt = $l['cpt']; $u = self::unite($cpt);
            $estF = $r['_type'] === 'Facture';
            $s = ($avecNom ? '**' . self::nomCompteur($cpt) . '**' . (!empty($cpt['NumeroCompteur']) ? ' (n° ' . AssistantLangue::texte((string)$cpt['NumeroCompteur']) . ')' : '') . ' : ' : '')
                . ($estF ? 'facture du **' : 'relevé du **') . AssistantSupervision::dateFr((string)$r['Date']) . '**';
            if ($estF && !empty($r['PeriodeDebut']) && !empty($r['PeriodeFin'])) {
                $s .= ' (consommation du ' . AssistantSupervision::dateFr((string)$r['PeriodeDebut']) . ' au ' . AssistantSupervision::dateFr((string)$r['PeriodeFin']) . ')';
            }
            $morceaux = [];
            if ($r['IndexFin'] !== null && $r['IndexFin'] !== '') $morceaux[] = 'index **' . AssistantSupervision::nombre((float)$r['IndexFin'], 0) . " $u**";
            if ($r['Consommation'] !== null && $r['Consommation'] !== '') {
                $morceaux[] = AssistantSupervision::quantite((float)$r['Consommation'], $u) . ' consommés'
                    . (!$estF && $l['prec'] ? ' depuis le relevé du ' . AssistantSupervision::dateFr((string)$l['prec']['Date']) : '');
            }
            if ((float)($r['Montant'] ?? 0) > 0) $morceaux[] = ($estF ? '' : 'soit environ ') . self::euros((float)$r['Montant']) . ' TTC';
            if ($estF && trim((string)($r['Fournisseur'] ?? '')) !== '') {
                $morceaux[] = AssistantLangue::texte((string)$r['Fournisseur']) . (trim((string)($r['NumeroFacture'] ?? '')) !== '' ? ', n° ' . AssistantLangue::texte((string)$r['NumeroFacture']) : '');
            }
            return $s . ($morceaux ? ' — ' . implode(', ', $morceaux) : '') . '.';
        };
        $ancien = static fn(array $l): bool => (time() - (strtotime((string)$l['r']['Date']) ?: time())) > 60 * 86400;
        // Tous anciens : une seule remarque, pas une sur chaque ligne.
        $tousAnciens = !array_filter($lignes, fn($l) => !$ancien($l));
        $vieux = static fn(array $l): bool => !$tousAnciens && $ancien($l);
        $remarque = $tousAnciens ? "\n*Aucune saisie depuis le " . AssistantSupervision::dateFr((string)$lignes[0]['r']['Date']) . ', plus de deux mois.*' : '';
        $types = array_unique(array_map(fn($l) => (string)($l['cpt']['Type'] ?? ''), $lignes));
        $deQuoi = count($types) === 1 ? ' ' . self::deType((string)reset($types)) : '';
        if (count($lignes) <= 3) {
            $L = [];
            foreach ($lignes as $l) {
                $L[] = (count($lignes) > 1 ? '- ' : '') . $detail($l, true) . ($vieux($l) ? ' *(plus de deux mois)*' : '');
                if ($l['facture'] && $l['facture']['Id'] !== $l['r']['Id']) {
                    $L[] = (count($lignes) > 1 ? '  ' : '') . 'Dernière ' . lcfirst($detail(['r' => $l['facture'], 'cpt' => $l['cpt'], 'prec' => null], false));
                }
            }
            $tete = count($lignes) > 1 ? ($voulu === 'Facture' ? 'Dernière facture' : 'Dernier relevé') . $deQuoi . ($site ? ' — **' . AssistantLangue::texte($site) . '**' : '') . " :\n" : '';
            return ['texte' => $tete . implode("\n", $L) . $remarque . self::lien(), 'trouve' => true];
        }
        // Plusieurs compteurs : le plus récent en détail, puis le dernier de chacun.
        $txt = ($voulu === 'Facture' ? 'Dernière facture' : 'Dernier relevé') . $deQuoi . ($site ? ' — **' . AssistantLangue::texte($site) . '**' : '') . ' : ' . $detail($lignes[0], true) . "\n\n"
            . ($voulu === 'Facture' ? 'Dernière facture' : 'Dernier relevé') . ' de chaque compteur (' . count($lignes) . ') :';
        $max = 15;
        foreach (array_slice($lignes, 0, $max) as $l) {
            $r = $l['r']; $u = self::unite($l['cpt']);
            $txt .= "\n- " . AssistantSupervision::dateFr((string)$r['Date']) . ' · ' . self::nomCompteur($l['cpt'])
                . ($r['IndexFin'] !== null && $r['IndexFin'] !== '' ? ' — index ' . AssistantSupervision::nombre((float)$r['IndexFin'], 0) . " $u" : '')
                . ($r['Consommation'] !== null && $r['Consommation'] !== '' ? ' (' . ($r['_type'] === 'Facture' ? '' : '+') . AssistantSupervision::nombre((float)$r['Consommation']) . " $u)" : '')
                . ($vieux($l) ? ' *(plus de deux mois)*' : '');
        }
        if (count($lignes) > $max) $txt .= "\n- … et " . (count($lignes) - $max) . ' autres';
        $sans = count($cibles) - count($lignes);
        if ($sans > 0) $txt .= "\n*($sans compteur" . ($sans > 1 ? 's' : '') . ' sans ' . $quoiLib . ')*';
        return ['texte' => $txt . $remarque . self::lien(), 'trouve' => true];
    }

    // ── Consommation, coût, émissions (sur une période) ─────────────────────

    /**
     * Totaux d'un compteur sur [d, f] : ses factures s'il en a sur la période, sinon ses relevés.
     * @return array{conso:float, montant:float, ht:float, carbone:float, n:int, source:string, mois:array}|null
     */
    private static function totaux(Database $db, int $id, string $d, string $f, ?string $saisie): ?array
    {
        $rows = array_filter(self::saisies($db, $id), fn($r) => $r['_date'] !== '' && $r['_date'] >= $d && $r['_date'] <= $f);
        if (!$rows) return null;
        $fact = array_filter($rows, fn($r) => $r['_type'] === 'Facture');
        $rel = array_filter($rows, fn($r) => $r['_type'] === 'Releve');
        $src = $saisie === 'Releve' ? $rel : ($saisie === 'Facture' ? $fact : ($fact ?: $rel));
        if (!$src) return null;
        $t = ['conso' => 0.0, 'montant' => 0.0, 'ht' => 0.0, 'carbone' => 0.0, 'n' => count($src),
              'source' => ($saisie ?? ($fact ? 'Facture' : 'Releve')), 'mois' => [], 'jusqu' => max(array_column($src, '_date'))];
        $moisAvant = [];
        foreach ($src as $r) {
            $moisAvant[(string)((int)substr($r['_date'], 0, 4) - 1) . substr($r['_date'], 4, 3)] = true;
            $t['conso'] += (float)($r['Consommation'] ?? 0);
            $t['montant'] += (float)($r['Montant'] ?? 0);
            $t['ht'] += (float)($r['MontantHT'] ?? 0);
            $t['carbone'] += (float)($r['Carbone'] ?? 0);
            $k = substr($r['_date'], 0, 7);
            $t['mois'][$k] = ($t['mois'][$k] ?? 0.0) + (float)($r['Consommation'] ?? 0);
        }
        // Un an plus tôt : mêmes mois, même source (factures ou relevés). Comparer « janvier → septembre
        // saisis » à une année entière, ou des factures à des relevés, donnait des écarts imaginaires.
        $t['avant'] = null;
        foreach (self::saisies($db, $id) as $r) {
            if ($r['_type'] !== $t['source'] || !isset($moisAvant[substr($r['_date'], 0, 7)])) continue;
            $t['avant'] ??= ['conso' => 0.0, 'montant' => 0.0, 'carbone' => 0.0];
            $t['avant']['conso'] += (float)($r['Consommation'] ?? 0);
            $t['avant']['montant'] += (float)($r['Montant'] ?? 0);
            $t['avant']['carbone'] += (float)($r['Carbone'] ?? 0);
        }
        return $t;
    }

    /** Totaux de plusieurs compteurs, par énergie (les unités diffèrent) et par site. */
    private static function agreger(Database $db, array $cibles, string $d, string $f, ?string $saisie): array
    {
        $parType = [];
        foreach ($cibles as $id => $cpt) {
            $t = self::totaux($db, (int)$id, $d, $f, $saisie);
            if ($t === null) continue;
            $type = (string)($cpt['Type'] ?? 'Autre');
            $g = &$parType[$type];
            $g ??= ['conso' => 0.0, 'montant' => 0.0, 'ht' => 0.0, 'carbone' => 0.0, 'compteurs' => 0, 'unite' => self::unite($cpt),
                    'sources' => [], 'sites' => [], 'mois' => [], 'jusqu' => '', 'avant' => ['conso' => 0.0, 'montant' => 0.0, 'carbone' => 0.0], 'comparables' => 0];
            if ($t['jusqu'] > $g['jusqu']) $g['jusqu'] = $t['jusqu'];
            foreach (['conso', 'montant', 'ht', 'carbone'] as $k) $g[$k] += $t[$k];
            $g['compteurs']++;
            // La comparaison ne porte que sur les compteurs qui ont un historique un an plus tôt.
            if ($t['avant'] !== null) {
                foreach (['conso', 'montant', 'carbone'] as $k) $g['avant'][$k] += $t['avant'][$k];
                $g['avant']['_actuel_conso'] = ($g['avant']['_actuel_conso'] ?? 0.0) + $t['conso'];
                $g['avant']['_actuel_montant'] = ($g['avant']['_actuel_montant'] ?? 0.0) + $t['montant'];
                $g['avant']['_actuel_carbone'] = ($g['avant']['_actuel_carbone'] ?? 0.0) + $t['carbone'];
                $g['comparables']++;
            }
            $g['sources'][$t['source']] = true;
            $s = trim((string)($cpt['Site'] ?? '')) ?: self::nomCompteur($cpt);
            $g['sites'][$s] ??= ['conso' => 0.0, 'montant' => 0.0, 'carbone' => 0.0];
            $g['sites'][$s]['conso'] += $t['conso']; $g['sites'][$s]['montant'] += $t['montant']; $g['sites'][$s]['carbone'] += $t['carbone'];
            foreach ($t['mois'] as $m => $v) $g['mois'][$m] = ($g['mois'][$m] ?? 0.0) + $v;
            unset($g);
        }
        ksort($parType);
        return $parType;
    }

    /**
     * Période par défaut : les 12 derniers mois SAISIS (novembre → octobre si octobre est le
     * dernier mois relevé) — sinon les mois pas encore relevés faussent le total et la comparaison.
     */
    private static function periodeOuDefaut(array $e, ?Database $db = null, array $cibles = []): array
    {
        if (!empty($e['periode'])) return $e['periode'];
        // Les factures priment sur les relevés : la fenêtre s'arrête à la dernière facture s'il y en a.
        $dern = $db ? (($e['saisie'] ?? null) === null ? (self::derniereDate($db, $cibles, 'Facture') ?? self::derniereDate($db, $cibles, null))
                                                      : self::derniereDate($db, $cibles, $e['saisie'])) : null;
        $fin = $dern !== null && $dern < date('Y-m-d') ? date('Y-m-t', strtotime($dern)) : date('Y-m-d');
        $d = date('Y-m-01', strtotime(substr($fin, 0, 7) . '-01 -11 months'));
        $lib = 'sur les 12 derniers mois saisis (' . self::NOMS_MOIS[(int)substr($d, 5, 2)] . ' ' . substr($d, 0, 4) . ' → '
             . self::NOMS_MOIS[(int)substr($fin, 5, 2)] . ' ' . substr($fin, 0, 4) . ')';
        return [$d, $fin, $lib];
    }

    /** Date de la saisie la plus récente des compteurs visés (null : aucune). */
    private static function derniereDate(Database $db, array $cibles, ?string $saisie): ?string
    {
        $max = null;
        foreach ($cibles as $id => $cpt) {
            foreach (self::saisies($db, (int)$id) as $r) {
                if ($saisie !== null && $r['_type'] !== $saisie) continue;
                if ($r['_date'] !== '' && ($max === null || $r['_date'] > $max)) $max = $r['_date'];
            }
        }
        return $max;
    }

    private static function bilan(Database $db, array $cibles, array $e, ?string $type, ?string $site, string $quoi): array
    {
        if (count($e['annees'] ?? []) >= 2 || (!empty($e['comparer']) && empty($e['periode'])) || !empty($e['par_an'])) {
            return self::evolution($db, $cibles, $e, $type, $site, $quoi);
        }
        [$d, $f, $lib] = self::periodeOuDefaut($e, $db, $cibles);
        $saisie = $e['saisie'] ?? null;
        $agg = self::agreger($db, $cibles, $d, $f, $saisie);
        $note = '';
        if (!$agg) {
            $dern = self::derniereDate($db, $cibles, $saisie);
            $courte = (strtotime($f) - strtotime($d)) <= 31 * 86400;
            // « le mois dernier » quand novembre n'est pas encore relevé : le dernier mois qui l'est, en le disant.
            if ($dern !== null && $dern < $d && $courte) {
                $note = '*Rien de saisi ' . $lib . ' pour le moment ; voici le dernier mois disponible.*' . "\n";
                $d = substr($dern, 0, 7) . '-01'; $f = date('Y-m-t', strtotime($d));
                $lib = 'en ' . self::NOMS_MOIS[(int)substr($d, 5, 2)] . ' ' . substr($d, 0, 4);
                $agg = self::agreger($db, $cibles, $d, $f, $saisie);
            }
            if (!$agg) {
                return ['texte' => 'Aucun' . ($saisie === 'Facture' ? 'e facture' : ($saisie === 'Releve' ? ' relevé' : ' relevé ni facture'))
                    . ($type ? ' ' . self::deType($type) : '') . ($site ? ' pour **' . AssistantLangue::texte($site) . '**' : '') . ' ' . $lib . '.'
                    . ($dern !== null ? ' Dernière saisie : ' . AssistantSupervision::dateFr($dern) . '.' : '') . self::lien(), 'trouve' => true];
            }
        }
        // Saisies arrêtées avant la fin de la période (« cette année », relevée jusqu'en septembre) : on le dit.
        $jusqu = max(array_column($agg, 'jusqu'));
        $noteFin = '';
        if ($jusqu !== '' && $jusqu < $f && $f <= date('Y-m-d', strtotime('+1 month')) && strtotime($f) - strtotime($jusqu) > 20 * 86400) {
            $noteFin = "\n*Saisies jusqu'au " . AssistantSupervision::dateFr($jusqu) . ' ; la comparaison porte sur les mêmes mois un an plus tôt.*';
        }
        $titre = ['cout' => 'Coût', 'carbone' => 'Émissions de CO₂', 'conso' => 'Consommation'][$quoi] ?? 'Consommation';
        $deQui = $site ? ' — **' . AssistantLangue::texte($site) . '**' : (count($cibles) === 1 ? ' — **' . self::nomCompteur(reset($cibles)) . '**' : '');
        $L = [];
        $evol = static function (float $v, ?float $v0): string {
            if ($v0 === null || $v0 <= 0) return '';
            $p = ($v - $v0) / $v0 * 100;
            return ', ' . ($p >= 0 ? '+' : '−') . AssistantSupervision::nombre(abs($p), abs($p) < 10 ? 1 : 0) . "\u{00A0}% sur un an";
        };
        $principal = static function (array $g, string $quoi, ?array $g0, ?array $gc = null) use ($evol): string {
            $gc ??= $g;
            $u = $g['unite'];
            $conso = AssistantSupervision::quantite($g['conso'], $u);
            $cout = $g['montant'] > 0 ? self::euros($g['montant']) . ' TTC' . ($g['ht'] > 0 ? ' (' . self::euros($g['ht']) . ' HT)' : '') : null;
            $co2 = $g['carbone'] > 0 ? self::kgCo2($g['carbone']) : null;
            if ($quoi === 'cout') {
                return ($cout !== null ? '**' . $cout . '**' . $evol($gc['montant'], $g0['montant'] ?? null) : 'montant non renseigné')
                    . ' pour ' . $conso . ($g['conso'] > 0 && $g['montant'] > 0 ? ', soit ' . self::prixUnitaire($g['montant'] / $g['conso'], $u) : '');
            }
            if ($quoi === 'carbone') {
                return ($co2 !== null ? '**' . $co2 . '**' . $evol($gc['carbone'], $g0['carbone'] ?? null) : 'émissions non calculées') . ' pour ' . $conso;
            }
            return $conso . $evol($gc['conso'], $g0['conso'] ?? null) . ($cout !== null ? ' · ' . $cout : '') . ($co2 !== null ? ' · ' . $co2 : '');
        };
        foreach ($agg as $t => $g) {
            // Comparaison sur les seuls compteurs comparables (historique un an plus tôt).
            $g0 = null; $gc = $g;
            if ($g['comparables'] > 0 && $g['avant']['conso'] > 0) {
                $g0 = $g['avant'];
                $gc = ['conso' => $g['avant']['_actuel_conso'], 'montant' => $g['avant']['_actuel_montant'], 'carbone' => $g['avant']['_actuel_carbone']] + $g;
            }
            $L[] = (count($agg) > 1 ? '- ' . self::maj(self::libType($t)) . ' : ' : '') . $principal($g, $quoi, $g0, $gc)
                . ' *(' . $g['compteurs'] . ' compteur' . ($g['compteurs'] > 1 ? 's' : '') . ')*';
            // Détail par site (sans site précis) : les plus gros d'abord.
            if (!$site && count($g['sites']) > 1) {
                $cle = $quoi === 'cout' ? 'montant' : ($quoi === 'carbone' ? 'carbone' : 'conso');
                $sites = $g['sites'];
                uasort($sites, fn($a, $b) => $b[$cle] <=> $a[$cle]);
                $n = 0;
                foreach ($sites as $nom => $v) {
                    if (++$n > 6) { $r = count($sites) - 6; $L[] = '  - … et ' . $r . ($r > 1 ? ' autres sites' : ' autre site'); break; }
                    $L[] = '  - ' . AssistantLangue::texte($nom) . ' : ' . ($cle === 'montant' ? self::euros($v['montant'])
                        : ($cle === 'carbone' ? self::kgCo2($v['carbone']) : AssistantSupervision::nombre($v['conso']) . ' ' . $g['unite']));
                }
            }
            // Mois par mois : pour un site, ou sur demande.
            if (($site || count($cibles) === 1 || !empty($e['par_mois'])) && count($g['mois']) > 1 && count($g['mois']) <= 24 && $quoi === 'conso') {
                ksort($g['mois']);
                $morceaux = [];
                foreach ($g['mois'] as $m => $v) $morceaux[] = self::MOIS_COURTS[(int)substr($m, 5, 2)] . ' ' . substr($m, 2, 2) . ' : ' . AssistantSupervision::nombre($v);
                $L[] = (count($agg) > 1 ? '  ' : '') . '*Par mois (' . $g['unite'] . ') : ' . implode(' · ', $morceaux) . '*';
            }
        }
        // Plusieurs énergies : le total en euros (les quantités, elles, ne s'additionnent pas).
        if (count($agg) > 1) {
            $tot = array_sum(array_column($agg, 'montant')); $co2 = array_sum(array_column($agg, 'carbone'));
            if ($quoi === 'carbone' && $co2 > 0) $L[] = '**Total : ' . self::kgCo2($co2) . '**';
            elseif ($tot > 0) $L[] = '**Total : ' . self::euros($tot) . ' TTC**';
        }
        $sources = [];
        foreach ($agg as $g) $sources += $g['sources'];
        $src = isset($sources['Facture']) && isset($sources['Releve']) ? "d'après les factures (les relevés pour les compteurs sans facture sur la période)"
            : (isset($sources['Facture']) ? "d'après les factures (période de consommation)" : "d'après les relevés");
        $tTitre = $type ?? (count($agg) === 1 ? (string)array_key_first($agg) : null);
        $quoiType = ' ' . ($tTitre ? ($quoi === 'conso' ? self::deType($tTitre) : self::duType($tTitre)) : ($quoi === 'conso' ? "d'énergie" : "de l'énergie"));
        $txt = $note . $titre . $quoiType . $deQui . ', ' . $lib . ' :' . (count($L) === 1 && count($agg) === 1 && !str_contains($L[0], "\n") ? ' ' . ltrim($L[0], '- ') : "\n" . implode("\n", $L))
            . $noteFin . "\n*" . ucfirst($src) . '.*' . self::lien();
        return ['texte' => $txt, 'trouve' => true];
    }

    /** Année par année (« évolution de la conso de gaz », « combien par an ») ; l'année en cours face à la même partie de la précédente. */
    private static function evolution(Database $db, array $cibles, array $e, ?string $type, ?string $site, string $quoi): array
    {
        $saisie = $e['saisie'] ?? null;
        $dern = self::derniereDate($db, $cibles, $saisie);
        if ($dern === null) return ['texte' => 'Aucune saisie' . ($type ? ' ' . self::deType($type) : '') . '.' . self::lien(), 'trouve' => true];
        $anFin = (int)substr($dern, 0, 4);
        $cle = $quoi === 'cout' ? 'montant' : ($quoi === 'carbone' ? 'carbone' : 'conso');
        $fmt = static fn(array $g): string => $cle === 'montant' ? self::euros($g['montant']) . ' TTC'
            : ($cle === 'carbone' ? self::kgCo2($g['carbone']) : AssistantSupervision::nombre($g['conso']) . ' ' . $g['unite']);
        $pct = static function (float $v, float $v0): string {
            if ($v0 <= 0) return '';
            $p = ($v - $v0) / $v0 * 100;
            return ' (' . ($p >= 0 ? '+' : '−') . AssistantSupervision::nombre(abs($p), abs($p) < 10 ? 1 : 0) . "\u{00A0}%)";
        };
        $series = [];
        $annees = array_values(array_filter((array)($e['annees'] ?? []), fn($a) => $a <= $anFin));
        sort($annees);
        foreach ($annees ?: range($anFin - 4, $anFin) as $a) {
            $fin = $a === $anFin ? date('Y-m-t', strtotime($dern)) : "$a-12-31";
            foreach (self::agreger($db, $cibles, "$a-01-01", $fin, $saisie) as $t => $g) $series[$t][$a] = $g;
        }
        if (!$series) return ['texte' => 'Aucune saisie exploitable.' . self::lien(), 'trouve' => true];
        $blocs = [];
        foreach ($series as $t => $ans) {
            ksort($ans);
            $L = []; $prec = null;
            foreach ($ans as $a => $g) {
                $partiel = $a === $anFin && substr($dern, 5, 5) < '12-15';
                if ($partiel) {
                    $g0 = self::agreger($db, $cibles, ($a - 1) . '-01-01', date('Y-m-t', strtotime(($a - 1) . substr($dern, 4, 3) . '-01')), $saisie)[$t] ?? null;
                    $L[] = "- $a (janv. → " . self::MOIS_COURTS[(int)substr($dern, 5, 2)] . ') : **' . $fmt($g) . '**'
                        . ($g0 ? ', ' . str_replace(['(', ')'], '', ltrim($pct($g[$cle], $g0[$cle]))) . ' par rapport à la même période de ' . ($a - 1) : '');
                } else {
                    $L[] = "- $a : **" . $fmt($g) . '**' . ($prec !== null ? $pct($g[$cle], $prec[$cle]) : '');
                }
                $prec = $g;
            }
            $blocs[] = (count($series) > 1 || !$type ? '**' . self::maj(self::libType($t)) . "**\n" : '') . implode("\n", $L);
        }
        $titre = ['cout' => 'Coût', 'carbone' => 'Émissions de CO₂', 'conso' => 'Consommation'][$quoi] ?? 'Consommation';
        return ['texte' => $titre . ($type ? ' ' . ($quoi === 'conso' ? self::deType($type) : self::duType($type)) : '') . ($site ? ' — **' . AssistantLangue::texte($site) . '**' : '')
            . ", année par année :\n" . implode("\n", $blocs) . self::lien(), 'trouve' => true];
    }

    private static function prixUnitaire(float $p, string $u): string
    {
        return number_format($p, $p < 1 ? 4 : 2, ',', "\u{202F}") . "\u{00A0}€\u{00A0}TTC/" . $u;
    }

    // ── Prix moyen ──────────────────────────────────────────────────────────

    private static function prix(Database $db, array $cibles, array $e, ?string $type, ?string $site): array
    {
        [$d, $f, $lib] = self::periodeOuDefaut($e, $db, $cibles);
        $agg = self::agreger($db, $cibles, $d, $f, $e['saisie'] ?? null);
        $L = [];
        foreach ($agg as $t => $g) {
            if ($g['conso'] <= 0 || $g['montant'] <= 0) continue;
            $ht = $g['ht'] > 0 ? ' (' . number_format($g['ht'] / $g['conso'], $g['ht'] / $g['conso'] < 1 ? 4 : 2, ',', "\u{202F}") . "\u{00A0}€ HT)" : '';
            $L[] = '- ' . self::maj(self::libType($t)) . ' : **' . self::prixUnitaire($g['montant'] / $g['conso'], $g['unite']) . '**' . $ht
                . ' — ' . self::euros($g['montant']) . ' pour ' . AssistantSupervision::nombre($g['conso']) . ' ' . $g['unite'];
        }
        if (!$L) return ['texte' => 'Pas assez de données pour un prix moyen ' . $lib . ' (montants ou consommations manquants).' . self::lien(), 'trouve' => true];
        return ['texte' => 'Prix moyen' . ($type ? ' ' . self::duType($type) : '') . ($site ? ' — **' . AssistantLangue::texte($site) . '**' : '') . ', ' . $lib . " :\n"
            . implode("\n", $L) . "\n*Montant payé divisé par la quantité consommée, abonnement compris.*" . self::lien(), 'trouve' => true];
    }

    // ── Classement des sites ────────────────────────────────────────────────

    private static function classement(Database $db, array $cibles, array $e, ?string $type): array
    {
        [$d, $f, $lib] = self::periodeOuDefaut($e, $db, $cibles);
        $agg = self::agreger($db, $cibles, $d, $f, $e['saisie'] ?? null);
        if (!$agg) return ['texte' => 'Aucune consommation saisie ' . $lib . '.' . self::lien(), 'trouve' => true];
        $moins = !empty($e['moins']);
        $blocs = [];
        foreach ($agg as $t => $g) {
            $sites = $g['sites'];
            uasort($sites, fn($a, $b) => $moins ? $a['conso'] <=> $b['conso'] : $b['conso'] <=> $a['conso']);
            $total = max(1e-9, $g['conso']);
            $L = [];
            $i = 0;
            foreach ($sites as $nom => $v) {
                if (++$i > 5) break;
                $L[] = "$i. " . AssistantLangue::texte($nom) . ' — **' . AssistantSupervision::nombre($v['conso']) . ' ' . $g['unite'] . '**'
                    . ' (' . AssistantSupervision::nombre($v['conso'] / $total * 100, 0) . "\u{00A0}%)" . ($v['montant'] > 0 ? ' · ' . self::euros($v['montant']) : '');
            }
            $blocs[] = '**' . self::maj(self::libType($t)) . '**' . ($moins ? ' (les plus sobres)' : '') . "\n" . implode("\n", $L);
        }
        $titre = ($moins ? 'Sites qui consomment le moins' : 'Sites qui consomment le plus') . ($type ? ' ' . self::deType($type) : '');
        if ($type && count($blocs) === 1) $blocs[0] = preg_replace('/^\*\*[^*]+\*\*(?: \(les plus sobres\))?\n/u', '', $blocs[0]);
        return ['texte' => $titre . ', ' . $lib . " :\n" . implode("\n", $blocs) . self::lien(), 'trouve' => true];
    }

    // ── Compteurs ───────────────────────────────────────────────────────────

    private static function listeCompteurs(Database $db, array $cibles, ?string $type, ?string $site): array
    {
        $parType = [];
        foreach ($cibles as $id => $cpt) $parType[(string)($cpt['Type'] ?? 'Autre')][$id] = $cpt;
        ksort($parType);
        $n = count($cibles);
        $txt = "**$n** compteur" . ($n > 1 ? 's' : '') . ($type ? ' ' . self::deType($type) : '') . ($site ? ' — ' . AssistantLangue::texte($site) : '') . ' dans le module Énergie';
        $txt .= count($parType) > 1 ? ' (' . implode(', ', array_map(fn($t, $l) => count($l) . ' ' . self::libType($t), array_keys($parType), $parType)) . ')' : '';
        $txt .= ' :';
        $i = 0;
        foreach ($parType as $t => $liste) {
            foreach ($liste as $id => $cpt) {
                if (++$i > 25) { $txt .= "\n- … et " . ($n - 25) . ' autres'; break 2; }
                $rows = self::saisies($db, (int)$id);
                $actif = !isset($cpt['Actif']) || (int)$cpt['Actif'] === 1;
                $txt .= "\n- " . self::nomCompteur($cpt) . (!empty($cpt['NumeroCompteur']) ? ' (n° ' . AssistantLangue::texte((string)$cpt['NumeroCompteur']) . ')' : '')
                    . ($rows ? ' — dernière saisie le ' . AssistantSupervision::dateFr((string)$rows[0]['Date']) : ' — aucune saisie') . ($actif ? '' : ' *(inactif)*');
            }
        }
        return ['texte' => $txt . self::lien(), 'trouve' => true];
    }

    // ── Compteurs sans relevé récent ────────────────────────────────────────

    private static function retard(Database $db, array $cibles, array $e, ?string $type, ?string $site): array
    {
        $jours = min(3650, (int)($e['jours'] ?? 45) ?: 45);
        $L = [];
        foreach ($cibles as $id => $cpt) {
            if (isset($cpt['Actif']) && (int)$cpt['Actif'] !== 1) continue;
            $rel = array_values(array_filter(self::saisies($db, (int)$id), fn($r) => $r['_type'] === 'Releve'));
            $dern = $rel[0]['Date'] ?? null;
            $age = $dern ? (int)floor((time() - strtotime((string)$dern)) / 86400) : null;
            if ($age === null || $age > $jours) $L[] = ['cpt' => $cpt, 'date' => $dern, 'age' => $age];
        }
        usort($L, fn($a, $b) => ($b['age'] ?? PHP_INT_MAX) <=> ($a['age'] ?? PHP_INT_MAX));
        $quoi = $type ? ' ' . self::deType($type) : '';
        if (!$L) return ['texte' => "Tous les compteurs$quoi" . ($site ? ' de ' . AssistantLangue::texte($site) : '') . " ont été relevés depuis moins de $jours jours." . self::lien(), 'trouve' => true];
        $txt = '**' . count($L) . '** compteur' . (count($L) > 1 ? 's' : '') . $quoi . " sans relevé depuis plus de $jours jours :";
        foreach (array_slice($L, 0, 20) as $l) {
            $txt .= "\n- " . self::nomCompteur($l['cpt']) . ' — ' . ($l['date'] ? 'dernier relevé le ' . AssistantSupervision::dateFr((string)$l['date']) . ' (il y a ' . $l['age'] . ' jours)' : 'jamais relevé');
        }
        if (count($L) > 20) $txt .= "\n- … et " . (count($L) - 20) . ' autres';
        return ['texte' => $txt . self::lien(), 'trouve' => true];
    }
}

<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka Connect — modèles d'équipements.
 *
 * Un modèle décrit les points utiles d'un équipement connu (adresse, unité,
 * échelle) et les règles d'alarme qui vont avec : on choisit le modèle dans la
 * connexion, « Découvrir » lit ces points dans l'appareil et les propose cochés.
 *
 * Les adresses Modbus sont écrites à la manière de la documentation (30064 =
 * registre d'entrée 3x0064, 10013 = entrée TOR 1x0013, 40132 = registre de
 * maintien 4x0132) : le pilote les reconnaît quelle que soit la numérotation
 * réglée dans la connexion.
 */

declare(strict_types=1);

final class ConnectModeles
{
    /**
     * Swegon GOLD RX/PX/CX/SD, versions E et F (régulation IQlogic), d'après
     * « GOLD E/F Modbus » de Swegon (programme 1.09 et suivants).
     * Les décimales des plages de la documentation donnent l'échelle :
     * « -55.00 à 125.00 °C » = valeur × 0,01 ; « 0.0 à 2000.0 Pa » = × 0,1.
     */
    private const GOLD = [
        'libelle' => 'Swegon GOLD RX/PX/CX/SD (versions E/F)',
        'protocole' => 'modbus',
        'reconnaitre' => '/swegon\s*gold|\bgold\b.*iq ?logic|iq ?logic/i',
        'parametres' => ['unite_defaut' => 1, 'base_adresse' => '0', 'delai_secondes' => 4],
        'aide' => 'Modbus TCP s\'active sur la CTA (menu Communication, ou page web en accès installateur). Unit id 1, port 502.',
        'points' => [
            // Températures
            ['nom' => 'Température air soufflé', 'code' => 'GOLD.SA_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['table' => 'input', 'registre' => 30064, 'type' => 'int16'], 'coefficient' => 0.01, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Température air repris', 'code' => 'GOLD.EA_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['table' => 'input', 'registre' => 30066, 'type' => 'int16'], 'coefficient' => 0.01, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Température extérieure', 'code' => 'GOLD.OUT_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['table' => 'input', 'registre' => 30073, 'type' => 'int16'], 'coefficient' => 0.01, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Consigne de soufflage', 'code' => 'GOLD.SA_TEMP_SP', 'nature' => 'consigne', 'unite' => '°C',
             'adresse' => ['table' => 'holding', 'registre' => 40132, 'type' => 'int16'], 'coefficient' => 0.01, 'decimales' => 1, 'coche' => true],
            // Débits et ventilateurs
            ['nom' => 'Débit air soufflé', 'code' => 'GOLD.SA_FLOW', 'nature' => 'mesure', 'unite' => 'l/s',
             'adresse' => ['table' => 'input', 'registre' => 30004, 'type' => 'uint16'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Débit air repris', 'code' => 'GOLD.EA_FLOW', 'nature' => 'mesure', 'unite' => 'l/s',
             'adresse' => ['table' => 'input', 'registre' => 30006, 'type' => 'uint16'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Ventilateur de soufflage', 'code' => 'GOLD.SA_FAN', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['table' => 'input', 'registre' => 30037, 'type' => 'uint16'], 'coefficient' => 0.01, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Ventilateur de reprise', 'code' => 'GOLD.EA_FAN', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['table' => 'input', 'registre' => 30038, 'type' => 'uint16'], 'coefficient' => 0.01, 'decimales' => 0, 'coche' => true],
            // Filtres
            ['nom' => 'Filtre soufflage — perte de charge', 'code' => 'GOLD.SA_FILTER', 'nature' => 'mesure', 'unite' => 'Pa',
             'adresse' => ['table' => 'input', 'registre' => 30027, 'type' => 'uint16'], 'coefficient' => 0.1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Filtre soufflage — limite d\'alarme', 'code' => 'GOLD.SA_FILTER_LIM', 'nature' => 'mesure', 'unite' => 'Pa',
             'adresse' => ['table' => 'input', 'registre' => 30028, 'type' => 'uint16'], 'coefficient' => 0.1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Filtre reprise — perte de charge', 'code' => 'GOLD.EA_FILTER', 'nature' => 'mesure', 'unite' => 'Pa',
             'adresse' => ['table' => 'input', 'registre' => 30029, 'type' => 'uint16'], 'coefficient' => 0.1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Filtre reprise — limite d\'alarme', 'code' => 'GOLD.EA_FILTER_LIM', 'nature' => 'mesure', 'unite' => 'Pa',
             'adresse' => ['table' => 'input', 'registre' => 30030, 'type' => 'uint16'], 'coefficient' => 0.1, 'decimales' => 0, 'coche' => false],
            // Récupération, chauffage
            ['nom' => 'Échangeur de récupération', 'code' => 'GOLD.HX_LEVEL', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['table' => 'input', 'registre' => 30091, 'type' => 'uint16'], 'coefficient' => 0.01, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Batterie chaude (régulation)', 'code' => 'GOLD.REHEAT_LEVEL', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['table' => 'input', 'registre' => 30094, 'type' => 'uint16'], 'coefficient' => 0.01, 'decimales' => 0, 'coche' => true],
            // États
            ['nom' => 'CTA en marche', 'code' => 'GOLD.RUN', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['table' => 'discrete', 'registre' => 10001, 'type' => 'bool'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Petite vitesse', 'code' => 'GOLD.LOW_SPEED', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['table' => 'discrete', 'registre' => 10003, 'type' => 'bool'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Grande vitesse', 'code' => 'GOLD.HIGH_SPEED', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['table' => 'discrete', 'registre' => 10004, 'type' => 'bool'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Échangeur en marche', 'code' => 'GOLD.HX_RUN', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['table' => 'discrete', 'registre' => 10017, 'type' => 'bool'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Dégivrage de l\'échangeur', 'code' => 'GOLD.HX_DEFROST', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['table' => 'discrete', 'registre' => 10019, 'type' => 'bool'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            // Alarmes de la CTA
            ['nom' => 'Alarme A (majeure) de la CTA', 'code' => 'GOLD.ALARM_A', 'nature' => 'alarme', 'unite' => '',
             'adresse' => ['table' => 'discrete', 'registre' => 10013, 'type' => 'bool'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Alarme A de la CTA', 'operateur' => 'egal', 'seuil' => 1, 'delaiMinutes' => 2, 'gravite' => 'majeure', 'creerDemande' => true]]],
            ['nom' => 'Alarme B (mineure) de la CTA', 'code' => 'GOLD.ALARM_B', 'nature' => 'alarme', 'unite' => '',
             'adresse' => ['table' => 'discrete', 'registre' => 10014, 'type' => 'bool'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Alarme B de la CTA (filtre, maintenance…)', 'operateur' => 'egal', 'seuil' => 1, 'delaiMinutes' => 10, 'gravite' => 'mineure', 'creerDemande' => false]]],
        ],
    ];


    /**
     * Onduleur à la norme UPS-MIB (RFC 1628) : Eaton, Socomec, Riello, Legrand, Schneider
     * Galaxy, Vertiv… presque tous la publient en plus de leur MIB propre.
     */
    private const ONDULEUR_RFC1628 = [
        'libelle' => 'Onduleur — norme UPS-MIB (RFC 1628 : Eaton, Socomec, Riello, Legrand…)',
        'protocole' => 'snmp',
        'reconnaitre' => '/^1\.3\.6\.1\.2\.1\.33\b|socomec|net ?vision|eaton|powerware|riello|netman|legrand|keor|vertiv|liebert|delta|cyberpower|ups-mib/i',
        'sonde' => '1.3.6.1.2.1.33.1.2.1.0',
        'parametres' => ['version' => 'v2c'],
        'aide' => 'Communauté de lecture souvent « public ». La plupart des cartes réseau d\'onduleurs publient cette norme.',
        'points' => [
            ['nom' => 'Source de la sortie', 'code' => 'UPS.OUT_SOURCE', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.4.1.0', 'etats' => '1=Autre;2=Aucune (sortie coupée);3=Secteur (normal);4=Bypass;5=Sur batterie;6=Survolteur;7=Dévolteur'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Onduleur sur batterie (coupure secteur)', 'operateur' => 'egal', 'seuil' => 5, 'delaiMinutes' => 1, 'gravite' => 'majeure', 'creerDemande' => false], ['nom' => 'Onduleur en bypass', 'operateur' => 'egal', 'seuil' => 4, 'delaiMinutes' => 10, 'gravite' => 'mineure', 'creerDemande' => true], ['nom' => 'Sortie de l\'onduleur coupée', 'operateur' => 'egal', 'seuil' => 2, 'delaiMinutes' => 1, 'gravite' => 'critique', 'creerDemande' => true]]],
            ['nom' => 'État des batteries', 'code' => 'UPS.BATT_STATUS', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.2.1.0', 'etats' => '1=Inconnu;2=Normal;3=Faible;4=Épuisées'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries faibles', 'operateur' => 'egal', 'seuil' => 3, 'delaiMinutes' => 2, 'gravite' => 'majeure', 'creerDemande' => true], ['nom' => 'Batteries épuisées', 'operateur' => 'egal', 'seuil' => 4, 'delaiMinutes' => 0, 'gravite' => 'critique', 'creerDemande' => true]]],
            ['nom' => 'Charge des batteries', 'code' => 'UPS.CHARGE', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.2.4.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries qui ne se rechargent pas', 'operateur' => 'inf', 'seuil' => 50, 'seuil2' => 60, 'delaiMinutes' => 240, 'gravite' => 'mineure', 'creerDemande' => true]]],
            ['nom' => 'Autonomie restante', 'code' => 'UPS.RUNTIME', 'nature' => 'mesure', 'unite' => 'min',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.2.3.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Autonomie inférieure à 10 min', 'operateur' => 'inf', 'seuil' => 10, 'seuil2' => 15, 'delaiMinutes' => 0, 'gravite' => 'majeure', 'creerDemande' => false]]],
            ['nom' => 'Temps passé sur batterie', 'code' => 'UPS.ON_BATT', 'nature' => 'mesure', 'unite' => 's',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.2.2.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Tension des batteries', 'code' => 'UPS.BATT_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.2.5.0'], 'coefficient' => 0.1, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Température des batteries', 'code' => 'UPS.BATT_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.2.7.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries trop chaudes (durée de vie réduite)', 'operateur' => 'sup', 'seuil' => 35, 'seuil2' => 32, 'delaiMinutes' => 60, 'gravite' => 'mineure', 'creerDemande' => true]]],
            ['nom' => 'Tension d\'entrée', 'code' => 'UPS.IN_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.3.3.1.3.1'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Fréquence d\'entrée', 'code' => 'UPS.IN_F', 'nature' => 'mesure', 'unite' => 'Hz',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.3.3.1.2.1'], 'coefficient' => 0.1, 'decimales' => 1, 'coche' => false],
            ['nom' => 'Tension de sortie', 'code' => 'UPS.OUT_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.4.4.1.2.1'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Courant de sortie', 'code' => 'UPS.OUT_I', 'nature' => 'mesure', 'unite' => 'A',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.4.4.1.3.1'], 'coefficient' => 0.1, 'decimales' => 1, 'coche' => false],
            ['nom' => 'Puissance de sortie', 'code' => 'UPS.OUT_P', 'nature' => 'mesure', 'unite' => 'W',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.4.4.1.4.1'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Charge de l\'onduleur', 'code' => 'UPS.LOAD', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.4.4.1.5.1'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Onduleur chargé à plus de 80 %', 'operateur' => 'sup', 'seuil' => 80, 'seuil2' => 75, 'delaiMinutes' => 15, 'gravite' => 'mineure', 'creerDemande' => false]]],
            ['nom' => 'Alarmes présentes', 'code' => 'UPS.ALARMS', 'nature' => 'alarme', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.2.1.33.1.6.1.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Alarme signalée par l\'onduleur', 'operateur' => 'sup', 'seuil' => 0, 'delaiMinutes' => 5, 'gravite' => 'mineure', 'creerDemande' => true]]],
        ],
    ];

    /** APC (Schneider) Smart-UPS / Symmetra : MIB PowerNet (cartes NMC). */
    private const ONDULEUR_APC = [
        'libelle' => 'Onduleur APC (Schneider) — MIB PowerNet',
        'protocole' => 'snmp',
        'reconnaitre' => '/^1\.3\.6\.1\.4\.1\.318\b|\bapc\b|smart-ups|symmetra|american power conversion/i',
        'sonde' => '1.3.6.1.4.1.318.1.1.1.2.1.1.0',
        'parametres' => ['version' => 'v1'],
        'aide' => 'Sur les cartes NMC récentes, SNMP v1 est désactivé par défaut : activez-le (lecture seule) dans la page web de la carte.',
        'points' => [
            ['nom' => 'État de l\'onduleur', 'code' => 'APC.OUT_STATUS', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.4.1.1.0', 'etats' => '1=Inconnu;2=Secteur (normal);3=Sur batterie;4=Survolteur;5=En veille programmée;6=Bypass logiciel;7=Arrêté;8=Redémarrage;9=Bypass manuel;10=Bypass sur défaut;11=En veille (retour secteur);12=Dévolteur'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Onduleur sur batterie (coupure secteur)', 'operateur' => 'egal', 'seuil' => 3, 'delaiMinutes' => 1, 'gravite' => 'majeure', 'creerDemande' => false], ['nom' => 'Onduleur en bypass sur défaut', 'operateur' => 'egal', 'seuil' => 10, 'delaiMinutes' => 0, 'gravite' => 'critique', 'creerDemande' => true], ['nom' => 'Onduleur arrêté', 'operateur' => 'egal', 'seuil' => 7, 'delaiMinutes' => 2, 'gravite' => 'majeure', 'creerDemande' => true]]],
            ['nom' => 'État des batteries', 'code' => 'APC.BATT_STATUS', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.2.1.1.0', 'etats' => '1=Inconnu;2=Normal;3=Faible;4=En défaut;5=Absentes'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries faibles', 'operateur' => 'egal', 'seuil' => 3, 'delaiMinutes' => 2, 'gravite' => 'majeure', 'creerDemande' => true], ['nom' => 'Batteries en défaut', 'operateur' => 'egal', 'seuil' => 4, 'delaiMinutes' => 0, 'gravite' => 'critique', 'creerDemande' => true]]],
            ['nom' => 'Batteries à remplacer', 'code' => 'APC.BATT_REPLACE', 'nature' => 'alarme', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.2.2.4.0', 'etats' => '1=Non;2=À remplacer'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries à remplacer', 'operateur' => 'egal', 'seuil' => 2, 'delaiMinutes' => 0, 'gravite' => 'mineure', 'creerDemande' => true]]],
            ['nom' => 'Charge des batteries', 'code' => 'APC.CHARGE', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.2.2.1.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries qui ne se rechargent pas', 'operateur' => 'inf', 'seuil' => 50, 'seuil2' => 60, 'delaiMinutes' => 240, 'gravite' => 'mineure', 'creerDemande' => true]]],
            ['nom' => 'Autonomie restante', 'code' => 'APC.RUNTIME', 'nature' => 'mesure', 'unite' => 'min',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.2.2.3.0'], 'coefficient' => 0.000166666666667, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Autonomie inférieure à 10 min', 'operateur' => 'inf', 'seuil' => 10, 'seuil2' => 15, 'delaiMinutes' => 0, 'gravite' => 'majeure', 'creerDemande' => false]]],
            ['nom' => 'Température des batteries', 'code' => 'APC.BATT_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.2.2.2.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries trop chaudes (durée de vie réduite)', 'operateur' => 'sup', 'seuil' => 35, 'seuil2' => 32, 'delaiMinutes' => 60, 'gravite' => 'mineure', 'creerDemande' => true]]],
            ['nom' => 'Tension d\'entrée', 'code' => 'APC.IN_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.3.2.1.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Fréquence d\'entrée', 'code' => 'APC.IN_F', 'nature' => 'mesure', 'unite' => 'Hz',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.3.2.4.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Tension de sortie', 'code' => 'APC.OUT_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.4.2.1.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Charge de l\'onduleur', 'code' => 'APC.LOAD', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.4.2.3.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Onduleur chargé à plus de 80 %', 'operateur' => 'sup', 'seuil' => 80, 'seuil2' => 75, 'delaiMinutes' => 15, 'gravite' => 'mineure', 'creerDemande' => false]]],
            ['nom' => 'Courant de sortie', 'code' => 'APC.OUT_I', 'nature' => 'mesure', 'unite' => 'A',
             'adresse' => ['oid' => '1.3.6.1.4.1.318.1.1.1.4.2.4.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
        ],
    ];

    /**
     * Socomec, carte NET VISION 7 : MIB propre (SOCOMECUPS7-MIB). Les codes d'état ne sont
     * pas publiés : la valeur brute est relevée, les alarmes passent par « Alarmes présentes ».
     */
    private const ONDULEUR_SOCOMEC7 = [
        'libelle' => 'Onduleur Socomec — NET VISION 7 (MIB Socomec)',
        'protocole' => 'snmp',
        'reconnaitre' => '/^1\.3\.6\.1\.4\.1\.4555\.1\.1\.7\b|netvision ?7|net vision 7/i',
        'sonde' => '1.3.6.1.4.1.4555.1.1.7.1.2.4.0',
        'parametres' => ['version' => 'v2c'],
        'aide' => 'Si la carte publie aussi la norme UPS-MIB, préférez le modèle « norme UPS-MIB » : ses états sont traduits.',
        'points' => [
            ['nom' => 'Source de la sortie', 'code' => 'SOC7.OUT_SOURCE', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.4.1.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'État des batteries', 'code' => 'SOC7.BATT_STATUS', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.2.1.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Charge des batteries', 'code' => 'SOC7.CHARGE', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.2.4.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Batteries qui ne se rechargent pas', 'operateur' => 'inf', 'seuil' => 50, 'seuil2' => 60, 'delaiMinutes' => 240, 'gravite' => 'mineure', 'creerDemande' => true]]],
            ['nom' => 'Autonomie restante', 'code' => 'SOC7.RUNTIME', 'nature' => 'mesure', 'unite' => 'min',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.2.3.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Autonomie inférieure à 10 min', 'operateur' => 'inf', 'seuil' => 10, 'seuil2' => 15, 'delaiMinutes' => 0, 'gravite' => 'majeure', 'creerDemande' => false]]],
            ['nom' => 'Temps passé sur batterie', 'code' => 'SOC7.ON_BATT', 'nature' => 'mesure', 'unite' => 's',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.2.2.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Tension des batteries', 'code' => 'SOC7.BATT_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.2.5.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Température des batteries', 'code' => 'SOC7.BATT_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.2.6.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Tension d\'entrée', 'code' => 'SOC7.IN_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.3.3.1.2.1'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Tension de sortie', 'code' => 'SOC7.OUT_V', 'nature' => 'mesure', 'unite' => 'V',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.4.4.1.2.1'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Charge de l\'onduleur', 'code' => 'SOC7.LOAD', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.4.4.1.4.1'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Onduleur chargé à plus de 80 %', 'operateur' => 'sup', 'seuil' => 80, 'seuil2' => 75, 'delaiMinutes' => 15, 'gravite' => 'mineure', 'creerDemande' => false]]],
            ['nom' => 'Alarmes présentes', 'code' => 'SOC7.ALARMS', 'nature' => 'alarme', 'unite' => '',
             'adresse' => ['oid' => '1.3.6.1.4.1.4555.1.1.7.1.6.1.0'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Alarme signalée par l\'onduleur', 'operateur' => 'sup', 'seuil' => 0, 'delaiMinutes' => 5, 'gravite' => 'mineure', 'creerDemande' => true]]],
        ],
    ];

    /**
     * Swegon GOLD par son interface web (Wi-Fi de la CTA, ou réseau sans Modbus) :
     * la page demande ses valeurs en POST à /sub/cgi/parameter.cgi, corps JSON
     * {"Request":{"Fields":["Value"],"Parameters":[…]}}, réponse
     * {"ReqResponse":{"Parameters":{"DS_SA_Temp":{"Value":22.68}}}}.
     * Relevé sur une GOLD (serveur web 1.22). Les débits sont dans l'unité réglée sur la CTA.
     */
    private const GOLD_WEB = [
        'libelle' => 'Swegon GOLD — interface web (Wi-Fi de la CTA)',
        'protocole' => 'rest',
        'reconnaitre' => '/swegon\s*gold/i',
        // Requête propre à cet équipement (capture du navigateur sans la page d'accueil) : adresse + corps.
        'signature' => '#/sub/cgi/parameter\.cgi\s.*"(DS_SA_Temp|SA_Flow|AL_List_Active_AB_AlrNum)"#s',
        'parametres' => ['mode' => 'liste', 'format' => 'json', 'url_liste' => '/sub/cgi/parameter.cgi', 'lecture_methode' => 'POST',
                         'lecture_type' => 'form', 'lecture_corps' => '{"Request":{"Fields":["Value"],"Parameters":{ids}}}',
                         'chemin_liste' => 'ReqResponse.Parameters', 'cle_valeur' => 'Value'],
        'aide' => 'Adresse http://192.168.234.1, identifiant de la page web de la CTA (« local » : lecture seule).',
        'points' => [
            ['nom' => 'Température air soufflé', 'code' => 'GOLDW.SA_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['id' => 'DS_SA_Temp', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Température air repris', 'code' => 'GOLDW.EA_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['id' => 'DS_EA_Temp', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Température extérieure', 'code' => 'GOLDW.OA_TEMP', 'nature' => 'mesure', 'unite' => '°C',
             'adresse' => ['id' => 'DS_OA_Internal_Temp', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Consigne de soufflage (régulation)', 'code' => 'GOLDW.SA_SP', 'nature' => 'consigne', 'unite' => '°C',
             'adresse' => ['id' => 'TR_SA_TempRegSet', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 1, 'coche' => true],
            ['nom' => 'Débit air soufflé', 'code' => 'GOLDW.SA_FLOW', 'nature' => 'mesure', 'unite' => '',
             'adresse' => ['id' => 'SA_Flow', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Débit air repris', 'code' => 'GOLDW.EA_FLOW', 'nature' => 'mesure', 'unite' => '',
             'adresse' => ['id' => 'EA_Flow', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Ventilateur de soufflage', 'code' => 'GOLDW.SA_FAN', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['id' => 'EC_SA_Master_PercentOut', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Ventilateur de reprise', 'code' => 'GOLDW.EA_FAN', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['id' => 'EC_EA_Master_PercentOut', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Échangeur rotatif', 'code' => 'GOLDW.RX', 'nature' => 'mesure', 'unite' => '%',
             'adresse' => ['id' => 'RX_PercentOut', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true],
            ['nom' => 'Pression gaine soufflage', 'code' => 'GOLDW.SA_PRESS', 'nature' => 'mesure', 'unite' => 'Pa',
             'adresse' => ['id' => 'PTH_SA_DuctPress', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Pression gaine reprise', 'code' => 'GOLDW.EA_PRESS', 'nature' => 'mesure', 'unite' => 'Pa',
             'adresse' => ['id' => 'PTH_EA_DuctPress', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
            ['nom' => 'Alarmes actives (A/B)', 'code' => 'GOLDW.ALARMS', 'nature' => 'alarme', 'unite' => '',
             'adresse' => ['id' => 'AL_List_Active_AB_AlrNum', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Alarme active sur la CTA', 'operateur' => 'sup', 'seuil' => 0, 'delaiMinutes' => 2, 'gravite' => 'majeure', 'creerDemande' => true]]],
            ['nom' => 'Avertissements actifs', 'code' => 'GOLDW.WARNINGS', 'nature' => 'alarme', 'unite' => '',
             'adresse' => ['id' => 'AL_List_Active_Warn_Num', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => true,
             'regles' => [['nom' => 'Avertissement de la CTA (filtre, entretien…)', 'operateur' => 'sup', 'seuil' => 0, 'delaiMinutes' => 30, 'gravite' => 'mineure', 'creerDemande' => false]]],
            ['nom' => 'Mode de fonctionnement (code)', 'code' => 'GOLDW.MODE', 'nature' => 'etat', 'unite' => '',
             'adresse' => ['id' => 'OL_CommUserSet', 'chemin' => 'Value'], 'coefficient' => 1, 'decimales' => 0, 'coche' => false],
        ],
    ];

    /** @return array<string, array> clé => modèle */
    public static function tous(): array
    {
        // L'ordre compte pour « Reconnaître » : la norme d'abord (états traduits), puis les MIB propres.
        return ['swegon_gold' => self::GOLD, 'swegon_gold_web' => self::GOLD_WEB, 'onduleur_rfc1628' => self::ONDULEUR_RFC1628,
                'onduleur_apc' => self::ONDULEUR_APC, 'onduleur_socomec7' => self::ONDULEUR_SOCOMEC7];
    }

    public static function modele(string $cle): ?array
    {
        return self::tous()[$cle] ?? null;
    }

    /** Options d'un champ « modèle » pour un protocole : [['', 'Aucun'], [clé, libellé], …]. */
    public static function options(string $protocole, bool $avecAuto = false): array
    {
        $o = $avecAuto ? [['auto', 'Reconnaître automatiquement'], ['', 'Aucun (OID saisis à la main)']] : [['', 'Aucun (adresses saisies à la main)']];
        foreach (self::tous() as $k => $m) if ($m['protocole'] === $protocole) $o[] = [$k, $m['libelle']];
        return $o;
    }

    /** Modèle reconnu à une requête typique (adresse + corps), pour un protocole. */
    public static function reconnaitreRequete(string $url, string $corps, string $protocole): ?string
    {
        foreach (self::tous() as $k => $m) {
            if ($m['protocole'] === $protocole && !empty($m['signature']) && preg_match($m['signature'], $url . ' ' . $corps)) return $k;
        }
        return null;
    }

    /** Modèle reconnu d'après ce que l'appareil dit de lui (titre de sa page, nom BACnet…), ou null. */
    public static function reconnaitre(string $texte, string $protocole): ?string
    {
        if (trim($texte) === '') return null;
        foreach (self::tous() as $k => $m) {
            if ($m['protocole'] === $protocole && preg_match($m['reconnaitre'], $texte)) return $k;
        }
        return null;
    }

    /** « 3=Secteur;5=Sur batterie » + 5 → « Sur batterie ». */
    public static function libelleEtat(string $etats, $n): ?string
    {
        foreach (preg_split('/[;\n]/', $etats) ?: [] as $paire) {
            if (preg_match('/^\s*(-?\d+)\s*=\s*(.+?)\s*$/u', $paire, $m) && (float)$m[1] == (float)$n) return mb_substr($m[2], 0, 80);
        }
        return null;
    }

    /** Points d'un modèle au format de la découverte (sans valeur lue). */
    public static function points(string $cle): array
    {
        $m = self::modele($cle);
        if (!$m) return [];
        $out = [];
        foreach ($m['points'] as $p) {
            $out[] = ['nom' => $p['nom'], 'code' => $p['code'], 'nature' => $p['nature'], 'unite' => $p['unite'],
                      'adresse' => $p['adresse'], 'coefficient' => $p['coefficient'], 'decimales' => $p['decimales'],
                      'coche' => !empty($p['coche']), 'regles' => $p['regles'] ?? [], 'ecriture' => $p['nature'] === 'consigne',
                      'modele' => $cle];
        }
        return $out;
    }

    /** Règles d'alarme du point de code $code d'un modèle du protocole donné (le premier qui le connaît). */
    public static function reglesDuCode(string $code, string $protocole, string $prefere = ''): array
    {
        $ordre = self::tous();
        if ($prefere !== '' && isset($ordre[$prefere])) $ordre = [$prefere => $ordre[$prefere]] + $ordre;
        foreach ($ordre as $m) {
            if ($m['protocole'] !== $protocole) continue;
            foreach ($m['points'] as $p) if ($p['code'] === $code) return $p['regles'] ?? [];
        }
        return [];
    }
}

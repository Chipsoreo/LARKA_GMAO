<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * Larka — Routes : Maintenance
 *
 * Actions : interventions (CRUD), import_interventions, interv_autonumero, valider_intervention,
 *           archiver_intervention, contrats (CRUD), plans_maintenance (CRUD :
 *           plans préventifs et de contrôle réglementaire)
 */

// ── Interventions ─────────────────────────────────────────────────────────────
if ($action === 'interv_autonumero' && $method === 'GET') {
    // Seuls ceux qui créent des interventions ont besoin du prochain numéro.
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    json_ok(['numero' => $db->generateInterventionNumero()]);
}

if ($action === 'modifier_date_prevue' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $body = get_body();
    $db->modifierDateInterventionPrevue($id, $body['nouvelleDate'] ?? '', $body['qui'] ?? '', $body['raison'] ?? '');
    json_ok('OK');
}

if ($action === 'realiser_prevue' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $db->realiserInterventionPrevue($id, $user['Login']);
    json_ok('OK');
}

// CES ROUTES DE LECTURE N'ÉTAIENT GARDÉES QUE PAR require_auth().
// La route « interventions » exige require_lecture(… 'interventions' …), mais
// « interventions_prevues », « interventions_archivees » et
// « facture_interventions » renvoyaient les MÊMES fiches (i.* : montants,
// prestataire, nom/téléphone/e-mail de l'agent, commentaires internes) à
// n'importe quel compte connecté — demandeur compris. Reproduit sur une
// instance de test : 403 sur « interventions », 200 avec toutes les données
// sur les trois autres. Même garde que la route principale désormais.
if ($action === 'interventions_prevues' && $method === 'GET') {
    $user = require_auth();
    require_lecture($user, ['Admin','Gestionnaire','Visionneur'], 'interventions', $db);
    json_ok($db->getInterventionsPrevues());
}

if ($action === 'valider_intervention' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $body = get_body();
    $commentaire     = trim((string)($body['commentaire']     ?? ''));
    $cloturerDemande = !empty($body['cloturer_demande']);

    // ── Pré-requis : les champs CBDC/CHMA + dates doivent déjà être renseignés
    //    sur l'intervention (saisis via le formulaire d'édition), SAUF si la
    //    case « pas de suivi administratif » a été cochée. On garde-fou côté
    //    serveur pour empêcher une clôture si le client a contourné le bouton
    //    (qui est lui-même masqué tant que ces champs sont vides).
    $interv = $db->getInterventionById($id);
    if (!$interv) json_error('Intervention introuvable.', 404);

    $typeBudget    = trim((string)($interv['TypeBudget']      ?? ''));   // CBDC / CHMA / autre
    $dateRea       = trim((string)($interv['DateRealisation'] ?? ''));
    $dateEnvoiMail = trim((string)($interv['DateEnvoiMail']   ?? ''));

    // Dispense : la case « Pas de suivi administratif » a été cochée sur la
    // fiche (intervention sans bon de commande, sans mail prestataire…). Dans
    // ce cas on n'exige aucun des 3 champs ci-dessus.
    $sansSuiviAdmin = !empty($interv['SansSuiviAdmin']);

    if (!$sansSuiviAdmin) {
        $manquants = [];
        if ($typeBudget    === '') $manquants[] = 'CBDC / CHMA';
        if ($dateRea       === '') $manquants[] = 'Date de réalisation';
        if ($dateEnvoiMail === '') $manquants[] = 'Date envoi mail';
        if ($manquants) {
            json_error('Clôture impossible : champs manquants sur l\'intervention — ' . implode(', ', $manquants) . '. Éditez l\'intervention pour les renseigner, ou cochez « Pas de suivi administratif » si elle n\'en nécessite pas.');
        }
    }

    // 1) Marquer l'intervention comme Validée (= clôturée par le gestionnaire)
    $db->validerIntervention($id);

    // 2) Si un commentaire est fourni, le concaténer au champ Commentaire
    //    existant de l'intervention (sans écraser un éventuel commentaire saisi
    //    lors de l'édition). Format : ligne datée + login + message.
    if ($commentaire !== '') {
        $existant = trim((string)($interv['Commentaire'] ?? ''));
        $ligne = '[Clôture ' . date('d/m/Y H:i') . ' — ' . ($user['Login'] ?? '?') . '] ' . $commentaire;
        $nouveau = $existant === '' ? $ligne : ($existant . "\n\n" . $ligne);
        $db->execute(
            "UPDATE Interventions SET Commentaire=:c, UpdatedAt=:dt, UpdatedBy=:by WHERE Id=:id",
            ['c' => $nouveau, 'dt' => date('Y-m-d H:i:s'), 'by' => $user['Login'], 'id' => $id]
        );
    }

    // 3) Si l'intervention est liée à une demande et que le client a demandé
    //    la clôture conjointe, on passe la demande en "Traité" avec le même
    //    commentaire visible côté demandeur (CommentaireAdmin).
    $demandeCloturee = false;
    if ($cloturerDemande) {
        $demandeId = (int)($interv['DemandeId'] ?? 0);
        if ($demandeId > 0) {
            // On ne ré-clôture pas une demande déjà Traitée/Refusée
            $row = $db->fetchOne("SELECT Statut, CommentaireAdmin FROM DemandesIntervention WHERE Id=:id", ['id' => $demandeId]);
            if ($row && !in_array($row['Statut'] ?? '', ['Traité','Refusé'], true)) {
                // On préserve un éventuel commentaire admin existant
                $existant = trim((string)($row['CommentaireAdmin'] ?? ''));
                $msg = $commentaire !== ''
                    ? $commentaire
                    : 'Intervention terminée.';
                // Référence au bon pour traçabilité côté demandeur. Sur une
                // intervention dispensée de suivi administratif, il n'y a pas
                // de bon à citer : on n'ajoute rien plutôt qu'un « (envoyé le ) ».
                $refBon = '';
                if ($typeBudget !== '') {
                    $refBon = $typeBudget . ($dateEnvoiMail !== '' ? ' (envoyé le ' . $dateEnvoiMail . ')' : '');
                }
                $entete = '[Clôture ' . date('d/m/Y H:i') . ' — ' . ($user['Login'] ?? '?')
                        . ($refBon !== '' ? ' — ' . $refBon : '') . ']';
                $ligne = $entete . ' ' . $msg;
                $nouveau = $existant === '' ? $ligne : ($existant . "\n\n" . $ligne);
                $db->execute(
                    "UPDATE DemandesIntervention SET Statut='Traité', CommentaireAdmin=:c, DateTraitement=:dt WHERE Id=:id",
                    ['c' => $nouveau, 'dt' => date('Y-m-d H:i:s'), 'id' => $demandeId]
                );
                $demandeCloturee = true;
            }
        }
    }

    json_ok(['demandeCloturee' => $demandeCloturee]);
}

// Prise en charge : passe l'intervention en "En cours" et remplit l'agent avec l'utilisateur courant
if ($action === 'prise_en_charge_intervention' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $interv = $db->getInterventionById($id);
    if (!$interv) json_error('Intervention introuvable.', 404);

    $nomAgent    = trim($user['Nom'] ?? '');
    $prenomAgent = trim($user['Prenom'] ?? '');
    $telAgent    = trim($user['TelMobile'] ?? $user['TelPro'] ?? $user['Tel'] ?? '');
    $emailAgent  = trim($user['Email'] ?? '');

    $db->execute(
        "UPDATE Interventions SET AgentNom = :nom, AgentPrenom = :prenom, AgentTel = :tel, AgentEmail = :email, UpdatedAt = :dt, UpdatedBy = :by WHERE Id = :id",
        [
            'nom'    => $nomAgent,
            'prenom' => $prenomAgent,
            'tel'    => $telAgent,
            'email'  => $emailAgent,
            'dt'     => date('Y-m-d H:i:s'),
            'by'     => $user['Login'],
            'id'     => $id,
        ]
    );

    // Si liée à une demande, passer la demande en "En cours"
    if (!empty($interv['DemandeId'])) {
        $db->execute("UPDATE DemandesIntervention SET Statut='En cours' WHERE Id=:id AND Statut='Nouveau'", ['id' => (int)$interv['DemandeId']]);
    }

    json_ok('OK');
}

// ── Déléguer une intervention à un autre agent (avec historique) ─────────────
if ($action === 'deleguer_intervention' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $interv = $db->getInterventionById($id);
    if (!$interv) json_error('Intervention introuvable.', 404);

    $body = get_body();
    $nouveauNom    = trim($body['agentNom'] ?? '');
    $nouveauPrenom = trim($body['agentPrenom'] ?? '');
    $nouveauTel    = trim($body['agentTel'] ?? '');
    $nouveauEmail  = trim($body['agentEmail'] ?? '');
    $motif         = trim($body['motif'] ?? '');

    if (!$nouveauNom) json_error('Le nom du nouvel agent est obligatoire.');

    // Historique dans le commentaire
    $ancienAgent = trim(($interv['AgentPrenom'] ?? '') . ' ' . ($interv['AgentNom'] ?? ''));
    $nouveauAgent = trim("$nouveauPrenom $nouveauNom");
    $parQui = trim(($user['Prenom'] ?? '') . ' ' . ($user['Nom'] ?? ''));
    $dateDelegation = date('d/m/Y H:i');

    $histoEntry = "[Délégation $dateDelegation] $ancienAgent → $nouveauAgent par $parQui" . ($motif ? " — Motif : $motif" : '');
    $commentaire = trim(($interv['Commentaire'] ?? '') . "\n" . $histoEntry);

    $db->execute(
        "UPDATE Interventions SET AgentNom=:nom, AgentPrenom=:prenom, AgentTel=:tel, AgentEmail=:email, Commentaire=:com, UpdatedAt=:dt, UpdatedBy=:by WHERE Id=:id",
        [
            'nom'    => $nouveauNom,
            'prenom' => $nouveauPrenom,
            'tel'    => $nouveauTel,
            'email'  => $nouveauEmail,
            'com'    => $commentaire,
            'dt'     => date('Y-m-d H:i:s'),
            'by'     => $user['Login'],
            'id'     => $id,
        ]
    );

    json_ok(['message' => "Intervention déléguée à $nouveauAgent."]);
}

// ── Délaisser une intervention (retirer la prise en charge) ─────────────────
if ($action === 'delaisser_intervention' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $interv = $db->getInterventionById($id);
    if (!$interv) json_error('Intervention introuvable.', 404);

    $ancienAgent = trim(($interv['AgentPrenom'] ?? '') . ' ' . ($interv['AgentNom'] ?? ''));
    $parQui = trim(($user['Prenom'] ?? '') . ' ' . ($user['Nom'] ?? ''));
    $dateDel = date('d/m/Y H:i');

    $histoEntry = "[Délaissée $dateDel] $ancienAgent a été retiré par $parQui";
    $commentaire = trim(($interv['Commentaire'] ?? '') . "\n" . $histoEntry);

    // On retire l'agent mais on NE CHANGE PAS le statut : si l'interv est "En cours",
    // "Planifiée", "Validée"…, elle reste dans ce statut. L'historique reste dans le commentaire.
    $db->execute(
        "UPDATE Interventions SET AgentNom='', AgentPrenom='', AgentTel='', AgentEmail='', Commentaire=:com, UpdatedAt=:dt, UpdatedBy=:by WHERE Id=:id",
        [
            'com' => $commentaire,
            'dt'  => date('Y-m-d H:i:s'),
            'by'  => $user['Login'],
            'id'  => $id,
        ]
    );

    json_ok('OK');
}

if ($action === 'archiver_intervention' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $db->archiverIntervention($id);
    json_ok('OK');
}

if ($action === 'interventions_archivees' && $method === 'GET') {
    $user = require_auth();
    require_lecture($user, ['Admin','Gestionnaire','Visionneur'], 'interventions', $db);
    json_ok($db->getInterventionsArchivees());
}

if ($action === 'interventions') {
    $user = require_auth(); require_lecture($user, ['Admin','Gestionnaire','Visionneur'], 'interventions', $db);
    if ($method==='GET') {
        // FIX PERFS : pagination opt-in. Si le client envoie ?paginated=1,
        // on retourne {items, total, limit, offset} ; sinon, comportement
        // legacy (toute la liste) — pour ne pas casser le frontend existant.
        if (!empty($_GET['paginated'])) {
            $limit   = isset($_GET['limit'])  ? (int)$_GET['limit']  : 100;
            $offset  = isset($_GET['offset']) ? (int)$_GET['offset'] : 0;
            $filters = [];
            if (!empty($_GET['statut']))    $filters['statut']    = $_GET['statut'];
            if (!empty($_GET['assignee']))  $filters['assignee']  = (int)$_GET['assignee'];
            if (!empty($_GET['bien_id']))   $filters['bien_id']   = (int)$_GET['bien_id'];
            json_ok($db->getInterventionsPaginated($limit, $offset, $filters));
        } else {
            json_ok($db->getAllInterventions());
        }
    }
    // L'ÉCRITURE N'ÉTAIT GARDÉE QUE PAR require_lecture().
    // Un visionneur — et un demandeur à qui l'onglet avait été ouvert en
    // consultation — pouvait créer, modifier et SUPPRIMER des interventions
    // (avec leurs documents, lignes de stock et devis). require_lecture() est
    // une garde de lecture seule (voir api/index.php) : l'écriture exige la
    // gestion, comme partout ailleurs.
    require_role($user, ['Admin','Gestionnaire']);
    if ($method==='POST') {
        $b = get_body();
        $nouvelId = $db->addIntervention($b, $user['Login']);
        // Cases complémentaires de la fiche (fusionnées : une case absente n'est pas effacée).
        if (is_array($b['champsPerso'] ?? null)) $db->setChampsPersoValeurs('interventions', $nouvelId, $b['champsPerso']);
        json_ok(['id' => $nouvelId]);
    }
    if ($method==='PUT') {
        $b = get_body();
        $db->updateIntervention($id, $b, $user['Login']);
        if (is_array($b['champsPerso'] ?? null)) $db->setChampsPersoValeurs('interventions', $id, $b['champsPerso']);
        json_ok('OK');
    }
    if ($method==='DELETE') {
        // Raison optionnelle de la suppression (saisie côté UI). Comme la
        // ligne est physiquement supprimée, on garde une trace dans le log
        // applicatif (PHP error_log → généralement /var/log/php-fpm/error.log
        // ou stderr selon SAPI). Ça suffit pour répondre à un futur "pourquoi
        // cette intervention a-t-elle été supprimée ?" sans introduire une
        // table d'historique dédiée.
        $body = get_body();
        $raison = trim((string)($body['raison'] ?? ''));
        if ($raison !== '') {
            $interv = $db->getInterventionById($id);
            $numero = $interv['Numero'] ?? ('#' . $id);
            error_log(sprintf(
                '[INTERV-DELETE] %s | id=%d numero=%s par=%s | raison: %s',
                date('Y-m-d H:i:s'),
                $id,
                $numero,
                $user['Login'] ?? '?',
                substr($raison, 0, 500)
            ));
        }
        $db->deleteIntervention($id, $user['Login']);
        json_ok('OK');
    }
}

// ── Import d'interventions (Excel / CSV lu par le navigateur) ────────────────
// Curatives, préventives, contrôles réglementaires, divers : voir
// api/ImportInterventions.php. dryRun : aperçu sans rien modifier.
if ($action === 'import_interventions') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    if ($method !== 'POST') json_error('Méthode invalide.', 405);
    @ini_set('memory_limit', '512M');
    @set_time_limit(300);
    require_once __DIR__ . '/../ImportInterventions.php';
    try {
        json_ok((new ImportInterventions($db, (string)$user['Login']))->executer(get_body()));
    } catch (\InvalidArgumentException $e) {
        json_error($e->getMessage(), 400);
    }
}

// ── Plans préventifs et de contrôle réglementaire ───────────────────────────
// Un plan prévoit plusieurs passages du même genre dans l'année ; chaque passage
// est une intervention (voir Database::planSynchroniser). Lecture : mêmes
// droits que les interventions, dont ils font partie ; écriture : gestion.
if ($action === 'plans_maintenance') {
    $user = require_auth(); require_lecture($user, ['Admin','Gestionnaire','Visionneur'], 'interventions', $db);
    if ($method === 'GET') {
        $nature = isset($_GET['nature']) ? (string)$_GET['nature'] : null;
        if ($nature !== null && $nature !== '' && !in_array($nature, Database::PLAN_NATURES, true)) json_error('Nature inconnue.', 400);
        if ($id) {
            $plan = $db->getPlanMaintenance($id);
            if (!$plan) json_error('Plan introuvable.', 404);
            json_ok($plan);
        }
        json_ok($db->getPlansMaintenance($nature, isset($_GET['annee']) ? (int)$_GET['annee'] : null));
    }
    require_role($user, ['Admin','Gestionnaire']);
    try {
        if ($method === 'POST')   json_ok(['id' => $db->addPlanMaintenance(get_body(), $user['Login'])]);
        if ($method === 'PUT')    { if (!$id) json_error('Plan manquant.', 400); $db->updatePlanMaintenance($id, get_body(), $user['Login']); json_ok('OK'); }
        if ($method === 'DELETE') {
            if (!$id) json_error('Plan manquant.', 400);
            [$sup, $gardes] = $db->deletePlanMaintenance($id, $user['Login']);
            json_ok(['supprimes' => $sup, 'gardes' => $gardes]);
        }
    } catch (\InvalidArgumentException $e) {
        json_error($e->getMessage(), 400);
    }
    json_error('Méthode non prise en charge.', 405);
}

// ── Devis interventions ──────────────────────────────────────────────────────
if ($action === 'interv_devis') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $intervId = isset($_GET['interv_id']) ? (int)$_GET['interv_id'] : 0;
    if ($method==='GET')    json_ok($db->getDevisIntervention($intervId));
    if ($method==='POST')   json_ok(['id' => $db->addDevisIntervention($intervId, get_body())]);
    if ($method==='PUT')    { $db->updateDevisIntervention($id, get_body()); json_ok('OK'); }
    if ($method==='DELETE') { $db->deleteDevisIntervention($id); json_ok('OK'); }
}

/**
 * Contrôle serveur d'une part de facture ventilée sur une intervention
 * (api/FacturesVentilation.php) : montant lisible au centime, et pour une
 * facture Chorus Pro, signe de la facture et somme jamais supérieure au TTC.
 * Rend le corps avec le montant normalisé ; coupe la requête sinon.
 */
if (!function_exists('_facture_ventilation_controlee')) {
    function _facture_ventilation_controlee(Database $db, array $body, ?int $ligneId, ?int $intervId = null): array {
        require_once __DIR__ . '/../FacturesVentilation.php';
        $fid = (int)($body['factureId'] ?? 0);
        if ($fid <= 0) {
            // Facture créée à la volée : ses montants doivent être lisibles.
            [$body, $err] = FacturesVentilation::corpsModification([], $body);
            if ($err !== null) json_error($err, 400);
            $c = Montant::centimes($body['montantLigne'] ?? 0);
            if ($c === null) json_error('Montant pour cette intervention invalide.', 400);
            $body['montantLigne'] = Montant::euros($c);
            return $body;
        }
        $f = $db->getFactureById($fid);
        if (!$f) json_error('Facture introuvable.', 404);
        // Rattacher une intervention déjà liée revient à modifier SA ligne : même contrôle, sa part actuelle exclue.
        if ($ligneId === null && $intervId !== null) {
            $ex = $db->fetchOne('SELECT Id FROM FactureInterventions WHERE FactureId = :f AND InterventionId = :i', ['f' => $fid, 'i' => $intervId]);
            if ($ex) $ligneId = (int)($ex['Id'] ?? $ex['id']);
        }
        [$c, $err] = FacturesVentilation::controlerPart($db, $f, $body['montantLigne'] ?? 0, $ligneId);
        if ($err !== null) json_error($err, 422);
        $body['montantLigne'] = Montant::euros($c);
        return $body;
    }
}

// ── Factures (regroupement d'interventions) ──────────────────────────────────
// Une facture (CBDC/CHMA, n° EJ, date EJ, montant) peut regrouper plusieurs
// interventions. Le rattachement se pilote depuis la fiche intervention via
// l'action interv_factures (cf. plus bas).
if ($action === 'facture_autonumero' && $method === 'GET') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    json_ok(['numero' => $db->generateFactureNumero()]);
}

if ($action === 'factures') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire','Visionneur']);
    if ($method==='GET')    json_ok($db->getAllFactures());
    if ($method==='POST')   { require_role($user, ['Admin','Gestionnaire']); json_ok(['id' => $db->addFacture(get_body(), $user['Login'])]); }
    if ($method==='PUT')    {
        require_role($user, ['Admin','Gestionnaire']);
        // Facture importée de Chorus Pro : numéro, montants, fournisseur et date font foi
        // (relus sur Chorus) et ne se modifient pas depuis le navigateur.
        require_once __DIR__ . '/../FacturesVentilation.php';
        $fAct = $id ? $db->getFactureById((int)$id) : null;
        if (!$fAct) json_error('Facture introuvable.', 404);
        [$corps, $errF, $ignores] = FacturesVentilation::corpsModification($fAct, get_body());
        if ($errF !== null) json_error($errF, 400);
        // Champ absent du corps : valeur actuelle. La fiche d'intervention modifie l'en-tête de la
        // facture sans envoyer son commentaire : il était effacé à chaque fois.
        foreach (['numero' => 'Numero', 'typeBudget' => 'TypeBudget', 'numeroEJ' => 'NumeroEJ', 'dateEJ' => 'DateEJ',
                  'montantHT' => 'MontantHT', 'montantTTC' => 'MontantTTC', 'fournisseur' => 'Fournisseur',
                  'dateFacture' => 'DateFacture', 'commentaire' => 'Commentaire'] as $_k => $_col) {
            if (!array_key_exists($_k, $corps)) $corps[$_k] = $fAct[$_col] ?? $fAct[strtolower($_col)] ?? null;
        }
        if ($ignores && class_exists('SecurityLog')) {
            SecurityLog::audit('facture_chorus_modif_refusee', ['login' => (string)($user['Login'] ?? ''), 'role' => (string)($user['Role'] ?? ''),
                'target_action' => 'facture #' . (int)$id, 'success' => false, 'reason' => 'montants Chorus Pro non modifiables']);
        }
        $db->updateFacture($id, $corps, $user['Login']);
        json_ok($ignores ? ['message' => 'Les montants, le numéro, le fournisseur et la date d\'une facture Chorus Pro ne se modifient pas : ils ont été conservés.'] : 'OK');
    }
    if ($method==='DELETE') { require_role($user, ['Admin','Gestionnaire']); $db->deleteFacture($id, $user['Login']); json_ok('OK'); }
}

// ── Service fait d'une facture, déduit de ses interventions ──────────────────
// GET  : état (interventions rattachées, terminées, constatation).
// POST : constater — { date (AAAA-MM-JJ, défaut aujourd'hui), motif }. Si une
//        intervention n'est pas terminée, le motif est exigé : Larka avertit,
//        il ne bloque pas.
// DELETE : annuler une constatation — motif exigé, tracé.
// Rien n'est envoyé à Chorus Pro : le traitement de la facture y reste libre.
if ($action === 'facture_service_fait') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $fid = (int)($_GET['facture_id'] ?? 0);
    $etat = $fid > 0 ? $db->etatServiceFait($fid) : null;
    if (!$etat) json_error('Facture introuvable.', 404);
    $trace = function (string $quoi, string $motif) use ($user, $etat) {
        if (class_exists('SecurityLog')) SecurityLog::audit('service_fait', ['login' => (string)($user['Login'] ?? ''), 'role' => (string)($user['Role'] ?? ''),
            'action' => $quoi, 'target_action' => 'facture ' . $etat['numero'] . ' (#' . $etat['facture_id'] . ')', 'reason' => mb_substr($motif, 0, 200), 'success' => true]);
    };
    if ($method === 'GET') json_ok($etat);
    if ($method === 'POST') {
        $b = get_body();
        $motif = mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]/u', ' ', (string)($b['motif'] ?? ''))), 0, 500);
        $date = (string)($b['date'] ?? date('Y-m-d'));
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !checkdate((int)substr($date, 5, 2), (int)substr($date, 8, 2), (int)substr($date, 0, 4))) json_error('Date invalide.', 400);
        if ($date > date('Y-m-d')) json_error('Le service fait ne peut pas être daté dans le futur.', 400);
        if ($etat['etat'] === 'constate') json_error('Service fait déjà constaté le ' . $etat['date'] . ' par ' . $etat['par'] . '.', 409);
        if ($etat['etat'] !== 'pret' && $motif === '') {
            json_error($etat['nb'] === 0
                ? 'Aucune intervention n\'est rattachée à cette facture : indiquez un motif pour constater le service fait quand même.'
                : ($etat['nb'] - $etat['terminees']) . ' intervention(s) non terminée(s) : indiquez un motif pour constater le service fait quand même.', 400);
        }
        $db->constaterServiceFait($fid, $date, (string)($user['Login'] ?? ''), $motif);
        $trace('constater', $motif);
        json_ok($db->etatServiceFait($fid));
    }
    if ($method === 'DELETE') {
        $motif = mb_substr(trim((string)($_GET['motif'] ?? (get_body()['motif'] ?? ''))), 0, 500);
        if ($motif === '') json_error('Indiquez le motif de l\'annulation.', 400);
        if ($etat['etat'] !== 'constate') json_error('Aucun service fait constaté sur cette facture.', 400);
        $db->annulerServiceFait($fid, (string)($user['Login'] ?? ''));
        $trace('annuler', $motif);
        json_ok($db->etatServiceFait($fid));
    }
}

// Interventions rattachées à une facture (vue détail / regroupement)
if ($action === 'facture_interventions' && $method === 'GET') {
    // Même périmètre que la route « factures » (identifiant séquentiel :
    // sans garde, toutes les factures étaient énumérables).
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire','Visionneur']);
    $factureId = isset($_GET['facture_id']) ? (int)$_GET['facture_id'] : 0;
    json_ok($db->getInterventionsForFacture($factureId));
}

// ── Rattachement facture ↔ intervention (depuis la fiche intervention) ───────
if ($action === 'interv_factures') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $intervId = isset($_GET['interv_id']) ? (int)$_GET['interv_id'] : 0;
    if ($method==='GET')    json_ok($db->getFacturesIntervention($intervId));
    if ($method==='POST')   {
        $body = get_body();
        // Trace l'auteur pour la facture créée à la volée (champ technique).
        $body['__login'] = $user['Login'] ?? '';
        if (!$db->fetchOne('SELECT Id FROM Interventions WHERE Id = :id', ['id' => $intervId])) json_error('Intervention introuvable.', 404);
        $body = _facture_ventilation_controlee($db, $body, null, $intervId);
        json_ok(['id' => $db->attachFactureToIntervention($intervId, $body)]);
    }
    if ($method==='PUT')    {
        if ($id === null) json_error('Identifiant de liaison manquant.');
        $lien = $db->fetchOne('SELECT FactureId, InterventionId, Libelle FROM FactureInterventions WHERE Id = :id', ['id' => (int)$id]);
        // La ligne doit appartenir à l'intervention de l'URL (pas de modification d'une ligne quelconque par son Id).
        if (!$lien || (int)($lien['InterventionId'] ?? $lien['interventionid'] ?? 0) !== $intervId) json_error('Liaison introuvable.', 404);
        $body = get_body();
        // Libellé absent du corps (la fiche d'intervention n'envoie que le montant) : conservé, plus effacé.
        if (!array_key_exists('libelle', $body)) $body['libelle'] = (string)($lien['Libelle'] ?? $lien['libelle'] ?? '');
        $body['factureId'] = (int)($lien['FactureId'] ?? $lien['factureid'] ?? 0);
        $body = _facture_ventilation_controlee($db, $body, (int)$id);
        $db->updateFactureLigne($id, $body); json_ok('OK');
    }
    if ($method==='DELETE') {
        if ($id === null) json_error('Identifiant de liaison manquant.');
        $lien = $db->fetchOne('SELECT InterventionId FROM FactureInterventions WHERE Id = :id', ['id' => (int)$id]);
        if (!$lien || (int)($lien['InterventionId'] ?? $lien['interventionid'] ?? 0) !== $intervId) json_error('Liaison introuvable.', 404);
        $db->detachFactureLigne($id); json_ok('OK');
    }
}

// Lier une facture (existante OU nouvelle) à une intervention CHOISIE — qui peut
// être la fiche courante ou une autre. Couvre les deux usages du bouton
// « Ajouter une intervention » : faire rejoindre cette intervention à une
// facturation existante, ou rattacher une autre intervention à une facturation
// de cette fiche.
if ($action === 'facture_link' && $method === 'POST') {
    $user = require_auth(); require_role($user, ['Admin','Gestionnaire']);
    $body = get_body();
    $body['__login'] = $user['Login'] ?? '';
    $targetInterv = (int)($body['interventionId'] ?? 0);
    if ($targetInterv <= 0) json_error('Intervention cible manquante.');
    if (!$db->fetchOne('SELECT Id FROM Interventions WHERE Id = :id', ['id' => $targetInterv])) json_error('Intervention introuvable.', 404);
    $body = _facture_ventilation_controlee($db, $body, null, $targetInterv);
    json_ok(['id' => $db->attachFactureToIntervention($targetInterv, $body)]);
}

// ── Contrats ──────────────────────────────────────────────────────────────────
if ($action === 'contrats') {
    $user = require_auth(); require_lecture($user, ['Admin','Gestionnaire','Visionneur'], 'contrats', $db);
    if ($method==='GET')    json_ok($db->getAllContrats());
    // CORRECTIF SÉCURITÉ : POST et PUT s'exécutaient juste après la garde de
    // LECTURE, qui admet le Visionneur — un compte en consultation pouvait donc
    // créer et modifier des contrats. Seul DELETE re-vérifiait. La garde
    // d'écriture est désormais posée avant toute modification, comme sur les
    // autres routes (biens, équipements, stock).
    require_role($user, ['Admin','Gestionnaire']);
    if ($method==='POST')   json_ok(['id' => $db->addContrat(get_body(), $user['Login'])]);
    if ($method==='PUT')    { $db->updateContrat($id, get_body(), $user['Login']); json_ok('OK'); }
    if ($method==='DELETE') { $db->deleteContrat($id); json_ok('OK'); }
}

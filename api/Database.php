<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Larka — Classe Database (couche d'accès aux données)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Abstraction PDO multi-driver : SQLite, PostgreSQL, MariaDB/MySQL.
 *
 * RESPONSABILITÉS :
 *   - Connexion PDO selon le driver configuré
 *   - Création automatique du schéma (CREATE TABLE IF NOT EXISTS)
 *   - Migrations automatiques (ALTER TABLE pour nouvelles colonnes)
 *   - Insertion des données par défaut (listes, utilisateur admin)
 *
 * SECTIONS :
 *   - Configuration    → getConfig(), setConfig(), getAllConfig()
 *   - Listes           → getListe(), getAllListes(), add/update/deleteListeValeur()
 *   - Utilisateurs     → login, findOrCreate, CRUD comptes
 *   - Biens            → getAllBiens(), addBien(), updateBien(), deleteBien()
 *   - Équipements      → idem biens + marque/modèle/fournisseur
 *   - Contrats         → CRUD + contacts multiples (ContactsJSON)
 *   - Interventions    → CRUD + auto-numéro + sync statut demande
 *   - Stock            → CRUD + consommer/restituer quantités
 *   - Gestion matériel     → fiches d'immobilisation + clôture
 *   - Demandes         → CRUD + relance + comptage par statut
 *   - Documents        → upload/download binaire (BLOB ou filesystem)
 *   - Énergie          → compteurs + relevés
 *   - Archives         → boîtes + dossiers + bordereaux
 *   - Assistant IA     → searchForAssistant() + getAssistantStats()
 *
 * HELPERS INTERNES :
 *   - isPg(), isMysql()        → détection du driver
 *   - sqlYearMonth(), sqlDatePlusCol() → SQL portable
 *   - fetchAll(), fetchOne()   → requêtes paramétrées
 *   - execute()                → INSERT/UPDATE/DELETE
 * ═══════════════════════════════════════════════════════════════════════════════
 */

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/Chemins.php';

require_once __DIR__ . '/Synchro.php';   // connexion qui note les écritures (synchronisation de l'app mobile)

class Database {

    private PDO $pdo;
    private string $driver;
    /** @var array<string,string> lowercase→CamelCase column name map (PostgreSQL only) */
    private array $colMap = [];

    /**
     * Registre statique : config DB du tenant courant.
     * Alimenté par config.php après résolution du tenant.
     * Quand new Database() est appelé sans argument, cette config est utilisée.
     */
    private static ?array $_tenantConfig = null;

    public static function setTenantConfig(?array $cfg): void {
        self::$_tenantConfig = $cfg;
    }

    public static function getTenantConfig(): ?array {
        return self::$_tenantConfig;
    }

    /** Expose la connexion PDO interne (pour monitoring superadmin) */
    public function getPdo(): PDO {
        return $this->pdo;
    }

    public function getDriver(): string {
        return $this->driver;
    }

    public function __construct(?array $dbConfig = null, bool $skipSeeds = false) {
        $this->_skipSeeds = $skipSeeds;
        // Priorité : argument explicite > registre tenant > constantes PHP
        if ($dbConfig === null && self::$_tenantConfig !== null) {
            $dbConfig = self::$_tenantConfig;
        }

        $driver = $dbConfig['driver'] ?? DB_DRIVER;
        $this->driver = $driver;

        // FIX BUG MAJEUR (purge + multi-tenant) : identifiant UNIQUE par base
        // PHYSIQUE, utilisé pour nommer le fichier sentinelle de schéma. Avant, la
        // sentinelle était keyée sur driver + tenant_key DE SESSION. Or quand le
        // super admin opère sur plusieurs bases tenant via new Database($cfg), le
        // tenant_key de session est identique (souvent 'default') → toutes les
        // bases d'un même driver PARTAGEAIENT la même sentinelle. Conséquences :
        //   (1) dès qu'une base était marquée « à jour », les AUTRES bases ne
        //       créaient plus leurs tables (court-circuit) → tables manquantes ;
        //   (2) après une purge (DROP des tables), la recréation était
        //       court-circuitée → « relation "utilisateurs" does not exist ».
        // On identifie désormais la base par sa cible réelle (chemin / hôte+base).
        if ($driver === 'sqlite') {
            $this->_dbIdent = 'sqlite:' . ($dbConfig['path'] ?? DB_PATH);
        } else {
            $this->_dbIdent = $driver . ':'
                . ($dbConfig['host'] ?? DB_HOST) . ':'
                . ($dbConfig['port'] ?? DB_PORT) . '/'
                . ($dbConfig['dbname'] ?? DB_NAME);
        }

        if ($driver === 'sqlite') {
            $path = $dbConfig['path'] ?? DB_PATH;
            // DB_PATH est déjà absolu — « C:\… » sous Windows : voir Chemins.php.
            if (!larka_chemin_absolu($path)) $path = __DIR__ . '/../' . $path;
            $dir = dirname($path);
            if (!is_dir($dir)) mkdir($dir, 0755, true);
            $this->_sqlitePath = $path;
            $this->pdo = new SynchroPdo('sqlite:' . $path);
            $this->pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            $this->pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
            $this->pdo->exec("PRAGMA foreign_keys = ON;");
            larka_sqlite_reglages($this->pdo);

        } elseif ($driver === 'pgsql') {
            // connect_timeout borne la connexion : PostgreSQL ignore PDO::ATTR_TIMEOUT
            // au moment du connect, donc sans ce paramètre une base injoignable
            // bloquerait new PDO() pendant des dizaines de secondes (page figée).
            $dsn = sprintf(
                'pgsql:host=%s;port=%d;dbname=%s;sslmode=%s;connect_timeout=5',
                $dbConfig['host'] ?? DB_HOST,
                $dbConfig['port'] ?? DB_PORT,
                $dbConfig['dbname'] ?? DB_NAME,
                larka_pg_sslmode($dbConfig['host'] ?? DB_HOST, $dbConfig['sslmode'] ?? DB_SSLMODE)
            );
            $this->pdo = new SynchroPdo($dsn, $dbConfig['user'] ?? DB_USER, $dbConfig['password'] ?? DB_PASS, [
                PDO::ATTR_TIMEOUT => 5,
            ]);
            $this->pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            $this->pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
            $this->pdo->exec("SET client_encoding = 'UTF8'");

        } elseif ($driver === 'mariadb' || $driver === 'mysql') {
            $dsn = sprintf(
                'mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4',
                $dbConfig['host'] ?? DB_HOST,
                $dbConfig['port'] ?? DB_PORT,
                $dbConfig['dbname'] ?? DB_NAME
            );
            $this->pdo = new SynchroPdo($dsn, $dbConfig['user'] ?? DB_USER, $dbConfig['password'] ?? DB_PASS, [
                PDO::MYSQL_ATTR_INIT_COMMAND => "SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci",
            ]);
            $this->pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            $this->pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);

        } else {
            throw new \RuntimeException("Driver DB inconnu : $driver. Valeurs : sqlite, pgsql, mariadb.");
        }

        // FIX PERFS : ne rejouer les migrations + DDL d'index QUE si le schéma
        // n'était pas déjà à jour. Avant, migrateRoles(), l'ALTER TABLE et les 11
        // CREATE INDEX se rejouaient à CHAQUE requête (l'ALTER échouait
        // systématiquement et était rattrapé → round-trip + exception inutiles),
        // ce qui annulait en partie le court-circuit de initTables(). On capture
        // l'état AVANT initTables() (qui pose le flag), avec la même condition que
        // le court-circuit interne de initTables().
        $schemaWasCurrent = $this->schemaIsCurrent() && !$this->_skipSeeds;
        $this->initTables();
        if (!$schemaWasCurrent) {
            $this->migrateRoles();
            try { $this->pdo->exec("ALTER TABLE Utilisateurs ADD COLUMN Provider TEXT DEFAULT 'local'"); } catch(\Exception $e) {}
            // Note: Provider auto-detection only runs if not already set by OAuth login
            // FIX PERFS : indexes critiques manquants — ajoutés après les tables.
            $this->ensureCriticalIndexes();
        }

        // Build lowercase→CamelCase column map for PostgreSQL
        if ($this->driver === 'pgsql') {
            $this->buildColumnMap();
        }
    }

    /**
     * Build a mapping of lowercase column names → original CamelCase names.
     * PostgreSQL stores everything as lowercase but our JS frontend expects CamelCase.
     */
    /** Noms tels que Larka les écrit : ['tables' => minuscules → nom, 'colonnes' => minuscules → nom]. */
    public function nomsColonnes(): array {
        $tables = [];
        foreach ($this->_getKnownTables() as $t) $tables[strtolower($t)] = $t;
        // Les autres tables (Larka Connect, modules…) : leur nom tel que Larka les crée,
        // relevé une fois dans ce fichier (PostgreSQL les rend en minuscules).
        static $crees = null;
        if ($crees === null) {
            $crees = [];
            if (preg_match_all('/CREATE TABLE IF NOT EXISTS\s+["`]?([A-Za-z_][A-Za-z0-9_]*)/', (string)@file_get_contents(__FILE__), $m)) {
                foreach ($m[1] as $t) if ($t !== strtolower($t)) $crees[strtolower($t)] = $t;
            }
        }
        $tables += $crees;
        $cols = $this->colMap;
        if (!$cols) foreach (self::colonnesCamelCase() as $c) $cols[strtolower($c)] = $c;
        return ['tables' => $tables, 'colonnes' => $cols];
    }

    private function buildColumnMap(): void {
        foreach (self::colonnesCamelCase() as $col) {
            $this->colMap[strtolower($col)] = $col;
        }
    }

    /**
     * Noms de colonnes et d'alias tels que le front les attend (CamelCase).
     *
     * PostgreSQL range en minuscules tout identifiant non cité : sans entrée
     * ici, une colonne revient en « numeroboite » et le front, qui lit
     * « NumeroBoite », affiche un champ vide. Publique pour l'épreuve
     * outils/epreuves/test-schema.php, qui vérifie que TOUTE colonne créée
     * par l'application figure dans cette liste.
     */
    public static function colonnesCamelCase(): array {
        return [
            'Id','Cle','Valeur','Description','Categorie','Ordre','Actif','Obligatoire','SaisieLibre',
            'Nom','Prenom','Login','Email','Tel','MotDePasse','Role','Provider','DateCreation',
            'ResetToken','ResetTokenExpiry','Service','Poste',
            'MicrosoftId','PhotoUrl','OfficeLocation','CompanyName','ManagerName',
            'TelMobile','TelPro','MustChangePassword',
            'Numero','Famille','SousFamille','Statut','NumeroSerie','Etat','DateCommande','DateLivraison',
            'DateSuppression','Prix','InfoProduit','Batiment','Etage','NumeroBureau','NomPrenom','Documents',
            'CommentaireSortie','DateSortie','CreatedAt','CreatedBy','UpdatedAt','UpdatedBy','ChampsPerso',
            'DateInstallation','Marque','Modele','Fournisseur','Observations',
            'Societe','Type','Perimetre','EquipementsIds','DateDebut','DateFin','AlerteJoursAvant',
            'MontantAnnuel','Frequence','ContactNom','ContactTel','ContactEmail','ContactsJSON','Commentaire',
            'OptionTarifaire','PuissanceSouscrite','PrixBaseHT','PrixHPHT','PrixHCHT','AbonnementHT',
            'FournisseurEnergie','Fluide','HCDebut','HCFin','AbonnementTTC','PrixBaseTTC','TVARate',
            'ChauffageR1','ChauffageR2','PrixHPTTC','PrixHCTTC','TVAKwh','TVAAbo',
            'HtaHPHS','HtaHPHSTTC','HtaHCHS','HtaHCHSTTC','HtaHPBS','HtaHPBSTTC','HtaHCBS','HtaHCBSTTC',
            'HtaCEE','HtaCEETTC','HtaCapa','HtaCapaTTC','HtaTVALignes',
            'ReferentClient','ReferenceContrat','TypeCompteur',
            'Reference','Designation','TypeArticle','Quantite','SeuilAlerte','PrixUnitaire','Emplacement','Source','ContratId','FamilleLien',
            'Priorite','TypeLiaison','BienId','DemandeId','SocieteManuelle','DateRealisation',
            'DureeHeures','Montant','MontantPieces','MontantMainOeuvre','EstRecurrente','Recurrence',
            'DateProchaine','InterventionParentId','Statut2','DateValidation','DateArchivage',
            'Titre','Bureau','Urgence','CommentaireAdmin','UtilisateurId','NomDeclarant','DateTraitement',
            'DelaiRelanceJours','DateDerniereRelance','EmailDemandeur','TelDemandeur',
            'PourAutrui','NomAutrui','EmailAutrui','TelAutrui',
            'InterventionId','StockId','DateConsommation',
            'AssetType','AssetId','NumeroImmo','CompteImmo','Exercice','BonDeCommande','DateMiseEnService',
            'NumeroMandat','DateAchat','ValeurAchat','ValeurVenale','DureeAmortissement','MontantDuMarche',
            'DateBascule','AnnualiteAmortissement','DepreciationTotal','DateCalculDepreciation',
            'User7','Item','EstCloture','DateCloture','MotifCloture','ClotureParLogin',
            'DelaiAffichageDashboard','HistoriqueModifDates',
            'AgentNom','AgentPrenom','AgentTel','AgentEmail',
            'DateDemande','DateIntervention','RelanceChamp','RelanceDate',
            'TypeBudget','DateEnvoiMail','CodeNumeroDemande','NotesJSON','SansSuiviAdmin',
            'DemandeTitre','BienNumero','BienLabel','ContratSociete',
            'BienFamille','BienSousFamille','BienInfoProduit',
            'SharePointUrl','SharePointDriveItemId','SharePointDriveId','SharePointSiteId','SharePointLastSync',
            'CopieLocaleMime','CopieLocaleDate','CopieLocalePar',
            'NumeroDevis','MontantTTC','Accepte','Raison',
            'TypeLocalisation','ArchiveData',
            'AssetNumero','AssetLabel','AssetEtat','AssetCommentaireSortie',
            'AssetCreatedAt','AssetCreatedBy','AssetUpdatedAt','AssetUpdatedBy',
            'Unite','Site','NumeroCompteur','PrixTTC','PrixHT','PrixHP','PrixHC','Abonnement',
            'PrixUnitaireTTC',
            'CompteurId','Date','IndexDebut','IndexFin','Consommation','NumeroFacture',
            'PeriodeDebut','PeriodeFin','SaisieParLogin','DateSaisie','ModeFacture','DetailHTA',
            'PlagesAvance','Carbone','MontantHT','PrixUnitHT','TVAReleve','TVA',
            'EntiteType','EntiteId','NomFichier','TypeMime','Taille','Donnees','DateAjout','AjoutePar',
            'TableSource','IdOriginal','SupprimeParLogin',
            'Message','CreePar',
            'UserId','Endpoint','P256dh','Auth','Platform','UserAgent','LastUsedAt',
            'AffecteUserId',
            'NumeroBien','DeclarantLogin','DeclarantNom','TraiteParLogin','TraiteParNom',
            'DateDeclaration','MotifRefus','RaisonDepart',
            'DestBatiment','DestEtage','DestBureau','DestPersonne','PersonneDeclaree',
            'AffecteActuel','BatimentActuel','EtageActuel','BureauActuel',
            'Annee','FacteurCO2','IdentifiantADEME','NomADEME','Incertitude','DateMaj',
            'DetailChauffage','DetailSousCompteurs','SousCompteurs','RepartitionPresta','ChauffageTED',
            'IdReseau','Gestionnaire','CO2','CO2ACV','TauxEnRR','TVAChauffage',
            // Plans interactifs
            'BatimentId','Adresse','Latitude','Longitude',
            'Niveau','FondImage','FondLargeur','FondHauteur','Echelle',
            'EtageId','TypeElement','SousType','Calque','Couleur','Opacite','Coords','Icone',
            'RefUtilisateurId','PersonneData','EstPersonne','PartagePresencePlan','MasquerPresence', // remappage PG
            'ElementId',
            // FIX : alias d'agrégats des requêtes de stats. Sous PostgreSQL,
            // « COUNT(*) as Total » revient en « total » (minuscule). Sans ces
            // entrées, remapRow() ne les repassait pas en CamelCase et le front
            // lisait r.Total = undefined → toutes les valeurs de stats à 0.
            'Total','Cout','Nb','CoutPieces','MontantTotal','QteTotal','Articles',
            'ValeurTotale','IntervNumero','CompteurNom','Methode','Mois',
            // FIX : facturation des interventions (tables Factures +
            // FactureInterventions). Sans ces entrées, sous PostgreSQL les
            // colonnes/alias reviennent en minuscules (numeroej, dateej,
            // montantligne, liaisonid…) et le front lisait undefined → le
            // bouton « détacher » envoyait un id null (erreur serveur).
            'NumeroEJ','DateEJ','DateFacture','FactureId','MontantLigne','Libelle',
            'LiaisonId','NbInterventions','TotalVentile','TotalFacture','NbFactures',
            'CbdcFactures','NbInterventionsLiees','AutresInterventions','NbInterv','DateReception',
            'ChorusId','OrigineSuiviAdmin','DateServiceFait','ServiceFaitPar','ServiceFaitMotif','NbTerminees',
            // FIX : onglets consultables par un demandeur. Sans cette entrée,
            // sous PostgreSQL la colonne revenait en « acceslecture » et la fiche
            // lisait u.AccesLecture = undefined : les cases se réaffichaient
            // décochées après un enregistrement pourtant réussi.
            'AccesLecture',
            // COLONNES ABSENTES DE CETTE LISTE = CHAMPS VIDES SOUS POSTGRESQL.
            // Reproduit sur une base complète migrée vers PostgreSQL et comparée,
            // route par route, à la même base sous SQLite : la liste des dossiers
            // d'archives n'affichait ni numéro, ni boîte, ni commune, ni DUA ;
            // les boîtes et les bordereaux perdaient leurs champs ; les contrats
            // d'eau et de gaz, leurs tarifs ; les étages de plan, leur échelle
            // (RefMetre) et la taille des marqueurs ; les statistiques du
            // journal, leurs libellés. Toutes ces colonnes revenaient en
            // minuscules. (« Co2Acv » de FacteurMobilite n'est pas ajouté : il
            // entrerait en collision avec « CO2ACV » de ReseauChaleur, et la
            // route des facteurs mobilité normalise déjà ses clés elle-même.)
            'NumeroBoite','AgentResponsable','DateVersement','NombreBoites','NumeroVersement',
            'DatesExtremes','Localisation','AnneeRevision','DUA','SortFinal','Periode',
            'DureeArchivage','CodeBarre','DateBordereau','BoiteId','NumeroDossier','Commune',
            'Departement','Jour','DateSolde','TypeDemande',
            'EauAbonnementHT','EauAbonnementTTC','EauTVAAbo','EauPrixM3HT','EauPrixM3TTC','EauTVAM3',
            'GazAbonnementHT','GazAbonnementTTC','GazTVAAbo','GazPrixM3HT','GazPrixM3TTC','GazTVAM3',
            'RefMetre','TailleMarqueurs','AfficherAnnuaire',
            'Transport','DistanceKm','NbFrequence','FacteurCO2HorsConstr','FacteurCO2Combustion',
            'FacteurCO2Seul','Co2HorsConstr','Co2Combustion','Co2Seul',
            'DateHeure','Canal','Action','Ip','Route','CodeHttp','DureeMs','Avant','Apres',
            'Contexte','RequestId','PireMs',
            // Alias des requêtes de plans et de l'assistant
            'EtageNom','BatimentNom','ElementNom','BatimentAdresse','EtageNiveau',
            'InterventionNumero','InterventionStatut','InterventionDate',
            // Larka Connect (initConnectTables) et alias de ses requêtes
            'Protocole','Hote','Port','Identifiant','Parametres','Secret','IntervalleSecondes',
            'DernierContact','DerniereCollecte','ProchaineCollecte','DerniereErreur','EchecsConsecutifs',
            'PasserelleId','Code','Nature','Coefficient','Decalage','Decimales','BandeMorte',
            'EcritureAutorisee','MinEcriture','MaxEcriture','EquipementId','ElementPlanId',
            'DerniereValeur','DerniereValeurTexte','DerniereQualite','DerniereLecture','DernierEnregistrement',
            'PointId','Horodatage','ValeurTexte','Qualite',
            'Operateur','Seuil','Seuil2','DelaiMinutes','Gravite','CreerDemande','Notifier',
            'EnCoursDepuis','DernierPalier',
            'RegleId','Origine','ValeurDeclenchement','Debut','Fin','Acquittee','AcquitteePar',
            'DateAcquittement','Reseaux','MotsCles','JetonHash','Connexions','Journal',
            'Destination','CibleId','Heure','JoursSemaine','JourMois','MoisActifs','ExpressionCron',
            'ToleranceMinutes','FacteurAnomalie','ValidationManuelle','ProchaineExecution','DerniereExecution',
            'Prevue','Executee','ValeurPrecedente','MesureHorodatage','ReleveId','ValidePar',
            'Commande','Demandeur','DateExecution','Reponse',
            'Connecteur','TransactionId','Badge','IndexDebutWh','IndexFinWh','EnergieWh','PuissanceMaxW',
            'Motif','RecuEnDiffere','Empreinte','DateFichier','NbValeurs',
            'PasserelleNom','PasserelleProtocole','PasserelleEtat','PointNom','PointUnite','PointCode',
            'PointNature','PointDecimales','NbPoints','NbAlarmes','NbRegles','NbLiaisons','EquipementNumero',
            'DemandeStatut','LiaisonNom','CibleNom','DernierHorodatage','ValeurMin','ValeurMax','ValeurMoy',
            // Plans de maintenance préventive / de contrôle réglementaire (v18)
            'Annee','Periodicite','ModePrix','PrixPassage','PrixGlobal','DelaiAffichage','PlanId',
            'ContratNumero','PlanNumero','PlanTitre','NbDocuments',
            // Lieu / bâtiment d'une intervention ou d'un plan (v22), et celui de son bien
            'Lieu','BienBatiment','PlanLieu',
            // Larka Connect : détection par le PC releveur (v19)
            'Reconnaissance','ReconDate','ReconDemandee',
            // Version du collecteur d'un PC releveur (v20)
            'Version',
            // Serveur LoRaWAN intégré, matériel radio des PC releveurs (v21)
            'DevAddr','FCntUp','FCntDown','DevNonces','Session','RejointLe','DerniereTrame','Rssi','Snr',
            'PasserelleRadio','Charge','NbTrames','Materiel',
        ];
    }

    /**
     * Remap array keys from PostgreSQL lowercase to CamelCase
     */
    private function remapRow(array $row): array {
        if (empty($this->colMap)) return $row;
        $mapped = [];
        foreach ($row as $k => $v) {
            $mapped[$this->colMap[$k] ?? $k] = $v;
        }
        return $mapped;
    }

    // ── Migration automatique des anciens rôles ───────────────────────────────
    private function migrateRoles(): void {
        // Les couples old=>new sont des littéraux internes (pas d'entrée
        // utilisateur), mais on requête en paramétré par hygiène : aucune valeur
        // n'est interpolée dans le SQL, ce qui évite tout risque si cette table
        // de correspondance venait un jour à inclure des données externes.
        //
        // CINQ LIGNES D'AUDIT « UPDATE Utilisateurs » À CHAQUE MIGRATION DE
        // SCHÉMA — et dans la base en service quand on initialisait une AUTRE
        // base (destination d'une migration, import super admin) : execute()
        // journalise toute écriture, même sans effet. On n'inscrit plus au
        // journal que les conversions qui ont réellement changé des comptes.
        $st = $this->pdo->prepare("UPDATE Utilisateurs SET Role = :new WHERE Role = :old");
        foreach (['SuperAdmin'=>'Gestionnaire','Admin'=>'Gestionnaire','Utilisateur'=>'Gestionnaire','Spectateur'=>'Visionneur','Nouveau'=>'Demandeur'] as $old=>$new) {
            $st->execute(['new' => $new, 'old' => $old]);
            $n = $st->rowCount();
            if ($n > 0 && class_exists('Journal')) {
                try {
                    Journal::log(Journal::AUDIT, 'donnees', "UPDATE Utilisateurs : rôle $old → $new ($n compte(s))", [
                        'action' => 'UPDATE', 'entiteType' => 'Utilisateurs', 'entiteId' => 0,
                        'champs' => ['old' => $old, 'new' => $new, 'comptes' => $n],
                    ]);
                } catch (\Throwable $e) { /* jamais bloquant */ }
            }
        }
    }

    /**
     * Force l'initialisation complète du schéma : tables principales + toutes les
     * migrations lazy (Energie, Carbone, etc.). À utiliser notamment avant un
     * import de BDD pour que toutes les colonnes soient présentes.
     */
    public function ensureFullSchema(): void {
        $this->initTables();
        $this->initEnergieTable();
        $this->initCarboneTable();
    }

    /**
     * Comme ensureFullSchema() mais sans aucun INSERT de données par défaut
     * (pas de seed des Listes, pas de compte admin initial, etc.).
     * À utiliser avant un import où le dump va fournir ses propres données
     * avec des ids précis qui entreraient en collision avec les seeds.
     *
     * IMPORTANT : pour que ça fonctionne dès le constructeur, il faut instancier
     * avec `new Database($cfg, true)` (2e paramètre = skipSeeds).
     */
    public function ensureFullSchemaWithoutSeeds(): void {
        $previous = $this->_skipSeeds;
        $this->_skipSeeds = true;
        try {
            $this->initTables();
            $this->initEnergieTable();
            $this->initCarboneTable();
        } finally {
            $this->_skipSeeds = $previous;
        }
    }

    /** @var bool Flag interne — skip les INSERT de données par défaut dans initTables() */
    private bool $_skipSeeds = false;

    /** @var string Identifiant unique de la base physique (pour la sentinelle de schéma) */
    private string $_dbIdent = '';

    /** @var string Chemin résolu du fichier SQLite ('' pour les autres pilotes) */
    private string $_sqlitePath = '';

    /**
     * Crée les indexes critiques pour les performances. Idempotent (IF NOT EXISTS).
     * Cible les colonnes utilisées par les requêtes les plus fréquentes :
     *  - Login (auth, lookup OAuth, profile)
     *  - Email (résolution tenant + OAuth check)
     *  - Provider + ProviderUserId (lookup OAuth dédupliqué)
     *  - PushSubscriptions (Endpoint + UserId pour le scoping cross-user)
     *
     * Sans ces indexes, sur une base de quelques milliers d'utilisateurs,
     * chaque login déclenche un full scan. Sur PG/MariaDB c'est encore
     * plus pénalisant qu'en SQLite local.
     */
    private function ensureCriticalIndexes(): void {
        $idx = [
            // Auth / lookup utilisateurs
            "CREATE INDEX IF NOT EXISTS idx_utilisateurs_login ON Utilisateurs(Login)",
            "CREATE INDEX IF NOT EXISTS idx_utilisateurs_email ON Utilisateurs(Email)",
            // Push subscriptions — cross-user filter critique pour la sécurité
            "CREATE INDEX IF NOT EXISTS idx_push_endpoint ON PushSubscriptions(Endpoint)",
            "CREATE INDEX IF NOT EXISTS idx_push_userid   ON PushSubscriptions(UserId)",
            // Documents — lookups par entité.
            // FIX : la table Documents n'a PAS de colonnes InterventionId /
            // BienId / EquipementId — le lien est polymorphe via
            // (EntiteType, EntiteId). Les 3 anciens index échouaient donc
            // silencieusement dans le catch, et chaque ouverture d'un panneau
            // documents faisait un full scan d'une table qui stocke du base64.
            "CREATE INDEX IF NOT EXISTS idx_doc_entite ON Documents(EntiteType, EntiteId)",
            // Interventions — filtres fréquents
            "CREATE INDEX IF NOT EXISTS idx_interv_statut    ON Interventions(Statut)",
            // FIX : AssigneA n'existe pas ; l'agent est en clair dans AgentNom/AgentPrenom.
            "CREATE INDEX IF NOT EXISTS idx_interv_agent     ON Interventions(AgentNom, AgentPrenom)",
            "CREATE INDEX IF NOT EXISTS idx_interv_bien      ON Interventions(BienId)",
            "CREATE INDEX IF NOT EXISTS idx_interv_demande   ON Interventions(DemandeId)",
            // Demandes intervention
            "CREATE INDEX IF NOT EXISTS idx_demande_statut    ON DemandesIntervention(Statut)",
            // FIX : la colonne s'appelle EmailDemandeur, pas DemandeurEmail.
            "CREATE INDEX IF NOT EXISTS idx_demande_demandeur ON DemandesIntervention(EmailDemandeur)",
            // Facturation — liaison facture ↔ intervention (lookups dans les 2 sens)
            "CREATE INDEX IF NOT EXISTS idx_factint_facture ON FactureInterventions(FactureId)",
            "CREATE INDEX IF NOT EXISTS idx_factint_interv  ON FactureInterventions(InterventionId)",
        ];
        foreach ($idx as $sql) {
            try {
                $this->pdo->exec($sql);
            } catch (\PDOException $e) {
                // La table peut ne pas exister sur une vieille base — ignorer.
                // Les indexes seront créés au prochain boot après upgrade.
            }
        }
    }

    /**
     * Version du schéma. À incrémenter à CHAQUE modification structurelle
     * (nouvelle colonne, nouvelle table, nouvel index critique). Le flag
     * sentinelle sur disque vérifie cette valeur — si elle change, on
     * relance `initTables()` complet.
     *
     * v2 : ajout de la colonne Interventions.MontantHT (prix HT du suivi
     *      administratif). Le bump force le rejeu des migrations ALTER TABLE
     *      sur les bases déjà déployées (sinon la sentinelle « v1 » les
     *      court-circuiterait et la colonne ne serait jamais créée).
     * v3 : ajout des tables Factures + FactureInterventions (regroupement de
     *      plusieurs interventions sur une même facture : CBDC/CHMA, n° EJ,
     *      date EJ, montant ; ventilation détaillée par intervention). Le bump
     *      force la création de ces tables sur les bases déjà déployées.
     * v4 : ajout de la colonne IntervDevisLignes.DateReception (date de
     *      réception du devis). Le bump force le rejeu de l'ALTER TABLE.
     * v5 : ajout de la colonne Documents.SharePointDriveId (identifiant du
     *      drive, nécessaire à la résolution d'un lien SharePoint par son
     *      identifiant stable). Le bump force le rejeu de l'ALTER TABLE sur
     *      les bases déjà déployées — sinon la sentinelle « v4 » l'empêche et
     *      getDocuments plante (« la colonne sharepointdriveid n'existe pas »).
     * v6 : module Plans/Annuaire (V1) — ajout des colonnes Utilisateurs
     *      PartagePresencePlan et MasquerPresence (opt-out présence). Le bump
     *      force le rejeu sur les bases existantes — sinon getAnnuaireUsers
     *      plante (« la colonne partagepresenceplan n'existe pas »).
     *      NB : les colonnes de plan (RefUtilisateurId, PersonneData, EstPersonne)
     *      sont créées par initPlansTables() (non soumis à la sentinelle).
     * v7 : (a) ajout de Interventions.SansSuiviAdmin (dispense de suivi
     *      administratif : clôture autorisée sans CBDC/CHMA ni dates) ;
     *      (b) ajout de Documents.SharePointLastSync (dernière confirmation des
     *      métadonnées d'un lien SharePoint, pour l'affichage hors ligne) ;
     *      (c) correction de 5 index critiques dont les noms de colonnes
     *      étaient erronés (Documents(EntiteType,EntiteId) au lieu de
     *      InterventionId/BienId/EquipementId, Interventions(AgentNom,
     *      AgentPrenom) au lieu d'AssigneA, DemandesIntervention(EmailDemandeur)
     *      au lieu de DemandeurEmail) — ils échouaient silencieusement.
     *      Le bump force le rejeu sur les bases déjà déployées : sans lui la
     *      sentinelle « v6 » court-circuite tout et la clôture plante
     *      (« la colonne sanssuiviadmin n'existe pas »).
     * v8 : ajout de Utilisateurs.AccesLecture (onglets ouverts en consultation
     *      à un demandeur, sans changer son rôle). Le bump est INDISPENSABLE :
     *      la sentinelle « v7 » court-circuite initTables(), la colonne n'est
     *      donc jamais créée et getAllUtilisateurs() plante — l'onglet Comptes
     *      renvoie alors « Erreur base de données ».
     */
    // v9 : les tables de plans (PlanBatiments, PlanEtages, PlanElements,
    //      PlanLiens) sont désormais créées par initTables() et non plus à la
    //      première visite de l'écran Plans. Le bump force leur création sur
    //      les bases déjà déployées où personne n'a encore ouvert cet écran.
    // v10 : initTables() bâtit désormais ses ordres dans le dialecte de la base
    //       OUVERTE (et non celui de la requête, DB_DRIVER). Le bump rejoue les
    //       migrations de colonnes sur les bases créées avec le mauvais dialecte
    //       (tenant SQLite sur installation PostgreSQL, ou l'inverse), dont la
    //       sentinelle disait « à jour » alors que les ALTER avaient tous échoué.
    //       Idempotent ; une seule fois par base.
    // v11 : copie locale des documents SharePoint — colonnes Documents
    //       CopieLocaleMime, CopieLocaleDate, CopieLocalePar. Le bump force
    //       l'ALTER TABLE sur les bases déjà déployées, sinon getDocuments()
    //       plante (« la colonne copielocaledate n'existe pas »).
    // v12 : bordereaux d'archives (Statut, Localisation, BoiteId, jusque-là
    //       perdus à l'enregistrement) et colonnes des boîtes d'archives,
    //       désormais créées par la migration commune — la création à la volée
    //       reposait sur PRAGMA, inconnu de PostgreSQL et de MariaDB.
    // v13 : PostgreSQL — colonnes décimales en DOUBLE PRECISION au lieu de
    //       REAL (float4, ~7 chiffres significatifs : centimes perdus sur les
    //       gros montants, totaux faux). Le bump déclenche convertirReelsPg()
    //       sur les bases déjà déployées. Sans effet sous SQLite et MariaDB,
    //       où REAL est déjà un double.
    // v14 : Larka Connect — tables des équipements raccordés (connexions,
    //       points, mesures, règles et alarmes, liaisons planifiées et leurs
    //       exécutions, commandes, sessions de recharge, fichiers importés).
    //       Créées par initConnectTables() ; le bump les pose sur les bases
    //       déjà déployées.
    // v15 : cases complémentaires des fiches (« fourre-tout ») — colonne JSON
    //       ChampsPerso sur Biens et Equipements, définitions dans Configuration
    //       (champs_perso_biens / champs_perso_equipements). Créées par l'import
    //       (colonnes du fichier sans champ Larka) ou à la main depuis les listes.
    // v16 : Larka Connect — réseaux IP et mots-clés des bâtiments (table
    //       ConnectBatiments), pour ranger d'office les équipements détectés.
    //       Créée par initConnectTables() ; le bump la pose sur les bases déjà
    //       déployées.
    // v17 : Larka Connect — exclusions de la détection (ConnectExclusions) et
    //       PC releveurs des appareils en hotspot Wi-Fi (ConnectReleveurs).
    // v18 : plans de maintenance préventive et de contrôle réglementaire
    //       (table PlansMaintenance, colonne Interventions.PlanId) : un plan
    //       prévoit plusieurs passages du même genre dans l'année, avec un prix
    //       par passage ou un prix unique (réparti ou forfaitaire). Préventive
    //       et Contrôle réglementaire quittent la liste des types d'intervention.
    // v19 : Larka Connect — détection des appareils hors réseau par le PC releveur
    //       (ConnectPasserelles.Reconnaissance, ReconDate, ReconDemandee) et relevés
    //       automatiques « à chaque relevé du PC releveur ».
    // v20 : version du collecteur de chaque PC releveur (ConnectReleveurs.Version),
    //       pour dire à l'écran quand un PC doit retélécharger son collecteur.
    // v21 : Larka Connect — serveur LoRaWAN intégré : session radio de chaque
    //       capteur (ConnectLorawan : DevAddr, compteurs de trames, clés de session
    //       chiffrées) ; matériel radio vu par chaque PC releveur
    //       (ConnectReleveurs.Materiel).
    // v22 : lieu / bâtiment d'une intervention et d'un plan de maintenance
    //       (Interventions.Lieu, PlansMaintenance.Lieu) : contrôles réglementaires
    //       et préventif listés, filtrés et importés par site.
    // v23 : cases complémentaires des interventions et du stock (colonne JSON
    //       ChampsPerso sur Interventions et Stock, définitions dans
    //       Configuration champs_perso_interventions / champs_perso_stock),
    //       comme celles des biens et des équipements : une colonne du fichier
    //       importé sans champ Larka devient une case de la fiche.
    // v24 : Factures.ChorusId — facture reçue importée de Chorus Pro.
    // v25 : service fait constaté dans Larka (Factures.DateServiceFait,
    //       ServiceFaitPar, ServiceFaitMotif), déduit des interventions.
    // v26 : Interventions.OrigineSuiviAdmin — CBDC/CHMA et prix HT venus de Chorus Pro ou saisis.
    private const SCHEMA_VERSION = 26;

    /**
     * Fichier sentinelle utilisé pour court-circuiter initTables() quand
     * le schéma est à jour. Évite ~30 requêtes SQL par requête HTTP.
     */
    private function schemaSentinelPath(): string {
        $base = __DIR__ . '/../data/.schema';
        if (!is_dir($base)) @mkdir($base, 0755, true);
        // Identifiant unique par BASE PHYSIQUE (driver + cible réelle), calculé
        // dans le constructeur. Deux tenants pointant sur des bases différentes ont
        // donc des sentinelles distinctes, et la base principale garde la sienne.
        $key = sha1($this->_dbIdent !== '' ? $this->_dbIdent : $this->driver);
        return $base . '/' . $key . '.flag';
    }

    /**
     * Vérifie si le schéma est déjà à jour pour cette base. Si oui, retourne
     * true et on peut court-circuiter initTables(). Sinon (ou si en doute),
     * retourne false et on relance la création/migration complète.
     */
    private function schemaIsCurrent(): bool {
        $flag = $this->schemaSentinelPath();
        if (!file_exists($flag)) return false;
        $content = @file_get_contents($flag);
        if ($content === false) return false;
        // Format : "VERSION|TIMESTAMP"
        $parts = explode('|', trim($content), 2);
        if (($parts[0] ?? '') !== (string)self::SCHEMA_VERSION) return false;

        // UNE BASE SQLITE RECRÉÉE GARDAIT SA SENTINELLE « À JOUR ».
        // La sentinelle est indexée sur le CHEMIN. Quand le fichier était
        // supprimé (suppression ou purge d'un tenant SQLite, « force_drop »,
        // suppression à la main) puis recréé vide par PDO, la sentinelle disait
        // encore « schéma appliqué » : initTables() était court-circuité, AUCUNE
        // table n'était recréée, et toute requête échouait (« no such table:
        // Utilisateurs ») jusqu'à l'effacement manuel du drapeau. Reproduit.
        //
        // On vérifie donc que la table pivot existe réellement. Pour SQLite,
        // c'est une lecture de sqlite_master, en mémoire et sans aller-retour
        // réseau : coût négligeable face aux ~30 requêtes que la sentinelle
        // évite. (Un contrôle par inode a été écarté : ext4 réattribue le même
        // numéro au fichier recréé — vérifié.) Les bases déjà touchées se
        // réparent d'elles-mêmes à la première requête.
        if ($this->_sqlitePath !== '') {
            try {
                $ok = $this->pdo->query(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND LOWER(name)='utilisateurs'"
                )->fetchColumn();
                if (!$ok) return false;
            } catch (\Throwable $e) {
                return false;
            }
        }
        return true;
    }

    /**
     * Marque le schéma comme à jour pour cette base après une exécution
     * réussie d'initTables().
     */
    private function markSchemaCurrent(): void {
        $flag = $this->schemaSentinelPath();
        @file_put_contents($flag, self::SCHEMA_VERSION . '|' . time());
    }

    /**
     * Invalide la sentinelle de schéma de CETTE base : le prochain
     * `new Database()` sur la même base relancera initTables() complet
     * (recréation des tables + seeds). Indispensable après une PURGE qui
     * a supprimé (DROP) les tables, sinon la sentinelle « à jour » ferait
     * court-circuiter la recréation et la base resterait sans tables.
     */
    public function invalidateSchemaSentinel(): void {
        $flag = $this->schemaSentinelPath();
        if (is_file($flag)) @unlink($flag);
    }

    /**
     * DDL dans le dialecte de la base ouverte, pour les types décimaux.
     *
     * SOUS POSTGRESQL, « REAL » EST UN FLOTTANT SUR 4 OCTETS.
     * SQLite et MariaDB lisent « REAL » comme un double (8 octets, ~15 chiffres
     * significatifs) ; PostgreSQL y voit un float4 : ~7 chiffres. Les montants
     * perdaient leurs centimes au-delà de 262 144 €, les index de compteurs
     * leurs unités au-delà de 16 millions, et les sommes — calculées elles
     * aussi en float4 — s'écartaient du total exact : sur la base de
     * démonstration, le total d'un budget de factures sortait à 698 681,56 €
     * sous PostgreSQL contre 698 681,40 € sous SQLite. On crée donc les
     * colonnes décimales en DOUBLE PRECISION sous PostgreSQL.
     */
    private function ddl(string $sql): string {
        return $this->driver === 'pgsql'
            ? preg_replace('/\bREAL\b/', 'DOUBLE PRECISION', $sql)
            : $sql;
    }

    /**
     * Convertit en DOUBLE PRECISION les colonnes « real » d'une base PostgreSQL
     * créée par une version antérieure (voir ddl()). Une seule réécriture par
     * table ; la conversion passe par le texte (« 1234.57 ») et non par le
     * float4 brut, qui donnerait 1234.5699462890625. Une table qu'on ne peut
     * pas modifier (propriétaire différent) est laissée telle quelle : la
     * conversion est une amélioration, jamais une condition de démarrage.
     */
    private function convertirReelsPg(): void {
        if ($this->driver !== 'pgsql') return;
        try {
            $rows = $this->pdo->query(
                "SELECT table_name AS t, column_name AS c FROM information_schema.columns
                  WHERE table_schema = current_schema() AND data_type = 'real'
                  ORDER BY table_name, ordinal_position")->fetchAll(\PDO::FETCH_ASSOC);
        } catch (\Throwable $e) {
            return;
        }
        if (!$rows) return;
        $parTable = [];
        foreach ($rows as $r) $parTable[(string)$r['t']][] = (string)$r['c'];
        $q = fn(string $n): string => '"' . str_replace('"', '""', $n) . '"';
        try { $this->pdo->exec("SET extra_float_digits = 1"); } catch (\Throwable $e) {}
        foreach ($parTable as $table => $cols) {
            $clauses = array_map(
                fn($c) => 'ALTER COLUMN ' . $q($c) . ' TYPE DOUBLE PRECISION USING ' . $q($c) . '::text::double precision',
                $cols);
            try {
                $this->pdo->exec('ALTER TABLE ' . $q($table) . ' ' . implode(', ', $clauses));
            } catch (\Throwable $e) {
                error_log('[Larka] Conversion REAL -> DOUBLE PRECISION impossible sur ' . $table . ' : ' . $e->getMessage());
            }
        }
        try { $this->pdo->exec("RESET extra_float_digits"); } catch (\Throwable $e) {}
    }

    private function initTables(): void {
        // FIX PERFS : court-circuit si le schéma est déjà à jour.
        // initTables() exécute ~30 requêtes CREATE TABLE IF NOT EXISTS à
        // chaque instanciation Database. C'est idempotent mais pas gratuit
        // (latence DB). On utilise un flag fichier sentinelle qui matérialise
        // "le schéma version X a déjà été appliqué sur cette base".
        // Si SCHEMA_VERSION change (nouvelle migration), le flag devient
        // périmé et initTables() relance.
        if ($this->schemaIsCurrent() && !$this->_skipSeeds) {
            return;
        }

        // DIALECTE DE LA BASE OUVERTE, PAS DE LA REQUÊTE EN COURS.
        // Cette ligne lisait la constante DB_DRIVER — le pilote du tenant résolu
        // pour la requête (session, domaine) —, alors que l'instance peut viser
        // une AUTRE base : le super admin qui crée un tenant, ou le login qui
        // ouvre la base du tenant de l'utilisateur. Sur une installation
        // PostgreSQL, un tenant SQLite (le choix par défaut de l'écran) recevait
        // donc « SERIAL PRIMARY KEY » et des « ADD COLUMN IF NOT EXISTS » que
        // SQLite refuse : toutes les migrations de colonnes échouaient en
        // silence, le compte admin ne se créait pas (« no column named Email »)
        // et la sentinelle marquait pourtant le schéma comme à jour.
        $driver  = $this->driver;
        $isPg    = ($driver === 'pgsql');
        $isMysql = ($driver === 'mariadb' || $driver === 'mysql');
        $AI      = $isPg ? 'SERIAL PRIMARY KEY' : ($isMysql ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');

        $insertIgnore = function(string $sql): void {
            try { $this->pdo->exec($sql); } catch (\PDOException $e) { }
        };

        $tables = [
            "CREATE TABLE IF NOT EXISTS Utilisateurs (
                Id $AI, Nom TEXT NOT NULL, Prenom TEXT NOT NULL,
                Login TEXT NOT NULL UNIQUE, MotDePasse TEXT NOT NULL,
                Role TEXT DEFAULT 'Demandeur', Provider TEXT DEFAULT 'local',
                DateCreation TEXT, Actif INTEGER DEFAULT 1)",
            "CREATE TABLE IF NOT EXISTS Biens (
                Id $AI, Numero TEXT, Famille TEXT DEFAULT 'Mobilier', SousFamille TEXT,
                Statut TEXT DEFAULT 'Commandé', NumeroSerie TEXT, Etat TEXT DEFAULT 'Stock',
                DateCommande TEXT, DateLivraison TEXT, DateSuppression TEXT,
                Prix REAL DEFAULT 0, InfoProduit TEXT, Batiment TEXT, Etage TEXT,
                NumeroBureau TEXT, NomPrenom TEXT, Documents TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            "CREATE TABLE IF NOT EXISTS Equipements (
                Id $AI, Numero TEXT, Famille TEXT DEFAULT 'Plomberie', SousFamille TEXT,
                Statut TEXT DEFAULT 'Commandé', NumeroSerie TEXT, Etat TEXT DEFAULT 'Stock',
                DateCommande TEXT, DateLivraison TEXT, DateInstallation TEXT, DateSuppression TEXT,
                Prix REAL DEFAULT 0, InfoProduit TEXT, Marque TEXT, Modele TEXT,
                Fournisseur TEXT, Batiment TEXT, Etage TEXT, NumeroBureau TEXT,
                NomPrenom TEXT, Observations TEXT, Documents TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            "CREATE TABLE IF NOT EXISTS Contrats (
                Id $AI, Numero TEXT, Societe TEXT NOT NULL, Type TEXT DEFAULT 'Maintenance',
                Description TEXT, Perimetre TEXT, EquipementsIds TEXT,
                DateDebut TEXT, DateFin TEXT, AlerteJoursAvant INTEGER DEFAULT 30,
                MontantAnnuel REAL DEFAULT 0, Frequence TEXT DEFAULT 'Annuelle',
                ContactNom TEXT, ContactTel TEXT, ContactEmail TEXT,
                Statut TEXT DEFAULT 'Actif', Documents TEXT, Commentaire TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            "CREATE TABLE IF NOT EXISTS Interventions (
                Id $AI, Numero TEXT, Type TEXT DEFAULT 'Préventive', Priorite TEXT,
                TypeLiaison TEXT DEFAULT 'Equipement', BienId INTEGER, EquipementsIds TEXT,
                ContratId INTEGER, SocieteManuelle TEXT, Description TEXT,
                DateRealisation TEXT, DureeHeures REAL DEFAULT 0, Montant REAL DEFAULT 0,
                EstRecurrente INTEGER DEFAULT 0, Recurrence TEXT, DateProchaine TEXT,
                InterventionParentId INTEGER, Statut TEXT DEFAULT 'Planifiée',
                Commentaire TEXT, Documents TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            "CREATE TABLE IF NOT EXISTS Stock (
                Id $AI, Reference TEXT, Designation TEXT NOT NULL, Categorie TEXT,
                Quantite INTEGER DEFAULT 0, SeuilAlerte INTEGER DEFAULT 5,
                PrixUnitaire REAL DEFAULT 0, Emplacement TEXT, Fournisseur TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            "CREATE TABLE IF NOT EXISTS GestionMateriel (
                Id $AI, AssetType TEXT, AssetId INTEGER, NumeroImmo TEXT, CompteImmo TEXT,
                Exercice TEXT, BonDeCommande TEXT, DateMiseEnService TEXT, NumeroMandat TEXT,
                DateAchat TEXT, ValeurAchat REAL, ValeurVenale REAL,
                DureeAmortissement INTEGER, MontantDuMarche REAL, DateBascule TEXT,
                AnnualiteAmortissement REAL DEFAULT 0, DepreciationTotal REAL DEFAULT 0, DateCalculDepreciation TEXT, User7 TEXT, Item TEXT)",
            "CREATE TABLE IF NOT EXISTS HistoriqueSuppression (
                Id $AI, TableSource TEXT, IdOriginal INTEGER, Numero TEXT, Description TEXT,
                DateSuppression TEXT, SupprimeParLogin TEXT)",
            "CREATE TABLE IF NOT EXISTS Listes (
                Id $AI, Categorie TEXT NOT NULL, Valeur TEXT NOT NULL,
                Ordre INTEGER DEFAULT 0, Actif INTEGER DEFAULT 1)",
            "CREATE TABLE IF NOT EXISTS DemandesIntervention (
                Id $AI, Titre TEXT NOT NULL, Description TEXT, Batiment TEXT, Bureau TEXT,
                Urgence TEXT DEFAULT 'Normale', Statut TEXT DEFAULT 'Nouveau',
                CommentaireAdmin TEXT, UtilisateurId INTEGER, NomDeclarant TEXT,
                DateCreation TEXT, DateTraitement TEXT,
                DelaiRelanceJours INTEGER DEFAULT 7, DateDerniereRelance TEXT)",
            "CREATE TABLE IF NOT EXISTS Configuration (
                Id $AI, Cle TEXT NOT NULL UNIQUE, Valeur TEXT DEFAULT '', Description TEXT)",
            "CREATE TABLE IF NOT EXISTS CompteurEnergie (
                Id $AI, Nom TEXT, Type TEXT, Unite TEXT, Site TEXT,
                ContratId INTEGER, NumeroCompteur TEXT, DateInstallation TEXT, Actif INTEGER DEFAULT 1,
                SousCompteurs TEXT)",
            "CREATE TABLE IF NOT EXISTS ReleverEnergie (
                Id $AI, CompteurId INTEGER, Date TEXT, Type TEXT,
                IndexDebut REAL, IndexFin REAL, Consommation REAL, Montant REAL,
                Fournisseur TEXT, NumeroFacture TEXT, Commentaire TEXT,
                SaisieParLogin TEXT, DateSaisie TEXT,
                DetailSousCompteurs TEXT)",
            "CREATE TABLE IF NOT EXISTS IntervStockLignes (
                Id $AI, InterventionId INTEGER NOT NULL, StockId INTEGER NOT NULL,
                Quantite INTEGER NOT NULL DEFAULT 1, PrixUnitaire REAL DEFAULT 0,
                Description TEXT, DateConsommation TEXT)",
            "CREATE TABLE IF NOT EXISTS IntervDevisLignes (
                Id $AI, InterventionId INTEGER NOT NULL,
                NumeroDevis TEXT DEFAULT '',
                MontantHT REAL DEFAULT 0,
                MontantTTC REAL DEFAULT 0,
                Accepte TEXT DEFAULT '',
                Raison TEXT DEFAULT '',
                DateReception TEXT DEFAULT '')",
            "CREATE TABLE IF NOT EXISTS Documents (
                Id $AI, EntiteType TEXT NOT NULL, EntiteId INTEGER NOT NULL,
                NomFichier TEXT NOT NULL, TypeMime TEXT, Categorie TEXT DEFAULT 'autre',
                Taille INTEGER DEFAULT 0, Donnees TEXT, DateAjout TEXT, AjoutePar TEXT)",
            "CREATE TABLE IF NOT EXISTS NotesInfo (
                Id $AI, Message TEXT NOT NULL, Actif INTEGER DEFAULT 1,
                DateCreation TEXT, CreePar TEXT)",

            // ── Module Archives ───────────────────────────────────────────────
            "CREATE TABLE IF NOT EXISTS ArchivesBoite (
                Id $AI,
                NumeroBoite       TEXT NOT NULL,
                Service           TEXT,
                AgentResponsable  TEXT,
                DateVersement     TEXT,
                NombreBoites      TEXT,
                NumeroVersement   TEXT,
                DatesExtremes     TEXT,
                Localisation      TEXT,
                AnneeRevision     TEXT,
                Batiment          TEXT,
                Emplacement       TEXT,
                DUA               TEXT,
                SortFinal         TEXT,
                Periode           TEXT,
                DureeArchivage    TEXT,
                Description       TEXT,
                Statut            TEXT DEFAULT 'Active',
                CodeBarre         TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",

            "CREATE TABLE IF NOT EXISTS ArchivesDossier (
                Id $AI,
                BoiteId           INTEGER,
                NumeroBoite       TEXT,
                NumeroDossier     TEXT,
                NomPrenom         TEXT,
                Commune           TEXT,
                Departement       TEXT,
                Service           TEXT,
                Annee             TEXT,
                Mois              TEXT,
                Jour              TEXT,
                NumeroMandat      TEXT,
                Periode           TEXT,
                DUA               TEXT,
                SortFinal         TEXT,
                DureeArchivage    TEXT,
                Description       TEXT,
                Emplacement       TEXT,
                DateSolde         TEXT,
                CodeBarre         TEXT,
                Statut            TEXT DEFAULT 'Archive',
                TypeDemande       TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",

            "CREATE TABLE IF NOT EXISTS ArchivesBordereau (
                Id $AI,
                Type              TEXT NOT NULL,
                Numero            TEXT,
                DateBordereau     TEXT,
                Service           TEXT,
                Description       TEXT,
                NomFichier        TEXT,
                TypeMime          TEXT,
                Taille            INTEGER DEFAULT 0,
                Donnees           TEXT,
                CreatedAt TEXT, CreatedBy TEXT)",
            "CREATE TABLE IF NOT EXISTS PushSubscriptions (
                Id $AI,
                UserId            INTEGER NOT NULL,
                Endpoint          TEXT NOT NULL,
                P256dh            TEXT NOT NULL,
                Auth              TEXT NOT NULL,
                Platform          TEXT DEFAULT 'unknown',
                UserAgent         TEXT,
                CreatedAt         TEXT,
                LastUsedAt        TEXT,
                UNIQUE(Endpoint))",
            "CREATE TABLE IF NOT EXISTS DeclarationsInventaire (
                Id $AI,
                BienId            INTEGER,
                NumeroBien        TEXT NOT NULL,
                Type              TEXT NOT NULL DEFAULT 'presence',
                Batiment          TEXT,
                Etage             TEXT,
                NumeroBureau      TEXT,
                Commentaire       TEXT,
                RaisonDepart      TEXT,
                DestBatiment      TEXT,
                DestEtage         TEXT,
                DestBureau        TEXT,
                DestPersonne      TEXT,
                Statut            TEXT NOT NULL DEFAULT 'en_attente',
                DeclarantLogin    TEXT NOT NULL,
                DeclarantNom      TEXT,
                TraiteParLogin    TEXT,
                TraiteParNom      TEXT,
                DateDeclaration   TEXT NOT NULL,
                DateTraitement    TEXT,
                MotifRefus        TEXT)",

            "CREATE TABLE IF NOT EXISTS MobiliteCarbone (
                Id $AI,
                UtilisateurId     INTEGER NOT NULL,
                Transport         TEXT NOT NULL,
                DistanceKm        REAL NOT NULL DEFAULT 0,
                Frequence         TEXT NOT NULL DEFAULT 'jour',
                NbFrequence       REAL NOT NULL DEFAULT 1,
                FacteurCO2        REAL NOT NULL DEFAULT 0,
                Periode           TEXT,
                DateDebut         TEXT,
                DateFin           TEXT,
                Commentaire       TEXT,
                CreatedAt         TEXT,
                UpdatedAt         TEXT)",

            // ── Facturation des interventions ─────────────────────────────────
            // En-tête de facture pouvant regrouper une ou plusieurs interventions.
            //   TypeBudget = circuit budgétaire (CBDC / CHMA / autre)
            //   NumeroEJ / DateEJ = engagement juridique (référence + date)
            "CREATE TABLE IF NOT EXISTS Factures (
                Id $AI, Numero TEXT, TypeBudget TEXT DEFAULT '',
                NumeroEJ TEXT DEFAULT '', DateEJ TEXT,
                MontantHT REAL DEFAULT 0, MontantTTC REAL DEFAULT 0,
                Fournisseur TEXT DEFAULT '', DateFacture TEXT,
                Commentaire TEXT DEFAULT '',
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            // Liaison N–N facture ↔ intervention. MontantLigne = ventilation
            // (« détail ») du montant de la facture sur chaque intervention.
            "CREATE TABLE IF NOT EXISTS FactureInterventions (
                Id $AI, FactureId INTEGER NOT NULL, InterventionId INTEGER NOT NULL,
                MontantLigne REAL DEFAULT 0, Libelle TEXT DEFAULT '')",
            // Plans de maintenance préventive / de contrôle réglementaire : les
            // passages sont des interventions (Interventions.PlanId).
            "CREATE TABLE IF NOT EXISTS PlansMaintenance (
                Id $AI, Numero TEXT, Nature TEXT NOT NULL DEFAULT 'Préventive', Titre TEXT NOT NULL,
                Description TEXT, Annee INTEGER, Periodicite TEXT DEFAULT 'Personnalisée',
                TypeLiaison TEXT DEFAULT 'Bien', BienId INTEGER, EquipementsIds TEXT,
                ContratId INTEGER, SocieteManuelle TEXT,
                ModePrix TEXT DEFAULT 'passage', PrixPassage REAL DEFAULT 0, PrixGlobal REAL DEFAULT 0,
                DelaiAffichage INTEGER DEFAULT 30, Statut TEXT DEFAULT 'Actif', Commentaire TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
        ];

        foreach ($tables as $sql) {
            $this->pdo->exec($this->ddl($sql));
        }

        // Admin par défaut : déplacé APRÈS la boucle de migration des colonnes
        // (voir « Admin par défaut » plus bas). Il insérait MustChangePassword
        // alors que cette colonne n'est ajoutée que par $cols_to_add, exécuté
        // plus loin → toute installation MONO-TENANT neuve plantait au premier
        // appel (« table Utilisateurs has no column named MustChangePassword »).


        // Configuration par défaut
        if (!$this->_skipSeeds) {
            $insertIgnore("INSERT INTO Configuration (Cle, Valeur, Description) VALUES ('domaines_autorises', '', 'Domaines email autorisés séparés par virgule.')");
        }

        // Migrations colonnes idempotentes
        $cols_to_add = [
            ["Interventions",       "MontantPieces",       "REAL DEFAULT 0"],
            ["Interventions",       "MontantMainOeuvre",   "REAL DEFAULT 0"],
            ["Interventions",       "DateValidation",      "TEXT"],
            ["Interventions",       "DateArchivage",       "TEXT"],
            ["Interventions",       "DemandeId",           "INTEGER"],
            ["Interventions",       "Statut2",             "TEXT DEFAULT 'Planifiée'"],
            ["Stock",               "Source",              "TEXT DEFAULT 'Achat'"],
            ["Stock",               "ContratId",           "INTEGER"],
            ["DemandesIntervention","DelaiRelanceJours",   "INTEGER DEFAULT 7"],
            ["DemandesIntervention","DateDerniereRelance", "TEXT"],
            ["DemandesIntervention","Priorite",            "TEXT DEFAULT 'Normale'"],
            ["Stock",               "Marque",              "TEXT DEFAULT ''"],
            ["Stock",               "Modele",              "TEXT DEFAULT ''"],
            ["Stock",               "TypeArticle",         "TEXT DEFAULT ''"],
            ["ReleverEnergie",      "PeriodeDebut",        "TEXT"],
            ["ReleverEnergie",      "PeriodeFin",          "TEXT"],
            ["ReleverEnergie",      "DetailSousCompteurs", "TEXT"],
            ["Contrats",            "OptionTarifaire",     "TEXT"],
            ["Contrats",            "PuissanceSouscrite",  "REAL"],
            ["Contrats",            "PrixBaseHT",          "REAL"],
            ["Contrats",            "PrixHPHT",            "REAL"],
            ["Contrats",            "PrixHCHT",            "REAL"],
            ["Contrats",            "AbonnementHT",        "REAL"],
            ["Contrats",            "FournisseurEnergie",  "TEXT"],
            ["Contrats",            "Fluide",              "TEXT"],
            ["Contrats",            "HCDebut",             "TEXT"],
            ["Contrats",            "HCFin",               "TEXT"],
            ["Contrats",            "AbonnementTTC",       "REAL"],
            ["Contrats",            "PrixBaseTTC",         "REAL"],
            ["Contrats",            "TVARate",             "REAL"],
            ["Contrats",            "ChauffageR1",         "REAL"],
            ["Contrats",            "ChauffageR2",         "REAL"],
            // Contrats : Eau & Gaz tarification
            ["Contrats",            "EauAbonnementHT",     "REAL"],
            ["Contrats",            "EauAbonnementTTC",    "REAL"],
            ["Contrats",            "EauTVAAbo",           "REAL"],
            ["Contrats",            "EauPrixM3HT",         "REAL"],
            ["Contrats",            "EauPrixM3TTC",        "REAL"],
            ["Contrats",            "EauTVAM3",            "REAL"],
            ["Contrats",            "GazAbonnementHT",     "REAL"],
            ["Contrats",            "GazAbonnementTTC",    "REAL"],
            ["Contrats",            "GazTVAAbo",           "REAL"],
            ["Contrats",            "GazPrixM3HT",         "REAL"],
            ["Contrats",            "GazPrixM3TTC",        "REAL"],
            ["Contrats",            "GazTVAM3",            "REAL"],
            // Contrats : HTA 5 plages + HP/HC TTC
            ["Contrats",            "PrixHPTTC",           "REAL"],
            ["Contrats",            "PrixHCTTC",           "REAL"],
            ["Contrats",            "TVAKwh",              "REAL"],
            ["Contrats",            "TVAAbo",              "REAL"],
            ["Contrats",            "HtaHPHS",             "REAL"],
            ["Contrats",            "HtaHPHSTTC",          "REAL"],
            ["Contrats",            "HtaHCHS",             "REAL"],
            ["Contrats",            "HtaHCHSTTC",          "REAL"],
            ["Contrats",            "HtaHPBS",             "REAL"],
            ["Contrats",            "HtaHPBSTTC",          "REAL"],
            ["Contrats",            "HtaHCBS",             "REAL"],
            ["Contrats",            "HtaHCBSTTC",          "REAL"],
            ["Contrats",            "HtaCEE",              "REAL"],
            ["Contrats",            "HtaCEETTC",           "REAL"],
            ["Contrats",            "HtaCapa",             "REAL"],
            ["Contrats",            "HtaCapaTTC",          "REAL"],
            ["Contrats",            "HtaTVALignes",        "TEXT"],
            ["Contrats",            "ReferentClient",      "TEXT"],
            ["Contrats",            "ReferenceContrat",    "TEXT"],
            ["Contrats",            "TypeCompteur",        "TEXT"],
            // Demandes : champs contact demandeur
            ["DemandesIntervention","EmailDemandeur",      "TEXT DEFAULT ''"],
            ["DemandesIntervention","TelDemandeur",        "TEXT DEFAULT ''"],
            ["DemandesIntervention","PourAutrui",          "INTEGER DEFAULT 0"],
            ["DemandesIntervention","NomAutrui",           "TEXT DEFAULT ''"],
            ["DemandesIntervention","EmailAutrui",         "TEXT DEFAULT ''"],
            ["DemandesIntervention","TelAutrui",           "TEXT DEFAULT ''"],
            ["DemandesIntervention","Categorie",           "TEXT DEFAULT ''"],
            // Biens/Equipements : commentaire sortie
            ["Biens",              "CommentaireSortie",    "TEXT DEFAULT ''"],
            ["Equipements",        "CommentaireSortie",    "TEXT DEFAULT ''"],
            // Listes : options obligatoire et saisie libre
            ["Listes",             "Obligatoire",         "INTEGER DEFAULT 0"],
            ["Listes",             "SaisieLibre",         "INTEGER DEFAULT 0"],
            // Utilisateurs : reset password + email + tel + service + poste
            // Autorisations de consultation individuelles (JSON). Vide = l'agent
            // suit le réglage global (Configuration → Accès demandeurs).
            ["Utilisateurs",       "AccesLecture",        "TEXT DEFAULT ''"],
            ["Utilisateurs",       "ResetToken",          "TEXT"],
            ["Utilisateurs",       "ResetTokenExpiry",    "TEXT"],
            ["Utilisateurs",       "Email",               "TEXT"],
            ["Utilisateurs",       "Tel",                 "TEXT"],
            ["Utilisateurs",       "Service",             "TEXT DEFAULT ''"],
            ["Utilisateurs",       "Poste",               "TEXT DEFAULT ''"],
            // ── Microsoft enrichi (photo, lieu, société, manager) ──
            ["Utilisateurs",       "MicrosoftId",         "TEXT DEFAULT ''"],
            ["Utilisateurs",       "PhotoUrl",            "TEXT DEFAULT ''"],
            ["Utilisateurs",       "OfficeLocation",      "TEXT DEFAULT ''"],
            ["Utilisateurs",       "CompanyName",         "TEXT DEFAULT ''"],
            ["Utilisateurs",       "ManagerName",         "TEXT DEFAULT ''"],
            ["Utilisateurs",       "TelMobile",           "TEXT DEFAULT ''"],
            ["Utilisateurs",       "TelPro",              "TEXT DEFAULT ''"],
            ["Utilisateurs",       "MustChangePassword",  "INTEGER DEFAULT 0"],
            ["Utilisateurs",       "PartagePresencePlan", "INTEGER DEFAULT 0"],  // (remplacé par MasquerPresence)
            ["Utilisateurs",       "MasquerPresence",     "INTEGER DEFAULT 0"],  // opt-out présence/agenda (0 = partagé par défaut)
            // ── Compta + métadonnées ──
            ["Biens",              "CreatedAt",            "TEXT"],
            ["Biens",              "CreatedBy",            "TEXT"],
            ["Biens",              "UpdatedAt",            "TEXT"],
            ["Biens",              "UpdatedBy",            "TEXT"],
            ["Equipements",              "CreatedAt",            "TEXT"],
            ["Equipements",              "CreatedBy",            "TEXT"],
            ["Equipements",              "UpdatedAt",            "TEXT"],
            ["Equipements",              "UpdatedBy",            "TEXT"],
            ["Contrats",              "CreatedAt",            "TEXT"],
            ["Contrats",              "CreatedBy",            "TEXT"],
            ["Contrats",              "UpdatedAt",            "TEXT"],
            ["Contrats",              "UpdatedBy",            "TEXT"],
            ["Interventions",              "CreatedAt",            "TEXT"],
            ["Interventions",              "CreatedBy",            "TEXT"],
            ["Interventions",              "UpdatedAt",            "TEXT"],
            ["Interventions",              "UpdatedBy",            "TEXT"],
            ["Stock",              "CreatedAt",            "TEXT"],
            ["Stock",              "CreatedBy",            "TEXT"],
            ["Stock",              "UpdatedAt",            "TEXT"],
            ["Stock",              "UpdatedBy",            "TEXT"],
            ["GestionMateriel",       "DateBascule",            "TEXT"],
            ["GestionMateriel",       "AnnualiteAmortissement",            "REAL DEFAULT 0"],
            ["GestionMateriel",       "DepreciationTotal",            "REAL DEFAULT 0"],
            ["GestionMateriel",       "DateCalculDepreciation",            "TEXT"],
            ["GestionMateriel",       "User7",            "TEXT DEFAULT ''"],
            ["GestionMateriel",       "Item",            "TEXT DEFAULT ''"],
            ["GestionMateriel",       "EstCloture",       "INTEGER DEFAULT 0"],
            ["GestionMateriel",       "DateCloture",      "TEXT"],
            ["GestionMateriel",       "MotifCloture",     "TEXT DEFAULT ''"],
            ["GestionMateriel",       "ClotureParLogin",  "TEXT"],
            ["Biens",              "DateSortie",       "TEXT"],
            ["Equipements",        "DateSortie",       "TEXT"],
            ["DemandesIntervention","TypeLocalisation", "TEXT DEFAULT 'Standard'"],
            ["DemandesIntervention","ArchiveData",      "TEXT"],
            ["DemandesIntervention","EmailDemandeur",   "TEXT"],
            ["DemandesIntervention","TelDemandeur",     "TEXT"],
            // Contrats : contacts multiples JSON
            ["Contrats",            "ContactsJSON",      "TEXT"],
            // Stock : lien famille pour agrégation biens
            ["Stock",               "FamilleLien",       "TEXT"],
            ["Stock",               "TypeArticle",       "TEXT DEFAULT ''"],
            // Interventions : nouveaux champs fiche
            ["Interventions",       "AgentNom",            "TEXT DEFAULT ''"],
            ["Interventions",       "AgentPrenom",         "TEXT DEFAULT ''"],
            ["Interventions",       "AgentTel",            "TEXT DEFAULT ''"],
            ["Interventions",       "AgentEmail",          "TEXT DEFAULT ''"],
            ["Interventions",       "DateDemande",         "TEXT"],
            ["Interventions",       "DateIntervention",    "TEXT"],
            ["Interventions",       "RelanceChamp",        "TEXT DEFAULT ''"],
            ["Interventions",       "RelanceDate",         "TEXT"],
            ["Interventions",       "TypeBudget",          "TEXT DEFAULT ''"],
            ["Interventions",       "DateEnvoiMail",       "TEXT"],
            ["Interventions",       "CodeNumeroDemande",   "TEXT DEFAULT ''"],
            // Suivi administratif : prix HT (montant hors taxes saisi côté admin)
            ["Interventions",       "MontantHT",           "REAL DEFAULT 0"],
            ["Interventions",       "NotesJSON",           "TEXT DEFAULT '[]'"],
            // Interventions prévues : délai affichage dashboard (curatif) + historique modif dates
            ["Interventions",       "DelaiAffichageDashboard", "INTEGER DEFAULT 0"],
            ["Interventions",       "HistoriqueModifDates",    "TEXT DEFAULT '[]'"],
            // Dispense de suivi administratif : quand = 1, l'intervention peut
            // être clôturée sans CBDC/CHMA ni dates (petit dépannage interne,
            // pas de bon de commande, pas de mail au prestataire…).
            ["Interventions",       "SansSuiviAdmin",          "INTEGER DEFAULT 0"],
            // Passage d'un plan préventif / de contrôle réglementaire (v18)
            ["Interventions",       "PlanId",                  "INTEGER"],
            // Lieu / bâtiment (site, bâtiment) d'une intervention ou d'un plan (v22) :
            // texte libre. Sans lui, l'écran retombe sur le bâtiment du bien ou des équipements.
            ["Interventions",       "Lieu",                    "TEXT"],
            ["PlansMaintenance",    "Lieu",                    "TEXT"],

            // Inventaire agent : lien direct utilisateur → bien
            ["Biens",               "AffecteUserId",           "INTEGER"],

            // Déclarations inventaire : colonnes destination départ
            ["DeclarationsInventaire", "RaisonDepart",   "TEXT"],
            ["DeclarationsInventaire", "DestBatiment",   "TEXT"],
            ["DeclarationsInventaire", "DestEtage",      "TEXT"],
            ["DeclarationsInventaire", "DestBureau",     "TEXT"],
            ["DeclarationsInventaire", "DestPersonne",   "TEXT"],

            // Déclaration présence : personne en possession déclarée par l'agent
            ["DeclarationsInventaire", "PersonneDeclaree", "TEXT"],

            // Documents : liens SharePoint (raccourci vers fichier externe)
            ["Documents", "SharePointUrl",         "TEXT"],
            ["Documents", "SharePointDriveItemId", "TEXT"],
            ["Documents", "SharePointDriveId",     "TEXT"],
            ["Documents", "SharePointSiteId",      "TEXT"],
            // Horodatage de la dernière confirmation des métadonnées auprès de
            // SharePoint. Sert à afficher « infos au JJ/MM » quand SharePoint est
            // injoignable, sans jamais rapatrier le contenu du fichier.
            ["Documents", "SharePointLastSync",   "TEXT"],
            // Copie locale facultative d'un document SharePoint (contenu dans
            // Donnees) : type du contenu copié — PDF pour un fichier Office
            // converti —, date et auteur de la copie.
            ["Documents", "CopieLocaleMime",      "TEXT"],
            ["Documents", "CopieLocaleDate",      "TEXT"],
            ["Documents", "CopieLocalePar",       "TEXT"],

            // Mobilité carbone : colonnes ajoutées après création initiale
            ["MobiliteCarbone", "Transport",     "TEXT DEFAULT ''"],
            ["MobiliteCarbone", "DistanceKm",    "REAL DEFAULT 0"],
            ["MobiliteCarbone", "Frequence",     "TEXT DEFAULT 'jour'"],
            ["MobiliteCarbone", "NbFrequence",   "REAL DEFAULT 1"],
            ["MobiliteCarbone", "FacteurCO2",    "REAL DEFAULT 0"],
            ["MobiliteCarbone", "Periode",       "TEXT"],
            ["MobiliteCarbone", "DateDebut",     "TEXT"],
            ["MobiliteCarbone", "DateFin",       "TEXT"],
            ["MobiliteCarbone", "Commentaire",   "TEXT"],
            ["MobiliteCarbone", "CreatedAt",     "TEXT"],
            ["MobiliteCarbone", "UpdatedAt",     "TEXT"],
            // Périmètres de facteur et millésime : n'étaient créés qu'à l'ouverture
            // de l'écran Mobilité (routes/mobilite.php). Une base restaurée ou
            // importée sans que personne l'ait ouvert n'avait pas ces colonnes,
            // et l'import d'un dump qui les remplit échouait.
            ["MobiliteCarbone", "FacteurCO2HorsConstr", "REAL DEFAULT 0"],
            ["MobiliteCarbone", "FacteurCO2Combustion", "REAL DEFAULT 0"],
            ["MobiliteCarbone", "FacteurCO2Seul",       "REAL DEFAULT 0"],
            ["MobiliteCarbone", "Annee",                "INTEGER"],

            // Date de réception du devis (ajout v4)
            ["IntervDevisLignes", "DateReception", "TEXT DEFAULT ''"],

            // Cases complémentaires des fiches (v14) : { "cle": "valeur", … }
            ["Biens",       "ChampsPerso", "TEXT"],
            ["Equipements", "ChampsPerso", "TEXT"],
            // … puis des interventions et du stock (v23)
            ["Interventions", "ChampsPerso", "TEXT"],
            ["Stock",         "ChampsPerso", "TEXT"],

            // Facture importée de Chorus Pro (v24) : identifiant Chorus de la
            // facture reçue — évite le double import, retrouve son PDF.
            ["Factures", "ChorusId", "TEXT DEFAULT ''"],
            // Service fait constaté dans Larka (v25) : date, auteur, motif quand il
            // est constaté avant la fin de toutes les interventions rattachées.
            ["Factures", "DateServiceFait",  "TEXT"],
            ["Factures", "ServiceFaitPar",   "TEXT DEFAULT ''"],
            ["Factures", "ServiceFaitMotif", "TEXT DEFAULT ''"],
            // Origine des champs du suivi administratif (v26) : JSON
            // {"TypeBudget": {"source":"chorus","ref":"F-2026-0140"}, …}.
            // Champ absent = saisie manuelle.
            ["Interventions", "OrigineSuiviAdmin", "TEXT DEFAULT ''"],

            // Archives : colonnes des boîtes ajoutées après coup (elles n'étaient
            // créées que par ensureArchivesBoiteColumns(), propre à SQLite).
            ["ArchivesBoite", "AgentResponsable", "TEXT"],
            ["ArchivesBoite", "DateVersement",    "TEXT"],
            ["ArchivesBoite", "NombreBoites",     "TEXT"],
            ["ArchivesBoite", "NumeroVersement",  "TEXT"],
            ["ArchivesBoite", "DatesExtremes",    "TEXT"],
            ["ArchivesBoite", "Localisation",     "TEXT"],
            ["ArchivesBoite", "AnneeRevision",    "TEXT"],
            // Bordereaux : statut, localisation et boîte saisis dans le formulaire
            // mais jamais enregistrés (colonnes absentes, INSERT incomplet).
            ["ArchivesBordereau", "Statut",       "TEXT DEFAULT 'Attente Archivage'"],
            ["ArchivesBordereau", "Localisation", "TEXT"],
            ["ArchivesBordereau", "BoiteId",      "INTEGER"],

        ];
        foreach ($cols_to_add as [$table, $col, $def]) {
            try {
                $alterSql = $isPg
                    ? "ALTER TABLE $table ADD COLUMN IF NOT EXISTS $col $def"
                    : "ALTER TABLE $table ADD COLUMN $col $def";
                $this->pdo->exec($this->ddl($alterSql));
            } catch (\PDOException $e) { /* colonne déjà existante */ }
        }

        // ── Admin par défaut — uniquement si PAS en multi-tenant ─────────────
        // FIX : ce bloc DOIT rester APRÈS la boucle $cols_to_add ci-dessus.
        // Il insère MustChangePassword, colonne absente du CREATE TABLE et
        // ajoutée uniquement par cette migration. Placé avant, il plantait :
        //   - sur toute base MONO-TENANT neuve (colonne pas encore créée) ;
        //   - sur toute base ancienne dont la table Utilisateurs existait déjà
        //     et était vide (CREATE TABLE IF NOT EXISTS n'ajoute rien).
        // En multi-tenant le seed est sauté, d'où un bug resté invisible.
        if (!$this->_skipSeeds) {
            $count = $this->pdo->query("SELECT COUNT(*) FROM Utilisateurs")->fetchColumn();
            if ($count == 0) {
                $isMultiTenant = class_exists('TenantResolver', false) && TenantResolver::isMultiTenant();
                if (!$isMultiTenant) {
                    // Mode classique (pas de tenants.json) : créer admin/admin
                    // MustChangePassword=1 force l'admin à changer son mot de passe au premier login.
                    // FIX SÉCURITÉ : plus de mot de passe « admin » connu de tous.
                    // Le premier visiteur pouvait se connecter admin/admin et, en
                    // « changeant » le mot de passe imposé, prendre l'instance.
                    // Mot de passe initial aléatoire, déposé dans un fichier
                    // lisible du seul compte du serveur (data/security/).
                    $initial = rtrim(strtr(base64_encode(random_bytes(15)), '+/', 'Kx'), '=');
                    $stmt = $this->pdo->prepare("INSERT INTO Utilisateurs (Nom, Prenom, Login, MotDePasse, Role, DateCreation, Actif, MustChangePassword) VALUES ('Admin', 'Super', 'admin', :pwd, 'Gestionnaire', :date, 1, 1)");
                    $stmt->execute(['pwd' => password_hash($initial, PASSWORD_BCRYPT), 'date' => date('Y-m-d')]);
                    $secDir = __DIR__ . '/../data/security';
                    if (!is_dir($secDir)) @mkdir($secDir, 0700, true);
                    $f = $secDir . '/admin-initial.txt';
                    @file_put_contents($f, "Compte initial : admin\nMot de passe : $initial\n(à changer à la première connexion, puis supprimer ce fichier)\n");
                    @chmod($f, 0600);
                    error_log('[Larka] Compte « admin » créé ; mot de passe initial dans data/security/admin-initial.txt');
                }
                // En multi-tenant : la DB reste vide, le Super Admin crée les comptes
            }
        }

        // Listes par défaut
        if (!$this->_skipSeeds) {
            $countListes = $this->pdo->query("SELECT COUNT(*) FROM Listes")->fetchColumn();
            if ($countListes == 0) {
                $defaults = [
                    ['FamilleBien','Mobilier',1],['FamilleBien','Informatique',2],['FamilleBien','Electromenager',3],['FamilleBien','Autre',4],
                    ['SousFamilleBien','Bureau',1],['SousFamilleBien','Chaise',2],['SousFamilleBien','Ordinateur',3],['SousFamilleBien','Ecran',4],
                    ['FamilleEquipement','Plomberie',1],['FamilleEquipement','Electricite',2],['FamilleEquipement','CVC',3],['FamilleEquipement','SSI',4],
                    ['SousFamilleEquipement','Robinetterie',1],['SousFamilleEquipement','Tableau electrique',2],['SousFamilleEquipement','Climatisation',3],['SousFamilleEquipement','Detecteur incendie',4],
                    ['CategorieStock','Piece',1],['CategorieStock','Consommable',2],['CategorieStock','Outillage',3],
                    ['StatutBien','Commande',1],['StatutBien','Livre',2],
                    ['EtatAsset','Stock',1],['EtatAsset','Utilise',2],['EtatAsset','Jete/Recycle',3],['EtatAsset','Don/Vendu',4],
                    ['StatutEquipement','Commande',1],['StatutEquipement','Livre',2],['StatutEquipement','Installe',3],
                    ['StatutIntervention','Planifiée',1],['StatutIntervention','En cours',2],['StatutIntervention','Réalisée',3],
                    // Préventive et Contrôle réglementaire ont leurs propres écrans (plans).
                    ['TypeIntervention','Curative',1],['TypeIntervention','Divers',2],
                    ['PrioriteIntervention','Basse',1],['PrioriteIntervention','Normale',2],['PrioriteIntervention','Urgente',3],
                    ['StatutContrat','Actif',1],['StatutContrat','Expire',2],['StatutContrat','Resilie',3],
                    ['TypeContrat','Maintenance',1],['TypeContrat','Controle reglementaire',2],['TypeContrat','Location',3],['TypeContrat','Energie',4],['TypeContrat','Autre',5],
                    ['Batiment','Bâtiment A',1],['Batiment','Bâtiment B',2],['Batiment','Bâtiment C',3],
                    ['CategorieDemande','Plomberie',1],['CategorieDemande','Électricité',2],['CategorieDemande','Serrurerie',3],['CategorieDemande','Autre',4],
                ];
                $stmt = $this->pdo->prepare("INSERT INTO Listes (Categorie, Valeur, Ordre) VALUES (?, ?, ?)");
                foreach ($defaults as $row) { $stmt->execute($row); }
            }
        }
        // v18 : Préventive et Contrôle réglementaire ne sont plus des types à
        // choisir dans une intervention — ils ont leurs écrans (Maintenance →
        // Préventif, Contrôle réglementaire). Les interventions existantes de
        // ces types gardent leur type et apparaissent sur ces écrans.
        try {
            $this->pdo->exec("DELETE FROM Listes WHERE Categorie = 'TypeIntervention' AND Valeur IN ('Préventive', 'Contrôle réglementaire')");
        } catch (\PDOException $e) { /* table absente : rien à retirer */ }
        // ── Tables de plans, créées ICI et non plus à la demande ─────────
        //
        // ELLES N'EXISTAIENT QU'APRÈS LA PREMIÈRE VISITE DE L'ÉCRAN PLANS.
        // initPlansTables() était appelée par chaque méthode de plan, jamais à
        // la migration. Sur une base fraîche, « PlanBatiments » et les trois
        // autres n'existaient donc pas — et tout ce qui les touche sans passer
        // par l'écran échouait : import d'un jeu de données, restauration de
        // sauvegarde, requête d'inventaire.
        //
        // Une table dont l'existence dépend de l'écran qu'on a ouvert n'est pas
        // une table : c'est un effet de bord. Elle est créée avec les autres.
        try { $this->initPlansTables(); } catch (\Throwable $e) { /* best-effort */ }

        // Larka Connect (équipements raccordés) : même règle que les plans,
        // créées avec les autres tables et non à l'ouverture d'un écran.
        try { $this->initConnectTables(); } catch (\Throwable $e) { /* best-effort */ }

        // Bases PostgreSQL créées avant la version 13 du schéma : colonnes
        // décimales en float4 (voir ddl()). Une seule fois par base.
        $this->convertirReelsPg();

        // FIX PERFS : marquer le schéma comme à jour pour éviter de
        // refaire toutes les CREATE TABLE IF NOT EXISTS au prochain boot.
        // Best-effort — un échec ici n'a aucune conséquence fonctionnelle.
        $this->markSchemaCurrent();
    }

    // ══ CASES COMPLÉMENTAIRES DES FICHES (biens, équipements, interventions, stock) ══
    // Définitions : Configuration « champs_perso_<cible> » = [{cle, libelle, type}]
    // (type : texte | texte_long | date | nombre). Valeurs : colonne JSON
    // ChampsPerso de la fiche. Supprimer une case ne touche pas aux valeurs :
    // recréée sous le même nom, elle les retrouve.
    public const CHAMPS_PERSO_TYPES = ['texte', 'texte_long', 'date', 'nombre'];

    /**
     * Cibles connues → table. VOCABULAIRE FERMÉ : la table est interpolée dans
     * le SQL (compter, écrire les valeurs) ; elle ne vient donc jamais de la
     * requête, seulement de cette liste.
     */
    public const CHAMPS_PERSO_CIBLES = ['biens' => 'Biens', 'equipements' => 'Equipements',
                                        'interventions' => 'Interventions', 'stock' => 'Stock'];
    /** Libellé des fiches d'une cible, pour le Journal et les écrans. */
    public const CHAMPS_PERSO_LIBELLES = ['biens' => 'biens', 'equipements' => 'équipements',
                                          'interventions' => 'interventions', 'stock' => 'articles du stock'];

    public static function champsPersoCibleValide(string $cible): bool {
        return isset(self::CHAMPS_PERSO_CIBLES[$cible]);
    }

    public static function champsPersoCle(string $libelle): string {
        $t = function_exists('iconv') ? (string)@iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $libelle) : $libelle;
        $t = strtolower(preg_replace('/[^A-Za-z0-9]+/', '_', $t));
        $t = trim($t, '_');
        return substr($t !== '' ? $t : 'case', 0, 60);
    }

    public function getChampsPersoDefs(string $cible): array {
        if (!self::champsPersoCibleValide($cible)) return [];
        $j = json_decode($this->getConfig('champs_perso_' . $cible), true);
        if (!is_array($j)) return [];
        $out = [];
        foreach ($j as $d) {
            if (!is_array($d) || !preg_match('/^[a-z0-9_]{1,60}$/', (string)($d['cle'] ?? ''))) continue;
            $e = ['cle' => $d['cle'], 'libelle' => mb_substr(trim((string)($d['libelle'] ?? $d['cle'])), 0, 80),
                  'type' => in_array($d['type'] ?? '', self::CHAMPS_PERSO_TYPES, true) ? $d['type'] : 'texte'];
            foreach (['creee_le', 'creee_par'] as $k) if (isset($d[$k]) && is_string($d[$k])) $e[$k] = mb_substr($d[$k], 0, 60);
            $out[] = $e;
        }
        return $out;
    }

    // ── Historique des cases retirées ─────────────────────────────────────────
    // Configuration « champs_perso_<cible>_historique » = [{cle, libelle, type,
    // creee_le, creee_par, supprimee_le, supprimee_par}]. Retirer une case des
    // fiches ne l'oublie pas : on sait qu'elle a existé, quand et par qui elle a
    // été retirée, et combien de fiches gardent encore une valeur (les valeurs,
    // elles, ne sont jamais effacées). La recréer — sous la même clé — la sort
    // de l'historique et lui rend ses valeurs.
    public const CHAMPS_PERSO_SEUIL_RESSEMBLANCE = 0.75;

    public function getChampsPersoHistorique(string $cible, bool $compter = false): array {
        if (!self::champsPersoCibleValide($cible)) return [];
        $j = json_decode($this->getConfig('champs_perso_' . $cible . '_historique'), true);
        if (!is_array($j)) return [];
        $out = [];
        foreach ($j as $d) {
            if (!is_array($d) || !preg_match('/^[a-z0-9_]{1,60}$/', (string)($d['cle'] ?? ''))) continue;
            $e = ['cle' => $d['cle'], 'libelle' => mb_substr(trim((string)($d['libelle'] ?? $d['cle'])), 0, 80),
                  'type' => in_array($d['type'] ?? '', self::CHAMPS_PERSO_TYPES, true) ? $d['type'] : 'texte'];
            foreach (['creee_le', 'creee_par', 'supprimee_le', 'supprimee_par'] as $k) $e[$k] = isset($d[$k]) && is_string($d[$k]) ? mb_substr($d[$k], 0, 60) : null;
            if ($compter) $e['nb_fiches'] = $this->compterValeursChampPerso($cible, $e['cle']);
            $out[] = $e;
        }
        return $out;
    }

    /** Nombre de fiches qui gardent une valeur pour cette case. */
    public function compterValeursChampPerso(string $cible, string $cle): int {
        if (!preg_match('/^[a-z0-9_]{1,60}$/', $cle) || !self::champsPersoCibleValide($cible)) return 0;
        $table = self::CHAMPS_PERSO_CIBLES[$cible];
        // Les clés ne contiennent que [a-z0-9_] : « "cle": » ne peut pas
        // apparaître ailleurs que comme clé dans le JSON de la fiche.
        $r = $this->fetchOne("SELECT COUNT(*) AS n FROM $table WHERE ChampsPerso LIKE :motif", ['motif' => '%"' . $cle . '":%']);
        return (int)($r['n'] ?? 0);
    }

    /** Libellé ramené à ses mots (minuscules, sans accents ni ponctuation, sans « de », « la »…). */
    public static function champsPersoMots(string $libelle): string {
        $t = function_exists('iconv') ? (string)@iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $libelle) : $libelle;
        $t = strtolower(preg_replace('/[^A-Za-z0-9]+/', ' ', $t));
        $mots = array_filter(explode(' ', $t), fn($m) => $m !== '' && !in_array($m, ['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'a', 'au', 'aux', 'en', 'et', 'un', 'une'], true));
        return implode(' ', $mots);
    }

    /**
     * Ressemblance de deux libellés, de 0 à 1 : la meilleure de deux mesures,
     * l'une sensible aux fautes de frappe (distance d'édition), l'autre aux mots
     * déplacés ou abrégés (paires de lettres communes). « N° d'inventaire » et
     * « N° inventaire » valent 1 ; « Garantie » et « Garanti », 0,92 ;
     * « Code analytique » et « Code analityque », 0,86. Même calcul côté client
     * (js/ui.js, ChampsPerso.similarite) : l'avertissement à la saisie et le
     * contrôle à l'enregistrement disent la même chose.
     */
    public static function similariteLibelles(string $a, string $b): float {
        $a = str_replace(' ', '', self::champsPersoMots($a));
        $b = str_replace(' ', '', self::champsPersoMots($b));
        if ($a === '' || $b === '') return 0.0;
        if ($a === $b) return 1.0;
        $a = substr($a, 0, 120); $b = substr($b, 0, 120);
        $lev = 1 - levenshtein($a, $b) / max(strlen($a), strlen($b));
        $paires = function (string $s): array { $p = []; for ($i = 0; $i < strlen($s) - 1; $i++) { $k = substr($s, $i, 2); $p[$k] = ($p[$k] ?? 0) + 1; } return $p; };
        $pa = $paires($a); $pb = $paires($b);
        $communes = 0; foreach ($pa as $k => $n) $communes += min($n, $pb[$k] ?? 0);
        $total = array_sum($pa) + array_sum($pb);
        $dice = $total ? 2 * $communes / $total : 0.0;
        return round(max($lev, $dice), 3);
    }

    /**
     * Cases NOUVELLES de $defs qui ressemblent (≥ 75 %) à une case existante, à
     * une case retirée, ou à une autre case nouvelle : la faute de frappe qui
     * crée « Garanti » à côté de « Garantie », ou recrée « N° inventaire » au
     * lieu de restaurer « N° d'inventaire » et ses valeurs.
     */
    public function champsPersoRessemblances(string $cible, array $defs): array {
        $avant = $this->getChampsPersoDefs($cible);
        $clesAvant = array_column($avant, 'cle');
        $hist = $this->getChampsPersoHistorique($cible);
        $clesHist = array_column($hist, 'cle');
        $nouvelles = [];
        foreach ($defs as $d) {
            if (!is_array($d)) continue;
            $lib = trim((string)($d['libelle'] ?? ''));
            if ($lib === '') continue;
            $cle = (string)($d['cle'] ?? '');
            if ($cle !== '' && (in_array($cle, $clesAvant, true) || in_array($cle, $clesHist, true))) continue;   // existante ou restaurée
            $nouvelles[] = $lib;
        }
        $gardees = [];
        foreach ($defs as $d) if (is_array($d) && in_array((string)($d['cle'] ?? ''), $clesAvant, true)) $gardees[] = (string)$d['cle'];
        $out = [];
        foreach ($nouvelles as $i => $lib) {
            $cands = [];
            foreach ($avant as $e) $cands[] = $e + ['statut' => in_array($e['cle'], $gardees, true) ? 'existante' : 'retiree_maintenant'];
            foreach ($hist as $e) $cands[] = $e + ['statut' => 'supprimee'];
            foreach ($nouvelles as $j => $autre) if ($j < $i) $cands[] = ['cle' => '', 'libelle' => $autre, 'type' => '', 'statut' => 'nouvelle'];
            foreach ($cands as $c) {
                $sim = self::similariteLibelles($lib, (string)$c['libelle']);
                if ($sim < self::CHAMPS_PERSO_SEUIL_RESSEMBLANCE) continue;
                $r = ['libelle' => $lib, 'ressemble_a' => $c['libelle'], 'cle' => $c['cle'], 'statut' => $c['statut'],
                      'similarite' => $sim];
                if ($c['statut'] === 'supprimee') {
                    $r['supprimee_le'] = $c['supprimee_le'] ?? null;
                    $r['nb_fiches'] = $this->compterValeursChampPerso($cible, (string)$c['cle']);
                }
                $out[] = $r;
            }
        }
        return $out;
    }

    /** Enregistre les définitions (normalisées, clés uniques, 100 au plus). */
    public function setChampsPersoDefs(string $cible, array $defs, string $login = ''): array {
        if (!self::champsPersoCibleValide($cible)) throw new \InvalidArgumentException('Cible inconnue.');
        $avant = [];
        foreach ($this->getChampsPersoDefs($cible) as $e) $avant[$e['cle']] = $e;
        $hist = [];
        foreach ($this->getChampsPersoHistorique($cible) as $e) $hist[$e['cle']] = $e;
        $maintenant = date('Y-m-d H:i:s');
        $out = []; $vues = [];
        foreach ($defs as $d) {
            if (!is_array($d)) continue;
            $lib = mb_substr(trim(preg_replace('/\s+/u', ' ', (string)($d['libelle'] ?? ''))), 0, 80);
            if ($lib === '') continue;
            $cle = (string)($d['cle'] ?? '');
            if (!preg_match('/^[a-z0-9_]{1,60}$/', $cle)) $cle = self::champsPersoCle($lib);
            $base = $cle; $n = 2;
            while (isset($vues[$cle])) $cle = substr($base, 0, 56) . '_' . $n++;
            $vues[$cle] = true;
            $e = ['cle' => $cle, 'libelle' => $lib,
                  'type' => in_array($d['type'] ?? '', self::CHAMPS_PERSO_TYPES, true) ? $d['type'] : 'texte'];
            // Date de création : gardée pour une case existante, reprise de
            // l'historique pour une case restaurée, posée pour une nouvelle.
            $orig = $avant[$cle] ?? $hist[$cle] ?? null;
            $e['creee_le'] = $orig['creee_le'] ?? ($orig ? null : $maintenant);
            $e['creee_par'] = $orig['creee_par'] ?? ($orig ? null : ($login !== '' ? $login : null));
            $out[] = array_filter($e, fn($v) => $v !== null);
            if (count($out) >= 100) break;
        }
        // Historique : les cases qui disparaissent y entrent, celles qui
        // reviennent en sortent.
        $restaurees = []; $retirees = []; $creees = [];
        foreach ($vues as $cle => $_) {
            if (isset($hist[$cle])) { $restaurees[] = $hist[$cle]['libelle']; unset($hist[$cle]); }
            elseif (!isset($avant[$cle])) $creees[] = $cle;
        }
        foreach ($avant as $cle => $e) {
            if (isset($vues[$cle])) continue;
            $hist[$cle] = $e + ['supprimee_le' => $maintenant, 'supprimee_par' => $login !== '' ? $login : null];
            $retirees[] = $e['libelle'];
        }
        $this->setConfig('champs_perso_' . $cible, json_encode($out, JSON_UNESCAPED_UNICODE));
        $this->setConfig('champs_perso_' . $cible . '_historique', json_encode(array_values(array_map(
            fn($e) => array_intersect_key($e, array_flip(['cle', 'libelle', 'type', 'creee_le', 'creee_par', 'supprimee_le', 'supprimee_par'])), $hist)),
            JSON_UNESCAPED_UNICODE));
        if (($creees || $retirees || $restaurees) && class_exists('Journal')) {
            $quoi = self::CHAMPS_PERSO_LIBELLES[$cible];
            $libCreees = array_map(fn($c) => current(array_filter($out, fn($e) => $e['cle'] === $c))['libelle'] ?? $c, $creees);
            $parts = [];
            if ($libCreees)  $parts[] = 'ajoutée(s) : « ' . implode(' », « ', $libCreees) . ' »';
            if ($retirees)   $parts[] = 'retirée(s) : « ' . implode(' », « ', $retirees) . ' » (valeurs conservées)';
            if ($restaurees) $parts[] = 'restaurée(s) : « ' . implode(' », « ', $restaurees) . ' »';
            try { Journal::info('inventaire', "Cases des fiches $quoi " . implode(' ; ', $parts) . ($login !== '' ? " — par $login" : ''), ['cible' => $cible]); }
            catch (\Throwable $e) { /* le journal ne bloque jamais l'enregistrement */ }
        }
        return $out;
    }

    /** Ajoute les cases absentes (import), sans toucher aux existantes. */
    public function ajouterChampsPersoDefs(string $cible, array $nouvelles, string $login = ''): array {
        $defs = $this->getChampsPersoDefs($cible);
        $cles = array_column($defs, 'cle');
        foreach ($nouvelles as $d) {
            if (!is_array($d)) continue;
            $cle = (string)($d['cle'] ?? '');
            if ($cle !== '' && in_array($cle, $cles, true)) continue;
            $defs[] = $d; $cles[] = $cle;
        }
        return $this->setChampsPersoDefs($cible, $defs, $login);
    }

    /**
     * Valeurs des cases d'une fiche, FUSIONNÉES avec celles déjà enregistrées
     * (une case absente de $vals n'est pas effacée ; une valeur vide l'efface).
     */
    public function setChampsPersoValeurs(string $cible, int $id, array $vals): void {
        // Une cible inconnue n'écrit RIEN (et surtout pas dans Biens par défaut,
        // comme le faisait l'ancien « sinon Biens »).
        if (!self::champsPersoCibleValide($cible)) return;
        $table = self::CHAMPS_PERSO_CIBLES[$cible];
        $row = $this->fetchOne("SELECT ChampsPerso FROM $table WHERE Id = :id", ['id' => $id]);
        if (!$row) return;
        $cur = json_decode((string)($row['ChampsPerso'] ?? ''), true);
        if (!is_array($cur)) $cur = [];
        foreach ($vals as $k => $v) {
            if (!is_string($k) || !preg_match('/^[a-z0-9_]{1,60}$/', $k)) continue;
            $v = is_scalar($v) ? trim((string)$v) : '';
            if ($v === '') unset($cur[$k]); else $cur[$k] = mb_substr($v, 0, 2000);
        }
        $this->execute("UPDATE $table SET ChampsPerso = :v WHERE Id = :id",
            ['v' => $cur ? json_encode($cur, JSON_UNESCAPED_UNICODE) : null, 'id' => $id]);
    }

    // ══ CONFIGURATION ══
    public function getConfig(string $cle): string {
        $row = $this->fetchOne("SELECT Valeur FROM Configuration WHERE Cle = :cle", ['cle' => $cle]);
        return $row['Valeur'] ?? '';
    }
    public function setConfig(string $cle, string $valeur): void {
        $driver = $this->driver;   // dialecte de CETTE base (cf. initTables)
        if ($driver === 'pgsql') {
            $this->execute(
                "INSERT INTO Configuration (Cle, Valeur) VALUES (:cle, :val) ON CONFLICT(Cle) DO UPDATE SET Valeur = EXCLUDED.Valeur",
                ['cle' => $cle, 'val' => $valeur]
            );
        } elseif ($driver === 'mariadb' || $driver === 'mysql') {
            $this->execute(
                "INSERT INTO Configuration (Cle, Valeur) VALUES (:cle, :val) ON DUPLICATE KEY UPDATE Valeur = VALUES(Valeur)",
                ['cle' => $cle, 'val' => $valeur]
            );
        } else {
            $this->execute(
                "INSERT INTO Configuration (Cle, Valeur) VALUES (:cle, :val) ON CONFLICT(Cle) DO UPDATE SET Valeur = excluded.Valeur",
                ['cle' => $cle, 'val' => $valeur]
            );
        }
    }
        public function getAllConfig(): array {
        return $this->fetchAll("SELECT * FROM Configuration ORDER BY Cle");
    }

    // ══ DOMAINES EMAIL ══
    public function isEmailDomainAllowed(string $email): bool {
        $emailDomain = strtolower((string)substr((string)strrchr($email, '@'), 1));
        // FIX SÉCURITÉ : « acces.domaine_email_autorise » (config.json),
        // documenté comme restreignant les comptes OAuth à un domaine, était lu
        // (ALLOWED_EMAIL_DOMAIN) mais jamais appliqué. Il l'est désormais, EN
        // PLUS de la liste « domaines_autorises » de la Configuration.
        // Accepte un domaine, une liste « a.fr, b.fr » ou un tableau JSON.
        if (defined('ALLOWED_EMAIL_DOMAIN')) {
            $v = ALLOWED_EMAIL_DOMAIN;
            $liste = is_array($v) ? $v : preg_split('/[\s,;]+/', (string)$v);
            $liste = array_values(array_filter(array_map(
                static fn($d) => strtolower(ltrim(trim((string)$d), '@')), $liste ?: [])));
            if ($liste && !in_array($emailDomain, $liste, true)) return false;
        }
        $domainesConfig = $this->getConfig('domaines_autorises');
        if (empty(trim($domainesConfig))) return true;
        $domaines = array_filter(array_map('trim', explode(',', $domainesConfig)));
        if (empty($domaines)) return true;
        $emailDomain = strtolower(substr(strrchr($email, '@'), 1));
        return in_array($emailDomain, array_map('strtolower', $domaines));
    }

    /**
     * Une liste de domaines autorisés est-elle configurée (config.json ou
     * Configuration) ? Sans elle, la connexion OAuth ne doit pas créer de
     * compte pour n'importe quelle adresse Google/Microsoft.
     */
    public function domainesOAuthConfigures(): bool {
        $v = defined('ALLOWED_EMAIL_DOMAIN') ? ALLOWED_EMAIL_DOMAIN : '';
        $l = is_array($v) ? $v : preg_split('/[\s,;]+/', (string)$v);
        if (array_filter(array_map('trim', $l ?: []))) return true;
        return trim($this->getConfig('domaines_autorises')) !== '';
    }

    /** Un compte existe-t-il déjà sous ce login ? */
    public function loginExiste(string $login): bool {
        return (bool)$this->fetchOne("SELECT Id FROM Utilisateurs WHERE LOWER(Login) = LOWER(:l)", ['l' => $login]);
    }

    // ══ LISTES ══
    public function getListe(string $categorie): array {
        return $this->fetchAll("SELECT * FROM Listes WHERE Categorie = :cat AND Actif = 1 ORDER BY Ordre, Valeur", ['cat' => $categorie]);
    }
    /**
     * Les deux réglages d'une catégorie de liste : obligatoire, saisie libre.
     *
     * Exactement ceux des listes du cœur. Il y a eu ici quatre réglages — on
     * pouvait aussi autoriser ou refuser l'ajout et le retrait de valeurs par
     * les utilisateurs. C'étaient des permissions dont personne n'avait besoin :
     * dans Configuration, ajouter une valeur ou la désactiver est ce qu'on fait
     * normalement, pas un droit à s'accorder. Deux cases de plus pour un réglage
     * que personne ne décochait.
     *
     * « SELECT * », JAMAIS DE COLONNES NOMMÉES SUR « Listes ».
     * « Obligatoire » et « SaisieLibre » n'existent pas dans les bases
     * antérieures. Les nommer fait échouer la requête entière — et comme
     * l'appelant attrape l'exception, l'échec est SILENCIEUX : la valeur n'est
     * pas ajoutée, la liste reste vide, et rien n'explique pourquoi. Le même
     * piège est déjà documenté dans resoudreListes() ; il a été retendu ici en
     * ajoutant deux colonnes et en les nommant.
     */
    public function reglagesCategorie(string $categorie): array
    {
        $l = [];
        try {
            $st = $this->getPdo()->prepare(
                'SELECT * FROM Listes WHERE Categorie = :c LIMIT 1');
            $st->execute([':c' => $categorie]);
            $l = $st->fetch(PDO::FETCH_ASSOC) ?: [];
        } catch (\Throwable $e) { /* table absente : les défauts conviennent */ }

        // ── Deux cas envoient vers Config, et le second manquait ─────────
        //
        // 1. CATÉGORIE VIDE. Les réglages ne peuvent pas vivre sur des lignes
        //    qui n'existent pas. C'est ce qui permet de configurer une liste
        //    AVANT d'y mettre la moindre valeur.
        //
        // 2. COLONNES ABSENTES. « Obligatoire » et « SaisieLibre » n'existent
        //    pas dans les bases antérieures à leur migration. L'UPDATE échoue
        //    alors, setReglagesCategorie() se rabat sur Config — mais la
        //    relecture, elle, trouvait une ligne et s'arrêtait là. Elle lisait
        //    donc « 0 » sur une colonne inexistante et ne consultait jamais
        //    l'endroit où la valeur venait d'être écrite.
        //
        //    Résultat vu de l'écran : on coche la case, on enregistre sans
        //    erreur, on rouvre, la case est décochée. Rien dans les journaux.
        //
        // Une ligne SANS la colonne signale un schéma ancien, pas une catégorie
        // sans réglage : les deux méritent le repli.
        if ($l === [] || !array_key_exists('Obligatoire', $l)) {
            $j = json_decode((string)$this->getConfig('liste_cfg_' . $categorie), true);
            $l = is_array($j) ? $j : [];
        }
        return [
            'obligatoire' => (int)($l['Obligatoire'] ?? $l['obligatoire'] ?? 0),
            'libre'       => (int)($l['SaisieLibre'] ?? $l['libre'] ?? 0),
        ];
    }

    /**
     * Pose les réglages sur TOUTE la catégorie, en une requête.
     *
     * L'écran de configuration bouclait côté client sur chaque valeur, en
     * appelant l'API une fois par ligne : lent, et surtout partiellement appliqué
     * si l'un des appels échouait — la liste se retrouvait avec des lignes
     * réglées et d'autres non, alors que le réglage vaut pour la catégorie.
     */
    public function setReglagesCategorie(string $categorie, int $obligatoire,
                                          int $libre): int
    {
        $touchees = 0;
        try {
            $st = $this->getPdo()->prepare(
                'UPDATE Listes SET Obligatoire = :o, SaisieLibre = :l '
                . 'WHERE Categorie = :c');
            $st->execute([':o' => $obligatoire, ':l' => $libre, ':c' => $categorie]);
            $touchees = $st->rowCount();
        } catch (\Throwable $e) {
            // Colonnes absentes d'une base antérieure : on retombe sur Config,
            // et $touchees reste à 0 — ce qui déclenche l'écriture plus bas.
            $touchees = 0;
        }

        // Catégorie vide : on garde le réglage de côté pour qu'il s'applique
        // aux valeurs à venir, et pour que l'écran le réaffiche.
        if ($touchees === 0) {
            $this->setConfig('liste_cfg_' . $categorie, json_encode([
                'obligatoire' => $obligatoire, 'libre' => $libre,
            ]));
        } else {
            // La catégorie a des lignes : elles portent désormais le réglage.
            // On efface le repli, sinon deux sources coexistent et finissent par
            // diverger — celle qu'on lit dépendrait de l'ordre des opérations.
            $this->setConfig('liste_cfg_' . $categorie, '');
        }
        return $touchees;
    }

    public function getAllListes(): array {
        $rows = $this->fetchAll("SELECT * FROM Listes ORDER BY Categorie, Ordre, Valeur");
        $grouped = [];
        foreach ($rows as $row) { $grouped[$row['Categorie']][] = $row; }
        return $grouped;
    }
    /**
     * Ajoute une valeur à une catégorie.
     *
     * `$obligatoire` et `$saisieLibre` à null : la valeur HÉRITE des réglages
     * de sa catégorie, lus par reglagesCategorie() — lignes existantes d'abord,
     * puis Config pour une catégorie encore vide.
     *
     * C'EST LA PREMIÈRE VALEUR QUI POSAIT PROBLÈME.
     * L'écran de configuration calculait ces deux drapeaux côté client, en
     * copiant ceux d'une valeur déjà présente. Sur une catégorie VIDE il n'y en
     * a aucune : les drapeaux tombaient à zéro, et la ligne était insérée avec
     * « obligatoire = non ». Un administrateur qui cochait « champ
     * obligatoire » sur une liste vide — réglage rangé dans Config faute de
     * lignes — puis ajoutait sa première valeur, écrasait son propre réglage
     * sans le savoir. Aucune erreur, aucun astérisque, aucune explication.
     *
     * Le calcul revient donc au serveur, seul endroit qui connaisse les deux
     * sources.
     */
    public function addListeValeur(string $categorie, string $valeur, int $ordre = 0, ?int $obligatoire = null, ?int $saisieLibre = null): int {
        if ($obligatoire === null || $saisieLibre === null) {
            $r = $this->reglagesCategorie($categorie);
            $obligatoire ??= $r['obligatoire'];
            $saisieLibre ??= $r['libre'];
        }
        $this->execute(
            "INSERT INTO Listes (Categorie, Valeur, Ordre, Actif, Obligatoire, SaisieLibre) VALUES (:cat, :val, :ordre, 1, :oblig, :libre)",
            ['cat' => $categorie, 'val' => $valeur, 'ordre' => $ordre, 'oblig' => $obligatoire, 'libre' => $saisieLibre]
        );
        return $this->lastId();
    }

    public function updateListeValeur(int $id, string $valeur, int $ordre, int $actif, int $obligatoire = 0, int $saisieLibre = 0): void {
        $this->execute("UPDATE Listes SET Valeur = :val, Ordre = :ordre, Actif = :actif, Obligatoire = :oblig, SaisieLibre = :libre WHERE Id = :id", ['val' => $valeur, 'ordre' => $ordre, 'actif' => $actif, 'oblig' => $obligatoire, 'libre' => $saisieLibre, 'id' => $id]);
    }
    /**
     * Mapping Catégorie de liste → [ [Table, Colonne], ... ]
     */
    private function getListeCategorieMapping(): array {
        return [
            'FamilleBien'           => [['Biens','Famille']],
            'SousFamilleBien'       => [['Biens','SousFamille']],
            'StatutBien'            => [['Biens','Statut']],
            'EtatAsset'             => [['Biens','Etat'],['Equipements','Etat']],
            'Batiment'              => [['Biens','Batiment'],['Equipements','Batiment'],['DemandesIntervention','Batiment']],
            'FamilleEquipement'     => [['Equipements','Famille']],
            'SousFamilleEquipement' => [['Equipements','SousFamille']],
            'StatutEquipement'      => [['Equipements','Statut']],
            'TypeIntervention'      => [['Interventions','Type']],
            'PrioriteIntervention'  => [['Interventions','Priorite']],
            'StatutIntervention'    => [['Interventions','Statut']],
            'TypeContrat'           => [['Contrats','Type']],
            'StatutContrat'         => [['Contrats','Statut']],
            'CategorieStock'        => [['Stock','Categorie']],
            'CategorieDemande'      => [['DemandesIntervention','Categorie']],
        ];
    }

    /**
     * Vérifie si une valeur de liste est utilisée dans les données.
     * Retourne ['used' => bool, 'count' => int, 'tables' => [...]]
     */
    public function getListeValeurUsage(int $id): array {
        $row = $this->fetchOne("SELECT Categorie, Valeur FROM Listes WHERE Id = :id", ['id' => $id]);
        if (!$row) return ['used' => false, 'count' => 0, 'tables' => []];

        $mapping = $this->getListeCategorieMapping();
        $targets = $mapping[$row['Categorie']] ?? [];
        $totalCount = 0;
        $usedTables = [];

        foreach ($targets as [$table, $col]) {
            $sql = "SELECT COUNT(*) AS cnt FROM $table WHERE $col = :val";
            $r = $this->fetchOne($sql, ['val' => $row['Valeur']]);
            $cnt = (int)($r['cnt'] ?? 0);
            if ($cnt > 0) {
                $totalCount += $cnt;
                $usedTables[] = ['table' => $table, 'colonne' => $col, 'count' => $cnt];
            }
        }

        return [
            'used'   => $totalCount > 0,
            'count'  => $totalCount,
            'tables' => $usedTables,
            'valeur' => $row['Valeur'],
            'categorie' => $row['Categorie'],
        ];
    }

    /**
     * Supprime ou désactive une valeur de liste.
     * - Si non utilisée : suppression physique (DELETE)
     * - Si utilisée : soft-delete (Actif = 0)
     * Retourne ['action' => 'deleted'|'deactivated', 'count' => int]
     */
    public function deleteListeValeur(int $id): array {
        $usage = $this->getListeValeurUsage($id);

        if ($usage['used']) {
            // Soft-delete : désactiver seulement
            $this->execute("UPDATE Listes SET Actif = 0 WHERE Id = :id", ['id' => $id]);
            return ['action' => 'deactivated', 'count' => $usage['count'], 'tables' => $usage['tables']];
        } else {
            // Suppression physique : aucune donnée ne la référence
            $this->execute("DELETE FROM Listes WHERE Id = :id", ['id' => $id]);
            return ['action' => 'deleted', 'count' => 0];
        }
    }

    /**
     * Suppression forcée (physique) d'une valeur de liste, même si utilisée.
     * Les données existantes conserveront leur valeur textuelle.
     */
    public function forceDeleteListeValeur(int $id): void {
        $this->execute("DELETE FROM Listes WHERE Id = :id", ['id' => $id]);
    }

    // ══ NOTES INFO (banderole demandeur) ══
    public function getAllNotesInfo(): array {
        return $this->fetchAll("SELECT * FROM NotesInfo WHERE Actif=1 ORDER BY DateCreation DESC");
    }
    public function getAllNotesInfoAdmin(): array {
        return $this->fetchAll("SELECT * FROM NotesInfo ORDER BY DateCreation DESC");
    }
    public function addNoteInfo(string $message, string $login): int {
        $this->execute("INSERT INTO NotesInfo (Message, Actif, DateCreation, CreePar) VALUES (:msg, 1, :date, :login)",
            ['msg' => $message, 'date' => date('Y-m-d H:i:s'), 'login' => $login]);
        return $this->lastId();
    }
    public function updateNoteInfo(int $id, string $message, int $actif): void {
        $this->execute("UPDATE NotesInfo SET Message=:msg, Actif=:actif WHERE Id=:id",
            ['msg' => $message, 'actif' => $actif, 'id' => $id]);
    }
    public function deleteNoteInfo(int $id): void {
        $this->execute("DELETE FROM NotesInfo WHERE Id=:id", ['id' => $id]);
    }

    // ══ HELPERS ══
    // NB : `public` (et non `private`) car AssistantTools et routes/assistant.php
    // l'appellent depuis l'extérieur — comme fetchOne() juste en dessous.
    public function fetchAll(string $sql, array $params = []): array {
        $stmt = $this->pdo->prepare($sql); $stmt->execute($params);
        $rows = $stmt->fetchAll();
        if ($this->driver === 'pgsql' && !empty($rows)) {
            return array_map([$this, 'remapRow'], $rows);
        }
        return $rows;
    }
    public function fetchOne(string $sql, array $params = []): ?array {
        $stmt = $this->pdo->prepare($sql); $stmt->execute($params); $row = $stmt->fetch();
        if (!$row) return null;
        return ($this->driver === 'pgsql') ? $this->remapRow($row) : $row;
    }
    /** Indicateur paresseux : le resync préventif a-t-il été fait dans cette requête PHP ? */
    private static bool $_pgSequencesResynced = false;

    /**
     * Exécute une écriture SQL et l'inscrit au journal d'audit.
     *
     * Greffer l'audit ICI plutôt que dans chaque méthode add / update / delete
     * donne une couverture totale et automatique : toute écriture passant par
     * la couche d'accès est tracée, y compris celles ajoutées plus tard.
     */
    public function execute(string $sql, array $params = []): void {
        $this->executeInterne($sql, $params);

        // CAPITAL : figer lastInsertId() AVANT d'écrire au journal.
        // L'audit insère une ligne dans la table Journal, ce qui écrase
        // lastInsertId() sur la même connexion PDO. Sans cette capture, tous
        // les add*() — qui appellent lastId() juste après execute() —
        // retourneraient l'identifiant de la ligne de journal au lieu de celui
        // de l'entité créée. C'est lastId() qui lit cette valeur figée.
        try { $this->_dernierIdInsere = (int)$this->pdo->lastInsertId(); }
        catch (\Throwable $e) { $this->_dernierIdInsere = 0; }

        $this->auditerEcriture($sql, $params, $this->_dernierIdInsere);
        $this->_idApresAudit = $this->idCourant();
    }

    /** Dernier identifiant auto-généré, figé avant l'écriture du journal. */
    private int $_dernierIdInsere = 0;
    /** lastInsertId() juste après l'audit : s'il a bougé depuis, une insertion directe ($this->pdo) a suivi. */
    private ?int $_idApresAudit = null;

    private function idCourant(): ?int
    {
        try { return (int)$this->pdo->lastInsertId(); } catch (\Throwable $e) { return null; }
    }

    /**
     * Inscrit une écriture au journal. Best-effort absolu : une panne de
     * journalisation ne doit jamais faire échouer l'écriture métier qui, elle,
     * a déjà réussi.
     */
    private function auditerEcriture(string $sql, array $params, int $idInsere = 0): void {
        try {
            if (!class_exists('Journal')) return;
            if (!preg_match('/^\s*(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i', $sql, $m)) {
                return; // DDL, SELECT, PRAGMA… : hors périmètre
            }
            $table = $m[2];
            // Ne pas auditer le journal lui-même (bruit + risque de boucle).
            if (in_array(strtolower($table), ['journal', 'sessions', 'pushsubscriptions'], true)) return;

            $op = str_starts_with(strtoupper(ltrim($m[1])), 'INSERT') ? 'CREATE'
                : (str_starts_with(strtoupper(ltrim($m[1])), 'UPDATE') ? 'UPDATE' : 'DELETE');

            // Identifiant de l'enregistrement touché. Pour un UPDATE/DELETE on le
            // lit dans la clause WHERE (et non dans n'importe quel paramètre lié
            // nommé « id », qui peut désigner une tout autre table dans une
            // requête à plusieurs conditions). Pour un INSERT, lastInsertId().
            $entiteId = 0;
            if ($op === 'CREATE') {
                $entiteId = $idInsere;
            } elseif (preg_match('/\bWHERE\b.*?\bId\s*=\s*:(\w+)/is', $sql, $w)) {
                $cle = $w[1];
                if (isset($params[$cle]) && is_numeric($params[$cle])) $entiteId = (int)$params[$cle];
            }

            Journal::log(Journal::AUDIT, 'donnees', $op . ' ' . $table . ($entiteId ? '#' . $entiteId : ''), [
                'action'     => $op,
                'entiteType' => $table,
                'entiteId'   => $entiteId,
                'champs'     => $params,
            ]);
        } catch (\Throwable $e) { /* jamais bloquant */ }
    }

    private function executeInterne(string $sql, array $params = []): void {
        // Resync lazy : la PREMIÈRE fois qu'on fait un INSERT en Postgres dans cette requête,
        // on resynchronise toutes les séquences pour éviter les bugs 23505.
        if ($this->driver === 'pgsql'
            && !self::$_pgSequencesResynced
            && preg_match('/^\s*INSERT\s+/i', $sql)) {
            self::$_pgSequencesResynced = true;
            try { $this->resyncAllPgSequences(); } catch (\Throwable $e) { /* silencieux */ }
        }

        // Si on est dans une transaction Postgres, créer un savepoint interne
        // pour permettre le retry après resync (sinon la transaction passe en "aborted").
        $useInternalSP = false;
        $spName = null;
        if ($this->driver === 'pgsql'
            && $this->pdo->inTransaction()
            && preg_match('/^\s*INSERT\s+/i', $sql)) {
            try {
                $spName = 'sp_exec_' . substr(md5(uniqid('', true)), 0, 12);
                $this->pdo->exec("SAVEPOINT $spName");
                $useInternalSP = true;
            } catch (\Throwable $_) { $useInternalSP = false; }
        }

        try {
            $this->pdo->prepare($sql)->execute($params);
            // Tout s'est bien passé : release le savepoint
            if ($useInternalSP) {
                try { $this->pdo->exec("RELEASE SAVEPOINT $spName"); } catch (\Throwable $_) {}
            }
        } catch (\PDOException $e) {
            // Rollback au savepoint pour libérer la transaction de l'état "aborted"
            if ($useInternalSP) {
                try { $this->pdo->exec("ROLLBACK TO SAVEPOINT $spName"); } catch (\Throwable $_) {}
            }
            // Filet de sécurité : 23505 sur PK → on resynchronise et on retry.
            if ($this->driver === 'pgsql'
                && ($e->getCode() === '23505' || str_contains((string)$e->getMessage(), 'duplicate key'))
                && preg_match('/^\s*INSERT\s+INTO\s+["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?/i', $sql, $m)
                && str_contains((string)$e->getMessage(), '_pkey')) {
                $table = $m[1];
                if ($this->resyncPgSequence($table, 'Id')) {
                    // Retry dans un nouveau savepoint
                    if ($useInternalSP) {
                        try { $this->pdo->exec("SAVEPOINT $spName"); } catch (\Throwable $_) {}
                    }
                    try {
                        $this->pdo->prepare($sql)->execute($params);
                        if ($useInternalSP) {
                            try { $this->pdo->exec("RELEASE SAVEPOINT $spName"); } catch (\Throwable $_) {}
                        }
                        return;
                    } catch (\Throwable $e2) {
                        if ($useInternalSP) {
                            try { $this->pdo->exec("ROLLBACK TO SAVEPOINT $spName"); $this->pdo->exec("RELEASE SAVEPOINT $spName"); } catch (\Throwable $_) {}
                        }
                        throw $e2;
                    }
                }
            }
            // Release le savepoint vide (le rollback a déjà annulé son contenu)
            if ($useInternalSP) {
                try { $this->pdo->exec("RELEASE SAVEPOINT $spName"); } catch (\Throwable $_) {}
            }
            throw $e;
        }
    }
    /**
     * Dernier identifiant inséré. Lit la valeur figée par execute() plutôt que
     * d'interroger PDO : l'écriture du journal d'audit qui suit chaque INSERT
     * décale sinon lastInsertId() vers la table Journal.
     */
    private function lastId(): int {
        $courant = $this->idCourant();
        // Valeur figée par execute(), sauf si une insertion directe (pdo->prepare) a eu lieu depuis :
        // sans ce contrôle, un add*() qui n'emprunte pas execute() rendait l'identifiant d'une écriture précédente.
        if ($this->_dernierIdInsere > 0 && $courant === $this->_idApresAudit) return $this->_dernierIdInsere;
        return (int)$courant;
    }
    /** Identifiant créé par le dernier execute() d'INSERT (figé avant l'écriture du journal d'audit). */
    public function dernierIdInsere(): int {
        return $this->lastId();
    }
    private function isPg(): bool    { return $this->driver === 'pgsql'; }
    private function isMysql(): bool { return $this->driver === 'mariadb' || $this->driver === 'mysql'; }

    /**
     * Resynchronise la séquence d'auto-incrément d'une table PostgreSQL.
     * Utile après un import de données qui aurait laissé la séquence en retard
     * (cause d'erreurs "duplicate key value violates unique constraint").
     *
     * @param string $table  Nom de table (insensible à la casse, ex: "Listes")
     * @param string $idCol  Nom de la colonne ID (par défaut "Id")
     * @return bool true si resync effectué, false sinon (driver non-pg, table inconnue, etc.)
     */
    private function resyncPgSequence(string $table, string $idCol = 'Id'): bool {
        if ($this->driver !== 'pgsql') return false;
        try {
            // Postgres met les identifiants non-quotés en minuscules
            $tableLc = strtolower($table);
            $idColLc = strtolower($idCol);
            // Récupérer le nom de la séquence associée
            $stmt = $this->pdo->query("SELECT pg_get_serial_sequence('$tableLc', '$idColLc') AS seq");
            $row  = $stmt->fetch();
            $seq  = $row['seq'] ?? null;
            if (!$seq) return false;
            // Resync : setval(seq, max(id), true) — true = la prochaine valeur sera max+1
            // Jamais en arrière : des plages d'identifiants peuvent être réservées
            // aux appareils synchronisés (Synchro::reserver), au-delà du MAX(Id).
            $this->pdo->exec("SELECT setval('$seq', GREATEST(COALESCE((SELECT MAX(\"$idColLc\") FROM \"$tableLc\"), 1), (SELECT last_value FROM $seq)), true)");
            return true;
        } catch (\Throwable $e) {
            // Échec silencieux : ne pas bloquer les opérations courantes
            return false;
        }
    }

    /**
     * Exécute un INSERT en re-synchronisant automatiquement la séquence Postgres
     * en cas d'erreur "unique violation" (SQLSTATE 23505) sur la clé primaire.
     * À utiliser pour les tables qui ont pu être importées avec des IDs explicites.
     *
     * @param string $sql      Requête INSERT
     * @param array  $params   Paramètres
     * @param string $table    Nom de table (pour la resync, ex: "Listes")
     * @param string $idCol    Colonne ID (défaut "Id")
     * @return void
     */
    private function executeWithSeqRetry(string $sql, array $params, string $table, string $idCol = 'Id'): void {
        try {
            $this->execute($sql, $params);
        } catch (\PDOException $e) {
            // SQLSTATE 23505 = unique_violation
            if ($this->driver === 'pgsql' && ($e->getCode() === '23505' || str_contains((string)$e->getMessage(), '23505'))) {
                if ($this->resyncPgSequence($table, $idCol)) {
                    // Réessayer une seule fois après resync
                    $this->execute($sql, $params);
                    return;
                }
            }
            throw $e;
        }
    }

    /**
     * Resynchronise les séquences Postgres de toutes les tables principales.
     * À appeler après un import de données ou pour réparer une base.
     * Retourne le nombre de séquences resynchronisées.
     */
    public function resyncAllPgSequences(): int {
        if ($this->driver !== 'pgsql') return 0;
        $tables = $this->_getKnownTables();
        $count = 0;
        foreach ($tables as $t) {
            if ($this->resyncPgSequence($t, 'Id')) $count++;
        }
        return $count;
    }

    /**
     * Diagnostic des séquences Postgres : pour chaque table connue,
     * retourne MAX(Id), valeur courante de la séquence, et nom de la séquence.
     * Très utile pour comprendre pourquoi un INSERT échoue avec 23505.
     */
    public function diagPgSequences(): array {
        if ($this->driver !== 'pgsql') return [];
        $out = [];
        foreach ($this->_getKnownTables() as $table) {
            try {
                $tableLc = strtolower($table);
                $idColLc = 'id';
                $stmt = $this->pdo->query("SELECT pg_get_serial_sequence('$tableLc', '$idColLc') AS seq");
                $row  = $stmt->fetch();
                $seq  = $row['seq'] ?? null;
                if (!$seq) continue;
                $maxId  = (int)($this->pdo->query("SELECT COALESCE(MAX(\"$idColLc\"),0) AS m FROM \"$tableLc\"")->fetch()['m'] ?? 0);
                $seqVal = (int)($this->pdo->query("SELECT last_value FROM $seq")->fetch()['last_value'] ?? 0);
                $out[] = ['table' => $table, 'sequence' => $seq, 'maxId' => $maxId, 'seqVal' => $seqVal, 'desync' => ($seqVal < $maxId)];
            } catch (\Throwable $e) { /* table inexistante : skip */ }
        }
        return $out;
    }

    /** Liste centrale des tables principales pour resync/diag. */
    private function _getKnownTables(): array {
        return [
            'Utilisateurs','Biens','Equipements','Contrats','Interventions','Stock',
            'GestionMateriel','HistoriqueSuppression','Listes','DemandesIntervention',
            'Configuration','CompteurEnergie','ReleverEnergie','IntervStockLignes',
            'IntervDevisLignes','Documents','NotesInfo','MobiliteCarbone',
            'PushSubscriptions','DeclarationsInventaire',
            'ArchivesBoite','ArchivesBordereau','ArchivesDossier',
            'PlanBatiments','PlanEtages','PlanElements','PlanLiens',
            'Factures','FactureInterventions','PlansMaintenance',
        ];
    }

    /**
     * Formate une date/colonne en 'YYYY-MM' selon le driver.
     * @param string $col  Nom de colonne ou expression SQL (ex: "DateRealisation")
     */
    private function sqlYearMonth(string $col): string {
        if ($this->isPg())    return "TO_CHAR(($col)::DATE, 'YYYY-MM')";
        if ($this->isMysql()) return "DATE_FORMAT($col, '%Y-%m')";
        return "strftime('%Y-%m', $col)";   // SQLite
    }

    /**
     * Expression SQL "date d'aujourd'hui + N jours" en utilisant une colonne entière.
     * Utilisé pour les alertes contrats : DATE(DateFin) <= dateNow + AlerteJoursAvant jours
     * @param string $intCol  Colonne INTEGER contenant le nombre de jours
     */
    private function sqlDatePlusCol(string $intCol): string {
        if ($this->isPg())    return "CURRENT_DATE + ($intCol || ' days')::INTERVAL";
        if ($this->isMysql()) return "DATE_ADD(CURRENT_DATE, INTERVAL $intCol DAY)";
        return "DATE('now', '+' || $intCol || ' days')";  // SQLite
    }

    /**
     * Concaténation de colonnes/chaînes.
     * @param string ...$parts  Colonnes SQL ou chaînes quotées (ex: "Prenom", "' '", "Nom")
     */
    private function sqlConcat(string ...$parts): string {
        if ($this->isMysql()) return 'CONCAT(' . implode(', ', $parts) . ')';
        return implode(' || ', $parts);  // SQLite + PostgreSQL
    }

    /**
     * Agrégation de chaînes (concaténation des valeurs d'un groupe), portable.
     * PG : STRING_AGG | MySQL : GROUP_CONCAT … SEPARATOR | SQLite : GROUP_CONCAT.
     * NB : on n'utilise PAS DISTINCT (incompatible avec un séparateur custom
     * sous SQLite) — dédupliquer côté appelant si besoin. L'$expr doit être du
     * texte (caster au besoin pour PG).
     */
    /**
     * Libellé « Famille / Sous-famille » d'un bien ou d'un équipement, portable
     * (SQLite, PostgreSQL, MySQL).
     *
     * C'est la nomenclature métier attendue pour identifier un bien lié à une
     * intervention. On ne retombe sur InfoProduit (description commerciale du
     * produit) que si la famille ET la sous-famille sont vides, pour ne pas
     * afficher une cellule vide sur les fiches anciennes/importées.
     *
     * @param string $alias Alias SQL de la table (ex: 'b' pour Biens)
     */
    private function sqlFamilleLabel(string $alias): string {
        $fam  = "COALESCE($alias.Famille,'')";
        $sfam = "COALESCE($alias.SousFamille,'')";
        $both = $this->sqlConcat($fam, "' / '", $sfam);
        return "CASE
                  WHEN $fam <> '' AND $sfam <> '' THEN $both
                  WHEN $fam  <> '' THEN $fam
                  WHEN $sfam <> '' THEN $sfam
                  ELSE COALESCE($alias.InfoProduit,'')
                END";
    }

    private function sqlGroupConcat(string $expr, string $sep = ', '): string {
        if ($this->isPg())    return "STRING_AGG($expr, '$sep')";
        if ($this->isMysql()) return "GROUP_CONCAT($expr SEPARATOR '$sep')";
        return "GROUP_CONCAT($expr, '$sep')"; // SQLite
    }

    
// ── Calculs compta (amortissement / dépréciation) ───────────────────────
private function calcAnnualite(?float $valeurAchat, ?int $dureeAmortissement): float {
    $va = $valeurAchat ?? 0;
    $d  = $dureeAmortissement ?? 0;
    if ($va <= 0 || $d <= 0) return 0.0;
    return round($va / $d, 2);
}

private function pickDepreciationStartDate(?string $dateBascule, ?string $dateMES, ?string $dateAchat): ?string {
    if (!empty($dateBascule)) return $dateBascule;
    if (!empty($dateMES))     return $dateMES;
    if (!empty($dateAchat))   return $dateAchat;
    return null;
}

private function calcDepreciationTotal(float $annualite, ?string $startDate, ?string $calcDate, ?float $valeurAchat): float {
    $va = $valeurAchat ?? 0;
    if ($annualite <= 0 || $va <= 0 || empty($startDate)) return 0.0;
    $calc = !empty($calcDate) ? $calcDate : date('Y-m-d');
    try {
        $d0 = new DateTime($startDate);
        $d1 = new DateTime($calc);
    } catch (Exception $e) { return 0.0; }
    if ($d1 < $d0) return 0.0;
    $days  = (float)$d0->diff($d1)->days;
    $years = $days / 365.25;
    $dep   = $annualite * $years;
    if ($dep > $va) $dep = $va;
    return round($dep, 2);
}

// ══ AUTH ══
    /** Empreinte bcrypt sans compte derrière (voir login()). */
    private const EMPREINTE_FACTICE = '$2y$10$V.Hxy1ShE1iyxn1Ii/1Cb.qIAAePznXRPdeuLFfnb8NZemjM7KuDO';

    public function login(string $login, string $password): ?array {
        $user = $this->fetchOne("SELECT * FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) AND Actif = 1", ['login' => $login]);
        // Identifiant inconnu : un mot de passe est vérifié quand même. Sans cela la
        // réponse arrivait en ~1 ms au lieu des ~60 ms d'un bcrypt, et le temps de
        // réponse disait, à qui le mesure, quels identifiants existent.
        if (!$user) { password_verify($password, self::EMPREINTE_FACTICE); return null; }
        if (!password_verify($password, (string)($user['MotDePasse'] ?? ''))) return null;
        unset($user['MotDePasse'], $user['ResetToken'], $user['ResetTokenExpiry']);
        return $user;
    }
public function findOrCreateGoogleUser(string $email, string $prenom, string $nom, string $googleId): ?array {
    // La colonne d'identification est Login (pas Email), comme pour Microsoft
    $user = $this->fetchOne("SELECT Id, Nom, Prenom, Login, Role, Provider, Actif FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login)", ['login' => $email]);
    if ($user) {
        if (!$user['Actif']) return null;
        // Mettre à jour Provider + prénom/nom à chaque connexion
        $this->execute("UPDATE Utilisateurs SET Provider='google', Nom=:nom, Prenom=:prenom WHERE Id=:id",
            ['nom' => $nom ?: $user['Nom'], 'prenom' => $prenom ?: $user['Prenom'], 'id' => $user['Id']]);
        $user['Provider'] = 'google';
        return $user;
    }
    // Créer le nouvel utilisateur avec rôle Nouveau par défaut
    $this->execute(
        "INSERT INTO Utilisateurs (Nom, Prenom, Login, MotDePasse, Role, Provider, DateCreation, Actif)
         VALUES (:nom, :prenom, :login, :pwd, 'Demandeur', 'google', :date, 1)",
        [
            'nom'    => $nom    ?: $email,
            'prenom' => $prenom ?: 'Utilisateur',
            'login'  => $email,
            'pwd'    => password_hash(bin2hex(random_bytes(16)), PASSWORD_DEFAULT),
            'date'   => date('Y-m-d H:i:s'),
        ]
    );
    return $this->fetchOne("SELECT Id, Nom, Prenom, Login, Role, Provider, Actif FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login)", ['login' => $email]);
}
    public function findOrCreateMicrosoftUser(string $email, string $prenom, string $nom, string $msId, string $telMobile = '', string $telPro = '', string $service = '', string $poste = '', string $photoUrl = '', string $officeLocation = '', string $companyName = '', string $managerName = ''): ?array {
        $selectCols = "Id, Nom, Prenom, Login, Email, Tel, TelMobile, TelPro, Service, Poste, Role, Provider, Actif, MicrosoftId, PhotoUrl, OfficeLocation, CompanyName, ManagerName";
        $user = $this->fetchOne("SELECT $selectCols FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login)", ['login' => $email]);
        if ($user) {
            if (!$user['Actif']) return null;
            // Tel principal = mobile en priorité, sinon pro
            $tel = $telMobile ?: $telPro ?: ($user['Tel'] ?? '');
            // Mettre à jour Provider + toutes les données MS à chaque connexion
            $this->execute(
                "UPDATE Utilisateurs SET Provider='microsoft', Nom=:nom, Prenom=:prenom, Email=:email, Tel=:tel, TelMobile=:telMobile, TelPro=:telPro, Service=:service, Poste=:poste, MicrosoftId=:msid, PhotoUrl=:photo, OfficeLocation=:office, CompanyName=:company, ManagerName=:manager WHERE Id=:id",
                [
                    'nom'       => $nom       ?: $user['Nom'],
                    'prenom'    => $prenom    ?: $user['Prenom'],
                    'email'     => $email,
                    'tel'       => $tel,
                    'telMobile' => $telMobile ?: ($user['TelMobile'] ?? ''),
                    'telPro'    => $telPro    ?: ($user['TelPro']    ?? ''),
                    'service'   => $service   ?: ($user['Service']   ?? ''),
                    'poste'     => $poste     ?: ($user['Poste']     ?? ''),
                    'msid'      => $msId      ?: ($user['MicrosoftId'] ?? ''),
                    'photo'     => $photoUrl  ?: ($user['PhotoUrl']  ?? ''),
                    'office'    => $officeLocation ?: ($user['OfficeLocation'] ?? ''),
                    'company'   => $companyName ?: ($user['CompanyName'] ?? ''),
                    'manager'   => $managerName ?: ($user['ManagerName'] ?? ''),
                    'id'        => $user['Id'],
                ]
            );
            $user['Provider']   = 'microsoft';
            $user['Email']      = $email;
            $user['Tel']        = $tel;
            if ($telMobile) $user['TelMobile'] = $telMobile;
            if ($telPro)    $user['TelPro']    = $telPro;
            if ($service) $user['Service'] = $service;
            if ($poste)   $user['Poste']   = $poste;
            if ($msId)    $user['MicrosoftId'] = $msId;
            if ($photoUrl) $user['PhotoUrl'] = $photoUrl;
            if ($officeLocation) $user['OfficeLocation'] = $officeLocation;
            if ($companyName) $user['CompanyName'] = $companyName;
            if ($managerName) $user['ManagerName'] = $managerName;
            return $user;
        }
        // Nouveau user → rôle Demandeur par défaut
        $tel = $telMobile ?: $telPro;
        $this->execute(
            "INSERT INTO Utilisateurs (Nom, Prenom, Login, Email, Tel, TelMobile, TelPro, Service, Poste, MicrosoftId, PhotoUrl, OfficeLocation, CompanyName, ManagerName, MotDePasse, Role, Provider, DateCreation, Actif) VALUES (:nom, :prenom, :login, :email, :tel, :telMobile, :telPro, :service, :poste, :msid, :photo, :office, :company, :manager, :pwd, 'Demandeur', 'microsoft', :date, 1)",
            [
                'nom'       => $nom     ?: $email,
                'prenom'    => $prenom  ?: '',
                'login'     => $email,
                'email'     => $email,
                'tel'       => $tel,
                'telMobile' => $telMobile,
                'telPro'    => $telPro,
                'service'   => $service,
                'poste'     => $poste,
                'msid'      => $msId,
                'photo'     => $photoUrl,
                'office'    => $officeLocation,
                'company'   => $companyName,
                'manager'   => $managerName,
                'pwd'       => password_hash(bin2hex(random_bytes(16)), PASSWORD_DEFAULT),
                'date'      => date('Y-m-d H:i:s'),
            ]
        );
        return $this->fetchOne("SELECT $selectCols FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login)", ['login' => $email]);
    }

    // ══ UTILISATEURS ══
    /** Cache d'existence de la colonne AccesLecture, le temps de la requête. */
    private ?bool $_colAccesLecture = null;

    public function getAllUtilisateurs(): array {
        $cols = "Id, Nom, Prenom, Login, Email, Tel, TelMobile, TelPro, Service, Poste, Role, Provider, DateCreation, Actif, MicrosoftId, PhotoUrl, OfficeLocation, CompanyName, ManagerName";
        // AccesLecture alimente le bloc « Onglets consultables » de la fiche.
        // La colonne est créée par la migration (SCHEMA_VERSION 8), mais on ne
        // fait pas dépendre TOUT l'onglet Comptes de sa présence : si la
        // migration n'a pas encore tourné sur cette base, mieux vaut une fiche
        // sans autorisations qu'un écran d'erreur.
        try {
            return $this->fetchAll("SELECT $cols, AccesLecture FROM Utilisateurs ORDER BY Nom");
        } catch (\Throwable $e) {
            return $this->fetchAll("SELECT $cols FROM Utilisateurs ORDER BY Nom");
        }
    }

    /**
     * Recherche un utilisateur par login (insensible à la casse par défaut).
     * Retourne null si non trouvé. Utilisé par le super-admin pour vérifier
     * l'existence d'un compte AVANT création.
     *
     * FIX PERFS : remplace les patterns `getAllUtilisateurs() + foreach`
     * qui sont O(N) en mémoire et en temps de transfert (transfèrent toute
     * la table au PHP juste pour un seul lookup).
     */
    public function findUtilisateurByLogin(string $login, bool $caseInsensitive = true): ?array {
        $cols = "Id, Nom, Prenom, Login, Email, Tel, TelMobile, TelPro, Service, Poste, Role, Provider, DateCreation, Actif";
        if ($caseInsensitive) {
            $row = $this->fetchOne(
                "SELECT $cols FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) LIMIT 1",
                ['login' => $login]
            );
        } else {
            $row = $this->fetchOne(
                "SELECT $cols FROM Utilisateurs WHERE Login = :login LIMIT 1",
                ['login' => $login]
            );
        }
        return $row ?: null;
    }

    /**
     * Recherche un utilisateur LOCAL (provider='local') par son ID.
     * Retourne null si l'utilisateur n'existe pas ou n'est pas local
     * (un compte OAuth ne doit pas être supprimé via le flow local).
     */
    public function findLocalUtilisateurById(int $id): ?array {
        $row = $this->fetchOne(
            "SELECT Id, Login, Provider FROM Utilisateurs WHERE Id = :id AND Provider = 'local' LIMIT 1",
            ['id' => $id]
        );
        return $row ?: null;
    }

    /**
     * Recherche un utilisateur par login OU email (insensible à la casse).
     * Utilisé pour la résolution super-admin → compte tenant : un super-admin
     * peut avoir un login différent de son email selon les tenants.
     */
    public function findUtilisateurByLoginOrEmail(string $login, string $email): ?array {
        $cols = "Id, Nom, Prenom, Login, Email, Role, Provider, Actif";
        $row = $this->fetchOne(
            "SELECT $cols FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) OR LOWER(Email) = LOWER(:email) LIMIT 1",
            ['login' => $login, 'email' => $email]
        );
        return $row ?: null;
    }
    public function addUtilisateur(array $u): int {
        $this->execute("INSERT INTO Utilisateurs (Nom, Prenom, Login, Email, Tel, Service, Poste, MotDePasse, Role, Provider, DateCreation, Actif) VALUES (:nom, :prenom, :login, :email, :tel, :service, :poste, :pwd, :role, :provider, :date, 1)",
            ['nom'=>$u['nom'],'prenom'=>$u['prenom'],'login'=>$u['login'],'email'=>$u['email']??'','tel'=>$u['tel']??'',
             'service'=>$u['service']??'','poste'=>$u['poste']??'',
             'pwd'=>isset($u['motDePasse'])&&$u['motDePasse'] ? password_hash($u['motDePasse'],PASSWORD_BCRYPT) : password_hash(bin2hex(random_bytes(16)),PASSWORD_DEFAULT),
             'role'=>$u['role'],'provider'=>$u['provider']??'local','date'=>date('Y-m-d')]);
        $nouvelId = (int)$this->lastId();
        // Les onglets cochés à la création étaient perdus : l'INSERT ne porte
        // pas la colonne, et seul updateUtilisateur les enregistrait.
        if ($nouvelId > 0 && array_key_exists('accesLecture', $u)) {
            $this->setAccesLecture($nouvelId, $u['accesLecture']);
        }
        return $nouvelId;
    }
    public function updateUtilisateur(int $id, array $u): void {
        $provider = $u['provider'] ?? 'local';
        if (!empty($u['motDePasse'])) {
            $this->execute("UPDATE Utilisateurs SET Nom=:nom,Prenom=:prenom,Login=:login,Email=:email,Tel=:tel,Service=:service,Poste=:poste,MotDePasse=:pwd,Role=:role,Provider=:provider,Actif=:actif WHERE Id=:id",
                ['nom'=>$u['nom'],'prenom'=>$u['prenom'],'login'=>$u['login'],'email'=>$u['email']??'','tel'=>$u['tel']??'','service'=>$u['service']??'','poste'=>$u['poste']??'','pwd'=>password_hash($u['motDePasse'],PASSWORD_BCRYPT),'role'=>$u['role'],'provider'=>$provider,'actif'=>(int)($u['actif']??1),'id'=>$id]);
        } else {
            $this->execute("UPDATE Utilisateurs SET Nom=:nom,Prenom=:prenom,Login=:login,Email=:email,Tel=:tel,Service=:service,Poste=:poste,Role=:role,Provider=:provider,Actif=:actif WHERE Id=:id",
                ['nom'=>$u['nom'],'prenom'=>$u['prenom'],'login'=>$u['login'],'email'=>$u['email']??'','tel'=>$u['tel']??'','service'=>$u['service']??'','poste'=>$u['poste']??'','role'=>$u['role'],'provider'=>$provider,'actif'=>(int)($u['actif']??1),'id'=>$id]);
        }
        // Autorisations de consultation, enregistrées APRÈS le compte : un
        // formulaire qui ne transporte pas le champ ne les efface pas, et si
        // leur écriture échoue, les données du compte sont déjà sauvegardées —
        // l'erreur remonte alors à l'utilisateur au lieu d'être avalée.
        if (array_key_exists('accesLecture', $u)) {
            $this->setAccesLecture($id, $u['accesLecture']);
        }
    }
    public function deleteUtilisateur(int $id): void { $this->execute("DELETE FROM Utilisateurs WHERE Id = :id", ['id' => $id]); }

    /**
     * Garantit l'existence de Utilisateurs.AccesLecture, en la créant au besoin.
     *
     * La colonne est normalement posée par la migration de schéma, mais celle-ci
     * est court-circuitée par un fichier sentinelle : si le témoin n'a pas été
     * invalidé (déploiement partiel, cache d'opcode, fichier non réinscriptible),
     * la colonne manque et TOUT enregistrement d'autorisation échoue en silence.
     * On ne dépend donc pas de la sentinelle : on vérifie, et on crée si besoin.
     *
     * @return bool true si la colonne est utilisable.
     */
    private function ensureColonneAccesLecture(): bool {
        if ($this->_colAccesLecture !== null) return $this->_colAccesLecture;
        try {
            $this->pdo->query("SELECT AccesLecture FROM Utilisateurs LIMIT 1");
            $this->_colAccesLecture = true;
        } catch (\Throwable $e) {
            try {
                $sql = ($this->driver === 'pgsql')
                    ? "ALTER TABLE Utilisateurs ADD COLUMN IF NOT EXISTS AccesLecture TEXT DEFAULT ''"
                    : "ALTER TABLE Utilisateurs ADD COLUMN AccesLecture TEXT DEFAULT ''";
                $this->pdo->exec($sql);
                $this->_colAccesLecture = true;
            } catch (\Throwable $e2) {
                error_log('[Larka] Colonne AccesLecture absente et non créable : ' . $e2->getMessage());
                $this->_colAccesLecture = false;
            }
        }
        return $this->_colAccesLecture;
    }

    /**
     * Enregistre les onglets ouverts en consultation à UN utilisateur.
     * L'autorisation est strictement nominative : liste vide = aucun onglet
     * supplémentaire, l'agent retrouve l'accès habituel d'un demandeur.
     *
     * Lève une exception en cas d'échec : annoncer « enregistré » alors que
     * rien ne l'a été est pire que l'erreur elle-même.
     */
    public function setAccesLecture(int $id, $modules): void {
        $val = '';
        if (is_array($modules)) {
            $val = json_encode(array_values(array_filter($modules, 'is_string')));
        } elseif (is_string($modules) && $modules !== '') {
            $decoded = json_decode($modules, true);
            if (is_array($decoded)) $val = json_encode(array_values(array_filter($decoded, 'is_string')));
        }
        if (!$this->ensureColonneAccesLecture()) {
            throw new \RuntimeException("Impossible d'enregistrer les onglets consultables : la colonne AccesLecture est absente et n'a pas pu être créée. Vérifiez les droits de la base.");
        }
        $this->execute("UPDATE Utilisateurs SET AccesLecture = :v WHERE Id = :id", ['v' => $val, 'id' => $id]);
    }

    /**
     * Lit les autorisations individuelles. Volontairement lu en base à chaque
     * appel plutôt que depuis $_SESSION : une révocation doit prendre effet
     * immédiatement, sans attendre que l'agent se reconnecte.
     */
    public function getAccesLecture(int $id): ?array {
        // En cas d'échec → null, interprété comme « aucun onglet ouvert » :
        // en cas de doute on n'accorde rien plutôt que d'exposer des données.
        if (!$this->ensureColonneAccesLecture()) return null;
        try {
            $row = $this->fetchOne("SELECT AccesLecture FROM Utilisateurs WHERE Id = :id", ['id' => $id]);
        } catch (\Throwable $e) { return null; }
        if (!$row) return null;
        // Les deux casses sont acceptées : sous PostgreSQL la colonne revient
        // en minuscules si le dictionnaire de casse n'a pas été appliqué.
        $brut = $row['AccesLecture'] ?? $row['acceslecture'] ?? '';
        if ($brut === '' || $brut === null) return null;   // jamais renseigné = aucun onglet
        $parsed = json_decode($brut, true);
        return is_array($parsed) ? array_values(array_filter($parsed, 'is_string')) : null;
    }

    // ── Password reset ──
    public function setResetToken(string $login, string $token): bool {
        $user = $this->fetchOne("SELECT Id FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) AND Actif = 1", ['login' => $login]);
        if (!$user) return false;
        $expiry = date('Y-m-d H:i:s', time() + 900); // 15 min
        $this->execute("UPDATE Utilisateurs SET ResetToken = :token, ResetTokenExpiry = :expiry WHERE Id = :id",
            ['token' => password_hash($token, PASSWORD_BCRYPT), 'expiry' => $expiry, 'id' => $user['Id']]);
        return true;
    }
    public function verifyResetToken(string $login, string $token): bool {
        $user = $this->fetchOne("SELECT ResetToken, ResetTokenExpiry FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) AND Actif = 1", ['login' => $login]);
        if (!$user || !$user['ResetToken'] || !$user['ResetTokenExpiry']) return false;
        if (strtotime($user['ResetTokenExpiry']) < time()) return false;
        return password_verify($token, $user['ResetToken']);
    }
    public function resetPassword(string $login, string $token, string $newPassword): bool {
        if (!$this->verifyResetToken($login, $token)) return false;
        $this->execute("UPDATE Utilisateurs SET MotDePasse = :pwd, ResetToken = NULL, ResetTokenExpiry = NULL, MustChangePassword = 0 WHERE LOWER(Login) = LOWER(:login)",
            ['pwd' => password_hash($newPassword, PASSWORD_BCRYPT), 'login' => $login]);
        return true;
    }
    /**
     * Le compte local, actif, a-t-il encore ce mot de passe ? Sert à la
     * démonstration : ses accès ne s'affichent sur l'écran de connexion que
     * tant qu'ils fonctionnent (un mot de passe changé n'est jamais montré).
     */
    public function motDePasseInchange(string $login, string $motDePasse): bool {
        $u = $this->fetchOne("SELECT MotDePasse, Actif FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) LIMIT 1", ['login' => $login]);
        return $u && (int)($u['Actif'] ?? 0) === 1 && !empty($u['MotDePasse'])
            && password_verify($motDePasse, (string)$u['MotDePasse']);
    }
    public function changePassword(int $userId, string $oldPassword, string $newPassword): bool {
        $user = $this->fetchOne("SELECT MotDePasse FROM Utilisateurs WHERE Id = :id", ['id' => $userId]);
        if (!$user || !password_verify($oldPassword, $user['MotDePasse'])) return false;
        $this->execute("UPDATE Utilisateurs SET MotDePasse = :pwd, MustChangePassword = 0 WHERE Id = :id",
            ['pwd' => password_hash($newPassword, PASSWORD_BCRYPT), 'id' => $userId]);
        return true;
    }
    public function getUserEmail(string $login): ?string {
        $user = $this->fetchOne("SELECT Login, Email, Provider FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) AND Actif = 1", ['login' => $login]);
        if (!$user) return null;
        // Comptes locaux : utiliser le champ Email dédié
        if (($user['Provider'] ?? 'local') === 'local') {
            return $user['Email'] ?: null;
        }
        // Comptes OAuth : le Login est déjà l'email
        return $user['Login'];
    }
    public function isLocalAccount(string $login): bool {
        $user = $this->fetchOne("SELECT Provider FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) AND Actif = 1", ['login' => $login]);
        return $user && (($user['Provider'] ?? 'local') === 'local');
    }

    // ══ BIENS ══
    public function getAllBiens(): array { return $this->fetchAll("SELECT * FROM Biens WHERE DateSuppression IS NULL ORDER BY Numero"); }

    /**
     * Version paginée de getAllBiens().
     * Cf. getInterventionsPaginated() pour la justification.
     */
    public function getBiensPaginated(int $limit = 100, int $offset = 0, array $filters = []): array {
        $limit  = max(1, min(1000, $limit));
        $offset = max(0, $offset);

        $where  = ["DateSuppression IS NULL"];
        $params = [];
        if (!empty($filters['search'])) {
            // Recherche simple sur Numero / InfoProduit
            $where[]          = "(LOWER(Numero) LIKE LOWER(:search) OR LOWER(InfoProduit) LIKE LOWER(:search))";
            $params['search'] = '%' . $filters['search'] . '%';
        }
        $whereSql = 'WHERE ' . implode(' AND ', $where);

        $totalRow = $this->fetchOne("SELECT COUNT(*) AS n FROM Biens $whereSql", $params);
        $total    = (int)($totalRow['n'] ?? 0);

        $items = $this->fetchAll(
            "SELECT * FROM Biens $whereSql ORDER BY Numero LIMIT $limit OFFSET $offset",
            $params
        );

        return ['items' => $items, 'total' => $total, 'limit' => $limit, 'offset' => $offset];
    }
    public function getBienById(int $id): ?array { return $this->fetchOne("SELECT * FROM Biens WHERE Id = :id", ['id' => $id]); }
    public function addBien(array $b, string $login=''): int {
    $now = date('Y-m-d H:i:s');
    $p = $this->mapBien($b);
    $p['createdAt'] = $now; $p['createdBy'] = $login;
    $p['updatedAt'] = $now; $p['updatedBy'] = $login;
    $this->execute("INSERT INTO Biens (Numero,Famille,SousFamille,Statut,NumeroSerie,Etat,DateCommande,DateLivraison,Prix,InfoProduit,Batiment,Etage,NumeroBureau,NomPrenom,AffecteUserId,CommentaireSortie,DateSortie,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (:numero,:famille,:sousFamille,:statut,:numeroSerie,:etat,:dateCommande,:dateLivraison,:prix,:infoProduit,:batiment,:etage,:numeroBureau,:nomPrenom,:affecteUserId,:commentaireSortie,:dateSortie,:createdAt,:createdBy,:updatedAt,:updatedBy)", $p);
    return $this->lastId();
}

public function updateBien(int $id, array $b, string $login=''): void {
    $p = $this->mapBien($b);
    $p['id'] = $id;
    $p['updatedAt'] = date('Y-m-d H:i:s');
    $p['updatedBy'] = $login;
    $this->execute("UPDATE Biens SET Numero=:numero,Famille=:famille,SousFamille=:sousFamille,Statut=:statut,NumeroSerie=:numeroSerie,Etat=:etat,DateCommande=:dateCommande,DateLivraison=:dateLivraison,Prix=:prix,InfoProduit=:infoProduit,Batiment=:batiment,Etage=:etage,NumeroBureau=:numeroBureau,NomPrenom=:nomPrenom,AffecteUserId=:affecteUserId,CommentaireSortie=:commentaireSortie,DateSortie=:dateSortie,UpdatedAt=:updatedAt,UpdatedBy=:updatedBy WHERE Id=:id", $p);
}

    public function deleteBien(int $id, string $login): void {
        $b = $this->getBienById($id);
        if ($b) { $this->logSuppression('Biens',$id,$b['Numero'],$b['InfoProduit']??'',$login); $this->execute("UPDATE Biens SET DateSuppression=:date WHERE Id=:id",['date'=>date('Y-m-d'),'id'=>$id]); }
    }
    private function mapBien(array $b): array {
        return ['numero'=>$b['numero']??'','famille'=>$b['famille']??'Mobilier','sousFamille'=>$b['sousFamille']??'','statut'=>$b['statut']??'Commandé','numeroSerie'=>$b['numeroSerie']??'','etat'=>$b['etat']??'Stock','dateCommande'=>($b['dateCommande']??'')?:null,'dateLivraison'=>($b['dateLivraison']??'')?:null,'prix'=>(float)($b['prix']??0),'infoProduit'=>$b['infoProduit']??'','batiment'=>$b['batiment']??'','etage'=>$b['etage']??'','numeroBureau'=>$b['numeroBureau']??'','nomPrenom'=>$b['nomPrenom']??'','affecteUserId'=>(!empty($b['affecteUserId']) ? (int)$b['affecteUserId'] : null),'commentaireSortie'=>$b['commentaireSortie']??'','dateSortie'=>$b['dateSortie']??''];
    }

    // ══ ÉQUIPEMENTS ══
    public function getAllEquipements(): array { return $this->fetchAll("SELECT * FROM Equipements WHERE DateSuppression IS NULL ORDER BY Numero"); }
    public function getEquipementById(int $id): ?array { return $this->fetchOne("SELECT * FROM Equipements WHERE Id = :id", ['id' => $id]); }
    public function addEquipement(array $e, string $login=''): int {
    $now = date('Y-m-d H:i:s');
    $p = $this->mapEquipement($e);
    $p['createdAt'] = $now; $p['createdBy'] = $login;
    $p['updatedAt'] = $now; $p['updatedBy'] = $login;
    $this->execute("INSERT INTO Equipements (Numero,Famille,SousFamille,Statut,NumeroSerie,Etat,DateCommande,DateLivraison,DateInstallation,Prix,InfoProduit,Marque,Modele,Fournisseur,Batiment,Etage,NumeroBureau,NomPrenom,Observations,CommentaireSortie,DateSortie,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (:numero,:famille,:sousFamille,:statut,:numeroSerie,:etat,:dateCommande,:dateLivraison,:dateInstallation,:prix,:infoProduit,:marque,:modele,:fournisseur,:batiment,:etage,:numeroBureau,:nomPrenom,:observations,:commentaireSortie,:dateSortie,:createdAt,:createdBy,:updatedAt,:updatedBy)", $p);
    return $this->lastId();
}

public function updateEquipement(int $id, array $e, string $login=''): void {
    $p = $this->mapEquipement($e);
    $p['id'] = $id;
    $p['updatedAt'] = date('Y-m-d H:i:s');
    $p['updatedBy'] = $login;
    $this->execute("UPDATE Equipements SET Numero=:numero,Famille=:famille,SousFamille=:sousFamille,Statut=:statut,NumeroSerie=:numeroSerie,Etat=:etat,DateCommande=:dateCommande,DateLivraison=:dateLivraison,DateInstallation=:dateInstallation,Prix=:prix,InfoProduit=:infoProduit,Marque=:marque,Modele=:modele,Fournisseur=:fournisseur,Batiment=:batiment,Etage=:etage,NumeroBureau=:numeroBureau,NomPrenom=:nomPrenom,Observations=:observations,CommentaireSortie=:commentaireSortie,DateSortie=:dateSortie,UpdatedAt=:updatedAt,UpdatedBy=:updatedBy WHERE Id=:id", $p);
}

    public function deleteEquipement(int $id, string $login): void {
        $e = $this->getEquipementById($id);
        if ($e) { $this->logSuppression('Equipements',$id,$e['Numero'],"{$e['Marque']} {$e['Modele']}",$login); $this->execute("UPDATE Equipements SET DateSuppression=:date WHERE Id=:id",['date'=>date('Y-m-d'),'id'=>$id]); }
    }
    private function mapEquipement(array $e): array {
        return ['numero'=>$e['numero']??'','famille'=>$e['famille']??'Plomberie','sousFamille'=>$e['sousFamille']??'','statut'=>$e['statut']??'Commandé','numeroSerie'=>$e['numeroSerie']??'','etat'=>$e['etat']??'Stock','dateCommande'=>($e['dateCommande']??'')?:null,'dateLivraison'=>($e['dateLivraison']??'')?:null,'dateInstallation'=>($e['dateInstallation']??'')?:null,'prix'=>(float)($e['prix']??0),'infoProduit'=>$e['infoProduit']??'','marque'=>$e['marque']??'','modele'=>$e['modele']??'','fournisseur'=>$e['fournisseur']??'','batiment'=>$e['batiment']??'','etage'=>$e['etage']??'','numeroBureau'=>$e['numeroBureau']??'','nomPrenom'=>$e['nomPrenom']??'','observations'=>$e['observations']??'','commentaireSortie'=>$e['commentaireSortie']??'','dateSortie'=>$e['dateSortie']??''];
    }

    // ══ CONTRATS ══
    public function getAllContrats(): array { return $this->fetchAll("SELECT * FROM Contrats ORDER BY DateFin DESC, Id DESC"); }
    public function getContratById(int $id): ?array { return $this->fetchOne("SELECT * FROM Contrats WHERE Id = :id", ['id' => $id]); }
    public function getContratsEnAlerte(): array {
        $datePlusCol = $this->sqlDatePlusCol('AlerteJoursAvant');
        return $this->fetchAll(
            "SELECT * FROM Contrats WHERE Statut='Actif' AND DateFin IS NOT NULL
             AND DATE(DateFin) <= $datePlusCol ORDER BY DateFin, Id"
        );
    }
    public function addContrat(array $c, string $login=''): int {
    $now = date('Y-m-d H:i:s');
    $p = $this->mapContrat($c);
    $p['createdAt'] = $now; $p['createdBy'] = $login;
    $p['updatedAt'] = $now; $p['updatedBy'] = $login;
    $this->execute(
        "INSERT INTO Contrats (Numero,Societe,Type,Description,Perimetre,EquipementsIds,DateDebut,DateFin,AlerteJoursAvant,MontantAnnuel,Frequence,ContactNom,ContactTel,ContactEmail,ContactsJSON,Statut,Commentaire,OptionTarifaire,PuissanceSouscrite,PrixBaseHT,PrixHPHT,PrixHCHT,AbonnementHT,FournisseurEnergie,Fluide,HCDebut,HCFin,AbonnementTTC,PrixBaseTTC,TVARate,TVAKwh,TVAAbo,PrixHPTTC,PrixHCTTC,HtaHPHS,HtaHPHSTTC,HtaHCHS,HtaHCHSTTC,HtaHPBS,HtaHPBSTTC,HtaHCBS,HtaHCBSTTC,HtaCEE,HtaCEETTC,HtaCapa,HtaCapaTTC,HtaTVALignes,ReferentClient,ReferenceContrat,TypeCompteur,ChauffageR1,ChauffageR2,EauAbonnementHT,EauAbonnementTTC,EauTVAAbo,EauPrixM3HT,EauPrixM3TTC,EauTVAM3,GazAbonnementHT,GazAbonnementTTC,GazTVAAbo,GazPrixM3HT,GazPrixM3TTC,GazTVAM3,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
         VALUES (:numero,:societe,:type,:description,:perimetre,:equipementsIds,:dateDebut,:dateFin,:alerteJoursAvant,:montantAnnuel,:frequence,:contactNom,:contactTel,:contactEmail,:contactsJSON,:statut,:commentaire,:optionTarifaire,:puissanceSouscrite,:prixBaseHT,:prixHPHT,:prixHCHT,:abonnementHT,:fournisseurEnergie,:fluide,:hcDebut,:hcFin,:abonnementTTC,:prixBaseTTC,:tvaRate,:tvaKwh,:tvaAbo,:prixHPTTC,:prixHCTTC,:htaHPHS,:htaHPHSTTC,:htaHCHS,:htaHCHSTTC,:htaHPBS,:htaHPBSTTC,:htaHCBS,:htaHCBSTTC,:htaCEE,:htaCEETTC,:htaCapa,:htaCapaTTC,:htaTVALignes,:referentClient,:referenceContrat,:typeCompteur,:chauffageR1,:chauffageR2,:eauAbonnementHT,:eauAbonnementTTC,:eauTVAAbo,:eauPrixM3HT,:eauPrixM3TTC,:eauTVAM3,:gazAbonnementHT,:gazAbonnementTTC,:gazTVAAbo,:gazPrixM3HT,:gazPrixM3TTC,:gazTVAM3,:createdAt,:createdBy,:updatedAt,:updatedBy)",
        $p
    );
    return $this->lastId();
}

public function updateContrat(int $id, array $c, string $login=''): void {
    $p = $this->mapContrat($c);
    $p['id'] = $id;
    $p['updatedAt'] = date('Y-m-d H:i:s');
    $p['updatedBy'] = $login;
    $this->execute(
        "UPDATE Contrats SET Numero=:numero,Societe=:societe,Type=:type,Description=:description,Perimetre=:perimetre,EquipementsIds=:equipementsIds,DateDebut=:dateDebut,DateFin=:dateFin,AlerteJoursAvant=:alerteJoursAvant,MontantAnnuel=:montantAnnuel,Frequence=:frequence,ContactNom=:contactNom,ContactTel=:contactTel,ContactEmail=:contactEmail,ContactsJSON=:contactsJSON,Statut=:statut,Commentaire=:commentaire,OptionTarifaire=:optionTarifaire,PuissanceSouscrite=:puissanceSouscrite,PrixBaseHT=:prixBaseHT,PrixHPHT=:prixHPHT,PrixHCHT=:prixHCHT,AbonnementHT=:abonnementHT,FournisseurEnergie=:fournisseurEnergie,Fluide=:fluide,HCDebut=:hcDebut,HCFin=:hcFin,AbonnementTTC=:abonnementTTC,PrixBaseTTC=:prixBaseTTC,TVARate=:tvaRate,TVAKwh=:tvaKwh,TVAAbo=:tvaAbo,PrixHPTTC=:prixHPTTC,PrixHCTTC=:prixHCTTC,HtaHPHS=:htaHPHS,HtaHPHSTTC=:htaHPHSTTC,HtaHCHS=:htaHCHS,HtaHCHSTTC=:htaHCHSTTC,HtaHPBS=:htaHPBS,HtaHPBSTTC=:htaHPBSTTC,HtaHCBS=:htaHCBS,HtaHCBSTTC=:htaHCBSTTC,HtaCEE=:htaCEE,HtaCEETTC=:htaCEETTC,HtaCapa=:htaCapa,HtaCapaTTC=:htaCapaTTC,HtaTVALignes=:htaTVALignes,ReferentClient=:referentClient,ReferenceContrat=:referenceContrat,TypeCompteur=:typeCompteur,ChauffageR1=:chauffageR1,ChauffageR2=:chauffageR2,EauAbonnementHT=:eauAbonnementHT,EauAbonnementTTC=:eauAbonnementTTC,EauTVAAbo=:eauTVAAbo,EauPrixM3HT=:eauPrixM3HT,EauPrixM3TTC=:eauPrixM3TTC,EauTVAM3=:eauTVAM3,GazAbonnementHT=:gazAbonnementHT,GazAbonnementTTC=:gazAbonnementTTC,GazTVAAbo=:gazTVAAbo,GazPrixM3HT=:gazPrixM3HT,GazPrixM3TTC=:gazPrixM3TTC,GazTVAM3=:gazTVAM3,UpdatedAt=:updatedAt,UpdatedBy=:updatedBy WHERE Id=:id",
        $p
    );
}

public function deleteContrat(int $id): void {
    // Détacher les interventions liées à ce contrat
    $this->execute("UPDATE Interventions SET ContratId = NULL WHERE ContratId = :id", ['id' => $id]);
    // Détacher les compteurs énergie liés
    try { $this->execute("UPDATE CompteurEnergie SET ContratId = NULL WHERE ContratId = :id", ['id' => $id]); } catch (\Throwable $_) {}
    // Détacher le stock lié
    $this->execute("UPDATE Stock SET ContratId = NULL WHERE ContratId = :id", ['id' => $id]);
    $this->execute("DELETE FROM Contrats WHERE Id = :id", ['id' => $id]);
}
    private function mapContrat(array $c): array { return ['numero'=>$c['numero']??'','societe'=>$c['societe']??'','type'=>$c['type']??'Maintenance','description'=>$c['description']??'','perimetre'=>$c['perimetre']??'','equipementsIds'=>$c['equipementsIds']??'','dateDebut'=>$c['dateDebut']?:null,'dateFin'=>$c['dateFin']?:null,'alerteJoursAvant'=>(int)($c['alerteJoursAvant']??30),'montantAnnuel'=>(float)($c['montantAnnuel']??0),'frequence'=>$c['frequence']??'Annuelle','contactNom'=>$c['contactNom']??'','contactTel'=>$c['contactTel']??'','contactEmail'=>$c['contactEmail']??'','contactsJSON'=>$c['contactsJSON']??null,'statut'=>$c['statut']??'Actif','commentaire'=>$c['commentaire']??'',
'optionTarifaire'=>$c['optionTarifaire']??null,'puissanceSouscrite'=>isset($c['puissanceSouscrite'])?(float)$c['puissanceSouscrite']:null,
'prixBaseHT'=>isset($c['prixBaseHT'])?(float)$c['prixBaseHT']:null,'prixHPHT'=>isset($c['prixHPHT'])?(float)$c['prixHPHT']:null,
'prixHCHT'=>isset($c['prixHCHT'])?(float)$c['prixHCHT']:null,'abonnementHT'=>isset($c['abonnementHT'])?(float)$c['abonnementHT']:null,
'fournisseurEnergie'=>$c['fournisseurEnergie']??null,'fluide'=>$c['fluide']??null,
'hcDebut'=>$c['hcDebut']??null,'hcFin'=>$c['hcFin']??null,'abonnementTTC'=>isset($c['abonnementTTC'])?(float)$c['abonnementTTC']:null,'prixBaseTTC'=>isset($c['prixBaseTTC'])?(float)$c['prixBaseTTC']:null,'tvaRate'=>isset($c['tvaRate'])?(float)$c['tvaRate']:null,
'tvaKwh'=>isset($c['tvaKwh'])?(float)$c['tvaKwh']:null,'tvaAbo'=>isset($c['tvaAbo'])?(float)$c['tvaAbo']:null,
'prixHPTTC'=>isset($c['prixHPTTC'])?(float)$c['prixHPTTC']:null,'prixHCTTC'=>isset($c['prixHCTTC'])?(float)$c['prixHCTTC']:null,
'htaHPHS'=>isset($c['htaHPHS'])?(float)$c['htaHPHS']:null,'htaHPHSTTC'=>isset($c['htaHPHSTTC'])?(float)$c['htaHPHSTTC']:null,
'htaHCHS'=>isset($c['htaHCHS'])?(float)$c['htaHCHS']:null,'htaHCHSTTC'=>isset($c['htaHCHSTTC'])?(float)$c['htaHCHSTTC']:null,
'htaHPBS'=>isset($c['htaHPBS'])?(float)$c['htaHPBS']:null,'htaHPBSTTC'=>isset($c['htaHPBSTTC'])?(float)$c['htaHPBSTTC']:null,
'htaHCBS'=>isset($c['htaHCBS'])?(float)$c['htaHCBS']:null,'htaHCBSTTC'=>isset($c['htaHCBSTTC'])?(float)$c['htaHCBSTTC']:null,
'htaCEE'=>isset($c['htaCEE'])?(float)$c['htaCEE']:null,'htaCEETTC'=>isset($c['htaCEETTC'])?(float)$c['htaCEETTC']:null,
'htaCapa'=>isset($c['htaCapa'])?(float)$c['htaCapa']:null,'htaCapaTTC'=>isset($c['htaCapaTTC'])?(float)$c['htaCapaTTC']:null,
'htaTVALignes'=>$c['htaTVALignes']??null,'referentClient'=>$c['referentClient']??null,'referenceContrat'=>$c['referenceContrat']??null,'typeCompteur'=>$c['typeCompteur']??null,
'chauffageR1'=>isset($c['chauffageR1'])?(float)$c['chauffageR1']:null,'chauffageR2'=>isset($c['chauffageR2'])?(float)$c['chauffageR2']:null,
'eauAbonnementHT'=>isset($c['eauAbonnementHT'])?(float)$c['eauAbonnementHT']:null,'eauAbonnementTTC'=>isset($c['eauAbonnementTTC'])?(float)$c['eauAbonnementTTC']:null,
'eauTVAAbo'=>isset($c['eauTVAAbo'])?(float)$c['eauTVAAbo']:null,'eauPrixM3HT'=>isset($c['eauPrixM3HT'])?(float)$c['eauPrixM3HT']:null,
'eauPrixM3TTC'=>isset($c['eauPrixM3TTC'])?(float)$c['eauPrixM3TTC']:null,'eauTVAM3'=>isset($c['eauTVAM3'])?(float)$c['eauTVAM3']:null,
'gazAbonnementHT'=>isset($c['gazAbonnementHT'])?(float)$c['gazAbonnementHT']:null,'gazAbonnementTTC'=>isset($c['gazAbonnementTTC'])?(float)$c['gazAbonnementTTC']:null,
'gazTVAAbo'=>isset($c['gazTVAAbo'])?(float)$c['gazTVAAbo']:null,'gazPrixM3HT'=>isset($c['gazPrixM3HT'])?(float)$c['gazPrixM3HT']:null,
'gazPrixM3TTC'=>isset($c['gazPrixM3TTC'])?(float)$c['gazPrixM3TTC']:null,'gazTVAM3'=>isset($c['gazTVAM3'])?(float)$c['gazTVAM3']:null]; }

    // ══ INTERVENTIONS ══
    // getAllInterventions defined above with JOINs
    public function getInterventionById(int $id): ?array { return $this->fetchOne("SELECT * FROM Interventions WHERE Id = :id", ['id' => $id]); }
    /**
     * Numéro d'intervention suivant : INT-AAAAMM-NNNN.
     *
     * FIX BUG : le compteur était un COUNT(*) des interventions dont la
     * DateRealisation tombait dans le mois. Il produisait des DOUBLONS dès
     * qu'une intervention du mois était supprimée (5 interventions, on supprime
     * la n°2 → la suivante reprenait le n°5), ou qu'une intervention datée
     * d'un autre mois portait un numéro du mois courant. On part désormais du
     * plus grand numéro déjà attribué avec ce préfixe.
     */
    public function generateInterventionNumero(): string {
        return $this->numeroSuivant('Interventions', 'INT-' . date('Ym') . '-');
    }

    /**
     * Plus grand suffixe numérique déjà attribué pour $prefixe dans $table, + 1.
     * $famille  : suffixe cherché sur tous les préfixes de la même famille
     *            (ex. « FAC- » quel que soit le mois) — séquence continue.
     * $plancher : valeur minimale avant incrément (compatibilité).
     */
    private function numeroSuivant(string $table, string $prefixe, ?string $famille = null, int $plancher = 0): string {
        $like = ($famille ?? $prefixe) . '%';
        $motif = $famille === null
            ? '/^' . preg_quote($prefixe, '/') . '(\d+)$/'
            : '/^' . preg_quote($famille, '/') . '\d{6}-(\d+)$/';
        $max = 0;
        $stmt = $this->pdo->prepare("SELECT Numero FROM $table WHERE Numero LIKE :p");
        $stmt->execute([':p' => $like]);
        foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $n) {
            if (preg_match($motif, (string)$n, $m)) $max = max($max, (int)$m[1]);
        }
        return sprintf('%s%04d', $prefixe, max($max, $plancher) + 1);
    }

    /**
     * Garantit qu'un numéro AUTOMATIQUE fraîchement inséré est unique.
     *
     * Deux agents qui ouvrent le formulaire en même temps reçoivent le même
     * numéro pré-rempli (interv_autonumero) ; sans contrôle, les deux fiches
     * étaient enregistrées sous le même numéro. La fiche la plus ancienne
     * (Id le plus petit) garde le numéro, l'autre est renumérotée. Un numéro
     * saisi à la main (hors motif automatique) n'est jamais modifié.
     */
    private function dedoublonnerNumero(string $table, int $id, string $numero, string $motif, callable $generer): string {
        if ($id <= 0 || !preg_match($motif, $numero)) return $numero;
        for ($essai = 0; $essai < 5; $essai++) {
            $stmt = $this->pdo->prepare("SELECT COUNT(*) FROM $table WHERE Numero = :n AND Id < :id");
            $stmt->execute([':n' => $numero, ':id' => $id]);
            if ((int)$stmt->fetchColumn() === 0) return $numero;
            $numero = $generer();
            $this->execute("UPDATE $table SET Numero = :n WHERE Id = :id", ['n' => $numero, 'id' => $id]);
        }
        return $numero;
    }

    public function addIntervention(array $i, string $login=''): int {
    if (empty($i['numero'])) { $i['numero'] = $this->generateInterventionNumero(); }
    $now = date('Y-m-d H:i:s');
    $p = $this->mapIntervention($i);
    $p['createdAt'] = $now; $p['createdBy'] = $login;
    $p['updatedAt'] = $now; $p['updatedBy'] = $login;

    $this->execute(
        "INSERT INTO Interventions (Numero,Type,Priorite,TypeLiaison,BienId,EquipementsIds,ContratId,DemandeId,SocieteManuelle,Description,DateRealisation,DureeHeures,Montant,MontantMainOeuvre,EstRecurrente,Recurrence,DateProchaine,Statut,Commentaire,AgentNom,AgentPrenom,AgentTel,AgentEmail,DateDemande,DateIntervention,RelanceChamp,RelanceDate,TypeBudget,DateEnvoiMail,CodeNumeroDemande,MontantHT,NotesJSON,DelaiAffichageDashboard,HistoriqueModifDates,SansSuiviAdmin,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
         VALUES (:numero,:type,:priorite,:typeLiaison,:bienId,:equipementsIds,:contratId,:demandeId,:societeManuelle,:description,:dateRealisation,:dureeHeures,:montant,:montantMainOeuvre,:estRecurrente,:recurrence,:dateProchaine,:statut,:commentaire,:agentNom,:agentPrenom,:agentTel,:agentEmail,:dateDemande,:dateIntervention,:relanceChamp,:relanceDate,:typeBudget,:dateEnvoiMail,:codeNumeroDemande,:montantHT,:notesJSON,:delaiAffichageDashboard,:historiqueModifDates,:sansSuiviAdmin,:createdAt,:createdBy,:updatedAt,:updatedBy)",
        $p
    );
    $newId = $this->lastId();
    if (array_key_exists('lieu', $i)) $this->poserLieuIntervention($newId, $i['lieu']);
    $this->dedoublonnerNumero('Interventions', $newId, (string)$i['numero'], '/^INT-\d{6}-\d+$/',
        fn() => $this->generateInterventionNumero());
    // Si lié à une demande, mettre à jour le statut de la demande
    if (!empty($i['demandeId'])) {
        $this->execute("UPDATE DemandesIntervention SET Statut='En cours' WHERE Id=:id AND Statut='Nouveau'", ['id'=>(int)$i['demandeId']]);
    }
    return $newId;
}

public function updateIntervention(int $id, array $i, string $login=''): void {
    $avant = $this->fetchOne("SELECT TypeBudget, MontantHT, OrigineSuiviAdmin FROM Interventions WHERE Id = :id", ['id' => $id]);
    $p = $this->mapIntervention($i);
    $p['id'] = $id;
    $p['updatedAt'] = date('Y-m-d H:i:s');
    $p['updatedBy'] = $login;

    $this->execute(
        "UPDATE Interventions SET Numero=:numero,Type=:type,Priorite=:priorite,TypeLiaison=:typeLiaison,BienId=:bienId,EquipementsIds=:equipementsIds,ContratId=:contratId,DemandeId=:demandeId,SocieteManuelle=:societeManuelle,Description=:description,DateRealisation=:dateRealisation,DureeHeures=:dureeHeures,Montant=:montant,MontantMainOeuvre=:montantMainOeuvre,EstRecurrente=:estRecurrente,Recurrence=:recurrence,DateProchaine=:dateProchaine,Statut=:statut,Commentaire=:commentaire,AgentNom=:agentNom,AgentPrenom=:agentPrenom,AgentTel=:agentTel,AgentEmail=:agentEmail,DateDemande=:dateDemande,DateIntervention=:dateIntervention,RelanceChamp=:relanceChamp,RelanceDate=:relanceDate,TypeBudget=:typeBudget,DateEnvoiMail=:dateEnvoiMail,CodeNumeroDemande=:codeNumeroDemande,MontantHT=:montantHT,NotesJSON=:notesJSON,DelaiAffichageDashboard=:delaiAffichageDashboard,HistoriqueModifDates=:historiqueModifDates,SansSuiviAdmin=:sansSuiviAdmin,UpdatedAt=:updatedAt,UpdatedBy=:updatedBy WHERE Id=:id",
        $p
    );
    // Le lieu n'est écrit que s'il est envoyé : un écran (ou un import) qui ne le
    // connaît pas ne l'efface pas.
    if (array_key_exists('lieu', $i)) $this->poserLieuIntervention($id, $i['lieu']);

    // Un champ du suivi administratif modifié à la main perd son origine Chorus.
    if ($avant) {
        $orig = json_decode((string)($avant['OrigineSuiviAdmin'] ?? ''), true) ?: [];
        $change = false;
        foreach (['TypeBudget' => 'typeBudget', 'MontantHT' => 'montantHT'] as $col => $cle) {
            if (!isset($orig[$col]) || !array_key_exists($cle, $p)) continue;
            $a = $avant[$col] ?? ''; $n = $p[$cle] ?? '';
            $egal = $col === 'MontantHT' ? abs((float)$a - (float)$n) < 0.005 && (($a === null || $a === '') === ($n === null || $n === '')) : trim((string)$a) === trim((string)$n);
            if (!$egal) { unset($orig[$col]); $change = true; }
        }
        if ($change) $this->execute("UPDATE Interventions SET OrigineSuiviAdmin = :o WHERE Id = :id", ['o' => $orig ? json_encode($orig, JSON_UNESCAPED_UNICODE) : '', 'id' => $id]);
    }

    // Sync statut demande liée
    $demandeId = $p['demandeId'] ?? null;
    if ($demandeId) {
        $statut = $p['statut'] ?? '';
        if ($statut === 'Validée' || $statut === 'Archivée') {
            $statutDemande = 'Traité';
        } elseif ($statut === 'En cours') {
            $statutDemande = 'En cours';
        } else {
            $statutDemande = null;
        }
        if ($statutDemande) {
            $this->execute("UPDATE DemandesIntervention SET Statut=:s WHERE Id=:id", ['s'=>$statutDemande,'id'=>$demandeId]);
        }
    }
}


    public function deleteIntervention(int $id, string $login): void {
        $i = $this->getInterventionById($id);
        if ($i) {
            // Restituer le stock consommé par cette intervention
            $lignes = $this->fetchAll("SELECT StockId, Quantite FROM IntervStockLignes WHERE InterventionId = :id", ['id' => $id]);
            foreach ($lignes as $l) {
                $this->restituerStock((int)$l['StockId'], (int)$l['Quantite']);
            }
            // Supprimer les lignes stock liées
            $this->execute("DELETE FROM IntervStockLignes WHERE InterventionId = :id", ['id' => $id]);
            // Supprimer les lignes de devis liées
            $this->execute("DELETE FROM IntervDevisLignes WHERE InterventionId = :id", ['id' => $id]);
            // FIX : supprimer les documents joints. La ligne d'intervention
            // étant physiquement supprimée, ces documents deviendraient
            // définitivement inatteignables — et comme le contenu est stocké en
            // base64 dans la colonne Donnees, ils gonflaient la base sans
            // aucun moyen de les retrouver ni de les purger.
            $this->execute("DELETE FROM Documents WHERE EntiteType = 'Intervention' AND EntiteId = :id", ['id' => $id]);
            // Détacher l'intervention de ses factures (les factures, qui peuvent
            // couvrir d'autres interventions, ne sont PAS supprimées).
            $this->execute("DELETE FROM FactureInterventions WHERE InterventionId = :id", ['id' => $id]);
            // Logger et supprimer l'intervention
            $this->logSuppression('Interventions', $id, $i['Numero'], $i['Description'], $login);
            $this->execute("DELETE FROM Interventions WHERE Id = :id", ['id' => $id]);
        }
    }
    /** Lieu / bâtiment d'une intervention : texte libre, une ligne, 120 caractères au plus. */
    public static function lieuPropre($v): ?string {
        $t = trim(preg_replace('/\s+/u', ' ', (string)$v));
        return $t === '' ? null : mb_substr($t, 0, 120);
    }
    public function poserLieuIntervention(int $id, $lieu): void {
        $this->execute("UPDATE Interventions SET Lieu = :l WHERE Id = :id", ['l' => self::lieuPropre($lieu), 'id' => $id]);
    }

    private function mapIntervention(array $i): array { return ['numero'=>$i['numero']??'','type'=>$i['type']??'Préventive','priorite'=>$i['priorite']??'','typeLiaison'=>$i['typeLiaison']??'Bien','bienId'=>($i['bienId']??null)?(int)$i['bienId']:null,'equipementsIds'=>$i['equipementsIds']??'','contratId'=>($i['contratId']??null)?(int)$i['contratId']:null,'demandeId'=>($i['demandeId']??null)?(int)$i['demandeId']:null,'societeManuelle'=>$i['societeManuelle']??'','description'=>$i['description']??'','dateRealisation'=>($i['dateRealisation']??'')?:null,'dureeHeures'=>(float)($i['dureeHeures']??0),'montant'=>(float)($i['montant']??0),'montantMainOeuvre'=>(float)($i['montantMainOeuvre']??0),'estRecurrente'=>(int)(bool)($i['estRecurrente']??false),'recurrence'=>$i['recurrence']??'','dateProchaine'=>($i['dateProchaine']??'')?:null,'statut'=>$i['statut']??'Planifiée','commentaire'=>$i['commentaire']??'','agentNom'=>$i['agentNom']??'','agentPrenom'=>$i['agentPrenom']??'','agentTel'=>$i['agentTel']??'','agentEmail'=>$i['agentEmail']??'','dateDemande'=>($i['dateDemande']??'')?:null,'dateIntervention'=>($i['dateIntervention']??'')?:null,'relanceChamp'=>$i['relanceChamp']??'','relanceDate'=>($i['relanceDate']??'')?:null,'typeBudget'=>$i['typeBudget']??'','dateEnvoiMail'=>($i['dateEnvoiMail']??'')?:null,'codeNumeroDemande'=>$i['codeNumeroDemande']??'','montantHT'=>(float)($i['montantHT']??0),'notesJSON'=>$i['notesJSON']??'[]','delaiAffichageDashboard'=>(int)($i['delaiAffichageDashboard']??0),'historiqueModifDates'=>$i['historiqueModifDates']??'[]','sansSuiviAdmin'=>(int)(bool)($i['sansSuiviAdmin']??false)]; }

    // ══ STOCK ══
    public function getAllStock(): array { return $this->fetchAll("SELECT * FROM Stock ORDER BY Designation"); }
    public function getStockEnAlerte(): array { return $this->fetchAll("SELECT * FROM Stock WHERE Quantite <= SeuilAlerte ORDER BY Designation"); }
    public function addStock(array $s, string $login=''): int {
    $now = date('Y-m-d H:i:s');
    $p = $this->mapStock($s);
    $p['createdAt'] = $now; $p['createdBy'] = $login;
    $p['updatedAt'] = $now; $p['updatedBy'] = $login;
    $this->execute("INSERT INTO Stock (Reference,Designation,Categorie,Marque,Modele,TypeArticle,Quantite,SeuilAlerte,PrixUnitaire,Emplacement,Fournisseur,Source,ContratId,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (:reference,:designation,:categorie,:marque,:modele,:typeArticle,:quantite,:seuilAlerte,:prixUnitaire,:emplacement,:fournisseur,:source,:contratId,:createdAt,:createdBy,:updatedAt,:updatedBy)", $p);
    return $this->lastId();
}

public function updateStock(int $id, array $s, string $login=''): void {
    $p = $this->mapStock($s);
    $p['id'] = $id;
    $p['updatedAt'] = date('Y-m-d H:i:s');
    $p['updatedBy'] = $login;
    $this->execute("UPDATE Stock SET Reference=:reference,Designation=:designation,Categorie=:categorie,Marque=:marque,Modele=:modele,TypeArticle=:typeArticle,Quantite=:quantite,SeuilAlerte=:seuilAlerte,PrixUnitaire=:prixUnitaire,Emplacement=:emplacement,Fournisseur=:fournisseur,Source=:source,ContratId=:contratId,UpdatedAt=:updatedAt,UpdatedBy=:updatedBy WHERE Id=:id", $p);
}

    /**
     * Retire $qte unités du stock, de façon ATOMIQUE, ou lève une exception.
     *
     * FIX BUG : la quantité était plafonnée à 0 en silence (MAX(0, …)).
     * Consommer 5 pièces sur un stock de 2 donnait un stock de 0 mais une ligne
     * de 5 ; supprimer ensuite la ligne restituait 5 → le stock passait à 5,
     * trois pièces apparues de nulle part. Une quantité négative, elle,
     * AJOUTAIT du stock et un montant négatif. Désormais : quantité entière
     * strictement positive, et refus si le stock ne suffit pas — la condition
     * « Quantite >= :qte » dans l'UPDATE rend le contrôle sûr même si deux
     * agents consomment la même pièce au même instant.
     *
     * @throws \InvalidArgumentException quantité invalide
     * @throws \RuntimeException         article introuvable / stock insuffisant
     */
    public function consommerStock(int $stockId, int $qte): void {
        if ($qte <= 0) throw new \InvalidArgumentException('La quantité doit être un entier strictement positif.');
        $stmt = $this->pdo->prepare("UPDATE Stock SET Quantite = Quantite - :qte WHERE Id = :id AND Quantite >= :qte2");
        $stmt->execute(['qte' => $qte, 'id' => $stockId, 'qte2' => $qte]);
        if ($stmt->rowCount() === 0) {
            $art = $this->fetchOne("SELECT Quantite, Designation FROM Stock WHERE Id = :id", ['id' => $stockId]);
            if (!$art) throw new \RuntimeException('Article de stock introuvable.');
            throw new \RuntimeException(sprintf('Stock insuffisant pour « %s » : %d disponible(s), %d demandé(s).',
                (string)($art['Designation'] ?? ''), (int)$art['Quantite'], $qte));
        }
        $this->auditerEcriture("UPDATE Stock SET Quantite = Quantite - :qte WHERE Id = :id", ['qte' => $qte, 'id' => $stockId]);
    }
    public function restituerStock(int $stockId, int $qte): void {
        $this->execute("UPDATE Stock SET Quantite = Quantite + :qte WHERE Id = :id", ['qte'=>$qte,'id'=>$stockId]);
    }
    public function deleteStock(int $id): void {
        // Vérifier s'il y a des lignes d'intervention liées à ce stock
        $stmt = $this->pdo->prepare("SELECT COUNT(*) FROM IntervStockLignes WHERE StockId = :id");
        $stmt->execute(['id' => $id]);
        $count = (int)$stmt->fetchColumn();
        if ($count > 0) {
            throw new \RuntimeException("Impossible de supprimer : $count ligne(s) d'intervention utilisent cet article de stock.");
        }
        $this->execute("DELETE FROM Stock WHERE Id = :id", ['id' => $id]);
    }
    private function mapStock(array $s): array { return ['reference'=>$s['reference']??'','designation'=>$s['designation']??'','categorie'=>$s['categorie']??'Consommable','marque'=>$s['marque']??'','modele'=>$s['modele']??'','typeArticle'=>$s['typeArticle']??'','quantite'=>(int)($s['quantite']??0),'seuilAlerte'=>(int)($s['seuilAlerte']??0),'prixUnitaire'=>(float)($s['prixUnitaire']??0),'emplacement'=>$s['emplacement']??'','fournisseur'=>$s['fournisseur']??'','source'=>$s['source']??'Achat','contratId'=>($s['contratId']??null)?(int)$s['contratId']:null]; }

    // ══ GESTION MATÉRIEL ══
    public function getAllGestionMateriel(): array {
    $equipLabel = $this->sqlConcat('e.Marque', "' '", 'e.Modele');
    return $this->fetchAll(
        "SELECT c.*,
                COALESCE(b.Numero, e.Numero) AS AssetNumero,
                COALESCE(b.InfoProduit, $equipLabel) AS AssetLabel,
                COALESCE(b.Etat, e.Etat) AS AssetEtat,
                COALESCE(b.CommentaireSortie, e.CommentaireSortie) AS AssetCommentaireSortie,
                COALESCE(b.CreatedAt, e.CreatedAt) AS AssetCreatedAt,
                COALESCE(b.CreatedBy, e.CreatedBy) AS AssetCreatedBy,
                COALESCE(b.UpdatedAt, e.UpdatedAt) AS AssetUpdatedAt,
                COALESCE(b.UpdatedBy, e.UpdatedBy) AS AssetUpdatedBy
         FROM GestionMateriel c
         LEFT JOIN Biens b ON c.AssetType='Bien' AND c.AssetId=b.Id
         LEFT JOIN Equipements e ON c.AssetType='Equipement' AND c.AssetId=e.Id
         ORDER BY c.Exercice DESC, c.NumeroImmo"
    );
}

    public function addGestionMateriel(array $c): int {
    $p = $this->mapGestionMateriel($c);

    $p['annualite'] = $this->calcAnnualite($p['valeurAchat'], $p['dureeAmortissement']);
    $startDate = $this->pickDepreciationStartDate($p['dateBascule'], $p['dateMiseEnService'], $p['dateAchat']);
    $p['depreciationTotal'] = $this->calcDepreciationTotal($p['annualite'], $startDate, $p['dateCalculDepreciation'], $p['valeurAchat']);

    $this->execute(
        "INSERT INTO GestionMateriel (AssetType,AssetId,NumeroImmo,CompteImmo,Exercice,BonDeCommande,DateMiseEnService,NumeroMandat,DateAchat,ValeurAchat,ValeurVenale,DureeAmortissement,MontantDuMarche,DateBascule,AnnualiteAmortissement,DepreciationTotal,DateCalculDepreciation,User7,Item,EstCloture,DateCloture,MotifCloture)
         VALUES (:assetType,:assetId,:numeroImmo,:compteImmo,:exercice,:bonDeCommande,:dateMiseEnService,:numeroMandat,:dateAchat,:valeurAchat,:valeurVenale,:dureeAmortissement,:montantDuMarche,:dateBascule,:annualite,:depreciationTotal,:dateCalculDepreciation,:user7,:item,:estCloture,:dateCloture,:motifCloture)",
        $p
    );
    return $this->lastId();
}

public function updateGestionMateriel(int $id, array $c): void {
    $p = $this->mapGestionMateriel($c);
    $p['id'] = $id;

    $p['annualite'] = $this->calcAnnualite($p['valeurAchat'], $p['dureeAmortissement']);
    $startDate = $this->pickDepreciationStartDate($p['dateBascule'], $p['dateMiseEnService'], $p['dateAchat']);
    $p['depreciationTotal'] = $this->calcDepreciationTotal($p['annualite'], $startDate, $p['dateCalculDepreciation'], $p['valeurAchat']);

    $this->execute(
        "UPDATE GestionMateriel SET AssetType=:assetType,AssetId=:assetId,NumeroImmo=:numeroImmo,CompteImmo=:compteImmo,Exercice=:exercice,BonDeCommande=:bonDeCommande,DateMiseEnService=:dateMiseEnService,NumeroMandat=:numeroMandat,DateAchat=:dateAchat,ValeurAchat=:valeurAchat,ValeurVenale=:valeurVenale,DureeAmortissement=:dureeAmortissement,MontantDuMarche=:montantDuMarche,DateBascule=:dateBascule,AnnualiteAmortissement=:annualite,DepreciationTotal=:depreciationTotal,DateCalculDepreciation=:dateCalculDepreciation,User7=:user7,Item=:item,EstCloture=:estCloture,DateCloture=:dateCloture,MotifCloture=:motifCloture WHERE Id=:id",
        $p
    );
}

public function deleteGestionMateriel(int $id): void { $this->execute("DELETE FROM GestionMateriel WHERE Id = :id", ['id' => $id]); }

public function isGestionMaterielAssetSorti(int $id): bool {
    $row = $this->fetchOne("SELECT COALESCE(b.Etat, e.Etat) AS AssetEtat FROM GestionMateriel c LEFT JOIN Biens b ON c.AssetType='Bien' AND c.AssetId=b.Id LEFT JOIN Equipements e ON c.AssetType='Equipement' AND c.AssetId=e.Id WHERE c.Id=:id", ['id'=>$id]);
    return $row && in_array($row['AssetEtat'] ?? '', ['Jete/Recycle','Don/Vendu']);
}

public function cloturerGestionMateriel(int $id, string $motif, string $login = ''): void {
    $this->execute(
        "UPDATE GestionMateriel SET EstCloture=1, DateCloture=:date, MotifCloture=:motif, ClotureParLogin=:login WHERE Id=:id",
        ['date' => date('Y-m-d'), 'motif' => $motif, 'login' => $login, 'id' => $id]
    );
}

private function mapGestionMateriel(array $c): array {
    return [
        'assetType' => $c['assetType'] ?? '',
        'assetId'   => (int)($c['assetId'] ?? 0),
        'numeroImmo'=> $c['numeroImmo'] ?? '',
        'compteImmo'=> $c['compteImmo'] ?? '',
        'exercice'  => $c['exercice'] ?? '',
        'bonDeCommande' => $c['bonDeCommande'] ?? '',
        'dateMiseEnService' => !empty($c['dateMiseEnService']) ? $c['dateMiseEnService'] : null,
        'numeroMandat' => $c['numeroMandat'] ?? '',
        'dateAchat' => !empty($c['dateAchat']) ? $c['dateAchat'] : null,
        'valeurAchat' => isset($c['valeurAchat']) ? (float)$c['valeurAchat'] : 0,
        'valeurVenale' => isset($c['valeurVenale']) ? (float)$c['valeurVenale'] : 0,
        'dureeAmortissement' => isset($c['dureeAmortissement']) ? (int)$c['dureeAmortissement'] : 0,
        'montantDuMarche' => isset($c['montantDuMarche']) ? (float)$c['montantDuMarche'] : 0,
        'dateBascule' => !empty($c['dateBascule']) ? $c['dateBascule'] : null,
        'dateCalculDepreciation' => !empty($c['dateCalculDepreciation']) ? $c['dateCalculDepreciation'] : date('Y-m-d'),
        'user7' => $c['user7'] ?? ($c['User7'] ?? ''),
        'item'  => $c['item']  ?? ($c['Item'] ?? ''),
        'estCloture' => (int)($c['estCloture'] ?? ($c['EstCloture'] ?? 0)),
        'dateCloture' => !empty($c['dateCloture']) ? $c['dateCloture'] : null,
        'motifCloture' => $c['motifCloture'] ?? ($c['MotifCloture'] ?? ''),
    ];
}


    // ══ DEMANDES D'INTERVENTION ══
    public function getAllDemandes(array $user): array {
        $concat = $this->sqlConcat('u.Prenom', "' '", 'u.Nom');
        $sql = "SELECT d.*, $concat AS NomDeclarant FROM DemandesIntervention d LEFT JOIN Utilisateurs u ON d.UtilisateurId=u.Id";
        if (in_array($user['Role'], ['Admin','Gestionnaire','Visionneur','Technicien'], true)) {
            return $this->fetchAll($sql . " ORDER BY CASE d.Statut WHEN 'Nouveau' THEN 0 WHEN 'Relancé' THEN 1 WHEN 'En cours' THEN 2 ELSE 3 END, d.DateCreation DESC");
        }
        return $this->fetchAll($sql . " WHERE d.UtilisateurId=:uid ORDER BY d.DateCreation DESC", ['uid'=>$user['Id']]);
    }
    public function countDemandesNouveaux(): int {
        return (int)$this->pdo->query("SELECT COUNT(*) FROM DemandesIntervention WHERE Statut='Nouveau'")->fetchColumn();
    }

    public function countDemandesDetail(): array {
        $actifWhere = "Statut NOT IN ('Traité','Refusé')";
        $tech    = (int)$this->pdo->query("SELECT COUNT(*) FROM DemandesIntervention WHERE $actifWhere AND (TypeLocalisation IS NULL OR TypeLocalisation != 'Archive')")->fetchColumn();
        $archive = (int)$this->pdo->query("SELECT COUNT(*) FROM DemandesIntervention WHERE $actifWhere AND TypeLocalisation = 'Archive'")->fetchColumn();
        // Stock en alerte
        $stock   = (int)$this->pdo->query("SELECT COUNT(*) FROM Stock WHERE Quantite <= SeuilAlerte")->fetchColumn();
        // Contrats proches expiration (30 jours)
        if ($this->isPg()) {
            $sqlContrats = "SELECT COUNT(*) FROM Contrats WHERE Statut='Actif' AND DateFin IS NOT NULL AND DateFin != '' AND DateFin::DATE <= CURRENT_DATE + INTERVAL '30 days' AND DateFin::DATE >= CURRENT_DATE";
        } elseif ($this->isMysql()) {
            $sqlContrats = "SELECT COUNT(*) FROM Contrats WHERE Statut='Actif' AND DateFin IS NOT NULL AND DateFin != '' AND DateFin <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) AND DateFin >= CURDATE()";
        } else {
            $sqlContrats = "SELECT COUNT(*) FROM Contrats WHERE Statut='Actif' AND DateFin IS NOT NULL AND DateFin != '' AND DateFin <= date('now','+30 days') AND DateFin >= date('now')";
        }
        $contrats = (int)$this->pdo->query($sqlContrats)->fetchColumn();
        return [
            'tech'           => $tech,
            'archive'        => $archive,
            'total'          => $tech + $archive,
            'count'          => $tech + $archive, // rétrocompat
            'stockAlerte'    => $stock,
            'contratsAlerte' => $contrats,
        ];
    }
    /**
     * Urgence d'une demande : l'une des quatre valeurs de l'écran, sinon « Normale ».
     *
     * ⚠️ FIX SÉCURITÉ : la valeur envoyée par le Demandeur était enregistrée
     * telle quelle et affichée sans échappement dans le tableau de bord des
     * gestionnaires (XSS stockée, élévation Demandeur → Gestionnaire). Le
     * rendu est désormais échappé ; on ne stocke plus, en plus, que ce qui a un sens.
     */
    public static function urgenceValide($u): string {
        $u = is_string($u) ? trim($u) : '';
        return in_array($u, ['Urgente', 'Haute', 'Normale', 'Basse'], true) ? $u : 'Normale';
    }

    public function addDemande(array $d, array $user): int {
        $this->execute("INSERT INTO DemandesIntervention (Titre,Description,Batiment,Bureau,Urgence,Statut,UtilisateurId,NomDeclarant,DateCreation,EmailDemandeur,TelDemandeur,PourAutrui,NomAutrui,EmailAutrui,TelAutrui,TypeLocalisation,ArchiveData) VALUES (:titre,:description,:batiment,:bureau,:urgence,'Nouveau',:uid,:nom,:date,:email,:tel,:pourAutrui,:nomAutrui,:emailAutrui,:telAutrui,:typeLoc,:archData)",
            ['titre'=>$d['titre']??'','description'=>$d['description']??'','batiment'=>$d['batiment']??'','bureau'=>$d['bureau']??'','urgence'=>self::urgenceValide($d['urgence']??null),'uid'=>$user['Id'],'nom'=>$user['Prenom'].' '.$user['Nom'],'date'=>date('Y-m-d H:i:s'),
             'email'=>$d['emailDemandeur']??$user['Login']??'','tel'=>$d['telDemandeur']??'',
             'pourAutrui'=>(int)($d['pourAutrui']??0),'nomAutrui'=>$d['nomAutrui']??'','emailAutrui'=>$d['emailAutrui']??'','telAutrui'=>$d['telAutrui']??'',
             'typeLoc'=>$d['typeLocalisation']??'Standard','archData'=>self::normaliserArchiveData($d['archiveData']??null)]);
        return $this->lastId();
    }

    /**
     * Détails d'une demande d'archive : un objet JSON aux champs connus, rien d'autre.
     *
     * Ils étaient enregistrés tels que le navigateur les envoyait, puis affichés
     * dans les écrans Demandes, Archives et Historique — dont plusieurs champs
     * sans échappement (corrigé côté client). Ici, ceinture : clés inconnues
     * écartées, valeurs ramenées à du texte court sans caractère de contrôle,
     * prestation et date de solde au format attendu. L'échappement à l'affichage
     * reste la protection.
     */
    public static function normaliserArchiveData($brut): ?string {
        if ($brut === null || $brut === '') return null;
        $a = is_array($brut) ? $brut : json_decode((string)$brut, true);
        if (!is_array($a)) return null;
        $texte = static function ($v): ?string {
            if (!is_scalar($v)) return null;
            $v = trim(preg_replace('/[\x00-\x1F\x7F]/u', ' ', (string)$v) ?? '');
            return $v === '' ? null : mb_substr($v, 0, 300);
        };
        $out = [];
        $presta = $a['prestaArchive'] ?? null;
        if (in_array($presta, ['Archivage', 'Desarchivage'], true)) $out['prestaArchive'] = $presta;
        if (isset($a['dateSolde']) && is_string($a['dateSolde']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $a['dateSolde'])) {
            $out['dateSolde'] = $a['dateSolde'];
        }
        foreach (['nbDossiers', 'serviceArchive', 'periodeArchive', 'duaArchive', 'numeroDossierArch',
                  'nomPrenomArch', 'numeroBoiteArch', 'mandatArch'] as $k) {
            if (array_key_exists($k, $a) && ($v = $texte($a[$k])) !== null) $out[$k] = $v;
        }
        if (isset($a['numerosDossiers']) && is_array($a['numerosDossiers'])) {
            $nums = [];
            foreach (array_slice($a['numerosDossiers'], 0, 100) as $n) {
                if (($v = $texte($n)) !== null) $nums[] = $v;
            }
            if ($nums) $out['numerosDossiers'] = $nums;
        }
        return $out ? json_encode($out, JSON_UNESCAPED_UNICODE) : null;
    }
    public function updateDemande(int $id, array $d): void {
        $sets = "Statut=:statut, CommentaireAdmin=:commentaire, DateTraitement=:date";
        $params = [
            'statut'      => $d['statut']      ?? 'Nouveau',
            'commentaire' => $d['commentaire'] ?? '',
            'date'        => date('Y-m-d H:i:s'),
            'id'          => $id,
        ];
        // Urgence et délai de relance : seulement s'ils sont envoyés. L'archivage d'une demande
        // n'envoie que statut et commentaire : il remettait l'urgence à « Normale » et le délai à 7 jours.
        if (array_key_exists('urgence', $d)) {
            $sets .= ", Urgence=:urgence";
            $params['urgence'] = self::urgenceValide($d['urgence']);
        }
        if (array_key_exists('delaiRelanceJours', $d)) {
            $sets .= ", DelaiRelanceJours=:delai";
            $params['delai'] = min(730, max(1, (int)$d['delaiRelanceJours']));
        }
        // Catégorie (admin/gestionnaire)
        if (isset($d['categorie'])) {
            $sets .= ", Categorie=:categorie";
            $params['categorie'] = $d['categorie'];
        }
        // Modification titre/description par admin/gestionnaire
        if (isset($d['titre']) && $d['titre'] !== '') {
            $sets .= ", Titre=:titre";
            $params['titre'] = $d['titre'];
        }
        if (isset($d['description'])) {
            $sets .= ", Description=:descr";
            $params['descr'] = $d['description'];
        }
        if (isset($d['batiment'])) {
            $sets .= ", Batiment=:batiment";
            $params['batiment'] = $d['batiment'];
        }
        if (isset($d['bureau'])) {
            $sets .= ", Bureau=:bureau";
            $params['bureau'] = $d['bureau'];
        }
        $this->execute("UPDATE DemandesIntervention SET $sets WHERE Id=:id", $params);
    }

    public function relancerDemande(int $id): void {
        $this->execute(
            "UPDATE DemandesIntervention SET Statut='Relancé', DateDerniereRelance=:date WHERE Id=:id",
            ['date' => date('Y-m-d H:i:s'), 'id' => $id]
        );
    }

    // ══ DASHBOARD ══
    public function validerIntervention(int $id): void {
        $this->execute("UPDATE Interventions SET Statut='Validée', DateValidation=:d WHERE Id=:id",
            ['d'=>date('Y-m-d H:i:s'),'id'=>$id]);
    }
    public function archiverIntervention(int $id): void {
        $this->execute("UPDATE Interventions SET Statut='Archivée', DateArchivage=:d WHERE Id=:id",
            ['d'=>date('Y-m-d H:i:s'),'id'=>$id]);
    }

    /**
     * Interventions prévues pour le dashboard.
     * - Préventives/Contrôle réglementaire planifiées : toujours affichées
     * - Curatives/Divers planifiées : affichées si DateIntervention <= aujourd'hui + DelaiAffichageDashboard jours
     * Filtrage côté PHP pour compatibilité multi-driver (SQLite, PG, MySQL).
     */
    public function getInterventionsPrevues(): array {
        $bienLabel = $this->sqlFamilleLabel('b');
        $all = $this->fetchAll(
            "SELECT i.*, b.Numero AS BienNumero, $bienLabel AS BienLabel, b.Batiment AS BienBatiment,
             b.Famille AS BienFamille, b.SousFamille AS BienSousFamille, b.InfoProduit AS BienInfoProduit,
             c.Societe AS ContratSociete, pmx.Lieu AS PlanLieu
             FROM Interventions i
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             WHERE i.Statut = 'Planifiée'
             ORDER BY i.DateIntervention ASC, i.Id DESC"
        );
        $today = strtotime('today');
        return array_values(array_filter($all, function($i) use ($today) {
            $type = $i['Type'] ?? '';
            // Passage d'un plan (plusieurs dans l'année) : comme une curative,
            // affiché à l'approche de sa date — sinon toute l'année s'afficherait.
            if (empty($i['PlanId']) && ($type === 'Préventive' || $type === 'Contrôle réglementaire')) return true;
            // Curative / Divers : vérifier le délai
            $dateInterv = $i['DateIntervention'] ?? '';
            if (!$dateInterv) return false;
            $delai = (int)($i['DelaiAffichageDashboard'] ?? 0);
            $dateTs = strtotime($dateInterv);
            if (!$dateTs) return false;
            return $dateTs <= strtotime("+{$delai} days", $today);
        }));
    }

    public function getInterventionsEnCours(): array {
        $bienLabel = $this->sqlFamilleLabel('b');
        return $this->fetchAll(
            "SELECT i.*, b.Numero AS BienNumero, $bienLabel AS BienLabel, b.Batiment AS BienBatiment,
             b.Famille AS BienFamille, b.SousFamille AS BienSousFamille, b.InfoProduit AS BienInfoProduit,
             c.Societe AS ContratSociete, pmx.Lieu AS PlanLieu
             FROM Interventions i
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             WHERE i.Statut = 'En cours'
             ORDER BY i.UpdatedAt DESC, i.Id DESC
             LIMIT 300"
        );
    }

    public function modifierDateInterventionPrevue(int $id, string $nouvelleDate, string $qui, string $raison): void {
        $inv = $this->getInterventionById($id);
        if (!$inv) return;
        // Charger historique existant
        $historique = json_decode($inv['HistoriqueModifDates'] ?? '[]', true) ?: [];
        $historique[] = [
            'ancienneDate' => $inv['DateIntervention'] ?? '',
            'nouvelleDate' => $nouvelleDate,
            'qui'          => $qui,
            'raison'       => $raison,
            'dateModif'    => date('Y-m-d H:i:s'),
        ];
        $this->execute(
            "UPDATE Interventions SET DateIntervention=:date, DateProchaine=:dateP, HistoriqueModifDates=:hist, UpdatedAt=:now WHERE Id=:id",
            ['date' => $nouvelleDate, 'dateP' => $nouvelleDate, 'hist' => json_encode($historique), 'now' => date('Y-m-d H:i:s'), 'id' => $id]
        );
    }

    public function realiserInterventionPrevue(int $id, string $login = ''): void {
        $now = date('Y-m-d H:i:s');
        $today = date('Y-m-d');
        $this->execute(
            "UPDATE Interventions SET Statut='Archivée', DateRealisation=:dr, DateValidation=:dv, DateArchivage=:da, UpdatedAt=:now, UpdatedBy=:login WHERE Id=:id",
            ['dr' => $today, 'dv' => $now, 'da' => $now, 'now' => $now, 'login' => $login, 'id' => $id]
        );
    }
    public function getAllInterventions(): array {
        $bienLabel = $this->sqlFamilleLabel('b');
        $cbdcConcat = $this->sqlGroupConcat('f.TypeBudget');
        return $this->fetchAll(
            "SELECT i.*, d.Titre AS DemandeTitre, b.Numero AS BienNumero, $bienLabel AS BienLabel, b.Batiment AS BienBatiment,
             b.Famille AS BienFamille, b.SousFamille AS BienSousFamille, b.InfoProduit AS BienInfoProduit,
             c.Societe AS ContratSociete, pmx.Lieu AS PlanLieu,
             (SELECT COALESCE(SUM(fi.MontantLigne),0) FROM FactureInterventions fi WHERE fi.InterventionId = i.Id) AS TotalFacture,
             (SELECT COUNT(*) FROM FactureInterventions fi WHERE fi.InterventionId = i.Id) AS NbFactures,
             (SELECT $cbdcConcat FROM FactureInterventions fi JOIN Factures f ON f.Id = fi.FactureId WHERE fi.InterventionId = i.Id AND COALESCE(f.TypeBudget,'') <> '') AS CbdcFactures,
             (SELECT COUNT(DISTINCT fi2.InterventionId) FROM FactureInterventions fi2 WHERE fi2.FactureId IN (SELECT fx.FactureId FROM FactureInterventions fx WHERE fx.InterventionId = i.Id) AND fi2.InterventionId <> i.Id) AS NbInterventionsLiees
             FROM Interventions i
             LEFT JOIN DemandesIntervention d ON i.DemandeId=d.Id
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             WHERE i.Statut != 'Archivée'
             ORDER BY i.Id DESC"
        );
    }

    /**
     * Version paginée de getAllInterventions().
     *
     * FIX PERFS : permet aux clients qui en ont besoin de paginer côté
     * serveur sans tirer toute la table. Le frontend continue d'utiliser
     * getAllInterventions() tant qu'il n'a pas migré.
     *
     * @param int $limit  Nombre max de lignes à retourner (1-1000, défaut 100)
     * @param int $offset Position de départ (0-based)
     * @param array $filters Filtres optionnels : ['statut' => 'En cours', 'assignee' => 12]
     * @return array{items: array, total: int, limit: int, offset: int}
     */
    public function getInterventionsPaginated(int $limit = 100, int $offset = 0, array $filters = []): array {
        $limit  = max(1, min(1000, $limit));
        $offset = max(0, $offset);

        $where  = ["i.Statut != 'Archivée'"];
        $params = [];
        if (!empty($filters['statut'])) {
            $where[]         = "i.Statut = :statut";
            $params['statut'] = $filters['statut'];
        }
        if (!empty($filters['assignee'])) {
            // FIX : il n'existe pas de colonne AssigneA sur Interventions —
            // l'agent qui prend en charge est stocké en clair dans AgentNom /
            // AgentPrenom (cf. prise_en_charge_intervention). On résout donc
            // l'id utilisateur en nom/prénom et on filtre là-dessus. Avant, ce
            // filtre produisait « no such column: i.AssigneA » (HTTP 500).
            $u = $this->fetchOne("SELECT Nom, Prenom FROM Utilisateurs WHERE Id = :id", ['id' => (int)$filters['assignee']]);
            if ($u) {
                $where[]            = "(LOWER(COALESCE(i.AgentNom,'')) = LOWER(:agNom) AND LOWER(COALESCE(i.AgentPrenom,'')) = LOWER(:agPrenom))";
                $params['agNom']    = trim((string)($u['Nom'] ?? ''));
                $params['agPrenom'] = trim((string)($u['Prenom'] ?? ''));
            } else {
                // Utilisateur inconnu : aucun résultat plutôt qu'une erreur SQL.
                $where[] = "1 = 0";
            }
        }
        if (!empty($filters['bien_id'])) {
            $where[]          = "i.BienId = :bien_id";
            $params['bien_id'] = (int)$filters['bien_id'];
        }
        $whereSql = 'WHERE ' . implode(' AND ', $where);

        // Compter le total (sans LIMIT/OFFSET) pour la pagination côté client
        $totalRow = $this->fetchOne(
            "SELECT COUNT(*) AS n FROM Interventions i $whereSql",
            $params
        );
        $total = (int)($totalRow['n'] ?? 0);

        $bienLabel = $this->sqlFamilleLabel('b');

        // LIMIT/OFFSET en injection directe car PDO ne bind pas toujours
        // ces placeholders selon le driver. Les valeurs sont déjà castées en int.
        $items = $this->fetchAll(
            "SELECT i.*, d.Titre AS DemandeTitre, b.Numero AS BienNumero, $bienLabel AS BienLabel, b.Batiment AS BienBatiment,
             b.Famille AS BienFamille, b.SousFamille AS BienSousFamille, b.InfoProduit AS BienInfoProduit,
             c.Societe AS ContratSociete, pmx.Lieu AS PlanLieu
             FROM Interventions i
             LEFT JOIN DemandesIntervention d ON i.DemandeId=d.Id
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             $whereSql
             ORDER BY i.Id DESC
             LIMIT $limit OFFSET $offset",
            $params
        );

        return [
            'items'  => $items,
            'total'  => $total,
            'limit'  => $limit,
            'offset' => $offset,
        ];
    }
    // ══ PLANS DE MAINTENANCE (préventif, contrôle réglementaire) ══════════════
    //
    // Un plan prévoit plusieurs passages du même genre dans l'année (« entretien
    // CTA, 4 fois par an »). Chaque passage est une intervention ordinaire
    // (Interventions.PlanId) : il se prend en charge, se clôture, se facture et
    // s'archive comme les autres. Le plan porte ce qui est commun et le prix :
    //   passage : chaque passage a son prix (PrixPassage, modifiable ensuite) ;
    //   reparti : un prix unique, partagé à parts égales entre les passages
    //             (les passages terminés gardent le leur, le reste se partage
    //             entre ceux qui restent) ;
    //   forfait : un prix unique, porté par le plan seul ; les passages sont à 0.

    public const PLAN_NATURES = ['Préventive', 'Contrôle réglementaire'];
    public const PLAN_MODES_PRIX = ['passage', 'reparti', 'forfait'];
    /** Statuts d'un passage qu'un plan ne modifie plus (travail engagé ou fait). */
    private const PLAN_PASSAGE_FIGE = ['En cours', 'Réalisée', 'Validée', 'Archivée'];

    public function getPlansMaintenance(?string $nature = null, ?int $annee = null): array {
        $bienLabel = $this->sqlFamilleLabel('b');
        $where = []; $p = [];
        if ($nature !== null && $nature !== '') { $where[] = 'p.Nature = :n'; $p['n'] = $nature; }
        if ($annee) { $where[] = 'p.Annee = :a'; $p['a'] = $annee; }
        $plans = $this->fetchAll(
            "SELECT p.*, b.Numero AS BienNumero, $bienLabel AS BienLabel, b.Batiment AS BienBatiment,
                    c.Societe AS ContratSociete, c.Numero AS ContratNumero,
                    (SELECT COUNT(*) FROM Documents dc WHERE dc.EntiteType = 'PlanMaintenance' AND dc.EntiteId = p.Id) AS NbDocuments
             FROM PlansMaintenance p
             LEFT JOIN Biens b ON p.BienId = b.Id
             LEFT JOIN Contrats c ON p.ContratId = c.Id"
            . ($where ? ' WHERE ' . implode(' AND ', $where) : '') .
            " ORDER BY p.Annee DESC, p.Titre", $p);
        if (!$plans) return [];
        $ids = array_map(fn($r) => (int)$r['Id'], $plans);
        $passages = $this->fetchAll(
            "SELECT Id, PlanId, Numero, DateIntervention, DateRealisation, Statut, MontantHT, AgentNom, AgentPrenom
             FROM Interventions WHERE PlanId IN (" . implode(',', $ids) . ")
             ORDER BY DateIntervention, Id");
        $parPlan = [];
        foreach ($passages as $pa) $parPlan[(int)$pa['PlanId']][] = $pa;
        foreach ($plans as &$pl) {
            $pl['Passages'] = $parPlan[(int)$pl['Id']] ?? [];
            $pl['CoutTotal'] = $this->planCout($pl, $pl['Passages']);
        }
        return $plans;
    }

    public function getPlanMaintenance(int $id): ?array {
        $p = $this->fetchOne("SELECT * FROM PlansMaintenance WHERE Id = :id", ['id' => $id]);
        if (!$p) return null;
        $p['Passages'] = $this->fetchAll(
            "SELECT Id, PlanId, Numero, DateIntervention, DateRealisation, Statut, MontantHT
             FROM Interventions WHERE PlanId = :id ORDER BY DateIntervention, Id", ['id' => $id]);
        $p['CoutTotal'] = $this->planCout($p, $p['Passages']);
        return $p;
    }

    /** Coût du plan : le forfait, sinon la somme des passages. */
    private function planCout(array $plan, array $passages): float {
        if (($plan['ModePrix'] ?? '') === 'forfait') return round((float)($plan['PrixGlobal'] ?? 0), 2);
        return round(array_sum(array_map(fn($x) => (float)($x['MontantHT'] ?? 0), $passages)), 2);
    }

    /**
     * Valide et normalise un plan reçu de l'écran.
     * @throws \InvalidArgumentException message lisible par l'utilisateur
     */
    private function planNormaliser(array $d): array {
        $nature = (string)($d['nature'] ?? '');
        if (!in_array($nature, self::PLAN_NATURES, true)) throw new \InvalidArgumentException('Nature du plan inconnue.');
        $titre = trim((string)($d['titre'] ?? ''));
        if ($titre === '') throw new \InvalidArgumentException('Donnez un titre au plan (par exemple « Entretien CTA »).');
        $mode = (string)($d['modePrix'] ?? 'passage');
        if (!in_array($mode, self::PLAN_MODES_PRIX, true)) throw new \InvalidArgumentException('Mode de prix inconnu.');
        $prix = fn($v) => max(0.0, round((float)str_replace(',', '.', (string)($v ?? 0)), 2));
        $annee = (int)($d['annee'] ?? date('Y'));
        if ($annee < 2000 || $annee > 2100) throw new \InvalidArgumentException('Année invalide.');
        $typeLiaison = ($d['typeLiaison'] ?? 'Bien') === 'Equipement' ? 'Equipement' : 'Bien';
        $equip = implode(',', array_filter(array_map('intval', explode(',', (string)($d['equipementsIds'] ?? '')))));
        return [
            'nature' => $nature, 'titre' => mb_substr($titre, 0, 200),
            'description' => (string)($d['description'] ?? ''),
            'annee' => $annee,
            'periodicite' => mb_substr((string)($d['periodicite'] ?? 'Personnalisée'), 0, 40),
            'typeLiaison' => $typeLiaison,
            'bienId' => !empty($d['bienId']) ? (int)$d['bienId'] : null,
            'equipementsIds' => $equip,
            'contratId' => !empty($d['contratId']) ? (int)$d['contratId'] : null,
            'societeManuelle' => mb_substr((string)($d['societeManuelle'] ?? ''), 0, 200),
            'modePrix' => $mode,
            'prixPassage' => $prix($d['prixPassage'] ?? 0),
            'prixGlobal' => $prix($d['prixGlobal'] ?? 0),
            'delaiAffichage' => max(0, min(365, (int)($d['delaiAffichage'] ?? 30))),
            'statut' => ($d['statut'] ?? 'Actif') === 'Clos' ? 'Clos' : 'Actif',
            'commentaire' => (string)($d['commentaire'] ?? ''),
        ];
    }

    /**
     * Passages demandés : [{id?, date}] ou ['2026-03-01', …]. Dates AAAA-MM-JJ.
     * @throws \InvalidArgumentException
     */
    private function planPassagesDemandes($liste): array {
        if (!is_array($liste)) $liste = [];
        $out = [];
        foreach ($liste as $x) {
            $date = is_array($x) ? (string)($x['date'] ?? '') : (string)$x;
            $pid  = is_array($x) ? (int)($x['id'] ?? 0) : 0;
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !checkdate((int)substr($date, 5, 2), (int)substr($date, 8, 2), (int)substr($date, 0, 4))) {
                throw new \InvalidArgumentException("Date de passage invalide : « $date ».");
            }
            $out[] = ['id' => $pid, 'date' => $date];
        }
        if (!$out) throw new \InvalidArgumentException('Prévoyez au moins un passage.');
        if (count($out) > 366) throw new \InvalidArgumentException('366 passages au plus par plan.');
        return $out;
    }

    public function addPlanMaintenance(array $d, string $login = ''): int {
        $p = $this->planNormaliser($d);
        $passages = $this->planPassagesDemandes($d['passages'] ?? []);
        $now = date('Y-m-d H:i:s');
        $prefixe = ($p['nature'] === 'Préventive' ? 'PRV-' : 'CRT-') . $p['annee'] . '-';
        $numero = $this->numeroSuivant('PlansMaintenance', $prefixe);
        $this->pdo->beginTransaction();
        try {
            $this->execute(
                "INSERT INTO PlansMaintenance (Numero,Nature,Titre,Description,Annee,Periodicite,TypeLiaison,BienId,EquipementsIds,ContratId,SocieteManuelle,ModePrix,PrixPassage,PrixGlobal,DelaiAffichage,Statut,Commentaire,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
                 VALUES (:numero,:nature,:titre,:description,:annee,:periodicite,:typeLiaison,:bienId,:equipementsIds,:contratId,:societeManuelle,:modePrix,:prixPassage,:prixGlobal,:delaiAffichage,:statut,:commentaire,:c,:cb,:u,:ub)",
                $p + ['numero' => $numero, 'c' => $now, 'cb' => $login, 'u' => $now, 'ub' => $login]);
            $id = $this->lastId();
            if (array_key_exists('lieu', $d)) $this->execute("UPDATE PlansMaintenance SET Lieu = :l WHERE Id = :id", ['l' => self::lieuPropre($d['lieu']), 'id' => $id]);
            $this->planSynchroniser($id, $p, $passages, $login);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) $this->pdo->rollBack();
            throw $e;
        }
        return $id;
    }

    public function updatePlanMaintenance(int $id, array $d, string $login = ''): void {
        $avant = $this->fetchOne("SELECT * FROM PlansMaintenance WHERE Id = :id", ['id' => $id]);
        if (!$avant) throw new \InvalidArgumentException('Plan introuvable.');
        $d['nature'] = $avant['Nature'];                  // la nature d'un plan ne change pas
        $p = $this->planNormaliser($d);
        $passages = array_key_exists('passages', $d) ? $this->planPassagesDemandes($d['passages']) : null;
        $this->pdo->beginTransaction();
        try {
            $this->execute(
                "UPDATE PlansMaintenance SET Titre=:titre,Description=:description,Annee=:annee,Periodicite=:periodicite,TypeLiaison=:typeLiaison,BienId=:bienId,EquipementsIds=:equipementsIds,ContratId=:contratId,SocieteManuelle=:societeManuelle,ModePrix=:modePrix,PrixPassage=:prixPassage,PrixGlobal=:prixGlobal,DelaiAffichage=:delaiAffichage,Statut=:statut,Commentaire=:commentaire,UpdatedAt=:u,UpdatedBy=:ub WHERE Id=:id AND Nature=:nature",
                $p + ['u' => date('Y-m-d H:i:s'), 'ub' => $login, 'id' => $id]);
            // Lieu : écrit s'il est envoyé (les passages le lisent par leur plan).
            if (array_key_exists('lieu', $d)) $this->execute("UPDATE PlansMaintenance SET Lieu = :l WHERE Id = :id", ['l' => self::lieuPropre($d['lieu']), 'id' => $id]);
            $this->planSynchroniser($id, $p, $passages, $login);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) $this->pdo->rollBack();
            throw $e;
        }
    }

    /**
     * Met les passages du plan en accord avec lui.
     *   - $demandes null : on ne touche pas aux dates (prix et champs communs seulement).
     *   - passage existant (id) : nouvelle date si encore « Planifiée » ;
     *   - date sans id : nouveau passage ;
     *   - passage « Planifiée » absent de la liste : supprimé ;
     *   - passage engagé (en cours, réalisé, terminé, archivé) : jamais modifié ni supprimé.
     */
    private function planSynchroniser(int $planId, array $p, ?array $demandes, string $login): void {
        $existants = $this->fetchAll("SELECT * FROM Interventions WHERE PlanId = :id ORDER BY DateIntervention, Id", ['id' => $planId]);
        $parId = [];
        foreach ($existants as $e) $parId[(int)$e['Id']] = $e;
        $fige = fn(array $e) => in_array((string)$e['Statut'], self::PLAN_PASSAGE_FIGE, true);
        $description = $p['titre'] . ($p['description'] !== '' ? "\n" . $p['description'] : '');
        $now = date('Y-m-d H:i:s');

        if ($demandes !== null) {
            $gardes = [];
            foreach ($demandes as $dm) {
                if ($dm['id'] && isset($parId[$dm['id']])) {
                    $gardes[$dm['id']] = true;
                    $e = $parId[$dm['id']];
                    if (!$fige($e) && (string)$e['DateIntervention'] !== $dm['date']) {
                        $this->execute("UPDATE Interventions SET DateIntervention=:d, DateProchaine=:d2, UpdatedAt=:u, UpdatedBy=:ub WHERE Id=:id",
                            ['d' => $dm['date'], 'd2' => $dm['date'], 'u' => $now, 'ub' => $login, 'id' => $dm['id']]);
                    }
                    continue;
                }
                // Nouveau passage
                $nid = $this->addIntervention([
                    'type' => $p['nature'], 'statut' => 'Planifiée', 'description' => $description,
                    'typeLiaison' => $p['typeLiaison'], 'bienId' => $p['bienId'], 'equipementsIds' => $p['equipementsIds'],
                    'contratId' => $p['contratId'], 'societeManuelle' => $p['societeManuelle'],
                    'dateIntervention' => $dm['date'], 'dateProchaine' => $dm['date'],
                    'delaiAffichageDashboard' => $p['delaiAffichage'], 'montantHT' => 0,
                ], $login);
                $this->execute("UPDATE Interventions SET PlanId = :p WHERE Id = :id", ['p' => $planId, 'id' => $nid]);
            }
            foreach ($parId as $eid => $e) {
                if (!isset($gardes[$eid]) && !$fige($e)) $this->deleteIntervention($eid, $login);
            }
        }

        // Champs communs et prix des passages non engagés
        $passages = $this->fetchAll("SELECT Id, Statut, MontantHT FROM Interventions WHERE PlanId = :id ORDER BY DateIntervention, Id", ['id' => $planId]);
        $libres = array_values(array_filter($passages, fn($x) => !$fige($x)));
        $prixLibres = [];
        if ($p['modePrix'] === 'passage') {
            foreach ($libres as $x) $prixLibres[(int)$x['Id']] = $p['prixPassage'];
        } elseif ($p['modePrix'] === 'reparti' && $libres) {
            $dejaFige = array_sum(array_map(fn($x) => (float)$x['MontantHT'], array_filter($passages, $fige)));
            $reste = max(0.0, round($p['prixGlobal'] - $dejaFige, 2));
            $n = count($libres);
            $part = floor($reste / $n * 100) / 100;
            foreach ($libres as $i => $x) {
                // Les centimes qui restent vont au dernier passage : le total tombe juste.
                $prixLibres[(int)$x['Id']] = ($i === $n - 1) ? round($reste - $part * ($n - 1), 2) : $part;
            }
        } else {
            foreach ($libres as $x) $prixLibres[(int)$x['Id']] = 0.0;
        }
        foreach ($libres as $x) {
            $this->execute(
                "UPDATE Interventions SET Type=:t, Description=:de, TypeLiaison=:tl, BienId=:b, EquipementsIds=:e, ContratId=:c,
                        SocieteManuelle=:s, DelaiAffichageDashboard=:da, MontantHT=:m, UpdatedAt=:u, UpdatedBy=:ub WHERE Id=:id",
                ['t' => $p['nature'], 'de' => $description, 'tl' => $p['typeLiaison'], 'b' => $p['bienId'], 'e' => $p['equipementsIds'],
                 'c' => $p['contratId'], 's' => $p['societeManuelle'], 'da' => $p['delaiAffichage'],
                 'm' => $prixLibres[(int)$x['Id']] ?? 0.0, 'u' => $now, 'ub' => $login, 'id' => (int)$x['Id']]);
        }
    }

    /**
     * Supprime un plan : ses passages encore « Planifiée » partent avec lui ;
     * ceux qui sont engagés ou faits restent, détachés du plan (historique,
     * factures et budget intacts). Renvoie [supprimés, gardés].
     */
    public function deletePlanMaintenance(int $id, string $login = ''): array {
        $plan = $this->fetchOne("SELECT * FROM PlansMaintenance WHERE Id = :id", ['id' => $id]);
        if (!$plan) return [0, 0];
        $sup = 0; $gardes = 0;
        $this->pdo->beginTransaction();
        try {
            foreach ($this->fetchAll("SELECT Id, Statut FROM Interventions WHERE PlanId = :id", ['id' => $id]) as $e) {
                if (in_array((string)$e['Statut'], self::PLAN_PASSAGE_FIGE, true)) {
                    $this->execute("UPDATE Interventions SET PlanId = NULL WHERE Id = :i", ['i' => (int)$e['Id']]);
                    $gardes++;
                } else {
                    $this->deleteIntervention((int)$e['Id'], $login);
                    $sup++;
                }
            }
            // Documents du plan : inatteignables sans lui (même règle que deleteIntervention).
            $this->execute("DELETE FROM Documents WHERE EntiteType = 'PlanMaintenance' AND EntiteId = :id", ['id' => $id]);
            $this->logSuppression('PlansMaintenance', $id, (string)$plan['Numero'], (string)$plan['Titre'], $login);
            $this->execute("DELETE FROM PlansMaintenance WHERE Id = :id", ['id' => $id]);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) $this->pdo->rollBack();
            throw $e;
        }
        return [$sup, $gardes];
    }

    public function getInterventionsArchivees(): array {
        return $this->fetchAll(
            "SELECT i.*, d.Titre AS DemandeTitre, b.Numero AS BienNumero,
                    pm.Numero AS PlanNumero, pm.Titre AS PlanTitre
             FROM Interventions i
             LEFT JOIN DemandesIntervention d ON i.DemandeId=d.Id
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN PlansMaintenance pm ON i.PlanId=pm.Id
             WHERE i.Statut = 'Archivée'
             ORDER BY i.DateArchivage DESC, i.Id DESC"
        );
    }

        // ── IntervStockLignes ──────────────────────────────────────────────────
    public function getLignesIntervention(int $intervId): array {
        return $this->fetchAll(
            "SELECT l.*,s.Reference,s.Designation,s.Categorie FROM IntervStockLignes l
             JOIN Stock s ON l.StockId=s.Id WHERE l.InterventionId=:id ORDER BY l.Id",
            ['id'=>$intervId]
        );
    }
    public function addLigneIntervention(array $l): int {
        $brut = $l['quantite'] ?? 1;
        if (!is_numeric($brut) || (float)$brut != (int)$brut) {
            throw new \InvalidArgumentException('La quantité doit être un entier strictement positif.');
        }
        $qte      = (int)$brut;
        $stockId  = (int)($l['stockId'] ?? 0);
        $intervId = (int)($l['interventionId'] ?? 0);
        if ($qte <= 0) throw new \InvalidArgumentException('La quantité doit être un entier strictement positif.');
        if ($intervId <= 0 || !$this->getInterventionById($intervId)) {
            throw new \RuntimeException('Intervention introuvable.');
        }
        // Décrément d'abord (atomique, conditionnel) ; si la ligne ne peut pas
        // être enregistrée, les pièces sont rendues au stock. Pas de
        // transaction explicite : sous PostgreSQL, la resynchronisation des
        // séquences et l'écriture du journal d'audit — best-effort — pourraient
        // l'invalider et faire échouer l'ajout pour une raison étrangère.
        $this->consommerStock($stockId, $qte);
        try {
            $this->execute(
                "INSERT INTO IntervStockLignes (InterventionId,StockId,Quantite,PrixUnitaire,Description,DateConsommation)
                 VALUES (:intervId,:stockId,:qte,:prix,:desc,:date)",
                ['intervId'=>$intervId,'stockId'=>$stockId,
                 'qte'=>$qte,'prix'=>(float)($l['prixUnitaire']??0),
                 'desc'=>$l['description']??'','date'=>date('Y-m-d')]
            );
        } catch (\Throwable $e) {
            $this->restituerStock($stockId, $qte);
            throw $e;
        }
        $id = $this->lastId();
        // Recalculer MontantPieces sur l'intervention
        $this->recalcMontantPieces($intervId);
        return $id;
    }
    public function deleteLigneIntervention(int $id): void {
        $l = $this->fetchOne("SELECT * FROM IntervStockLignes WHERE Id=:id", ['id'=>$id]);
        if ($l) {
            $this->restituerStock((int)$l['StockId'], (int)$l['Quantite']);
            $this->execute("DELETE FROM IntervStockLignes WHERE Id=:id", ['id'=>$id]);
            $this->recalcMontantPieces((int)$l['InterventionId']);
        }
    }
    public function recalcMontantPieces(int $intervId): void {
        $stmt = $this->pdo->prepare("SELECT COALESCE(SUM(Quantite*PrixUnitaire),0) FROM IntervStockLignes WHERE InterventionId=:id");
        $stmt->execute([':id' => $intervId]);
        $total = $stmt->fetchColumn();
        $this->execute("UPDATE Interventions SET MontantPieces=:v WHERE Id=:id", ['v'=>(float)$total,'id'=>$intervId]);
    }

    // ── IntervDevisLignes ────────────────────────────────────────────────────
    public function getDevisIntervention(int $intervId): array {
        return $this->fetchAll(
            "SELECT * FROM IntervDevisLignes WHERE InterventionId=:id ORDER BY Id",
            ['id'=>$intervId]
        );
    }
    public function addDevisIntervention(int $intervId, array $d): int {
        $this->execute(
            "INSERT INTO IntervDevisLignes (InterventionId,NumeroDevis,MontantHT,MontantTTC,Accepte,Raison,DateReception)
             VALUES (:intervId,:numero,:ht,:ttc,:accepte,:raison,:reception)",
            ['intervId'=>$intervId,'numero'=>$d['numeroDevis']??'','ht'=>(float)($d['montantHT']??0),
             'ttc'=>(float)($d['montantTTC']??0),'accepte'=>$d['accepte']??'','raison'=>$d['raison']??'',
             'reception'=>($d['dateReception']??'')!==''?$d['dateReception']:null]
        );
        return $this->lastId();
    }
    public function updateDevisIntervention(int $id, array $d): void {
        $this->execute(
            "UPDATE IntervDevisLignes SET NumeroDevis=:numero,MontantHT=:ht,MontantTTC=:ttc,Accepte=:accepte,Raison=:raison,DateReception=:reception WHERE Id=:id",
            ['id'=>$id,'numero'=>$d['numeroDevis']??'','ht'=>(float)($d['montantHT']??0),
             'ttc'=>(float)($d['montantTTC']??0),'accepte'=>$d['accepte']??'','raison'=>$d['raison']??'',
             'reception'=>($d['dateReception']??'')!==''?$d['dateReception']:null]
        );
    }
    public function deleteDevisIntervention(int $id): void {
        $this->execute("DELETE FROM IntervDevisLignes WHERE Id=:id", ['id'=>$id]);
    }

    // ── Factures (regroupement d'interventions) ──────────────────────────────────
    // Modèle : une Facture (en-tête : CBDC/CHMA, n° EJ, date EJ, montant) peut
    // regrouper plusieurs interventions via la table de liaison
    // FactureInterventions. MontantLigne y porte la ventilation (« détail ») du
    // montant de la facture sur chaque intervention.

    /** Numéro de facture auto-suggéré (l'utilisateur peut le remplacer par le n° fournisseur). */
    public function generateFactureNumero(): string {
        // Séquence continue (tous mois confondus), comme avant — mais calculée
        // sur le plus grand numéro attribué et plus seulement sur COUNT(*), qui
        // redonnait un numéro existant après toute suppression de facture.
        $count = (int)$this->pdo->query("SELECT COUNT(*) FROM Factures")->fetchColumn();
        return $this->numeroSuivant('Factures', 'FAC-' . date('Ym') . '-', 'FAC-', $count);
    }

    /** Liste des factures + nb d'interventions rattachées et total ventilé. */
    public function getAllFactures(): array {
        return $this->fetchAll(
            "SELECT f.*,
                    (SELECT COUNT(*)               FROM FactureInterventions fi WHERE fi.FactureId = f.Id) AS NbInterventions,
                    (SELECT COALESCE(SUM(fi.MontantLigne),0) FROM FactureInterventions fi WHERE fi.FactureId = f.Id) AS TotalVentile
             FROM Factures f
             ORDER BY f.Id DESC"
        );
    }

    public function getFactureById(int $id): ?array {
        return $this->fetchOne("SELECT * FROM Factures WHERE Id = :id", ['id' => $id]);
    }

    public function addFacture(array $f, string $login=''): int {
        if (empty($f['numero'])) { $f['numero'] = $this->generateFactureNumero(); }
        $now = date('Y-m-d H:i:s');
        $this->execute(
            "INSERT INTO Factures (Numero,TypeBudget,NumeroEJ,DateEJ,MontantHT,MontantTTC,Fournisseur,DateFacture,Commentaire,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
             VALUES (:numero,:typeBudget,:numeroEJ,:dateEJ,:ht,:ttc,:fournisseur,:dateFacture,:commentaire,:createdAt,:createdBy,:updatedAt,:updatedBy)",
            [
                'numero'      => $f['numero'],
                'typeBudget'  => $f['typeBudget']  ?? '',
                'numeroEJ'    => $f['numeroEJ']    ?? '',
                'dateEJ'      => ($f['dateEJ']      ?? '') !== '' ? $f['dateEJ']      : null,
                'ht'          => (float)($f['montantHT']  ?? 0),
                'ttc'         => (float)($f['montantTTC'] ?? 0),
                'fournisseur' => $f['fournisseur'] ?? '',
                'dateFacture' => ($f['dateFacture'] ?? '') !== '' ? $f['dateFacture'] : null,
                'commentaire' => $f['commentaire'] ?? '',
                'createdAt'   => $now, 'createdBy' => $login,
                'updatedAt'   => $now, 'updatedBy' => $login,
            ]
        );
        $newId = $this->lastId();
        $this->dedoublonnerNumero('Factures', $newId, (string)$f['numero'], '/^FAC-\d{6}-\d+$/',
            fn() => $this->generateFactureNumero());
        return $newId;
    }

    public function updateFacture(int $id, array $f, string $login=''): void {
        $this->execute(
            "UPDATE Factures SET Numero=:numero,TypeBudget=:typeBudget,NumeroEJ=:numeroEJ,DateEJ=:dateEJ,MontantHT=:ht,MontantTTC=:ttc,Fournisseur=:fournisseur,DateFacture=:dateFacture,Commentaire=:commentaire,UpdatedAt=:updatedAt,UpdatedBy=:updatedBy WHERE Id=:id",
            [
                'id'          => $id,
                'numero'      => $f['numero']      ?? '',
                'typeBudget'  => $f['typeBudget']  ?? '',
                'numeroEJ'    => $f['numeroEJ']    ?? '',
                'dateEJ'      => ($f['dateEJ']      ?? '') !== '' ? $f['dateEJ']      : null,
                'ht'          => (float)($f['montantHT']  ?? 0),
                'ttc'         => (float)($f['montantTTC'] ?? 0),
                'fournisseur' => $f['fournisseur'] ?? '',
                'dateFacture' => ($f['dateFacture'] ?? '') !== '' ? $f['dateFacture'] : null,
                'commentaire' => $f['commentaire'] ?? '',
                'updatedAt'   => date('Y-m-d H:i:s'), 'updatedBy' => $login,
            ]
        );
    }

    /** Supprime une facture ET ses liaisons (les interventions ne sont pas touchées). */
    public function deleteFacture(int $id, string $login=''): void {
        $f = $this->getFactureById($id);
        if ($f) {
            $this->execute("DELETE FROM FactureInterventions WHERE FactureId = :id", ['id' => $id]);
            // PDF conservé lors d'un import Chorus Pro (sinon orphelin).
            $this->execute("DELETE FROM Documents WHERE EntiteType = 'Facture' AND EntiteId = :id", ['id' => $id]);
            $this->logSuppression('Factures', $id, $f['Numero'] ?? '', $f['Commentaire'] ?? '', $login);
            $this->execute("DELETE FROM Factures WHERE Id = :id", ['id' => $id]);
        }
    }

    /**
     * Remplit le suivi administratif d'une intervention depuis une facture
     * Chorus Pro, sans écraser une saisie : seuls les champs vides sont posés,
     * et leur origine est notée. Renvoie la liste des champs remplis.
     */
    public function suiviAdminDepuisChorus(int $intervId, string $typeBudget, ?float $montantHT, string $ref, string $login): array {
        $r = $this->fetchOne("SELECT TypeBudget, MontantHT, OrigineSuiviAdmin FROM Interventions WHERE Id = :id", ['id' => $intervId]);
        if (!$r) return [];
        $orig = json_decode((string)($r['OrigineSuiviAdmin'] ?? ''), true) ?: [];
        $set = []; $p = ['id' => $intervId]; $remplis = [];
        $source = ['source' => 'chorus', 'ref' => $ref, 'le' => date('Y-m-d')];
        if (trim((string)($r['TypeBudget'] ?? '')) === '' && $typeBudget !== '') {
            $set[] = 'TypeBudget = :tb'; $p['tb'] = $typeBudget; $orig['TypeBudget'] = $source; $remplis[] = 'TypeBudget';
        }
        if (($r['MontantHT'] === null || $r['MontantHT'] === '' || (float)$r['MontantHT'] == 0.0) && $montantHT !== null && $montantHT != 0.0) {
            $set[] = 'MontantHT = :ht'; $p['ht'] = round($montantHT, 2); $orig['MontantHT'] = $source; $remplis[] = 'MontantHT';
        }
        if (!$set) return [];
        $set[] = 'OrigineSuiviAdmin = :o'; $p['o'] = json_encode($orig, JSON_UNESCAPED_UNICODE);
        $set[] = 'UpdatedAt = :u'; $p['u'] = date('Y-m-d H:i:s');
        $set[] = 'UpdatedBy = :by'; $p['by'] = $login;
        $this->execute('UPDATE Interventions SET ' . implode(', ', $set) . ' WHERE Id = :id', $p);
        return $remplis;
    }

    // ── Service fait ─────────────────────────────────────────────────────────
    // Une intervention est « terminée » pour le service fait quand elle est
    // réalisée, validée ou archivée. Le service fait est constaté DANS LARKA
    // (date, auteur) ; il ne bloque rien et n'est jamais envoyé à Chorus Pro.
    public const STATUTS_TERMINES = ['Réalisée', 'Validée', 'Archivée'];

    /** État du service fait d'une facture : interventions, terminées, constatation. */
    public function etatServiceFait(int $factureId): ?array {
        $f = $this->getFactureById($factureId);
        if (!$f) return null;
        $ph = implode(',', array_map(fn($i) => ':s' . $i, array_keys(self::STATUTS_TERMINES)));
        $p = ['id' => $factureId];
        foreach (self::STATUTS_TERMINES as $i => $st) $p['s' . $i] = $st;
        $interv = $this->fetchAll(
            "SELECT i.Id, i.Numero, i.Statut, i.Description,
                    CASE WHEN i.Statut IN ($ph) THEN 1 ELSE 0 END AS Terminee
             FROM FactureInterventions fi JOIN Interventions i ON i.Id = fi.InterventionId
             WHERE fi.FactureId = :id ORDER BY i.Id", $p);
        $n = count($interv);
        $t = count(array_filter($interv, fn($r) => (int)($r['Terminee'] ?? $r['terminee'] ?? 0) === 1));
        $date = (string)($f['DateServiceFait'] ?? '');
        return [
            'facture_id'   => $factureId,
            'numero'       => (string)($f['Numero'] ?? ''),
            'etat'         => $date !== '' ? 'constate' : ($n === 0 ? 'sans_intervention' : ($t === $n ? 'pret' : 'en_cours')),
            'date'         => $date !== '' ? $date : null,
            'par'          => (string)($f['ServiceFaitPar'] ?? ''),
            'motif'        => (string)($f['ServiceFaitMotif'] ?? ''),
            'interventions'=> $interv,
            'nb'           => $n,
            'terminees'    => $t,
        ];
    }

    public function constaterServiceFait(int $factureId, string $date, string $login, string $motif): void {
        $this->execute(
            "UPDATE Factures SET DateServiceFait = :d, ServiceFaitPar = :p, ServiceFaitMotif = :m, UpdatedAt = :u, UpdatedBy = :p WHERE Id = :id",
            ['d' => $date, 'p' => $login, 'm' => $motif, 'u' => date('Y-m-d H:i:s'), 'id' => $factureId]
        );
    }

    public function annulerServiceFait(int $factureId, string $login): void {
        $this->execute(
            "UPDATE Factures SET DateServiceFait = NULL, ServiceFaitPar = '', ServiceFaitMotif = '', UpdatedAt = :u, UpdatedBy = :p WHERE Id = :id",
            ['u' => date('Y-m-d H:i:s'), 'p' => $login, 'id' => $factureId]
        );
    }

    /** Factures rattachées à une intervention (avec la part ventilée de la ligne). */
    public function getFacturesIntervention(int $intervId): array {
        $autresConcat = $this->sqlGroupConcat('i2.Numero');
        return $this->fetchAll(
            "SELECT fi.Id AS LiaisonId, fi.MontantLigne, fi.Libelle, f.*,
                    (SELECT COUNT(*) FROM FactureInterventions fx WHERE fx.FactureId = f.Id) AS NbInterv,
                    (SELECT COUNT(*) FROM FactureInterventions fy JOIN Interventions iy ON iy.Id = fy.InterventionId
                      WHERE fy.FactureId = f.Id AND iy.Statut IN ('Réalisée','Validée','Archivée')) AS NbTerminees,
                    (SELECT $autresConcat FROM FactureInterventions fi3 JOIN Interventions i2 ON i2.Id = fi3.InterventionId WHERE fi3.FactureId = f.Id AND fi3.InterventionId <> fi.InterventionId) AS AutresInterventions
             FROM FactureInterventions fi
             JOIN Factures f ON f.Id = fi.FactureId
             WHERE fi.InterventionId = :id
             ORDER BY fi.Id",
            ['id' => $intervId]
        );
    }

    /** Interventions rattachées à une facture (pour le détail / regroupement). */
    public function getInterventionsForFacture(int $factureId): array {
        return $this->fetchAll(
            "SELECT fi.Id AS LiaisonId, fi.MontantLigne, fi.Libelle,
                    i.Id, i.Numero, i.Description, i.Statut, i.DateRealisation
             FROM FactureInterventions fi
             JOIN Interventions i ON i.Id = fi.InterventionId
             WHERE fi.FactureId = :id
             ORDER BY i.Id",
            ['id' => $factureId]
        );
    }

    /**
     * Rattache une intervention à une facture.
     *   - $d['factureId'] fourni → liaison à une facture existante.
     *   - sinon → création d'une nouvelle facture à partir des champs de $d,
     *     puis liaison.
     * Si la liaison existe déjà (même facture/intervention), on met simplement
     * à jour le montant ventilé. Retourne l'Id de la ligne de liaison.
     */
    public function attachFactureToIntervention(int $intervId, array $d): int {
        if ($intervId <= 0) { throw new \RuntimeException('Intervention invalide.'); }

        $factureId = (int)($d['factureId'] ?? 0);
        if ($factureId <= 0) {
            // Création d'une nouvelle facture à la volée.
            $factureId = $this->addFacture($d, (string)($d['__login'] ?? ''));
        } else {
            // Garde-fou : la facture doit exister.
            if (!$this->getFactureById($factureId)) {
                throw new \RuntimeException('Facture introuvable.');
            }
        }

        $montantLigne = (float)($d['montantLigne'] ?? 0);
        $libelle      = (string)($d['libelle'] ?? '');

        // Dé-duplication : une intervention ne figure qu'une fois par facture.
        $existant = $this->fetchOne(
            "SELECT Id FROM FactureInterventions WHERE FactureId = :f AND InterventionId = :i",
            ['f' => $factureId, 'i' => $intervId]
        );
        if ($existant) {
            $this->execute(
                "UPDATE FactureInterventions SET MontantLigne = :m, Libelle = :l WHERE Id = :id",
                ['m' => $montantLigne, 'l' => $libelle, 'id' => (int)$existant['Id']]
            );
            return (int)$existant['Id'];
        }

        $this->execute(
            "INSERT INTO FactureInterventions (FactureId,InterventionId,MontantLigne,Libelle)
             VALUES (:f,:i,:m,:l)",
            ['f' => $factureId, 'i' => $intervId, 'm' => $montantLigne, 'l' => $libelle]
        );
        return $this->lastId();
    }

    /** Met à jour une ligne de liaison (part ventilée + libellé). */
    public function updateFactureLigne(int $ligneId, array $d): void {
        $this->execute(
            "UPDATE FactureInterventions SET MontantLigne = :m, Libelle = :l WHERE Id = :id",
            ['m' => (float)($d['montantLigne'] ?? 0), 'l' => (string)($d['libelle'] ?? ''), 'id' => $ligneId]
        );
    }

    /** Détache une intervention d'une facture (la facture survit). */
    public function detachFactureLigne(int $ligneId): void {
        $this->execute("DELETE FROM FactureInterventions WHERE Id = :id", ['id' => $ligneId]);
    }

    // ── Documents ───────────────────────────────────────────────────────────────
    public function getDocuments(string $type, int $id): array {
        return $this->fetchAll(
            "SELECT Id,EntiteType,EntiteId,NomFichier,TypeMime,Categorie,Taille,DateAjout,AjoutePar,"
            . "SharePointUrl AS \"SharePointUrl\","
            . "SharePointDriveItemId AS \"SharePointDriveItemId\","
            . "SharePointDriveId AS \"SharePointDriveId\","
            . "SharePointSiteId AS \"SharePointSiteId\","
            . "SharePointLastSync AS \"SharePointLastSync\","
            . "CopieLocaleMime AS \"CopieLocaleMime\","
            . "CopieLocaleDate AS \"CopieLocaleDate\","
            . "CopieLocalePar AS \"CopieLocalePar\" "
            . "FROM Documents WHERE EntiteType=:t AND EntiteId=:id ORDER BY DateAjout DESC",
            ['t'=>$type,'id'=>$id]
        );
    }
    public function addDocument(string $type, int $entiteId, string $nom, string $mime, string $categorie, int $taille, string $donnees, string $login): int {
        $this->execute(
            "INSERT INTO Documents (EntiteType,EntiteId,NomFichier,TypeMime,Categorie,Taille,Donnees,DateAjout,AjoutePar) VALUES (:t,:eid,:nom,:mime,:cat,:taille,:data,:date,:login)",
            ['t'=>$type,'eid'=>$entiteId,'nom'=>$nom,'mime'=>$mime,'cat'=>$categorie,'taille'=>$taille,'data'=>$donnees,'date'=>date('Y-m-d H:i:s'),'login'=>$login]
        );
        return $this->lastId();
    }
    /**
     * Met à jour l'instantané local des métadonnées d'un lien SharePoint.
     *
     * Appelé après un appel Graph réussi. On ne stocke QUE des métadonnées
     * (nom, type, taille) — jamais le contenu du fichier, qui reste sur
     * SharePoint. C'est ce qui permet d'afficher une fiche exploitable quand
     * SharePoint est injoignable, sans dupliquer les documents dans la base.
     */
    public function touchSharePointSync(int $id, string $nom = '', string $mime = '', ?int $taille = null): void {
        $sets   = ['SharePointLastSync = :sync'];
        $params = ['sync' => date('Y-m-d H:i:s'), 'id' => $id];
        if ($nom    !== '')   { $sets[] = 'NomFichier = :nom';   $params['nom']    = $nom; }
        if ($mime   !== '')   { $sets[] = 'TypeMime = :mime';    $params['mime']   = $mime; }
        if ($taille !== null) { $sets[] = 'Taille = :taille';    $params['taille'] = $taille; }
        $this->execute("UPDATE Documents SET " . implode(', ', $sets) . " WHERE Id = :id", $params);
    }

    public function addSharePointLink(string $type, int $entiteId, string $nom, string $mime, string $categorie, string $url, string $driveItemId, string $driveId, string $siteId, int $taille, string $login): int {
        $this->execute(
            "INSERT INTO Documents (EntiteType,EntiteId,NomFichier,TypeMime,Categorie,Taille,Donnees,DateAjout,AjoutePar,SharePointUrl,SharePointDriveItemId,SharePointDriveId,SharePointSiteId,SharePointLastSync) VALUES (:t,:eid,:nom,:mime,:cat,:taille,'',:date,:login,:spUrl,:spItem,:spDrive,:spSite,:date)",
            ['t'=>$type,'eid'=>$entiteId,'nom'=>$nom,'mime'=>$mime,'cat'=>$categorie,'taille'=>$taille,'date'=>date('Y-m-d H:i:s'),'login'=>$login,'spUrl'=>$url,'spItem'=>$driveItemId,'spDrive'=>$driveId,'spSite'=>$siteId]
        );
        return $this->lastId();
    }

    /** Lecture des champs SharePoint d'un document (pour résolution par identifiant stable). */
    public function getSharePointDoc(int $id): ?array {
        return $this->fetchOne(
            "SELECT Id,NomFichier,"
            . "SharePointUrl AS \"SharePointUrl\","
            . "SharePointDriveItemId AS \"SharePointDriveItemId\","
            . "SharePointDriveId AS \"SharePointDriveId\","
            . "SharePointSiteId AS \"SharePointSiteId\","
            . "SharePointLastSync AS \"SharePointLastSync\","
            . "CopieLocaleMime AS \"CopieLocaleMime\","
            . "CopieLocaleDate AS \"CopieLocaleDate\" "
            . "FROM Documents WHERE Id=:id",
            ['id'=>$id]
        );
    }

    /** Auto-réparation : met à jour l'URL et le nom mis en cache d'un lien SharePoint. */
    public function updateSharePointCache(int $id, string $url, string $nom): void {
        $this->execute("UPDATE Documents SET SharePointUrl=:url, NomFichier=:nom WHERE Id=:id", ['url'=>$url,'nom'=>$nom,'id'=>$id]);
    }
    public function deleteDocument(int $id): void {
        $this->execute("DELETE FROM Documents WHERE Id=:id", ['id'=>$id]);
    }
    public function getDocumentData(int $id): ?array {
        return $this->fetchOne(
            "SELECT NomFichier,TypeMime,Donnees,"
            . "SharePointUrl AS \"SharePointUrl\","
            . "CopieLocaleMime AS \"CopieLocaleMime\" "
            . "FROM Documents WHERE Id=:id", ['id'=>$id]);
    }

    /**
     * Copie locale d'un document SharePoint : le contenu est rangé dans
     * Donnees, comme un document déposé, pour que les comptes sans connexion
     * Microsoft (comptes locaux) puissent le consulter. Le lien SharePoint
     * est conservé : la copie est un instantané, à rafraîchir au besoin.
     * Sans effet sur un document qui n'est pas un lien SharePoint.
     */
    public function setCopieLocaleSharePoint(int $id, string $donneesB64, string $mime, string $login): void {
        $this->execute(
            "UPDATE Documents SET Donnees=:data, CopieLocaleMime=:mime, CopieLocaleDate=:date, CopieLocalePar=:login "
            . "WHERE Id=:id AND COALESCE(SharePointUrl,'') <> ''",
            ['data'=>$donneesB64, 'mime'=>$mime, 'date'=>date('Y-m-d H:i:s'), 'login'=>$login, 'id'=>$id]
        );
    }

    /** Retire la copie locale d'un document SharePoint (le lien reste). */
    public function retirerCopieLocaleSharePoint(int $id): void {
        $this->execute(
            "UPDATE Documents SET Donnees='', CopieLocaleMime=NULL, CopieLocaleDate=NULL, CopieLocalePar=NULL "
            . "WHERE Id=:id AND COALESCE(SharePointUrl,'') <> ''",
            ['id'=>$id]
        );
    }
    public function countDocuments(string $type, int $id, string $categorie): int {
        $stmt = $this->pdo->prepare("SELECT COUNT(*) FROM Documents WHERE EntiteType=:t AND EntiteId=:id AND Categorie=:cat");
        $stmt->execute([':t'=>$type,':id'=>$id,':cat'=>$categorie]);
        return (int)$stmt->fetchColumn();
    }

    // ── Stats enrichies ─────────────────────────────────────────────────────────
    public function getStatsAvanceesCompletes(array $filtres = []): array {
        $dateDebut = $filtres['dateDebut'] ?? null;
        $dateFin   = $filtres['dateFin']   ?? null;
        // FIX : ces 2 filtres étaient proposés dans l'UI mais jamais appliqués
        // (la route ne les transmettait pas et la requête ne les utilisait pas).
        $typeInterv   = $filtres['typeInterv']   ?? null;
        $statutInterv = $filtres['statutInterv'] ?? null;
        $where     = '';
        $params    = [];
        if ($dateDebut)    { $where .= " AND DateRealisation >= :dd"; $params['dd'] = $dateDebut; }
        if ($dateFin)      { $where .= " AND DateRealisation <= :df"; $params['df'] = $dateFin; }
        if ($typeInterv)   { $where .= " AND Type = :ti";            $params['ti'] = $typeInterv; }
        if ($statutInterv) { $where .= " AND Statut = :si";          $params['si'] = $statutInterv; }

        return [
            'biensParFamille'      => $this->fetchAll("SELECT Famille,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu')) GROUP BY Famille ORDER BY Total DESC"),
            'biensParBatiment'     => $this->fetchAll("SELECT Batiment,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND Batiment!='' AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu')) GROUP BY Batiment ORDER BY Total DESC"),
            'biensParStatut'       => $this->fetchAll("SELECT Statut,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu')) GROUP BY Statut ORDER BY Statut"),
            'equipsParFamille'     => $this->fetchAll("SELECT Famille,COUNT(*) as Total FROM Equipements WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu')) GROUP BY Famille ORDER BY Total DESC"),
            'equipsParStatut'      => $this->fetchAll("SELECT Statut,COUNT(*) as Total FROM Equipements WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu')) GROUP BY Statut ORDER BY Statut"),
            'intervParStatut'      => $this->fetchAll("SELECT Statut,COUNT(*) as Total FROM Interventions WHERE 1=1$where GROUP BY Statut ORDER BY Statut", $params),
            'intervParType'        => $this->fetchAll("SELECT Type,COUNT(*) as Total FROM Interventions WHERE 1=1$where GROUP BY Type ORDER BY Type", $params),
            'intervParMois'        => $this->fetchAll("SELECT " . $this->sqlYearMonth('DateRealisation') . " as Mois,COUNT(*) as Total,SUM(MontantPieces+MontantMainOeuvre+Montant+MontantHT) as Cout FROM Interventions WHERE DateRealisation IS NOT NULL$where GROUP BY Mois ORDER BY Mois DESC LIMIT 12", $params),
            'coutParSociete'       => $this->fetchAll("SELECT SocieteManuelle as Societe,COUNT(*) as Nb,SUM(Montant+MontantPieces+MontantMainOeuvre+MontantHT) as Total FROM Interventions WHERE SocieteManuelle!=''$where GROUP BY SocieteManuelle ORDER BY Total DESC LIMIT 10", $params),
            'stockValeurParCat'    => $this->fetchAll("SELECT Categorie,COUNT(*) as Articles,SUM(Quantite) as QteTotal,SUM(Quantite*PrixUnitaire) as Valeur FROM Stock GROUP BY Categorie ORDER BY Valeur DESC"),
            'stockEnAlerte'        => $this->fetchAll("SELECT COUNT(*) as Total FROM Stock WHERE Quantite<=SeuilAlerte"),
            'contratsParStatut'    => $this->fetchAll("SELECT Statut,COUNT(*) as Total,COALESCE(SUM(MontantAnnuel),0) as MontantTotal FROM Contrats GROUP BY Statut ORDER BY Statut"),
            // ── Factures / EJ (« avenants ») ──────────────────────────────────
            // Montant = TTC si renseigné, sinon repli sur le HT (certaines
            // factures ne sont saisies qu'en HT).
            'facturesParBudget'    => $this->fetchAll("SELECT COALESCE(NULLIF(TypeBudget,''),'Non renseigné') as TypeBudget,COUNT(*) as Nb,COALESCE(SUM(COALESCE(NULLIF(MontantTTC,0),MontantHT,0)),0) as MontantTotal FROM Factures GROUP BY COALESCE(NULLIF(TypeBudget,''),'Non renseigné') ORDER BY MontantTotal DESC"),
            'facturesParFournisseur'=> $this->fetchAll("SELECT COALESCE(NULLIF(Fournisseur,''),'Non renseigné') as Societe,COUNT(*) as Nb,COALESCE(SUM(COALESCE(NULLIF(MontantTTC,0),MontantHT,0)),0) as Total FROM Factures GROUP BY COALESCE(NULLIF(Fournisseur,''),'Non renseigné') ORDER BY Total DESC LIMIT 10"),
            // FIX PG 22007 : on n'utilise PAS sqlYearMonth() ici (qui ferait
            // (DateFacture)::DATE et planterait sur les dates héritées valant ''
            // au lieu de NULL). La date étant stockée en texte 'YYYY-MM-DD', on
            // extrait directement 'YYYY-MM' (aucune conversion = aucune erreur),
            // et on exclut explicitement NULL et chaîne vide.
            'facturesParMois'      => $this->fetchAll("SELECT SUBSTR(DateFacture,1,7) as Mois,COUNT(*) as Nb,COALESCE(SUM(COALESCE(NULLIF(MontantTTC,0),MontantHT,0)),0) as MontantTotal FROM Factures WHERE DateFacture IS NOT NULL AND DateFacture <> '' GROUP BY SUBSTR(DateFacture,1,7) ORDER BY Mois DESC LIMIT 12"),
            'coutStockParInterv'   => $this->fetchAll("SELECT i.Numero,SUM(l.Quantite*l.PrixUnitaire) as CoutPieces FROM IntervStockLignes l JOIN Interventions i ON l.InterventionId=i.Id GROUP BY i.Id ORDER BY CoutPieces DESC LIMIT 10"),
            'demandesParStatut'    => $this->fetchAll("SELECT Statut,COUNT(*) as Total FROM DemandesIntervention GROUP BY Statut ORDER BY Statut"),
            'demandesParUrgence'   => $this->fetchAll("SELECT Urgence,COUNT(*) as Total FROM DemandesIntervention GROUP BY Urgence ORDER BY Urgence"),
            'utilisateursParRole'  => $this->fetchAll("SELECT Role,COUNT(*) as Total FROM Utilisateurs WHERE Actif=1 GROUP BY Role ORDER BY Role"),
        ];
    }

    public function getDashboardStats(): array {
        return [
            'totalBiens'          => (int)$this->pdo->query("SELECT COUNT(*) FROM Biens WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu'))")->fetchColumn(),
            'totalEquipements'    => (int)$this->pdo->query("SELECT COUNT(*) FROM Equipements WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu'))")->fetchColumn(),
            'interventionsActives'=> (int)$this->pdo->query("SELECT COUNT(*) FROM Interventions WHERE Statut IN ('Planifiée','En cours')")->fetchColumn(),
            // Détail du chiffre « Interventions actives » : seul, il mêlait le travail en
            // cours et les passages planifiés jusqu'à l'an prochain (plans, historique
            // importé) — 165 « actives » pour 20 réellement en cours. Date en texte ISO :
            // la comparaison lexicographique avec la date du jour suffit sur les trois moteurs.
            'interventionsEnCours'   => (int)$this->pdo->query("SELECT COUNT(*) FROM Interventions WHERE Statut = 'En cours'")->fetchColumn(),
            'interventionsPlanifiees'=> (int)$this->pdo->query("SELECT COUNT(*) FROM Interventions WHERE Statut = 'Planifiée'")->fetchColumn(),
            'interventionsEnRetard'  => (int)($this->fetchOne("SELECT COUNT(*) AS n FROM Interventions WHERE Statut = 'Planifiée' AND DateIntervention IS NOT NULL AND DateIntervention <> '' AND SUBSTR(DateIntervention,1,10) < :j", ['j' => date('Y-m-d')])['n'] ?? 0),
            'stockEnAlerte'       => (int)$this->pdo->query("SELECT COUNT(*) FROM Stock WHERE Quantite <= SeuilAlerte")->fetchColumn(),
            // La liste de valeurs livrée écrit « Expire » (sans accent) : le compteur
            // cherchait « Expiré » et restait à 0. Les deux graphies sont comptées.
            'contratsExpires'     => (int)$this->pdo->query("SELECT COUNT(*) FROM Contrats WHERE Statut IN ('Expire','Expiré')")->fetchColumn(),
            'montantInterventions'=> (float)$this->pdo->query("SELECT COALESCE(SUM(Montant+MontantPieces+MontantMainOeuvre+MontantHT),0) FROM Interventions")->fetchColumn(),
            'demandesNouveaux'    => $this->countDemandesNouveaux(),
        ];
    }

    /**
     * Compte les interventions par mois sur les $months derniers mois (mois courant inclus).
     *
     * La date de référence d'une intervention est, par ordre de préférence :
     *   DateRealisation (réalisée) → DateIntervention (planifiée) → CreatedAt (création).
     *
     * Le regroupement est effectué en PHP pour rester portable entre SQLite / MySQL /
     * PostgreSQL, sans dépendre des fonctions de date propres à chaque moteur
     * (strftime vs DATE_FORMAT vs to_char). Les dates étant stockées au format ISO
     * (« YYYY-MM-DD[ HH:MM:SS] »), le pré-filtre WHERE peut se faire par simple
     * comparaison lexicographique sur la borne basse.
     *
     * @param  int   $months Nombre de mois affichés (borné entre 1 et 24).
     * @return array Liste ORDONNÉE du plus ancien au plus récent :
     *               [ ['mois'=>'YYYY-MM','annee'=>2026,'label'=>'Fév','count'=>3], … ]
     */
    public function getInterventionsParMois(int $months = 6, ?string $debut = null, ?string $fin = null, ?string $type = null): array {
        // Abréviations françaises usuelles (« Jun », « Jul » se lisaient en anglais).
        $labelsFr = ['01'=>'Janv','02'=>'Févr','03'=>'Mars','04'=>'Avr','05'=>'Mai','06'=>'Juin',
                     '07'=>'Juil','08'=>'Août','09'=>'Sept','10'=>'Oct','11'=>'Nov','12'=>'Déc'];

        // Convertit 'YYYY-MM' (ou 'YYYY-MM-DD') en 1er jour du mois ; null si invalide.
        $mkMonth = static function (?string $s): ?\DateTimeImmutable {
            if (!$s || !preg_match('/^(\d{4})-(\d{2})/', $s, $m)) return null;
            $d = \DateTimeImmutable::createFromFormat('Y-m-d', $m[1] . '-' . $m[2] . '-01');
            return $d ? $d->setTime(0, 0, 0) : null;
        };

        $startD = $mkMonth($debut);
        $endD   = $mkMonth($fin);

        if ($startD && $endD) {
            // Période personnalisée « de … à … » ; on tolère l'inversion des bornes.
            if ($startD > $endD) { $t = $startD; $startD = $endD; $endD = $t; }
        } else {
            // Preset : N derniers mois (mois courant inclus).
            $months = max(1, min(60, $months));
            $endD   = (new \DateTimeImmutable('first day of this month'))->setTime(0, 0, 0);
            $startD = $endD->modify('-' . ($months - 1) . ' months');
        }

        // Buckets pré-remplis à 0, du plus ancien au plus récent (borne de sécurité : 120 mois).
        $buckets = [];
        $cursor  = $startD;
        $guard   = 0;
        while ($cursor <= $endD && $guard < 120) {
            $buckets[$cursor->format('Y-m')] = 0;
            $cursor = $cursor->modify('+1 month');
            $guard++;
        }
        if (empty($buckets)) $buckets[$startD->format('Y-m')] = 0;

        $cut = $startD->format('Y-m-d'); // borne basse pour la comparaison ISO

        // On ne tire que les lignes potentiellement dans la fenêtre : au moins une des
        // trois colonnes de date >= borne basse (la borne haute est appliquée au bucketing).
        $rows = $this->fetchAll(
            "SELECT DateRealisation, DateIntervention, CreatedAt
             FROM Interventions
             WHERE (COALESCE(DateRealisation,'') >= :c1
                OR COALESCE(DateIntervention,'') >= :c2
                OR COALESCE(CreatedAt,'')        >= :c3)"
             // Un seul type (tableau de bord : « curatives », « contrôles réglementaires »…).
             . ($type !== null && $type !== '' ? " AND Type = :t" : ''),
            ['c1' => $cut, 'c2' => $cut, 'c3' => $cut] + ($type !== null && $type !== '' ? ['t' => mb_substr($type, 0, 60)] : [])
        );

        foreach ($rows as $r) {
            $date = $r['DateRealisation'] ?: ($r['DateIntervention'] ?: ($r['CreatedAt'] ?? ''));
            if (!$date) continue;
            $key = substr((string)$date, 0, 7); // YYYY-MM
            if (isset($buckets[$key])) $buckets[$key]++;
        }

        $out = [];
        foreach ($buckets as $key => $count) {
            $mm    = substr($key, 5, 2);
            $out[] = [
                'mois'  => $key,
                'annee' => (int)substr($key, 0, 4),
                'label' => $labelsFr[$mm] ?? $mm,
                'count' => $count,
            ];
        }
        return $out;
    }

    // ══ HISTORIQUE ══
    private function logSuppression(string $table, int $id, string $numero, string $desc, string $login): void {
        $this->execute("INSERT INTO HistoriqueSuppression (TableSource,IdOriginal,Numero,Description,DateSuppression,SupprimeParLogin) VALUES (:table,:id,:numero,:desc,:date,:login)",
            ['table'=>$table,'id'=>$id,'numero'=>$numero,'desc'=>$desc,'date'=>date('Y-m-d H:i:s'),'login'=>$login]);
    }
    public function getAllHistorique(): array { return $this->fetchAll("SELECT * FROM HistoriqueSuppression ORDER BY DateSuppression DESC"); }

    // ══ STATS AVANCÉES ══
    public function getStatsAvancees(): array {
        return [
            'biensParFamille'    => $this->fetchAll("SELECT Famille,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu')) GROUP BY Famille ORDER BY Famille"),
            'equipsParFamille'   => $this->fetchAll("SELECT Famille,COUNT(*) as Total FROM Equipements WHERE DateSuppression IS NULL AND (Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu')) GROUP BY Famille ORDER BY Famille"),
            'intervParStatut'    => $this->fetchAll("SELECT Statut,COUNT(*) as Total FROM Interventions GROUP BY Statut ORDER BY Statut"),
            'coutParSociete'     => $this->fetchAll("SELECT SocieteManuelle,SUM(Montant+MontantPieces+MontantMainOeuvre+MontantHT) as Total FROM Interventions WHERE SocieteManuelle!='' GROUP BY SocieteManuelle ORDER BY Total DESC LIMIT 10"),
            'stockValeur'        => $this->fetchAll("SELECT Categorie,SUM(Quantite*PrixUnitaire) as ValeurTotale FROM Stock GROUP BY Categorie ORDER BY Categorie"),
            'contratsParStatut'  => $this->fetchAll("SELECT Statut,COUNT(*) as Total,SUM(MontantAnnuel) as MontantTotal FROM Contrats GROUP BY Statut ORDER BY Statut"),
            'utilisateursParRole'=> $this->fetchAll("SELECT Role,COUNT(*) as Total FROM Utilisateurs WHERE Actif=1 GROUP BY Role ORDER BY Role"),
            'demandesParStatut'  => $this->fetchAll("SELECT Statut,COUNT(*) as Total FROM DemandesIntervention GROUP BY Statut ORDER BY Statut"),
        ];
    }
    // ── Énergie ──────────────────────────────────────────────────────────────────
private bool $_energieInitDone = false;
private function initEnergieTable(): void {
    if ($this->_energieInitDone) return;
    $this->_energieInitDone = true;
    $isPg    = $this->isPg();
    $isMysql = $this->isMysql();
    $AI      = $isPg ? 'SERIAL PRIMARY KEY' : ($isMysql ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');

    $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS CompteurEnergie (
        Id $AI,
        Nom TEXT NOT NULL, Type TEXT NOT NULL,
        Unite TEXT, Site TEXT, NumeroCompteur TEXT,
        ContratId INTEGER, DateInstallation TEXT,
        Actif INTEGER DEFAULT 1,
        SousCompteurs TEXT
    )"));
    $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS ReleverEnergie (
        Id $AI,
        CompteurId INTEGER NOT NULL,
        Type TEXT DEFAULT 'Releve',
        Date TEXT NOT NULL,
        IndexDebut REAL, IndexFin REAL,
        Consommation REAL, Montant REAL,
        Fournisseur TEXT, NumeroFacture TEXT,
        PeriodeDebut TEXT, PeriodeFin TEXT,
        Commentaire TEXT, SaisieParLogin TEXT,
        DetailSousCompteurs TEXT,
        DateSaisie TEXT DEFAULT CURRENT_TIMESTAMP
    )"));
    // Colonnes tarification (migration idempotente)
    foreach ([
        ['CompteurEnergie','PrixTTC','REAL'],
        ['CompteurEnergie','PrixHT','REAL'],
        ['CompteurEnergie','PrixHP','REAL'],
        ['CompteurEnergie','PrixHC','REAL'],
        ['CompteurEnergie','Abonnement','REAL'],
        ['CompteurEnergie','AbonnementTTC','REAL'],
        ['CompteurEnergie','PrixUnitaireTTC','REAL'],
        ['CompteurEnergie','TVARate','REAL'],
        ['CompteurEnergie','ChauffageR1','REAL'],
        ['CompteurEnergie','ChauffageR2','REAL'],
        ['CompteurEnergie','RepartitionPresta','TEXT'],
        ['CompteurEnergie','ChauffageTED','TEXT'],
        ['CompteurEnergie','PuissanceSouscrite','REAL'],
        ['CompteurEnergie','SousCompteurs','TEXT'],
        // TVA chauffage saisie sur le compteur : envoyée par le formulaire,
        // jamais enregistrée (le relevé retombait toujours sur 5,5 %).
        ['CompteurEnergie','TVAChauffage','REAL'],
        ['ReleverEnergie','ModeFacture','TEXT'],
        ['ReleverEnergie','DetailHTA','TEXT'],
        ['ReleverEnergie','DetailChauffage','TEXT'],
        ['ReleverEnergie','PlagesAvance','TEXT'],
        ['ReleverEnergie','Carbone','REAL'],
        ['ReleverEnergie','MontantHT','REAL'],
        ['ReleverEnergie','PrixUnitHT','REAL'],
        ['ReleverEnergie','TVAReleve','REAL'],
        ['ReleverEnergie','TVA','REAL'],
    ] as [$t,$c,$d]) {
        try {
            $alterSql = $isPg
                ? "ALTER TABLE $t ADD COLUMN IF NOT EXISTS $c $d"
                : "ALTER TABLE $t ADD COLUMN $c $d";
            $this->pdo->exec($this->ddl($alterSql));
        } catch(\PDOException $e) {}
    }
}

public function getEnergieCompteurs(): array {
    $this->initEnergieTable();
    return $this->fetchAll("SELECT * FROM CompteurEnergie ORDER BY Type, Nom");
}

public function addEnergieCompteur(array $d): int {
    $this->initEnergieTable();
    $s = $this->pdo->prepare("INSERT INTO CompteurEnergie
        (Nom,Type,Unite,Site,NumeroCompteur,ContratId,DateInstallation,Actif,PrixTTC,PrixHT,PrixHP,PrixHC,Abonnement,AbonnementTTC,PrixUnitaireTTC,TVARate,ChauffageR1,ChauffageR2,RepartitionPresta,ChauffageTED,PuissanceSouscrite,SousCompteurs,TVAChauffage)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    $s->execute([$d['nom'],$d['type'],$d['unite']??null,$d['site']??null,
        $d['numeroCompteur']??null,$d['contratId']??null,
        $d['dateInstallation']??null,$d['actif']??1,
        $d['prixTTC']??null,$d['prixHT']??null,$d['prixHP']??null,$d['prixHC']??null,$d['abonnement']??null,
        $d['abonnementTTC']??null,($d['prixUnitaireTTC']??($d['prixTTC']??null)),$d['tvaRate']??null,$d['chauffageR1']??null,$d['chauffageR2']??null,
        $d['repartitionPresta']??null,$d['chauffageTED']??null,$d['puissanceSouscrite']??null,$d['sousCompteurs']??null,
        isset($d['tvaChauffage']) && $d['tvaChauffage'] !== '' ? (float)$d['tvaChauffage'] : null]);
    return $this->lastId();
}
public function updateEnergieCompteur(int $id, array $d): void {
    $s = $this->pdo->prepare("UPDATE CompteurEnergie SET
        Nom=?,Type=?,Unite=?,Site=?,NumeroCompteur=?,ContratId=?,DateInstallation=?,Actif=?,
        PrixTTC=?,PrixHT=?,PrixHP=?,PrixHC=?,Abonnement=?,AbonnementTTC=?,PrixUnitaireTTC=?,TVARate=?,ChauffageR1=?,ChauffageR2=?,RepartitionPresta=?,ChauffageTED=?,PuissanceSouscrite=?,SousCompteurs=?,TVAChauffage=?
        WHERE Id=?");
    $s->execute([$d['nom'],$d['type'],$d['unite']??null,$d['site']??null,
        $d['numeroCompteur']??null,$d['contratId']??null,
        $d['dateInstallation']??null,$d['actif']??1,
        $d['prixTTC']??null,$d['prixHT']??null,$d['prixHP']??null,$d['prixHC']??null,$d['abonnement']??null,
        $d['abonnementTTC']??null,($d['prixUnitaireTTC']??($d['prixTTC']??null)),$d['tvaRate']??null,$d['chauffageR1']??null,$d['chauffageR2']??null,
        $d['repartitionPresta']??null,$d['chauffageTED']??null,$d['puissanceSouscrite']??null,$d['sousCompteurs']??null,
        isset($d['tvaChauffage']) && $d['tvaChauffage'] !== '' ? (float)$d['tvaChauffage'] : null,$id]);
}

public function deleteEnergieCompteur(int $id): void {
    $this->pdo->prepare("DELETE FROM ReleverEnergie WHERE CompteurId=?")->execute([$id]);
    $this->pdo->prepare("DELETE FROM CompteurEnergie WHERE Id=?")->execute([$id]);
}

public function getEnergieReleves(int $compteurId): array {
    $this->initEnergieTable();
    return $this->fetchAll(
        // « Id DESC » : deux saisies du même jour sortaient dans un ordre quelconque, et
        // l'écran prenait pour index précédent l'une ou l'autre selon le moteur de base.
        "SELECT * FROM ReleverEnergie WHERE CompteurId=? ORDER BY Date DESC, Id DESC",
        [$compteurId]
    );
}

public function addEnergieReleve(array $d): int {
    $this->initEnergieTable();
    $s = $this->pdo->prepare("INSERT INTO ReleverEnergie
        (CompteurId,Type,Date,IndexDebut,IndexFin,Consommation,Montant,
         Fournisseur,NumeroFacture,PeriodeDebut,PeriodeFin,Commentaire,SaisieParLogin,ModeFacture,DetailHTA,DetailChauffage,PlagesAvance,Carbone,MontantHT,PrixUnitHT,TVAReleve,TVA,DetailSousCompteurs)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    $s->execute([
        $d['compteurId'],$d['type']??'Releve',$d['date'],
        $d['indexDebut']??null,$d['indexFin']??null,
        $d['consommation']??null,$d['montant']??null,
        $d['fournisseur']??null,$d['numeroFacture']??null,
        $d['periodeDebut']??null,$d['periodeFin']??null,
        $d['commentaire']??null,
        $_SESSION['user']['Login']??null,
        $d['modeFacture']??null,$d['detailHTA']??null,$d['detailChauffage']??null,$d['plagesAvance']??null,
        $d['carbone']??null,$d['montantHT']??null,$d['prixUnitHT']??null,$d['tvaReleve']??null,$d['tva']??null,
        $d['detailSousCompteurs']??null
    ]);
    return $this->lastId();
}

public function updateEnergieReleve(int $id, array $d): void {
    $s = $this->pdo->prepare("UPDATE ReleverEnergie SET
        CompteurId=?,Type=?,Date=?,IndexDebut=?,IndexFin=?,Consommation=?,Montant=?,
        Fournisseur=?,NumeroFacture=?,PeriodeDebut=?,PeriodeFin=?,Commentaire=?,ModeFacture=?,DetailHTA=?,DetailChauffage=?,PlagesAvance=?,Carbone=?,MontantHT=?,PrixUnitHT=?,TVAReleve=?,TVA=?,DetailSousCompteurs=?
        WHERE Id=?");
    $s->execute([$d['compteurId'],$d['type']??'Releve',$d['date'],
        $d['indexDebut']??null,$d['indexFin']??null,
        $d['consommation']??null,$d['montant']??null,
        $d['fournisseur']??null,$d['numeroFacture']??null,
        $d['periodeDebut']??null,$d['periodeFin']??null,
        $d['commentaire']??null,
        $d['modeFacture']??null,$d['detailHTA']??null,$d['detailChauffage']??null,$d['plagesAvance']??null,
        $d['carbone']??null,$d['montantHT']??null,$d['prixUnitHT']??null,$d['tvaReleve']??null,$d['tva']??null,$d['detailSousCompteurs']??null,$id]);
}

public function deleteEnergieReleve(int $id): void {
    $this->pdo->prepare("DELETE FROM ReleverEnergie WHERE Id=?")->execute([$id]);
}

// ── Facteurs Carbone (par année / type d'énergie) ──────────────────────────
private bool $_carboneInitDone = false;
private function initCarboneTable(): void {
    if ($this->_carboneInitDone) return;
    $this->_carboneInitDone = true;
    $isPg = $this->isPg();
    $isMysql = $this->isMysql();
    $AI = $isPg ? 'SERIAL PRIMARY KEY' : ($isMysql ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');

    // ── Table 1 : Facteurs OFFICIELS (ADEME Base Carbone) ──
    $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS FacteurCarboneOfficiel (
        Id $AI,
        Annee INTEGER NOT NULL,
        Type TEXT NOT NULL,
        FacteurCO2 REAL NOT NULL,
        Unite TEXT,
        Source TEXT,
        IdentifiantADEME TEXT,
        NomADEME TEXT,
        Incertitude REAL,
        DateMaj TEXT DEFAULT CURRENT_TIMESTAMP
    )"));
    try { $this->pdo->exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_fco_annee_type ON FacteurCarboneOfficiel(Annee, Type)"); } catch (\PDOException $e) {}

    // ── Table 2 : Facteurs SIMPLIFIÉS (Impact CO2 / Datagir) ──
    $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS FacteurCarboneSimple (
        Id $AI,
        IdReseau TEXT NOT NULL DEFAULT '',
        Annee INTEGER NOT NULL,
        Type TEXT NOT NULL,
        FacteurCO2 REAL NOT NULL,
        Unite TEXT,
        Source TEXT,
        NomADEME TEXT,
        Incertitude REAL,
        DateMaj TEXT DEFAULT CURRENT_TIMESTAMP
    )"));
    try { $this->pdo->exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_fcs_annee_type ON FacteurCarboneSimple(Annee, Type)"); } catch (\PDOException $e) {}

    // ── Nettoyage des doublons éventuels (garder le plus récent) ──
    foreach (['FacteurCarboneOfficiel', 'FacteurCarboneSimple'] as $_t) {
        try {
            $this->pdo->exec("DELETE FROM $_t WHERE Id NOT IN (SELECT MAX(Id) FROM $_t GROUP BY Annee, Type)");
        } catch (\PDOException $e) {}
    }

    // ── Migration : supprimer l'ancienne table FacteurCarbone (données corrompues) ──
    // Les anciennes données mélangées ne sont PAS migrées : l'utilisateur fera un
    // "Sync ADEME" et "Enregistrer simplifiés" pour repartir propre.
    try {
        if (!$isPg && !$isMysql) {
            $cols = $this->pdo->query("PRAGMA table_info(FacteurCarbone)")->fetchAll(\PDO::FETCH_ASSOC);
            if (count($cols) > 0) {
                $this->pdo->exec("DROP TABLE IF EXISTS FacteurCarbone");
            }
        } else {
            try { $this->pdo->exec("DROP TABLE IF EXISTS FacteurCarbone"); } catch (\PDOException $e) {}
        }
    } catch (\PDOException $e) {
        // Table n'existe pas → OK
    }

    // ── Table ReseauChaleur (arrêté DPE) ──
    $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS ReseauChaleur (
        Id $AI,
        IdReseau TEXT NOT NULL,
        Nom TEXT,
        Commune TEXT,
        Gestionnaire TEXT,
        CO2 REAL,
        CO2ACV REAL,
        TauxEnRR REAL,
        DateMaj TEXT DEFAULT CURRENT_TIMESTAMP
    )"));
    try { $this->pdo->exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_reseau_id ON ReseauChaleur(IdReseau)"); } catch (\PDOException $e) {}

    // ── Facteurs mobilité figés par millésime ──
    // Même définition que routes/carbone.php, qui la crée à la première visite
    // de l'écran : ici, elle existe aussi pour une base restaurée ou importée.
    $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS FacteurMobilite (
        Id $AI,
        Annee         INTEGER NOT NULL,
        Transport     TEXT NOT NULL,
        Co2Acv        REAL,
        Co2HorsConstr REAL,
        Co2Combustion REAL,
        Co2Seul       REAL,
        Source        TEXT,
        DateMaj       TEXT
    )"));
    try { $this->pdo->exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_fmob_annee_transport ON FacteurMobilite(Annee, Transport)"); } catch (\PDOException $e) {}
}

// ── Facteurs : accès unifié avec paramètre méthode ──────────────────────────
private function _carboneTable(string $methode): string {
    return $methode === 'simplifiee' ? 'FacteurCarboneSimple' : 'FacteurCarboneOfficiel';
}

public function getFacteursCarbone(string $methode = ''): array {
    $this->initCarboneTable();
    if ($methode === 'officielle') return $this->fetchAll("SELECT *, 'officielle' as Methode FROM FacteurCarboneOfficiel ORDER BY Annee DESC, Type");
    if ($methode === 'simplifiee') return $this->fetchAll("SELECT *, 'simplifiee' as Methode FROM FacteurCarboneSimple ORDER BY Annee DESC, Type");
    // Les deux
    $off = $this->fetchAll("SELECT *, 'officielle' as Methode FROM FacteurCarboneOfficiel ORDER BY Annee DESC, Type");
    $sim = $this->fetchAll("SELECT *, 'simplifiee' as Methode FROM FacteurCarboneSimple ORDER BY Annee DESC, Type");
    return array_merge($off, $sim);
}

public function getFacteurCarbone(string $type, int $annee, string $methode = 'officielle'): ?array {
    $this->initCarboneTable();
    $table = $this->_carboneTable($methode);
    $r = $this->fetchAll("SELECT * FROM $table WHERE Type=? AND Annee=?", [$type, $annee]);
    return $r[0] ?? null;
}

/**
 * Facteur applicable à une année, avec repli explicite.
 *
 * On cherche d'abord le millésime exact, puis en ARRIÈRE (le plus récent
 * antérieur), enfin en AVANT à défaut. Le sens du report est renvoyé dans
 * `_report` pour que l'interface puisse alerter : appliquer un facteur
 * POSTÉRIEUR à un exercice clos n'est pas défendable, alors qu'un facteur
 * antérieur reste conservateur.
 *
 * `_report` vaut 'exact', 'arriere' ou 'avant' ; `_anneeFacteur` porte l'année
 * réellement utilisée.
 */
public function getFacteurCarbonePlusProcheAnnee(string $type, int $annee, string $methode = 'officielle'): ?array {
    $this->initCarboneTable();
    $table = $this->_carboneTable($methode);

    $r = $this->fetchAll("SELECT * FROM $table WHERE Type=? AND Annee=? LIMIT 1", [$type, $annee]);
    if (!empty($r[0])) {
        $r[0]['_report'] = 'exact';
        $r[0]['_anneeFacteur'] = (int)($r[0]['Annee'] ?? $annee);
        return $r[0];
    }

    $r = $this->fetchAll("SELECT * FROM $table WHERE Type=? AND Annee<? ORDER BY Annee DESC LIMIT 1", [$type, $annee]);
    if (!empty($r[0])) {
        $r[0]['_report'] = 'arriere';
        $r[0]['_anneeFacteur'] = (int)($r[0]['Annee'] ?? $annee);
        return $r[0];
    }

    // Dernier recours : le millésime le plus ancien disponible, forcément
    // postérieur à l'année demandée. Mieux vaut une valeur tracée qu'un repli
    // muet sur les constantes du code — mais l'UI doit le signaler fortement.
    $r = $this->fetchAll("SELECT * FROM $table WHERE Type=? AND Annee>? ORDER BY Annee ASC LIMIT 1", [$type, $annee]);
    if (!empty($r[0])) {
        $r[0]['_report'] = 'avant';
        $r[0]['_anneeFacteur'] = (int)($r[0]['Annee'] ?? $annee);
        return $r[0];
    }

    return null;
}

public function upsertFacteurCarbone(array $d): int {
    $this->initCarboneTable();
    $annee   = (int)$d['annee'];
    $type    = $d['type'];
    $methode = $d['methode'] ?? 'officielle';
    $table   = $this->_carboneTable($methode);

    // DELETE + INSERT = aucun risque de conflit d'index
    $this->pdo->prepare("DELETE FROM $table WHERE Annee=? AND Type=?")->execute([$annee, $type]);

    if ($methode === 'simplifiee') {
        $s = $this->pdo->prepare("INSERT INTO FacteurCarboneSimple (Annee,Type,FacteurCO2,Unite,Source,NomADEME,Incertitude) VALUES (?,?,?,?,?,?,?)");
        $s->execute([$annee, $type, $d['facteurCO2'], $d['unite']??null, $d['source']??null, $d['nomADEME']??null, $d['incertitude']??null]);
    } else {
        $s = $this->pdo->prepare("INSERT INTO FacteurCarboneOfficiel (Annee,Type,FacteurCO2,Unite,Source,IdentifiantADEME,NomADEME,Incertitude) VALUES (?,?,?,?,?,?,?,?)");
        $s->execute([$annee, $type, $d['facteurCO2'], $d['unite']??null, $d['source']??null, $d['identifiantADEME']??null, $d['nomADEME']??null, $d['incertitude']??null]);
    }
    return $this->lastId();
}

public function deleteFacteurCarbone(int $id, string $methode = 'officielle'): void {
    $this->initCarboneTable();
    $table = $this->_carboneTable($methode);
    $this->pdo->prepare("DELETE FROM $table WHERE Id=?")->execute([$id]);
}


// ── Réseaux de chaleur (arrêté DPE) ─────────────────────────────────────────
public function rechercherReseaux(string $query): array {
    $this->initCarboneTable();
    $q = '%' . $query . '%';
    return $this->fetchAll(
        "SELECT * FROM ReseauChaleur WHERE Nom LIKE ? OR Commune LIKE ? OR IdReseau LIKE ? OR Gestionnaire LIKE ? ORDER BY Commune, Nom LIMIT 50",
        [$q, $q, $q, $q]
    );
}

public function upsertReseau(array $d): int {
    $this->initCarboneTable();
    $idReseau = $d['idReseau'] ?? '';
    $existing = $this->fetchAll("SELECT Id FROM ReseauChaleur WHERE IdReseau=?", [$idReseau]);
    if ($existing) {
        $id = (int)$existing[0]['Id'];
        $this->pdo->prepare("UPDATE ReseauChaleur SET Nom=?,Commune=?,Gestionnaire=?,CO2=?,CO2ACV=?,TauxEnRR=?,DateMaj=CURRENT_TIMESTAMP WHERE Id=?")
            ->execute([$d['nom']??null, $d['commune']??null, $d['gestionnaire']??null, $d['co2']??null, $d['co2acv']??null, $d['tauxEnRR']??null, $id]);
        return $id;
    } else {
        $this->pdo->prepare("INSERT INTO ReseauChaleur (IdReseau,Nom,Commune,Gestionnaire,CO2,CO2ACV,TauxEnRR) VALUES (?,?,?,?,?,?,?)")
            ->execute([$idReseau, $d['nom']??null, $d['commune']??null, $d['gestionnaire']??null, $d['co2']??null, $d['co2acv']??null, $d['tauxEnRR']??null]);
        return $this->lastId();
    }
}

public function countReseaux(): int {
    $this->initCarboneTable();
    $r = $this->fetchAll("SELECT COUNT(*) as cnt FROM ReseauChaleur");
    return (int)($r[0]['cnt'] ?? $r[0]['Cnt'] ?? 0);
}

// ═══════════════════════════════════════════════════════════════════════════
//  MODULE ARCHIVES
// ═══════════════════════════════════════════════════════════════════════════

// ── Boîtes ────────────────────────────────────────────────────────────────
public function getAllArchivesBoites(): array {
    return $this->fetchAll("SELECT * FROM ArchivesBoite ORDER BY NumeroBoite");
}
public function addArchivesBoite(array $d, string $login=''): int {
    $now = date('Y-m-d H:i:s');
    // Migration à la volée : ajouter les colonnes si elles n'existent pas encore
    $this->ensureArchivesBoiteColumns();
    $s = $this->pdo->prepare("INSERT INTO ArchivesBoite
        (NumeroBoite,Service,AgentResponsable,DateVersement,NombreBoites,NumeroVersement,DatesExtremes,Localisation,AnneeRevision,
         Batiment,Emplacement,DUA,SortFinal,Periode,DureeArchivage,Description,Statut,CodeBarre,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    $s->execute([
        $d['numeroBoite'],$d['service']??null,$d['agentResponsable']??null,$d['dateVersement']??null,
        $d['nombreBoites']??null,$d['numeroVersement']??null,$d['datesExtremes']??null,
        $d['localisation']??null,$d['anneeRevision']??null,
        $d['batiment']??null,$d['emplacement']??null,
        $d['dua']??null,$d['sortFinal']??null,$d['periode']??null,$d['dureeArchivage']??null,
        $d['description']??null,$d['statut']??'Active',$d['codeBarre']??null,$now,$login,$now,$login]);
    return $this->lastId();
}
public function updateArchivesBoite(int $id, array $d, string $login=''): void {
    $now = date('Y-m-d H:i:s');
    $this->ensureArchivesBoiteColumns();
    $s = $this->pdo->prepare("UPDATE ArchivesBoite SET
        NumeroBoite=?,Service=?,AgentResponsable=?,DateVersement=?,NombreBoites=?,NumeroVersement=?,
        DatesExtremes=?,Localisation=?,AnneeRevision=?,
        Batiment=?,Emplacement=?,DUA=?,SortFinal=?,Periode=?,DureeArchivage=?,Description=?,Statut=?,CodeBarre=?,UpdatedAt=?,UpdatedBy=?
        WHERE Id=?");
    $s->execute([
        $d['numeroBoite'],$d['service']??null,$d['agentResponsable']??null,$d['dateVersement']??null,
        $d['nombreBoites']??null,$d['numeroVersement']??null,$d['datesExtremes']??null,
        $d['localisation']??null,$d['anneeRevision']??null,
        $d['batiment']??null,$d['emplacement']??null,
        $d['dua']??null,$d['sortFinal']??null,$d['periode']??null,$d['dureeArchivage']??null,
        $d['description']??null,$d['statut']??'Active',$d['codeBarre']??null,$now,$login,$id]);
}
private function ensureArchivesBoiteColumns(): void {
    // Cette méthode lisait « PRAGMA table_info », instruction propre à SQLite :
    // sous PostgreSQL ou MariaDB, la requête échouait et TOUTE création ou
    // modification de boîte d'archives répondait par une erreur serveur.
    // Les colonnes sont désormais créées par la migration commune
    // (initTables) ; on garde ce filet pour les bases dont la sentinelle de
    // schéma est déjà à jour, une seule fois par processus.
    static $fait = false;
    if ($fait) return;
    $fait = true;
    foreach (['AgentResponsable', 'DateVersement', 'NombreBoites', 'NumeroVersement',
              'DatesExtremes', 'Localisation', 'AnneeRevision'] as $col) {
        try {
            $this->pdo->exec($this->isPg()
                ? "ALTER TABLE ArchivesBoite ADD COLUMN IF NOT EXISTS $col TEXT"
                : "ALTER TABLE ArchivesBoite ADD COLUMN $col TEXT");
        } catch (\PDOException $e) { /* colonne déjà présente */ }
    }
}
public function deleteArchivesBoite(int $id): void {
    $this->pdo->prepare("DELETE FROM ArchivesDossier WHERE BoiteId=?")->execute([$id]);
    $this->pdo->prepare("DELETE FROM ArchivesBoite WHERE Id=?")->execute([$id]);
}

// ── Dossiers ──────────────────────────────────────────────────────────────
public function getAllArchivesDossiers(): array {
    return $this->fetchAll("SELECT * FROM ArchivesDossier ORDER BY CreatedAt DESC, Id DESC");
}
public function searchArchivesDossiers(array $f): array {
    $where = ['1=1'];
    $params = [];
    if (!empty($f['annee']))          { $where[] = "Annee = ?";                    $params[] = $f['annee']; }
    if (!empty($f['mois']))           { $where[] = "Mois = ?";                     $params[] = $f['mois']; }
    if (!empty($f['jour']))           { $where[] = "Jour = ?";                     $params[] = $f['jour']; }
    if (!empty($f['numeroBoite']))    { $where[] = "NumeroBoite LIKE ?";            $params[] = '%'.$f['numeroBoite'].'%'; }
    if (!empty($f['numeroDossier']))  { $where[] = "NumeroDossier LIKE ?";         $params[] = '%'.$f['numeroDossier'].'%'; }
    if (!empty($f['nomPrenom']))      { $where[] = "NomPrenom LIKE ?";             $params[] = '%'.$f['nomPrenom'].'%'; }
    if (!empty($f['commune']))        { $where[] = "Commune LIKE ?";               $params[] = '%'.$f['commune'].'%'; }
    if (!empty($f['departement']))    { $where[] = "Departement LIKE ?";           $params[] = '%'.$f['departement'].'%'; }
    if (!empty($f['service']))        { $where[] = "Service LIKE ?";               $params[] = '%'.$f['service'].'%'; }
    if (!empty($f['numeroMandat']))   { $where[] = "NumeroMandat LIKE ?";          $params[] = '%'.$f['numeroMandat'].'%'; }
    if (!empty($f['periode']))        { $where[] = "Periode LIKE ?";               $params[] = '%'.$f['periode'].'%'; }
    if (!empty($f['dureeArchivage'])) { $where[] = "DureeArchivage = ?";           $params[] = $f['dureeArchivage']; }
    if (!empty($f['sortFinal']))      { $where[] = "SortFinal = ?";                $params[] = $f['sortFinal']; }
    if (!empty($f['dua']))            { $where[] = "DUA LIKE ?";                   $params[] = '%'.$f['dua'].'%'; }
    if (!empty($f['description']))    { $where[] = "Description LIKE ?";           $params[] = '%'.$f['description'].'%'; }
    if (!empty($f['emplacement']))    { $where[] = "Emplacement LIKE ?";           $params[] = '%'.$f['emplacement'].'%'; }
    if (!empty($f['codeBarre']))      { $where[] = "CodeBarre = ?";                $params[] = $f['codeBarre']; }
    if (!empty($f['statut']))         { $where[] = "Statut = ?";                   $params[] = $f['statut']; }
    $sql = "SELECT * FROM ArchivesDossier WHERE ".implode(' AND ',$where)." ORDER BY Annee DESC, NumeroDossier, Id LIMIT 500";
    return $this->fetchAll($sql, $params);
}
public function addArchivesDossier(array $d, string $login=''): int {
    $now = date('Y-m-d H:i:s');
    $s = $this->pdo->prepare("INSERT INTO ArchivesDossier
        (BoiteId,NumeroBoite,NumeroDossier,NomPrenom,Commune,Departement,Service,Annee,Mois,Jour,
         NumeroMandat,Periode,DUA,SortFinal,DureeArchivage,Description,Emplacement,DateSolde,CodeBarre,Statut,TypeDemande,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    $s->execute([
        $d['boiteId']??null,$d['numeroBoite']??null,$d['numeroDossier']??null,
        $d['nomPrenom']??null,$d['commune']??null,$d['departement']??null,$d['service']??null,
        $d['annee']??null,$d['mois']??null,$d['jour']??null,
        $d['numeroMandat']??null,$d['periode']??null,$d['dua']??null,$d['sortFinal']??null,
        $d['dureeArchivage']??null,$d['description']??null,$d['emplacement']??null,
        $d['dateSolde']??null,$d['codeBarre']??null,$d['statut']??'Archive',
        $d['typeDemande']??null,$now,$login,$now,$login
    ]);
    return $this->lastId();
}
public function updateArchivesDossier(int $id, array $d, string $login=''): void {
    $now = date('Y-m-d H:i:s');
    $s = $this->pdo->prepare("UPDATE ArchivesDossier SET
        BoiteId=?,NumeroBoite=?,NumeroDossier=?,NomPrenom=?,Commune=?,Departement=?,Service=?,
        Annee=?,Mois=?,Jour=?,NumeroMandat=?,Periode=?,DUA=?,SortFinal=?,DureeArchivage=?,
        Description=?,Emplacement=?,DateSolde=?,CodeBarre=?,Statut=?,TypeDemande=?,UpdatedAt=?,UpdatedBy=?
        WHERE Id=?");
    $s->execute([
        $d['boiteId']??null,$d['numeroBoite']??null,$d['numeroDossier']??null,
        $d['nomPrenom']??null,$d['commune']??null,$d['departement']??null,$d['service']??null,
        $d['annee']??null,$d['mois']??null,$d['jour']??null,
        $d['numeroMandat']??null,$d['periode']??null,$d['dua']??null,$d['sortFinal']??null,
        $d['dureeArchivage']??null,$d['description']??null,$d['emplacement']??null,
        $d['dateSolde']??null,$d['codeBarre']??null,$d['statut']??'Archive',
        $d['typeDemande']??null,$now,$login,$id
    ]);
}
public function deleteArchivesDossier(int $id): void {
    $this->pdo->prepare("DELETE FROM ArchivesDossier WHERE Id=?")->execute([$id]);
}

// ── Bordereaux ────────────────────────────────────────────────────────────
public function getAllArchivesBordereaux(): array {
    return $this->fetchAll("SELECT Id,Type,Numero,DateBordereau,Service,Statut,Localisation,BoiteId,Description,NomFichier,TypeMime,Taille,CreatedAt,CreatedBy FROM ArchivesBordereau ORDER BY DateBordereau DESC");
}
public function addArchivesBordereau(array $d, string $login=''): int {
    $now = date('Y-m-d H:i:s');
    // Statut, localisation et boîte étaient envoyés par le formulaire puis
    // perdus : l'écran affichait « — » pour tous les bordereaux.
    $loc = in_array(($d['localisation'] ?? ''), ['nous', 'presta', 'boite'], true) ? $d['localisation'] : null;
    $s = $this->pdo->prepare("INSERT INTO ArchivesBordereau (Type,Numero,DateBordereau,Service,Statut,Localisation,BoiteId,Description,NomFichier,TypeMime,Taille,Donnees,CreatedAt,CreatedBy)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    $s->execute([$d['type'],$d['numero']??null,$d['dateBordereau']??null,$d['service']??null,
        ($d['statut'] ?? '') !== '' ? (string)$d['statut'] : 'Attente Archivage', $loc,
        !empty($d['boiteId']) ? (int)$d['boiteId'] : null,
        $d['description']??null,$d['nomFichier']??null,$d['typeMime']??null,$d['taille']??0,$d['donnees']??null,$now,$login]);
    return $this->lastId();
}
public function deleteArchivesBordereau(int $id): void {
    $this->pdo->prepare("DELETE FROM ArchivesBordereau WHERE Id=?")->execute([$id]);
}
public function getArchivesBordereauData(int $id): ?array {
    return $this->fetchOne("SELECT * FROM ArchivesBordereau WHERE Id=?", [$id]) ?: null;
}
    // ══ ASSISTANT IA — Stats globales ══
    public function getAssistantStats(): array {
        $stats = [];
        try { $stats['biens']         = (int)($this->fetchOne("SELECT COUNT(*) AS c FROM Biens WHERE DateSuppression IS NULL")['c'] ?? 0); } catch (\Throwable $_) { $stats['biens'] = 0; }
        try { $stats['equipements']   = (int)($this->fetchOne("SELECT COUNT(*) AS c FROM Equipements WHERE DateSuppression IS NULL")['c'] ?? 0); } catch (\Throwable $_) { $stats['equipements'] = 0; }
        try { $stats['interventions'] = (int)($this->fetchOne("SELECT COUNT(*) AS c FROM Interventions")['c'] ?? 0); } catch (\Throwable $_) { $stats['interventions'] = 0; }
        try { $stats['contrats']      = (int)($this->fetchOne("SELECT COUNT(*) AS c FROM Contrats")['c'] ?? 0); } catch (\Throwable $_) { $stats['contrats'] = 0; }
        try { $stats['stock']         = (int)($this->fetchOne("SELECT COUNT(*) AS c FROM Stock")['c'] ?? 0); } catch (\Throwable $_) { $stats['stock'] = 0; }
        try { $stats['demandes']      = (int)($this->fetchOne("SELECT COUNT(*) AS c FROM DemandesIntervention")['c'] ?? 0); } catch (\Throwable $_) { $stats['demandes'] = 0; }
        try { $stats['documents']     = (int)($this->fetchOne("SELECT COUNT(*) AS c FROM Documents")['c'] ?? 0); } catch (\Throwable $_) { $stats['documents'] = 0; }
        return $stats;
    }

    // ══ ASSISTANT IA — Recherche globale exhaustive ══
    /**
     * @param array|null $only  Clés de résultat à calculer (ex. ['equipements']).
     *   null = toutes. L'outil `search` de l'assistant ne demande qu'UN type :
     *   interroger les ~18 tables à chaque appel était du temps SQL perdu.
     */
    public function searchForAssistant(array $keywords, bool $anonymize = true, ?array $only = null, int $limit = 30): array {
        // $limit : l'assistant classe lui-même par pertinence, il demande donc
        // plus de lignes (sinon « extincteur 2 » pouvait être coupé par le LIMIT).
        $limit = max(15, min(200, $limit));
        $results = [];
        $params = [];
        $want = static fn(string $key): bool => $only === null || in_array($key, $only, true);
        foreach ($keywords as $i => $kw) {
            $params["kw$i"] = "%$kw%";
        }

        // Helper : construit WHERE avec OR entre colonnes ET OR entre mots-clés
        // => un résultat matche si AU MOINS UN mot-clé apparaît dans AU MOINS UNE colonne
        $buildWhere = function(array $columns) use ($params) {
            $parts = [];
            foreach ($params as $pk => $pv) {
                foreach ($columns as $col) {
                    $parts[] = "LOWER(CAST($col AS TEXT)) LIKE LOWER(:{$pk}_{$col})";
                }
            }
            return implode(' OR ', $parts);
        };

        $bindAll = function(array $columns) use ($params) {
            $binds = [];
            foreach ($params as $pk => $pv) {
                foreach ($columns as $col) {
                    $binds["{$pk}_{$col}"] = $pv;
                }
            }
            return $binds;
        };

        $search = function(string $table, string $select, array $cols, string $extraWhere = '', string $order = '', ?int $lim = null) use ($buildWhere, $bindAll, &$results, $want, $limit) {
            $limit = $lim ?? $limit;
            if (!$want(strtolower($table))) return;
            $where = $buildWhere($cols);
            if (!$where) return;
            $fullWhere = $extraWhere ? "($extraWhere) AND ($where)" : $where;
            $sql = "SELECT $select FROM $table WHERE $fullWhere";
            if ($order) $sql .= " ORDER BY $order";
            $sql .= " LIMIT $limit";
            try {
                $rows = $this->fetchAll($sql, $bindAll($cols));
                if ($rows) $results[strtolower($table)] = $rows;
            } catch (\Throwable $_) {}
        };

        // ── RGPD : fonction d'anonymisation des champs personnels ──
        $anonFields = ['NomPrenom','NomDeclarant','ContactNom','ContactTel','ContactEmail',
                       'AjoutePar','SupprimeParLogin','SaisieParLogin','CreatedBy','UpdatedBy',
                       'AgentNom','AgentPrenom','AgentTel','AgentEmail',
                       'EmailDemandeur','TelDemandeur','NomAutrui','EmailAutrui','TelAutrui'];
        $anonymizeRows = function(array $rows) use ($anonymize, $anonFields) {
            if (!$anonymize) return $rows;
            foreach ($rows as &$row) {
                foreach ($anonFields as $field) {
                    if (isset($row[$field]) && !empty($row[$field])) {
                        $row[$field] = '[personne]';
                    }
                }
                // Anonymiser aussi les emails/tel dans d'autres champs potentiels
                foreach ($row as $k => &$v) {
                    if (is_string($v) && (stripos($k, 'email') !== false || stripos($k, 'mail') !== false) && !in_array($k, ['DateEnvoiMail'])) {
                        if (preg_match('/[a-z0-9._%+-]+@[a-z0-9.-]+/i', $v)) $v = '[email]';
                    }
                    if (is_string($v) && preg_match('/^tel|^Tel|Tel(?=[A-Z]|ephone|$)|[Pp]hone/', (string)$k) && preg_match('/\d{8,}/', preg_replace('/\s/', '', $v))) {
                        $v = '[téléphone]';
                    }
                }
            }
            return $rows;
        };

        // Interventions (avec nouveaux champs)
        $search('Interventions',
            'Id,Numero,Type,Priorite,Statut,Description,DateRealisation,SocieteManuelle,Commentaire,CreatedAt,TypeBudget,DateDemande,DateIntervention,CodeNumeroDemande,MontantHT',
            ['Numero','Type','Description','Commentaire','SocieteManuelle','DateRealisation','Statut','Priorite','CreatedAt','TypeBudget','DateDemande','DateIntervention','CodeNumeroDemande'],
            '', 'DateRealisation DESC NULLS LAST');

        // Biens
        $search('Biens',
            'Id,Numero,Famille,SousFamille,Statut,Etat,InfoProduit,Batiment,Etage,NumeroBureau,NumeroSerie,DateCommande,DateLivraison',
            ['Numero','Famille','SousFamille','InfoProduit','Batiment','NumeroBureau','NumeroSerie','Statut','Etat','DateCommande','DateLivraison','Etage'],
            'DateSuppression IS NULL', 'Numero');

        // Équipements
        $search('Equipements',
            // InfoProduit = désignation de l'équipement : absente jusqu'ici, « centrale
            // SSI » ne trouvait l'équipement que par hasard (via la famille).
            'Id,Numero,InfoProduit,Famille,SousFamille,Statut,Etat,Marque,Modele,Batiment,Etage,NumeroBureau,Fournisseur,DateInstallation,Observations',
            ['Numero','InfoProduit','Famille','SousFamille','Marque','Modele','Batiment','NumeroBureau','Fournisseur','Statut','Etat','DateInstallation','Observations','Etage'],
            'DateSuppression IS NULL', 'Numero');

        // Contrats (sans données personnelles de contact)
        $search('Contrats',
            'Id,Numero,Societe,Type,Statut,DateDebut,DateFin,MontantAnnuel,Description,Perimetre,Frequence,Commentaire',
            ['Numero','Societe','Type','Description','Statut','DateDebut','DateFin','Perimetre','Commentaire'],
            '', 'DateFin DESC NULLS LAST');

        // Demandes (sans données personnelles)
        $search('DemandesIntervention',
            'Id,Titre,Description,Statut,Urgence,Batiment,Bureau,DateCreation,Categorie,CommentaireAdmin',
            ['Titre','Description','Batiment','Bureau','Statut','Categorie','DateCreation','CommentaireAdmin'],
            '', 'DateCreation DESC');

        // Stock
        $search('Stock',
            'Id,Reference,Designation,Categorie,Quantite,SeuilAlerte,PrixUnitaire,Emplacement,Marque,Modele,Fournisseur,FamilleLien',
            ['Reference','Designation','Categorie','Marque','Modele','Emplacement','Fournisseur','FamilleLien'],
            '', 'Designation');

        // Documents (sans champ AjoutePar)
        $search('Documents',
            'Id,EntiteType,EntiteId,NomFichier,Categorie,DateAjout',
            ['NomFichier','EntiteType','Categorie','DateAjout'],
            '', 'DateAjout DESC');

        // Gestion matériel
        $search('GestionMateriel',
            'Id,AssetType,AssetId,NumeroImmo,CompteImmo,NumeroMandat,Exercice,BonDeCommande,DateMiseEnService,DateAchat',
            ['NumeroImmo','CompteImmo','NumeroMandat','Exercice','BonDeCommande','AssetType','DateMiseEnService','DateAchat'],
            '', 'Id DESC');

        // Historique suppressions (sans login)
        $search('HistoriqueSuppression',
            'Id,TableSource,IdOriginal,Numero,Description,DateSuppression',
            ['TableSource','Numero','Description','DateSuppression'],
            '', 'DateSuppression DESC', 15);

        // Compteurs énergie
        if ($want('compteurs_energie')) try {
            $cols = ['Nom','Type','Unite','Site','NumeroCompteur'];
            $where = $buildWhere($cols);
            if ($where) {
                $rows = $this->fetchAll("SELECT Id,Nom,Type,Unite,Site,NumeroCompteur,Actif FROM CompteurEnergie WHERE $where ORDER BY Nom LIMIT 15", $bindAll($cols));
                if ($rows) $results['compteurs_energie'] = $rows;
            }
        } catch (\Throwable $_) {}

        // Relevés énergie
        if ($want('releves_energie')) try {
            $cols = ['Fournisseur','NumeroFacture','Commentaire','Date','Type'];
            $where = $buildWhere($cols);
            if ($where) {
                $rows = $this->fetchAll("SELECT r.Id,r.CompteurId,c.Nom as CompteurNom,r.Date,r.Type,r.Consommation,r.Montant,r.Fournisseur,r.NumeroFacture FROM ReleverEnergie r LEFT JOIN CompteurEnergie c ON r.CompteurId=c.Id WHERE $where ORDER BY r.Date DESC LIMIT 20", $bindAll($cols));
                if ($rows) $results['releves_energie'] = $rows;
            }
        } catch (\Throwable $_) {}

        // Devis interventions
        if ($want('devis')) try {
            $cols = ['NumeroDevis','Raison'];
            $where = $buildWhere($cols);
            if ($where) {
                $rows = $this->fetchAll("SELECT d.Id,d.InterventionId,i.Numero as IntervNumero,d.NumeroDevis,d.MontantHT,d.MontantTTC,d.Accepte,d.Raison FROM IntervDevisLignes d LEFT JOIN Interventions i ON d.InterventionId=i.Id WHERE $where ORDER BY d.Id DESC LIMIT 20", $bindAll($cols));
                if ($rows) $results['devis'] = $rows;
            }
        } catch (\Throwable $_) {}

        // Archives — Boîtes
        // FIX : les colonnes « Numero » et « Intitule » n'existent pas dans ces
        // tables (NumeroBoite / NumeroDossier, Description). La requête échouait,
        // l'exception était avalée : l'assistant ne trouvait JAMAIS une archive.
        if ($want('archives_boites')) try {
            $cols = ['NumeroBoite','Service','Batiment','Emplacement','Description','CodeBarre'];
            $where = $buildWhere($cols);
            if ($where) {
                $rows = $this->fetchAll("SELECT Id,NumeroBoite,Description,Service,Statut,Batiment,Emplacement FROM ArchivesBoite WHERE $where ORDER BY NumeroBoite LIMIT 15", $bindAll($cols));
                if ($rows) $results['archives_boites'] = $rows;
            }
        } catch (\Throwable $_) {}

        // Archives — Dossiers
        if ($want('archives_dossiers')) try {
            $cols = ['NumeroDossier','NumeroBoite','Service','NumeroMandat','Description','CodeBarre','Annee'];
            $where = $buildWhere($cols);
            if ($where) {
                $rows = $this->fetchAll("SELECT Id,NumeroDossier,NumeroBoite,Description,Service,Annee,Statut,NumeroMandat,Emplacement FROM ArchivesDossier WHERE $where ORDER BY NumeroDossier LIMIT " . max(15, $limit), $bindAll($cols));
                if ($rows) $results['archives_dossiers'] = $rows;
            }
        } catch (\Throwable $_) {}


    // ── Helper : calcul de surface d'un polygone (formule du lacet de Gauss) ──
    // $coords est un tableau [[lat,lng], [lat,lng], ...] (cohérent avec le frontend).
    // $echelle est en mètres/pixel. Retourne la surface en m².
    $shoelaceArea = function(array $coords, float $echelle): float {
        $n = count($coords);
        if ($n < 3) return 0.0;
        $area = 0.0;
        for ($i = 0; $i < $n; $i++) {
            $j = ($i + 1) % $n;
            if (!isset($coords[$i][0], $coords[$i][1], $coords[$j][0], $coords[$j][1])) return 0.0;
            $area += (float)$coords[$i][0] * (float)$coords[$j][1];
            $area -= (float)$coords[$j][0] * (float)$coords[$i][1];
        }
        $pxSquare = abs($area) / 2.0;
        return $pxSquare * $echelle * $echelle;  // px² × (m/px)² = m²
    };

    // ── Helper : longueur d'un trait (somme des segments) en mètres ──
    $polylineLength = function(array $coords, float $echelle): float {
        $n = count($coords);
        if ($n < 2) return 0.0;
        $total = 0.0;
        for ($i = 1; $i < $n; $i++) {
            if (!isset($coords[$i-1][0], $coords[$i-1][1], $coords[$i][0], $coords[$i][1])) continue;
            $dx = (float)$coords[$i][0] - (float)$coords[$i-1][0];
            $dy = (float)$coords[$i][1] - (float)$coords[$i-1][1];
            $total += sqrt($dx*$dx + $dy*$dy);
        }
        return $total * $echelle;
    };

    // ── 1. PlanBatiments ──────────────────────────────────────────────────────
    if ($want('plan_batiments')) try {
        $cols = ['Nom','Adresse'];
        $where = $buildWhere($cols);
        if ($where) {
            $rows = $this->fetchAll(
                "SELECT Id, Nom, Adresse, Latitude, Longitude FROM PlanBatiments WHERE $where ORDER BY Nom LIMIT 15",
                $bindAll($cols)
            );
            if ($rows) $results['plan_batiments'] = $rows;
        }
    } catch (\Throwable $_) {}

    // ── 2. PlanEtages (joints au bâtiment parent) ─────────────────────────────
    if ($want('plan_etages')) try {
        $cols = ['Nom'];
        $where = $buildWhere($cols);
        if ($where) {
            // On cherche sur PlanEtages.Nom uniquement, mais on retourne aussi le nom du bâtiment.
            $bindings = $bindAll($cols);
            $sql = "SELECT e.Id, e.Nom AS EtageNom, e.Niveau, e.Echelle,
            e.FondLargeur, e.FondHauteur,
            b.Id AS BatimentId, b.Nom AS BatimentNom, b.Adresse AS BatimentAdresse
            FROM PlanEtages e
            LEFT JOIN PlanBatiments b ON e.BatimentId = b.Id
            WHERE " . str_replace('LOWER(CAST(', 'LOWER(CAST(e.', $where) . "
            ORDER BY b.Nom, e.Niveau LIMIT 20";
            // Patch SQL : préfixer les colonnes par "e." dans la clause WHERE car
            // PlanEtages contient peu de colonnes mais on est en JOIN ambigu.
            $rows = $this->fetchAll($sql, $bindings);
            if ($rows) $results['plan_etages'] = $rows;
        }
    } catch (\Throwable $_) {}

    // ── 3. PlanElements (le plus important — zones, points, locaux dessinés) ──
    if ($want('plan_elements')) try {
        $cols = ['Nom','Description','TypeElement','SousType','Calque'];
        $where = $buildWhere($cols);
        if ($where) {
            $bindings = $bindAll($cols);
            // On préfixe les colonnes du WHERE par "el." pour lever l'ambiguïté dans le JOIN.
            $wherePrefixed = preg_replace('/LOWER\(CAST\((Nom|Description|TypeElement|SousType|Calque)/u',
                                          'LOWER(CAST(el.$1', $where);
            $sql = "SELECT el.Id, el.TypeElement, el.SousType, el.Calque, el.Nom, el.Description,
            el.Coords, el.Icone, el.Couleur,
            et.Id AS EtageId, et.Nom AS EtageNom, et.Niveau AS EtageNiveau, et.Echelle,
            b.Id AS BatimentId, b.Nom AS BatimentNom
            FROM PlanElements el
            LEFT JOIN PlanEtages et ON el.EtageId = et.Id
            LEFT JOIN PlanBatiments b ON et.BatimentId = b.Id
            WHERE $wherePrefixed
            ORDER BY b.Nom, et.Niveau, el.Nom
            LIMIT " . max(25, $limit);
            $rows = $this->fetchAll($sql, $bindings);
            if ($rows) {
                // Post-traitement : décoder Coords, calculer surface/longueur, lister biens liés.
                foreach ($rows as &$r) {
                    $coords = null;
                    if (!empty($r['Coords'])) {
                        $decoded = json_decode($r['Coords'], true);
                        if (is_array($decoded)) $coords = $decoded;
                    }
                    $echelle = (float)($r['Echelle'] ?: 0.05);

                    if ($coords) {
                        $type = strtolower($r['TypeElement'] ?? '');
                        if (in_array($type, ['zone','polygon','rectangle','cercle','circle'], true) && count($coords) >= 3) {
                            $r['SurfaceM2'] = round($shoelaceArea($coords, $echelle), 2);
                        } elseif (in_array($type, ['trait','ligne','line','polyline'], true) && count($coords) >= 2) {
                            $r['LongueurM'] = round($polylineLength($coords, $echelle), 2);
                        } elseif ($type === 'point' && count($coords) >= 1) {
                            // Pour un point, on garde juste les coords (utile pour pointer sur le plan).
                            $r['PointCoords'] = [(float)$coords[0][0], (float)$coords[0][1]];
                        }
                    }
                    // On n'envoie pas le tableau Coords brut au LLM (verbeux et inutile).
                    unset($r['Coords']);

                    // Biens/équipements liés à cet élément graphique
                    try {
                        $links = $this->fetchAll(
                            "SELECT AssetType, AssetId FROM PlanLiens WHERE ElementId = :eid LIMIT 20",
                            ['eid' => (int)$r['Id']]
                        );
                        if ($links) {
                            $r['ElementsLies'] = array_map(fn($l) => [
                                'type' => $l['AssetType'],
                                'id'   => (int)$l['AssetId'],
                            ], $links);
                        }
                    } catch (\Throwable $_) {}
                }
                unset($r);
                $results['plan_elements'] = $rows;
            }
        }
    } catch (\Throwable $_) {}

    // ── 4. Cross-référence : enrichir les Biens et Équipements déjà trouvés ──
    // Pour chaque bien/équipement présent dans les résultats, on cherche dans
    // PlanLiens s'il existe un élément graphique le représentant, et on ajoute
    // alors la localisation visuelle (étage + bâtiment).
    foreach (['biens' => 'Bien', 'equipements' => 'Equipement'] as $resultKey => $assetType) {
        if (empty($results[$resultKey]) || !is_array($results[$resultKey])) continue;
        foreach ($results[$resultKey] as &$row) {
            if (empty($row['Id'])) continue;
            try {
                $linked = $this->fetchAll(
                    "SELECT el.Id AS ElementId, el.TypeElement, el.SousType, el.Nom AS ElementNom,
                    et.Id AS EtageId, et.Nom AS EtageNom, et.Niveau,
                    b.Id AS BatimentId, b.Nom AS BatimentNom
                    FROM PlanLiens pl
                    JOIN PlanElements el ON pl.ElementId = el.Id
                    LEFT JOIN PlanEtages et ON el.EtageId = et.Id
                    LEFT JOIN PlanBatiments b ON et.BatimentId = b.Id
                    WHERE pl.AssetType = :t AND pl.AssetId = :id
                    LIMIT 5",
                    ['t' => $assetType, 'id' => (int)$row['Id']]
                );
                if ($linked) $row['VuSurPlan'] = $linked;
            } catch (\Throwable $_) {}
        }
        unset($row);
    }

        // ── RGPD : anonymiser les résultats avant envoi au LLM ──
        foreach ($results as $table => &$rows) {
            $rows = $anonymizeRows($rows);
        }

        return $results;
    }

    // ══ DECLARATIONS INVENTAIRE ══
    public function getAllDeclarations(string $statut = ''): array {
        $concatNom = $this->sqlConcat("COALESCE(u2.Prenom,'')", "' '", "COALESCE(u2.Nom,'')");
        $sql = "SELECT d.*, b.Famille, b.SousFamille, b.InfoProduit, b.NumeroSerie,
                COALESCE(NULLIF(TRIM(b.NomPrenom),''), TRIM($concatNom), '') AS AffecteActuel,
                b.Batiment AS BatimentActuel, b.Etage AS EtageActuel, b.NumeroBureau AS BureauActuel
                FROM DeclarationsInventaire d
                LEFT JOIN Biens b ON d.BienId = b.Id
                LEFT JOIN Utilisateurs u2 ON b.AffecteUserId = u2.Id";
        if ($statut) {
            $sql .= " WHERE d.Statut = :statut";
            $sql .= " ORDER BY d.DateDeclaration DESC, d.Id DESC";
            return $this->fetchAll($sql, ['statut' => $statut]);
        }
        $sql .= " ORDER BY d.DateDeclaration DESC, d.Id DESC";
        return $this->fetchAll($sql);
    }

    public function getDeclarationsByUser(string $login): array {
        return $this->fetchAll(
            "SELECT d.*, b.Famille, b.SousFamille, b.InfoProduit, b.NumeroSerie
             FROM DeclarationsInventaire d LEFT JOIN Biens b ON d.BienId = b.Id
             WHERE d.DeclarantLogin = :login ORDER BY d.DateDeclaration DESC, d.Id DESC",
            ['login' => $login]
        );
    }

    public function addDeclaration(array $d): int {
        $this->execute(
            "INSERT INTO DeclarationsInventaire (BienId, NumeroBien, Type, Batiment, Etage, NumeroBureau, Commentaire, RaisonDepart, DestBatiment, DestEtage, DestBureau, DestPersonne, PersonneDeclaree, Statut, DeclarantLogin, DeclarantNom, DateDeclaration)
             VALUES (:bienId, :numeroBien, :type, :batiment, :etage, :numeroBureau, :commentaire, :raisonDepart, :destBat, :destEtage, :destBureau, :destPersonne, :personneDeclaree, 'en_attente', :login, :nom, :date)",
            [
                'bienId'     => $d['bienId'] ?: null,
                'numeroBien' => $d['numeroBien'],
                'type'       => $d['type'] ?? 'presence',
                'batiment'   => $d['batiment'] ?? '',
                'etage'      => $d['etage'] ?? '',
                'numeroBureau' => $d['numeroBureau'] ?? '',
                'commentaire'  => $d['commentaire'] ?? '',
                'raisonDepart' => $d['raisonDepart'] ?? '',
                'destBat'      => $d['destBatiment'] ?? '',
                'destEtage'    => $d['destEtage'] ?? '',
                'destBureau'   => $d['destBureau'] ?? '',
                'destPersonne' => $d['destPersonne'] ?? '',
                'personneDeclaree' => $d['personneDeclaree'] ?? '',
                'login'      => $d['login'],
                'nom'        => $d['nom'],
                'date'       => date('Y-m-d H:i:s'),
            ]
        );
        return $this->lastId();
    }

    public function traiterDeclaration(int $id, string $statut, string $login, string $nom, string $motif = ''): void {
        $this->execute(
            "UPDATE DeclarationsInventaire SET Statut=:statut, TraiteParLogin=:login, TraiteParNom=:nom, DateTraitement=:date, MotifRefus=:motif WHERE Id=:id",
            ['statut' => $statut, 'login' => $login, 'nom' => $nom, 'date' => date('Y-m-d H:i:s'), 'motif' => $motif, 'id' => $id]
        );
    }

    public function getDeclarationById(int $id): ?array {
        return $this->fetchOne("SELECT * FROM DeclarationsInventaire WHERE Id = :id", ['id' => $id]);
    }

    public function countDeclarations(string $statut = 'en_attente'): int {
        $row = $this->fetchOne("SELECT COUNT(*) AS c FROM DeclarationsInventaire WHERE Statut = :s", ['s' => $statut]);
        return (int)($row['c'] ?? 0);
    }

    public function checkDoublon(int $bienId, string $excludeLogin = ''): array {
        return $this->fetchAll(
            "SELECT * FROM DeclarationsInventaire WHERE BienId = :bid AND Statut = 'en_attente' AND DeclarantLogin != :login",
            ['bid' => $bienId, 'login' => $excludeLogin]
        );
    }

    // ══ PUSH NOTIFICATIONS ══
    public function savePushSubscription(int $userId, string $endpoint, string $p256dh, string $auth, string $platform = 'unknown', string $userAgent = ''): void {
        // Upsert : si l'endpoint existe déjà, mettre à jour
        $existing = $this->fetchOne("SELECT Id FROM PushSubscriptions WHERE Endpoint = :ep", ['ep' => $endpoint]);
        if ($existing) {
            $this->execute(
                "UPDATE PushSubscriptions SET UserId=:uid, P256dh=:p256dh, Auth=:auth, Platform=:platform, UserAgent=:ua, LastUsedAt=:now WHERE Endpoint=:ep",
                ['uid' => $userId, 'p256dh' => $p256dh, 'auth' => $auth, 'platform' => $platform, 'ua' => $userAgent, 'now' => date('Y-m-d H:i:s'), 'ep' => $endpoint]
            );
        } else {
            $this->execute(
                "INSERT INTO PushSubscriptions (UserId, Endpoint, P256dh, Auth, Platform, UserAgent, CreatedAt, LastUsedAt) VALUES (:uid, :ep, :p256dh, :auth, :platform, :ua, :now, :now2)",
                ['uid' => $userId, 'ep' => $endpoint, 'p256dh' => $p256dh, 'auth' => $auth, 'platform' => $platform, 'ua' => $userAgent, 'now' => date('Y-m-d H:i:s'), 'now2' => date('Y-m-d H:i:s')]
            );
        }
    }

    public function deletePushSubscription(string $endpoint): void {
        // Méthode interne — n'utiliser QUE pour le nettoyage suite à un endpoint
        // invalide remonté par le service push (410 Gone). Ne JAMAIS appeler depuis
        // une route exposée à l'utilisateur sans filtrer par UserId, sinon n'importe
        // quel utilisateur authentifié peut désabonner n'importe quel autre.
        $this->execute("DELETE FROM PushSubscriptions WHERE Endpoint = :ep", ['ep' => $endpoint]);
    }

    /**
     * Variante sûre : ne supprime que si l'endpoint appartient au user donné.
     * À utiliser depuis push_unsubscribe pour empêcher l'unsubscribe croisé.
     */
    public function deletePushSubscriptionForUser(string $endpoint, int $userId): bool {
        $stmt = $this->pdo->prepare("DELETE FROM PushSubscriptions WHERE Endpoint = :ep AND UserId = :uid");
        $stmt->execute(['ep' => $endpoint, 'uid' => $userId]);
        return $stmt->rowCount() > 0;
    }

    public function getPushSubscriptionsForUser(int $userId): array {
        return $this->fetchAll("SELECT * FROM PushSubscriptions WHERE UserId = :uid ORDER BY CreatedAt DESC", ['uid' => $userId]);
    }

    public function getAllPushSubscriptions(?array $userIds = null, ?array $roles = null): array {
        if ($userIds !== null && !empty($userIds)) {
            $placeholders = implode(',', array_fill(0, count($userIds), '?'));
            $stmt = $this->pdo->prepare("SELECT ps.* FROM PushSubscriptions ps WHERE ps.UserId IN ($placeholders)");
            $stmt->execute($userIds);
            return array_map([$this, 'remapRow'], $stmt->fetchAll(\PDO::FETCH_ASSOC));
        }
        if ($roles !== null && !empty($roles)) {
            $placeholders = implode(',', array_fill(0, count($roles), '?'));
            $stmt = $this->pdo->prepare("SELECT ps.* FROM PushSubscriptions ps JOIN Utilisateurs u ON ps.UserId = u.Id WHERE u.Role IN ($placeholders) AND u.Actif = 1");
            $stmt->execute($roles);
            return array_map([$this, 'remapRow'], $stmt->fetchAll(\PDO::FETCH_ASSOC));
        }
        return $this->fetchAll("SELECT * FROM PushSubscriptions");
    }

    public function cleanExpiredPushSubscriptions(): int {
        // Supprimer les souscriptions plus vieilles que 60 jours sans activité
        $cutoff = date('Y-m-d H:i:s', strtotime('-60 days'));
        $stmt = $this->pdo->prepare("DELETE FROM PushSubscriptions WHERE LastUsedAt < :cutoff");
        $stmt->execute(['cutoff' => $cutoff]);
        return $stmt->rowCount();
    }

    // ── Mobilité Carbone ─────────────────────────────────────────────────────

    // ── Mobilité : vérification table ──────────────────────────────────────────
    private bool $_mobiliteTableChecked = false;
    private function _ensureMobiliteTable(): void {
        if ($this->_mobiliteTableChecked) return;
        $this->_mobiliteTableChecked = true;
        $isPg = ($this->driver === 'pgsql');
        // Vérifier si la colonne DistanceKm existe (indicateur de schéma complet)
        try {
            $this->pdo->query("SELECT DistanceKm FROM MobiliteCarbone LIMIT 1");
        } catch (\PDOException $e) {
            // La colonne n'existe pas → recréer la table proprement
            // Sauvegarder les données existantes si possibles
            $existing = [];
            try {
                $existing = $this->fetchAll("SELECT * FROM MobiliteCarbone");
            } catch (\Exception $ex) {}
            $this->pdo->exec("DROP TABLE IF EXISTS MobiliteCarbone");
            $AI = $isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
            $this->pdo->exec("CREATE TABLE MobiliteCarbone (
                Id $AI,
                UtilisateurId     INTEGER NOT NULL,
                Transport         TEXT NOT NULL DEFAULT '',
                DistanceKm        REAL NOT NULL DEFAULT 0,
                Frequence         TEXT NOT NULL DEFAULT 'jour',
                NbFrequence       REAL NOT NULL DEFAULT 1,
                FacteurCO2        REAL NOT NULL DEFAULT 0,
                Periode           TEXT,
                DateDebut         TEXT,
                DateFin           TEXT,
                Commentaire       TEXT,
                CreatedAt         TEXT,
                UpdatedAt         TEXT)");
            // Réinsérer les données existantes (avec les colonnes disponibles)
            foreach ($existing as $row) {
                $this->pdo->prepare("INSERT INTO MobiliteCarbone (UtilisateurId, Transport, Frequence, CreatedAt, UpdatedAt) VALUES (?, ?, ?, ?, ?)")
                    ->execute([
                        (int)($row['UtilisateurId'] ?? 0),
                        (string)($row['Transport'] ?? ''),
                        (string)($row['Frequence'] ?? 'jour'),
                        $row['CreatedAt'] ?? date('Y-m-d H:i:s'),
                        date('Y-m-d H:i:s'),
                    ]);
            }
        }
    }

    public function getMobiliteByUser(int $userId): array {
        $this->_ensureMobiliteTable();
        return $this->fetchAll("SELECT * FROM MobiliteCarbone WHERE UtilisateurId = :uid ORDER BY Id DESC", ['uid' => $userId]);
    }

    public function getMobiliteAll(): array {
        $this->_ensureMobiliteTable();
        return $this->fetchAll("SELECT m.*, u.Nom, u.Prenom, u.Login, u.Service FROM MobiliteCarbone m LEFT JOIN Utilisateurs u ON m.UtilisateurId = u.Id ORDER BY m.Id DESC");
    }

    public function addMobilite(array $d): int {
        $this->_ensureMobiliteTable();
        $stmt = $this->pdo->prepare("INSERT INTO MobiliteCarbone (UtilisateurId, Transport, DistanceKm, Frequence, NbFrequence, FacteurCO2, Periode, DateDebut, DateFin, Commentaire, CreatedAt, UpdatedAt) VALUES (:uid, :transport, :dist, :freq, :nb, :co2, :periode, :dd, :df, :com, :ca, :ua)");
        $stmt->execute([
            'uid'       => (int)($d['utilisateurId'] ?? 0),
            'transport' => (string)($d['transport'] ?? ''),
            'dist'      => (float)($d['distanceKm'] ?? 0),
            'freq'      => (string)($d['frequence'] ?? 'jour'),
            'nb'        => (float)($d['nbFrequence'] ?? 1),
            'co2'       => (float)($d['facteurCO2'] ?? 0),
            'periode'   => (string)($d['periode'] ?? ''),
            'dd'        => $d['dateDebut'] ?? null,
            'df'        => $d['dateFin'] ?? null,
            'com'       => (string)($d['commentaire'] ?? ''),
            'ca'        => date('Y-m-d H:i:s'),
            'ua'        => date('Y-m-d H:i:s'),
        ]);
        return $this->lastId();
    }

    public function updateMobilite(int $id, array $d): void {
        $stmt = $this->pdo->prepare("UPDATE MobiliteCarbone SET Transport=:transport, DistanceKm=:dist, Frequence=:freq, NbFrequence=:nb, FacteurCO2=:co2, Periode=:periode, DateDebut=:dd, DateFin=:df, Commentaire=:com, UpdatedAt=:ua WHERE Id=:id");
        $stmt->execute([
            'transport' => (string)($d['transport'] ?? ''),
            'dist'      => (float)($d['distanceKm'] ?? 0),
            'freq'      => (string)($d['frequence'] ?? 'jour'),
            'nb'        => (float)($d['nbFrequence'] ?? 1),
            'co2'       => (float)($d['facteurCO2'] ?? 0),
            'periode'   => (string)($d['periode'] ?? ''),
            'dd'        => $d['dateDebut'] ?? null,
            'df'        => $d['dateFin'] ?? null,
            'com'       => (string)($d['commentaire'] ?? ''),
            'ua'        => date('Y-m-d H:i:s'),
            'id'        => $id,
        ]);
    }

    public function deleteMobilite(int $id): void {
        $this->pdo->prepare("DELETE FROM MobiliteCarbone WHERE Id = :id")->execute(['id' => $id]);
    }

    public function getMobiliteById(int $id): ?array {
        $stmt = $this->pdo->prepare("SELECT * FROM MobiliteCarbone WHERE Id = :id");
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        return $row ?: null;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ══ PLANS INTERACTIFS ══
    // ══════════════════════════════════════════════════════════════════════════

    public function initPlansTables(): void {
        $isPg    = ($this->driver === 'pgsql');
        $isMysql = ($this->driver === 'mariadb' || $this->driver === 'mysql');
        $AI      = $isPg ? 'SERIAL PRIMARY KEY' : ($isMysql ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');
        $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS PlanBatiments (
            Id $AI, Nom TEXT NOT NULL, Adresse TEXT, Couleur TEXT DEFAULT '#3b82f6',
            Latitude REAL, Longitude REAL,
            CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)"));
        $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS PlanEtages (
            Id $AI, BatimentId INTEGER NOT NULL, Nom TEXT NOT NULL, Niveau INTEGER DEFAULT 0,
            FondImage TEXT, FondLargeur INTEGER DEFAULT 1000, FondHauteur INTEGER DEFAULT 700,
            Echelle REAL DEFAULT 0.05, RefMetre TEXT, TailleMarqueurs REAL DEFAULT 1,
            CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)"));
        $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS PlanElements (
            Id $AI, EtageId INTEGER NOT NULL, TypeElement TEXT NOT NULL,
            SousType TEXT DEFAULT '',
            Calque TEXT DEFAULT 'Plan',
            Nom TEXT, Couleur TEXT DEFAULT '#3b82f6', Opacite REAL DEFAULT 0.3,
            Coords TEXT, Icone TEXT, Description TEXT, AfficherAnnuaire INTEGER DEFAULT 0,
            CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)"));
        $this->pdo->exec($this->ddl("CREATE TABLE IF NOT EXISTS PlanLiens (
            Id $AI, ElementId INTEGER NOT NULL, AssetType TEXT NOT NULL,
            AssetId INTEGER NOT NULL)"));

        // Migrations : ajout de colonnes sur tables existantes
        $migrations = [
            ['PlanEtages',   'Echelle',  'REAL DEFAULT 0.05'],
            ['PlanEtages',   'RefMetre', 'TEXT'],            // mètre de référence tracé (JSON {coords,dist,hidden})
            ['PlanEtages',   'TailleMarqueurs', 'REAL DEFAULT 1'],   // facteur de taille des marqueurs de l'étage
            ['PlanElements', 'AfficherAnnuaire', 'INTEGER DEFAULT 0'], // texte visible dans l'annuaire (défaut non)
            ['PlanElements', 'SousType', "TEXT DEFAULT ''"],
            ['PlanElements', 'Calque',   "TEXT DEFAULT 'Plan'"],
            ['PlanElements', 'RefUtilisateurId', 'INTEGER'],   // point ↔ personne (compte lié)
            ['PlanElements', 'PersonneData', 'TEXT'],          // point ↔ personne (saisie manuelle, JSON)
            ['PlanElements', 'EstPersonne', 'INTEGER DEFAULT 0'], // point créé via l'outil Personne
        ];
        foreach ($migrations as [$table, $col, $def]) {
            try {
                $sql = $isPg
                    ? "ALTER TABLE $table ADD COLUMN IF NOT EXISTS $col $def"
                    : "ALTER TABLE $table ADD COLUMN $col $def";
                $this->pdo->exec($this->ddl($sql));
            } catch (\PDOException $e) { /* colonne déjà existante */ }
        }
    }

    /**
     * Tables de Larka Connect (équipements raccordés : GTB, compteurs, bornes…).
     *
     * Le code métier vit dans api/connect/ ; seules les tables sont ici, pour
     * profiter du dialecte de la base ouverte (clé auto-incrémentée, décimaux
     * en DOUBLE PRECISION sous PostgreSQL) et de la sentinelle de schéma.
     *
     * Les colonnes indexées sont en VARCHAR et non en TEXT : MariaDB refuse un
     * index sur une colonne TEXT sans longueur de préfixe, et les horodatages
     * (« 2026-10-27 15:04:05 ») comme les états tiennent largement en 32.
     */
    public function initConnectTables(): void {
        $isPg    = ($this->driver === 'pgsql');
        $isMysql = ($this->driver === 'mariadb' || $this->driver === 'mysql');
        $AI      = $isPg ? 'SERIAL PRIMARY KEY' : ($isMysql ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');
        $tables = [
            // Une connexion : passerelle Modbus, automate BACnet, broker MQTT,
            // superviseur REST, dossier d'export CSV, borne OCPP.
            "CREATE TABLE IF NOT EXISTS ConnectPasserelles (
                Id $AI, Nom TEXT NOT NULL, Protocole VARCHAR(20) NOT NULL,
                Hote TEXT, Port INTEGER, Identifiant TEXT,
                Parametres TEXT, Secret TEXT,
                IntervalleSecondes INTEGER DEFAULT 60, Actif INTEGER DEFAULT 1,
                BatimentId INTEGER, Description TEXT,
                Etat VARCHAR(20) DEFAULT 'inconnu', DernierContact TEXT, DerniereCollecte TEXT,
                ProchaineCollecte VARCHAR(32), DerniereErreur TEXT, EchecsConsecutifs INTEGER DEFAULT 0,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            // Un point : une grandeur lue (ou écrite) sur une connexion.
            "CREATE TABLE IF NOT EXISTS ConnectPoints (
                Id $AI, PasserelleId INTEGER NOT NULL, Nom TEXT NOT NULL, Code TEXT,
                Nature VARCHAR(20) DEFAULT 'mesure', Unite TEXT, Adresse TEXT,
                Coefficient REAL DEFAULT 1, Decalage REAL DEFAULT 0, Decimales INTEGER DEFAULT 2,
                BandeMorte REAL DEFAULT 0,
                EcritureAutorisee INTEGER DEFAULT 0, MinEcriture REAL, MaxEcriture REAL,
                EquipementId INTEGER, ElementPlanId INTEGER,
                Actif INTEGER DEFAULT 1, Ordre INTEGER DEFAULT 0,
                DerniereValeur REAL, DerniereValeurTexte TEXT, DerniereQualite VARCHAR(20),
                DerniereLecture TEXT, DernierEnregistrement TEXT, DerniereErreur TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            // Historique brut des valeurs (bande morte + valeur périodique).
            "CREATE TABLE IF NOT EXISTS ConnectMesures (
                Id $AI, PointId INTEGER NOT NULL, Horodatage VARCHAR(32) NOT NULL,
                Valeur REAL, ValeurTexte TEXT, Qualite VARCHAR(20) DEFAULT 'bonne')",
            // Règles d'alarme d'un point (seuil, plage, état, absence, palier).
            "CREATE TABLE IF NOT EXISTS ConnectRegles (
                Id $AI, PointId INTEGER NOT NULL, Nom TEXT, Operateur VARCHAR(20) NOT NULL,
                Seuil REAL, Seuil2 REAL, ValeurTexte TEXT, DelaiMinutes INTEGER DEFAULT 0,
                Gravite VARCHAR(20) DEFAULT 'majeure', CreerDemande INTEGER DEFAULT 1,
                Notifier INTEGER DEFAULT 1, Actif INTEGER DEFAULT 1,
                EnCoursDepuis TEXT, DernierPalier REAL,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            "CREATE TABLE IF NOT EXISTS ConnectAlarmes (
                Id $AI, PointId INTEGER, RegleId INTEGER, PasserelleId INTEGER,
                Origine VARCHAR(20) DEFAULT 'regle', Code TEXT, Gravite VARCHAR(20), Message TEXT,
                ValeurDeclenchement REAL, Debut VARCHAR(32) NOT NULL, Fin VARCHAR(32),
                Etat VARCHAR(20) DEFAULT 'active', Acquittee INTEGER DEFAULT 0,
                AcquitteePar TEXT, DateAcquittement TEXT, DemandeId INTEGER, Commentaire TEXT)",
            // « Ce point alimente telle fiche, selon tel calendrier. »
            "CREATE TABLE IF NOT EXISTS ConnectLiaisons (
                Id $AI, Nom TEXT, PointId INTEGER NOT NULL,
                Destination VARCHAR(30) DEFAULT 'releve_energie', CibleId INTEGER,
                Coefficient REAL DEFAULT 1, Frequence VARCHAR(20) DEFAULT 'quotidien',
                Heure VARCHAR(5) DEFAULT '23:55', JoursSemaine TEXT, JourMois INTEGER,
                MoisActifs TEXT, ExpressionCron TEXT, ToleranceMinutes INTEGER DEFAULT 15,
                FacteurAnomalie REAL DEFAULT 5, ValidationManuelle INTEGER DEFAULT 0,
                Actif INTEGER DEFAULT 1, ProchaineExecution VARCHAR(32), DerniereExecution TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            // Une échéance de liaison : faite, rattrapée, manquante, en anomalie…
            "CREATE TABLE IF NOT EXISTS ConnectExecutions (
                Id $AI, LiaisonId INTEGER NOT NULL, Prevue VARCHAR(32) NOT NULL, Executee TEXT,
                Statut VARCHAR(20) NOT NULL, Valeur REAL, ValeurPrecedente REAL, Consommation REAL,
                MesureHorodatage TEXT, ReleveId INTEGER, Message TEXT,
                ValidePar TEXT, DateValidation TEXT)",
            // Écritures et commandes (consigne, arrêt de charge à distance…).
            "CREATE TABLE IF NOT EXISTS ConnectCommandes (
                Id $AI, PasserelleId INTEGER NOT NULL, PointId INTEGER,
                Commande VARCHAR(40) NOT NULL, Valeur TEXT,
                Statut VARCHAR(20) DEFAULT 'en_attente', Demandeur TEXT,
                DateDemande VARCHAR(32), DateExecution TEXT, Reponse TEXT)",
            // Sessions de recharge reçues des bornes OCPP.
            "CREATE TABLE IF NOT EXISTS ConnectSessionsVE (
                Id $AI, PasserelleId INTEGER NOT NULL, Connecteur INTEGER DEFAULT 1,
                TransactionId INTEGER, Badge TEXT, Debut VARCHAR(32), Fin VARCHAR(32),
                IndexDebutWh REAL, IndexFinWh REAL, EnergieWh REAL, PuissanceMaxW REAL,
                Motif TEXT, Statut VARCHAR(20) DEFAULT 'en_cours', RecuEnDiffere INTEGER DEFAULT 0)",
            // Fichiers d'export lus (une GTB qui dépose des CSV) : jamais deux fois.
            "CREATE TABLE IF NOT EXISTS ConnectFichiers (
                Id $AI, PasserelleId INTEGER NOT NULL, NomFichier TEXT, Taille INTEGER,
                Empreinte VARCHAR(64), DateFichier TEXT, DateTraitement TEXT,
                Statut VARCHAR(20), NbValeurs INTEGER DEFAULT 0, Message TEXT)",
            // Réseaux IP et mots-clés d'un bâtiment des plans : la détection y range
            // d'elle-même les équipements trouvés (api/connect/Batiments.php).
            "CREATE TABLE IF NOT EXISTS ConnectBatiments (
                BatimentId INTEGER NOT NULL PRIMARY KEY, Reseaux TEXT, MotsCles TEXT,
                UpdatedAt TEXT, UpdatedBy TEXT)",
            // Ce que la détection ne doit plus proposer : un appareil, une machine,
            // ou des plages jamais parcourues (postes utilisateurs).
            "CREATE TABLE IF NOT EXISTS ConnectExclusions (
                Id $AI, Type VARCHAR(20) NOT NULL, Valeur TEXT, Nom TEXT,
                CreatedAt TEXT, CreatedBy TEXT)",
            // PC qui relèvent hors ligne les appareils joignables par leur seul
            // hotspot Wi-Fi : jeton (empreinte seulement), connexions confiées.
            "CREATE TABLE IF NOT EXISTS ConnectReleveurs (
                Id $AI, Nom TEXT NOT NULL, JetonHash VARCHAR(64), Connexions TEXT, Actif INTEGER DEFAULT 1,
                DernierContact TEXT, DerniereErreur TEXT, Journal TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT)",
            // v21 : session radio d'un capteur LoRaWAN (une ligne par connexion).
            // Les clés de session sont chiffrées comme les secrets des connexions ;
            // les compteurs de trames protègent contre le rejeu, même après un
            // redémarrage du service.
            "CREATE TABLE IF NOT EXISTS ConnectLorawan (
                PasserelleId INTEGER PRIMARY KEY, DevAddr VARCHAR(8), FCntUp INTEGER, FCntDown INTEGER DEFAULT 0,
                DevNonces TEXT, Session TEXT, RejointLe TEXT, DerniereTrame TEXT, Rssi REAL, Snr REAL,
                PasserelleRadio TEXT, Charge TEXT, NbTrames INTEGER DEFAULT 0)",
        ];
        foreach ($tables as $sql) {
            $this->pdo->exec($this->ddl($sql));
        }
        // Colonnes ajoutées après la création des tables (idempotent).
        foreach ([['ConnectPoints', 'DerniereErreur', 'TEXT'],
                  // v19 : ce que le PC releveur a trouvé sur un appareil hors réseau (détection, points proposés)
                  ['ConnectPasserelles', 'Reconnaissance', 'TEXT'], ['ConnectPasserelles', 'ReconDate', 'TEXT'],
                  ['ConnectPasserelles', 'ReconDemandee', 'TEXT'],
                  // v20 : version du collecteur du PC releveur (d'après son en-tête User-Agent)
                  ['ConnectReleveurs', 'Version', 'TEXT'],
                  // v21 : récepteurs radio branchés sur le PC releveur (inventaire USB)
                  ['ConnectReleveurs', 'Materiel', 'TEXT']] as [$table, $col, $def]) {
            try {
                $this->pdo->exec($this->ddl($isPg ? "ALTER TABLE $table ADD COLUMN IF NOT EXISTS $col $def"
                                                  : "ALTER TABLE $table ADD COLUMN $col $def"));
            } catch (\PDOException $e) { /* colonne déjà existante */ }
        }
        $index = [
            "CREATE INDEX IF NOT EXISTS idx_cmes_point_horo ON ConnectMesures(PointId, Horodatage)",
            "CREATE INDEX IF NOT EXISTS idx_cpoints_passerelle ON ConnectPoints(PasserelleId)",
            "CREATE INDEX IF NOT EXISTS idx_cregles_point ON ConnectRegles(PointId)",
            "CREATE INDEX IF NOT EXISTS idx_calarmes_etat ON ConnectAlarmes(Etat)",
            "CREATE INDEX IF NOT EXISTS idx_calarmes_point ON ConnectAlarmes(PointId)",
            "CREATE INDEX IF NOT EXISTS idx_cexec_liaison ON ConnectExecutions(LiaisonId, Prevue)",
            "CREATE INDEX IF NOT EXISTS idx_ccmd_statut ON ConnectCommandes(Statut)",
            "CREATE INDEX IF NOT EXISTS idx_csess_passerelle ON ConnectSessionsVE(PasserelleId, Statut)",
            "CREATE INDEX IF NOT EXISTS idx_cfich_passerelle ON ConnectFichiers(PasserelleId, Empreinte)",
        ];
        foreach ($index as $sql) {
            // MariaDB < 10.5 ne connaît pas « IF NOT EXISTS » sur un index :
            // l'index existe déjà, ou il sera posé au prochain passage.
            try { $this->pdo->exec($sql); } catch (\PDOException $e) { }
        }
    }

    // ── Bâtiments de plan ─────────────────────────────────────────────────────
    public function getAllPlanBatiments(): array {
        $this->initPlansTables();
        return $this->fetchAll("SELECT * FROM PlanBatiments ORDER BY Nom");
    }
    /**
     * Couleur affichable telle quelle dans un style ou un attribut : #rgb,
     * #rrggbb ou #rrggbbaa uniquement (un import GeoJSON ou un appel d'API
     * pouvait sinon y glisser du balisage). Toute autre valeur → défaut.
     */
    public static function couleurSure($c, string $defaut = '#3b82f6'): string {
        return (is_string($c) && preg_match('/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/', trim($c))) ? trim($c) : $defaut;
    }
    public function addPlanBatiment(array $d, string $login=''): int {
        $this->initPlansTables();
        $now = date('Y-m-d H:i:s');
        $this->execute("INSERT INTO PlanBatiments (Nom,Adresse,Couleur,Latitude,Longitude,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (:nom,:adresse,:couleur,:lat,:lng,:ca,:cb,:ua,:ub)", [
            'nom'=>$d['nom']??'', 'adresse'=>$d['adresse']??'', 'couleur'=>self::couleurSure($d['couleur']??null),
            'lat'=>$d['latitude']??null, 'lng'=>$d['longitude']??null,
            'ca'=>$now,'cb'=>$login,'ua'=>$now,'ub'=>$login
        ]);
        return $this->lastId();
    }
    public function updatePlanBatiment(int $id, array $d, string $login=''): void {
        $this->initPlansTables();
        $this->execute("UPDATE PlanBatiments SET Nom=:nom,Adresse=:adresse,Couleur=:couleur,Latitude=:lat,Longitude=:lng,UpdatedAt=:ua,UpdatedBy=:ub WHERE Id=:id", [
            'nom'=>$d['nom']??'', 'adresse'=>$d['adresse']??'', 'couleur'=>self::couleurSure($d['couleur']??null),
            'lat'=>$d['latitude']??null, 'lng'=>$d['longitude']??null,
            'ua'=>date('Y-m-d H:i:s'),'ub'=>$login,'id'=>$id
        ]);
    }
    public function deletePlanBatiment(int $id): void {
        $this->initPlansTables();
        // Supprimer en cascade
        $etages = $this->fetchAll("SELECT Id FROM PlanEtages WHERE BatimentId=:id",['id'=>$id]);
        foreach ($etages as $et) {
            $this->pdo->prepare("DELETE FROM PlanLiens WHERE ElementId IN (SELECT Id FROM PlanElements WHERE EtageId=:eid)")->execute(['eid'=>$et['Id']]);
            $this->pdo->prepare("DELETE FROM PlanElements WHERE EtageId=:eid")->execute(['eid'=>$et['Id']]);
        }
        $this->pdo->prepare("DELETE FROM PlanEtages WHERE BatimentId=:id")->execute(['id'=>$id]);
        $this->pdo->prepare("DELETE FROM PlanBatiments WHERE Id=:id")->execute(['id'=>$id]);
    }

    // ── Étages de plan ────────────────────────────────────────────────────────
    public function getAllPlanEtages($batimentId=null): array {
        $this->initPlansTables();
        if ($batimentId) return $this->fetchAll("SELECT * FROM PlanEtages WHERE BatimentId=:bid ORDER BY Niveau", ['bid'=>$batimentId]);
        return $this->fetchAll("SELECT * FROM PlanEtages ORDER BY BatimentId, Niveau");
    }
    public function getPlanEtageById(int $id): ?array {
        $this->initPlansTables();
        return $this->fetchOne("SELECT * FROM PlanEtages WHERE Id=:id",['id'=>$id]);
    }
    public function addPlanEtage(array $d, string $login=''): int {
        $this->initPlansTables();
        $now = date('Y-m-d H:i:s');
        $this->execute("INSERT INTO PlanEtages (BatimentId,Nom,Niveau,FondImage,FondLargeur,FondHauteur,Echelle,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (:bid,:nom,:niv,:fond,:fl,:fh,:ech,:ca,:cb,:ua,:ub)", [
            'bid'=>(int)($d['batimentId']??0), 'nom'=>$d['nom']??'', 'niv'=>(int)($d['niveau']??0),
            'fond'=>$d['fondImage']??null, 'fl'=>(int)($d['fondLargeur']??1000), 'fh'=>(int)($d['fondHauteur']??700),
            'ech'=>(float)($d['echelle']??0.05),
            'ca'=>$now,'cb'=>$login,'ua'=>$now,'ub'=>$login
        ]);
        return $this->lastId();
    }
    public function updatePlanEtage(int $id, array $d, string $login=''): void {
        $this->initPlansTables();
        // RefMetre (mètre de référence tracé) n'est mis à jour que s'il est explicitement
        // fourni, afin de ne pas l'effacer lors d'une simple modification de nom/échelle.
        $params = [
            'nom'=>$d['nom']??'', 'niv'=>(int)($d['niveau']??0),
            'fl'=>(int)($d['fondLargeur']??1000), 'fh'=>(int)($d['fondHauteur']??700),
            'ech'=>(float)($d['echelle']??0.05),
            'ua'=>date('Y-m-d H:i:s'),'ub'=>$login,'id'=>$id
        ];
        $setRef = '';
        if (array_key_exists('refMetre', $d)) {
            $setRef = ',RefMetre=:rm';
            $rm = $d['refMetre'];
            if ($rm === null || $rm === '') { $params['rm'] = null; }
            else { $params['rm'] = is_string($rm) ? $rm : json_encode($rm); }
        }
        // Taille des marqueurs (facteur) : idem, seulement si fourni.
        $setTaille = '';
        if (array_key_exists('tailleMarqueurs', $d)) {
            $setTaille = ',TailleMarqueurs=:tm';
            $tm = (float)$d['tailleMarqueurs'];
            $params['tm'] = ($tm > 0) ? $tm : 1;
        }
        $this->execute("UPDATE PlanEtages SET Nom=:nom,Niveau=:niv,FondLargeur=:fl,FondHauteur=:fh,Echelle=:ech{$setRef}{$setTaille},UpdatedAt=:ua,UpdatedBy=:ub WHERE Id=:id", $params);
    }
    public function updatePlanEtageFond(int $id, string $path): void {
        $this->initPlansTables();
        $this->execute("UPDATE PlanEtages SET FondImage=:path,UpdatedAt=:ua WHERE Id=:id", ['path'=>$path,'ua'=>date('Y-m-d H:i:s'),'id'=>$id]);
    }
    public function deletePlanEtage(int $id): void {
        $this->initPlansTables();
        $this->pdo->prepare("DELETE FROM PlanLiens WHERE ElementId IN (SELECT Id FROM PlanElements WHERE EtageId=:eid)")->execute(['eid'=>$id]);
        $this->pdo->prepare("DELETE FROM PlanElements WHERE EtageId=:eid")->execute(['eid'=>$id]);
        $this->pdo->prepare("DELETE FROM PlanEtages WHERE Id=:id")->execute(['id'=>$id]);
    }

    // ── Éléments de plan ──────────────────────────────────────────────────────
    public function getAllPlanElements($etageId=null): array {
        $this->initPlansTables();
        if ($etageId) return $this->fetchAll("SELECT * FROM PlanElements WHERE EtageId=:eid ORDER BY Id", ['eid'=>$etageId]);
        return $this->fetchAll("SELECT * FROM PlanElements ORDER BY EtageId, Id");
    }

    // ── Annuaire cartographié (lecture Demandeur) ─────────────────
    public function getAnnuaireBatiments(): array {
        $this->initPlansTables();
        return $this->fetchAll("SELECT Id, Nom, Adresse, Couleur FROM PlanBatiments ORDER BY Nom");
    }
    public function getAnnuaireEtages($batId): array {
        $this->initPlansTables();
        if ($batId) return $this->fetchAll("SELECT * FROM PlanEtages WHERE BatimentId=:b ORDER BY Niveau, Nom", ['b'=>(int)$batId]);
        return $this->fetchAll("SELECT * FROM PlanEtages ORDER BY BatimentId, Niveau, Nom");
    }
    public function getAnnuairePoints(int $etageId): array {
        $this->initPlansTables();
        return $this->fetchAll(
            "SELECT Id, Nom, Coords, Couleur, Icone, SousType, Calque, RefUtilisateurId, PersonneData
             FROM PlanElements
             WHERE EtageId=:e AND TypeElement='point'
               AND (RefUtilisateurId IS NOT NULL OR (PersonneData IS NOT NULL AND PersonneData <> ''))",
            ['e'=>$etageId]
        );
    }
    /** Textes d'un étage explicitement marqués « afficher dans l'annuaire ». */
    public function getAnnuaireTextes(int $etageId): array {
        $this->initPlansTables();
        return $this->fetchAll(
            "SELECT Id, Nom, Coords, Couleur, SousType, Calque
             FROM PlanElements
             WHERE EtageId=:e AND TypeElement='texte' AND AfficherAnnuaire=1",
            ['e'=>$etageId]
        );
    }
    /** Fiches publiques (champs sûrs) indexées par Id. */
    public function getAnnuaireUsers(array $ids): array {
        if (empty($ids)) return [];
        $ids = array_values(array_unique(array_map('intval', $ids)));
        $ph  = implode(',', array_fill(0, count($ids), '?'));
        $stmt = $this->pdo->prepare(
            "SELECT Id, Nom, Prenom, Service, Poste, Email, Tel, TelPro, TelMobile,
                    OfficeLocation, PhotoUrl, PartagePresencePlan, MasquerPresence, MicrosoftId
             FROM Utilisateurs WHERE (Actif IS NULL OR Actif <> 0) AND Id IN ($ph)"
        );
        $stmt->execute($ids);
        $out = [];
        foreach ($stmt->fetchAll() as $row) {
            $row = ($this->driver === 'pgsql') ? $this->remapRow($row) : $row;
            $out[(int)$row['Id']] = $row;
        }
        return $out;
    }
    public function setPartagePresencePlan(int $userId, int $val): void {
        $this->execute("UPDATE Utilisateurs SET PartagePresencePlan=:v WHERE Id=:id",
            ['v'=>$val ? 1 : 0, 'id'=>$userId]);
    }
    // Opt-out présence : 1 = masquée, 0 = partagée (défaut)
    public function setMasquerPresence(int $userId, int $val): void {
        $this->execute("UPDATE Utilisateurs SET MasquerPresence=:v WHERE Id=:id",
            ['v'=>$val ? 1 : 0, 'id'=>$userId]);
    }
    public function getMasquerPresence(int $userId): int {
        $row = $this->fetchOne("SELECT MasquerPresence FROM Utilisateurs WHERE Id=:id", ['id'=>$userId]);
        return (int)($row['MasquerPresence'] ?? 0);
    }
    /** Réfs Graph (MicrosoftId, Email) des utilisateurs NON masqués, pour présence/agenda. */
    /**
     * Population interrogeable pour le comptage de présence.
     *
     * Source volontairement LOCALE : les personnes connues de l'application et
     * rattachées à un compte Microsoft. Cela évite d'exiger User.Read.All, une
     * permission applicative qui ouvrirait la lecture du profil complet de tout
     * l'annuaire — disproportionné pour afficher un compteur arrondi.
     *
     * Filtres appliqués :
     *   • MicrosoftId renseigné  → sans lui, ni présence ni agenda possibles
     *   • compte actif
     *   • MasquerPresence <> 1   → l'opt-out est respecté à la source
     *
     * @return array<int, array{MicrosoftId:string, Email:string}>
     */
    public function getPopulationPresence(): array {
        try {
            $rows = $this->fetchAll(
                "SELECT MicrosoftId, Email FROM Utilisateurs
                 WHERE MicrosoftId IS NOT NULL AND MicrosoftId <> ''
                   AND (Actif IS NULL OR Actif <> 0)
                   AND (MasquerPresence IS NULL OR MasquerPresence <> 1)"
            );
        } catch (\Throwable $e) { return []; }

        $out = [];
        foreach ($rows as $r) {
            $ms = trim((string)($r['MicrosoftId'] ?? ''));
            if ($ms === '') continue;
            $out[] = ['MicrosoftId' => $ms, 'Email' => trim((string)($r['Email'] ?? ''))];
        }
        return $out;
    }

    /** Nombre de personnes ayant explicitement masqué leur présence. */
    public function countPresenceMasquee(): int {
        try {
            $r = $this->fetchOne("SELECT COUNT(*) AS n FROM Utilisateurs
                                  WHERE MasquerPresence = 1 AND MicrosoftId IS NOT NULL AND MicrosoftId <> ''");
            return (int)($r['n'] ?? 0);
        } catch (\Throwable $e) { return 0; }
    }

    /**
     * Identités des personnes ayant masqué leur présence (MasquerPresence = 1).
     *
     * Renvoie MicrosoftId ET Email en minuscules, car l'exclusion doit pouvoir
     * s'appliquer à une population énumérée depuis Entra — où l'on ne dispose
     * pas de l'identifiant local. Sans ça, un opt-out posé dans l'application
     * serait contourné dès qu'on change de source de population.
     *
     * @return array{ms: array<string,true>, mails: array<string,true>}
     */
    public function getIdentitesPresenceMasquee(): array {
        $ms = []; $mails = [];
        try {
            $rows = $this->fetchAll("SELECT MicrosoftId, Email FROM Utilisateurs WHERE MasquerPresence = 1");
            foreach ($rows as $r) {
                $m = trim((string)($r['MicrosoftId'] ?? ''));
                $e = strtolower(trim((string)($r['Email'] ?? '')));
                if ($m !== '') $ms[$m] = true;
                if ($e !== '') $mails[$e] = true;
            }
        } catch (\Throwable $e) { /* table absente : aucun opt-out connu */ }
        return ['ms' => $ms, 'mails' => $mails];
    }

    public function getAnnuairePresenceRefs(array $ids): array {
        if (empty($ids)) return [];
        $ids = array_values(array_unique(array_map('intval', $ids)));
        $ph  = implode(',', array_fill(0, count($ids), '?'));
        $stmt = $this->pdo->prepare(
            "SELECT Id, MicrosoftId, Email FROM Utilisateurs
             WHERE Id IN ($ph) AND (MasquerPresence IS NULL OR MasquerPresence = 0)
               AND (Actif IS NULL OR Actif <> 0)"
        );
        $stmt->execute($ids);
        $out = [];
        foreach ($stmt->fetchAll() as $row) {
            $row = ($this->driver === 'pgsql') ? $this->remapRow($row) : $row;
            $out[(int)$row['Id']] = ['MicrosoftId'=>$row['MicrosoftId'] ?? '', 'Email'=>$row['Email'] ?? ''];
        }
        return $out;
    }
    public function addPlanElement(array $d, string $login=''): int {
        $this->initPlansTables();
        $now = date('Y-m-d H:i:s');
        $coords = is_string($d['coords']??null) ? $d['coords'] : json_encode($d['coords']??[]);
        $this->execute("INSERT INTO PlanElements (EtageId,TypeElement,SousType,Calque,Nom,Couleur,Opacite,Coords,Icone,Description,AfficherAnnuaire,EstPersonne,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (:eid,:type,:stype,:calque,:nom,:couleur,:opacite,:coords,:icone,:desc,:aff,:estp,:ca,:cb,:ua,:ub)", [
            'eid'=>(int)($d['etageId']??0), 'type'=>$d['typeElement']??'point',
            'stype'=>$d['sousType']??'',
            'calque'=>$d['calque']??'Plan',
            'nom'=>$d['nom']??'', 'couleur'=>self::couleurSure($d['couleur']??null),
            'opacite'=>(float)($d['opacite']??0.3), 'coords'=>$coords,
            'icone'=>$d['icone']??'', 'desc'=>$d['description']??'',
            'aff'=> !empty($d['afficherAnnuaire']) ? 1 : 0,
            'estp'=> !empty($d['estPersonne']) ? 1 : 0,
            'ca'=>$now,'cb'=>$login,'ua'=>$now,'ub'=>$login
        ]);
        return $this->lastId();
    }
    public function updatePlanElement(int $id, array $d, string $login=''): void {
        $this->initPlansTables();
        $coords = is_string($d['coords']??null) ? $d['coords'] : json_encode($d['coords']??[]);
        // AfficherAnnuaire n'est mis à jour que s'il est explicitement fourni,
        // pour ne pas le réinitialiser lors d'un simple déplacement/renommage.
        $params = [
            'nom'=>$d['nom']??'', 'stype'=>$d['sousType']??'',
            'calque'=>$d['calque']??'Plan',
            'couleur'=>self::couleurSure($d['couleur']??null),
            'opacite'=>(float)($d['opacite']??0.3), 'coords'=>$coords,
            'icone'=>$d['icone']??'', 'desc'=>$d['description']??'',
            'ua'=>date('Y-m-d H:i:s'),'ub'=>$login,'id'=>$id
        ];
        $setAff = '';
        if (array_key_exists('afficherAnnuaire', $d)) {
            $setAff = ',AfficherAnnuaire=:aff';
            $params['aff'] = !empty($d['afficherAnnuaire']) ? 1 : 0;
        }
        $this->execute("UPDATE PlanElements SET Nom=:nom,SousType=:stype,Calque=:calque,Couleur=:couleur,Opacite=:opacite,Coords=:coords,Icone=:icone,Description=:desc{$setAff},UpdatedAt=:ua,UpdatedBy=:ub WHERE Id=:id", $params);
    }

    /** Rattachement d'une personne à un point (compte lié OU saisie manuelle). */
    public function setPlanElementPersonne(int $id, $refUtilisateurId, $personneData): void {
        $this->initPlansTables();
        $this->execute("UPDATE PlanElements SET RefUtilisateurId=:ref, PersonneData=:pd WHERE Id=:id", [
            'ref' => !empty($refUtilisateurId) ? (int)$refUtilisateurId : null,
            'pd'  => ($personneData !== null && $personneData !== '') ? $personneData : null,
            'id'  => $id
        ]);
    }

    // Renommer un calque (mass update)
    public function renamePlanCalque(int $etageId, string $oldName, string $newName): int {
        $this->initPlansTables();
        $stmt = $this->pdo->prepare("UPDATE PlanElements SET Calque=:new WHERE EtageId=:eid AND Calque=:old");
        $stmt->execute(['new'=>$newName, 'eid'=>$etageId, 'old'=>$oldName]);
        return $stmt->rowCount();
    }
    // Supprimer un calque entier (et tous ses éléments)
    public function deletePlanCalque(int $etageId, string $name): int {
        $this->initPlansTables();
        // Supprimer les liens d'abord
        $this->pdo->prepare("DELETE FROM PlanLiens WHERE ElementId IN (SELECT Id FROM PlanElements WHERE EtageId=:eid AND Calque=:c)")
            ->execute(['eid'=>$etageId, 'c'=>$name]);
        $stmt = $this->pdo->prepare("DELETE FROM PlanElements WHERE EtageId=:eid AND Calque=:c");
        $stmt->execute(['eid'=>$etageId, 'c'=>$name]);
        return $stmt->rowCount();
    }
    public function deletePlanElement(int $id): void {
        $this->initPlansTables();
        $this->pdo->prepare("DELETE FROM PlanLiens WHERE ElementId=:eid")->execute(['eid'=>$id]);
        $this->pdo->prepare("DELETE FROM PlanElements WHERE Id=:id")->execute(['id'=>$id]);
    }

    // ── Liens éléments ↔ biens/équipements ────────────────────────────────────
    public function getAllPlanLiens($elementId=null): array {
        $this->initPlansTables();
        if ($elementId) return $this->fetchAll("SELECT * FROM PlanLiens WHERE ElementId=:eid", ['eid'=>$elementId]);
        return $this->fetchAll("SELECT * FROM PlanLiens ORDER BY ElementId");
    }
    public function addPlanLien(array $d): int {
        $this->initPlansTables();
        $this->execute("INSERT INTO PlanLiens (ElementId,AssetType,AssetId) VALUES (:eid,:type,:aid)", [
            'eid'=>(int)($d['elementId']??0), 'type'=>$d['assetType']??'Bien', 'aid'=>(int)($d['assetId']??0)
        ]);
        return $this->lastId();
    }
    public function deletePlanLien(int $id): void {
        $this->initPlansTables();
        $this->pdo->prepare("DELETE FROM PlanLiens WHERE Id=:id")->execute(['id'=>$id]);
    }

} // end class Database

// ── Initialisation automatique du registre tenant ─────────────────────────────
// config.php a stocké la config DB du tenant courant dans $GLOBALS.
// On la charge ici, après la définition de la classe.
if (!empty($GLOBALS['_gmao_tenant_db_config'])) {
    Database::setTenantConfig($GLOBALS['_gmao_tenant_db_config']);
}

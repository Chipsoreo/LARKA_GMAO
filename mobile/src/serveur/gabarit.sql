-- Schéma SQLite de Larka — GÉNÉRÉ par mobile/outils/extraire-schema.php, ne pas modifier à la main.
-- Larka 4.0.0

CREATE TABLE ArchivesBoite (
                Id INTEGER PRIMARY KEY AUTOINCREMENT,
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
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE ArchivesBordereau (
                Id INTEGER PRIMARY KEY AUTOINCREMENT,
                Type              TEXT NOT NULL,
                Numero            TEXT,
                DateBordereau     TEXT,
                Service           TEXT,
                Description       TEXT,
                NomFichier        TEXT,
                TypeMime          TEXT,
                Taille            INTEGER DEFAULT 0,
                Donnees           TEXT,
                CreatedAt TEXT, CreatedBy TEXT, Statut TEXT DEFAULT 'Attente Archivage', Localisation TEXT, BoiteId INTEGER);
CREATE TABLE ArchivesDossier (
                Id INTEGER PRIMARY KEY AUTOINCREMENT,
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
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE Biens (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Numero TEXT, Famille TEXT DEFAULT 'Mobilier', SousFamille TEXT,
                Statut TEXT DEFAULT 'Commandé', NumeroSerie TEXT, Etat TEXT DEFAULT 'Stock',
                DateCommande TEXT, DateLivraison TEXT, DateSuppression TEXT,
                Prix REAL DEFAULT 0, InfoProduit TEXT, Batiment TEXT, Etage TEXT,
                NumeroBureau TEXT, NomPrenom TEXT, Documents TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, CommentaireSortie TEXT DEFAULT '', DateSortie TEXT, AffecteUserId INTEGER, ChampsPerso TEXT);
CREATE TABLE CompteurEnergie (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Nom TEXT, Type TEXT, Unite TEXT, Site TEXT,
                ContratId INTEGER, NumeroCompteur TEXT, DateInstallation TEXT, Actif INTEGER DEFAULT 1,
                SousCompteurs TEXT, PrixTTC REAL, PrixHT REAL, PrixHP REAL, PrixHC REAL, Abonnement REAL, AbonnementTTC REAL, PrixUnitaireTTC REAL, TVARate REAL, ChauffageR1 REAL, ChauffageR2 REAL, RepartitionPresta TEXT, ChauffageTED TEXT, PuissanceSouscrite REAL, TVAChauffage REAL);
CREATE TABLE Configuration (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Cle TEXT NOT NULL UNIQUE, Valeur TEXT DEFAULT '', Description TEXT);
CREATE TABLE ConnectAlarmes (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PointId INTEGER, RegleId INTEGER, PasserelleId INTEGER,
                Origine VARCHAR(20) DEFAULT 'regle', Code TEXT, Gravite VARCHAR(20), Message TEXT,
                ValeurDeclenchement REAL, Debut VARCHAR(32) NOT NULL, Fin VARCHAR(32),
                Etat VARCHAR(20) DEFAULT 'active', Acquittee INTEGER DEFAULT 0,
                AcquitteePar TEXT, DateAcquittement TEXT, DemandeId INTEGER, Commentaire TEXT);
CREATE TABLE ConnectBatiments (
                BatimentId INTEGER NOT NULL PRIMARY KEY, Reseaux TEXT, MotsCles TEXT,
                UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE ConnectCommandes (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PasserelleId INTEGER NOT NULL, PointId INTEGER,
                Commande VARCHAR(40) NOT NULL, Valeur TEXT,
                Statut VARCHAR(20) DEFAULT 'en_attente', Demandeur TEXT,
                DateDemande VARCHAR(32), DateExecution TEXT, Reponse TEXT);
CREATE TABLE ConnectExclusions (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Type VARCHAR(20) NOT NULL, Valeur TEXT, Nom TEXT,
                CreatedAt TEXT, CreatedBy TEXT);
CREATE TABLE ConnectExecutions (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, LiaisonId INTEGER NOT NULL, Prevue VARCHAR(32) NOT NULL, Executee TEXT,
                Statut VARCHAR(20) NOT NULL, Valeur REAL, ValeurPrecedente REAL, Consommation REAL,
                MesureHorodatage TEXT, ReleveId INTEGER, Message TEXT,
                ValidePar TEXT, DateValidation TEXT);
CREATE TABLE ConnectFichiers (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PasserelleId INTEGER NOT NULL, NomFichier TEXT, Taille INTEGER,
                Empreinte VARCHAR(64), DateFichier TEXT, DateTraitement TEXT,
                Statut VARCHAR(20), NbValeurs INTEGER DEFAULT 0, Message TEXT);
CREATE TABLE ConnectLiaisons (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Nom TEXT, PointId INTEGER NOT NULL,
                Destination VARCHAR(30) DEFAULT 'releve_energie', CibleId INTEGER,
                Coefficient REAL DEFAULT 1, Frequence VARCHAR(20) DEFAULT 'quotidien',
                Heure VARCHAR(5) DEFAULT '23:55', JoursSemaine TEXT, JourMois INTEGER,
                MoisActifs TEXT, ExpressionCron TEXT, ToleranceMinutes INTEGER DEFAULT 15,
                FacteurAnomalie REAL DEFAULT 5, ValidationManuelle INTEGER DEFAULT 0,
                Actif INTEGER DEFAULT 1, ProchaineExecution VARCHAR(32), DerniereExecution TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE ConnectLorawan (
                PasserelleId INTEGER PRIMARY KEY, DevAddr VARCHAR(8), FCntUp INTEGER, FCntDown INTEGER DEFAULT 0,
                DevNonces TEXT, Session TEXT, RejointLe TEXT, DerniereTrame TEXT, Rssi REAL, Snr REAL,
                PasserelleRadio TEXT, Charge TEXT, NbTrames INTEGER DEFAULT 0);
CREATE TABLE ConnectMesures (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PointId INTEGER NOT NULL, Horodatage VARCHAR(32) NOT NULL,
                Valeur REAL, ValeurTexte TEXT, Qualite VARCHAR(20) DEFAULT 'bonne');
CREATE TABLE ConnectPasserelles (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Nom TEXT NOT NULL, Protocole VARCHAR(20) NOT NULL,
                Hote TEXT, Port INTEGER, Identifiant TEXT,
                Parametres TEXT, Secret TEXT,
                IntervalleSecondes INTEGER DEFAULT 60, Actif INTEGER DEFAULT 1,
                BatimentId INTEGER, Description TEXT,
                Etat VARCHAR(20) DEFAULT 'inconnu', DernierContact TEXT, DerniereCollecte TEXT,
                ProchaineCollecte VARCHAR(32), DerniereErreur TEXT, EchecsConsecutifs INTEGER DEFAULT 0,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, Reconnaissance TEXT, ReconDate TEXT, ReconDemandee TEXT);
CREATE TABLE ConnectPoints (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PasserelleId INTEGER NOT NULL, Nom TEXT NOT NULL, Code TEXT,
                Nature VARCHAR(20) DEFAULT 'mesure', Unite TEXT, Adresse TEXT,
                Coefficient REAL DEFAULT 1, Decalage REAL DEFAULT 0, Decimales INTEGER DEFAULT 2,
                BandeMorte REAL DEFAULT 0,
                EcritureAutorisee INTEGER DEFAULT 0, MinEcriture REAL, MaxEcriture REAL,
                EquipementId INTEGER, ElementPlanId INTEGER,
                Actif INTEGER DEFAULT 1, Ordre INTEGER DEFAULT 0,
                DerniereValeur REAL, DerniereValeurTexte TEXT, DerniereQualite VARCHAR(20),
                DerniereLecture TEXT, DernierEnregistrement TEXT, DerniereErreur TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE ConnectRegles (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PointId INTEGER NOT NULL, Nom TEXT, Operateur VARCHAR(20) NOT NULL,
                Seuil REAL, Seuil2 REAL, ValeurTexte TEXT, DelaiMinutes INTEGER DEFAULT 0,
                Gravite VARCHAR(20) DEFAULT 'majeure', CreerDemande INTEGER DEFAULT 1,
                Notifier INTEGER DEFAULT 1, Actif INTEGER DEFAULT 1,
                EnCoursDepuis TEXT, DernierPalier REAL,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE ConnectReleveurs (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Nom TEXT NOT NULL, JetonHash VARCHAR(64), Connexions TEXT, Actif INTEGER DEFAULT 1,
                DernierContact TEXT, DerniereErreur TEXT, Journal TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, Version TEXT, Materiel TEXT);
CREATE TABLE ConnectSessionsVE (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PasserelleId INTEGER NOT NULL, Connecteur INTEGER DEFAULT 1,
                TransactionId INTEGER, Badge TEXT, Debut VARCHAR(32), Fin VARCHAR(32),
                IndexDebutWh REAL, IndexFinWh REAL, EnergieWh REAL, PuissanceMaxW REAL,
                Motif TEXT, Statut VARCHAR(20) DEFAULT 'en_cours', RecuEnDiffere INTEGER DEFAULT 0);
CREATE TABLE Contrats (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Numero TEXT, Societe TEXT NOT NULL, Type TEXT DEFAULT 'Maintenance',
                Description TEXT, Perimetre TEXT, EquipementsIds TEXT,
                DateDebut TEXT, DateFin TEXT, AlerteJoursAvant INTEGER DEFAULT 30,
                MontantAnnuel REAL DEFAULT 0, Frequence TEXT DEFAULT 'Annuelle',
                ContactNom TEXT, ContactTel TEXT, ContactEmail TEXT,
                Statut TEXT DEFAULT 'Actif', Documents TEXT, Commentaire TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, OptionTarifaire TEXT, PuissanceSouscrite REAL, PrixBaseHT REAL, PrixHPHT REAL, PrixHCHT REAL, AbonnementHT REAL, FournisseurEnergie TEXT, Fluide TEXT, HCDebut TEXT, HCFin TEXT, AbonnementTTC REAL, PrixBaseTTC REAL, TVARate REAL, ChauffageR1 REAL, ChauffageR2 REAL, EauAbonnementHT REAL, EauAbonnementTTC REAL, EauTVAAbo REAL, EauPrixM3HT REAL, EauPrixM3TTC REAL, EauTVAM3 REAL, GazAbonnementHT REAL, GazAbonnementTTC REAL, GazTVAAbo REAL, GazPrixM3HT REAL, GazPrixM3TTC REAL, GazTVAM3 REAL, PrixHPTTC REAL, PrixHCTTC REAL, TVAKwh REAL, TVAAbo REAL, HtaHPHS REAL, HtaHPHSTTC REAL, HtaHCHS REAL, HtaHCHSTTC REAL, HtaHPBS REAL, HtaHPBSTTC REAL, HtaHCBS REAL, HtaHCBSTTC REAL, HtaCEE REAL, HtaCEETTC REAL, HtaCapa REAL, HtaCapaTTC REAL, HtaTVALignes TEXT, ReferentClient TEXT, ReferenceContrat TEXT, TypeCompteur TEXT, ContactsJSON TEXT);
CREATE TABLE DeclarationsInventaire (
                Id INTEGER PRIMARY KEY AUTOINCREMENT,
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
                MotifRefus        TEXT, PersonneDeclaree TEXT);
CREATE TABLE DemandesIntervention (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Titre TEXT NOT NULL, Description TEXT, Batiment TEXT, Bureau TEXT,
                Urgence TEXT DEFAULT 'Normale', Statut TEXT DEFAULT 'Nouveau',
                CommentaireAdmin TEXT, UtilisateurId INTEGER, NomDeclarant TEXT,
                DateCreation TEXT, DateTraitement TEXT,
                DelaiRelanceJours INTEGER DEFAULT 7, DateDerniereRelance TEXT, Priorite TEXT DEFAULT 'Normale', EmailDemandeur TEXT DEFAULT '', TelDemandeur TEXT DEFAULT '', PourAutrui INTEGER DEFAULT 0, NomAutrui TEXT DEFAULT '', EmailAutrui TEXT DEFAULT '', TelAutrui TEXT DEFAULT '', Categorie TEXT DEFAULT '', TypeLocalisation TEXT DEFAULT 'Standard', ArchiveData TEXT);
CREATE TABLE Documents (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, EntiteType TEXT NOT NULL, EntiteId INTEGER NOT NULL,
                NomFichier TEXT NOT NULL, TypeMime TEXT, Categorie TEXT DEFAULT 'autre',
                Taille INTEGER DEFAULT 0, Donnees TEXT, DateAjout TEXT, AjoutePar TEXT, SharePointUrl TEXT, SharePointDriveItemId TEXT, SharePointDriveId TEXT, SharePointSiteId TEXT, SharePointLastSync TEXT, CopieLocaleMime TEXT, CopieLocaleDate TEXT, CopieLocalePar TEXT);
CREATE TABLE Equipements (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Numero TEXT, Famille TEXT DEFAULT 'Plomberie', SousFamille TEXT,
                Statut TEXT DEFAULT 'Commandé', NumeroSerie TEXT, Etat TEXT DEFAULT 'Stock',
                DateCommande TEXT, DateLivraison TEXT, DateInstallation TEXT, DateSuppression TEXT,
                Prix REAL DEFAULT 0, InfoProduit TEXT, Marque TEXT, Modele TEXT,
                Fournisseur TEXT, Batiment TEXT, Etage TEXT, NumeroBureau TEXT,
                NomPrenom TEXT, Observations TEXT, Documents TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, CommentaireSortie TEXT DEFAULT '', DateSortie TEXT, ChampsPerso TEXT);
CREATE TABLE FacteurCarboneOfficiel (
        Id INTEGER PRIMARY KEY AUTOINCREMENT,
        Annee INTEGER NOT NULL,
        Type TEXT NOT NULL,
        FacteurCO2 REAL NOT NULL,
        Unite TEXT,
        Source TEXT,
        IdentifiantADEME TEXT,
        NomADEME TEXT,
        Incertitude REAL,
        DateMaj TEXT DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE FacteurCarboneSimple (
        Id INTEGER PRIMARY KEY AUTOINCREMENT,
        IdReseau TEXT NOT NULL DEFAULT '',
        Annee INTEGER NOT NULL,
        Type TEXT NOT NULL,
        FacteurCO2 REAL NOT NULL,
        Unite TEXT,
        Source TEXT,
        NomADEME TEXT,
        Incertitude REAL,
        DateMaj TEXT DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE FacteurMobilite (
        Id INTEGER PRIMARY KEY AUTOINCREMENT,
        Annee         INTEGER NOT NULL,
        Transport     TEXT NOT NULL,
        Co2Acv        REAL,
        Co2HorsConstr REAL,
        Co2Combustion REAL,
        Co2Seul       REAL,
        Source        TEXT,
        DateMaj       TEXT
    );
CREATE TABLE FactureInterventions (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, FactureId INTEGER NOT NULL, InterventionId INTEGER NOT NULL,
                MontantLigne REAL DEFAULT 0, Libelle TEXT DEFAULT '');
CREATE TABLE Factures (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Numero TEXT, TypeBudget TEXT DEFAULT '',
                NumeroEJ TEXT DEFAULT '', DateEJ TEXT,
                MontantHT REAL DEFAULT 0, MontantTTC REAL DEFAULT 0,
                Fournisseur TEXT DEFAULT '', DateFacture TEXT,
                Commentaire TEXT DEFAULT '',
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, ChorusId TEXT DEFAULT '', DateServiceFait TEXT, ServiceFaitPar TEXT DEFAULT '', ServiceFaitMotif TEXT DEFAULT '');
CREATE TABLE GestionMateriel (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, AssetType TEXT, AssetId INTEGER, NumeroImmo TEXT, CompteImmo TEXT,
                Exercice TEXT, BonDeCommande TEXT, DateMiseEnService TEXT, NumeroMandat TEXT,
                DateAchat TEXT, ValeurAchat REAL, ValeurVenale REAL,
                DureeAmortissement INTEGER, MontantDuMarche REAL, DateBascule TEXT,
                AnnualiteAmortissement REAL DEFAULT 0, DepreciationTotal REAL DEFAULT 0, DateCalculDepreciation TEXT, User7 TEXT, Item TEXT, EstCloture INTEGER DEFAULT 0, DateCloture TEXT, MotifCloture TEXT DEFAULT '', ClotureParLogin TEXT);
CREATE TABLE HistoriqueSuppression (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, TableSource TEXT, IdOriginal INTEGER, Numero TEXT, Description TEXT,
                DateSuppression TEXT, SupprimeParLogin TEXT);
CREATE TABLE IntervDevisLignes (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, InterventionId INTEGER NOT NULL,
                NumeroDevis TEXT DEFAULT '',
                MontantHT REAL DEFAULT 0,
                MontantTTC REAL DEFAULT 0,
                Accepte TEXT DEFAULT '',
                Raison TEXT DEFAULT '',
                DateReception TEXT DEFAULT '');
CREATE TABLE IntervStockLignes (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, InterventionId INTEGER NOT NULL, StockId INTEGER NOT NULL,
                Quantite INTEGER NOT NULL DEFAULT 1, PrixUnitaire REAL DEFAULT 0,
                Description TEXT, DateConsommation TEXT);
CREATE TABLE Interventions (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Numero TEXT, Type TEXT DEFAULT 'Préventive', Priorite TEXT,
                TypeLiaison TEXT DEFAULT 'Equipement', BienId INTEGER, EquipementsIds TEXT,
                ContratId INTEGER, SocieteManuelle TEXT, Description TEXT,
                DateRealisation TEXT, DureeHeures REAL DEFAULT 0, Montant REAL DEFAULT 0,
                EstRecurrente INTEGER DEFAULT 0, Recurrence TEXT, DateProchaine TEXT,
                InterventionParentId INTEGER, Statut TEXT DEFAULT 'Planifiée',
                Commentaire TEXT, Documents TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, MontantPieces REAL DEFAULT 0, MontantMainOeuvre REAL DEFAULT 0, DateValidation TEXT, DateArchivage TEXT, DemandeId INTEGER, Statut2 TEXT DEFAULT 'Planifiée', AgentNom TEXT DEFAULT '', AgentPrenom TEXT DEFAULT '', AgentTel TEXT DEFAULT '', AgentEmail TEXT DEFAULT '', DateDemande TEXT, DateIntervention TEXT, RelanceChamp TEXT DEFAULT '', RelanceDate TEXT, TypeBudget TEXT DEFAULT '', DateEnvoiMail TEXT, CodeNumeroDemande TEXT DEFAULT '', MontantHT REAL DEFAULT 0, NotesJSON TEXT DEFAULT '[]', DelaiAffichageDashboard INTEGER DEFAULT 0, HistoriqueModifDates TEXT DEFAULT '[]', SansSuiviAdmin INTEGER DEFAULT 0, PlanId INTEGER, Lieu TEXT, ChampsPerso TEXT, OrigineSuiviAdmin TEXT DEFAULT '');
CREATE TABLE Listes (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Categorie TEXT NOT NULL, Valeur TEXT NOT NULL,
                Ordre INTEGER DEFAULT 0, Actif INTEGER DEFAULT 1, Obligatoire INTEGER DEFAULT 0, SaisieLibre INTEGER DEFAULT 0);
CREATE TABLE MobiliteCarbone (
                Id INTEGER PRIMARY KEY AUTOINCREMENT,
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
                UpdatedAt         TEXT, FacteurCO2HorsConstr REAL DEFAULT 0, FacteurCO2Combustion REAL DEFAULT 0, FacteurCO2Seul REAL DEFAULT 0, Annee INTEGER);
CREATE TABLE NotesInfo (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Message TEXT NOT NULL, Actif INTEGER DEFAULT 1,
                DateCreation TEXT, CreePar TEXT);
CREATE TABLE PlanBatiments (
            Id INTEGER PRIMARY KEY AUTOINCREMENT, Nom TEXT NOT NULL, Adresse TEXT, Couleur TEXT DEFAULT '#3b82f6',
            Latitude REAL, Longitude REAL,
            CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE PlanElements (
            Id INTEGER PRIMARY KEY AUTOINCREMENT, EtageId INTEGER NOT NULL, TypeElement TEXT NOT NULL,
            SousType TEXT DEFAULT '',
            Calque TEXT DEFAULT 'Plan',
            Nom TEXT, Couleur TEXT DEFAULT '#3b82f6', Opacite REAL DEFAULT 0.3,
            Coords TEXT, Icone TEXT, Description TEXT, AfficherAnnuaire INTEGER DEFAULT 0,
            CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, RefUtilisateurId INTEGER, PersonneData TEXT, EstPersonne INTEGER DEFAULT 0);
CREATE TABLE PlanEtages (
            Id INTEGER PRIMARY KEY AUTOINCREMENT, BatimentId INTEGER NOT NULL, Nom TEXT NOT NULL, Niveau INTEGER DEFAULT 0,
            FondImage TEXT, FondLargeur INTEGER DEFAULT 1000, FondHauteur INTEGER DEFAULT 700,
            Echelle REAL DEFAULT 0.05, RefMetre TEXT, TailleMarqueurs REAL DEFAULT 1,
            CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT);
CREATE TABLE PlanLiens (
            Id INTEGER PRIMARY KEY AUTOINCREMENT, ElementId INTEGER NOT NULL, AssetType TEXT NOT NULL,
            AssetId INTEGER NOT NULL);
CREATE TABLE PlansMaintenance (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Numero TEXT, Nature TEXT NOT NULL DEFAULT 'Préventive', Titre TEXT NOT NULL,
                Description TEXT, Annee INTEGER, Periodicite TEXT DEFAULT 'Personnalisée',
                TypeLiaison TEXT DEFAULT 'Bien', BienId INTEGER, EquipementsIds TEXT,
                ContratId INTEGER, SocieteManuelle TEXT,
                ModePrix TEXT DEFAULT 'passage', PrixPassage REAL DEFAULT 0, PrixGlobal REAL DEFAULT 0,
                DelaiAffichage INTEGER DEFAULT 30, Statut TEXT DEFAULT 'Actif', Commentaire TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, Lieu TEXT);
CREATE TABLE PushSubscriptions (
                Id INTEGER PRIMARY KEY AUTOINCREMENT,
                UserId            INTEGER NOT NULL,
                Endpoint          TEXT NOT NULL,
                P256dh            TEXT NOT NULL,
                Auth              TEXT NOT NULL,
                Platform          TEXT DEFAULT 'unknown',
                UserAgent         TEXT,
                CreatedAt         TEXT,
                LastUsedAt        TEXT,
                UNIQUE(Endpoint));
CREATE TABLE ReleverEnergie (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, CompteurId INTEGER, Date TEXT, Type TEXT,
                IndexDebut REAL, IndexFin REAL, Consommation REAL, Montant REAL,
                Fournisseur TEXT, NumeroFacture TEXT, Commentaire TEXT,
                SaisieParLogin TEXT, DateSaisie TEXT,
                DetailSousCompteurs TEXT, PeriodeDebut TEXT, PeriodeFin TEXT, ModeFacture TEXT, DetailHTA TEXT, DetailChauffage TEXT, PlagesAvance TEXT, Carbone REAL, MontantHT REAL, PrixUnitHT REAL, TVAReleve REAL, TVA REAL);
CREATE TABLE ReseauChaleur (
        Id INTEGER PRIMARY KEY AUTOINCREMENT,
        IdReseau TEXT NOT NULL,
        Nom TEXT,
        Commune TEXT,
        Gestionnaire TEXT,
        CO2 REAL,
        CO2ACV REAL,
        TauxEnRR REAL,
        DateMaj TEXT DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE Stock (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Reference TEXT, Designation TEXT NOT NULL, Categorie TEXT,
                Quantite INTEGER DEFAULT 0, SeuilAlerte INTEGER DEFAULT 5,
                PrixUnitaire REAL DEFAULT 0, Emplacement TEXT, Fournisseur TEXT,
                CreatedAt TEXT, CreatedBy TEXT, UpdatedAt TEXT, UpdatedBy TEXT, Source TEXT DEFAULT 'Achat', ContratId INTEGER, Marque TEXT DEFAULT '', Modele TEXT DEFAULT '', TypeArticle TEXT DEFAULT '', FamilleLien TEXT, ChampsPerso TEXT);
CREATE TABLE Utilisateurs (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, Nom TEXT NOT NULL, Prenom TEXT NOT NULL,
                Login TEXT NOT NULL UNIQUE, MotDePasse TEXT NOT NULL,
                Role TEXT DEFAULT 'Demandeur', Provider TEXT DEFAULT 'local',
                DateCreation TEXT, Actif INTEGER DEFAULT 1, AccesLecture TEXT DEFAULT '', ResetToken TEXT, ResetTokenExpiry TEXT, Email TEXT, Tel TEXT, Service TEXT DEFAULT '', Poste TEXT DEFAULT '', MicrosoftId TEXT DEFAULT '', PhotoUrl TEXT DEFAULT '', OfficeLocation TEXT DEFAULT '', CompanyName TEXT DEFAULT '', ManagerName TEXT DEFAULT '', TelMobile TEXT DEFAULT '', TelPro TEXT DEFAULT '', MustChangePassword INTEGER DEFAULT 0, PartagePresencePlan INTEGER DEFAULT 0, MasquerPresence INTEGER DEFAULT 0);
CREATE INDEX idx_calarmes_etat ON ConnectAlarmes(Etat);
CREATE INDEX idx_calarmes_point ON ConnectAlarmes(PointId);
CREATE INDEX idx_ccmd_statut ON ConnectCommandes(Statut);
CREATE INDEX idx_cexec_liaison ON ConnectExecutions(LiaisonId, Prevue);
CREATE INDEX idx_cfich_passerelle ON ConnectFichiers(PasserelleId, Empreinte);
CREATE INDEX idx_cmes_point_horo ON ConnectMesures(PointId, Horodatage);
CREATE INDEX idx_cpoints_passerelle ON ConnectPoints(PasserelleId);
CREATE INDEX idx_cregles_point ON ConnectRegles(PointId);
CREATE INDEX idx_csess_passerelle ON ConnectSessionsVE(PasserelleId, Statut);
CREATE INDEX idx_demande_demandeur ON DemandesIntervention(EmailDemandeur);
CREATE INDEX idx_demande_statut    ON DemandesIntervention(Statut);
CREATE INDEX idx_doc_entite ON Documents(EntiteType, EntiteId);
CREATE INDEX idx_factint_facture ON FactureInterventions(FactureId);
CREATE INDEX idx_factint_interv  ON FactureInterventions(InterventionId);
CREATE UNIQUE INDEX idx_fco_annee_type ON FacteurCarboneOfficiel(Annee, Type);
CREATE UNIQUE INDEX idx_fcs_annee_type ON FacteurCarboneSimple(Annee, Type);
CREATE UNIQUE INDEX idx_fmob_annee_transport ON FacteurMobilite(Annee, Transport);
CREATE INDEX idx_interv_agent     ON Interventions(AgentNom, AgentPrenom);
CREATE INDEX idx_interv_bien      ON Interventions(BienId);
CREATE INDEX idx_interv_demande   ON Interventions(DemandeId);
CREATE INDEX idx_interv_statut    ON Interventions(Statut);
CREATE INDEX idx_push_endpoint ON PushSubscriptions(Endpoint);
CREATE INDEX idx_push_userid   ON PushSubscriptions(UserId);
CREATE UNIQUE INDEX idx_reseau_id ON ReseauChaleur(IdReseau);
CREATE INDEX idx_utilisateurs_email ON Utilisateurs(Email);
CREATE INDEX idx_utilisateurs_login ON Utilisateurs(Login);

-- Données de départ
INSERT INTO "Configuration" ("Id", "Cle", "Valeur", "Description") VALUES (1, 'domaines_autorises', '', 'Domaines email autorisés séparés par virgule.');
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (1, 'FamilleBien', 'Mobilier', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (2, 'FamilleBien', 'Informatique', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (3, 'FamilleBien', 'Electromenager', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (4, 'FamilleBien', 'Autre', 4, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (5, 'SousFamilleBien', 'Bureau', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (6, 'SousFamilleBien', 'Chaise', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (7, 'SousFamilleBien', 'Ordinateur', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (8, 'SousFamilleBien', 'Ecran', 4, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (9, 'FamilleEquipement', 'Plomberie', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (10, 'FamilleEquipement', 'Electricite', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (11, 'FamilleEquipement', 'CVC', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (12, 'FamilleEquipement', 'SSI', 4, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (13, 'SousFamilleEquipement', 'Robinetterie', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (14, 'SousFamilleEquipement', 'Tableau electrique', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (15, 'SousFamilleEquipement', 'Climatisation', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (16, 'SousFamilleEquipement', 'Detecteur incendie', 4, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (17, 'CategorieStock', 'Piece', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (18, 'CategorieStock', 'Consommable', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (19, 'CategorieStock', 'Outillage', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (20, 'StatutBien', 'Commande', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (21, 'StatutBien', 'Livre', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (22, 'EtatAsset', 'Stock', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (23, 'EtatAsset', 'Utilise', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (24, 'EtatAsset', 'Jete/Recycle', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (25, 'EtatAsset', 'Don/Vendu', 4, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (26, 'StatutEquipement', 'Commande', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (27, 'StatutEquipement', 'Livre', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (28, 'StatutEquipement', 'Installe', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (29, 'StatutIntervention', 'Planifiée', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (30, 'StatutIntervention', 'En cours', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (31, 'StatutIntervention', 'Réalisée', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (32, 'TypeIntervention', 'Curative', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (33, 'TypeIntervention', 'Divers', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (34, 'PrioriteIntervention', 'Basse', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (35, 'PrioriteIntervention', 'Normale', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (36, 'PrioriteIntervention', 'Urgente', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (37, 'StatutContrat', 'Actif', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (38, 'StatutContrat', 'Expire', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (39, 'StatutContrat', 'Resilie', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (40, 'TypeContrat', 'Maintenance', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (41, 'TypeContrat', 'Controle reglementaire', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (42, 'TypeContrat', 'Location', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (43, 'TypeContrat', 'Energie', 4, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (44, 'TypeContrat', 'Autre', 5, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (45, 'Batiment', 'Bâtiment A', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (46, 'Batiment', 'Bâtiment B', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (47, 'Batiment', 'Bâtiment C', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (48, 'CategorieDemande', 'Plomberie', 1, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (49, 'CategorieDemande', 'Électricité', 2, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (50, 'CategorieDemande', 'Serrurerie', 3, 1, 0, 0);
INSERT INTO "Listes" ("Id", "Categorie", "Valeur", "Ordre", "Actif", "Obligatoire", "SaisieLibre") VALUES (51, 'CategorieDemande', 'Autre', 4, 1, 0, 0);

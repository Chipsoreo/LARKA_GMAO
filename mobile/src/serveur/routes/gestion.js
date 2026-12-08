// Porte api/routes/gestion.php : gestion du matériel, utilisateurs, historique,
// demandes, listes, notes, configuration.
// Non repris (sans objet sans serveur) : sauvegardes automatiques, réglages du
// serveur, Légifrance, test SMTP, envoi de retours.
import { filtrerConfigUrgences } from './urgences.js';
import { ErreurApi, NON_TRAITE, hacher, alea, entier, decimal, vide, texte, aujourdhui, maintenant } from '../noyau.js';

const GEST = ['Admin', 'Gestionnaire'];
const arrondi2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export default function (s) {
  const db = s.db;

  // ── Gestion du matériel (immobilisations) ─────────────────────────────────
  function calcAnnualite(valeurAchat, duree) { return (valeurAchat <= 0 || duree <= 0) ? 0 : arrondi2(valeurAchat / duree); }
  function calcDepreciation(annualite, debut, calcul, valeurAchat) {
    if (annualite <= 0 || valeurAchat <= 0 || vide(debut)) return 0;
    const d0 = new Date(String(debut).slice(0, 10) + 'T00:00:00Z'), d1 = new Date(String(calcul || aujourdhui()).slice(0, 10) + 'T00:00:00Z');
    if (isNaN(d0) || isNaN(d1) || d1 < d0) return 0;
    const jours = Math.floor((d1 - d0) / 86400000);
    return arrondi2(Math.min(annualite * (jours / 365.25), valeurAchat));
  }
  function mapGestionMateriel(c) {
    const p = {
      assetType: c.assetType ?? '', assetId: entier(c.assetId), numeroImmo: c.numeroImmo ?? '', compteImmo: c.compteImmo ?? '',
      exercice: c.exercice ?? '', bonDeCommande: c.bonDeCommande ?? '',
      dateMiseEnService: !vide(c.dateMiseEnService) ? c.dateMiseEnService : null, numeroMandat: c.numeroMandat ?? '',
      dateAchat: !vide(c.dateAchat) ? c.dateAchat : null,
      valeurAchat: c.valeurAchat != null ? decimal(c.valeurAchat) : 0, valeurVenale: c.valeurVenale != null ? decimal(c.valeurVenale) : 0,
      dureeAmortissement: c.dureeAmortissement != null ? entier(c.dureeAmortissement) : 0,
      montantDuMarche: c.montantDuMarche != null ? decimal(c.montantDuMarche) : 0,
      dateBascule: !vide(c.dateBascule) ? c.dateBascule : null,
      dateCalculDepreciation: !vide(c.dateCalculDepreciation) ? c.dateCalculDepreciation : aujourdhui(),
      user7: c.user7 ?? c.User7 ?? '', item: c.item ?? c.Item ?? '',
      estCloture: entier(c.estCloture ?? c.EstCloture ?? 0), dateCloture: !vide(c.dateCloture) ? c.dateCloture : null,
      motifCloture: c.motifCloture ?? c.MotifCloture ?? '',
    };
    p.annualite = calcAnnualite(p.valeurAchat, p.dureeAmortissement);
    p.depreciationTotal = calcDepreciation(p.annualite, p.dateBascule || p.dateMiseEnService || p.dateAchat, p.dateCalculDepreciation, p.valeurAchat);
    return p;
  }
  const SORTI = ['Jete/Recycle', 'Don/Vendu'];
  s.route('gestion_materiel', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, ['Admin', 'Gestionnaire', 'Visionneur'], 'gestion_materiel');
    if (c.methode === 'GET') {
      return db.fetchAll(`SELECT c.*,
                COALESCE(b.Numero, e.Numero) AS AssetNumero,
                COALESCE(b.InfoProduit, e.Marque || ' ' || e.Modele) AS AssetLabel,
                COALESCE(b.Etat, e.Etat) AS AssetEtat,
                COALESCE(b.CommentaireSortie, e.CommentaireSortie) AS AssetCommentaireSortie,
                COALESCE(b.CreatedAt, e.CreatedAt) AS AssetCreatedAt,
                COALESCE(b.CreatedBy, e.CreatedBy) AS AssetCreatedBy,
                COALESCE(b.UpdatedAt, e.UpdatedAt) AS AssetUpdatedAt,
                COALESCE(b.UpdatedBy, e.UpdatedBy) AS AssetUpdatedBy
         FROM GestionMateriel c
         LEFT JOIN Biens b ON c.AssetType='Bien' AND c.AssetId=b.Id
         LEFT JOIN Equipements e ON c.AssetType='Equipement' AND c.AssetId=e.Id
         ORDER BY c.Exercice DESC, c.NumeroImmo`);
    }
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      db.execute(`INSERT INTO GestionMateriel (AssetType,AssetId,NumeroImmo,CompteImmo,Exercice,BonDeCommande,DateMiseEnService,NumeroMandat,DateAchat,ValeurAchat,ValeurVenale,DureeAmortissement,MontantDuMarche,DateBascule,AnnualiteAmortissement,DepreciationTotal,DateCalculDepreciation,User7,Item,EstCloture,DateCloture,MotifCloture)
         VALUES (:assetType,:assetId,:numeroImmo,:compteImmo,:exercice,:bonDeCommande,:dateMiseEnService,:numeroMandat,:dateAchat,:valeurAchat,:valeurVenale,:dureeAmortissement,:montantDuMarche,:dateBascule,:annualite,:depreciationTotal,:dateCalculDepreciation,:user7,:item,:estCloture,:dateCloture,:motifCloture)`, mapGestionMateriel(c.body()));
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') {
      db.execute(`UPDATE GestionMateriel SET AssetType=:assetType,AssetId=:assetId,NumeroImmo=:numeroImmo,CompteImmo=:compteImmo,Exercice=:exercice,BonDeCommande=:bonDeCommande,DateMiseEnService=:dateMiseEnService,NumeroMandat=:numeroMandat,DateAchat=:dateAchat,ValeurAchat=:valeurAchat,ValeurVenale=:valeurVenale,DureeAmortissement=:dureeAmortissement,MontantDuMarche=:montantDuMarche,DateBascule=:dateBascule,AnnualiteAmortissement=:annualite,DepreciationTotal=:depreciationTotal,DateCalculDepreciation=:dateCalculDepreciation,User7=:user7,Item=:item,EstCloture=:estCloture,DateCloture=:dateCloture,MotifCloture=:motifCloture WHERE Id=:id`,
        { ...mapGestionMateriel(c.body()), id: c.id });
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      const l = db.fetchOne("SELECT COALESCE(b.Etat, e.Etat) AS AssetEtat FROM GestionMateriel c LEFT JOIN Biens b ON c.AssetType='Bien' AND c.AssetId=b.Id LEFT JOIN Equipements e ON c.AssetType='Equipement' AND c.AssetId=e.Id WHERE c.Id=:id", { id: c.id });
      if (!l || !SORTI.includes(l.AssetEtat ?? '')) throw new ErreurApi("Impossible de supprimer : l'actif n'est pas sorti du parc.", 403);
      db.execute('DELETE FROM GestionMateriel WHERE Id = :id', { id: c.id });
      return 'OK';
    }
    return NON_TRAITE;
  });
  s.route('gestion_materiel_cloturer', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée : cette action modifie des données (POST requis).', 405);
    const b = c.body();
    db.execute('UPDATE GestionMateriel SET EstCloture=1, DateCloture=:date, MotifCloture=:motif, ClotureParLogin=:login WHERE Id=:id',
      { date: aujourdhui(), motif: b.motif ?? '', login: user.Login ?? '', id: entier(b.id) });
    return 'OK';
  });

  // ── Utilisateurs ──────────────────────────────────────────────────────────
  const COLS_UTIL = 'Id, Nom, Prenom, Login, Email, Tel, TelMobile, TelPro, Service, Poste, Role, Provider, DateCreation, Actif, MicrosoftId, PhotoUrl, OfficeLocation, CompanyName, ManagerName';
  const tousUtilisateurs = () => db.fetchAll(`SELECT ${COLS_UTIL}, AccesLecture FROM Utilisateurs ORDER BY Nom`);
  function setAccesLecture(id, modules) {
    let v = '';
    if (Array.isArray(modules)) v = JSON.stringify(modules.filter(m => typeof m === 'string'));
    else if (typeof modules === 'string' && modules !== '') { try { const d = JSON.parse(modules); if (Array.isArray(d)) v = JSON.stringify(d.filter(m => typeof m === 'string')); } catch (_) { /* valeur ignorée */ } }
    db.execute('UPDATE Utilisateurs SET AccesLecture = :v WHERE Id = :id', { v, id });
  }
  s.route('utilisateurs_liste', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireAuth();
    return tousUtilisateurs().map(u => ({ Id: u.Id, Nom: u.Nom, Prenom: u.Prenom, Login: u.Login, Role: u.Role, Actif: u.Actif ?? 1 }));
  });
  s.route('utilisateurs', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode === 'GET') return tousUtilisateurs();
    const u = c.body();
    if (c.methode === 'POST') {
      db.execute('INSERT INTO Utilisateurs (Nom, Prenom, Login, Email, Tel, Service, Poste, MotDePasse, Role, Provider, DateCreation, Actif) VALUES (:nom, :prenom, :login, :email, :tel, :service, :poste, :pwd, :role, :provider, :date, 1)',
        { nom: u.nom, prenom: u.prenom, login: u.login, email: u.email ?? '', tel: u.tel ?? '', service: u.service ?? '', poste: u.poste ?? '',
          pwd: hacher(!vide(u.motDePasse) ? u.motDePasse : alea(16)), role: u.role, provider: u.provider ?? 'local', date: aujourdhui() });
      const id = db.lastId();
      if (id > 0 && 'accesLecture' in u) setAccesLecture(id, u.accesLecture);
      return { id };
    }
    if (c.methode === 'PUT') {
      const p = { nom: u.nom, prenom: u.prenom, login: u.login, email: u.email ?? '', tel: u.tel ?? '', service: u.service ?? '', poste: u.poste ?? '', role: u.role, provider: u.provider ?? 'local', actif: entier(u.actif ?? 1), id: c.id };
      if (!vide(u.motDePasse)) db.execute('UPDATE Utilisateurs SET Nom=:nom,Prenom=:prenom,Login=:login,Email=:email,Tel=:tel,Service=:service,Poste=:poste,MotDePasse=:pwd,Role=:role,Provider=:provider,Actif=:actif WHERE Id=:id', { ...p, pwd: hacher(u.motDePasse) });
      else db.execute('UPDATE Utilisateurs SET Nom=:nom,Prenom=:prenom,Login=:login,Email=:email,Tel=:tel,Service=:service,Poste=:poste,Role=:role,Provider=:provider,Actif=:actif WHERE Id=:id', p);
      if ('accesLecture' in u) setAccesLecture(c.id, u.accesLecture);
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      if (c.id === user.Id) throw new ErreurApi('Impossible de supprimer son propre compte.');
      db.execute('DELETE FROM Utilisateurs WHERE Id = :id', { id: c.id });
      return 'OK';
    }
    return NON_TRAITE;
  });
  s.route('mes_acces_lecture', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    return { modules: user.Role === 'Demandeur' ? s.accesLecture(user) : [] };
  });

  // ── Historique des suppressions ───────────────────────────────────────────
  s.route('historique', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, ['Admin', 'Gestionnaire', 'Visionneur']);
    return db.fetchAll('SELECT * FROM HistoriqueSuppression ORDER BY DateSuppression DESC');
  });

  // ── Demandes d'intervention ───────────────────────────────────────────────
  function toutesDemandes(user) {
    const sql = "SELECT d.*, u.Prenom || ' ' || u.Nom AS NomDeclarant FROM DemandesIntervention d LEFT JOIN Utilisateurs u ON d.UtilisateurId=u.Id";
    if (['Admin', 'Gestionnaire', 'Visionneur', 'Technicien'].includes(user.Role)) {
      return db.fetchAll(sql + " ORDER BY CASE d.Statut WHEN 'Nouveau' THEN 0 WHEN 'Relancé' THEN 1 WHEN 'En cours' THEN 2 ELSE 3 END, d.DateCreation DESC");
    }
    return db.fetchAll(sql + ' WHERE d.UtilisateurId=:uid ORDER BY d.DateCreation DESC', { uid: user.Id });
  }
  function normaliserArchiveData(brut) {
    if (brut === null || brut === undefined || brut === '') return null;
    let a = brut;
    if (typeof a !== 'object') { try { a = JSON.parse(String(brut)); } catch (_) { return null; } }
    if (!a || typeof a !== 'object') return null;
    const propre = (v) => {
      if (v === null || typeof v === 'object' || v === undefined) return null;
      // eslint-disable-next-line no-control-regex
      const t = String(v).replace(/[\x00-\x1F\x7F]/g, ' ').trim();
      return t === '' ? null : [...t].slice(0, 300).join('');
    };
    const o = {};
    if (['Archivage', 'Desarchivage'].includes(a.prestaArchive)) o.prestaArchive = a.prestaArchive;
    if (typeof a.dateSolde === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.dateSolde)) o.dateSolde = a.dateSolde;
    for (const k of ['nbDossiers', 'serviceArchive', 'periodeArchive', 'duaArchive', 'numeroDossierArch', 'nomPrenomArch', 'numeroBoiteArch', 'mandatArch']) {
      if (k in a) { const v = propre(a[k]); if (v !== null) o[k] = v; }
    }
    if (Array.isArray(a.numerosDossiers)) {
      const nums = a.numerosDossiers.slice(0, 100).map(propre).filter(v => v !== null);
      if (nums.length) o.numerosDossiers = nums;
    }
    return Object.keys(o).length ? JSON.stringify(o) : null;
  }
  s.route('demandes', (c) => {
    const user = s.requireAuth();
    if (c.methode === 'GET' && 'apercu' in c.q) {
      const n = Math.max(1, Math.min(50, entier(c.q.apercu)));
      const tech = [], arch = [];
      for (const d of toutesDemandes(user)) {
        if (['Traité', 'Refusé'].includes(d.Statut)) continue;
        if (d.TypeLocalisation === 'Archive') { if (arch.length < n) arch.push(d); }
        else if (tech.length < n) tech.push(d);
        if (tech.length >= n && arch.length >= n) break;
      }
      return [...tech, ...arch];
    }
    if (c.methode === 'GET') return toutesDemandes(user);
    if (c.methode === 'POST') {
      const d = c.body();
      db.execute("INSERT INTO DemandesIntervention (Titre,Description,Batiment,Bureau,Urgence,Statut,UtilisateurId,NomDeclarant,DateCreation,EmailDemandeur,TelDemandeur,PourAutrui,NomAutrui,EmailAutrui,TelAutrui,TypeLocalisation,ArchiveData) VALUES (:titre,:description,:batiment,:bureau,:urgence,'Nouveau',:uid,:nom,:date,:email,:tel,:pourAutrui,:nomAutrui,:emailAutrui,:telAutrui,:typeLoc,:archData)",
        { titre: d.titre ?? '', description: d.description ?? '', batiment: d.batiment ?? '', bureau: d.bureau ?? '', urgence: d.urgence ?? 'Normale',
          uid: user.Id, nom: (user.Prenom ?? '') + ' ' + (user.Nom ?? ''), date: maintenant(),
          email: d.emailDemandeur ?? user.Login ?? '', tel: d.telDemandeur ?? '',
          pourAutrui: entier(d.pourAutrui ?? 0), nomAutrui: d.nomAutrui ?? '', emailAutrui: d.emailAutrui ?? '', telAutrui: d.telAutrui ?? '',
          typeLoc: d.typeLocalisation ?? 'Standard', archData: normaliserArchiveData(d.archiveData ?? null) });
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') {
      const b = c.body();
      if ((b.action ?? '') === 'relancer') {
        const d = c.id ? db.fetchOne('SELECT UtilisateurId, Statut, DelaiRelanceJours, DateDerniereRelance, DateCreation FROM DemandesIntervention WHERE Id = :id', { id: c.id }) : null;
        if (!d || entier(d.UtilisateurId) !== entier(user.Id ?? -1)) throw new ErreurApi('Demande introuvable.', 404);
        if (!['Nouveau', 'En cours', 'Relancé'].includes(d.Statut ?? '')) throw new ErreurApi('Cette demande est close : elle ne peut plus être relancée.', 409);
        const delai = Math.max(1, entier(d.DelaiRelanceJours ?? 7) || 7);
        const ref = Date.parse(String(d.DateDerniereRelance || d.DateCreation || '').replace(' ', 'T')) || 0;
        if (ref && (Date.now() - ref) < delai * 86400000) throw new ErreurApi(`Relance possible ${delai} jour(s) après la création ou la dernière relance.`, 409);
        db.execute("UPDATE DemandesIntervention SET Statut='Relancé', DateDerniereRelance=:date WHERE Id=:id", { date: maintenant(), id: c.id });
        return 'OK';
      }
      s.requireRole(user, GEST);
      let sets = 'Statut=:statut, CommentaireAdmin=:commentaire, DateTraitement=:date';
      const p = { statut: b.statut ?? 'Nouveau', commentaire: b.commentaire ?? '', date: maintenant(), id: c.id };
      // Urgence et délai : seulement s'ils sont envoyés (l'archivage n'envoie que statut et commentaire).
      if ('urgence' in b) { sets += ', Urgence=:urgence'; p.urgence = b.urgence ?? 'Normale'; }
      if ('delaiRelanceJours' in b) { sets += ', DelaiRelanceJours=:delai'; p.delai = Math.min(730, Math.max(1, entier(b.delaiRelanceJours ?? 7))); }
      if (b.categorie != null) { sets += ', Categorie=:categorie'; p.categorie = b.categorie; }
      if (b.titre != null && b.titre !== '') { sets += ', Titre=:titre'; p.titre = b.titre; }
      if (b.description != null) { sets += ', Description=:descr'; p.descr = b.description; }
      if (b.batiment != null) { sets += ', Batiment=:batiment'; p.batiment = b.batiment; }
      if (b.bureau != null) { sets += ', Bureau=:bureau'; p.bureau = b.bureau; }
      db.execute(`UPDATE DemandesIntervention SET ${sets} WHERE Id=:id`, p);
      return 'OK';
    }
    return NON_TRAITE;
  });
  s.route('demandes_count', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    if (!GEST.includes(user.Role ?? '')) {
      const n = entier(db.valeur("SELECT COUNT(*) AS n FROM DemandesIntervention WHERE UtilisateurId = :u AND Statut IN ('Traité','Refusé','Terminée')", { u: entier(user.Id) }));
      return { tech: 0, archive: 0, total: 0, mesReponses: n };
    }
    const actif = "Statut NOT IN ('Traité','Refusé')";
    const tech = entier(db.valeur(`SELECT COUNT(*) FROM DemandesIntervention WHERE ${actif} AND (TypeLocalisation IS NULL OR TypeLocalisation != 'Archive')`));
    const archive = entier(db.valeur(`SELECT COUNT(*) FROM DemandesIntervention WHERE ${actif} AND TypeLocalisation = 'Archive'`));
    const stock = entier(db.valeur('SELECT COUNT(*) FROM Stock WHERE Quantite <= SeuilAlerte'));
    const contrats = entier(db.valeur("SELECT COUNT(*) FROM Contrats WHERE Statut='Actif' AND DateFin IS NOT NULL AND DateFin != '' AND DateFin <= date('now','+30 days') AND DateFin >= date('now')"));
    return { tech, archive, total: tech + archive, count: tech + archive, stockAlerte: stock, contratsAlerte: contrats };
  });

  // ── Listes déroulantes ────────────────────────────────────────────────────
  const getConfig = (cle) => { const l = db.fetchOne('SELECT Valeur FROM Configuration WHERE Cle = :cle', { cle }); return (l && l.Valeur) ?? ''; };
  const setConfig = (cle, val) => db.execute('INSERT INTO Configuration (Cle, Valeur) VALUES (:cle, :val) ON CONFLICT(Cle) DO UPDATE SET Valeur = excluded.Valeur', { cle, val: String(val ?? '') });
  s.getConfig = getConfig; s.setConfig = setConfig;
  function reglagesCategorie(cat) {
    let l = db.fetchOne('SELECT * FROM Listes WHERE Categorie = :c LIMIT 1', { c: cat }) || {};
    if (!('Obligatoire' in l)) { try { const j = JSON.parse(getConfig('liste_cfg_' + cat)); l = (j && typeof j === 'object') ? j : {}; } catch (_) { l = {}; } }
    return { obligatoire: entier(l.Obligatoire ?? l.obligatoire ?? 0), libre: entier(l.SaisieLibre ?? l.libre ?? 0) };
  }
  const USAGES = {
    FamilleBien: [['Biens', 'Famille']], SousFamilleBien: [['Biens', 'SousFamille']], StatutBien: [['Biens', 'Statut']],
    EtatAsset: [['Biens', 'Etat'], ['Equipements', 'Etat']],
    Batiment: [['Biens', 'Batiment'], ['Equipements', 'Batiment'], ['DemandesIntervention', 'Batiment']],
    FamilleEquipement: [['Equipements', 'Famille']], SousFamilleEquipement: [['Equipements', 'SousFamille']], StatutEquipement: [['Equipements', 'Statut']],
    TypeIntervention: [['Interventions', 'Type']], PrioriteIntervention: [['Interventions', 'Priorite']], StatutIntervention: [['Interventions', 'Statut']],
    TypeContrat: [['Contrats', 'Type']], StatutContrat: [['Contrats', 'Statut']], CategorieStock: [['Stock', 'Categorie']],
    CategorieDemande: [['DemandesIntervention', 'Categorie']],
  };
  function usageValeur(id) {
    const l = db.fetchOne('SELECT Categorie, Valeur FROM Listes WHERE Id = :id', { id });
    if (!l) return { used: false, count: 0, tables: [] };
    let total = 0; const tables = [];
    for (const [table, col] of (USAGES[l.Categorie] || [])) {
      const n = entier(db.valeur(`SELECT COUNT(*) AS cnt FROM ${table} WHERE ${col} = :val`, { val: l.Valeur }));
      if (n > 0) { total += n; tables.push({ table, colonne: col, count: n }); }
    }
    return { used: total > 0, count: total, tables, valeur: l.Valeur, categorie: l.Categorie };
  }
  s.route('listes', (c) => {
    const user = s.requireAuth();
    if (c.methode === 'GET') {
      const cat = c.q.categorie;
      if (cat) return db.fetchAll('SELECT * FROM Listes WHERE Categorie = :cat AND Actif = 1 ORDER BY Ordre, Valeur', { cat });
      const groupes = {};
      for (const l of db.fetchAll('SELECT * FROM Listes ORDER BY Categorie, Ordre, Valeur')) (groupes[l.Categorie] ||= []).push(l);
      return groupes;
    }
    s.requireRole(user, GEST);
    const b = c.body();
    if (c.methode === 'POST') {
      let oblig = b.obligatoire != null ? entier(b.obligatoire) : null, libre = b.saisieLibre != null ? entier(b.saisieLibre) : null;
      if (oblig === null || libre === null) { const r = reglagesCategorie(b.categorie); oblig ??= r.obligatoire; libre ??= r.libre; }
      db.execute('INSERT INTO Listes (Categorie, Valeur, Ordre, Actif, Obligatoire, SaisieLibre) VALUES (:cat, :val, :ordre, 1, :oblig, :libre)',
        { cat: b.categorie, val: b.valeur, ordre: entier(b.ordre ?? 0), oblig, libre });
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') {
      db.execute('UPDATE Listes SET Valeur = :val, Ordre = :ordre, Actif = :actif, Obligatoire = :oblig, SaisieLibre = :libre WHERE Id = :id',
        { val: b.valeur, ordre: entier(b.ordre ?? 0), actif: entier(b.actif ?? 1), oblig: entier(b.obligatoire ?? 0), libre: entier(b.saisieLibre ?? 0), id: c.id });
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      if (!vide(b.force)) { db.execute('DELETE FROM Listes WHERE Id = :id', { id: c.id }); return { action: 'deleted', count: 0 }; }
      const u = usageValeur(c.id);
      if (u.used) { db.execute('UPDATE Listes SET Actif = 0 WHERE Id = :id', { id: c.id }); return { action: 'deactivated', count: u.count, tables: u.tables }; }
      db.execute('DELETE FROM Listes WHERE Id = :id', { id: c.id });
      return { action: 'deleted', count: 0 };
    }
    return NON_TRAITE;
  });
  s.route('liste_reglages', (c) => {
    const user = s.requireAuth();
    if (c.methode === 'GET') {
      const cat = String(c.q.categorie ?? '');
      if (cat === '') throw new ErreurApi('Catégorie manquante.');
      return reglagesCategorie(cat);
    }
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      const b = c.body(); const cat = String(b.categorie ?? '');
      if (cat === '') throw new ErreurApi('Catégorie manquante.');
      const o = vide(b.obligatoire) ? 0 : 1, l = vide(b.libre) ? 0 : 1;
      const avant = db.modifications();
      db.execute('UPDATE Listes SET Obligatoire = :o, SaisieLibre = :l WHERE Categorie = :c', { o, l, c: cat });
      const n = db.modifications() - avant;
      setConfig('liste_cfg_' + cat, n === 0 ? JSON.stringify({ obligatoire: o, libre: l }) : '');
      return { valeurs_touchees: n };
    }
    return NON_TRAITE;
  });
  s.route('listes_usage', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode === 'GET' && c.id) return usageValeur(c.id);
    return NON_TRAITE;
  });

  // ── Notes d'information ───────────────────────────────────────────────────
  s.route('notes_info', (c) => {
    const user = s.requireAuth();
    if (c.methode === 'GET') {
      return db.fetchAll(GEST.includes(user.Role) ? 'SELECT * FROM NotesInfo ORDER BY DateCreation DESC' : 'SELECT * FROM NotesInfo WHERE Actif=1 ORDER BY DateCreation DESC');
    }
    s.requireRole(user, GEST);
    const b = c.body();
    if (c.methode === 'POST') { db.execute('INSERT INTO NotesInfo (Message, Actif, DateCreation, CreePar) VALUES (:msg, 1, :date, :login)', { msg: b.message ?? '', date: maintenant(), login: user.Login }); return { id: db.lastId() }; }
    if (c.methode === 'PUT') { db.execute('UPDATE NotesInfo SET Message=:msg, Actif=:actif WHERE Id=:id', { msg: b.message ?? '', actif: entier(b.actif ?? 1), id: c.id }); return 'OK'; }
    if (c.methode === 'DELETE') { db.execute('DELETE FROM NotesInfo WHERE Id=:id', { id: c.id }); return 'OK'; }
    return NON_TRAITE;
  });

  // ── Configuration ─────────────────────────────────────────────────────────
  s.route('configuration', (c) => {
    const user = s.requireAuth();
    if (c.methode === 'GET') { s.requireRole(user, GEST); return db.fetchAll('SELECT * FROM Configuration ORDER BY Cle'); }
    if (c.methode === 'POST') { s.requireRole(user, GEST); const b = c.body(); setConfig(b.cle, b.valeur); return 'OK'; }
    return NON_TRAITE;
  });
  const CLES_LISIBLES = ['inventaire_agent_actif', 'modules_disabled', 'urgences_actif', 'urgences_config', 'plans_demandeur_actif', 'max_photos_demande', 'items_par_page', 'bandeau_vitesse'];
  s.route('config_check', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    const key = c.q.key ?? '';
    if (!CLES_LISIBLES.includes(key)) throw new ErreurApi('Clé non autorisée.');
    let value = getConfig(key);
    // App sans serveur central : les écrans qui supposent plusieurs utilisateurs ou un
    // service en ligne s'ajoutent aux modules fermés (menu latéral, menu mobile, aide).
    if (key === 'modules_disabled') {
      const masquees = s.pagesMasquees();
      if (masquees.length) {
        let liste = []; try { liste = JSON.parse(value || '[]'); } catch (_) { liste = []; }
        if (!Array.isArray(liste)) liste = [];
        value = JSON.stringify([...new Set([...liste, ...masquees])]);
      }
    }
    // Les catégories « Gestionnaires uniquement » ne partent jamais vers les autres rôles.
    if (key === 'urgences_config' && value !== '') {
      let p = null; try { p = JSON.parse(value); } catch (_) { p = null; }
      if (p && typeof p === 'object' && Array.isArray(p.categories)) value = JSON.stringify(filtrerConfigUrgences(p, user)).replace(/\//g, '\\/');   // json_encode (barres échappées)
    }
    return { key, value };
  });
}

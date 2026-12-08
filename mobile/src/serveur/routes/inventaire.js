// Porte api/routes/inventaire.php : biens, équipements, stock, cases
// personnalisées, pièces consommées par une intervention.
// Import de biens en masse : import-biens.js.
import { brancherImportBiens } from './import-biens.js';
import { champsPerso, CIBLES as CIBLES_CASES } from '../champs-perso.js';
import { ErreurApi, NON_TRAITE, entier, decimal, vide, ouNull, entierOuNull, texte, aujourdhui, maintenant, sqlInsertion, sqlMiseAJour, noterSuppression } from '../noyau.js';

const GEST = ['Admin', 'Gestionnaire'];
const LECT = ['Admin', 'Gestionnaire', 'Visionneur'];
const SUIVI = [['CreatedAt', 'createdAt'], ['CreatedBy', 'createdBy'], ['UpdatedAt', 'updatedAt'], ['UpdatedBy', 'updatedBy']];
const SUIVI_MAJ = [['UpdatedAt', 'updatedAt'], ['UpdatedBy', 'updatedBy']];

const COLS_BIEN = [['Numero', 'numero'], ['Famille', 'famille'], ['SousFamille', 'sousFamille'], ['Statut', 'statut'], ['NumeroSerie', 'numeroSerie'], ['Etat', 'etat'],
  ['DateCommande', 'dateCommande'], ['DateLivraison', 'dateLivraison'], ['Prix', 'prix'], ['InfoProduit', 'infoProduit'], ['Batiment', 'batiment'], ['Etage', 'etage'],
  ['NumeroBureau', 'numeroBureau'], ['NomPrenom', 'nomPrenom'], ['AffecteUserId', 'affecteUserId'], ['CommentaireSortie', 'commentaireSortie'], ['DateSortie', 'dateSortie']];
const mapBien = (b) => ({ numero: b.numero ?? '', famille: b.famille ?? 'Mobilier', sousFamille: b.sousFamille ?? '', statut: b.statut ?? 'Commandé', numeroSerie: b.numeroSerie ?? '',
  etat: b.etat ?? 'Stock', dateCommande: ouNull(b.dateCommande), dateLivraison: ouNull(b.dateLivraison), prix: decimal(b.prix ?? 0), infoProduit: b.infoProduit ?? '',
  batiment: b.batiment ?? '', etage: b.etage ?? '', numeroBureau: b.numeroBureau ?? '', nomPrenom: b.nomPrenom ?? '', affecteUserId: entierOuNull(b.affecteUserId),
  commentaireSortie: b.commentaireSortie ?? '', dateSortie: b.dateSortie ?? '' });

const COLS_EQUIP = [['Numero', 'numero'], ['Famille', 'famille'], ['SousFamille', 'sousFamille'], ['Statut', 'statut'], ['NumeroSerie', 'numeroSerie'], ['Etat', 'etat'],
  ['DateCommande', 'dateCommande'], ['DateLivraison', 'dateLivraison'], ['DateInstallation', 'dateInstallation'], ['Prix', 'prix'], ['InfoProduit', 'infoProduit'],
  ['Marque', 'marque'], ['Modele', 'modele'], ['Fournisseur', 'fournisseur'], ['Batiment', 'batiment'], ['Etage', 'etage'], ['NumeroBureau', 'numeroBureau'],
  ['NomPrenom', 'nomPrenom'], ['Observations', 'observations'], ['CommentaireSortie', 'commentaireSortie'], ['DateSortie', 'dateSortie']];
const mapEquipement = (e) => ({ numero: e.numero ?? '', famille: e.famille ?? 'Plomberie', sousFamille: e.sousFamille ?? '', statut: e.statut ?? 'Commandé', numeroSerie: e.numeroSerie ?? '',
  etat: e.etat ?? 'Stock', dateCommande: ouNull(e.dateCommande), dateLivraison: ouNull(e.dateLivraison), dateInstallation: ouNull(e.dateInstallation), prix: decimal(e.prix ?? 0),
  infoProduit: e.infoProduit ?? '', marque: e.marque ?? '', modele: e.modele ?? '', fournisseur: e.fournisseur ?? '', batiment: e.batiment ?? '', etage: e.etage ?? '',
  numeroBureau: e.numeroBureau ?? '', nomPrenom: e.nomPrenom ?? '', observations: e.observations ?? '', commentaireSortie: e.commentaireSortie ?? '', dateSortie: e.dateSortie ?? '' });

const COLS_STOCK = [['Reference', 'reference'], ['Designation', 'designation'], ['Categorie', 'categorie'], ['Marque', 'marque'], ['Modele', 'modele'], ['TypeArticle', 'typeArticle'],
  ['Quantite', 'quantite'], ['SeuilAlerte', 'seuilAlerte'], ['PrixUnitaire', 'prixUnitaire'], ['Emplacement', 'emplacement'], ['Fournisseur', 'fournisseur'], ['Source', 'source'], ['ContratId', 'contratId']];
const mapStock = (x) => ({ reference: x.reference ?? '', designation: x.designation ?? '', categorie: x.categorie ?? 'Consommable', marque: x.marque ?? '', modele: x.modele ?? '',
  typeArticle: x.typeArticle ?? '', quantite: entier(x.quantite ?? 0), seuilAlerte: entier(x.seuilAlerte ?? 0), prixUnitaire: decimal(x.prixUnitaire ?? 0),
  emplacement: x.emplacement ?? '', fournisseur: x.fournisseur ?? '', source: x.source ?? 'Achat', contratId: entierOuNull(x.contratId) });

export default function (s) {
  const db = s.db;

  // ── Cases personnalisées (biens, équipements, interventions, stock) ────────
  const cases = champsPerso(s);
  const definitionsCases = cases.definitions, enregistrerCases = (cible, defs, login = '') => cases.enregistrer(cible, defs, login);
  const valeursCases = cases.valeurs;
  const estObjet = (v) => v && typeof v === 'object';
  s.route('champs_perso', (c) => {
    const user = s.requireAuth();
    const cible = String(c.q.cible ?? c.body().cible ?? 'biens');
    if (!CIBLES_CASES[cible]) throw new ErreurApi('Cible inconnue.');
    s.requireLecture(user, LECT, cible);
    if (c.methode === 'GET') return definitionsCases(cible);
    s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    const corps = c.body();
    const champs = corps.champs;
    if (!Array.isArray(champs)) throw new ErreurApi('Liste des cases attendue.');
    // Case nouvelle qui ressemble à 75 % ou plus à une case existante ou retirée : confirmation d'abord.
    if (vide(corps.confirmerRessemblances)) {
      const r = cases.ressemblances(cible, champs);
      if (r.length) return { aConfirmer: true, ressemblances: r };
    }
    return cases.enregistrer(cible, champs, String(user.Login ?? ''));
  });
  s.route('champs_perso_historique', (c) => {
    const user = s.requireAuth();
    const cible = String(c.q.cible ?? 'biens');
    if (!CIBLES_CASES[cible]) throw new ErreurApi('Cible inconnue.');
    s.requireRole(user, GEST);
    return cases.historique(cible, true);
  });

  // ── Biens ─────────────────────────────────────────────────────────────────
  function supprimerBien(id, login) {
    const b = db.fetchOne('SELECT * FROM Biens WHERE Id = :id', { id });
    if (!b) return;
    noterSuppression(db, 'Biens', id, b.Numero, b.InfoProduit ?? '', login);
    db.execute('UPDATE Biens SET DateSuppression=:date WHERE Id=:id', { date: aujourdhui(), id });
  }
  s.route('biens', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, 'biens');
    if (c.methode === 'GET') {
      if (!vide(c.q.paginated)) {
        const limit = Math.max(1, Math.min(1000, c.q.limit !== undefined ? entier(c.q.limit) : 100));
        const offset = Math.max(0, c.q.offset !== undefined ? entier(c.q.offset) : 0);
        const ou = ['DateSuppression IS NULL'], p = {};
        if (!vide(c.q.search)) { ou.push('(LOWER(Numero) LIKE LOWER(:search) OR LOWER(InfoProduit) LIKE LOWER(:search))'); p.search = '%' + c.q.search + '%'; }
        const where = 'WHERE ' + ou.join(' AND ');
        return { items: db.fetchAll(`SELECT * FROM Biens ${where} ORDER BY Numero LIMIT ${limit} OFFSET ${offset}`, p),
          total: entier(db.valeur(`SELECT COUNT(*) AS n FROM Biens ${where}`, p)), limit, offset };
      }
      return db.fetchAll('SELECT * FROM Biens WHERE DateSuppression IS NULL ORDER BY Numero');
    }
    s.requireRole(user, GEST);
    const b = c.body(), t = maintenant();
    if (c.methode === 'POST') {
      db.execute(sqlInsertion('Biens', [...COLS_BIEN, ...SUIVI]), { ...mapBien(b), createdAt: t, createdBy: user.Login, updatedAt: t, updatedBy: user.Login });
      const id = db.lastId();
      if (estObjet(b.champsPerso)) valeursCases('biens', id, b.champsPerso);
      return { id };
    }
    if (c.methode === 'PUT') {
      db.execute(sqlMiseAJour('Biens', [...COLS_BIEN, ...SUIVI_MAJ]), { ...mapBien(b), updatedAt: t, updatedBy: user.Login, id: c.id });
      if (estObjet(b.champsPerso)) valeursCases('biens', c.id, b.champsPerso);
      return 'OK';
    }
    if (c.methode === 'DELETE') { supprimerBien(c.id, user.Login); return 'OK'; }
    return NON_TRAITE;
  });

  // ── Équipements ───────────────────────────────────────────────────────────
  function supprimerEquipement(id, login) {
    const e = db.fetchOne('SELECT * FROM Equipements WHERE Id = :id', { id });
    if (!e) return;
    noterSuppression(db, 'Equipements', id, e.Numero, `${e.Marque ?? ''} ${e.Modele ?? ''}`, login);
    db.execute('UPDATE Equipements SET DateSuppression=:date WHERE Id=:id', { date: aujourdhui(), id });
  }
  s.route('equipements', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, 'equipements');
    if (c.methode === 'GET') return db.fetchAll('SELECT * FROM Equipements WHERE DateSuppression IS NULL ORDER BY Numero');
    s.requireRole(user, GEST);
    const b = c.body(), t = maintenant();
    if (c.methode === 'POST') {
      db.execute(sqlInsertion('Equipements', [...COLS_EQUIP, ...SUIVI]), { ...mapEquipement(b), createdAt: t, createdBy: user.Login, updatedAt: t, updatedBy: user.Login });
      const id = db.lastId();
      if (estObjet(b.champsPerso)) valeursCases('equipements', id, b.champsPerso);
      return { id };
    }
    if (c.methode === 'PUT') {
      db.execute(sqlMiseAJour('Equipements', [...COLS_EQUIP, ...SUIVI_MAJ]), { ...mapEquipement(b), updatedAt: t, updatedBy: user.Login, id: c.id });
      if (estObjet(b.champsPerso)) valeursCases('equipements', c.id, b.champsPerso);
      return 'OK';
    }
    if (c.methode === 'DELETE') { supprimerEquipement(c.id, user.Login); return 'OK'; }
    return NON_TRAITE;
  });

  for (const [action, estBien] of [['biens_supprimer_lot', true], ['equipements_supprimer_lot', false]]) {
    s.route(action, (c) => {
      const user = s.requireAuth();
      s.requireLecture(user, LECT, estBien ? 'biens' : 'equipements');
      s.requireRole(user, GEST);
      if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
      const brut = c.body().ids;
      const ids = [...new Set((Array.isArray(brut) ? brut : (brut == null ? [] : [brut])).map(entier).filter(i => i > 0))];
      if (!ids.length) throw new ErreurApi('Aucun élément sélectionné.');
      if (ids.length > 5000) throw new ErreurApi('Sélection trop grande : 5000 éléments au plus par suppression.');
      db.transaction(() => { for (const i of ids) (estBien ? supprimerBien : supprimerEquipement)(i, user.Login); });
      return { supprimes: ids.length };
    });
  }

  // ── Stock ─────────────────────────────────────────────────────────────────
  s.route('stock', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, 'stock');
    if (c.methode === 'GET') return db.fetchAll('SELECT * FROM Stock ORDER BY Designation');
    s.requireRole(user, GEST);
    const t = maintenant();
    if (c.methode === 'POST') {
      const b = c.body();
      db.execute(sqlInsertion('Stock', [...COLS_STOCK, ...SUIVI]), { ...mapStock(b), createdAt: t, createdBy: user.Login, updatedAt: t, updatedBy: user.Login });
      const nid = db.lastId();
      if (estObjet(b.champsPerso)) valeursCases('stock', nid, b.champsPerso);
      return { id: nid };
    }
    if (c.methode === 'PUT') {
      const b = c.body();
      db.execute(sqlMiseAJour('Stock', [...COLS_STOCK, ...SUIVI_MAJ]), { ...mapStock(b), updatedAt: t, updatedBy: user.Login, id: c.id });
      if (estObjet(b.champsPerso)) valeursCases('stock', c.id, b.champsPerso);
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      const n = entier(db.valeur('SELECT COUNT(*) FROM IntervStockLignes WHERE StockId = :id', { id: c.id }));
      if (n > 0) throw new ErreurApi(`Impossible de supprimer : ${n} ligne(s) d'intervention utilisent cet article de stock.`, 409);
      db.execute('DELETE FROM Stock WHERE Id = :id', { id: c.id });
      return 'OK';
    }
    return NON_TRAITE;
  });

  // ── Pièces consommées par une intervention ────────────────────────────────
  const recalculerPieces = (intervId) => db.execute('UPDATE Interventions SET MontantPieces=:v WHERE Id=:id',
    { v: decimal(db.valeur('SELECT COALESCE(SUM(Quantite*PrixUnitaire),0) FROM IntervStockLignes WHERE InterventionId=:id', { id: intervId })), id: intervId });
  s.restituerStock = (stockId, qte) => db.execute('UPDATE Stock SET Quantite = Quantite + :qte WHERE Id = :id', { qte, id: stockId });
  s.route('interv_lignes', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    const intervId = entier(c.q.interv_id ?? 0);
    if (c.methode === 'GET') {
      return db.fetchAll('SELECT l.*,s.Reference,s.Designation,s.Categorie FROM IntervStockLignes l JOIN Stock s ON l.StockId=s.Id WHERE l.InterventionId=:id ORDER BY l.Id', { id: intervId });
    }
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      const l = c.body();
      const brut = l.quantite ?? 1;
      const QTE = 'La quantité doit être un entier strictement positif.';
      if (brut === '' || brut === null || typeof brut === 'object' || isNaN(Number(brut)) || Number(brut) !== Math.trunc(Number(brut))) throw new ErreurApi(QTE, 400);
      const qte = Math.trunc(Number(brut)), stockId = entier(l.stockId ?? 0);
      if (qte <= 0) throw new ErreurApi(QTE, 400);
      if (intervId <= 0 || !db.fetchOne('SELECT Id FROM Interventions WHERE Id = :id', { id: intervId })) throw new ErreurApi('Intervention introuvable.', 409);
      return db.transaction(() => {
        const avant = db.modifications();
        db.execute('UPDATE Stock SET Quantite = Quantite - :qte WHERE Id = :id AND Quantite >= :qte', { qte, id: stockId });
        if (db.modifications() === avant) {
          const art = db.fetchOne('SELECT Quantite, Designation FROM Stock WHERE Id = :id', { id: stockId });
          if (!art) throw new ErreurApi('Article de stock introuvable.', 409);
          throw new ErreurApi(`Stock insuffisant pour « ${art.Designation ?? ''} » : ${entier(art.Quantite)} disponible(s), ${qte} demandé(s).`, 409);
        }
        db.execute('INSERT INTO IntervStockLignes (InterventionId,StockId,Quantite,PrixUnitaire,Description,DateConsommation) VALUES (:intervId,:stockId,:qte,:prix,:desc,:date)',
          { intervId, stockId, qte, prix: decimal(l.prixUnitaire ?? 0), desc: l.description ?? '', date: aujourdhui() });
        const id = db.lastId();
        recalculerPieces(intervId);
        return { id };
      });
    }
    if (c.methode === 'DELETE') {
      const l = db.fetchOne('SELECT * FROM IntervStockLignes WHERE Id=:id', { id: c.id });
      if (l) {
        s.restituerStock(entier(l.StockId), entier(l.Quantite));
        db.execute('DELETE FROM IntervStockLignes WHERE Id=:id', { id: c.id });
        recalculerPieces(entier(l.InterventionId));
      }
      return 'OK';
    }
    return NON_TRAITE;
  });

  // ── Import en masse (Excel / CSV lu par l'écran) ──────────────────────────
  const suivi = (login) => { const t = maintenant(); return { createdAt: t, createdBy: login, updatedAt: t, updatedBy: login }; };
  brancherImportBiens(s, {
    ajouterBien: (d, login) => { db.execute(sqlInsertion('Biens', [...COLS_BIEN, ...SUIVI]), { ...mapBien(d), ...suivi(login) }); return db.lastId(); },
    modifierBien: (id, d, login) => db.execute(sqlMiseAJour('Biens', [...COLS_BIEN, ...SUIVI_MAJ]), { ...mapBien(d), updatedAt: maintenant(), updatedBy: login, id }),
    ajouterEquipement: (d, login) => { db.execute(sqlInsertion('Equipements', [...COLS_EQUIP, ...SUIVI]), { ...mapEquipement(d), ...suivi(login) }); return db.lastId(); },
    modifierEquipement: (id, d, login) => db.execute(sqlMiseAJour('Equipements', [...COLS_EQUIP, ...SUIVI_MAJ]), { ...mapEquipement(d), updatedAt: maintenant(), updatedBy: login, id }),
    definitionsCases, enregistrerCases, valeursCases, ressemblancesCases: cases.ressemblances, ajouterCases: cases.ajouter,
  });
}

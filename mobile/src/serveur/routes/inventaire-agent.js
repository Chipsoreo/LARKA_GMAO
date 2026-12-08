// Porte la partie « inventaire par les agents » de api/routes/inventaire.php :
// mes biens, déclarations de présence / de départ, validation par un gestionnaire.
import { ErreurApi, NON_TRAITE, maintenant, texte, vide } from '../noyau.js';

const GEST = ['Admin', 'Gestionnaire'];
// strtolower() de PHP ne touche que les lettres sans accent.
const minAscii = (s) => String(s ?? '').replace(/[A-Z]+/g, (m) => m.toLowerCase());
const ACCENTS = { 'à': 'a', 'â': 'a', 'ä': 'a', 'é': 'e', 'è': 'e', 'ê': 'e', 'ë': 'e', 'ï': 'i', 'î': 'i', 'ô': 'o', 'ö': 'o', 'ù': 'u', 'û': 'u', 'ü': 'u', 'ÿ': 'y', 'ç': 'c', 'œ': 'oe', 'æ': 'ae' };
const normaliser = (s) => minAscii(String(s ?? '').trim()).replace(/[àâäéèêëïîôöùûüÿçœæ]/g, (c) => ACCENTS[c]);
const octets = (s) => new TextEncoder().encode(s).length;

export default function (s) {
  const db = s.db;

  const actif = () => { const l = db.fetchOne("SELECT Valeur FROM Configuration WHERE Cle = 'inventaire_agent_actif'"); return !!l && l.Valeur === '1'; };
  const declarationsDe = (login) => db.fetchAll(
    `SELECT d.*, b.Famille, b.SousFamille, b.InfoProduit, b.NumeroSerie
     FROM DeclarationsInventaire d LEFT JOIN Biens b ON d.BienId = b.Id
     WHERE d.DeclarantLogin = :login ORDER BY d.DateDeclaration DESC, d.Id DESC`, { login });

  function estAMoi(b, user) {
    const userId = Number(user.Id), nom = texte(user.Nom), prenom = texte(user.Prenom);
    if (!vide(b.AffecteUserId) && Number(b.AffecteUserId) === userId) return true;
    const affecte = minAscii(texte(b.NomPrenom));
    if (!affecte) return false;
    const affN = normaliser(affecte), myNom = normaliser(nom), myPrenom = normaliser(prenom);
    const myFull = normaliser(`${prenom} ${nom}`.trim()), myLogin = minAscii(user.Login);
    if (myFull && (affN === myFull || affN === normaliser(`${nom} ${prenom}`))) return true;
    if (myLogin && affN.includes(myLogin)) return true;
    if (myNom && octets(myNom) >= 2 && affN.includes(myNom)) {
      if (!myPrenom) return true;
      if (affN.includes(myPrenom)) return true;
      if (affN.includes(myPrenom[0] + '.') || affN.includes(myPrenom[0] + ' ')) return true;
      if (affN === myNom) return true;
    }
    return false;
  }

  s.route('inventaire_agent', (c) => {
    const user = s.requireAuth();
    if (!actif()) throw new ErreurApi("L'inventaire agent n'est pas activé. Contactez votre administrateur.");
    if (c.methode === 'GET') {
      const biens = db.fetchAll('SELECT * FROM Biens WHERE DateSuppression IS NULL ORDER BY Numero').filter((b) => estAMoi(b, user));
      return { biens, declarations: declarationsDe(user.Login) };
    }
    if (c.methode === 'POST') {
      const b = c.body();
      const numero = texte(b.numeroBien);
      const type = (b.type ?? 'presence') === 'depart' ? 'depart' : 'presence';
      if (!numero) throw new ErreurApi('Veuillez saisir un numéro de bien.');
      const bien = db.fetchOne('SELECT Id, Numero, InfoProduit, Famille, NomPrenom FROM Biens WHERE Numero = :num AND DateSuppression IS NULL', { num: numero });
      if (!bien) throw new ErreurApi(`Aucun bien trouvé avec le numéro « ${numero} ». Vérifiez le numéro.`);
      let nomAgent = `${user.Prenom ?? ''} ${user.Nom ?? ''}`.trim();
      if (!nomAgent) nomAgent = user.Login;
      if (db.fetchOne("SELECT Id FROM DeclarationsInventaire WHERE BienId = :bid AND DeclarantLogin = :login AND Statut = 'en_attente'", { bid: bien.Id, login: user.Login }))
        throw new ErreurApi('Vous avez déjà une déclaration en attente pour ce bien.');
      const doublons = db.fetchAll("SELECT Id FROM DeclarationsInventaire WHERE BienId = :bid AND Statut = 'en_attente' AND DeclarantLogin != :login", { bid: bien.Id, login: user.Login });
      db.execute(
        `INSERT INTO DeclarationsInventaire (BienId, NumeroBien, Type, Batiment, Etage, NumeroBureau, Commentaire, RaisonDepart, DestBatiment, DestEtage, DestBureau, DestPersonne, PersonneDeclaree, Statut, DeclarantLogin, DeclarantNom, DateDeclaration)
         VALUES (:bienId, :numeroBien, :type, :batiment, :etage, :numeroBureau, :commentaire, :raisonDepart, :destBat, :destEtage, :destBureau, :destPersonne, :personneDeclaree, 'en_attente', :login, :nom, :date)`,
        { bienId: bien.Id || null, numeroBien: numero, type, batiment: b.batiment ?? '', etage: b.etage ?? '', numeroBureau: b.numeroBureau ?? '',
          commentaire: b.commentaire ?? '', raisonDepart: b.raisonDepart ?? '', destBat: b.destBatiment ?? '', destEtage: b.destEtage ?? '',
          destBureau: b.destBureau ?? '', destPersonne: b.destPersonne ?? '', personneDeclaree: b.personneDeclaree ?? '',
          login: user.Login, nom: nomAgent, date: maintenant() });
      return { id: db.lastId(), doublon: doublons.length > 0, bien: { Numero: bien.Numero, InfoProduit: bien.InfoProduit, Famille: bien.Famille } };
    }
    return NON_TRAITE;
  });

  s.route('inventaire_agent_search', (c) => {
    s.requireAuth();
    if (!actif()) throw new ErreurApi('Inventaire agent non activé.');
    const numero = texte(c.q.numero);
    if (!numero) throw new ErreurApi('Numéro requis.');
    const bien = db.fetchOne(
      `SELECT Id, Numero, Famille, SousFamille, InfoProduit, NumeroSerie, Batiment, Etage, NumeroBureau, NomPrenom
       FROM Biens WHERE Numero = :num AND DateSuppression IS NULL`, { num: numero });
    if (!bien) throw new ErreurApi(`Aucun bien trouvé avec le numéro « ${numero} ».`);
    return bien;
  });

  s.route('declarations_inventaire', (c) => {
    const user = s.requireAuth();
    if (c.methode === 'GET') {
      if (!GEST.includes(user.Role)) return declarationsDe(user.Login);
      const statut = String(c.q.statut ?? '');
      const sql = `SELECT d.*, b.Famille, b.SousFamille, b.InfoProduit, b.NumeroSerie,
                COALESCE(NULLIF(TRIM(b.NomPrenom),''), TRIM(COALESCE(u2.Prenom,'') || ' ' || COALESCE(u2.Nom,'')), '') AS AffecteActuel,
                b.Batiment AS BatimentActuel, b.Etage AS EtageActuel, b.NumeroBureau AS BureauActuel
                FROM DeclarationsInventaire d
                LEFT JOIN Biens b ON d.BienId = b.Id
                LEFT JOIN Utilisateurs u2 ON b.AffecteUserId = u2.Id`;
      const ordre = ' ORDER BY d.DateDeclaration DESC, d.Id DESC';
      return !vide(statut) ? db.fetchAll(sql + ' WHERE d.Statut = :statut' + ordre, { statut }) : db.fetchAll(sql + ordre);
    }
    if (c.methode === 'PUT') {
      s.requireRole(user, GEST);
      const b = c.body();
      const statut = (b.statut ?? '') === 'valide' ? 'valide' : 'refuse';
      const motif = b.motifRefus ?? '';
      const nomTraiteur = `${user.Prenom ?? ''} ${user.Nom ?? ''}`.trim();
      const decl = db.fetchOne('SELECT * FROM DeclarationsInventaire WHERE Id = :id', { id: c.id });
      if (!decl) throw new ErreurApi('Déclaration introuvable.', 404);
      if (decl.Statut !== 'en_attente') throw new ErreurApi('Cette déclaration a déjà été traitée.');
      const bienId = decl.BienId ?? null;
      const t = maintenant(), by = user.Login;
      const lieu = () => db.fetchOne('SELECT Batiment, Etage, NumeroBureau FROM Biens WHERE Id = :id', { id: bienId }) || {};
      const ou = (a, b2) => (!vide(a) ? a : (b2 ?? ''));

      db.transaction(() => {
        if (statut === 'valide' && decl.Type === 'presence' && bienId) {
          const personne = texte(decl.PersonneDeclaree);
          let nomAffecte, uid = null;
          if (personne) {
            nomAffecte = personne;
            const cherche = personne.toLowerCase();
            for (const u of db.fetchAll('SELECT Id, Nom, Prenom, Actif FROM Utilisateurs ORDER BY Nom, Prenom')) {
              if ((u.Actif ?? 1) == 0) continue;
              const a = `${u.Prenom ?? ''} ${u.Nom ?? ''}`.trim().toLowerCase(), r = `${u.Nom ?? ''} ${u.Prenom ?? ''}`.trim().toLowerCase();
              if (a === cherche || r === cherche) { uid = Number(u.Id); break; }
            }
          } else {
            nomAffecte = !vide(decl.DeclarantNom) ? decl.DeclarantNom : (decl.DeclarantLogin ?? '');
            const d = db.fetchOne('SELECT Id FROM Utilisateurs WHERE Login = :login', { login: decl.DeclarantLogin });
            uid = d ? Number(d.Id) : null;
          }
          const a = lieu();
          db.execute('UPDATE Biens SET NomPrenom = :nom, AffecteUserId = :uid, Batiment = :bat, Etage = :etage, NumeroBureau = :bureau, UpdatedAt = :dt, UpdatedBy = :by WHERE Id = :id',
            { nom: nomAffecte, uid, bat: ou(decl.Batiment, a.Batiment), etage: ou(decl.Etage, a.Etage), bureau: ou(decl.NumeroBureau, a.NumeroBureau), dt: t, by, id: bienId });
        }
        if (statut === 'valide' && decl.Type === 'depart' && bienId) {
          const raison = decl.RaisonDepart ?? '';
          if (raison === 'transfert_bureau' || raison === 'donne_personne') {
            const a = lieu();
            db.execute("UPDATE Biens SET NomPrenom = :nom, AffecteUserId = NULL, Batiment = :bat, Etage = :etage, NumeroBureau = :bureau, UpdatedAt = :dt, UpdatedBy = :by WHERE Id = :id",
              { nom: raison === 'donne_personne' ? (decl.DestPersonne ?? '') : '', bat: ou(decl.DestBatiment, a.Batiment), etage: ou(decl.DestEtage, a.Etage), bureau: ou(decl.DestBureau, a.NumeroBureau), dt: t, by, id: bienId });
          } else if (raison === 'retour_magasin') {
            db.execute("UPDATE Biens SET NomPrenom = '', AffecteUserId = NULL, Batiment = '', Etage = '', NumeroBureau = '', Etat = 'Stock', UpdatedAt = :dt, UpdatedBy = :by WHERE Id = :id", { dt: t, by, id: bienId });
          } else if (raison === 'hors_service') {
            db.execute("UPDATE Biens SET NomPrenom = '', AffecteUserId = NULL, CommentaireSortie = :comm, UpdatedAt = :dt, UpdatedBy = :by WHERE Id = :id",
              { comm: 'Signalé hors service par ' + (!vide(decl.DeclarantNom) ? decl.DeclarantNom : decl.DeclarantLogin), dt: t, by, id: bienId });
          } else {
            db.execute("UPDATE Biens SET NomPrenom = '', AffecteUserId = NULL, UpdatedAt = :dt, UpdatedBy = :by WHERE Id = :id", { dt: t, by, id: bienId });
          }
        }
        db.execute('UPDATE DeclarationsInventaire SET Statut=:statut, TraiteParLogin=:login, TraiteParNom=:nom, DateTraitement=:date, MotifRefus=:motif WHERE Id=:id',
          { statut, login: by, nom: nomTraiteur, date: t, motif, id: c.id });
      });
      return 'OK';
    }
    return NON_TRAITE;
  });

  s.route('declarations_inventaire_count', () => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    return { count: Number(db.valeur("SELECT COUNT(*) FROM DeclarationsInventaire WHERE Statut = 'en_attente'")) || 0 };
  });
}

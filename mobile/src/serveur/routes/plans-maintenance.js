// Porte la partie « plans de maintenance » de api/routes/maintenance.php
// (Préventif, Contrôle réglementaire) : un plan = une série de passages, qui
// sont des interventions planifiées.
import { ErreurApi, NON_TRAITE, entier, decimal, vide, maintenant, noterSuppression } from '../noyau.js';

const GEST = ['Admin', 'Gestionnaire'];
const NATURES = ['Préventive', 'Contrôle réglementaire'];
const MODES_PRIX = ['passage', 'reparti', 'forfait'];
const FIGE = ['En cours', 'Réalisée', 'Validée', 'Archivée'];
const arrondi2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const couper = (t, n) => [...String(t)].slice(0, n).join('');
const libelleFamille = (a) => `CASE
                  WHEN COALESCE(${a}.Famille,'') <> '' AND COALESCE(${a}.SousFamille,'') <> '' THEN COALESCE(${a}.Famille,'') || ' / ' || COALESCE(${a}.SousFamille,'')
                  WHEN COALESCE(${a}.Famille,'')  <> '' THEN COALESCE(${a}.Famille,'')
                  WHEN COALESCE(${a}.SousFamille,'') <> '' THEN COALESCE(${a}.SousFamille,'')
                  ELSE COALESCE(${a}.InfoProduit,'')
                END`;
const invalide = (m) => new ErreurApi(m, 400);

export default function (s) {
  const db = s.db;
  const cout = (plan, passages) => (plan.ModePrix ?? '') === 'forfait' ? arrondi2(decimal(plan.PrixGlobal ?? 0)) : arrondi2(passages.reduce((t, x) => t + decimal(x.MontantHT ?? 0), 0));
  const fige = (e) => FIGE.includes(String(e.Statut));

  function normaliser(d) {
    const nature = String(d.nature ?? '');
    if (!NATURES.includes(nature)) throw invalide('Nature du plan inconnue.');
    const titre = String(d.titre ?? '').trim();
    if (titre === '') throw invalide('Donnez un titre au plan (par exemple « Entretien CTA »).');
    const mode = String(d.modePrix ?? 'passage');
    if (!MODES_PRIX.includes(mode)) throw invalide('Mode de prix inconnu.');
    const prix = (v) => Math.max(0, arrondi2(decimal(String(v ?? 0).replace(',', '.'))));
    const annee = entier(d.annee ?? new Date().getFullYear());
    if (annee < 2000 || annee > 2100) throw invalide('Année invalide.');
    return {
      nature, titre: couper(titre, 200), description: String(d.description ?? ''), annee,
      periodicite: couper(d.periodicite ?? 'Personnalisée', 40),
      typeLiaison: (d.typeLiaison ?? 'Bien') === 'Equipement' ? 'Equipement' : 'Bien',
      bienId: !vide(d.bienId) ? entier(d.bienId) : null,
      equipementsIds: String(d.equipementsIds ?? '').split(',').map(entier).filter(Boolean).join(','),
      contratId: !vide(d.contratId) ? entier(d.contratId) : null,
      societeManuelle: couper(d.societeManuelle ?? '', 200), modePrix: mode,
      prixPassage: prix(d.prixPassage ?? 0), prixGlobal: prix(d.prixGlobal ?? 0),
      delaiAffichage: Math.max(0, Math.min(365, entier(d.delaiAffichage ?? 30))),
      statut: (d.statut ?? 'Actif') === 'Clos' ? 'Clos' : 'Actif', commentaire: String(d.commentaire ?? ''),
    };
  }
  function passagesDemandes(liste) {
    if (!Array.isArray(liste)) liste = [];
    const sortie = liste.map(x => {
      const objet = x && typeof x === 'object';
      const date = String(objet ? (x.date ?? '') : x), id = objet ? entier(x.id ?? 0) : 0;
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
      const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
      if (!d || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw invalide(`Date de passage invalide : « ${date} ».`);
      return { id, date };
    });
    if (!sortie.length) throw invalide('Prévoyez au moins un passage.');
    if (sortie.length > 366) throw invalide('366 passages au plus par plan.');
    return sortie;
  }
  function synchroniser(planId, p, demandes, login) {
    const existants = db.fetchAll('SELECT * FROM Interventions WHERE PlanId = :id ORDER BY DateIntervention, Id', { id: planId });
    const parId = new Map(existants.map(e => [entier(e.Id), e]));
    const description = p.titre + (p.description !== '' ? '\n' + p.description : '');
    const t = maintenant();
    if (demandes !== null) {
      const gardes = new Set();
      for (const dm of demandes) {
        if (dm.id && parId.has(dm.id)) {
          gardes.add(dm.id);
          const e = parId.get(dm.id);
          if (!fige(e) && String(e.DateIntervention) !== dm.date) {
            db.execute('UPDATE Interventions SET DateIntervention=:d, DateProchaine=:d2, UpdatedAt=:u, UpdatedBy=:ub WHERE Id=:id', { d: dm.date, d2: dm.date, u: t, ub: login, id: dm.id });
          }
          continue;
        }
        const nid = s.ajouterIntervention({ type: p.nature, statut: 'Planifiée', description, typeLiaison: p.typeLiaison, bienId: p.bienId, equipementsIds: p.equipementsIds,
          contratId: p.contratId, societeManuelle: p.societeManuelle, dateIntervention: dm.date, dateProchaine: dm.date, delaiAffichageDashboard: p.delaiAffichage, montantHT: 0 }, login);
        db.execute('UPDATE Interventions SET PlanId = :p WHERE Id = :id', { p: planId, id: nid });
      }
      for (const [eid, e] of parId) if (!gardes.has(eid) && !fige(e)) s.supprimerIntervention(eid, login);
    }
    // Prix des passages encore modifiables.
    const passages = db.fetchAll('SELECT Id, Statut, MontantHT FROM Interventions WHERE PlanId = :id ORDER BY DateIntervention, Id', { id: planId });
    const libres = passages.filter(x => !fige(x));
    const prix = new Map();
    if (p.modePrix === 'passage') for (const x of libres) prix.set(entier(x.Id), p.prixPassage);
    else if (p.modePrix === 'reparti' && libres.length) {
      const dejaFige = passages.filter(fige).reduce((a, x) => a + decimal(x.MontantHT), 0);
      const reste = Math.max(0, arrondi2(p.prixGlobal - dejaFige)), n = libres.length;
      const part = Math.floor(reste / n * 100) / 100;
      libres.forEach((x, i) => prix.set(entier(x.Id), i === n - 1 ? arrondi2(reste - part * (n - 1)) : part));
    } else for (const x of libres) prix.set(entier(x.Id), 0);
    for (const x of libres) {
      db.execute(`UPDATE Interventions SET Type=:t, Description=:de, TypeLiaison=:tl, BienId=:b, EquipementsIds=:e, ContratId=:c,
                        SocieteManuelle=:s, DelaiAffichageDashboard=:da, MontantHT=:m, UpdatedAt=:u, UpdatedBy=:ub WHERE Id=:id`,
        { t: p.nature, de: description, tl: p.typeLiaison, b: p.bienId, e: p.equipementsIds, c: p.contratId, s: p.societeManuelle, da: p.delaiAffichage,
          m: prix.get(entier(x.Id)) ?? 0, u: t, ub: login, id: entier(x.Id) });
    }
  }

  s.route('plans_maintenance', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, ['Admin', 'Gestionnaire', 'Visionneur'], 'interventions');
    if (c.methode === 'GET') {
      const nature = 'nature' in c.q ? String(c.q.nature) : null;
      if (nature !== null && nature !== '' && !NATURES.includes(nature)) throw new ErreurApi('Nature inconnue.', 400);
      if (c.id) {
        const p = db.fetchOne('SELECT * FROM PlansMaintenance WHERE Id = :id', { id: c.id });
        if (!p) throw new ErreurApi('Plan introuvable.', 404);
        p.Passages = db.fetchAll('SELECT Id, PlanId, Numero, DateIntervention, DateRealisation, Statut, MontantHT FROM Interventions WHERE PlanId = :id ORDER BY DateIntervention, Id', { id: c.id });
        p.CoutTotal = cout(p, p.Passages);
        return p;
      }
      const annee = 'annee' in c.q ? entier(c.q.annee) : null;
      const ou = [], p = {};
      if (nature !== null && nature !== '') { ou.push('p.Nature = :n'); p.n = nature; }
      if (annee) { ou.push('p.Annee = :a'); p.a = annee; }
      const plans = db.fetchAll(`SELECT p.*, b.Numero AS BienNumero, ${libelleFamille('b')} AS BienLabel, b.Batiment AS BienBatiment,
                    c.Societe AS ContratSociete, c.Numero AS ContratNumero,
                    (SELECT COUNT(*) FROM Documents dc WHERE dc.EntiteType = 'PlanMaintenance' AND dc.EntiteId = p.Id) AS NbDocuments
             FROM PlansMaintenance p
             LEFT JOIN Biens b ON p.BienId = b.Id
             LEFT JOIN Contrats c ON p.ContratId = c.Id${ou.length ? ' WHERE ' + ou.join(' AND ') : ''} ORDER BY p.Annee DESC, p.Titre`, p);
      if (!plans.length) return [];
      const passages = db.fetchAll(`SELECT Id, PlanId, Numero, DateIntervention, DateRealisation, Statut, MontantHT, AgentNom, AgentPrenom
             FROM Interventions WHERE PlanId IN (${plans.map(r => entier(r.Id)).join(',')})
             ORDER BY DateIntervention, Id`);
      const parPlan = new Map();
      for (const pa of passages) { const k = entier(pa.PlanId); if (!parPlan.has(k)) parPlan.set(k, []); parPlan.get(k).push(pa); }
      for (const pl of plans) { pl.Passages = parPlan.get(entier(pl.Id)) || []; pl.CoutTotal = cout(pl, pl.Passages); }
      return plans;
    }
    s.requireRole(user, GEST);
    const login = user.Login ?? '';
    if (c.methode === 'POST') {
      const d = c.body(), p = normaliser(d), passages = passagesDemandes(d.passages ?? []);
      const t = maintenant();
      const numero = s.numeroSuivant('PlansMaintenance', (p.nature === 'Préventive' ? 'PRV-' : 'CRT-') + p.annee + '-');
      return db.transaction(() => {
        db.execute(`INSERT INTO PlansMaintenance (Numero,Nature,Titre,Description,Annee,Periodicite,TypeLiaison,BienId,EquipementsIds,ContratId,SocieteManuelle,ModePrix,PrixPassage,PrixGlobal,DelaiAffichage,Statut,Commentaire,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
                 VALUES (:numero,:nature,:titre,:description,:annee,:periodicite,:typeLiaison,:bienId,:equipementsIds,:contratId,:societeManuelle,:modePrix,:prixPassage,:prixGlobal,:delaiAffichage,:statut,:commentaire,:c,:cb,:u,:ub)`,
          { ...p, numero, c: t, cb: login, u: t, ub: login });
        const id = db.lastId();
        if ('lieu' in d) db.execute('UPDATE PlansMaintenance SET Lieu = :l WHERE Id = :id', { l: s.lieuPropre(d.lieu), id });
        synchroniser(id, p, passages, login);
        return { id };
      });
    }
    if (c.methode === 'PUT') {
      if (!c.id) throw new ErreurApi('Plan manquant.', 400);
      const avant = db.fetchOne('SELECT * FROM PlansMaintenance WHERE Id = :id', { id: c.id });
      if (!avant) throw invalide('Plan introuvable.');
      const d = { ...c.body(), nature: avant.Nature };          // la nature d'un plan ne change pas
      const p = normaliser(d);
      const passages = 'passages' in d ? passagesDemandes(d.passages) : null;
      db.transaction(() => {
        const { nature, ...sansNature } = p;
        db.execute('UPDATE PlansMaintenance SET Titre=:titre,Description=:description,Annee=:annee,Periodicite=:periodicite,TypeLiaison=:typeLiaison,BienId=:bienId,EquipementsIds=:equipementsIds,ContratId=:contratId,SocieteManuelle=:societeManuelle,ModePrix=:modePrix,PrixPassage=:prixPassage,PrixGlobal=:prixGlobal,DelaiAffichage=:delaiAffichage,Statut=:statut,Commentaire=:commentaire,UpdatedAt=:u,UpdatedBy=:ub WHERE Id=:id',
          { ...sansNature, u: maintenant(), ub: login, id: c.id });
        // Lieu : écrit s'il est envoyé (les passages le lisent par leur plan).
        if ('lieu' in d) db.execute('UPDATE PlansMaintenance SET Lieu = :l WHERE Id = :id', { l: s.lieuPropre(d.lieu), id: c.id });
        synchroniser(c.id, p, passages, login);
      });
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      if (!c.id) throw new ErreurApi('Plan manquant.', 400);
      const plan = db.fetchOne('SELECT * FROM PlansMaintenance WHERE Id = :id', { id: c.id });
      if (!plan) return { supprimes: 0, gardes: 0 };
      let supprimes = 0, gardes = 0;
      db.transaction(() => {
        for (const e of db.fetchAll('SELECT Id, Statut FROM Interventions WHERE PlanId = :id', { id: c.id })) {
          if (fige(e)) { db.execute('UPDATE Interventions SET PlanId = NULL WHERE Id = :i', { i: entier(e.Id) }); gardes++; }
          else { s.supprimerIntervention(entier(e.Id), login); supprimes++; }
        }
        db.execute("DELETE FROM Documents WHERE EntiteType = 'PlanMaintenance' AND EntiteId = :id", { id: c.id });
        noterSuppression(db, 'PlansMaintenance', c.id, String(plan.Numero), String(plan.Titre), login);
        db.execute('DELETE FROM PlansMaintenance WHERE Id = :id', { id: c.id });
      });
      return { supprimes, gardes };
    }
    throw new ErreurApi('Méthode non prise en charge.', 405);
  });
}

// Porte api/routes/energie.php : compteurs, relevés, facteurs carbone.
// Dans l'app (hors ligne) la synchronisation ADEME enregistre les valeurs
// officielles de référence sans interroger le site de l'ADEME.
// Non repris : energie_proxy_ademe, annuaire des réseaux de chaleur.
import { ErreurApi, NON_TRAITE, entier, decimal, vide } from '../noyau.js';

const LECT = ['Admin', 'Gestionnaire', 'Visionneur'];
const GEST = ['Admin', 'Gestionnaire'];
const n = (v) => (v === undefined ? null : v);
const table = (methode) => (methode === 'simplifiee' ? 'FacteurCarboneSimple' : 'FacteurCarboneOfficiel');
const arrondi = (x, d) => Number(Math.round(Number(x + 'e' + d)) + 'e-' + d);
const POST_REQUIS = 'Méthode non supportée : cette action modifie des données (POST requis).';

const OFFICIELS = {
  Electricite: { facteurCO2: 0.0569, unite: 'kgCO2e/kWh', source: 'ADEME Base Carbone (valeur officielle)', identifiantADEME: '36651', nomADEME: 'Electricité — Mix moyen consommation — France continentale', incertitude: 10 },
  Gaz: { facteurCO2: 0.227, unite: 'kgCO2e/kWh PCI', source: 'ADEME Base Carbone (valeur officielle)', identifiantADEME: '38952', nomADEME: 'Gaz naturel — PCI — France continentale', incertitude: 5 },
  Chauffage: { facteurCO2: 0.112, unite: 'kgCO2e/kWh', source: 'ADEME / Arrêté DPE (réseau de chaleur mix moyen)', identifiantADEME: 'DPE-RCU', nomADEME: 'Réseau de chaleur — Mix moyen — France (arrêté DPE)', incertitude: 50 },
};
const SIMPLIFIES = {
  Electricite: { facteurCO2: 0.0520, unite: 'kgCO2e/kWh', source: 'Impact CO2 / Datagir — Conso moyenne France', nomADEME: 'Electricité — Conso moyenne France (Impact CO2 / Datagir)', incertitude: 15 },
  Gaz: { facteurCO2: 0.243, unite: 'kgCO2e/kWh', source: 'Impact CO2 / Datagir — ACV complet', nomADEME: 'Gaz naturel — ACV complet combustion+amont (Impact CO2 / Datagir)', incertitude: 10 },
  Chauffage: { facteurCO2: 0.116, unite: 'kgCO2e/kWh', source: 'Impact CO2 / Datagir — Moyenne nationale réseaux', nomADEME: 'Réseau de chaleur — Moyenne nationale (Impact CO2 / Datagir)', incertitude: 50 },
};

export default function (s) {
  const db = s.db;

  const compteurs = () => db.fetchAll('SELECT * FROM CompteurEnergie ORDER BY Type, Nom');
  const releves = (id) => db.fetchAll('SELECT * FROM ReleverEnergie WHERE CompteurId=? ORDER BY Date DESC', [id]);
  const valeursCompteur = (d) => [d.nom, d.type, n(d.unite), n(d.site), n(d.numeroCompteur), n(d.contratId), n(d.dateInstallation), d.actif ?? 1,
    n(d.prixTTC), n(d.prixHT), n(d.prixHP), n(d.prixHC), n(d.abonnement), n(d.abonnementTTC), d.prixUnitaireTTC ?? n(d.prixTTC), n(d.tvaRate),
    n(d.chauffageR1), n(d.chauffageR2), n(d.repartitionPresta), n(d.chauffageTED), n(d.puissanceSouscrite), n(d.sousCompteurs),
    d.tvaChauffage !== undefined && d.tvaChauffage !== null && d.tvaChauffage !== '' ? decimal(d.tvaChauffage) : null];
  const exiger = (d, champs) => { for (const c of champs) if (d[c] === undefined || d[c] === null) throw new ErreurApi('Données incomplètes.'); };

  s.route('energie_compteurs', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, ['carbone', 'energie']);
    if (c.methode === 'GET') return compteurs();
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      const d = c.body(); exiger(d, ['nom', 'type']);
      db.execute(`INSERT INTO CompteurEnergie
        (Nom,Type,Unite,Site,NumeroCompteur,ContratId,DateInstallation,Actif,PrixTTC,PrixHT,PrixHP,PrixHC,Abonnement,AbonnementTTC,PrixUnitaireTTC,TVARate,ChauffageR1,ChauffageR2,RepartitionPresta,ChauffageTED,PuissanceSouscrite,SousCompteurs,TVAChauffage)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, valeursCompteur(d));
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') {
      const d = c.body(); exiger(d, ['nom', 'type']);
      db.execute(`UPDATE CompteurEnergie SET
        Nom=?,Type=?,Unite=?,Site=?,NumeroCompteur=?,ContratId=?,DateInstallation=?,Actif=?,
        PrixTTC=?,PrixHT=?,PrixHP=?,PrixHC=?,Abonnement=?,AbonnementTTC=?,PrixUnitaireTTC=?,TVARate=?,ChauffageR1=?,ChauffageR2=?,RepartitionPresta=?,ChauffageTED=?,PuissanceSouscrite=?,SousCompteurs=?,TVAChauffage=?
        WHERE Id=?`, [...valeursCompteur(d), c.id]);
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      db.transaction(() => { db.execute('DELETE FROM ReleverEnergie WHERE CompteurId=?', [c.id]); db.execute('DELETE FROM CompteurEnergie WHERE Id=?', [c.id]); });
      return 'OK';
    }
    return NON_TRAITE;
  });

  const valeursReleve = (d) => [n(d.modeFacture), n(d.detailHTA), n(d.detailChauffage), n(d.plagesAvance), n(d.carbone), n(d.montantHT), n(d.prixUnitHT), n(d.tvaReleve), n(d.tva), n(d.detailSousCompteurs)];
  const debutReleve = (d) => [d.compteurId, d.type ?? 'Releve', d.date, n(d.indexDebut), n(d.indexFin), n(d.consommation), n(d.montant), n(d.fournisseur), n(d.numeroFacture), n(d.periodeDebut), n(d.periodeFin), n(d.commentaire)];

  s.route('energie_releves', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, ['carbone', 'energie']);
    if (c.methode === 'GET' && c.q.compteur_ids !== undefined) {
      const ids = [...new Set(String(c.q.compteur_ids).split(',').map(entier).filter(i => i > 0))].slice(0, 500);
      const par = {};
      for (const i of ids) par[String(i)] = releves(i);
      return par;
    }
    if (c.methode === 'GET') return releves(entier(c.q.compteur_id));
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      const d = c.body(); exiger(d, ['compteurId', 'date']);
      db.execute(`INSERT INTO ReleverEnergie
        (CompteurId,Type,Date,IndexDebut,IndexFin,Consommation,Montant,
         Fournisseur,NumeroFacture,PeriodeDebut,PeriodeFin,Commentaire,SaisieParLogin,ModeFacture,DetailHTA,DetailChauffage,PlagesAvance,Carbone,MontantHT,PrixUnitHT,TVAReleve,TVA,DetailSousCompteurs)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [...debutReleve(d), user.Login ?? null, ...valeursReleve(d)]);
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') {
      const d = c.body(); exiger(d, ['compteurId', 'date']);
      db.execute(`UPDATE ReleverEnergie SET
        CompteurId=?,Type=?,Date=?,IndexDebut=?,IndexFin=?,Consommation=?,Montant=?,
        Fournisseur=?,NumeroFacture=?,PeriodeDebut=?,PeriodeFin=?,Commentaire=?,ModeFacture=?,DetailHTA=?,DetailChauffage=?,PlagesAvance=?,Carbone=?,MontantHT=?,PrixUnitHT=?,TVAReleve=?,TVA=?,DetailSousCompteurs=?
        WHERE Id=?`, [...debutReleve(d), ...valeursReleve(d), c.id]);
      return 'OK';
    }
    if (c.methode === 'DELETE') { db.execute('DELETE FROM ReleverEnergie WHERE Id=?', [c.id]); return 'OK'; }
    return NON_TRAITE;
  });

  // ── Facteurs carbone ──────────────────────────────────────────────────────
  function facteurs(methode) {
    const off = () => db.fetchAll("SELECT *, 'officielle' as Methode FROM FacteurCarboneOfficiel ORDER BY Annee DESC, Type");
    const sim = () => db.fetchAll("SELECT *, 'simplifiee' as Methode FROM FacteurCarboneSimple ORDER BY Annee DESC, Type");
    if (methode === 'officielle') return off();
    if (methode === 'simplifiee') return sim();
    return [...off(), ...sim()];
  }
  function enregistrerFacteur(d) {
    const annee = entier(d.annee), methode = d.methode ?? 'officielle', t = table(methode);
    db.execute(`DELETE FROM ${t} WHERE Annee=? AND Type=?`, [annee, d.type]);
    if (methode === 'simplifiee')
      db.execute('INSERT INTO FacteurCarboneSimple (Annee,Type,FacteurCO2,Unite,Source,NomADEME,Incertitude) VALUES (?,?,?,?,?,?,?)',
        [annee, d.type, d.facteurCO2, n(d.unite), n(d.source), n(d.nomADEME), n(d.incertitude)]);
    else
      db.execute('INSERT INTO FacteurCarboneOfficiel (Annee,Type,FacteurCO2,Unite,Source,IdentifiantADEME,NomADEME,Incertitude) VALUES (?,?,?,?,?,?,?,?)',
        [annee, d.type, d.facteurCO2, n(d.unite), n(d.source), n(d.identifiantADEME), n(d.nomADEME), n(d.incertitude)]);
    return db.lastId();
  }
  /** Facteur de l'année, sinon le plus récent antérieur, sinon le premier postérieur. */
  function facteurProche(type, annee, methode) {
    const t = table(methode);
    for (const [report, sql] of [['exact', 'Annee=? LIMIT 1'], ['arriere', 'Annee<? ORDER BY Annee DESC LIMIT 1'], ['avant', 'Annee>? ORDER BY Annee ASC LIMIT 1']]) {
      const l = db.fetchOne(`SELECT * FROM ${t} WHERE Type=? AND ${sql}`, [type, annee]);
      if (l) return { ...l, _report: report, _anneeFacteur: entier(l.Annee ?? annee) };
    }
    return null;
  }
  s.facteurCarboneProche = facteurProche;
  s.enregistrerFacteurCarbone = enregistrerFacteur;

  s.route('energie_facteurs_carbone', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, ['carbone', 'energie']);
    if (c.methode === 'GET') return facteurs(String(c.q.methode ?? ''));
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      const d = c.body();
      if (d.annee === undefined || d.type === undefined || d.type === null || d.facteurCO2 === undefined || d.facteurCO2 === null) throw new ErreurApi('Données incomplètes.');
      return { id: enregistrerFacteur(d) };
    }
    if (c.methode === 'DELETE') { db.execute(`DELETE FROM ${table(String(c.q.methode ?? 'officielle'))} WHERE Id=?`, [c.id]); return 'OK'; }
    return NON_TRAITE;
  });

  s.route('energie_purger_facteurs', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi(POST_REQUIS, 405);
    const methode = c.body().methode ?? 'officielle';
    if (!['officielle', 'simplifiee'].includes(methode)) throw new ErreurApi('Méthode invalide.');
    const nb = facteurs(methode).length;
    db.execute(`DELETE FROM ${table(methode)}`);
    return { deleted: nb, message: `${nb} facteur(s) ${methode === 'simplifiee' ? 'simplifiés' : 'officiels'} supprimé(s).` };
  });

  s.route('energie_facteur_carbone', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, 'energie');
    const annee = entier(c.q.annee ?? new Date().getFullYear());
    const fc = facteurProche(String(c.q.type ?? ''), annee, String(c.q.methode ?? 'officielle'));
    return fc ? { ...fc, _anneeDemandee: annee } : null;
  });

  function synchroniser(c, valeurs, methode) {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi(POST_REQUIS, 405);
    const annee = entier(c.body().annee ?? new Date().getFullYear());
    const resultats = {}, debug = [];
    db.transaction(() => {
      for (const [type, def] of Object.entries(valeurs)) {
        const id = enregistrerFacteur({ annee, type, ...def, identifiantADEME: def.identifiantADEME ?? null, methode });
        resultats[type] = { id, facteurCO2: def.facteurCO2, source: def.source };
        debug.push(methode === 'simplifiee' ? `OK ${type} simplifie sauve : ${def.facteurCO2} ${def.unite}` : `OK ${type} defaut sauve : ${def.facteurCO2} ${def.unite} (officielle)`);
      }
    });
    return { annee, resultats, debug };
  }
  s.route('energie_sync_carbone_ademe', (c) => {
    const r = synchroniser(c, OFFICIELS, 'officielle');
    r.debug.push("INFO : l'app fonctionne hors ligne, les valeurs officielles de référence sont conservées");
    return { annee: r.annee, methode: 'officielle', apiSuccess: false, facteurs: r.resultats, debug: r.debug };
  });
  s.route('energie_sync_carbone_simplifiee', (c) => {
    const r = synchroniser(c, SIMPLIFIES, 'simplifiee');
    return { annee: r.annee, methode: 'simplifiee', facteurs: r.resultats, debug: r.debug };
  });

  s.route('energie_recalcul_carbone', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi(POST_REQUIS, 405);
    let methode = c.body().methode ?? 'officielle';
    if (!['officielle', 'simplifiee'].includes(methode)) methode = 'officielle';
    let updated = 0, skipped = 0;
    db.transaction(() => {
      for (const cpt of compteurs()) {
        const type = cpt.Type;
        if (!['Electricite', 'Gaz', 'Chauffage'].includes(type)) continue;
        let coeff = null;
        if (type === 'Chauffage' && !vide(cpt.ChauffageTED)) {
          try { const ted = JSON.parse(cpt.ChauffageTED); if (ted && decimal(ted.coeffCO2) > 0) coeff = decimal(ted.coeffCO2); } catch (_) { /* réglage illisible : facteur national */ }
        }
        for (const r of releves(entier(cpt.Id))) {
          const conso = decimal(r.Consommation ?? 0);
          if (conso <= 0) { skipped++; continue; }
          const annee = !vide(r.Date) ? entier(String(r.Date).slice(0, 4)) : 0;
          if (!annee) { skipped++; continue; }
          let co2;
          if (type === 'Chauffage' && coeff) co2 = conso * coeff * 1000;
          else {
            const fc = facteurProche(type, annee, methode);
            if (!fc || decimal(fc.FacteurCO2) <= 0) { skipped++; continue; }
            const f = decimal(fc.FacteurCO2);
            co2 = type === 'Chauffage' ? conso * f * 1000 : conso * f;
          }
          if (co2 <= 0) { skipped++; continue; }
          db.execute('UPDATE ReleverEnergie SET Carbone=? WHERE Id=?', [arrondi(co2, 2), entier(r.Id)]);
          updated++;
        }
      }
    });
    const libelle = methode === 'simplifiee' ? 'simplifiée (Impact CO2)' : 'officielle (ADEME)';
    return { updated, skipped, errors: 0, methode, message: `${updated} relevé(s) mis à jour (méthode ${libelle}), ${skipped} ignoré(s)` };
  });
}

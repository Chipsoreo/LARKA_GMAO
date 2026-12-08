// Larka mobile — bilan carbone mobilité (api/routes/mobilite.php, api/routes/carbone.php).
//   mobilite_carbone (GET/POST/PUT/DELETE), mobilite_carbone_all
//   facteurs_carbone, facteurs_carbone_millesimes, facteurs_carbone_grille, facteurs_carbone_saisie,
//   facteurs_carbone_sync, facteurs_carbone_test, facteurs_carbone_cache
// La source ADEME (Impact CO2) n'est pas interrogée depuis l'app : comme un serveur où elle est
// désactivée, l'app sert les millésimes figés en base (saisis à la main, ou reçus du serveur) et,
// à défaut, l'écran prend ses valeurs de référence intégrées.
import { ErreurApi, NON_TRAITE, maintenant } from '../noyau.js';
import { floatPhp, intPhp, trimPhp } from '../outils/php.js';

const PART_CO2 = 0.99;
/** Modes connus et part de la combustion dans le poste « Carburant » (carbone.php, _carboneMapping). */
const MODES = {
  voiture_thermique: 0.81, voiture_electrique: 0.0, voiture_hybride: 0.81, covoiturage_2: 0.81, covoiturage_3: 0.81, moto: 0.81,
  scooter_thermique: 0.81, scooter_elec: 0.0, velo: 0.0, velo_elec: 0.0, trottinette_elec: 0.0, marche: 0.0, bus_thermique: 0.81,
  bus_electrique: 0.0, autocar: 0.81, tramway: 0.0, metro: 0.0, rer: 0.0, ter: 0.45, intercites: 0.20, tgv: 0.0,
  avion_court: 0.81, avion_moyen: 0.81, avion_long: 0.81,
};
const anneeCourante = () => new Date().getFullYear();
/** (string)$v de PHP pour une valeur de corps JSON. */
const chaine = (v) => (v === null || v === undefined || v === false ? '' : v === true ? '1' : Array.isArray(v) || typeof v === 'object' ? 'Array' : String(v));
const ou = (v, d) => (v === undefined || v === null ? d : v);
const vide = (v) => v === undefined || v === null || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const reel = (v) => (v === null || v === undefined ? null : floatPhp(v));

export default function carbone(s) {
  const db = s.db;

  // ── Mobilité ────────────────────────────────────────────────────────────────
  const valeursTrajet = (b) => [
    chaine(ou(b.transport, '')), floatPhp(ou(b.distanceKm, 0)), chaine(ou(b.frequence, 'jour')), floatPhp(ou(b.nbFrequence, 1)),
    floatPhp(ou(b.facteurCO2, 0)), floatPhp(ou(b.facteurCO2HorsConstr, 0)), floatPhp(ou(b.facteurCO2Combustion, 0)), floatPhp(ou(b.facteurCO2Seul, 0)),
    intPhp(ou(b.annee, anneeCourante())), chaine(ou(b.periode, '')), ou(b.dateDebut, null), ou(b.dateFin, null), chaine(ou(b.commentaire, '')),
  ];
  /** _checkMobiliteOwner : le propriétaire, un Admin ou un Gestionnaire ; un trajet sans propriétaire est libre. */
  function verifierProprietaire(ligne, user) {
    const uid = intPhp(ligne.UtilisateurId ?? 0), moi = intPhp(user.Id ?? 0);
    if (uid === 0) return;
    if (!(uid > 0 && moi > 0 && uid === moi) && !['Admin', 'Gestionnaire'].includes(user.Role ?? '')) throw new ErreurApi('Non autorisé.', 403);
  }
  s.route('mobilite_carbone', (c) => {
    const corps = () => { const b = c.body(); return b && typeof b === 'object' ? b : {}; };
    if (c.methode === 'GET') {
      const user = s.requireAuth();
      return db.fetchAll('SELECT * FROM MobiliteCarbone WHERE UtilisateurId = ? ORDER BY Id DESC', [intPhp(user.Id)]);
    }
    if (c.methode === 'POST') {
      const user = s.requireAuth(), b = corps();
      if (vide(b.transport)) throw new ErreurApi('Le transport est obligatoire.');
      const t = maintenant();
      db.execute(`INSERT INTO MobiliteCarbone (UtilisateurId, Transport, DistanceKm, Frequence, NbFrequence, FacteurCO2, FacteurCO2HorsConstr, FacteurCO2Combustion,
        FacteurCO2Seul, Annee, Periode, DateDebut, DateFin, Commentaire, CreatedAt, UpdatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [intPhp(user.Id), ...valeursTrajet(b), t, t]);
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') {
      const user = s.requireAuth(), b = corps();
      if (!c.id) throw new ErreurApi('ID manquant.');
      const ligne = db.fetchOne('SELECT * FROM MobiliteCarbone WHERE Id = ?', [c.id]);
      if (!ligne) throw new ErreurApi('Trajet introuvable.', 404);
      verifierProprietaire(ligne, user);
      db.execute(`UPDATE MobiliteCarbone SET Transport=?, DistanceKm=?, Frequence=?, NbFrequence=?, FacteurCO2=?, FacteurCO2HorsConstr=?, FacteurCO2Combustion=?,
        FacteurCO2Seul=?, Annee=?, Periode=?, DateDebut=?, DateFin=?, Commentaire=?, UpdatedAt=? WHERE Id=?`, [...valeursTrajet(b), maintenant(), c.id]);
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      const user = s.requireAuth();
      if (!c.id) throw new ErreurApi('ID manquant.');
      const ligne = db.fetchOne('SELECT * FROM MobiliteCarbone WHERE Id = ?', [c.id]);
      if (!ligne) throw new ErreurApi('Trajet introuvable.', 404);
      verifierProprietaire(ligne, user);
      db.execute('DELETE FROM MobiliteCarbone WHERE Id = ?', [c.id]);
      return 'OK';
    }
    return NON_TRAITE;
  });
  s.route('mobilite_carbone_all', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireLecture(user, ['Admin', 'Gestionnaire', 'Visionneur'], 'carbone');
    return db.fetchAll('SELECT m.*, u.Nom, u.Prenom, u.Login, u.Service FROM MobiliteCarbone m LEFT JOIN Utilisateurs u ON m.UtilisateurId = u.Id ORDER BY m.Id DESC');
  });

  // ── Facteurs d'émission par millésime ───────────────────────────────────────
  const millesime = (annee) => db.fetchAll('SELECT * FROM FacteurMobilite WHERE Annee = ? ORDER BY Transport', [annee]).map(r => ({
    id: String(r.Transport), co2Acv: reel(r.Co2Acv), co2HorsConstr: reel(r.Co2HorsConstr), co2Combustion: reel(r.Co2Combustion), co2Seul: reel(r.Co2Seul),
  }));
  function repli(annee) {
    const a = db.fetchOne('SELECT MAX(Annee) AS A FROM FacteurMobilite WHERE Annee <= ?', [annee]);
    if (a && a.A !== null) return { annee: intPhp(a.A), sens: 'arriere' };
    const b = db.fetchOne('SELECT MIN(Annee) AS A FROM FacteurMobilite WHERE Annee > ?', [annee]);
    if (b && b.A !== null) return { annee: intPhp(b.A), sens: 'avant' };
    return null;
  }
  function figer(annee, facteurs, source, ecraser) {
    if (!ecraser && intPhp(db.valeur('SELECT COUNT(*) AS N FROM FacteurMobilite WHERE Annee = ?', [annee])) > 0) return 0;
    let n = 0;
    db.transaction(() => {
      db.execute('DELETE FROM FacteurMobilite WHERE Annee = ?', [annee]);
      const t = maintenant();
      for (const f of facteurs) {
        if (vide(f.id)) continue;
        const v = (k) => (f[k] === undefined || f[k] === null ? null : floatPhp(f[k]));
        db.execute('INSERT INTO FacteurMobilite (Annee, Transport, Co2Acv, Co2HorsConstr, Co2Combustion, Co2Seul, Source, DateMaj) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [annee, String(f.id), v('co2Acv'), v('co2HorsConstr'), v('co2Combustion'), v('co2Seul'), source, t]);
        n++;
      }
    });
    return n;
  }

  s.route('facteurs_carbone', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireAuth();
    const annee = intPhp(ou(c.q.annee, anneeCourante()));
    const facteurs = millesime(annee);
    if (facteurs.length) return { annee, anneeFacteurs: annee, facteurs, origine: 'millesime', fige: true, source: `Millésime ${annee} figé en base`, maj: null, message: '' };
    const r = repli(annee);
    if (r) {
      const avant = r.sens === 'avant';
      return { annee, anneeFacteurs: r.annee, facteurs: millesime(r.annee), origine: avant ? 'report_avant' : 'report', fige: true,
        source: `Millésime ${r.annee} (aucun facteur figé pour ${annee})`, maj: null,
        message: avant
          ? `Aucun millésime pour ${annee} ni pour une année antérieure. Le millésime ${r.annee}, POSTÉRIEUR, est appliqué : ce bilan n'est pas défendable en l'état. Saisissez les facteurs de ${annee} dans la configuration serveur.`
          : `Aucun facteur n'a été figé pour ${annee} : le millésime ${r.annee} est utilisé.` };
    }
    return { annee, anneeFacteurs: null, facteurs: [], origine: 'desactive', fige: false, source: null, maj: null, message: 'Source ADEME désactivée : valeurs de référence intégrées.' };
  });
  s.route('facteurs_carbone_millesimes', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireLecture(user, ['Admin', 'Gestionnaire', 'Visionneur'], ['carbone', 'energie']);
    return db.fetchAll('SELECT Annee, COUNT(*) AS Nb, MAX(Source) AS Source, MAX(DateMaj) AS DateMaj FROM FacteurMobilite GROUP BY Annee ORDER BY Annee DESC')
      .map(r => ({ annee: intPhp(r.Annee), nb: intPhp(r.Nb), source: r.Source, dateMaj: r.DateMaj }));
  });
  s.route('facteurs_carbone_grille', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireLecture(user, ['Admin', 'Gestionnaire', 'Visionneur'], ['carbone', 'energie']);
    const annee = intPhp(ou(c.q.annee, anneeCourante()));
    const index = {};
    for (const r of db.fetchAll('SELECT * FROM FacteurMobilite WHERE Annee = ?', [annee])) index[String(r.Transport)] = r;
    return { annee, lignes: Object.keys(MODES).map(id => {
      const r = index[id] ?? null;
      return { id, present: r !== null, co2Acv: r ? floatPhp(r.Co2Acv) : null, co2HorsConstr: r ? floatPhp(r.Co2HorsConstr) : null,
        co2Combustion: r && r.Co2Combustion !== null ? floatPhp(r.Co2Combustion) : null, co2Seul: r && r.Co2Seul !== null ? floatPhp(r.Co2Seul) : null, source: r?.Source ?? null };
    }) };
  });
  s.route('facteurs_carbone_saisie', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    const b = c.body() || {};
    const annee = intPhp(ou(b.annee, 0));
    if (annee < 2000 || annee > 2100) throw new ErreurApi('Année invalide.', 400);
    const lignes = b.lignes && typeof b.lignes === 'object' ? (Array.isArray(b.lignes) ? b.lignes : Object.values(b.lignes)) : [];
    if (!lignes.length) throw new ErreurApi('Aucune ligne à enregistrer.', 400);
    const facteurs = [], ignores = [];
    const lu = (l, k) => (l[k] !== undefined && l[k] !== null && l[k] !== '' ? floatPhp(l[k]) : null);
    for (const brut of lignes) {
      const l = brut && typeof brut === 'object' ? brut : {};
      const id = chaine(ou(l.id, ''));
      if (id === '') continue;
      if (!(id in MODES)) { ignores.push(id); continue; }
      const acv = lu(l, 'co2Acv');
      if (acv === null) continue;
      const hors = lu(l, 'co2HorsConstr') ?? acv;
      let comb = lu(l, 'co2Combustion'), seul = lu(l, 'co2Seul');
      if (comb === null) comb = hors * MODES[id];
      if (seul === null) seul = comb * PART_CO2;
      if (hors > acv || comb > hors || seul > comb) throw new ErreurApi(`Mode « ${id} » : les périmètres doivent décroître (ACV ≥ hors construction ≥ combustion ≥ CO₂ seul).`, 400);
      facteurs.push({ id, co2Acv: acv, co2HorsConstr: hors, co2Combustion: comb, co2Seul: seul });
    }
    if (!facteurs.length) throw new ErreurApi('Aucune ligne exploitable : la colonne ACV est obligatoire.', 400);
    const src = trimPhp(chaine(ou(b.source, '')));
    const n = figer(annee, facteurs, src !== '' && src !== '0' ? src : 'Saisie manuelle', true);
    return { annee, nb: n, ignores, message: `Millésime ${annee} enregistré : ${n} modes.` + (ignores.length ? ` Modes inconnus ignorés : ${ignores.join(', ')}.` : '') };
  });
  s.route('facteurs_carbone_sync', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    throw new ErreurApi('La source ADEME est désactivée dans la configuration serveur.', 400);
  });
  s.route('facteurs_carbone_test', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    return { ok: false, nbFacteurs: 0, anonyme: false, message: 'La source ADEME n\'est pas interrogée depuis l\'app : saisissez les facteurs du millésime, ou synchronisez avec le serveur.' };
  });
  s.route('facteurs_carbone_cache', (c) => {
    if (c.methode !== 'DELETE') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    return 'OK';
  });
}

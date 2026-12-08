// Porte api/connect/Collecte.php : le passage du planificateur. Sur le téléphone, il est lancé
// par l'app tant qu'elle est ouverte (minuterie de pont.js) — pas de service en arrière-plan :
// interroge les connexions DUES, range les lectures, évalue les règles, traite les échéances
// des liaisons et purge l'historique une fois par jour.
import { maintenant, maintenantTs, dateHeure, ts, reglage, booleen, decoder } from './connect.js';
import { Depot, enHotspot } from './depot.js';
import { Alarmes, jourHeure } from './alarmes.js';
import { Liaisons } from './liaisons.js';
import { creer } from './pilotes/index.js';
import { PiloteCsv } from './pilotes/csv.js';
import { PiloteRest } from './pilotes/rest.js';

const ETAT = 'data/run/connect-collecte.json';
const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
let enCours = false;

export function lireEtat(fichiers) { try { const o = fichiers.lire(ETAT); const e = o ? JSON.parse(new TextDecoder().decode(o)) : {}; return e && typeof e === 'object' && !Array.isArray(e) ? e : {}; } catch (_) { return {}; } }
function ecrireEtat(fichiers, e) { fichiers.ecrire(ETAT, new TextEncoder().encode(JSON.stringify(e, null, 4))); }
/** Le planificateur tourne-t-il ? (un passage dans les 3 dernières minutes) */
export function planificateurActif(fichiers) { const p = lireEtat(fichiers)._passage; return !!p && (maintenantTs() - (ts(p) ?? 0)) < 180; }
/** Connect::actifServeur : dans l'app, le réglage « actif » de Connect (ouvert par défaut). */
export const actifServeur = (fichiers) => booleen(reglage(fichiers, 'actif', false));
/** Connect::actifPour : le module n'est pas désactivé pour l'organisation. */
export function actifPour(db, fichiers) {
  if (!actifServeur(fichiers)) return false;
  try { const r = db.fetchOne('SELECT Valeur FROM Configuration WHERE Cle = :k', { k: 'modules_disabled' }); const l = JSON.parse(String(r?.Valeur ?? '')); return !(Array.isArray(l) && l.includes('connect')); }
  catch (_) { return true; }
}

/** Un passage complet (env : { fichiers, reseau }). */
export async function executer(db, env, forcer = false, connexionSeule = null) {
  const f = env.fichiers;
  if (!actifServeur(f)) return { verrou: true, actif: false, organisations: [] };
  if (enCours) return { verrou: false, actif: true, organisations: [] };
  enCours = true;
  const budget = Math.max(10, entier(reglage(f, 'budget_secondes', 50)));
  const fin = Date.now() + budget * 1000;
  let etat = lireEtat(f); etat._passage = maintenant(); ecrireEtat(f, etat);
  const rapport = [];
  try {
    if (actifPour(db, f)) rapport.push(await organisation(db, env, { cle: 'default', nom: 'Installation' }, forcer, connexionSeule, fin));
  } finally {
    etat = lireEtat(f);
    etat._passage = maintenant();
    etat._dernier = { quand: maintenant(), organisations: rapport.map(r => { const c = { ...r }; delete c.connexions; return c; }) };
    ecrireEtat(f, etat);
    enCours = false;
  }
  return { verrou: true, actif: true, organisations: rapport };
}

async function organisation(db, env, org, forcer, seule, fin) {
  const depot = new Depot(db, env.fichiers), alarmes = new Alarmes(depot, org.cle);
  const r = { cle: org.cle, nom: org.nom, connexions: [], lues: 0, en_defaut: 0, historisees: 0, releves: 0, anomalies: 0, manquants: 0, alarmes_ouvertes: 0, alarmes_fermees: 0, reportees: 0 };
  let sql = "SELECT * FROM ConnectPasserelles WHERE Actif = 1 AND Protocole != 'ocpp'";
  const p = {};
  if (seule !== null) { sql += ' AND Id = :id'; p.id = seule; } else if (!forcer) { sql += ' AND (ProchaineCollecte IS NULL OR ProchaineCollecte <= :n)'; p.n = maintenant(); }
  for (const pa of db.fetchAll(sql + ' ORDER BY ProchaineCollecte', p)) {
    if (enHotspot(pa)) continue;
    if (Date.now() > fin) { r.reportees++; continue; }
    const c = await connexion(depot, alarmes, pa, org.cle, env);
    r.connexions.push(c);
    for (const k of ['lues', 'en_defaut', 'historisees']) r[k] += c[k] ?? 0;
  }
  try { alarmes.evaluerAbsences(); } catch (_) { /* règles d'absence : au passage suivant */ }
  bornesMuettes(depot, alarmes);
  try {
    const s = new Liaisons(depot, alarmes).executerDues();
    r.releves = s.releves; r.anomalies = s.anomalies; r.manquants = s.manquants;
  } catch (e) { r.erreur_liaisons = e.message; }
  purgeQuotidienne(depot, env.fichiers, org.cle);
  r.alarmes_ouvertes = alarmes.ouvertes.length;
  r.alarmes_fermees = alarmes.fermees.length;
  return r;
}

/** Collecte d'une connexion : lecture, rangement, règles, état. */
export async function connexion(depot, alarmes, pa, organisation, env) {
  const t0 = performance.now();
  const id = entier(pa.Id);
  const res = { id, nom: String(pa.Nom), protocole: String(pa.Protocole), lues: 0, en_defaut: 0, historisees: 0, erreur: null };
  const points = {};
  for (const pt of depot.points(id, true)) points[entier(pt.Id)] = pt;
  const nbPoints = Object.keys(points).length;
  const prochaine = dateHeure(maintenantTs() + Math.max(10, entier(pa.IntervalleSecondes)));
  let pilote = null, lectures = {};
  try {
    const cx = await depot.connexionPilote(pa, organisation);
    if (pa.Protocole === 'csv') cx._fichiers_traites = depot.fichiersTraites(id);
    pilote = creer(cx, env);
    lectures = nbPoints ? await pilote.lire(Object.values(points)) : {};
    if (pilote instanceof PiloteCsv && pilote.fichiersLus().length) depot.noterFichiers(id, pilote.fichiersLus());
    if (pilote instanceof PiloteRest) {
      const liste = await pilote.alarmes();
      if (liste !== null) alarmes.synchroniserEquipement(pa, liste, booleen(cx.params.alarmes_vers_demande ?? false));
    }
  } catch (e) {
    lectures = {};
    for (const pid of Object.keys(points)) lectures[pid] = { valeur: null, texte: null, qualite: 'mauvaise', erreur: e.message };
  } finally {
    if (pilote) { try { await pilote.fermer(); } catch (_) { /* déjà fermé */ } }
  }
  const nbLectures = Object.keys(lectures).length;
  const s = nbLectures ? depot.enregistrerLectures(points, lectures) : { lus: 0, en_defaut: 0, historisees: 0, valeurs: {} };
  res.lues = s.lus; res.en_defaut = s.en_defaut; res.historisees = s.historisees;
  for (const [pid, lecture] of Object.entries(s.valeurs)) { try { alarmes.evaluerPoint(points[pid], lecture); } catch (_) { /* règle suivante */ } }
  const sansValeur = (l) => (l.valeur ?? null) === null && (l.texte ?? null) === null;
  const erreurs = [...new Set(Object.values(lectures).map(l => (sansValeur(l) ? (l.erreur ?? 'illisible') : null)).filter(x => x !== null && x !== ''))];
  const toutEchec = nbPoints > 0 && nbLectures > 0 && s.lus === 0 && Object.values(lectures).every(sansValeur);
  const echecs = toutEchec ? entier(pa.EchecsConsecutifs) + 1 : 0;
  let etat = !nbPoints ? 'inconnu' : (toutEchec ? 'erreur' : (s.en_defaut > 0 ? 'partiel' : 'ok'));
  if (nbPoints && !nbLectures && ['mqtt', 'csv'].includes(pa.Protocole)) etat = String(pa.Etat === 'erreur' ? 'ok' : (pa.Etat || 'ok'));
  res.erreur = toutEchec ? (erreurs[0] ?? 'aucune réponse') : null;
  depot.noterEtatPasserelle(id, etat, res.erreur ?? (s.en_defaut ? erreurs.slice(0, 3).join(' ; ') : null), echecs, prochaine,
    !toutEchec && (s.lus > 0 || ['mqtt', 'csv'].includes(pa.Protocole)));
  try { alarmes.connexion(pa, toutEchec, String(res.erreur ?? ''), echecs); } catch (_) { /* alarme au passage suivant */ }
  res.etat = etat;
  res.duree = Math.round((performance.now() - t0) / 10) / 100;
  return res;
}

/** Borne OCPP silencieuse plus de 3 battements de cœur : alarme de connexion. */
function bornesMuettes(depot, alarmes) {
  for (const pa of depot.db.fetchAll("SELECT * FROM ConnectPasserelles WHERE Actif = 1 AND Protocole = 'ocpp'")) {
    const params = decoder(pa.Parametres ?? '');
    const limite = Math.max(180, 3 * entier(params.intervalle_battement ?? 60));
    const vu = pa.DernierContact ? (ts(pa.DernierContact) ?? 0) : 0;
    if (!vu) continue;
    const muette = (maintenantTs() - vu) > limite;
    try {
      alarmes.connexion(pa, muette, 'aucun message de la borne depuis le ' + jourHeure(vu), muette ? 3 : 0);
      if (muette && pa.Etat !== 'erreur') depot.db.execute("UPDATE ConnectPasserelles SET Etat = 'erreur', DerniereErreur = ? WHERE Id = ?", ['borne silencieuse depuis le ' + jourHeure(vu), entier(pa.Id)]);
    } catch (_) { /* rien */ }
  }
}
function purgeQuotidienne(depot, fichiers, organisation) {
  const cle = 'purge_' + organisation, jour = maintenant().slice(0, 10);
  if ((lireEtat(fichiers)[cle] ?? '') === jour) return;
  try { depot.purgerMesures(Math.max(30, entier(reglage(fichiers, 'retention_jours', 400)))); } catch (_) { /* au prochain jour */ }
  const e = lireEtat(fichiers); e[cle] = jour; ecrireEtat(fichiers, e);
}

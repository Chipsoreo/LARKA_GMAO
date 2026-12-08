// Porte api/routes/connect.php : Larka Connect (équipements raccordés).
//
// Lecture : Gestionnaire, Visionneur, Technicien. Configuration, acquittement, validation :
// Gestionnaire. Écriture vers un équipement : Gestionnaire, identité confirmée depuis moins
// de 5 minutes, point déclaré inscriptible avec sa plage permise.
//
// Dans l'app, c'est le TÉLÉPHONE qui parle aux équipements, sur le Wi-Fi où il se trouve
// (réseau de l'entreprise, ou hotspot d'un appareil hors réseau : `hotspotDirect`). Ce qui
// n'a de sens qu'avec un serveur reste refusé avec une explication : service OCPP (les bornes
// appellent un serveur), paquet du collecteur des PC releveurs.
import { ErreurApi, verifier } from '../noyau.js';
import { Depot, enHotspot, accesHorsReseau } from '../connect/depot.js';
import { Alarmes } from '../connect/alarmes.js';
import { Liaisons } from '../connect/liaisons.js';
import { Consommations } from '../connect/consommations.js';
import * as Collecte from '../connect/collecte.js';
import * as Batiments from '../connect/batiments.js';
import * as Detection from '../connect/detection.js';
import * as Reconnaissance from '../connect/reconnaissance.js';
import * as Releveur from '../connect/releveur.js';
import { libelle } from '../connect/planif.js';
import { catalogue, creer, description } from '../connect/pilotes/index.js';
import { COMMANDES, PiloteOcpp } from '../connect/pilotes/ocpp.js';
import { RACINE } from '../connect/pilotes/csv.js';
import { maintenant, maintenantTs, dateHeure, couper, nombre, nombreFr, arrondiA, reglage, booleen, decoder, estIp } from '../connect/connect.js';

const LECTURE = ['Admin', 'Gestionnaire', 'Visionneur'];
const ECRITURE = ['Admin', 'Gestionnaire'];
const DATE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/;
const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const flottant = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const vide = (v) => v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (typeof v === 'object' && Object.keys(v).length === 0);
const enTableau = (v) => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : v === undefined || v === null ? [] : [v]);
const idsDe = (txt, max) => [...new Set(String(txt ?? '').split(',').map(entier).filter(Boolean))].slice(0, max);
const objet = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export default function (s) {
  const db = s.db;
  const env = () => ({ fichiers: s.fichiers, reseau: s.reseau });
  const depot = () => new Depot(db, s.fichiers);
  const org = 'default';
  const actifServeur = () => Collecte.actifServeur(s.fichiers);
  const actifPour = () => Collecte.actifPour(db, s.fichiers);
  const exigerActif = () => {
    if (!actifServeur()) throw new ErreurApi('Larka Connect est désactivé sur ce serveur (Configuration → Serveur → Larka Connect).', 409);
    if (!actifPour()) throw new ErreurApi('Larka Connect est désactivé pour votre organisation.', 409);
  };
  const corps = (c) => { if (!['POST', 'PUT'].includes(c.methode)) throw new ErreurApi('Méthode non supportée.', 405); return c.body(); };
  const intOuNull = (v) => (v === undefined || v === null || v === '' ? null : entier(v));
  const lecteur = (c, roles = LECTURE) => { const u = s.requireAuth(); s.requireRole(u, roles); return u; };
  const anglais = (c) => (c.q.langue ?? '') === 'en';
  // Sur le téléphone, un appareil en hotspot (ou en câble direct) se lit en rejoignant son Wi-Fi.
  const hotspotDirect = s.connectHotspotDirect !== false;
  const MSG_HOTSPOT = "Cet appareil est relevé hors réseau (son hotspot Wi-Fi, ou un câble branché en direct) : le serveur ne peut pas l'interroger lui-même. "
    + "C'est le PC releveur qui s'y connecte (onglet Hors réseau) ; pour le tester, sur ce PC : releveur tester.";
  const route = (action, f) => s.route(action, async (c) => f(c));

  // ── État général ─────────────────────────────────────────────────────────
  route('connect_etat', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi(`Action inconnue : connect_etat`, 404);
    const user = lecteur(c);
    const ocpp = reglage(s.fichiers, 'ocpp', {}) || {};
    const etat = Collecte.lireEtat(s.fichiers);
    let actifOrg = null, alarmes = 0;
    try { actifOrg = actifPour(); alarmes = actifServeur() && actifOrg ? depot().compterAlarmesActives() : 0; } catch (_) { actifOrg = null; }
    return {
      actif_serveur: actifServeur(), actif_organisation: actifOrg, planificateur_actif: Collecte.planificateurActif(s.fichiers), dernier_passage: etat._passage ?? null,
      ocpp: { actif: booleen(ocpp.actif ?? false), en_marche: false, ecoute: null, inconnues: [], adresse: `ws://<adresse-du-serveur>:${Math.max(1, Math.min(65535, entier(ocpp.port ?? 9000)))}/ocpp/<identifiant>` },
      catalogue: catalogue(), csv_racines: [RACINE], alarmes_actives: alarmes,
      periodique_minutes: Math.max(1, entier(reglage(s.fichiers, 'valeur_periodique_minutes', 15))),
      peut_configurer: ECRITURE.includes(user.Role), peut_activer: !actifServeur() && ECRITURE.includes(user.Role),
      elevation: Math.max(0, entier(s.session.connect_elevation ?? 0) - maintenantTs()),
      fournisseur: String(user.Provider ?? 'local').toLowerCase() || 'local',
    };
  });
  // Le badge du menu : léger, appelé toutes les 30 s.
  route('connect_badge', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_badge', 404);
    lecteur(c);
    const ouvert = actifServeur() && actifPour();
    const d = depot();
    return { actif: ouvert, alarmes: ouvert ? d.compterAlarmesActives() : 0, a_valider: ouvert ? d.compterLiaisonsEnAttente() : 0 };
  });

  // ── Supervision ──────────────────────────────────────────────────────────
  route('connect_supervision', async (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_supervision', 404);
    lecteur(c); exigerActif();
    const d = depot(), points = {};
    for (const p of d.points()) { delete p.Adresse; (points[entier(p.PasserelleId)] ??= []).push(p); }
    const tous = await d.passerelles();
    const batsSup = Batiments.lister(db, tous);
    const out = tous.map(pa0 => { const pa = { ...pa0, Hotspot: enHotspot(pa0) ? 1 : 0 }; delete pa.Parametres; pa.Points = points[entier(pa.Id)] ?? []; return pa; });
    const bats = batsSup.map(b => ({ Id: b.Id, Nom: b.Nom, Couleur: b.Couleur, Plages: b.Plages.map(p => p.texte) }));
    const types = new Consommations(d).typesPoints(Object.values(points).flat());
    return { passerelles: out, alarmes: d.alarmes('active', 100), maintenant: maintenant(), batiments: bats, charges: enObjetVideListe(d.chargesEnCours()), types };
  });
  route('connect_mesures', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_mesures', 404);
    lecteur(c); exigerActif();
    const pid = entier(c.q.point_id ?? 0);
    const fin = String(c.q.fin ?? '') || maintenant();
    const debut = String(c.q.debut ?? '') || dateHeure(maintenantTs() - 86400);
    for (const x of [debut, fin]) if (!DATE.test(x)) throw new ErreurApi('Date invalide.');
    const d = depot(), pt = d.point(pid);
    if (!pt) throw new ErreurApi('Point introuvable.', 404);
    delete pt.Adresse;
    return { point: pt, mesures: d.mesures(pid, debut, fin, Math.min(2000, Math.max(50, entier(c.q.max ?? 600)))) };
  });
  route('connect_tendances', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_tendances', 404);
    lecteur(c); exigerActif();
    const ids = idsDe(c.q.points, 400);
    const heures = Math.max(6, Math.min(168, entier(c.q.heures ?? 24)));
    const out = {};
    if (ids.length) {
      const rows = db.fetchAll(`SELECT PointId, SUBSTR(Horodatage, 1, 13) AS T, AVG(Valeur) AS Moy, MAX(Valeur) AS Mx FROM ConnectMesures
          WHERE PointId IN (${ids.map(() => '?').join(',')}) AND Horodatage >= ? AND Valeur IS NOT NULL GROUP BY PointId, SUBSTR(Horodatage, 1, 13) ORDER BY PointId, T`,
        [...ids, dateHeure(maintenantTs() - heures * 3600)]);
      for (const r of rows) (out[entier(r.PointId)] ??= []).push([r.T, arrondiA(flottant(r.Moy), 4), flottant(r.Mx)]);
    }
    return { heures, points: out };
  });

  // ── Consommations et import dans Énergie ─────────────────────────────────
  route('connect_consommations', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_consommations', 404);
    const user = lecteur(c); exigerActif();
    let mois = String(c.q.mois ?? '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mois)) mois = maintenant().slice(0, 7);
    const hist = Math.max(0, Math.min(24, entier(c.q.historique ?? 0)));
    return { ...new Consommations(depot()).tableau(mois, hist), peut_importer: ECRITURE.includes(user.Role) };
  });
  route('connect_import_contexte', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_import_contexte', 404);
    lecteur(c, ECRITURE); exigerActif();
    const cs = new Consommations(depot());
    let avant = String(c.q.avant ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(avant)) avant = null;
    let date = String(c.q.date ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = null;
    const out = {};
    for (const cid of String(c.q.compteurs ?? '').split(',').map(entier).filter(Boolean)) {
      const [idx, d] = cs.dernierIndexCompteur(cid, avant);
      const [sIdx, sDate] = date ? cs.releveSuivant(cid, date) : [null, null];
      out[cid] = { index: idx, date: d, suivant_index: sIdx, suivant_date: sDate };
    }
    return enObjetVideListe(out);
  });
  route('connect_importer_energie', async (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const d = depot(), cs = new Consommations(d), liaisons = new Liaisons(d, new Alarmes(d, org));
    const resultats = []; let ecrits = 0, autos = 0;
    for (const x of enTableau(b.lignes).slice(0, 200)) {
      if (!x || typeof x !== 'object') continue;
      const pid = entier(x.pointId ?? 0);
      const r = { pointId: pid, ok: false };
      if (!vide(x.ecrire)) {
        const [v, err] = cs.normaliserImport(x);
        if (err) { r.message = err; resultats.push(r); continue; }
        try { r.releve = liaisons.importer(v, String(user.Login)); r.ok = true; ecrits++; }
        catch (e) { r.message = 'Écriture impossible : ' + e.message; resultats.push(r); continue; }
      }
      if (!vide(x.automatique)) {
        const actives = d.liaisons(pid).filter(l => entier(l.Actif) && l.Destination === 'releve_energie');
        if (actives.length) { r.automatique = 'déjà en place'; r.ok = true; }
        else {
          const [lv, lerr] = d.normaliserLiaison({ pointId: pid, destination: 'releve_energie', cibleId: entier(x.compteurId ?? 0), coefficient: x.coefficient ?? 1, frequence: 'mensuel',
            jourMois: -1, heure: '23:55', toleranceMinutes: 120, validationManuelle: !vide(x.validation), nom: 'Conso mensuelle (supervision)' }, null);
          if (lv === null || lerr.length) r.message = ((r.message ?? '') + ' Relevé automatique non créé : ' + lerr.join(' ')).trim();
          else { d.enregistrerLiaison(null, lv, String(user.Login)); r.automatique = 'créé'; autos++; r.ok = true; }
        }
      }
      resultats.push(r);
    }
    return { resultats, ecrits, automatiques: autos };
  });

  // ── Export ───────────────────────────────────────────────────────────────
  route('connect_export', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_export', 404);
    lecteur(c); exigerActif();
    const ids = idsDe(c.q.points, 500);
    if (!ids.length) throw new ErreurApi('Aucun point à exporter.');
    const debut = String(c.q.debut ?? ''); let fin = String(c.q.fin ?? '');
    for (const x of [debut, fin]) if (!DATE.test(x)) throw new ErreurApi('Date invalide.');
    if (fin.length === 10) fin += ' 23:59:59';
    let pas = String(c.q.pas ?? 'jour');
    const long = { heure: 13, jour: 10, mois: 7 }[pas] ?? null;
    if (pas !== 'brut' && long === null) pas = 'jour';
    const limite = 100000, lignes = [];
    let tronque = false;
    const place = ids.map(() => '?').join(',');
    const pts = {};
    for (const p of depot().points()) if (ids.includes(entier(p.Id))) pts[entier(p.Id)] = p;
    if (pas === 'brut') {
      for (const r of db.fetchAll(`SELECT PointId, Horodatage, Valeur, ValeurTexte, Qualite FROM ConnectMesures WHERE PointId IN (${place}) AND Horodatage >= ? AND Horodatage <= ? ORDER BY PointId, Horodatage LIMIT ${limite + 1}`, [...ids, debut, fin])) {
        if (lignes.length >= limite) { tronque = true; break; }
        lignes.push([entier(r.PointId), r.Horodatage, r.Valeur === null ? null : flottant(r.Valeur), r.ValeurTexte, r.Qualite]);
      }
    } else {
      const L = { heure: 13, jour: 10, mois: 7 }[pas];
      const rows = db.fetchAll(`SELECT PointId, SUBSTR(Horodatage, 1, ${L}) AS T, AVG(Valeur) AS Moy, MIN(Valeur) AS Mn, MAX(Valeur) AS Mx, COUNT(Valeur) AS N
          FROM ConnectMesures WHERE PointId IN (${place}) AND Horodatage >= ? AND Horodatage <= ? AND Valeur IS NOT NULL GROUP BY PointId, SUBSTR(Horodatage, 1, ${L}) ORDER BY PointId, T LIMIT ${limite + 1}`, [...ids, debut, fin]);
      const precIdx = {};
      for (const [pid, p] of Object.entries(pts)) {
        if ((p.Nature ?? '') !== 'compteur') continue;
        const av = db.fetchOne('SELECT Valeur FROM ConnectMesures WHERE PointId = :p AND Horodatage < :d AND Valeur IS NOT NULL ORDER BY Horodatage DESC LIMIT 1', { p: entier(pid), d: debut });
        if (av) precIdx[pid] = flottant(av.Valeur);
      }
      for (const r of rows) {
        if (lignes.length >= limite) { tronque = true; break; }
        const pid = entier(r.PointId), compteur = (pts[pid]?.Nature ?? '') === 'compteur';
        let conso = null;
        if (compteur && precIdx[pid] !== undefined && flottant(r.Mx) >= precIdx[pid]) conso = arrondiA(flottant(r.Mx) - precIdx[pid], 6);
        if (compteur) precIdx[pid] = flottant(r.Mx);
        lignes.push([pid, pas === 'heure' ? r.T + ':00' : r.T, arrondiA(flottant(r.Moy), 4), flottant(r.Mn), flottant(r.Mx), entier(r.N), conso]);
      }
    }
    const infos = {};
    for (const [id, p] of Object.entries(pts)) infos[id] = { Nom: p.Nom, Unite: p.Unite, Nature: p.Nature, Decimales: p.Decimales, PasserelleNom: p.PasserelleNom, BatimentNom: p.BatimentNom };
    return { pas, points: enObjetVideListe(infos), lignes, tronque, limite };
  });

  // ── Alarmes ──────────────────────────────────────────────────────────────
  route('connect_alarmes', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_alarmes', 404);
    lecteur(c); exigerActif();
    const etat = ['active', 'terminee', 'toutes'].includes(c.q.etat ?? 'active') ? (c.q.etat ?? 'active') : 'active';
    return depot().alarmes(etat, entier(c.q.limite ?? 300));
  });
  route('connect_alarme_acquitter', (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const ids = enTableau(b.ids ?? [b.id ?? 0]).map(entier).filter(Boolean);
    const d = depot();
    let n = 0;
    for (const aid of ids) if (d.acquitterAlarme(aid, String(user.Login), String(b.commentaire ?? ''))) n++;
    return { acquittees: n };
  });

  // ── Connexions ───────────────────────────────────────────────────────────
  route('connect_passerelles', async (c) => {
    const user = s.requireAuth(); exigerActif();
    const d = depot();
    if (c.methode === 'GET') {
      s.requireRole(user, LECTURE);
      if (c.id) { const pa = await d.passerelle(c.id); if (!pa) throw new ErreurApi('Connexion introuvable.', 404); return pa; }
      return d.passerelles();
    }
    s.requireRole(user, ECRITURE);
    if (c.methode === 'DELETE') {
      if (!c.id || !(await d.passerelle(c.id))) throw new ErreurApi('Connexion introuvable.', 404);
      d.supprimerPasserelle(c.id);
      return 'OK';
    }
    const b = corps(c);
    let existante = c.methode === 'PUT' ? (c.id ? db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id: c.id }) : null) : null;
    if (c.methode === 'PUT' && !existante) throw new ErreurApi('Connexion introuvable.', 404);
    if (existante) existante = { ...existante, Parametres: decoder(existante.Parametres) };
    const [v, err] = await d.normaliserPasserelle(b, existante);
    if (err.length) throw new ErreurApi(err.join('\n'), 422);
    if (c.methode === 'POST') return { id: await d.creerPasserelle(v, String(user.Login)) };
    await d.modifierPasserelle(c.id, v, String(user.Login));
    return 'OK';
  });

  /** Connexion à tester : enregistrée (id), ou saisie pas encore enregistrée. */
  const connexionDemandee = async (b) => {
    const d = depot();
    const pid = entier(b.id ?? 0);
    let existante = pid ? db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id: pid }) : null;
    if (pid && !existante) throw new ErreurApi('Connexion introuvable.', 404);
    if (vide(b.connexion)) {
      if (!existante) throw new ErreurApi('Connexion à tester manquante.');
      if (enHotspot(existante) && !hotspotDirect) throw new ErreurApi(MSG_HOTSPOT, 409);
      return [await d.connexionPilote(existante, org), existante];
    }
    if (existante) existante = { ...existante, Parametres: decoder(existante.Parametres) };
    const [v, err] = await d.normaliserPasserelle(objet(b.connexion) ? b.connexion : {}, existante);
    if (v === null) throw new ErreurApi(err.join('\n'), 422);
    if (enHotspot(v) && !hotspotDirect) throw new ErreurApi(MSG_HOTSPOT, 409);
    v.Id = pid;
    return [await d.connexionPilote(v, org), existante];
  };
  route('connect_tester', async (c) => {
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const [cx] = await connexionDemandee(b);
    const points = cx.Id ? depot().points(entier(cx.Id), true) : [];
    const t0 = performance.now();
    let etapes;
    try { const p = creer(cx, env()); etapes = await p.tester(points); await p.fermer(); }
    catch (e) { etapes = [{ etape: 'protocole', ok: false, message: 'Erreur : ' + e.message, ms: null }]; }
    return { etapes, duree: Math.round((performance.now() - t0) / 10) / 100 };
  });
  route('connect_decouvrir', async (c) => {
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const [cx] = await connexionDemandee(b);
    let props;
    try { const p = creer(cx, env()); props = await p.decouvrir(); await p.fermer(); }
    catch (e) { throw new ErreurApi('Découverte impossible : ' + e.message, 502); }
    const existants = cx.Id ? depot().points(entier(cx.Id)) : [];
    const codes = existants.map(x => String(x.Code));
    for (const p of props) {
      p.deja = codes.includes(String(p.code));
      const adr = objet(p.adresse) ? p.adresse : {};
      if (!p.deja && Object.keys(adr).length) {
        for (const ex of existants) {
          const ea = objet(ex.Adresse) ? ex.Adresse : {};
          if (Object.entries(adr).every(([k, v]) => String(ea[k] ?? '') === enTexte(v))) { p.deja = true; break; }
        }
      }
    }
    return props;
  });
  route('connect_explorer', async (c) => {
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const [cx] = await connexionDemandee(b);
    if (cx.Protocole !== 'modbus') throw new ErreurApi("L'explorateur ne concerne que Modbus.");
    const p = creer(cx, env());
    const r = await p.explorer(entier(b.unite ?? 1), String(b.table ?? 'holding'), entier(b.debut ?? 0), entier(b.nombre ?? 20));
    await p.fermer();
    return r;
  });
  route('connect_collecter', async (c) => {
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const pa = db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id: entier(b.id ?? 0) });
    if (!pa) throw new ErreurApi('Connexion introuvable.', 404);
    if (pa.Protocole === 'ocpp') throw new ErreurApi("Une borne envoie ses données d'elle-même : rien à lire.");
    if (enHotspot(pa) && !hotspotDirect) throw new ErreurApi(MSG_HOTSPOT, 409);
    const d = depot();
    return Collecte.connexion(d, new Alarmes(d, org), pa, org, env());
  });

  // ── Détection sur le réseau ──────────────────────────────────────────────
  route('connect_detection', async (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_detection', 404);
    lecteur(c, ECRITURE); exigerActif();
    const d = depot();
    const bats = Batiments.lister(db, await d.passerelles()).map(b => ({ Id: b.Id, Nom: b.Nom, NbConnexions: b.NbConnexions, Plages: b.Plages.map(p => ({ texte: p.texte, origine: p.origine })) }));
    return { suggestions: await Detection.suggestions(s.reseau), ports: Detection.PORTS, protocoles: Detection.PROTOCOLES, max_adresses: Detection.MAX_ADRESSES,
      max_adresses_batiments: Batiments.MAX_ADRESSES_DETECTION, sockets: true, batiments: bats, exclusions: { plages: d.plagesExclues(), appareils: d.exclusions() } };
  });
  route('connect_detecter', async (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const demandes = b.protocoles === undefined || b.protocoles === null ? Detection.PROTOCOLES : enTableau(b.protocoles).map(String);
    const protocoles = Detection.PROTOCOLES.filter(p => demandes.includes(p));
    if (!protocoles.length) throw new ErreurApi('Choisissez au moins un protocole.', 422);
    const reseau = protocoles.filter(p => !['csv', 'ocpp'].includes(p));
    const d = depot(), pas = await d.passerelles();
    const batiments = Batiments.lister(db, pas);
    let cible = null, parBatiments = false;
    if (b.batiment !== undefined && b.batiment !== '' && b.batiment !== null) {
      parBatiments = true;
      cible = b.batiment === 'tous' ? null : entier(b.batiment);
      if (cible !== null && !batiments.some(x => x.Id === cible)) throw new ErreurApi('Bâtiment introuvable.', 404);
      const [plageB] = Batiments.plageDetection(batiments, cible);
      if (plageB === '' && reseau.length) {
        throw new ErreurApi(cible !== null
          ? "Ce bâtiment n'a pas encore de réseau : indiquez ses adresses (onglet Bâtiments), ou saisissez-les dans « Autres adresses »."
          : "Aucun bâtiment n'a de réseau pour l'instant : indiquez-les dans l'onglet Bâtiments, ou saisissez des adresses.", 422);
      }
      b.plage = plageB;
    }
    const max = parBatiments ? Batiments.MAX_ADRESSES_DETECTION : Detection.MAX_ADRESSES;
    let [ips, err] = reseau.length || String(b.plage ?? '').trim() !== '' ? await Detection.cibles(String(b.plage ?? ''), max, s.reseau) : [[], []];
    if (err.length && parBatiments) err.push('Lancez plutôt la détection bâtiment par bâtiment.');
    if (err.length) throw new ErreurApi(err.join('\n'), 422);
    let exclues = 0;
    const [plagesEx] = Batiments.plages(d.plagesExclues());
    if (plagesEx.length && ips.length) {
      const avant = ips.length;
      ips = ips.filter(ip => Batiments.contient(plagesEx, ip) === null);
      exclues = avant - ips.length;
      if (reseau.length && !ips.length) throw new ErreurApi('Toutes ces adresses sont dans les « adresses à ne jamais parcourir ».', 422);
    }
    if (reseau.length && !ips.length) throw new ErreurApi('Indiquez les adresses à parcourir, par exemple 192.168.20.0/24.', 422);
    if (reseau.length) s.limiter('connect_detecter_' + String(user.Login).toLowerCase(), 10, 900);
    const t0 = performance.now();
    let budget = flottant(reglage(s.fichiers, 'detection_budget_secondes', 90));
    if (parBatiments) budget = Math.min(180.0, Math.max(budget, budget * ips.length / Detection.MAX_ADRESSES));
    const det = new Detection.Detection(env(), budget);
    let trouves = await det.detecter(ips, protocoles, objet(b.ports) ? b.ports : {});
    trouves = Detection.rapprocher(trouves, pas, batiments, cible);
    const ignores = {};
    for (const x of d.exclusions()) ignores[x.Type + '|' + x.Valeur] = entier(x.Id);
    for (const t of trouves) t.ignore = ignores['appareil|' + Detection.cle(t)] ?? ((t.hote ?? '') !== '' ? (ignores['machine|' + String(t.hote).toLowerCase()] ?? null) : null);
    return { equipements: trouves, duree: Math.round((performance.now() - t0) / 100) / 10, incomplet: det.tempsEcoule(), plage: String(b.plage ?? ''), adresses_exclues: exclues, ...det.statistiques() };
  });
  route('connect_exclusions', (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const op = String(b.op ?? ''), d = depot();
    if (op === 'ignorer') {
      const ids = [];
      for (const a of enTableau(b.appareils).slice(0, 200)) {
        if (!a || typeof a !== 'object') continue;
        const machine = !vide(a.machine) && !!estIp(String(a.hote ?? ''));
        const cleA = machine ? String(a.hote).toLowerCase() : Detection.cle(a);
        if (/^\w+\|\|0$/.test(cleA)) { ids.push(null); continue; }
        ids.push(d.ignorer(machine ? 'machine' : 'appareil', cleA, String(a.nom ?? ''), String(user.Login)));
      }
      return { ids };
    }
    if (op === 'retirer') { d.retirerExclusion(entier(b.id ?? 0)); return { retire: true }; }
    if (op === 'plages') {
      const [pl, err] = Batiments.plages(String(b.plages ?? '').trim());
      if (err.length) throw new ErreurApi(err.join('\n'), 422);
      d.enregistrerPlagesExclues(pl.map(p => p.texte).join(', '), String(user.Login));
      return { plages: pl.map(p => p.texte).join(', ') };
    }
    throw new ErreurApi('Opération inconnue.', 400);
  });
  route('connect_detection_creer', async (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const avecPoints = !vide(b.decouvrirPoints);
    const d = depot(), out = [];
    const echeance = Date.now() + 150000;
    const z = (n) => String(n).padStart(2, '0'), auj = new Date(), jour = `${z(auj.getDate())}/${z(auj.getMonth() + 1)}/${auj.getFullYear()}`;
    for (const e of enTableau(b.equipements).slice(0, 100)) {
      if (!e || typeof e !== 'object') continue;
      const proto = String(e.protocole ?? '');
      const nom = String(e.nom ?? '').trim() || proto;
      const [v, err] = await d.normaliserPasserelle({ protocole: proto, nom, hote: String(e.hote ?? ''), port: e.port ?? null, identifiant: String(e.identifiant ?? ''),
        parametres: objet(e.parametres) ? e.parametres : {}, batimentId: e.batimentId ?? (b.batimentId ?? null), actif: true,
        description: couper(`Détectée automatiquement le ${jour}. ` + String(e.details ?? ''), 1000) });
      if (err.length) { out.push({ nom, id: null, points: 0, erreur: err.join(' ') }); continue; }
      const pid = await d.creerPasserelle(v, String(user.Login));
      const ligne = { nom: v.Nom, id: pid, protocole: proto, points: 0, erreur: null };
      const desc = description(proto) || {};
      if (avecPoints && desc.decouverte && Date.now() < echeance) {
        try {
          const pa = db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id: pid });
          const p = creer(await d.connexionPilote(pa, org), env());
          const props = await p.decouvrir();
          await p.fermer();
          props.slice(0, 300).forEach((x, i) => {
            const [vp, errp] = d.normaliserPoint({ passerelleId: pid, nom: x.nom ?? '', code: x.code ?? '', nature: x.nature ?? 'mesure', unite: x.unite ?? '', adresse: objet(x.adresse) ? x.adresse : {}, ordre: i });
            if (errp.length) return;
            d.creerPoint(vp, String(user.Login));
            ligne.points++;
          });
          if (!props.length) ligne.erreur = "aucun point proposé par l'équipement pour l'instant";
        } catch (ex) { ligne.erreur = 'découverte des points impossible : ' + ex.message; }
      }
      out.push(ligne);
    }
    return { connexions: out, creees: out.filter(x => x.id).length };
  });

  // ── Bâtiments ────────────────────────────────────────────────────────────
  route('connect_batiments', async (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_batiments', 404);
    lecteur(c); exigerActif();
    const pas = await depot().passerelles();
    const bats = Batiments.lister(db, pas);
    const etat = {};
    for (const pa of pas) {
      const k = entier(pa.BatimentId ?? 0);
      etat[k] ??= { ok: 0, erreur: 0, autre: 0, alarmes: 0 };
      const e = !entier(pa.Actif) ? 'autre' : ((pa.Etat ?? '') === 'ok' ? 'ok' : ((pa.Etat ?? '') === 'erreur' ? 'erreur' : 'autre'));
      etat[k][e]++;
      etat[k].alarmes += entier(pa.NbAlarmes ?? 0);
    }
    const sortie = bats.map(b => ({ ...b, Etats: etat[b.Id] ?? { ok: 0, erreur: 0, autre: 0, alarmes: 0 }, Plages: b.Plages.map(p => ({ texte: p.texte, origine: p.origine })) }));
    return { batiments: sortie, sans_batiment: pas.filter(p => !entier(p.BatimentId ?? 0)).length, rangeables: Batiments.rangeables(pas, Batiments.lister(db, pas)) };
  });
  route('connect_batiment', (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const [err, avert] = Batiments.enregistrer(db, entier(b.id ?? 0), String(b.reseaux ?? ''), String(b.motsCles ?? ''), String(user.Login));
    if (err.length) throw new ErreurApi(err.join('\n'), 422);
    return { avertissements: avert };
  });
  route('connect_batiments_ranger', async (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const d = depot(), pas = await d.passerelles();
    const liste = Batiments.rangeables(pas, Batiments.lister(db, pas));
    const ids = Array.isArray(b.ids) || objet(b.ids) ? enTableau(b.ids).map(entier) : null;
    let n = 0;
    for (const r of liste) { if (ids !== null && !ids.includes(r.id)) continue; d.rangerPasserelle(r.id, r.batimentId, String(user.Login)); n++; }
    return { rangees: n };
  });

  // ── Parcours guidé ───────────────────────────────────────────────────────
  route('connect_parcours', async (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_parcours', 404);
    lecteur(c); exigerActif();
    const d = depot(), pas = await d.passerelles();
    const bats = Batiments.lister(db, pas);
    const actives = pas.filter(p => entier(p.Actif));
    const hs = actives.filter(p => enHotspot(p));
    const couverts = new Set(); let tous = false;
    for (const r of d.releveurs()) {
      if (!entier(r.Actif)) continue;
      const ids = String(r.Connexions ?? '').split(',').map(entier).filter(Boolean);
      if (!ids.length) tous = true;
      for (const i of ids) couverts.add(i);
    }
    return {
      hotspots: hs.length, hotspots_sans_releveur: tous ? 0 : hs.filter(p => !couverts.has(entier(p.Id))).length,
      hotspots_jamais_releves: hs.filter(p => vide(p.DerniereCollecte)).length,
      batiments: bats.length, batiments_avec_reseau: bats.filter(b => b.Plages.length).length, connexions: pas.length,
      en_defaut: actives.filter(p => (p.Etat ?? '') === 'erreur' && !enHotspot(p)).length, sans_batiment: pas.filter(p => !entier(p.BatimentId ?? 0)).length,
      sans_points: actives.filter(p => p.Protocole !== 'ocpp' && !entier(p.NbPoints)).length, points: pas.reduce((t, p) => t + entier(p.NbPoints), 0),
      regles: d.regles().length, liaisons: d.liaisons().length, bornes: pas.filter(p => p.Protocole === 'ocpp').length, bornes_inconnues: 0,
    };
  });

  // ── PC releveurs ─────────────────────────────────────────────────────────
  route('connect_releveurs', async (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_releveurs', 404);
    lecteur(c, ECRITURE); exigerActif();
    const d = depot(), hotspots = [];
    for (const pa of await d.passerelles()) {
      if (!enHotspot(pa)) continue;
      const prm = objet(pa.Parametres) ? pa.Parametres : {};
      hotspots.push({ Id: entier(pa.Id), Nom: pa.Nom, Protocole: pa.Protocole, Hote: pa.Hote, Port: pa.Port, Acces: accesHorsReseau(pa), UrlBase: String(prm.url_base ?? ''),
        Ssid: String(prm.wifi_ssid ?? ''), NbPoints: entier(pa.NbPoints), Etat: pa.Etat, Actif: entier(pa.Actif), DernierContact: pa.DernierContact, DerniereCollecte: pa.DerniereCollecte,
        DerniereErreur: pa.DerniereErreur, BatimentNom: pa.BatimentNom ?? null, IntervalleSecondes: entier(pa.IntervalleSecondes), ReconEtat: pa.ReconEtat ?? '', ReconDate: pa.ReconDate ?? null });
    }
    return { releveurs: d.releveurs(), hotspots, url: s.origine || '', version_collecteur: Releveur.versionCollecteur() };
  });
  route('connect_releveur_enregistrer', (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const nom = String(b.nom ?? '').trim();
    if (nom === '') throw new ErreurApi('Donnez un nom au PC (ex. « PC accueil mairie »).', 422);
    const ids = enTableau(b.connexions).map(entier).filter(Boolean);
    let id = entier(b.id ?? 0);
    const d = depot();
    if (id) {
      if (!d.releveur(id)) throw new ErreurApi('PC releveur introuvable.', 404);
      d.modifierReleveur(id, nom, ids, !('actif' in b) || booleen(b.actif), String(user.Login));
    } else id = d.creerReleveur(nom, ids, String(user.Login));
    return { id };
  });
  route('connect_releveur_supprimer', (c) => {
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const d = depot(), r = d.releveur(entier(b.id ?? 0));
    if (!r) throw new ErreurApi('PC releveur introuvable.', 404);
    d.supprimerReleveur(entier(r.Id));
    return { supprime: true };
  });
  route('connect_releveur_paquet', (c) => {
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    if (!depot().releveur(entier(b.id ?? 0))) throw new ErreurApi('PC releveur introuvable.', 404);
    if (entier(s.session.connect_elevation ?? 0) < maintenantTs()) throw new ErreurApi("Confirmez votre identité : le collecteur donne accès aux clés Wi-Fi et aux identifiants des appareils qu'il relève.", 428);
    throw new ErreurApi("Le collecteur des PC releveurs envoie ses relevés à un serveur Larka : il ne peut pas les envoyer à ce téléphone. "
      + "Ici, rejoignez plutôt le Wi-Fi de l'appareil avec le téléphone et utilisez « Relever maintenant ».", 409);
  });

  // ── Points ───────────────────────────────────────────────────────────────
  route('connect_points', async (c) => {
    const user = s.requireAuth(); exigerActif();
    const d = depot();
    if (c.methode === 'GET') {
      s.requireRole(user, LECTURE);
      if (c.id) { const p = d.point(c.id); if (!p) throw new ErreurApi('Point introuvable.', 404); return p; }
      return d.points(intOuNull(c.q.passerelle_id));
    }
    s.requireRole(user, ECRITURE);
    if (c.methode === 'DELETE') {
      if (!c.id || !d.point(c.id)) throw new ErreurApi('Point introuvable.', 404);
      d.supprimerPoint(c.id);
      return 'OK';
    }
    const b = corps(c);
    const existant = c.methode === 'PUT' ? (c.id ? d.point(c.id) : null) : null;
    if (c.methode === 'PUT' && !existant) throw new ErreurApi('Point introuvable.', 404);
    const [v, err] = await d.normaliserPoint(b, existant);
    if (err.length) throw new ErreurApi(err.join('\n'), 422);
    if (c.methode === 'POST') return { id: await d.creerPoint(v, String(user.Login)) };
    await d.modifierPoint(c.id, v, String(user.Login));
    return 'OK';
  });
  route('connect_points_importer', async (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const pid = entier(b.passerelleId ?? 0), d = depot();
    let crees = 0; const erreurs = [];
    const liste = enTableau(b.points).slice(0, 500);
    for (let i = 0; i < liste.length; i++) {
      const p = liste[i];
      if (!p || typeof p !== 'object') continue;
      const [v, err] = await d.normaliserPoint({ passerelleId: pid, nom: p.nom ?? '', code: p.code ?? '', nature: p.nature ?? 'mesure', unite: p.unite ?? '', adresse: objet(p.adresse) ? p.adresse : {}, ordre: i });
      if (err.length) { erreurs.push((p.nom ?? '?') + ' : ' + err.join(' ')); continue; }
      await d.creerPoint(v, String(user.Login));
      crees++;
    }
    return { crees, erreurs };
  });
  route('connect_points_supprimer', (c) => {
    if (c.methode !== 'POST') throw new ErreurApi('Action inconnue : connect_points_supprimer', 404);
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c), d = depot();
    let n = 0;
    for (const pid of [...new Set(enTableau(b.ids).map(entier))].slice(0, 500)) if (pid > 0 && d.point(pid)) { d.supprimerPoint(pid); n++; }
    return { supprimes: n };
  });

  // ── Détection d'un appareil hors réseau par le PC releveur ───────────────
  route('connect_reconnaissance', async (c) => {
    const user = s.requireAuth(); exigerActif();
    const d = depot();
    if (c.methode === 'GET') {
      s.requireRole(user, LECTURE);
      const pa = c.id ? await d.passerelle(c.id) : null;
      if (!pa) throw new ErreurApi('Connexion introuvable.', 404);
      const [rapport, date, demandee] = d.reconLire(c.id);
      const an = Reconnaissance.analyser(rapport, d.points(c.id), pa);
      return { date, demandee, protocole: pa.Protocole, quand: rapport?.quand ?? null, version: rapport?.version ?? null, releveurs: Releveur.releveursDe(db, c.id),
        version_collecteur: Releveur.versionCollecteur(), ...an };
    }
    s.requireRole(user, ECRITURE);
    const b = corps(c);
    const pid = entier(b.id ?? 0);
    const pa = pid ? await d.passerelle(pid) : null;
    if (!pa) throw new ErreurApi('Connexion introuvable.', 404);
    if (!enHotspot(db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id: pid }) || {})) throw new ErreurApi('La détection par le PC releveur concerne les appareils hors réseau (hotspot ou câble direct).', 422);
    const op = String(b.op ?? '');
    if (op === 'demander') { d.reconDemander(pid); return 'OK'; }
    if (op !== 'appliquer') throw new ErreurApi('Opération inconnue.', 400);
    const [rapport] = d.reconLire(pid);
    const an = Reconnaissance.analyser(rapport, d.points(pid), pa);
    if (!vide(b.reglages)) {
      if (!an.suggestion) throw new ErreurApi("Aucun réglage à appliquer : le PC n'a rien trouvé d'exploitable.", 422);
      const [ok, err] = await d.reconAppliquer(pid, an.suggestion, !vide(b.supprimerPoints), String(user.Login));
      if (!ok) throw new ErreurApi(err.join('\n'), 422);
    }
    const parCode = {};
    for (const p of an.points) parCode[p.code] = p;
    let crees = 0; const erreurs = [];
    const liste = enTableau(b.points).slice(0, Reconnaissance.MAX_POINTS);
    for (let i = 0; i < liste.length; i++) {
      const x = liste[i];
      if (!x || typeof x !== 'object' || !parCode[String(x.code ?? '')]) continue;
      const p = parCode[String(x.code)];
      const [v, err] = await d.normaliserPoint({ passerelleId: pid, nom: String(x.nom ?? '').trim() || p.nom, code: p.code, nature: String(x.nature ?? p.nature), unite: String(x.unite ?? p.unite),
        adresse: p.adresse, coefficient: p.coefficient ?? 1, ordre: i });
      if (err.length) { erreurs.push(p.nom + ' : ' + err.join(' ')); continue; }
      await d.creerPoint(v, String(user.Login));
      crees++;
    }
    return { crees, erreurs, protocole: (await d.passerelle(pid))?.Protocole ?? '' };
  });

  // ── Règles d'alarme ──────────────────────────────────────────────────────
  route('connect_regles', async (c) => {
    const user = s.requireAuth(); exigerActif();
    const d = depot();
    if (c.methode === 'GET') {
      s.requireRole(user, LECTURE);
      const al = new Alarmes(d, org), regles = d.regles(intOuNull(c.q.point_id)), pts = new Map();
      for (const r of regles) {
        const k = entier(r.PointId);
        if (!pts.has(k)) pts.set(k, d.point(k));
        const pt = pts.get(k);
        r.Description = pt ? al.texteRegle(pt, r, anglais(c)) : '';
        r.PointNom = pt?.Nom ?? ''; r.PointUnite = pt?.Unite ?? ''; r.PasserelleNom = pt?.PasserelleNom ?? ''; r.BatimentNom = pt?.BatimentNom ?? null;
      }
      return regles;
    }
    s.requireRole(user, ECRITURE);
    if (c.methode === 'DELETE') { if (c.id) d.supprimerRegle(c.id); return 'OK'; }
    const b = corps(c);
    const existante = c.methode === 'PUT' ? (c.id ? db.fetchOne('SELECT * FROM ConnectRegles WHERE Id = :id', { id: c.id }) : null) : null;
    if (c.methode === 'PUT' && !existante) throw new ErreurApi('Règle introuvable.', 404);
    const [v, err] = await d.normaliserRegle(b, existante);
    if (err.length) throw new ErreurApi(err.join('\n'), 422);
    return { id: await d.enregistrerRegle(c.methode === 'PUT' ? c.id : null, v, String(user.Login)) };
  });

  // ── Liaisons et échéances ────────────────────────────────────────────────
  route('connect_liaisons', async (c) => {
    const user = s.requireAuth(); exigerActif();
    const d = depot();
    if (c.methode === 'GET') {
      s.requireRole(user, LECTURE);
      const liste = d.liaisons(intOuNull(c.q.point_id));
      if (anglais(c)) for (const x of liste) x.Description = libelle(x, true);
      return liste;
    }
    s.requireRole(user, ECRITURE);
    if (c.methode === 'DELETE') { if (c.id) d.supprimerLiaison(c.id); return 'OK'; }
    const b = corps(c);
    const existante = c.methode === 'PUT' ? (c.id ? d.liaison(c.id) : null) : null;
    if (c.methode === 'PUT' && !existante) throw new ErreurApi('Liaison introuvable.', 404);
    const [v, err] = await d.normaliserLiaison(b, existante);
    if (err.length) throw new ErreurApi(err.join('\n'), 422);
    return { id: await d.enregistrerLiaison(c.methode === 'PUT' ? c.id : null, v, String(user.Login)) };
  });
  route('connect_liaison_apercu', async (c) => {
    lecteur(c, ECRITURE); exigerActif();
    const b = corps(c), d = depot();
    const [v, err] = await d.normaliserLiaison(b, null);
    if (v === null) throw new ErreurApi(err.join('\n'), 422);
    const ap = new Liaisons(d, new Alarmes(d, org)).apercu(v);
    if (anglais(c)) ap.libelle = libelle(v, true);
    return { ...ap, erreurs: err };
  });
  route('connect_executions', (c) => {
    if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_executions', 404);
    lecteur(c); exigerActif();
    const st = c.q.statut ?? null, d = depot();
    if (st === 'attente') return d.executionsEnAttente();
    return d.executions(intOuNull(c.q.liaison_id), entier(c.q.limite ?? 200), ['anomalie', 'a_valider', 'manquant', 'automatique', 'rattrape', 'valide', 'rejete', 'erreur'].includes(st) ? st : null);
  });
  const executionAction = (valider) => (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c), d = depot();
    const l = new Liaisons(d, new Alarmes(d, org));
    let r;
    if (valider && !vide(b.liaison)) r = l.validerTout(entier(b.liaison), String(user.Login));
    else r = valider
      ? l.valider(entier(b.id ?? 0), b.valeur !== undefined && b.valeur !== null && b.valeur !== '' ? nombre(b.valeur) : null, String(user.Login))
      : l.rejeter(entier(b.id ?? 0), String(user.Login), couper(String(b.motif ?? '').trim(), 200));
    if (!r.ok) throw new ErreurApi(r.message, 409);
    return r;
  };
  route('connect_execution_valider', executionAction(true));
  route('connect_execution_rejeter', executionAction(false));

  // ── Historiques ──────────────────────────────────────────────────────────
  route('connect_sessions', (c) => { if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_sessions', 404); lecteur(c); exigerActif(); return depot().sessionsVE(intOuNull(c.q.passerelle_id), entier(c.q.limite ?? 200)); });
  route('connect_commandes', (c) => { if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_commandes', 404); lecteur(c); exigerActif(); return depot().commandes(entier(c.q.limite ?? 100)); });
  route('connect_fichiers', (c) => { if (c.methode !== 'GET') throw new ErreurApi('Action inconnue : connect_fichiers', 404); lecteur(c); exigerActif(); return depot().fichiers(entier(c.q.passerelle_id ?? 0)); });

  // ── Confirmation d'identité (avant toute écriture vers un équipement) ────
  route('connect_confirmer_identite', (c) => {
    const user = lecteur(c, ECRITURE); exigerActif();
    const b = corps(c);
    const cle = 'connect_identite_' + String(user.Login).toLowerCase();
    const t = Date.now() / 1000;
    const essais = (s.limites.get(cle) || []).filter(x => t - x < 600);
    s.limites.set(cle, essais);
    if (essais.length >= 5) throw new ErreurApi('Trop de tentatives. Réessayez dans quelques minutes.', 429);
    const provider = String(user.Provider ?? 'local').toLowerCase() || 'local';
    let ok = false;
    if (provider === 'local') {
      const u = db.fetchOne('SELECT MotDePasse, Actif FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) LIMIT 1', { login: String(user.Login) });
      ok = typeof b.motDePasse === 'string' && !!u && entier(u.Actif ?? 0) === 1 && !vide(u.MotDePasse) && verifier(b.motDePasse, String(u.MotDePasse));
    } else {
      if (maintenantTs() - entier(s.session._authentifie_le ?? 0) > 600) {
        throw new ErreurApi(`Pour confirmer votre identité, déconnectez-vous puis reconnectez-vous avec votre compte ${provider[0].toUpperCase() + provider.slice(1)}, et refaites l'action dans les 10 minutes.`, 403);
      }
      ok = !vide(b.confirme);
    }
    if (!ok) { essais.push(t); throw new ErreurApi('Mot de passe incorrect.', 403); }
    s.session.connect_elevation = maintenantTs() + 300;
    return { secondes: 300 };
  });
  const exigerIdentite = () => { if (entier(s.session.connect_elevation ?? 0) < maintenantTs()) throw new ErreurApi("Confirmez votre identité avant d'agir sur un équipement.", 428); };

  route('connect_ecrire', async (c) => {
    const user = lecteur(c, ECRITURE); exigerActif(); exigerIdentite();
    const b = corps(c), d = depot();
    const pt = d.point(entier(b.pointId ?? 0));
    if (!pt) throw new ErreurApi('Point introuvable.', 404);
    const unite = String(pt.Unite ?? '').trim();
    if (!entier(pt.EcritureAutorisee)) throw new ErreurApi("Ce point n'est pas déclaré inscriptible.", 403);
    const relacher = !vide(b.relacher);
    const valeur = relacher ? null : nombre(b.valeur ?? null);
    if (!relacher) {
      if (valeur === null) throw new ErreurApi('Valeur non numérique.', 422);
      if ((pt.MinEcriture !== null && valeur < flottant(pt.MinEcriture)) || (pt.MaxEcriture !== null && valeur > flottant(pt.MaxEcriture))) {
        const plage = nombreFr(flottant(pt.MinEcriture)) + ' à ' + nombreFr(flottant(pt.MaxEcriture)) + (unite !== '' ? ` ${unite}` : '');
        throw new ErreurApi(`Valeur hors de la plage permise (${plage}).`, 422);
      }
    }
    const pa = db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id: entier(pt.PasserelleId) });
    if (!pa || !entier(pa.Actif)) throw new ErreurApi('Connexion désactivée.', 409);
    db.execute("INSERT INTO ConnectCommandes (PasserelleId, PointId, Commande, Valeur, Statut, Demandeur, DateDemande) VALUES (?, ?, ?, ?, 'en_cours', ?, ?)",
      [entier(pa.Id), entier(pt.Id), relacher ? 'relacher' : 'ecrire', relacher ? null : String(valeur), String(user.Login), maintenant()]);
    const cmd = db.lastId();
    let r;
    try { const p = creer(await d.connexionPilote(pa, org), env()); r = await p.ecrire(pt, relacher ? null : valeur); await p.fermer(); }
    catch (e) { r = { ok: false, message: 'Erreur : ' + e.message }; }
    db.execute('UPDATE ConnectCommandes SET Statut = ?, DateExecution = ?, Reponse = ? WHERE Id = ?', [r.ok ? 'reussie' : 'echec', maintenant(), couper(String(r.message), 300), cmd]);
    if (r.ok) {
      try {
        const p2 = creer(await d.connexionPilote(pa, org), env());
        const lu = await p2.lire([pt]);
        await p2.fermer();
        if (Object.keys(lu).length) d.enregistrerLectures({ [entier(pt.Id)]: pt }, lu);
      } catch (_) { /* la prochaine collecte rattrapera */ }
    }
    if (!r.ok) throw new ErreurApi(r.message, 502);
    return r;
  });
  route('connect_commande_borne', (c) => {
    lecteur(c, ECRITURE); exigerActif(); exigerIdentite();
    const b = corps(c);
    const pa = db.fetchOne("SELECT * FROM ConnectPasserelles WHERE Id = :id AND Protocole = 'ocpp'", { id: entier(b.passerelleId ?? 0) });
    if (!pa) throw new ErreurApi('Borne introuvable.', 404);
    if (!Object.prototype.hasOwnProperty.call(COMMANDES, String(b.commande ?? ''))) throw new ErreurApi('Commande inconnue.', 422);
    if (!PiloteOcpp.etatService().en_marche) throw new ErreurApi('Le service OCPP ne tourne pas : la commande ne peut pas être transmise.', 409);
    throw new ErreurApi('Le service OCPP ne tourne pas : la commande ne peut pas être transmise.', 409);
  });

  // ── Collecte périodique (app ouverte) : appelée par la page toutes les minutes ──
  s.route('connect_passage', async (c) => {
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée.', 405);
    s.requireAuth();
    const r = await Collecte.executer(db, env(), false, null);
    return { actif: r.actif, organisations: r.organisations.map(o => { const x = { ...o }; delete x.connexions; return x; }) };
  });
}
/** json_ok($tableau) d'un tableau à clés entières : PHP rend [] s'il est vide. */
function enObjetVideListe(o) { return Object.keys(o).length ? o : []; }
function enTexte(v) { return v === true ? '1' : v === false || v === null || v === undefined ? '' : typeof v === 'object' ? 'Array' : String(v); }

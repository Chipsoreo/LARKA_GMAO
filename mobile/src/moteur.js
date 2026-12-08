// Larka mobile — moteur : le serveur de Larka, en JavaScript, dans l'app.
//
// Ce worker remplace le serveur. Il ouvre la base SQLite de l'appareil, puis
// répond aux appels « api/index.php?action=… » que la page lui transmet
// (src/pont.js), avec le serveur JavaScript de src/serveur/.
//
// Données : la base et les fichiers (photos, plans…) vivent en mémoire pendant
// l'exécution et sont recopiés dans IndexedDB après chaque requête qui a
// modifié quelque chose — par blocs de 256 Ko, seuls les blocs changés.
import { Base } from './serveur/base.js';
import { creerServeur } from './serveur/index.js';
import { creerReseauPont } from './serveur/connect/reseau-pont.js';
import { hacher, aujourdhui } from './serveur/noyau.js';
import { creerSchema, mettreANiveau } from './serveur/schema.js';
import { ClientSynchro } from './serveur/synchro/client.js';

/* global __LARKA_VERSION__ */
const VERSION = typeof __LARKA_VERSION__ === 'string' ? __LARKA_VERSION__ : '';
const BASE_DONNEES = 'data/gmao.db';
const SESSION = 'data/sessions/session.json';
const BLOC = 262144;                                   // 256 Ko
const MAGASIN = 'larka-mobile';

let base = null, serveur = null, idb = null, synchro = null;
// Écrans masqués tant que l'appareil n'est relié à aucun serveur central : ils supposent
// plusieurs utilisateurs (demandes, mobilité), un service en ligne (Légifrance, Chorus Pro)
// ou une supervision permanente (Larka Connect). Ils restent dans l'app, prêts à servir.
const PAGES_SANS_SERVEUR = ['demandes', 'mobilite_carbone', 'legifrance', 'chorus'];
// Larka Connect (supervision, alarmes techniques, connexions) : jamais dans l'app. Elle sert quand le
// réseau manque ; la supervision continue, c'est le serveur qui la tient (le téléphone, lui, ne
// collecte qu'app ouverte). Les relevés manuels passent par Énergie.
const PAGES_JAMAIS = ['connect', 'connect_alarmes', 'connect_config'];
let livreesCache = null;
/** Packs de langue, thèmes et modules livrés avec Larka (moteur/livrees.json), lus une seule fois. */
function chargerLivrees() {
  livreesCache ??= fetch(new URL('livrees.json', import.meta.url)).then(r => r.json()).catch(() => ({ catalogue: 0, thematiques: [], modules: [] }));
  return livreesCache;
}
let iconesCache = null;
/** Bibliothèque Lucide complète, livrée avec l'interface (js/lucide-complet.json). */
function chargerIcones() {
  iconesCache ??= fetch(new URL('../js/lucide-complet.json', import.meta.url)).then(r => r.json()).catch(() => { iconesCache = null; return { icones: {} }; });
  return iconesCache;
}
let aideCache = null;
/** Fiches de l'écran Aide (moteur/aide.json), lues à la première ouverture de l'écran. */
function chargerAide() {
  aideCache ??= fetch(new URL('aide.json', import.meta.url)).then(r => r.json()).catch(() => { aideCache = null; return { categories: {}, fiches: [] }; });
  return aideCache;
}
const fichiers = new Map();      // chemin → Uint8Array (tout ce qui est durable, base comprise)
const dates = new Map(), ouverture = Date.now();   // chemin → date d'écriture (ms)
const modifies = new Set();      // chemins à recopier dans IndexedDB
let etat = {};                   // chemin → { taille, blocs: [empreintes] } : ce qui est dans IndexedDB
let modifsBase = 0;              // compteur de modifications de la base au dernier export
let sessionEcrite = '';
let sauvegardeEnCours = Promise.resolve();
let minuterie = null;

// ── IndexedDB ───────────────────────────────────────────────────────────────
function ouvrirMagasin() {
  return new Promise((ok, ko) => {
    const r = indexedDB.open(MAGASIN, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('blocs'); r.result.createObjectStore('fichiers'); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
}
function tx(magasins, mode, travail) {
  return new Promise((ok, ko) => {
    const t = idb.transaction(magasins, mode);
    let resultat;
    t.oncomplete = () => ok(resultat);
    t.onerror = t.onabort = () => ko(t.error || new Error('transaction interrompue'));
    resultat = travail(t);
  });
}
const tout = (t, magasin) => new Promise((ok, ko) => {
  const s = t.objectStore(magasin), cles = s.getAllKeys(), vals = s.getAll();
  vals.onsuccess = () => ok(cles.result.map((c, i) => [c, vals.result[i]]));
  vals.onerror = () => ko(vals.error);
});

// Empreinte d'un bloc (deux sommes de 32 bits indépendantes + longueur) : sert
// à repérer les blocs changés. Lue par mots de 32 bits quand c'est possible.
function empreinte(o) {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9, i = 0;
  if (o.byteOffset % 4 === 0 && o.length >= 4) {
    const mots = new Uint32Array(o.buffer, o.byteOffset, o.length >>> 2);
    for (let k = 0; k < mots.length; k++) {
      const m = mots[k];
      h1 = Math.imul(h1 ^ m, 0x01000193); h1 ^= h1 >>> 15;
      h2 = Math.imul(h2 + m, 0x85ebca6b); h2 ^= h2 >>> 13;
    }
    i = mots.length << 2;
  }
  for (; i < o.length; i++) { h1 = Math.imul(h1 ^ o[i], 0x01000193); h2 = Math.imul(h2 + o[i], 0x85ebca6b); h2 ^= h2 >>> 13; }
  return (h1 >>> 0).toString(36) + '.' + (h2 >>> 0).toString(36) + '.' + o.length.toString(36);
}

// ── Fichiers de données (interface donnée au serveur) ───────────────────────
const acces = {
  lire: (chemin) => fichiers.get(chemin) || null,
  existe: (chemin) => fichiers.has(chemin),
  ecrire: (chemin, octets) => { fichiers.set(chemin, octets instanceof Uint8Array ? octets : new Uint8Array(octets)); modifies.add(chemin); dates.set(chemin, Date.now()); },
  supprimer: (chemin) => { if (fichiers.delete(chemin)) modifies.add(chemin); dates.delete(chemin); },
  // Date de dernière écriture : connue pour ce qui a été écrit depuis l'ouverture de l'app,
  // sinon l'heure d'ouverture (les fichiers CSV de Connect s'en servent pour leur stabilité).
  modifie: (chemin) => (fichiers.has(chemin) ? dates.get(chemin) ?? ouverture : null),
  lister: (prefixe) => [...fichiers.keys()].filter(c => c.startsWith(prefixe)).sort(),
};

async function restaurer() {
  const [fiches, blocs] = await tx(['fichiers', 'blocs'], 'readonly', t => Promise.all([tout(t, 'fichiers'), tout(t, 'blocs')]));
  const parCle = new Map(blocs);
  etat = {};
  for (const [chemin, f] of fiches) {
    const octets = new Uint8Array(f.taille);
    let complet = true;
    for (let i = 0; i < f.blocs.length; i++) {
      const b = parCle.get(chemin + '#' + i);
      if (!b) { complet = false; break; }
      octets.set(b, i * BLOC);
    }
    if (!complet) continue;                        // fichier incomplet : ignoré
    fichiers.set(chemin, octets);
    etat[chemin] = { taille: f.taille, blocs: f.blocs };
  }
  return fiches.length;
}

// Recopie dans IndexedDB ce qui a changé depuis la dernière sauvegarde.
async function sauvegarder() {
  // La base : en OPFS, SQLite l'a déjà écrite (pages modifiées seulement) ; sinon, exportée
  // seulement si une écriture a eu lieu.
  const m = base.totalModifications();
  if (!base.opfs && m !== modifsBase) { fichiers.set(BASE_DONNEES, base.exporter()); modifies.add(BASE_DONNEES); modifsBase = m; }
  // La session (connexion gardée d'un lancement à l'autre).
  const session = JSON.stringify(serveur.session);
  if (session !== sessionEcrite) { fichiers.set(SESSION, new TextEncoder().encode(session)); modifies.add(SESSION); sessionEcrite = session; }
  if (!modifies.size) return 0;

  const ecritures = [], fiches = [], retraits = [], supprimes = [];
  for (const chemin of modifies) {
    const octets = fichiers.get(chemin), avant = etat[chemin];
    if (!octets) { if (avant) supprimes.push(chemin); continue; }
    const hashes = [];
    for (let i = 0, k = 0; i < octets.length || k === 0; i += BLOC, k++) {
      const bloc = octets.subarray(i, i + BLOC);
      const h = empreinte(bloc);
      hashes.push(h);
      if (!avant || avant.blocs[k] !== h) ecritures.push([chemin + '#' + k, bloc.slice()]);
      if (octets.length === 0) break;
    }
    for (let k = hashes.length; avant && k < avant.blocs.length; k++) retraits.push(chemin + '#' + k);
    fiches.push([chemin, { taille: octets.length, blocs: hashes }]);
  }
  modifies.clear();
  if (!ecritures.length && !retraits.length && !supprimes.length && fiches.every(([c, f]) => etat[c] && etat[c].taille === f.taille)) return 0;
  await tx(['fichiers', 'blocs'], 'readwrite', t => {
    const b = t.objectStore('blocs'), f = t.objectStore('fichiers');
    for (const [cle, octets] of ecritures) b.put(octets, cle);
    for (const cle of retraits) b.delete(cle);
    for (const [chemin, fiche] of fiches) f.put(fiche, chemin);
    for (const chemin of supprimes) {
      f.delete(chemin);
      for (let k = 0; k < etat[chemin].blocs.length; k++) b.delete(chemin + '#' + k);
    }
  });
  for (const [chemin, fiche] of fiches) etat[chemin] = fiche;
  for (const chemin of supprimes) delete etat[chemin];
  return ecritures.length;
}
function modsBaseForcer() { modifsBase = base.totalModifications(); }
function planifierSauvegarde(delai = 250) {
  clearTimeout(minuterie);
  minuterie = setTimeout(() => { viderSauvegarde().catch(e => self.postMessage({ type: 'alerte', message: 'Sauvegarde locale impossible : ' + (e && e.message || e) })); }, delai);
}
const mesures = { sauvegardes: 0, ms: 0, max: 0, actions: {} };          // pour le diagnostic
async function sauvegarderMesure() {
  const t = performance.now(), n = await sauvegarder(), d = performance.now() - t;
  mesures.sauvegardes++; mesures.ms += d; mesures.max = Math.max(mesures.max, d);
  return n;
}
function viderSauvegarde() {
  clearTimeout(minuterie);
  sauvegardeEnCours = sauvegardeEnCours.catch(() => {}).then(sauvegarderMesure);
  return sauvegardeEnCours;
}

// ── Démarrage ───────────────────────────────────────────────────────────────
function motDePasseInitial() {
  const o = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...o)).replace(/\+/g, 'K').replace(/\//g, 'x').replace(/=+$/, '');
}
// Réserve OPFS (stockage privé du navigateur) : la base y vit et s'y écrit page par page.
let reserve = null;
const CHEMIN_OPFS = '/gmao.db';
const MARQUE_OPFS = 'data/.base-opfs';
async function ouvrir(remplacer = null) {
  if (base) { base.fermer(); base = null; }
  let octets = remplacer || fichiers.get(BASE_DONNEES) || null;
  let existait = !!octets;
  if (reserve) {
    // Base déjà dans OPFS, sauf si une restauration la remplace ; une base encore dans
    // IndexedDB (version précédente de l'app) y est versée une fois, puis retirée d'IndexedDB.
    const presente = reserve.getFileNames().includes(CHEMIN_OPFS);
    if (presente && !remplacer) octets = null;
    existait = presente || !!octets;
    base = await Base.ouvrirOpfs(reserve, CHEMIN_OPFS, octets);
    if (fichiers.has(BASE_DONNEES)) { fichiers.delete(BASE_DONNEES); modifies.add(BASE_DONNEES); }
    if (!fichiers.has(MARQUE_OPFS)) acces.ecrire(MARQUE_OPFS, new TextEncoder().encode('La base de données est dans le stockage OPFS de l\'app.\n'));
  } else {
    // La base est dans OPFS mais la réserve n'a pas pu être prise (une autre fenêtre de Larka
    // la tient) : ne surtout pas repartir d'une base vide.
    if (fichiers.has(MARQUE_OPFS) && !octets) throw new Error('Larka est déjà ouvert dans une autre fenêtre : fermez-la, puis rechargez celle-ci.');
    base = await Base.ouvrir(octets);
  }
  let premierLancement = false;
  if (!existait) {
    // Base neuve : même schéma et mêmes données de départ que le serveur PHP.
    creerSchema(base);
    const initial = motDePasseInitial();
    base.execute("INSERT INTO Utilisateurs (Nom, Prenom, Login, MotDePasse, Role, DateCreation, Actif, MustChangePassword) VALUES ('Admin', 'Super', 'admin', :pwd, 'Gestionnaire', :date, 1, 1)",
      { pwd: hacher(initial), date: aujourdhui() });
    acces.ecrire('data/security/admin-initial.txt', new TextEncoder().encode(`Compte initial : admin\nMot de passe : ${initial}\n(à changer à la première connexion, puis supprimer ce fichier)\n`));
    premierLancement = true;
    modifsBase = -1;                                   // force l'export de la base neuve
  } else {
    modifsBase = base.totalModifications();
    if (await mettreANiveau(base)) modifsBase = -1;    // base d'une autre version ou d'un serveur : complétée, à réécrire
  }
  let session = {};
  try { const s = fichiers.get(SESSION); if (s) session = JSON.parse(new TextDecoder().decode(s)) || {}; } catch (_) { session = {}; }
  sessionEcrite = JSON.stringify(session);
  // Serveur central (facultatif) : capture des modifications si l'appareil est relié.
  // resoudre : un serveur en http:// n'est admis que sur le réseau local (nom résolu par le téléphone).
  synchro = new ClientSynchro({ db: base, fichiers: acces, version: VERSION, depart: creerSchema, resoudreNom: (nom) => pontReseau.reseau.resoudre(nom) });
  try { synchro.demarrer(); } catch (e) { console.warn('[synchro]', e); }
  serveur = creerServeur({ base, session, fichiers: synchro.envelopper(acces), version: VERSION, livrees: chargerLivrees, aide: chargerAide, icones: chargerIcones, reseau: pontReseau.reseau, origine,
    dansApp: true, pagesMasquees: () => (synchro && synchro.relie() ? PAGES_JAMAIS : [...PAGES_JAMAIS, ...PAGES_SANS_SERVEUR]) });
  return premierLancement;
}

let origine = '';
// Larka Connect : sockets du téléphone, par la page (greffon natif LarkaReseau).
const pontReseau = creerReseauPont((m) => self.postMessage(m));

async function demarrer(args = {}) {
  origine = String(args.origine || '');
  const t0 = performance.now();
  idb = await ouvrirMagasin();
  const restaures = await restaurer();
  const t1 = performance.now();
  // « ?sans-opfs » dans l'adresse (essais) : ancien stockage, base recopiée dans IndexedDB.
  reserve = args.sansOpfs ? null : await Base.reserveOpfs();
  // Page rechargée (après une liaison au serveur, une restauration…) : le moteur de la page
  // précédente peut tenir la réserve encore un instant. On patiente avant de conclure qu'une
  // autre fenêtre est ouverte.
  for (let i = 0; !reserve && !args.sansOpfs && fichiers.has(MARQUE_OPFS) && i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    reserve = await Base.reserveOpfs();
  }
  const premierLancement = await ouvrir();
  if (premierLancement || modifies.size) await viderSauvegarde();
  setInterval(() => passerSynchro('auto'), 60000);
  programmerSynchro(4000);
  return { premierLancement, restaures, version: VERSION, actions: serveur.actions().length, stockage: base.opfs ? 'opfs' : 'indexeddb',
    ms: { donnees: Math.round(t1 - t0), base: Math.round(performance.now() - t1) } };
}

// ── Requêtes ────────────────────────────────────────────────────────────────
async function requete({ methode, url, entetes, corps }) {
  const t0 = performance.now();
  const r = await serveur.traiter({ methode, url, entetes, corps: corps ? new Uint8Array(corps) : null });
  const action = /[?&]action=([^&]*)/.exec(url)?.[1] || '?', d = performance.now() - t0;
  const m = mesures.actions[action] ??= { n: 0, ms: 0, max: 0 };
  m.n++; m.ms += d; m.max = Math.max(m.max, d);
  planifierSauvegarde(methode === 'GET' || methode === 'HEAD' ? 1500 : 250);
  if (methode !== 'GET' && methode !== 'HEAD' && r.statut < 400) programmerSynchro(8000);
  const o = r.corps instanceof Uint8Array ? r.corps : new Uint8Array(r.corps || 0);
  return { statut: r.statut, entetes: r.entetes || {}, corps: o.buffer.slice(o.byteOffset, o.byteOffset + o.byteLength) };
}

// Ce qui part dans une sauvegarde : tout sauf la session en cours et le lien au serveur central
// (son jeton est propre à cet appareil ; une sauvegarde restaurée ailleurs repart non reliée).
const DANS_SAUVEGARDE = (chemin) => !chemin.startsWith('data/sessions/') && !chemin.startsWith('data/synchro/') && chemin !== MARQUE_OPFS;

// ── Serveur central ─────────────────────────────────────────────────────────
// L'app fonctionne seule ; reliée à un serveur Larka, elle se synchronise dès que le réseau le
// permet : chaque minute, quelques secondes après une modification, et à la demande. Un seul
// passage à la fois ; un serveur injoignable n'est pas une erreur (on réessaie plus tard).
let passage = null, avancement = '', minuterieSynchro = null, codeJuste = 0;
const signaler = (m) => self.postMessage({ type: 'synchro', ...m });
function programmerSynchro(delai) {
  if (!synchro || !synchro.relie()) return;
  clearTimeout(minuterieSynchro);
  minuterieSynchro = setTimeout(() => passerSynchro('auto'), delai);
}
function passerSynchro(raison) {
  if (!synchro || !synchro.relie()) return Promise.resolve(null);
  if (passage) return passage;
  if (raison === 'auto' && self.navigator && self.navigator.onLine === false) return Promise.resolve(null);
  passage = (async () => {
    try {
      const bilan = await synchro.synchroniser((t) => { avancement = t; signaler({ avancement: t }); });
      signaler({ bilan, etat: etatSynchro() });
      return bilan;
    } catch (e) {
      signaler({ erreur: String(e.message || e), etat: etatSynchro() });
      if (raison !== 'auto') throw e;
      return null;
    } finally {
      passage = null; avancement = '';
      planifierSauvegarde(0);
    }
  })();
  return passage;
}
function etatSynchro() {
  return { ...synchro.etat(), enCours: !!passage, avancement, enLigne: !(self.navigator && self.navigator.onLine === false) };
}
const LIBELLES = ['Nom', 'Numero', 'Titre', 'Designation', 'Libelle', 'Login', 'Reference', 'Objet', 'Description', 'Valeur', 'Cle'];
function libelleDe(l, cle) {
  for (const c of LIBELLES) if (l && l[c] !== undefined && l[c] !== null && String(l[c]).trim() !== '') return String(l[c]).slice(0, 80);
  return '#' + cle;
}
const actionsSynchro = {
  synchroEtat: () => etatSynchro(),
  synchroPreparer: async (a) => {
    if (passage) await passage.catch(() => null);
    return synchro.preparerLien(a, (t) => signaler({ avancement: t }));
  },
  synchroAppairer: async (a) => { if (passage) await passage.catch(() => null); return synchro.appairer(a); },
  synchroAppairageConfirmer: () => synchro.confirmerAppairage(),
  synchroAppairageAttendre: () => synchro.attendreAppairage((t) => signaler({ avancement: t })),
  synchroAppairageAnnuler: () => { synchro.annulerAppairage(); return true; },
  synchroDifferences: ({ table, debut, nombre }) => synchro.differences(table, { debut, nombre }),
  synchroAnnuler: async () => { await synchro.annulerLien(); return true; },
  synchroAppliquer: async ({ mode, choix }) => {
    const r = await synchro.appliquerLien(mode, choix || {}, (t) => signaler({ avancement: t }));
    codeJuste = Date.now() + 15 * 60 * 1000;   // code facultatif d'un compte classique : sur l'écran de fin de liaison seulement
    await viderSauvegarde();
    return r;
  },
  synchroMaintenant: () => passerSynchro('manuel'),
  synchroConflits: () => {
    const tables = synchro.local.tables();
    return synchro.local.conflits().map((c) => {
      const d = tables[c.table];
      const ligne = d ? synchro.local.ligne(c.table, d.cle, c.cle) : null;
      return { ...c, libelle: libelleDe(ligne || c.ligne_serveur, c.cle),
        // champs : noms, ou { champ, avant, telephone, serveur } (conflit champ par champ) ; valeurs relues ici.
        valeurs: (c.champs || []).slice(0, 8).map((x) => {
          const champ = typeof x === 'string' ? x : x.champ;
          return { champ, telephone: ligne ? ligne[champ] ?? null : x.telephone ?? null, serveur: c.ligne_serveur ? c.ligne_serveur[champ] ?? null : x.serveur ?? null };
        }) };
    });
  },
  synchroResoudre: async ({ table, cle, choix }) => { const r = await synchro.resoudre(table, cle, choix); planifierSauvegarde(0); return r; },
  // Code de déverrouillage de l'appareil, pour le compte relié : juste après la liaison, ou une fois
  // connecté sur l'appareil avec ce compte. Jamais pour un autre compte.
  synchroDefinirCode: ({ code }) => {
    const l = synchro.lien(), u = l && l.utilisateur;
    if (!synchro.relie() || !u) throw new Error('Cet appareil n\'est relié à aucun serveur.');
    const juste = !!l.codeAPoser || Date.now() < codeJuste;   // juste après la liaison (identité prouvée sur le serveur)
    const connecte = serveur && serveur.session && serveur.session.user && Number(serveur.session.user.Id) === Number(u.Id);
    if (!juste && !connecte) throw new Error(`Connectez-vous d'abord sur cet appareil avec le compte « ${u.Login} » pour changer son code.`);
    synchro.definirCode(u, code);
    codeJuste = 0;
    if (l.codeAPoser) { delete l.codeAPoser; synchro.ecrireLien(l); }
    planifierSauvegarde(0);
    return true;
  },
  synchroDelier: async () => { if (passage) await passage.catch(() => null); await synchro.delier(); await viderSauvegarde(); return true; },
};

const actions = {
  ...actionsSynchro,
  demarrer,
  requete,
  vider: () => viderSauvegarde(),
  lireFichier: ({ chemin }) => {
    const o = fichiers.get(chemin);
    return o ? o.buffer.slice(o.byteOffset, o.byteOffset + o.byteLength) : null;
  },
  supprimerFichier: ({ chemin }) => { acces.supprimer(chemin); planifierSauvegarde(0); return true; },
  // Larka Connect : fichier CSV déposé depuis le téléphone, dans un dossier des imports.
  deposerCsv: ({ dossier, nom, octets }) => {
    const d = String(dossier || '').replace(/\/+$/, '');
    if (!/^data\/connect\/imports(\/[A-Za-z0-9._-]+)*$/.test(d) || d.split('/').includes('..')) throw new Error('Dossier invalide.');
    const propre = String(nom || 'export.csv').split(/[\\/]/).pop().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '') || 'export.csv';
    if (!octets || octets.byteLength > 20 * 1024 * 1024) throw new Error('Fichier trop volumineux (20 Mo au plus).');
    acces.ecrire(d + '/' + propre, new Uint8Array(octets));
    planifierSauvegarde(0);
    return { chemin: d + '/' + propre };
  },
  // État du moteur, pour le diagnostic (aucune donnée métier).
  diagnostic: () => ({ version: VERSION, sqlite: base.valeur('SELECT sqlite_version()'), actions: serveur.actions().length,
    stockage: base.opfs ? 'opfs' : 'indexeddb', base: base.taille(),
    // Actions les plus coûteuses depuis l'ouverture (temps passé dans le moteur, attente non comprise).
    actions_lentes: Object.entries(mesures.actions).map(([a, m]) => [a, m.n, Math.round(m.ms), Math.round(m.max)]).sort((x, y) => y[2] - x[2]).slice(0, 15),
    sauvegardes: { nombre: mesures.sauvegardes, moyenne_ms: mesures.sauvegardes ? Math.round(mesures.ms / mesures.sauvegardes) : 0, max_ms: Math.round(mesures.max) },
    fichiers: fichiers.size, octets: [...fichiers.values()].reduce((s, o) => s + o.length, 0), tables: base.valeur("SELECT COUNT(*) FROM sqlite_master WHERE type='table'") }),
  // Sauvegarde complète : base, documents, réglages (même format que les outils PC ↔ téléphone).
  exporter: async () => {
    await viderSauvegarde();
    const liste = [...fichiers.entries()].filter(([c]) => DANS_SAUVEGARDE(c) && c !== BASE_DONNEES);
    liste.push([BASE_DONNEES, base.exporter()]);
    liste.sort((a, b) => a[0] < b[0] ? -1 : 1);
    const tete = new TextEncoder().encode(JSON.stringify({ larka_mobile: 1, date: new Date().toISOString(), version: VERSION, fichiers: liste.map(([c, o]) => [c, o.length]) }));
    const n = new Uint8Array(4); new DataView(n.buffer).setUint32(0, tete.length, true);
    const brut = new Blob([n, tete, ...liste.map(([, o]) => o)]);
    return await new Response(brut.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  },
  importer: async ({ archive }) => {
    const brut = new Uint8Array(await new Response(new Blob([archive]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const n = new DataView(brut.buffer).getUint32(0, true);
    let tete; try { tete = JSON.parse(new TextDecoder().decode(brut.subarray(4, 4 + n))); } catch (_) { tete = null; }
    if (!tete || tete.larka_mobile !== 1 || !Array.isArray(tete.fichiers)) throw new Error('Ce fichier n\'est pas une sauvegarde Larka mobile.');
    if (!tete.fichiers.some(([c]) => c === BASE_DONNEES)) throw new Error('Cette sauvegarde ne contient pas de base de données.');
    const nouveaux = new Map();
    let pos = 4 + n;
    for (const [chemin, taille] of tete.fichiers) {
      if (typeof chemin !== 'string' || chemin.includes('..') || chemin.startsWith('/')) throw new Error('Sauvegarde invalide.');
      if (DANS_SAUVEGARDE(chemin)) nouveaux.set(chemin, brut.slice(pos, pos + taille));
      pos += taille;
    }
    // La base est d'abord ouverte à part : une sauvegarde illisible ne remplace rien.
    const essai = await Base.ouvrir(nouveaux.get(BASE_DONNEES));
    try { essai.valeur('SELECT COUNT(*) FROM Utilisateurs'); } finally { essai.fermer(); }
    // Appareil relié à un serveur : la restauration remplace les données suivies, le lien est rompu
    // (à refaire depuis le panneau : la comparaison montrera ce qui diffère du serveur).
    if (passage) await passage.catch(() => null);
    if (synchro && synchro.relie()) await synchro.delier().catch(() => null);
    const nouvelleBase = nouveaux.get(BASE_DONNEES);
    nouveaux.delete(BASE_DONNEES);
    for (const c of [...fichiers.keys()]) { fichiers.delete(c); modifies.add(c); }
    for (const [c, o] of nouveaux) { fichiers.set(c, o); modifies.add(c); }
    await ouvrir(nouvelleBase);
    if (!base.opfs) { fichiers.set(BASE_DONNEES, base.exporter()); modsBaseForcer(); }
    modifies.add(BASE_DONNEES);
    await viderSauvegarde();
    nouveaux.set(BASE_DONNEES, nouvelleBase);
    return { fichiers: nouveaux.size, date: tete.date };
  },
};

// Les requêtes de l'interface se traitent en parallèle : une requête de Larka Connect qui
// attend un équipement (test, découverte, détection) ne bloque pas le reste de l'app. Les
// accès à la base restent synchrones, donc jamais entremêlés. Démarrage, sauvegarde,
// export et import, eux, passent seuls : ils attendent la fin des requêtes en cours.
let exclusif = Promise.resolve();
const enCours = new Set();
async function executer(id, action, args) {
  try {
    const resultat = await actions[action](args || {});
    const transfert = resultat instanceof ArrayBuffer ? [resultat] : (resultat && resultat.corps instanceof ArrayBuffer ? [resultat.corps] : []);
    self.postMessage({ id, ok: true, resultat }, transfert);
  } catch (err) {
    self.postMessage({ id, ok: false, erreur: String(err && err.message || err) });
  }
}
self.onmessage = (e) => {
  if (pontReseau.recevoir(e.data)) return;
  const { id, action, args } = e.data || {};
  // Serveur central : surtout de l'attente réseau, hors des deux files (une sauvegarde locale
  // demandée quand l'app passe en arrière-plan n'attend pas la fin d'une synchronisation).
  if (String(action).startsWith('synchro')) { executer(id, action, args); return; }
  if (action === 'requete' || action === 'lireFichier' || action === 'diagnostic') {
    const p = exclusif.then(() => executer(id, action, args));
    enCours.add(p); p.finally(() => enCours.delete(p));
    return;
  }
  exclusif = exclusif.then(async () => { await Promise.allSettled([...enCours]); await executer(id, action, args); });
};

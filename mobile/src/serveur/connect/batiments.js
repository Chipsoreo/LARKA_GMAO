// Porte api/connect/Batiments.php : à quel bâtiment appartient un équipement ? Réseaux
// déclarés (« 192.168.21.0/24 »), réseaux appris (/24 dont toutes les connexions rangées
// vont au même bâtiment), puis nom (mots-clés, sigle, mot propre à un bâtiment).
import { estIp, ipPrivee, maintenant, couper, decoder } from './connect.js';

export const MAX_ADRESSES_DETECTION = 4096;
const MOTS_VIDES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'et', 'en', 'sur', 'sous', 'au', 'aux', 'a', 'un', 'une',
  'the', 'of', 'and', 'bat', 'batiment', 'batiments', 'site', 'salle', 'salles', 'local', 'locaux', 'bureau', 'bureaux',
  'accueil', 'hall', 'etage', 'niveau', 'rdc', 'chaufferie', 'cta', 'tgbt', 'compteur', 'compteurs', 'general', 'generale',
  'capteur', 'capteurs', 'borne', 'bornes', 'supervision', 'gestion', 'technique', 'techniques', 'automate', 'automates',
  'broker', 'mqtt', 'modbus', 'bacnet', 'api', 'rest', 'csv', 'ocpp', 'serveur', 'equipement', 'passerelle', 'centrale',
  'mesure', 'mesures', 'export', 'exports', 'gtb', 'gtc', 'larka', 'simulation', 'simulateur', 'reseau', 'ip', 'tcp', 'udp',
  'http', 'https', 'web', 'interface', 'regulation', 'climatisation', 'eclairage', 'onduleur', 'electrique', 'energie']);
const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };

// ── Adresses IPv4 en entiers (ip2long / long2ip) ─────────────────────────────
export function ip2long(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some(x => x > 255)) return false;
  return ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3];
}
export const long2ip = (l) => [l >>> 24, (l >>> 16) & 255, (l >>> 8) & 255, l & 255].join('.');
/** Adresse privée, locale, de lien local ou de bouclage : jamais Internet (ConnectDetection::interne). */
export function interne(ip) {
  const v = estIp(ip);
  if (v === 4) return ipPrivee(ip);
  return v === 6 && /^(::1?$|f[cd]|fe[89ab]|2001:0*db8(:|$))/i.test(ip);
}
const masque = (n) => (n === 0 ? 0 : ((0xFFFFFFFF << (32 - n)) >>> 0));

/** Plages d'une saisie libre ; adresses internes seulement. [plages, erreurs] */
export function plages(saisie) {
  const out = new Map(), erreurs = [];
  for (let m of String(saisie).trim().split(/[\s,;]+/).filter(x => x !== '')) {
    let debut, fin, x;
    if ((x = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(m))) {
      const n = +x[2], base = ip2long(x[1]);
      if (base === false || n < 8 || n > 32) { erreurs.push(`« ${m} » : plage invalide (de /8 à /32).`); continue; }
      debut = (base & masque(n)) >>> 0; fin = (debut | (~masque(n) >>> 0)) >>> 0;
      m = long2ip(debut) + '/' + n;
    } else if ((x = /^(\d{1,3}(?:\.\d{1,3}){3})-(\d{1,3}(?:\.\d{1,3}){3}|\d{1,3})$/.exec(m))) {
      debut = ip2long(x[1]);
      fin = x[2].includes('.') ? ip2long(x[2]) : (debut === false || +x[2] > 255 ? false : (((debut & 0xFFFFFF00) >>> 0) | +x[2]) >>> 0);
      if (debut === false || fin === false || fin < debut) { erreurs.push(`« ${m} » : intervalle invalide.`); continue; }
    } else if (estIp(m) === 4) { debut = fin = ip2long(m); }
    else { erreurs.push(`« ${m} » : ni une adresse IPv4, ni une plage (ex. 192.168.21.0/24 ou 192.168.21.10-60).`); continue; }
    if (!interne(long2ip(debut)) || !interne(long2ip(fin))) { erreurs.push(`« ${m} » : ce n'est pas un réseau interne (10.x, 172.16-31.x, 192.168.x…).`); continue; }
    out.set(m, { texte: m, debut, fin });
  }
  return [[...out.values()], erreurs];
}
/** Taille de la plus petite plage qui contient l'adresse, ou null. */
export function contient(liste, ip) {
  const l = estIp(ip) === 4 ? ip2long(ip) : false;
  if (l === false) return null;
  let mieux = null;
  for (const p of liste) if (l >= p.debut && l <= p.fin) { const t = p.fin - p.debut + 1; if (mieux === null || t < mieux) mieux = t; }
  return mieux;
}
/** Hôte d'une URL (parse_url(…, PHP_URL_HOST)), ou ''. */
export function hoteUrl(u) { const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/i.exec(String(u)); return m ? m[1] : ''; }
/** Adresse IPv4 d'une connexion (hôte, ou hôte de l'adresse d'une API), sinon ''. */
export function ipConnexion(pa) {
  let hote = String(pa.Hote ?? pa.hote ?? '').replace(/^\[+|\]+$/g, '');
  let prm = pa.Parametres ?? pa.parametres ?? {};
  if (typeof prm === 'string') prm = decoder(prm);
  if (hote === '' && prm && prm.url_base) hote = hoteUrl(prm.url_base);
  return estIp(hote) === 4 ? hote : '';
}

/** Bâtiments des plans, avec leurs réseaux déclarés et appris. */
export function lister(db, passerelles) {
  const bats = new Map();
  for (const b of db.fetchAll('SELECT b.Id, b.Nom, b.Couleur, cb.Reseaux, cb.MotsCles FROM PlanBatiments b LEFT JOIN ConnectBatiments cb ON cb.BatimentId = b.Id ORDER BY b.Nom')) {
    const [pl] = plages(String(b.Reseaux ?? ''));
    bats.set(entier(b.Id), { Id: entier(b.Id), Nom: String(b.Nom), Couleur: String(b.Couleur ?? ''), Reseaux: String(b.Reseaux ?? ''), MotsCles: String(b.MotsCles ?? ''),
      Appris: [], Plages: pl.map(p => ({ ...p, origine: 'declare' })), NbConnexions: 0 });
  }
  const parReseau = new Map();
  for (const pa of passerelles) {
    const bid = entier(pa.BatimentId ?? 0);
    if (bid && bats.has(bid)) bats.get(bid).NbConnexions++;
    const ip = ipConnexion(pa);
    if (ip === '' || !bid) continue;
    const r = long2ip((ip2long(ip) & 0xFFFFFF00) >>> 0);
    if (!parReseau.has(r)) parReseau.set(r, new Map());
    const m = parReseau.get(r); if (!m.has(bid)) m.set(bid, []); m.get(bid).push(ip);
  }
  const declarees = [];
  for (const b of bats.values()) declarees.push(...b.Plages);
  for (const [reseau, ids] of parReseau) {
    if (ids.size !== 1) continue;
    const [bid, liste] = [...ids][0];
    if (!bid || !bats.has(bid)) continue;
    if (!liste.some(ip => contient(declarees, ip) === null)) continue;
    if (contient(declarees, reseau) !== null && contient(declarees, long2ip(ip2long(reseau) + 255)) !== null) continue;
    const texte = `${reseau}/24`;
    bats.get(bid).Appris.push(texte);
    bats.get(bid).Plages.push({ texte, debut: ip2long(reseau), fin: ip2long(reseau) + 255, origine: 'appris' });
  }
  return [...bats.values()];
}
/** Réseaux et mots-clés d'un bâtiment : [erreurs, avertissements]. */
export function enregistrer(db, id, reseaux, motsCles, login) {
  if (!db.fetchOne('SELECT Id FROM PlanBatiments WHERE Id = :id', { id })) return [['Bâtiment introuvable.'], []];
  const [pl, erreurs] = plages(reseaux);
  if (erreurs.length) return [erreurs, []];
  const mots = [...new Set(String(motsCles).split(/[,;\n]+/).map(m => couper(m.replace(/\s+/gu, ' ').trim(), 60)).filter(m => m !== '' && m !== '0'))].slice(0, 20).join(', ');
  const texte = pl.map(p => p.texte).join(', ');
  const avert = [];
  for (const autre of db.fetchAll('SELECT b.Nom, cb.Reseaux FROM ConnectBatiments cb JOIN PlanBatiments b ON b.Id = cb.BatimentId WHERE cb.BatimentId <> :id', { id })) {
    const [sp] = plages(String(autre.Reseaux ?? ''));
    for (const p of pl) for (const q of sp) if (p.debut <= q.fin && q.debut <= p.fin) avert.push(`${p.texte} chevauche ${q.texte} (${autre.Nom}) : une adresse commune va au réseau le plus précis.`);
  }
  const n = maintenant();
  if (db.fetchOne('SELECT BatimentId FROM ConnectBatiments WHERE BatimentId = :id', { id })) db.execute('UPDATE ConnectBatiments SET Reseaux = :r, MotsCles = :m, UpdatedAt = :u, UpdatedBy = :l WHERE BatimentId = :id', { r: texte, m: mots, u: n, l: login, id });
  else db.execute('INSERT INTO ConnectBatiments (BatimentId, Reseaux, MotsCles, UpdatedAt, UpdatedBy) VALUES (:id, :r, :m, :u, :l)', { id, r: texte, m: mots, u: n, l: login });
  return [[], [...new Set(avert)]];
}
/** Adresses à parcourir pour un bâtiment (ou tous) : [plage, noms des bâtiments sans réseau]. */
export function plageDetection(batiments, id) {
  const morceaux = [], sans = [];
  for (const b of batiments) {
    if (id !== null && entier(b.Id) !== id) continue;
    if (!b.Plages.length) { sans.push(b.Nom); continue; }
    for (const p of b.Plages) morceaux.push(p.texte.includes('/') || p.debut === p.fin ? p.texte : long2ip(p.debut) + '-' + long2ip(p.fin));
  }
  return [[...new Set(morceaux)].join(', '), sans];
}
/** Bâtiment d'un équipement : { id, par, detail } (par : reseau | appris | nom). */
export function deviner(e, batiments) {
  const ip = ipConnexion(e);
  if (ip !== '') {
    for (const [origine, par] of [['declare', 'reseau'], ['appris', 'appris']]) {
      const tailles = [];
      for (const b of batiments) { const t = contient(b.Plages.filter(p => p.origine === origine), ip); if (t !== null) tailles.push([entier(b.Id), t]); }
      if (!tailles.length) continue;
      tailles.sort((x, y) => x[1] - y[1]);
      if (tailles.length > 1 && tailles[0][1] === tailles[1][1]) return { id: null, par: null, detail: 'réseau commun à plusieurs bâtiments' };
      const b = batiments.find(x => entier(x.Id) === tailles[0][0]);
      return { id: tailles[0][0], par, detail: b ? b.Nom : '' };
    }
  }
  let prm = e.parametres ?? e.Parametres ?? {};
  if (typeof prm === 'string') prm = decoder(prm);
  const hote = String(e.hote ?? e.Hote ?? '');
  const texte = [String(e.nom ?? e.Nom ?? ''), String(e.details ?? ''), String(e.emplacement ?? ''), String(e.identifiant ?? e.Identifiant ?? ''), String(prm?.dossier ?? ''),
    /[a-z]/i.test(hote) ? hote : ''].filter(x => x !== '' && x !== '0').join(' ');
  const id = parNom(texte, batiments);
  if (id !== null) { const b = batiments.find(x => entier(x.Id) === id); return { id, par: 'nom', detail: b ? b.Nom : '' }; }
  return { id: null, par: null, detail: '' };
}
const ACCENTS = { à: 'a', â: 'a', ä: 'a', á: 'a', ã: 'a', å: 'a', ç: 'c', é: 'e', è: 'e', ê: 'e', ë: 'e', î: 'i', ï: 'i', í: 'i', ì: 'i', ô: 'o', ö: 'o', ó: 'o', ò: 'o', õ: 'o',
  ù: 'u', û: 'u', ü: 'u', ú: 'u', ÿ: 'y', ñ: 'n', œ: 'oe', æ: 'ae', '’': ' ', "'": ' ' };
/** Minuscules, sans accents ni ponctuation. */
export function normaliser(s) { return String(s).toLowerCase().replace(/[àâäáãåçéèêëîïíìôöóòõùûüúÿñœæ’']/g, (c) => ACCENTS[c]).replace(/[^a-z0-9]+/g, ' ').trim(); }
function mots(s, garderCourts = false) {
  const out = new Set();
  for (const m of normaliser(s).split(' ')) {
    if (m === '' || /^\d+$/.test(m) || MOTS_VIDES.has(m)) continue;
    if (!garderCourts && m.length < 3) continue;
    out.add(m);
  }
  return [...out];
}
/** Bâtiment évoqué par un texte, seul en tête avec 2 points au moins, ou null. */
export function parNom(texte, batiments) {
  const phrase = ' ' + normaliser(texte) + ' ';
  if (phrase.trim() === '') return null;
  const motsTexte = mots(texte), proprietaires = new Map(), motsBat = new Map();
  for (const b of batiments) { const l = mots(String(b.Nom)); motsBat.set(entier(b.Id), l); for (const m of l) { if (!proprietaires.has(m)) proprietaires.set(m, new Set()); proprietaires.get(m).add(entier(b.Id)); } }
  const scores = [];
  for (const b of batiments) {
    const id = entier(b.Id);
    let s = 0;
    const nom = normaliser(String(b.Nom));
    if (nom !== '' && phrase.includes(` ${nom} `)) s += 3;
    for (let mc of String(b.MotsCles).split(/[,;\n]+/)) { mc = normaliser(mc); if (mc !== '' && phrase.includes(` ${mc} `)) { s += 3; break; } }
    const tous = nom.split(' ').filter(m => m !== '' && !/^\d+$/.test(m));
    for (const sigle of [tous.map(m => m[0]).join(''), motsBat.get(id).map(m => m[0]).join('')]) if (sigle.length >= 3 && phrase.includes(` ${sigle} `)) { s += 2; break; }
    for (const m of motsBat.get(id)) {
      if (proprietaires.get(m).size !== 1) continue;
      if (motsTexte.includes(m)) { s += 2; continue; }
      if (m.length < 5) continue;
      for (const t of motsTexte) {
        if (t.length < 3 || t.length >= m.length || !m.startsWith(t)) continue;
        let ailleurs = false;
        for (const [autre, ids] of proprietaires) if (!ids.has(id) && autre.startsWith(t)) { ailleurs = true; break; }
        if (!ailleurs) { s += 2; break; }
      }
    }
    if (s > 0) scores.push([id, s]);
  }
  if (!scores.length) return null;
  scores.sort((x, y) => y[1] - x[1]);
  if (scores[0][1] < 2 || (scores.length > 1 && scores[1][1] === scores[0][1])) return null;
  return scores[0][0];
}
/** Connexions sans bâtiment dont le bâtiment se devine. */
export function rangeables(passerelles, batiments) {
  const out = [];
  for (const pa of passerelles) {
    if (entier(pa.BatimentId ?? 0)) continue;
    const g = deviner({ ...pa, details: String(pa.Description ?? '') }, batiments);
    if (g.id === null) continue;
    out.push({ id: entier(pa.Id), nom: String(pa.Nom), batimentId: g.id, batiment: g.detail, par: String(g.par) });
  }
  return out;
}

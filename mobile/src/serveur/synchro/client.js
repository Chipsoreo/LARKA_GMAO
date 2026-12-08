// Synchronisation de l'app avec un serveur Larka (api/routes/synchro.php).
//
//   lien = { url, jeton, appareil, utilisateur, organisation, serveur }   (data/synchro/lien.json,
//          jamais dans une sauvegarde de l'app)
//
//   preparerLien()   relie l'appareil (identifiant + mot de passe), puis comparer()
//   appairer(), confirmerAppairage(), attendreAppairage()
//                    relie l'appareil par le code (QR) d'une invitation créée sur le serveur, validé
//                    des deux côtés (même code de vérification), puis comparer()
//   comparer()       télécharge la copie du serveur à part et la rapproche de celle du téléphone
//   appliquerLien()  premier lien : « fusion » (ce qui n'est que d'un côté va de l'autre, les fiches
//                    différentes au choix), « serveur », « telephone » ou « choix » (table par table,
//                    fiche par fiche, avec « les deux » : on garde les deux fiches)
//   synchroniser()   envoi des modifications (conflits rendus), réception, fichiers, plages d'identifiants
//   resoudre()       décision de l'utilisateur sur un conflit
import { Base } from '../base.js';
import { SynchroLocale, PROVISOIRE, REFERENCES, valeurSqlite } from './local.js';
import { canon, empreinte } from './empreinte.js';
import { hacher } from '../noyau.js';

export const FICHIER_LIEN = 'data/synchro/lien.json';
// Doublons probables (même liste que Synchro::DOUBLONS côté serveur) : [champs comparés, portée].
export const DOUBLONS = {
  Biens: [['Numero', 'NumeroSerie'], []],
  Equipements: [['Numero', 'NumeroSerie'], []],
  Contrats: [['Numero'], []],
  Stock: [['Reference', 'Designation'], []],
  CompteurEnergie: [['Nom'], []],
  PlanBatiments: [['Nom'], []],
  PlanEtages: [['Nom'], ['BatimentId']],
};
// Code de déverrouillage de l'appareil (compte relié) : jamais envoyé au serveur, jamais dans une sauvegarde.
export const FICHIER_CODES = 'data/synchro/codes.json';
/** Fichiers synchronisés (mêmes dossiers que Synchro::DOSSIERS côté serveur). */
export const DOSSIERS_FICHIERS = ['data/plans/', 'data/urgences/', 'data/thematiques/', 'data/extensions/'];
// Modules livrés avec Larka (« larka.* ») : chaque côté a ceux de sa version, jamais comparés.
export const fichierSynchronise = (c) => DOSSIERS_FICHIERS.some(d => c.startsWith(d)) && !/\/(paquets|tmp)\//.test(c.slice(c.indexOf('/', 5)))
  && !c.split('/').some(s => s.startsWith('.')) && !/^data\/extensions\/code\/larka\.[^/]+\//.test(c);
/**
 * Synchro::envoiRefuse (Larka 4.0.0) : un appareil n'ÉCRIT sur le serveur que les fonds de plan
 * (images, PDF) et les médias des procédures d'urgence. Modules et thèmes s'installent par leur
 * écran, sur le serveur (paquet vérifié) : ils descendent vers l'appareil, ne remontent jamais.
 */
const URG_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'mp4', 'm4v', 'webm', 'ogv', 'mov'];
export function envoiRefuse(c) {
  const m = /^data\/(plans|urgences|thematiques|extensions)\/(.+)$/.exec(c);
  if (!m) return 'Emplacement non synchronisé.';
  const ext = (m[2].includes('.') ? m[2].split('.').pop() : '').toLowerCase();
  if (m[1] === 'plans') return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf'].includes(ext) ? null : 'Plans : PNG, JPG, GIF, WebP ou PDF seulement.';
  if (m[1] === 'urgences') return new RegExp(`^urg_(?:photo|video)_[0-9]+_[a-f0-9]{6,32}\\.(?:${URG_EXT.join('|')})$`).test(m[2]) && URG_EXT.includes(ext) ? null : "Procédures d'urgence : photo ou vidéo seulement.";
  return "Les modules et les thèmes s'installent depuis leur écran, sur le serveur.";
}
/** Taille des plages d'identifiants demandées (par table) ; renouvelées sous le quart. */
const PLAGE = { ConnectMesures: 50000, ConnectExecutions: 5000, IntervStockLignes: 2000, Documents: 2000, ReleverEnergie: 2000 };
const plage = (t) => PLAGE[t] ?? 500;
const q = (n) => '"' + String(n).replace(/"/g, '""') + '"';
const SECRET = /MotDePasse|Password|Token|Jeton|Secret|Hash/i;
const LIBELLES = ['Nom', 'Numero', 'Titre', 'Designation', 'Libelle', 'Login', 'Reference', 'Objet', 'Description', 'Valeur', 'Cle'];

export class ErreurSynchro extends Error {
  constructor(message, code = 0, lienPerdu = false) { super(message); this.code = code; this.lienPerdu = lienPerdu; }
}

// ── Adresse du serveur central ────────────────────────────────────────────────
// Relier l'appareil envoie un mot de passe (ou un code d'invitation), puis à chaque passage le
// jeton de l'appareil et les données. En http, tout cela circule en clair : admis sur le réseau
// local (serveur de l'établissement, VPN), jamais vers une adresse publique (Internet).
const NOMS_LOCAUX = /^(localhost|[^.]+|.+\.(local|lan|home|home\.arpa|internal|intranet|intra|corp|localdomain))$/i;
/** Adresse IP de réseau local (privée, boucle locale, lien local, CGNAT/VPN, IPv6 ULA) ? */
export function ipLocale(ip) {
  ip = String(ip || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([v4[1], v4[2], v4[3], v4[4]].some((x) => Number(x) > 255)) return false;
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (!ip.includes(':')) return false;
  return ip === '::1' || /^f[cd][0-9a-f]{0,2}:/.test(ip) || /^fe[89ab][0-9a-f]?:/.test(ip);
}
/**
 * Refuse une adresse de serveur en http:// qui n'est pas sur le réseau local.
 * `resoudre(nom)` : adresse IP d'un nom (greffon réseau de l'app) ; sans lui, seuls les noms
 * de réseau local (sans point, .local, .lan…) et les adresses IP locales passent en http.
 */
export async function verifierTransport(url, resoudre = null) {
  let u;
  try { u = new URL(url); } catch (_) { throw new ErreurSynchro('Adresse du serveur invalide.'); }
  if (u.protocol === 'https:') return;
  if (u.protocol !== 'http:') throw new ErreurSynchro('Adresse du serveur invalide : http:// ou https:// seulement.');
  if (u.username || u.password) throw new ErreurSynchro('Adresse du serveur invalide : pas d\'identifiant dans l\'adresse.');
  const hote = u.hostname.replace(/^\[|\]$/g, '');
  if (/^[\d.]+$/.test(hote) || hote.includes(':') ? ipLocale(hote) : NOMS_LOCAUX.test(hote)) return;
  if (!/^[\d.]+$/.test(hote) && !hote.includes(':') && typeof resoudre === 'function') {
    let ip = null;
    try { ip = await Promise.race([resoudre(hote), new Promise((ok) => setTimeout(() => ok(null), 4000))]); } catch (_) { ip = null; }
    if (ip && ipLocale(ip)) return;
  }
  throw new ErreurSynchro(`Adresse refusée : ${u.host} n'est pas sur le réseau local, et en http:// le mot de passe, le jeton de l'appareil et les données y passeraient en clair. Utilisez l'adresse https:// du serveur, ou son adresse sur le réseau de l'établissement.`);
}

export class ClientSynchro {
  /**
   * @param o.db        Base de l'app
   * @param o.fichiers  accès aux fichiers de l'app (lire, ecrire, supprimer, lister, existe)
   * @param o.fetch     fetch (le WebView, Node au banc)
   * @param o.version   version de l'app
   */
  constructor({ db, fichiers, fetch: f, version = '', depart = null, resoudreNom = null }) {
    this.db = db; this.f = fichiers; this.fetch = f || globalThis.fetch.bind(globalThis); this.version = version; this.resoudreNom = resoudreNom;
    this.depart = depart;   // remplit une base vide avec les données de départ de l'app (premier lancement)
    this.local = new SynchroLocale(db);
    this.preparation = null;
  }

  // ── Lien ────────────────────────────────────────────────────────────────────
  lien() {
    try { const o = this.f.lire(FICHIER_LIEN); return o ? JSON.parse(new TextDecoder().decode(o)) : null; } catch (_) { return null; }
  }
  ecrireLien(l) { if (l) this.f.ecrire(FICHIER_LIEN, new TextEncoder().encode(JSON.stringify(l))); else if (this.f.existe(FICHIER_LIEN)) this.f.supprimer(FICHIER_LIEN); }
  relie() { const l = this.lien(); return !!(l && l.jeton && l.actif); }

  // ── Code de déverrouillage (compte relié) ──
  codes() { try { const o = this.f.lire(FICHIER_CODES); return o ? JSON.parse(new TextDecoder().decode(o)) || {} : {}; } catch (_) { return {}; } }
  aUnCode(id) { return !!this.codes()[String(id)]; }
  definirCode(user, code) {
    code = String(code || '');
    if (code.length < 6) throw new ErreurSynchro('Le code doit contenir au moins 6 caractères.');
    if (/^(\d)\1+$/.test(code) || '0123456789'.includes(code) || '9876543210'.includes(code)) throw new ErreurSynchro('Code trop simple : évitez les suites et les répétitions.');
    const c = this.codes();
    c[String(user.Id)] = { login: user.Login, empreinte: hacher(code), cree: new Date().toISOString() };
    this.f.ecrire(FICHIER_CODES, new TextEncoder().encode(JSON.stringify(c)));
  }
  effacerCodes() { try { if (this.f.existe(FICHIER_CODES)) this.f.supprimer(FICHIER_CODES); } catch (_) { /* déjà absent */ } }

  /** Démarrage de l'app : capture remise en place si l'appareil est relié, tout retiré sinon (sauvegarde restaurée ailleurs). */
  demarrer() {
    if (this.relie()) { this.local.installer(); this.local.capture(true); return true; }
    if (this.local.existe()) this.local.desinstaller();
    this.effacerCodes();
    return false;
  }

  /** État pour l'écran : relié, serveur, dernier passage, en attente, conflits. */
  etat() {
    const l = this.lien();
    if (!l || !l.actif) return { relie: false, preparation: this.preparation ? this.preparation.resume : null, perdu: l?.perdu || null, url: l?.url || null };
    const e = this.local.existe() ? this.local.etat() : {};
    return { relie: true, url: l.url, organisation: l.organisation, utilisateur: l.utilisateur?.Login, appareil: l.appareil, serveur: l.serveur,
      code: this.aUnCode(l.utilisateur?.Id), fournisseur: String(l.utilisateur?.Provider || 'local').toLowerCase(), appServeur: l.appServeur || null,
      dernierPassage: e.DernierPassage || null, erreur: e.DerniereErreur || null, enAttente: this.local.existe() ? this.local.enAttente() : 0,
      conflits: this.local.existe() ? this.local.conflits().length : 0, fichiersEnAttente: this.local.existe() ? Number(this.db.valeur('SELECT COUNT(*) FROM synchro_fichiers_modifs') || 0) : 0 };
  }

  // ── Transport ───────────────────────────────────────────────────────────────
  async appel(action, { methode = 'GET', query = {}, corps = null, brut = false, lien = null } = {}) {
    const l = lien || this.lien();
    if (!l) throw new ErreurSynchro('Cet appareil n\'est relié à aucun serveur.');
    const url = new URL(l.url.replace(/\/+$/, '') + '/api/index.php');
    url.searchParams.set('action', action);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    let r;
    try {
      r = await this.fetch(url.toString(), { method: methode, credentials: 'omit',
        headers: { Authorization: 'Bearer ' + l.jeton, ...(corps ? { 'Content-Type': 'application/json' } : {}) },
        body: corps ? JSON.stringify(corps) : undefined });
    } catch (e) { throw new ErreurSynchro('Serveur injoignable (' + (e.message || e) + ').', 0); }
    if (brut && r.ok) return new Uint8Array(await r.arrayBuffer());
    let j = null;
    try { j = await r.json(); } catch (_) { j = null; }
    if (!r.ok || !j || !j.success) {
      const msg = (j && j.error) || `Réponse inattendue du serveur (HTTP ${r.status}).`;
      throw new ErreurSynchro(msg, r.status, r.status === 401 || r.status === 403 && /jeton|délié|désactivé/i.test(msg));
    }
    return j.data;
  }

  // ── Premier lien ────────────────────────────────────────────────────────────
  /**
   * Relie l'appareil puis prépare la comparaison : copie du serveur téléchargée à part,
   * rapprochée des données du téléphone. Rend le résumé des différences.
   * avancement(texte) : progression pour l'écran.
   */
  async preparerLien({ url, login, password, nom }, avancement = () => {}) {
    url = String(url || '').trim().replace(/\/+$/, '').replace(/\/api\/index\.php$/, '');
    if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new ErreurSynchro('Adresse du serveur invalide (exemple : https://larka.mon-entreprise.fr).');
    await verifierTransport(url, this.resoudreNom);
    avancement('Connexion au serveur…');
    let r;
    try {
      r = await this.fetch(url + '/api/index.php?action=synchro_lier', { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password, nom: nom || 'Téléphone', version: this.version }) });
    } catch (e) { throw new ErreurSynchro('Serveur injoignable : vérifiez l\'adresse et le réseau (' + (e.message || e) + ').'); }
    let j = null; try { j = await r.json(); } catch (_) { j = null; }
    if (!j) throw new ErreurSynchro(r.status === 404 ? 'Ce serveur ne répond pas comme un serveur Larka (adresse ?).' : `Réponse inattendue du serveur (HTTP ${r.status}).`);
    if (!j.success) throw new ErreurSynchro(j.error || 'Liaison refusée.', r.status);
    const lien = { url, jeton: j.data.jeton, appareil: j.data.appareil, utilisateur: j.data.utilisateur, organisation: j.data.serveur?.organisation, serveur: j.data.serveur,
      actif: false, relieLe: new Date().toISOString() };
    return this.comparer(lien, avancement);
  }

  // ── Appairage par QR code ───────────────────────────────────────────────────
  /** Appel sans jeton (appairage). */
  async poster(url, action, corps) {
    let r;
    try {
      r = await this.fetch(url + '/api/index.php?action=' + action, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
    } catch (e) { throw new ErreurSynchro('Serveur injoignable : vérifiez l\'adresse, le réseau et que le serveur est ouvert au réseau local (' + (e.message || e) + ').'); }
    let j = null; try { j = await r.json(); } catch (_) { j = null; }
    if (!j) throw new ErreurSynchro(r.status === 404 ? 'Ce serveur ne répond pas comme un serveur Larka (adresse ?).' : `Réponse inattendue du serveur (HTTP ${r.status}).`);
    if (!j.success) throw new ErreurSynchro(j.error || 'Refusé par le serveur.', r.status);
    return j.data;
  }
  /** Contenu d'un QR code d'appairage : « LARKA-SYNC|<adresse>|<code> » (ou une adresse et un code saisis). */
  static lireQr(texte) {
    const m = /^LARKA-SYNC\|([^|]+)\|([A-Za-z0-9-]{8,9})$/.exec(String(texte || '').trim());
    return m ? { url: m[1], code: m[2] } : null;
  }
  /** L'appareil présente le code de l'invitation : rend le code de vérification à comparer avec l'écran du serveur. */
  async appairer({ url, code, nom }) {
    url = String(url || '').trim().replace(/\/+$/, '').replace(/\/api\/index\.php$/, '');
    if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new ErreurSynchro('Adresse du serveur invalide (exemple : http://192.168.1.20:8000).');
    await verifierTransport(url, this.resoudreNom);
    const d = await this.poster(url, 'synchro_appairer', { code, nom: nom || 'Appareil', version: this.version });
    this.appairage = { url, demande: d.demande, secret: d.secret, verif: d.verif, organisation: d.organisation, serveur: d.serveur, confirme: false };
    return { verif: d.verif, organisation: d.organisation, url };
  }
  async confirmerAppairage() {
    const a = this.appairage;
    if (!a) throw new ErreurSynchro('Aucun appairage en cours.');
    await this.poster(a.url, 'synchro_appairage_confirmer', { demande: a.demande, secret: a.secret });
    a.confirme = true;
    return true;
  }
  /** Un coup d'œil à la décision du serveur. Acceptée : la comparaison démarre et son résumé est rendu. */
  async attendreAppairage(avancement = () => {}) {
    const a = this.appairage;
    if (!a) throw new ErreurSynchro('Aucun appairage en cours.');
    const r = await this.poster(a.url, 'synchro_appairage_attendre', { demande: a.demande, secret: a.secret, version: this.version });
    if (r.etat !== 'acceptee') {
      if (['refusee', 'retiree', 'expiree'].includes(r.etat)) this.appairage = null;
      return r;
    }
    this.appairage = null;
    const l = r.lien;
    const lien = { url: a.url, jeton: l.jeton, appareil: l.appareil, utilisateur: l.utilisateur, organisation: l.organisation, serveur: l.serveur,
      actif: false, relieLe: new Date().toISOString(), par: 'qr' };
    return { etat: 'acceptee', resume: await this.comparer(lien, avancement) };
  }
  annulerAppairage() { this.appairage = null; }

  /** Copie du serveur téléchargée à part, rapprochée des données du téléphone. Rend le résumé. */
  async comparer(lien, avancement = () => {}) {
    const url = lien.url;
    avancement('Liste des tables du serveur…');
    const infos = await this.appel('synchro_tables', { lien });
    const staging = await Base.ouvrir();
    const locales = this.local.tables();
    const communes = Object.keys(infos.tables).filter(t => locales[t] && locales[t].cle === infos.tables[t].cle);
    // Même structure que les tables du téléphone, vides.
    for (const t of communes) {
      const ddl = this.db.fetchOne("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [t])?.sql;
      if (ddl) staging.script(ddl);
    }
    let fait = 0;
    const total = communes.reduce((s, t) => s + (infos.tables[t].lignes || 0), 0);
    for (const t of communes) {
      const cols = new Set(locales[t].colonnes);
      let apres = null, suite = true;
      while (suite) {
        const p = await this.appel('synchro_cliche', { lien, query: { table: t, apres, limite: t === 'Documents' ? 40 : 1000 } });
        staging.transaction(() => {
          for (const l of p.lignes) {
            const c = Object.keys(l).filter(x => cols.has(x));
            staging.brut(`INSERT OR REPLACE INTO ${q(t)} (${c.map(q).join(',')}) VALUES (${c.map(() => '?').join(',')})`, c.map(x => valeur(l[x])));
          }
        });
        fait += p.lignes.length;
        avancement(`Copie du serveur : ${fait} / ${total} lignes`);
        suite = p.suite && p.lignes.length > 0; apres = p.apres;
      }
    }

    avancement('Comparaison avec les données du téléphone…');
    // Données de départ de l'app (listes par défaut…) restées telles quelles : pas à imposer au serveur.
    let neuve = null;
    if (this.depart) { try { neuve = await Base.ouvrir(null); this.depart(neuve); } catch (_) { neuve = null; } }
    const depart = (t, cle, k, l) => {
      if (!neuve) return false;
      let d = null; try { d = neuve.fetchOne(`SELECT * FROM ${q(t)} WHERE ${q(cle)} = ?`, [k]); } catch (_) { return false; }
      return !!d && Object.keys(d).every(c => canon(d[c]) === canon(l[c]));
    };
    const diff = { parTable: {}, elements: [] };
    for (const t of communes) {
      const { cle, colonnes } = locales[t];
      const colsServeur = new Set(infos.tables[t].colonnes);
      const cols = colonnes.filter(c => colsServeur.has(c));
      const tel = new Map(this.db.fetchAll(`SELECT * FROM ${q(t)}`).map(l => [String(l[cle]), l]));
      const srv = new Map(staging.fetchAll(`SELECT * FROM ${q(t)}`).map(l => [String(l[cle]), l]));
      const compte = { telephone: 0, serveur: 0, differents: 0 };
      const comptes = t === 'Utilisateurs';
      const monCompte = String(lien.utilisateur?.Id ?? '');
      for (const [k, l] of tel) {
        const s = srv.get(k);
        if (!s) {
          compte.telephone++;
          const e = { table: t, cle: k, type: 'telephone', libelle: libelle(l, k), apercu: apercu(l, cle) };
          if (depart(t, cle, k, l)) { e.depart = true; compte.depart = (compte.depart || 0) + 1; }
          diff.elements.push(e); continue;
        }
        const champs = cols.filter(c => canon(l[c]) !== canon(s[c]));
        if (champs.length) {
          compte.differents++;
          const e = { table: t, cle: k, type: 'different', libelle: libelle(l, k), libelleServeur: libelle(s, k),
            champs: champs.slice(0, 12).map(c => SECRET.test(c) ? { champ: c, telephone: '(masqué)', serveur: '(masqué, différent)' } : { champ: c, telephone: court(l[c]), serveur: court(s[c]) }), nbChamps: champs.length,
            // « Les deux » : la fiche de l'appareil prend un nouveau numéro. Pas pour un compte au même identifiant.
            deux: locales[t].entiere && !(comptes && String(l.Login ?? '').toLowerCase() === String(s.Login ?? '').toLowerCase()) };
          if (comptes && k === monCompte) e.protege = 'Compte auquel l\'appareil est relié : celui du serveur est gardé.';
          diff.elements.push(e);
        }
      }
      for (const [k, s] of srv) if (!tel.has(k)) {
        compte.serveur++;
        const e = { table: t, cle: k, type: 'serveur', libelle: libelle(s, k), apercu: apercu(s, cle) };
        if (comptes) e.protege = 'Les comptes du serveur ne sont jamais supprimés par un appareil.';
        diff.elements.push(e);
      }
      if (compte.telephone || compte.serveur || compte.differents) diff.parTable[t] = compte;
    }
    // Fichiers
    const invServeur = (await this.appel('synchro_fichiers', { lien })).fichiers || {};
    const fichiersTel = this.fichiersLocaux();
    const fdiff = { telephone: [], serveur: [], differents: [] };
    for (const [c, o] of fichiersTel) { if (!invServeur[c]) fdiff.telephone.push(c); else if (invServeur[c][0] !== o.length) fdiff.differents.push(c); }
    for (const c of Object.keys(invServeur)) if (!fichiersTel.has(c)) fdiff.serveur.push(c);

    const resume = {
      serveur: url, organisation: lien.organisation, utilisateur: lien.utilisateur?.Login, role: lien.utilisateur?.Role,
      tables: diff.parTable, total: { telephone: 0, serveur: 0, differents: 0 },
      fichiers: { telephone: fdiff.telephone.length, serveur: fdiff.serveur.length, differents: fdiff.differents.length },
      fichiersDetail: { telephone: fdiff.telephone.slice(0, 300), serveur: fdiff.serveur.slice(0, 300), differents: fdiff.differents.slice(0, 300) },
      compte: { id: lien.utilisateur?.Id ?? null, login: lien.utilisateur?.Login ?? null }, par: lien.par || 'motdepasse',
      identiques: diff.elements.length === 0 && !fdiff.telephone.length && !fdiff.serveur.length && !fdiff.differents.length,
    };
    if (neuve) neuve.fermer();
    resume.total.depart = 0;
    for (const c of Object.values(diff.parTable)) { resume.total.telephone += c.telephone; resume.total.serveur += c.serveur; resume.total.differents += c.differents; resume.total.depart += c.depart || 0; }
    this.preparation = { lien, staging, infos, communes, diff, fdiff, invServeur, seq: infos.seq, resume };
    return resume;
  }

  /** Différences détaillées d'une table (premier lien, « fiche par fiche »). */
  differences(table, { debut = 0, nombre = 200 } = {}) {
    if (!this.preparation) return [];
    return this.preparation.diff.elements.filter(e => e.table === table).slice(debut, debut + nombre);
  }

  annulerLien() {
    const p = this.preparation;
    this.preparation = null;
    if (p) { try { p.staging.fermer(); } catch (_) { /* déjà fermée */ } }
    if (p && p.lien) return this.appel('synchro_delier', { methode: 'POST', corps: {}, lien: p.lien }).catch(() => null);
    return null;
  }

  /**
   * Applique le premier lien. mode : 'fusion' | 'serveur' | 'telephone' | 'choix'.
   *   fusion : ce qui n'existe que sur l'appareil part au serveur, ce qui n'existe que sur le serveur
   *            arrive sur l'appareil ; les fiches différentes suivent choix.fiches (défaut : serveur).
   * choix : { parTable: { T: 'fusion'|'telephone'|'serveur' }, fiches: { 'T\u0000cle': 'telephone'|'serveur'|'deux' }, fichiers }.
   * « deux » (fiche différente) : on garde les deux ; celle de l'appareil prend un nouveau numéro.
   * Les comptes du serveur ne sont jamais supprimés, et celui auquel l'appareil est relié est toujours celui du serveur.
   * Rend { envoyees, recues, gardees, refus: [...] }.
   */
  async appliquerLien(mode, choix = {}, avancement = () => {}) {
    const p = this.preparation;
    if (!p) throw new ErreurSynchro('Aucune liaison en préparation.');
    if (!['fusion', 'serveur', 'telephone', 'choix'].includes(mode)) throw new ErreurSynchro('Mode inconnu.');
    // Fusion : une donnée de départ de l'app jamais modifiée (absente du serveur) est retirée de l'appareil, pas envoyée.
    const parDefaut = (e, m) => m === 'fusion' ? (e.type === 'telephone' && !e.depart ? 'telephone' : 'serveur') : m;
    const qui = (e) => {
      let c = choix.fiches?.[e.table + '\u0000' + e.cle];
      if (!c) c = parDefaut(e, mode === 'choix' ? (choix.parTable?.[e.table] || 'fusion') : mode);
      if (c === 'deux' && !(e.type === 'different' && e.deux)) c = 'serveur';
      if (e.protege) c = 'serveur';
      return c;
    };
    const locales = this.local.tables();
    const aEnvoyer = [], aRecevoir = [], deux = [];
    for (const e of p.diff.elements) { const c = qui(e); (c === 'telephone' ? aEnvoyer : c === 'deux' ? deux : aRecevoir).push(e); }
    this.local.installer();   // capture coupée jusqu'à la fin : rien de ce qui suit n'est renvoyé
    const refus = [];
    let envoyees = 0, gardees = 0;

    // 0. « Les deux » : la fiche de l'appareil prend un numéro du serveur, la fiche du serveur arrive à l'ancien.
    if (deux.length) {
      const dansDiff = new Set(p.diff.elements.filter(e => e.type !== 'serveur').map(e => e.table + '\u0000' + e.cle));
      for (const e of deux) {
        const { cle: colCle } = locales[e.table];
        const max = Number(this.db.valeur(`SELECT MAX(${q(colCle)}) FROM ${q(e.table)} WHERE ${q(colCle)} >= ?`, [PROVISOIRE]) || 0);
        const prov = Math.max(PROVISOIRE + 1, max + 1);
        this.deplacer(e.table, e.cle, prov, locales, dansDiff);
        const ligne = this.local.ligne(e.table, colCle, prov);
        avancement(`Fiches gardées des deux côtés : ${e.table}`);
        const r = await this.appel('synchro_pousser', { methode: 'POST', corps: { modifs: [{ table: e.table, cle: String(prov), op: 'I', avant: null, apres: ligne, provisoire: true }] }, lien: p.lien });
        const nouvelle = r.nouvelles && r.nouvelles[String(prov)];
        if (nouvelle) {
          this.local.renumeroter(e.table, colCle, prov, Number(nouvelle));
          for (const x of p.diff.elements) if (x.table === e.table && x.cle === String(prov)) x.cle = String(nouvelle);
          gardees++;
        } else refus.push(...r.refus, ...r.conflits);
        aRecevoir.push({ ...e, type: 'serveur' });   // la fiche du serveur, à son numéro
      }
    }

    // 1. Ce que le serveur doit prendre du téléphone : envoyé en « forcé », identifiants gardés.
    for (let i = 0; i < aEnvoyer.length; i += 400) {
      const lot = aEnvoyer.slice(i, i + 400).map(e => {
        const { cle: colCle } = locales[e.table];
        const tel = e.type === 'serveur' ? null : this.local.ligne(e.table, colCle, e.cle);
        const srv = e.type === 'telephone' ? null : p.staging.fetchOne(`SELECT * FROM ${q(e.table)} WHERE ${q(colCle)} = ?`, [e.cle]);
        return { table: e.table, cle: e.cle, op: e.type === 'telephone' ? 'I' : e.type === 'serveur' ? 'D' : 'U', avant: srv, apres: tel, forcer: true };
      });
      avancement(`Envoi au serveur : ${Math.min(i + 400, aEnvoyer.length)} / ${aEnvoyer.length}`);
      const r = await this.appel('synchro_pousser', { methode: 'POST', corps: { modifs: lot }, lien: p.lien });
      envoyees += r.appliquees.length;
      refus.push(...r.refus, ...r.conflits);
    }
    // 2. Ce que le téléphone prend du serveur (capture coupée : rien à renvoyer).
    let recues = 0;
    const parTable = new Map();
    for (const e of aRecevoir) { if (!parTable.has(e.table)) parTable.set(e.table, []); parTable.get(e.table).push(e); }
    for (const [t, liste] of parTable) {
      const { cle: colCle, colonnes } = locales[t];
      const lignes = liste.map(e => ({ cle: e.cle, ligne: e.type === 'telephone' ? null : p.staging.fetchOne(`SELECT * FROM ${q(t)} WHERE ${q(colCle)} = ?`, [e.cle]) }));
      recues += this.local.appliquer(t, colCle, colonnes, lignes, { forcer: true });
      avancement(`Mise à jour du téléphone : ${t}`);
    }
    // 3. Fichiers
    // Fusion (défaut) : chaque fichier absent d'un côté y est copié ; un fichier différent prend la version choisie.
    const modeFichiers = choix.fichiers || (mode === 'telephone' ? 'telephone' : mode === 'serveur' ? 'serveur' : 'fusion');
    const telephonePourFichiers = modeFichiers === 'telephone';
    for (const c of p.fdiff.serveur) {
      if (telephonePourFichiers) await this.appel('synchro_fichier_supprimer', { methode: 'POST', corps: { chemin: c }, lien: p.lien }).catch(() => null);
      else await this.telecharger(c, p.lien);
    }
    if (modeFichiers === 'serveur') for (const c of p.fdiff.telephone) { if (this.f.existe(c)) this.f.supprimer(c); }
    for (const c of [...(modeFichiers === 'serveur' ? [] : p.fdiff.telephone), ...p.fdiff.differents]) {
      if (telephonePourFichiers || p.fdiff.telephone.includes(c)) {
        // Ce que le serveur n'accepte pas d'un appareil (modules, thèmes) : la version du serveur fait foi.
        if (envoiRefuse(c) !== null) { if (!p.fdiff.telephone.includes(c)) await this.telecharger(c, p.lien); continue; }
        await this.envoyerFichier(c, p.lien).catch(e => refus.push({ table: 'fichier', cle: c, raison: e.message }));
      }
      else await this.telecharger(c, p.lien);
    }
    // 4. Désormais relié : capture, numéro de départ, plages d'identifiants, inventaire des fichiers.
    p.lien.actif = true;
    // Compte Microsoft / Google : son code de déverrouillage peut être choisi une fois sans autre preuve
    // (il ne pourrait pas se connecter ici autrement).
    if (String(p.lien.utilisateur?.Provider || 'local').toLowerCase() !== 'local') p.lien.codeAPoser = true;
    this.effacerCodes();        // ceux d'une liaison précédente ne valent plus
    this.ecrireLien(p.lien);
    this.local.noterSeq(p.seq);
    this.local.capture(true);
    try { p.staging.fermer(); } catch (_) { /* déjà fermée */ }
    this.preparation = null;
    await this.reserver();
    await this.inventaireFichiers(true);
    // Comptes : depuis Larka 4.0.0, l'empreinte du mot de passe d'AUTRUI ne quitte plus le
    // serveur (seule celle du compte relié est livrée). Quel que soit le mode, l'appareil
    // s'aligne tout de suite sur ce que le serveur lui montre, au lieu d'attendre le prochain
    // passage complet — et de garder d'ici là des empreintes que le serveur ne lui confierait pas.
    const comptes = this.local.tables().Utilisateurs;
    if (comptes) { try { recues += await this.comparerTable('Utilisateurs', comptes); } catch (_) { /* rattrapé au prochain passage */ } }
    return { envoyees, recues, gardees, refus: refus.map(r => ({ table: r.table, cle: r.cle, raison: r.raison || (r.type === 'existe' ? 'déjà présente sur le serveur' : r.type) })) };
  }

  /**
   * « Les deux » : la fiche de l'appareil change de numéro. Suivent les fiches de l'appareil qui la désignent
   * et qui ne sont pas communes avec le serveur (une fiche identique des deux côtés reste à la fiche du serveur).
   */
  deplacer(table, ancien, nouveau, locales, dansDiff) {
    const { cle } = locales[table];
    this.local.sansCapture(() => this.db.transaction(() => {
      this.db.brut(`UPDATE ${q(table)} SET ${q(cle)} = ? WHERE ${q(cle)} = ?`, [nouveau, ancien]);
      for (const [t, c] of REFERENCES[table] || []) {
        if (!locales[t]) continue;
        const k = locales[t].cle;
        let lignes = [];
        try { lignes = this.db.fetchAll(`SELECT ${q(k)} AS k FROM ${q(t)} WHERE ${q(c)} = ?`, [ancien]); } catch (_) { continue; }
        for (const { k: v } of lignes) if (dansDiff.has(t + '\u0000' + String(v))) this.db.brut(`UPDATE ${q(t)} SET ${q(c)} = ? WHERE ${q(k)} = ?`, [nouveau, v]);
      }
    }));
  }

  async delier() {
    try { await this.appel('synchro_delier', { methode: 'POST', corps: {} }); } catch (_) { /* serveur injoignable : le jeton reste à révoquer côté serveur */ }
    this.local.desinstaller();
    this.ecrireLien(null);
    this.effacerCodes();
  }

  // ── Passage ordinaire ───────────────────────────────────────────────────────
  /** Envoi, réception, fichiers. Rend un bilan ; lève ErreurSynchro si le serveur est injoignable. */
  async synchroniser(avancement = () => {}) {
    if (!this.relie()) throw new ErreurSynchro('Cet appareil n\'est relié à aucun serveur.');
    this.local.installer();
    this.local.capture(true);
    this.db.brut('DELETE FROM synchro_remap');
    const bilan = { envoyees: 0, recues: 0, conflits: 0, refus: 0, fichiers: 0 };
    try {
      await this.reserver();
      avancement('Envoi des modifications…');
      await this.pousser(bilan);
      avancement('Réception des modifications…');
      await this.tirer(bilan);
      avancement('Fichiers…');
      bilan.fichiers = await this.synchroniserFichiers();
      this.db.brut("UPDATE synchro_etat SET DernierPassage = ?, DerniereErreur = NULL WHERE Id = 1", [new Date().toISOString()]);
    } catch (e) {
      this.db.brut('UPDATE synchro_etat SET DerniereErreur = ? WHERE Id = 1', [String(e.message || e)]);
      if (e instanceof ErreurSynchro && e.lienPerdu) { const l = this.lien(); if (l) { l.actif = false; l.perdu = e.message; this.ecrireLien(l); } this.effacerCodes(); }
      throw e;
    }
    bilan.conflits = this.local.conflits().filter(c => c.type !== 'refus').length;
    bilan.refus = this.local.conflits().filter(c => c.type === 'refus').length;
    return bilan;
  }

  async reserver() {
    const tables = this.local.tables();
    const demande = {};
    for (const [t, d] of Object.entries(tables)) if (d.entiere && this.local.reste(t) < plage(t) / 4) demande[t] = plage(t);
    // (appelé à chaque passage, même sans plage à demander : le serveur y donne la version de l'app qu'il propose)
    const cles = Object.keys(demande);
    for (let i = 0; i < Math.max(cles.length, 1); i += 150) {
      const r = await this.appel('synchro_reserver', { methode: 'POST', corps: { tables: Object.fromEntries(cles.slice(i, i + 150).map(t => [t, demande[t]])) } });
      for (const [t, pl] of Object.entries(r.plages || {})) if (Array.isArray(pl)) this.local.ajouterPlage(t, Number(pl[0]), Number(pl[1]));
      if (i === 0) this.noterAppServeur(r.app || null);
    }
  }
  /** Version de l'app proposée par le serveur (telechargements/larka.apk), gardée avec le lien. */
  noterAppServeur(app) {
    const l = this.lien();
    if (!l) return;
    const avant = JSON.stringify(l.appServeur || null), apres = JSON.stringify(app && app.versionCode ? { ...app, url: l.url + '/' + app.chemin } : null);
    if (avant !== apres) { l.appServeur = JSON.parse(apres); this.ecrireLien(l); }
  }

  /** Une modification prête à partir : « après » relu dans la base au moment de l'envoi. */
  modif(m, tables, forcer = false) {
    const d = tables[m.Tab];
    if (!d) return null;
    const apres = m.Op === 'D' ? null : this.local.ligne(m.Tab, d.cle, m.Cle);
    if (m.Op !== 'D' && !apres) return null;   // effacée entre-temps : le déclencheur a déjà mis la note à jour
    let avant = null; try { avant = m.Avant ? JSON.parse(m.Avant) : null; } catch (_) { avant = null; }
    const r = { table: m.Tab, cle: m.Cle, op: m.Op, avant, apres, version: m.Version, forcer,
      provisoire: d.entiere && Number(m.Cle) >= PROVISOIRE };
    // Fiche créée ici : les fiches de même identifiant que l'appareil connaît déjà ne sont pas des doublons
    // (deux fiches voulues) ; « deux fiches différentes » déjà répondu : plus de question.
    if (m.Op === 'I' && DOUBLONS[m.Tab]) {
      if (this.doublonOk(m.Tab, m.Cle)) r.doublon_ok = true;
      else r.connus = this.connus(m.Tab, d.cle, apres);
    }
    return r;
  }
  connus(table, colCle, l) {
    const [champs, portee] = DOUBLONS[table];
    const ou = [], p = [];
    for (const c of champs) { const v = String(l[c] ?? '').trim(); if (v) { ou.push(`LOWER(TRIM(${q(c)})) = ?`); p.push(v.toLowerCase()); } }
    if (!ou.length) return [];
    const et = portee.map(c => (l[c] === null || l[c] === undefined ? `${q(c)} IS NULL` : (p.push(l[c]), `${q(c)} = ?`)));
    // (l'ordre des paramètres suit celui des conditions : champs, puis portée)
    try {
      return this.db.fetchAll(`SELECT ${q(colCle)} AS k FROM ${q(table)} WHERE ${q(colCle)} <> ? AND (${ou.join(' OR ')})${et.length ? ' AND ' + et.join(' AND ') : ''}`, [l[colCle], ...p]).map(x => String(x.k));
    } catch (_) { return []; }
  }
  doublonOk(table, cle) {
    try { return !!this.db.fetchOne('SELECT 1 AS x FROM synchro_doublons_ok WHERE Tab = ? AND Cle = ?', [table, String(cle)]); } catch (_) { return false; }
  }

  async pousser(bilan) {
    const tables = this.local.tables();
    for (let tour = 0; tour < 50; tour++) {
      const lot = this.local.aEnvoyer(400).map(m => this.modif(m, tables)).filter(Boolean);
      if (!lot.length) return;
      // Les fiches à identifiant provisoire partent d'abord, seules : celles qui les désignent attendent leur numéro.
      const prov = lot.filter(m => m.provisoire);
      const envoi = prov.length ? prov : lot;
      const r = await this.appel('synchro_pousser', { methode: 'POST', corps: { modifs: envoi.map(({ version, ...m }) => m) } });
      const parCle = new Map(envoi.map(m => [m.table + '\u0000' + m.cle, m]));
      for (const a of r.appliquees) {
        const m = parCle.get(a.table + '\u0000' + a.cle);
        if (!m) continue;
        const nouvelle = r.nouvelles && r.nouvelles[a.cle];
        if (m.provisoire && nouvelle) {
          this.local.renumeroter(a.table, tables[a.table].cle, Number(a.cle), Number(nouvelle));
          this.local.envoyee(a.table, nouvelle, m.version, m.apres ? { ...m.apres, [tables[a.table].cle]: Number(nouvelle) } : null);
        } else this.local.envoyee(a.table, a.cle, m.version, m.apres);
        bilan.envoyees++;
      }
      for (const c of r.conflits) this.local.noterConflit(c);
      for (const c of r.refus) this.local.noterConflit(c, true);
      if (!r.appliquees.length && !prov.length) return;   // tout est en conflit ou refusé
    }
  }

  async tirer(bilan) {
    const tables = this.local.tables();
    for (let tour = 0; tour < 200; tour++) {
      const depuis = Number(this.local.etat().Seq || 0);
      const r = await this.appel('synchro_tirer', { query: { depuis, limite: 1000 } });
      if (r.complet) { await this.comparerTout(bilan); this.local.noterSeq(r.seq); return; }
      const parTable = new Map();
      for (const l of r.lignes) { if (!tables[l.table]) continue; if (!parTable.has(l.table)) parTable.set(l.table, []); parTable.get(l.table).push(l); }
      this.db.transaction(() => {
        for (const [t, lignes] of parTable) bilan.recues += this.local.appliquer(t, tables[t].cle, tables[t].colonnes, lignes);
        if (!r.tables.length) this.local.noterSeq(r.seq);
      });
      for (const t of r.tables) if (tables[t]) bilan.recues += await this.comparerTable(t, tables[t]);
      if (r.tables.length) this.local.noterSeq(r.seq);
      if (!r.suite) return;
    }
  }

  /** Compare une table entière aux empreintes du serveur et rapporte les lignes qui diffèrent. */
  async comparerTable(t, d) {
    const r = await this.appel('synchro_empreintes', { methode: 'POST', corps: { table: t, colonnes: d.colonnes } });
    if (!r.cle) return 0;
    const srv = r.empreintes || {};
    const tel = new Map();
    for (const l of this.db.fetchAll(`SELECT * FROM ${q(t)}`)) tel.set(String(l[d.cle]), await empreinte(l, r.colonnes, false));
    const voulues = Object.keys(srv).filter(k => tel.get(k) !== srv[k] && !this.local.modifiee(t, k));
    const disparues = [...tel.keys()].filter(k => !(k in srv) && !this.local.modifiee(t, k));
    let n = 0;
    for (let i = 0; i < voulues.length; i += 500) {
      const lignes = (await this.appel('synchro_lignes', { methode: 'POST', corps: { table: t, cles: voulues.slice(i, i + 500) } })).lignes;
      n += this.local.appliquer(t, d.cle, d.colonnes, lignes.map(l => ({ cle: String(l[d.cle]), ligne: l })));
    }
    if (disparues.length) n += this.local.appliquer(t, d.cle, d.colonnes, disparues.map(k => ({ cle: k, ligne: null })));
    return n;
  }
  async comparerTout(bilan) {
    const tables = this.local.tables();
    const infos = await this.appel('synchro_tables');
    for (const t of Object.keys(infos.tables)) if (tables[t]) bilan.recues += await this.comparerTable(t, tables[t]);
  }

  // ── Conflits ────────────────────────────────────────────────────────────────
  /** choix : 'telephone' (la version du téléphone part, forcée), 'serveur' (le téléphone reprend celle du serveur). */
  async resoudre(table, cle, choix) {
    const c = this.local.conflits().find(x => x.table === table && String(x.cle) === String(cle));
    if (!c) throw new ErreurSynchro('Conflit introuvable (déjà réglé ?).');
    const tables = this.local.tables();
    const d = tables[table];
    if (c.type === 'doublon') return this.resoudreDoublon(c, d, choix);
    if (choix === 'telephone') {
      const m = this.db.fetchOne('SELECT * FROM synchro_modifs WHERE Tab = ? AND Cle = ?', [table, String(cle)]);
      const mod = m && this.modif(m, tables, true);
      if (!mod) { this.local.envoyee(table, cle, m ? m.Version : 0); return { regle: true }; }
      const r = await this.appel('synchro_pousser', { methode: 'POST', corps: { modifs: [(({ version, ...x }) => x)(mod)] } });
      if (r.refus.length) { this.local.noterConflit(r.refus[0], true); throw new ErreurSynchro(r.refus[0].raison || 'Refusé par le serveur.'); }
      this.local.envoyee(table, cle, mod.version, mod.apres);
      return { regle: true };
    }
    if (choix === 'serveur') {
      let ligne = c.ligne_serveur;
      try { const l = await this.appel('synchro_lignes', { methode: 'POST', corps: { table, cles: [cle] } }); ligne = l.lignes[0] || null; } catch (_) { /* hors ligne : dernière version connue */ }
      if (d) this.local.appliquer(table, d.cle, d.colonnes, [{ cle: String(cle), ligne }], { forcer: true });
      this.db.brut('DELETE FROM synchro_modifs WHERE Tab = ? AND Cle = ?', [table, String(cle)]);
      this.db.brut('DELETE FROM synchro_conflits WHERE Tab = ? AND Cle = ?', [table, String(cle)]);
      return { regle: true };
    }
    throw new ErreurSynchro('Choix inconnu.');
  }

  /**
   * Doublon probable : 'deux' (deux fiches différentes : la mienne part telle quelle), 'serveur' (même
   * fiche : celle du serveur est gardée), 'telephone' (même fiche : mes valeurs remplacent les siennes).
   * Pour « même fiche », ce qui désignait ma fiche ici (équipements, interventions…) désigne ensuite
   * celle du serveur.
   */
  async resoudreDoublon(c, d, choix) {
    const table = c.table, cle = String(c.cle), tables = this.local.tables();
    const fin = () => { this.db.brut('DELETE FROM synchro_conflits WHERE Tab = ? AND Cle = ?', [table, cle]); };
    if (choix === 'deux') {
      this.db.brut('CREATE TABLE IF NOT EXISTS synchro_doublons_ok (Tab TEXT NOT NULL, Cle TEXT NOT NULL, PRIMARY KEY (Tab, Cle))');
      this.db.brut('INSERT OR IGNORE INTO synchro_doublons_ok (Tab, Cle) VALUES (?, ?)', [table, cle]);
      this.db.brut('UPDATE synchro_modifs SET Conflit = 0 WHERE Tab = ? AND Cle = ?', [table, cle]);
      fin();
      return { regle: true };
    }
    if (!['serveur', 'telephone'].includes(choix) || !d) throw new ErreurSynchro('Choix inconnu.');
    const autre = c.ligne_serveur && c.ligne_serveur[d.cle];
    if (autre === undefined || autre === null) throw new ErreurSynchro('Fiche du serveur inconnue.');
    let serveur = c.ligne_serveur;
    try { const l = await this.appel('synchro_lignes', { methode: 'POST', corps: { table, cles: [String(autre)] } }); if (l.lignes[0]) serveur = l.lignes[0]; } catch (_) { /* hors ligne : dernière version connue */ }
    const mienne = this.local.ligne(table, d.cle, cle);
    const cible = d.entiere ? Number(autre) : String(autre);
    this.local.sansCapture(() => this.db.transaction(() => {
      // Ma fiche prend le numéro de celle du serveur ; tout ce qui la désignait suit.
      // (la création de ma fiche ne part plus : la note est retirée avant que la renumérotation ne la déplace)
      this.db.brut('DELETE FROM synchro_modifs WHERE Tab = ? AND Cle = ?', [table, cle]);
      this.db.brut('DELETE FROM synchro_conflits WHERE Tab = ? AND Cle = ?', [table, cle]);
      if (this.local.ligne(table, d.cle, cible)) this.db.brut(`DELETE FROM ${q(table)} WHERE ${q(d.cle)} = ?`, [cible]);
      // Fiches d'ici qui désignaient ma fiche (peut-être déjà envoyées avec l'ancien numéro) : à renvoyer.
      const ancien = d.entiere ? Number(cle) : cle, suivantes = [];
      for (const [t, col] of REFERENCES[table] || []) {
        const dt = tables[t];
        if (!dt) continue;
        try { for (const l of this.db.fetchAll(`SELECT * FROM ${q(t)} WHERE ${q(col)} = ?`, [ancien])) suivantes.push([t, String(l[dt.cle]), l]); } catch (_) { /* table absente */ }
      }
      this.local.renumeroter(table, d.cle, ancien, cible);
      for (const [t, k, avant] of suivantes) {
        this.db.brut(`INSERT INTO synchro_modifs (Tab, Cle, Op, Avant, Version, Conflit, Quand) VALUES (?, ?, 'U', ?, 1, 0, datetime('now'))
          ON CONFLICT (Tab, Cle) DO UPDATE SET Version = Version + 1`, [t, k, JSON.stringify(avant)]);
      }
      this.local.appliquer(table, d.cle, d.colonnes, [{ cle: String(cible), ligne: serveur }], { forcer: true });
      if (choix === 'telephone' && mienne) {
        // Mes valeurs, envoyées comme une modification de la fiche du serveur (seuls les champs qui diffèrent partent).
        const vals = { ...mienne, [d.cle]: cible };
        const cols = Object.keys(vals).filter(k => d.colonnes.includes(k) && k !== d.cle);
        if (cols.length) this.db.brut(`UPDATE ${q(table)} SET ${cols.map(k => q(k) + ' = ?').join(', ')} WHERE ${q(d.cle)} = ?`, [...cols.map(k => valeurSqlite(vals[k])), cible]);
        this.db.brut("INSERT INTO synchro_modifs (Tab, Cle, Op, Avant, Version, Conflit, Quand) VALUES (?, ?, 'U', ?, 1, 0, datetime('now'))", [table, String(cible), JSON.stringify(serveur)]);
      }
    }));
    return { regle: true, cle: String(cible) };
  }

  // ── Fichiers ────────────────────────────────────────────────────────────────
  fichiersLocaux() {
    const m = new Map();
    for (const d of DOSSIERS_FICHIERS) for (const c of this.f.lister(d)) if (fichierSynchronise(c)) m.set(c, this.f.lire(c));
    return m;
  }
  /** Accès aux fichiers qui note les écritures locales à envoyer (posé par le moteur quand l'appareil est relié). */
  envelopper(acces) {
    const note = (c, op) => {
      if (!fichierSynchronise(c) || !this.relie() || this.ecritureServeur || envoiRefuse(c) !== null) return;
      try { this.db.brut("INSERT INTO synchro_fichiers_modifs (Chemin, Op, Quand) VALUES (?, ?, datetime('now')) ON CONFLICT (Chemin) DO UPDATE SET Op = excluded.Op, Quand = excluded.Quand", [c, op]); } catch (_) { /* pas encore installé */ }
    };
    return { ...acces, ecrire: (c, o, ...r) => { const x = acces.ecrire(c, o, ...r); note(c, 'E'); return x; }, supprimer: (c) => { const x = acces.supprimer(c); note(c, 'S'); return x; } };
  }
  async telecharger(c, lien = null) {
    const o = await this.appel('synchro_fichier', { query: { chemin: c }, brut: true, lien });
    this.ecritureServeur = true;
    try { this.f.ecrire(c, o); } finally { this.ecritureServeur = false; }
  }
  async envoyerFichier(c, lien = null) {
    const o = this.f.lire(c);
    if (!o) return;
    const MORCEAU = 512 * 1024, total = Math.max(1, Math.ceil(o.length / MORCEAU));
    for (let i = 0; i < total; i++) {
      const p = o.subarray(i * MORCEAU, (i + 1) * MORCEAU);
      let b = ''; for (let k = 0; k < p.length; k += 0x8000) b += String.fromCharCode(...p.subarray(k, k + 0x8000));
      await this.appel('synchro_fichier_envoyer', { methode: 'POST', corps: { chemin: c, morceau: i, total, contenu: btoa(b) }, lien });
    }
  }
  /** Inventaire du serveur relu et gardé comme référence (sans rien télécharger si memoriserSeulement). */
  async inventaireFichiers(memoriserSeulement = false) {
    const inv = (await this.appel('synchro_fichiers')).fichiers || {};
    if (memoriserSeulement) {
      this.db.transaction(() => {
        this.db.brut('DELETE FROM synchro_fichiers_serveur');
        for (const [c, [t, d]] of Object.entries(inv)) this.db.brut('INSERT INTO synchro_fichiers_serveur (Chemin, Taille, Date) VALUES (?, ?, ?)', [c, t, d]);
      });
    }
    return inv;
  }
  async synchroniserFichiers() {
    let n = 0;
    const connus = new Map(this.db.fetchAll('SELECT * FROM synchro_fichiers_serveur').map(r => [r.Chemin, r]));
    const enAttente = new Map(this.db.fetchAll('SELECT * FROM synchro_fichiers_modifs').map(r => [r.Chemin, r.Op]));
    const inv = await this.inventaireFichiers();
    for (const [c, [t, d]] of Object.entries(inv)) {
      const k = connus.get(c);
      if (enAttente.has(c) || (k && Number(k.Taille) === t && Number(k.Date) === d && this.f.existe(c))) continue;
      await this.telecharger(c); n++;
    }
    for (const c of connus.keys()) {
      if (!(c in inv) && !enAttente.has(c) && this.f.existe(c)) { this.ecritureServeur = true; try { this.f.supprimer(c); } finally { this.ecritureServeur = false; } n++; }
    }
    const gerant = ['Admin', 'Gestionnaire'].includes(this.lien()?.utilisateur?.Role);
    for (const [c, op] of enAttente) {
      if (!gerant) { this.db.brut('DELETE FROM synchro_fichiers_modifs WHERE Chemin = ?', [c]); continue; }
      try {
        if (op === 'S') await this.appel('synchro_fichier_supprimer', { methode: 'POST', corps: { chemin: c } });
        else await this.envoyerFichier(c);
        this.db.brut('DELETE FROM synchro_fichiers_modifs WHERE Chemin = ?', [c]);
        n++;
      } catch (e) { if (!(e instanceof ErreurSynchro) || e.code === 0) throw e; this.db.brut('DELETE FROM synchro_fichiers_modifs WHERE Chemin = ?', [c]); }
    }
    if (n || enAttente.size) await this.inventaireFichiers(true);
    else this.db.transaction(() => {
      this.db.brut('DELETE FROM synchro_fichiers_serveur');
      for (const [c, [t, d]] of Object.entries(inv)) this.db.brut('INSERT INTO synchro_fichiers_serveur (Chemin, Taille, Date) VALUES (?, ?, ?)', [c, t, d]);
    });
    return n;
  }
}

function valeur(v) {
  if (v === undefined) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}
/** Quelques champs remplis d'une fiche, pour la reconnaître (premier lien, « seulement ici / sur le serveur »). */
function apercu(l, cle) {
  const out = [];
  for (const [c, v] of Object.entries(l)) {
    if (c === cle || v === null || v === undefined || v === '' || SECRET.test(c)) continue;
    if (typeof v === 'string' && v.length > 300 && /^[A-Za-z0-9+/=]+$/.test(v.slice(0, 100))) continue;   // contenu binaire
    out.push({ champ: c, valeur: court(v) });
    if (out.length >= 6) break;
  }
  return out;
}
function libelle(l, k) {
  for (const c of LIBELLES) if (l[c] !== undefined && l[c] !== null && String(l[c]).trim() !== '') return String(l[c]).slice(0, 80);
  return '#' + k;
}
const court = (v) => (v === null || v === undefined ? null : typeof v === 'string' && v.length > 120 ? v.slice(0, 117) + '…' : v);

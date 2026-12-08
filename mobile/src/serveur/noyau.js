// Larka mobile — noyau du serveur JavaScript.
//
// Reprend le contrat de api/index.php : une requête « api/index.php?action=X »
// reçoit { success: true, data } ou { success: false, error } avec le même code
// HTTP, les mêmes contrôles d'accès (require_auth, require_role,
// require_lecture) et les mêmes messages. Chaque fichier de routes/ porte un
// fichier de api/routes/ ; les requêtes SQL sont celles de Database.php.
import bcrypt from 'bcryptjs';

import { lireFormulaire } from './outils/multipart.js';
import { JournalApp } from './journal.js';
import { reconnaitreCode } from './codes-erreur.js';

export class ErreurApi extends Error {
  /** codeErreur : code du catalogue (SEC-004…) ; sans lui, reconnu d'après le message et le statut, comme json_error(). */
  constructor(message, code = 400, codeErreur = null) { super(message); this.code = code; this.codeErreur = codeErreur; }
}
/** Réponse qui n'est pas du JSON (fichier, export CSV…). */
export class ReponseBrute {
  constructor(octets, entetes = {}, statut = 200) { this.octets = octets; this.entetes = entetes; this.statut = statut; }
}
/** Rendu par une route quand la méthode HTTP n'est pas la sienne : on continue comme le fait la chaîne de « if » du PHP. */
export const NON_TRAITE = Symbol('non traité');

// ── Dates (heure locale de l'appareil, comme date() côté PHP) ───────────────
const z = (n) => String(n).padStart(2, '0');
export function aujourdhui(d = new Date()) { return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; }
export function maintenant(d = new Date()) { return `${aujourdhui(d)} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`; }

// ── Mots de passe : bcrypt, compatible avec password_hash / password_verify ─
export function hacher(motDePasse) { return bcrypt.hashSync(String(motDePasse), 10).replace(/^\$2[ab]\$/, '$2y$'); }
export function verifier(motDePasse, hash) {
  if (!hash || typeof hash !== 'string' || !/^\$2[abxy]\$/.test(hash)) return false;
  try { return bcrypt.compareSync(String(motDePasse), hash.replace(/^\$2[xy]\$/, '$2a$')); } catch (_) { return false; }
}
export function alea(octets = 16) {
  const o = new Uint8Array(octets); crypto.getRandomValues(o);
  return [...o].map(x => x.toString(16).padStart(2, '0')).join('');
}

// ── Petits équivalents PHP ──────────────────────────────────────────────────
/** (int)$x */
export function entier(v) { if (v === true) return 1; const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; }
/** (float)$x — comme PHP : « 12,5 » vaut 12 (la virgule arrête la lecture). */
export function decimal(v) { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? n : 0; }
/** ($x ?? '') ?: null */
export function ouNull(v) { return vide(v) ? null : v; }
/** isset($x) ? (float)$x : null */
export function decimalOuNull(v) { return v === undefined || v === null ? null : decimal(v); }
/** ($x ?? null) ? (int)$x : null */
export function entierOuNull(v) { return vide(v) ? null : entier(v); }

// ── Requêtes d'écriture construites à partir d'une liste [Colonne, paramètre] ──
export function sqlInsertion(table, cols) {
  return `INSERT INTO ${table} (${cols.map(c => c[0]).join(',')}) VALUES (${cols.map(c => ':' + c[1]).join(',')})`;
}
export function sqlMiseAJour(table, cols) {
  return `UPDATE ${table} SET ${cols.map(c => `${c[0]}=:${c[1]}`).join(',')} WHERE Id=:id`;
}
/** Database::logSuppression */
export function noterSuppression(db, table, id, numero, description, login) {
  db.execute('INSERT INTO HistoriqueSuppression (TableSource,IdOriginal,Numero,Description,DateSuppression,SupprimeParLogin) VALUES (:table,:id,:numero,:desc,:date,:login)',
    { table, id, numero, desc: description, date: maintenant(), login });
}
/** empty($x) */
export function vide(v) { return v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (Array.isArray(v) && v.length === 0); }
/** trim((string)$x) */
export function texte(v) { return v === undefined || v === null ? '' : String(v).trim(); }

/** Fichiers de données gardés en mémoire (essais, ou app sans stockage fourni). */
export function fichiersEnMemoire() {
  const f = new Map(), dates = new Map();
  return {
    lire: (c) => f.get(c) || null,
    existe: (c) => f.has(c),
    /** quand : date de modification (ms), pour reproduire un fichier existant ; défaut : maintenant. */
    ecrire: (c, o, quand = Date.now()) => { f.set(c, o instanceof Uint8Array ? o : new Uint8Array(o)); dates.set(c, quand); },
    supprimer: (c) => { f.delete(c); dates.delete(c); },
    /** Date de dernière écriture (ms) ou null. */
    modifie: (c) => (f.has(c) ? dates.get(c) ?? null : null),
    lister: (prefixe) => [...f.keys()].filter(c => c.startsWith(prefixe)).sort(),
  };
}

export class Serveur {
  /**
   * @param {object} o
   * @param {import('./base.js').Base} o.base
   * @param {object} [o.session]   état de session restauré ({ user, … })
   * @param {object} [o.fichiers]  accès aux fichiers de données : { lire(chemin), ecrire(chemin, octets), supprimer(chemin), lister(prefixe) }
   * @param {string} [o.version]
   */
  constructor({ base, session, fichiers, version, livrees, aide, reseau, origine, connectHotspotDirect, pagesMasquees, icones, dansApp }) {
    this.db = base;
    // App sans serveur central : écrans masqués (ajoutés à « modules_disabled » lu par le menu).
    // Masqués, pas retirés : relier l'appareil à un serveur les fait réapparaître. Absent au banc.
    // Vrai dans l'application (faux au banc, qui compare le serveur JavaScript nu au PHP).
    this.dansApp = !!dansApp;
    this.pagesMasquees = typeof pagesMasquees === 'function' ? pagesMasquees : () => [];
    // Réseau de Larka Connect (sockets TCP/UDP, HTTP) : greffon natif dans l'app, Node au banc.
    this.reseau = reseau || null;
    this.origine = origine || '';
    // Le téléphone relève lui-même un appareil en hotspot (en rejoignant son Wi-Fi) ;
    // le serveur PHP, lui, laisse ce travail aux PC releveurs (banc : false).
    this.connectHotspotDirect = connectHotspotDirect !== false;
    this.session = session || {};
    this.fichiers = fichiers || fichiersEnMemoire();
    // Journal (table Journal) : accès aux API et audit des écritures, comme le serveur PHP.
    this.journal = new JournalApp(this);
    this.db.ecouter((sql, params, id) => this.journal.auditer(sql, params, id));
    // Ce qui est livré avec Larka (packs de langue, thèmes, modules) : chargé à la demande.
    this.livrees = livrees || (async () => ({ catalogue: 0, thematiques: [], modules: [] }));
    // Fiches de l'écran Aide (api/AideFiches.php), chargées à la demande.
    this.aide = aide || (async () => ({ categories: {}, fiches: [] }));
    // Bibliothèque Lucide complète (js/lucide-complet.json), lue à la première icône demandée.
    this.icones = icones || (async () => ({ icones: {} }));
    this.version = version || '';
    this.routes = new Map();
    this.limites = new Map();          // limitation de débit : clé → [horodatages]
  }

  /** Enregistre une action. Plusieurs gestionnaires peuvent se suivre (comme les « if » du PHP). */
  route(action, gestionnaire) {
    if (!this.routes.has(action)) this.routes.set(action, []);
    this.routes.get(action).push(gestionnaire);
  }
  actions() { return [...this.routes.keys()]; }

  // ── Contrôles d'accès (api/index.php) ─────────────────────────────────────
  utilisateurSession() {
    const u = this.session.user;
    if (!u || typeof u !== 'object') return null;
    const uid = entier(u.Id);
    if (uid <= 0) return u;
    const fiche = this.db.fetchOne('SELECT * FROM Utilisateurs WHERE Id = :id', { id: uid });
    if (!fiche || entier(fiche.Actif ?? 1) !== 1 || (u.Login && String(u.Login).toLowerCase() !== String(fiche.Login || '').toLowerCase())) {
      delete this.session.user;        // compte désactivé, supprimé, ou autre identité sous le même Id
      return null;
    }
    for (const k of ['Login', 'Nom', 'Prenom', 'Email', 'Role', 'Provider', 'Actif', 'MustChangePassword']) if (k in fiche) u[k] = fiche[k];
    return u;
  }
  requireAuth() {
    const u = this.utilisateurSession();
    if (u) return u;
    throw new ErreurApi('Non authentifié.', 401);
  }
  requireRole(user, roles) {
    if (user.Role === 'Gestionnaire' || user.Role === 'Admin') return;
    if (user.Role === 'Technicien' && roles.includes('Visionneur')) return;
    if (!roles.includes(user.Role)) throw new ErreurApi('Permission insuffisante.', 403);
  }
  accesLecture(user) {
    const uid = entier(user && user.Id);
    if (uid <= 0) return [];
    try {
      const l = this.db.fetchOne('SELECT AccesLecture FROM Utilisateurs WHERE Id = :id', { id: uid });
      const v = l && l.AccesLecture ? JSON.parse(l.AccesLecture) : [];
      return Array.isArray(v) ? v : [];
    } catch (_) { return []; }
  }
  requireLecture(user, roles, module) {
    if (user.Role === 'Gestionnaire' || user.Role === 'Admin') return;
    if (roles.includes(user.Role)) return;
    if (user.Role === 'Technicien' && roles.includes('Visionneur')) return;
    if (user.Role === 'Demandeur') {
      const requis = Array.isArray(module) ? module : [module];
      const accordes = this.accesLecture(user);
      if (requis.some(m => accordes.includes(m))) return;
    }
    throw new ErreurApi('Permission insuffisante.', 403);
  }
  /** check_rate_limit : au plus `max` essais par fenêtre de `fenetre` secondes. */
  limiter(cle, max = 10, fenetre = 300) {
    const t = Date.now() / 1000;
    const essais = (this.limites.get(cle) || []).filter(x => t - x < fenetre);
    if (essais.length >= max) throw new ErreurApi('Trop de tentatives. Réessayez dans quelques minutes.', 429);
    essais.push(t); this.limites.set(cle, essais);
  }

  /** config.json de l'installation sur l'appareil (réglages venus d'une sauvegarde serveur), ou {}. */
  configLocale() {
    try { const o = this.fichiers.lire('config.json'); const j = o ? JSON.parse(new TextDecoder().decode(o)) : null; return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; }
  }
  /** Durée de conservation du journal (logs.rotation_jours, 14 jours par défaut). */
  joursJournal() { const n = parseInt(this.configLocale().logs?.rotation_jours ?? 14, 10); return Number.isFinite(n) ? n : 14; }

  // ── Traitement d'une requête ──────────────────────────────────────────────
  /** @returns {Promise<{statut:number, entetes:object, corps:Uint8Array}>} */
  async traiter({ methode, url, entetes, corps }) {
    const t0Requete = performance.now();
    const u = new URL(url, 'https://localhost');
    const action = (u.searchParams.get('action') || '').replace(/[^a-zA-Z0-9_]/g, '');
    const q = Object.fromEntries(u.searchParams.entries());
    const ctx = {
      serveur: this, db: this.db, session: this.session,
      action, methode: String(methode || 'GET').toUpperCase(),
      id: u.searchParams.has('id') ? entier(u.searchParams.get('id')) : null,
      q, entetes: entetes || {}, corpsBrut: corps || null,
      body() {
        if (this._body === undefined) {
          let d = null;
          try { d = corps && corps.byteLength ? JSON.parse(new TextDecoder().decode(corps)) : null; } catch (_) { d = null; }
          this._body = (d && typeof d === 'object') ? d : {};
        }
        return this._body;
      },
      /** Formulaire avec fichiers ($_POST, $_FILES). */
      formulaire() {
        if (this._form === undefined) this._form = lireFormulaire(this.entetes['content-type'] || this.entetes['Content-Type'], corps && !(corps instanceof Uint8Array) ? new Uint8Array(corps) : corps);
        return this._form;
      },
    };
    const json = (statut, objet) => ({ statut, entetes: { 'content-type': 'application/json; charset=utf-8' }, corps: new TextEncoder().encode(JSON.stringify(objet)) });
    // Les requêtes concurrentes (lectures) se partagent le moteur : le journal suit la dernière entrée.
    const requete = this.journal.debut(ctx.methode, action, t0Requete);
    const r = await this.traiterAction(ctx, action, json);
    if (action !== '') { this.journal.requete = requete; this.journal.acces(action, r.statut); }
    this.journal.fin();
    return r;
  }

  async traiterAction(ctx, action, json) {
    try {
      if (action.length > 50) throw new ErreurApi('Action invalide.', 400);
      // Session expirée après une longue inactivité (SESSION_LIFETIME).
      const t = Math.floor(Date.now() / 1000);
      if (this.session.user && this.session.derniereActivite && t - this.session.derniereActivite > (this.session.dureeMax || 720 * 3600)) this.session = ctx.session = {};
      this.session.derniereActivite = t;
      // Mot de passe provisoire : rien d'autre n'est permis tant qu'il n'est pas changé.
      if (this.session.user) this.utilisateurSession();
      // (Connexion par le code de déverrouillage de l'appareil : le mot de passe du compte n'est pas en jeu.)
      if (this.session.user && !this.session.parCode && entier(this.session.user.MustChangePassword) === 1
        && !['logout', 'me', 'change_password', 'auth_config', 'server_url', 'rgpd'].includes(action)) {
        throw new ErreurApi('Vous devez changer votre mot de passe avant de continuer.', 403);
      }
      const gestionnaires = this.routes.get(action);
      if (!gestionnaires) {
        // Action qui existe côté serveur PHP mais pas encore dans l'app.
        return json(501, { success: false, error: `Cette fonction (« ${action} ») n'est pas encore disponible dans l'app.`, non_disponible: true });
      }
      for (const g of gestionnaires) {
        const r = await g(ctx);
        if (r === NON_TRAITE) continue;
        if (r instanceof ReponseBrute) return { statut: r.statut, entetes: r.entetes, corps: r.octets };
        return json(200, { success: true, data: r === undefined ? null : r });
      }
      throw new ErreurApi(`Action inconnue : ${action}`, 404);
    } catch (e) {
      if (e instanceof ErreurApi) {
        const c = e.codeErreur || reconnaitreCode(e.message, e.code);
        return json(e.code, { success: false, error: e.message, ...(c ? { code: c } : {}) });
      }
      console.error('[Larka mobile] ' + action, e);
      return json(500, { success: false, error: 'Erreur interne.', detail: String(e && e.message || e) });
    }
  }
}

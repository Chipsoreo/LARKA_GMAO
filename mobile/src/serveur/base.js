// Larka mobile — base de données : SQLite (WebAssembly, licence Apache-2.0),
// avec la même interface que la classe Database du PHP (fetchAll, fetchOne,
// execute, lastId) pour que les requêtes se portent telles quelles.
//
// Dans l'app, la base vit dans le stockage privé du navigateur (OPFS) : SQLite n'y écrit que
// les pages modifiées, à chaque transaction. Sans OPFS (vieux WebView, banc Node), elle vit en
// mémoire ; exporter() en rend alors les octets, que le moteur recopie par blocs.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

let sqlite3 = null;
async function sqlite() {
  if (!sqlite3) sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
  return sqlite3;
}

function liaisons(params) {
  if (!params) return undefined;
  if (Array.isArray(params)) return params.length ? params.map(valeur) : undefined;
  const o = {};
  let n = 0;
  for (const [k, v] of Object.entries(params)) { o[k[0] === ':' ? k : ':' + k] = valeur(v); n++; }
  return n ? o : undefined;                     // aucune valeur : rien à lier
}
function valeur(v) {
  if (v === undefined) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  return v;
}

export class Base {
  constructor(s3, db) { this.s3 = s3; this.db = db; this._dernierId = 0; this._profondeur = 0; }

  /** Ouvre une base à partir de ses octets (fichier SQLite), ou une base vide. */
  static async ouvrir(octets) {
    const s3 = await sqlite();
    const db = new s3.oo1.DB(':memory:', 'c');
    if (octets && octets.length) {
      const copie = octets.slice();
      // Une base laissée en mode WAL ne s'ouvre pas en mémoire : l'en-tête est
      // ramené au journal classique (octets 18 et 19 : version de lecture / d'écriture).
      if (copie[18] === 2) copie[18] = 1;
      if (copie[19] === 2) copie[19] = 1;
      const p = s3.wasm.allocFromTypedArray(copie);
      const rc = s3.capi.sqlite3_deserialize(db.pointer, 'main', p, copie.length, copie.length,
        s3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | s3.capi.SQLITE_DESERIALIZE_RESIZEABLE);
      db.checkRc(rc);
    }
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = MEMORY; PRAGMA temp_store = MEMORY;');
    return new Base(s3, db);
  }

  /** Réserve OPFS de l'app (« opfs-sahpool » de SQLite), ou null si l'environnement ne l'a pas. */
  static async reserveOpfs() {
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) return null;
    const s3 = await sqlite();
    try {
      // preserveOnInitFailure : un échec passager ne doit JAMAIS effacer les données déjà là.
      const r = await s3.installOpfsSAHPoolVfs({ name: 'larka', directory: '.larka-sqlite', initialCapacity: 6, preserveOnInitFailure: true, forceReinitIfPreviouslyFailed: true });
      await r.reserveMinimumCapacity(6);
      return r;
    } catch (_) { return null; }
  }
  /** Ouvre (ou crée) la base `chemin` de la réserve OPFS ; octets : contenu à y verser d'abord. */
  static async ouvrirOpfs(reserve, chemin, octets = null) {
    const s3 = await sqlite();
    if (octets && octets.length) {
      const copie = octets.slice();
      if (copie[18] === 2) copie[18] = 1;
      if (copie[19] === 2) copie[19] = 1;
      await reserve.importDb(chemin, copie);
    }
    const db = new reserve.OpfsSAHPoolDb(chemin);
    // Journal sur disque : une coupure en pleine écriture ne corrompt pas la base.
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;');
    const b = new Base(s3, db);
    b.opfs = true;
    return b;
  }

  fetchAll(sql, params) {
    return this.db.exec({ sql, bind: liaisons(params), rowMode: 'object', returnValue: 'resultRows' });
  }
  fetchOne(sql, params) {
    const st = this.db.prepare(sql);
    try {
      const b = liaisons(params);
      if (b) st.bind(b);
      return st.step() ? st.get({}) : null;
    } finally { st.finalize(); }
  }
  /** Première colonne de la première ligne (PDO : fetchColumn). */
  valeur(sql, params) {
    const l = this.fetchOne(sql, params);
    if (!l) return null;
    const k = Object.keys(l);
    return k.length ? l[k[0]] : null;
  }
  execute(sql, params) {
    const capi = this.s3.capi, avant = capi.sqlite3_total_changes(this.db.pointer);
    this.db.exec({ sql, bind: liaisons(params) });
    // Lignes touchées par l'instruction elle-même (sqlite3_changes : ni déclencheurs, ni journal).
    if (capi.sqlite3_total_changes(this.db.pointer) > avant) this._modifs = (this._modifs || 0) + Number(capi.sqlite3_changes(this.db.pointer));
    this._dernierId = Number(this.s3.capi.sqlite3_last_insert_rowid(this.db.pointer));
    // Synchronisation : une fiche créée prend aussitôt un identifiant réservé (synchro/local.js).
    if (this.ajusterId) this._dernierId = this.ajusterId(sql, this._dernierId);
    // Écouteurs d'écriture (journal d'audit) : jamais bloquants.
    if (this.ecouteurs) for (const f of this.ecouteurs) { try { f(sql, params, this._dernierId); } catch (_) { /* ignoré */ } }
  }
  /** Écriture interne (journal…) : ni écouteurs, ni changement du dernier identifiant inséré. */
  brut(sql, params) { this.db.exec({ sql, bind: liaisons(params) }); }
  /** Ajoute un écouteur appelé après chaque execute() : f(sql, params, dernierId). */
  ecouter(f) { (this.ecouteurs ??= []).push(f); }
  /** Plusieurs instructions d'un coup, sans paramètres (création de tables). */
  script(sql) { this.db.exec(sql); }
  lastId() { return this._dernierId; }

  /** Exécute fn dans une transaction ; les transactions imbriquées se fondent dans la première. */
  transaction(fn) {
    if (this._profondeur > 0) return fn();
    this._profondeur++;
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { try { this.db.exec('ROLLBACK'); } catch (_) { /* déjà annulée */ } throw e; }
    finally { this._profondeur--; }
  }

  tableExiste(nom) { return !!this.fetchOne("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name = :n", { n: nom }); }
  colonnes(table) { return this.fetchAll(`PRAGMA table_info("${String(table).replace(/"/g, '')}")`).map(c => c.name); }

  /**
   * Lignes écrites par execute() depuis l'ouverture — celles qu'a touchées l'instruction elle-même,
   * sans les écritures des déclencheurs (synchronisation) ni du journal : « avant / après » autour
   * d'un execute() donne le nombre de lignes concernées, comme rowCount() côté PHP.
   */
  modifications() { return this._modifs || 0; }
  /** Toute écriture, internes comprises (moteur : la base a-t-elle changé depuis la dernière sauvegarde ?). */
  totalModifications() { return Number(this.s3.capi.sqlite3_total_changes(this.db.pointer)); }
  exporter() { return this.s3.capi.sqlite3_js_db_export(this.db.pointer); }
  /** Taille de la base, en octets. */
  taille() { return Number(this.valeur('SELECT page_count * page_size FROM pragma_page_count, pragma_page_size') || 0); }
  fermer() { this.db.close(); }
}

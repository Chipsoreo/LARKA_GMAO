// Porte api/extensions/securite/Requete.php et Securite.php : un module ne parle
// jamais SQL. Il décrit ce qu'il veut (action, table, colonnes, conditions) et
// cette couche compose la requête après avoir vérifié qu'il y a droit.
// Non repris dans l'app : le journal de sécurité et la surveillance
// comportementale (blocage d'un module trop gourmand) — sans serveur partagé,
// il n'y a pas d'autre client à protéger.
import * as P from './politique.js';

/** Refus de sécurité : message volontairement opaque, comme côté serveur. */
export class RefusSecurite extends Error { constructor() { super('operation_refusee'); } }
/** Erreur destinée à l'utilisateur (saisie invalide, fiche absente…). */
export class ErreurUtilisateur extends Error {}
/** Refus de droit (rôle, capacité). */
export class Refus extends Error {}

const ACTIONS = ['SELECT', 'INSERT', 'UPDATE', 'COUNT', 'AGREGER', 'SUPPRIMER'];
const FONCTIONS_AGREGAT = ['NOMBRE', 'SOMME', 'MOYENNE', 'MIN', 'MAX', 'DISTINCTS'];
const GROUPES_MAX = 5000;
const scalaire = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const objet = (v) => v !== null && typeof v === 'object';
const entier = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
const refus = () => new RefusSecurite();
const NOM = /^[a-z][a-z0-9_]{0,40}$/;
const TYPES_SQL = { texte: 'TEXT', entier: 'INTEGER', decimal: 'REAL', date: 'TEXT' };
// PDO lie « vrai » comme '1' et « faux » comme '' : on fait de même.
const lier = (v) => (v === true ? '1' : v === false ? '' : v === undefined ? null : v);

export class Securite {
  constructor(db, politique, extension, capacites) { this.db = db; this.pol = politique; this.extension = extension; this.capacites = capacites || []; }

  requeter(r) {
    const action = String(r.action ?? '').toUpperCase();
    if (!ACTIONS.includes(action)) throw refus();
    const table = this.pol.nomReel(String(r.table ?? ''));
    if (table === null) throw refus();
    const niveau = this.pol.niveauTable(table);
    if (niveau === P.SYSTEME_PROTEGE) throw refus();
    const sienne = P.appartientA(table, this.extension);
    if (niveau === P.EXTENSION && !sienne) throw refus();
    if (action === 'SUPPRIMER' && niveau !== P.EXTENSION) throw refus();
    const ecriture = ['INSERT', 'UPDATE', 'SUPPRIMER'].includes(action);
    if (ecriture && niveau === P.SENSIBLE) throw refus();
    if (!this.capaciteSuffisante(niveau, ecriture, table)) throw refus();
    const existantes = this.pol.colonnesExistantes(table);
    if (!existantes.length) throw refus();
    const demandees = r.colonnes ?? ['*'];
    if (!Array.isArray(demandees)) throw refus();
    if (demandees.length > 60) throw refus();
    const colonnes = this.resoudreColonnes(demandees, existantes);
    const reelle = (col) => existantes.find(c => c.toLowerCase() === String(col).toLowerCase()) ?? null;

    const conditions = () => {
      const ou = r.ou ?? {};
      if (!objet(ou)) throw refus();
      const entrees = Object.entries(ou);
      if (entrees.length > 20) throw refus();
      const clauses = [], params = {};
      entrees.forEach(([col, val], i) => {
        const reel = reelle(col);
        if (reel === null) throw refus();
        if (P.niveauColonne(reel) === P.REFUSE) throw refus();
        if (!scalaire(val) && val !== null) throw refus();
        clauses.push(`"${reel}" = :p${i}`); params['p' + i] = lier(val);
      });
      return [clauses.length ? ' WHERE ' + clauses.join(' AND ') : '', params];
    };
    const ecrivable = (col, val, long) => {
      const reel = reelle(col);
      if (reel === null) throw refus();
      const n = P.niveauColonne(reel);
      if (!(sienne && n !== P.REFUSE) && n !== P.AUTORISE) throw refus();
      if (!scalaire(val) && val !== null && val !== undefined) throw refus();
      if (long && typeof val === 'string' && new TextEncoder().encode(val).length > 65535) throw refus();
      return reel;
    };
    const affectees = (sql, params) => { const avant = this.db.modifications(); this.db.execute(sql, params); return this.db.modifications() - avant; };

    if (action === 'SELECT') {
      const [where, params] = conditions();
      let ordre = '';
      if (objet(r.tri) && Object.keys(r.tri).length) {
        const morceaux = Object.entries(r.tri).map(([col, sens]) => { const reel = reelle(col); if (reel === null) throw refus(); return `"${reel}" ${String(sens).toUpperCase() === 'DESC' ? 'DESC' : 'ASC'}`; });
        ordre = ' ORDER BY ' + morceaux.join(', ');
      }
      const limite = Math.max(1, Math.min(entier(r.limite ?? 100), 1000));
      const depuis = Math.max(0, Math.min(entier(r.depuis ?? 0), 100000));
      let lignes = this.db.fetchAll(`SELECT ${colonnes.map(c => `"${c}"`).join(', ')} FROM "${table}"${where}${ordre} LIMIT ${limite} OFFSET ${depuis}`, params);
      if (!sienne) lignes = lignes.map(P.filtrerLigne);
      return { lignes, nombre: lignes.length };
    }
    if (action === 'COUNT') {
      const [where, params] = conditions();
      return { nombre: entier(this.db.valeur(`SELECT COUNT(*) FROM "${table}"${where}`, params)) };
    }
    if (action === 'AGREGER') {
      // Statistiques : agrégats calculés par la base, groupés au plus par deux colonnes
      // (éventuellement tronquées en période : dates ISO en texte). Requete::agreger.
      const [where, params] = conditions();
      const resoudre = (col, groupe) => {
        if (typeof col !== 'string') throw refus();
        const c = reelle(col);
        if (c === null) throw refus();
        const niv = P.niveauColonne(c);
        if (niv === P.REFUSE) throw refus();
        if (!sienne && niv !== P.AUTORISE) throw refus();
        void groupe;
        return c;
      };
      const groupes = Array.isArray(r.grouper) ? r.grouper : objet(r.grouper) ? Object.values(r.grouper) : (r.grouper == null ? [] : [r.grouper]);
      if (groupes.length > 2) throw refus();
      const periodes = objet(r.periodes) ? r.periodes : {};
      const selG = [], exprG = [];
      groupes.forEach((g, i) => {
        const c = resoudre(g, true);
        const p = String(periodes[g] ?? '');
        const long = { jour: 10, mois: 7, annee: 4 }[p] ?? null;
        if (p !== '' && long === null) throw refus();
        const e = long ? `SUBSTR("${c}", 1, ${long})` : `"${c}"`;
        exprG.push(e); selG.push(`${e} AS "g${i}"`);
      });
      const mesures = Array.isArray(r.mesures) ? r.mesures : objet(r.mesures) ? Object.values(r.mesures) : [];
      if (!mesures.length || mesures.length > 6) throw refus();
      const selM = [];
      mesures.forEach((m, i) => {
        const f = String((m || {}).fonction ?? '').toUpperCase();
        if (!FONCTIONS_AGREGAT.includes(f)) throw refus();
        if (f === 'NOMBRE' && (m.colonne === undefined || m.colonne === null || m.colonne === '' || m.colonne === '0')) { selM.push(`COUNT(*) AS "m${i}"`); return; }
        const c = `"${resoudre(m.colonne ?? null, f === 'DISTINCTS')}"`;
        selM.push({ NOMBRE: `COUNT(${c})`, SOMME: `SUM(${c})`, MOYENNE: `AVG(${c})`, MIN: `MIN(${c})`, MAX: `MAX(${c})`, DISTINCTS: `COUNT(DISTINCT ${c})` }[f] + ` AS "m${i}"`);
        if (f === 'MOYENNE') { selM.push(`SUM(${c}) AS "s${i}"`); selM.push(`COUNT(${c}) AS "c${i}"`); }
      });
      const lignes = this.db.fetchAll(`SELECT ${[...selG, ...selM].join(', ')} FROM "${table}"${where}${exprG.length ? ' GROUP BY ' + exprG.join(', ') : ''} LIMIT ${GROUPES_MAX + 1}`, params);
      const tronque = lignes.length > GROUPES_MAX;
      if (tronque) lignes.pop();
      return { lignes, nombre: lignes.length, tronque };
    }
    const valeurs = r.valeurs ?? {};
    if (action === 'INSERT') {
      if (!objet(valeurs) || !Object.keys(valeurs).length) throw refus();
      const cols = new Map(), params = {};
      Object.entries(valeurs).forEach(([col, val], i) => { cols.set(ecrivable(col, val, true), ':v' + i); params['v' + i] = lier(val); });
      this.db.execute(`INSERT INTO "${table}" (${[...cols.keys()].map(c => `"${c}"`).join(', ')}) VALUES (${[...cols.values()].join(', ')})`, params);
      return { id: entier(this.db.lastId()), affectees: 1 };
    }
    if (action === 'SUPPRIMER') {
      const [where, params] = conditions();
      if (where === '') throw refus();
      return { affectees: affectees(`DELETE FROM "${table}"${where}`, params) };
    }
    // UPDATE
    if (!objet(valeurs) || !Object.keys(valeurs).length) throw refus();
    const [where, params] = conditions();
    if (where === '') throw refus();
    const sets = Object.entries(valeurs).map(([col, val], i) => { const reel = ecrivable(col, val, false); params['s' + i] = lier(val); return `"${reel}" = :s${i}`; });
    return { affectees: affectees(`UPDATE "${table}" SET ${sets.join(', ')}${where}`, params) };
  }

  capaciteSuffisante(niveau, ecriture, table) {
    if (niveau === P.EXTENSION) return this.capacites.includes('donnees.table_privee');
    const verbe = 'donnees.' + (ecriture ? 'ecrire' : 'lire') + ':';
    return this.capacites.includes(verbe + table.toLowerCase()) || this.capacites.includes(verbe + '*');
  }
  resoudreColonnes(demandees, existantes) {
    if (demandees.length === 1 && demandees[0] === '*') {
      const out = existantes.filter(c => P.niveauColonne(c) !== P.REFUSE);
      if (!out.length) throw refus();
      return out;
    }
    return demandees.map(d => {
      if (typeof d !== 'string') throw refus();
      const reel = existantes.find(c => c.toLowerCase() === d.toLowerCase());
      if (reel === undefined || P.niveauColonne(reel) === P.REFUSE) throw refus();
      return reel;
    });
  }

  creerTable(nom, colonnes) {
    if (!this.capacites.includes('donnees.table_privee')) throw refus();
    if (!NOM.test(nom)) throw refus();
    const complet = P.prefixeExtension(this.extension) + nom;
    if (this.pol.nomReel(complet) !== null) return { table: complet, creee: false };
    const defs = ['"id" INTEGER PRIMARY KEY AUTOINCREMENT'];
    for (const [col, type] of Object.entries(colonnes)) {
      if (!NOM.test(col)) throw refus();
      if (col === 'id') continue;
      if (P.niveauColonne(col) === P.REFUSE) throw refus();
      const t = TYPES_SQL[String(type).toLowerCase()];
      if (!t) throw refus();
      defs.push(`"${col}" ${t}`);
    }
    if (defs.length > 40) throw refus();
    this.db.script(`CREATE TABLE "${complet}" (${defs.join(', ')})`);
    this.pol.oublier();
    return { table: complet, creee: true };
  }
  completerTable(nom, colonnes) {
    if (!this.capacites.includes('donnees.table_privee')) return [];
    const reel = this.pol.nomReel(P.prefixeExtension(this.extension) + nom);
    if (reel === null) return [];
    const existantes = this.pol.colonnesExistantes(reel).map(c => c.toLowerCase());
    const ajoutees = [];
    for (const [cle, type] of Object.entries(colonnes)) {
      if (existantes.includes(cle.toLowerCase()) || !NOM.test(cle) || P.niveauColonne(cle) === P.REFUSE) continue;
      const t = TYPES_SQL[String(type).toLowerCase()];
      if (!t) continue;
      try { this.db.script(`ALTER TABLE "${reel}" ADD COLUMN "${cle}" ${t}`); ajoutees.push(cle); } catch (_) { /* colonne refusée : on continue */ }
    }
    if (ajoutees.length) this.pol.oublier();
    return ajoutees;
  }
  mesTables() {
    const prefixe = P.prefixeExtension(this.extension);
    return this.pol.tablesExistantes().filter(t => t.toLowerCase().startsWith(prefixe));
  }
}

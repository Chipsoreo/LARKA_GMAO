// Porte api/extensions/securite/PolitiqueDonnees.php : ce qu'un module a le
// droit de voir dans la base. Refus par défaut ; les tables et colonnes
// sensibles sont interdites, masquées ou caviardées.
export const SYSTEME_PROTEGE = 'SYSTEME_PROTEGE', SENSIBLE = 'SENSIBLE', NORMAL = 'NORMAL', EXTENSION = 'EXTENSION';
export const AUTORISE = 'AUTORISE', MASQUE = 'MASQUE', CAVIARDE = 'CAVIARDE', REFUSE = 'REFUSE';

const TABLES_INTERDITES = ['utilisateurs', 'configuration', 'pushsubscriptions', 'historiquesuppression', 'sa_tenants', 'sa_admins', 'sa_sessions', 'sessions', 'migrations'];
const TABLES_SENSIBLES = ['demandesintervention', 'gestionmateriel', 'archivesdossier', 'archivesboite', 'archivesbordereau', 'documents', 'factures', 'factureinterventions', 'declarationsinventaire', 'notesinfo'];
const MOTIFS_COLONNES = [
  [REFUSE, [/(mot_?de_?passe|password|passwd|motdepasse)/i, /(secret|api_?key|apikey|private_?key|encryption_?key)/i, /(token|jeton)/i, /(hash|salt)/i, /(vapid|oauth|client_?secret)/i]],
  [CAVIARDE, [/(iban|bic|rib)/i, /(numero_?securite|nir|siret_?prive)/i]],
  [MASQUE, [/(email|courriel|mail)$/i, /(telephone|tel|mobile|portable)$/i, /(adresse_?perso|adressepersonnelle)/i, /(nomprenom|nom_?prenom)/i]],
];
const lng = (s) => [...String(s)].length;
const debut = (s, n) => [...String(s)].slice(0, n).join('');

export class Politique {
  constructor(db) { this.db = db; this.tables = null; this.cols = new Map(); }
  oublier() { this.tables = null; this.cols.clear(); }
  tablesExistantes() {
    if (!this.tables) this.tables = this.db.fetchAll("SELECT name FROM sqlite_master WHERE type='table'").map(l => String(l.name)).sort();
    return this.tables;
  }
  nomReel(demande) {
    const d = String(demande).toLowerCase();
    return this.tablesExistantes().find(t => t.toLowerCase() === d) ?? null;
  }
  colonnesExistantes(table) {
    if (this.cols.has(table)) return this.cols.get(table);
    const reel = this.nomReel(table);
    let out = [];
    if (reel !== null) { try { out = this.db.fetchAll(`PRAGMA table_info("${reel}")`).map(c => String(c.name)); } catch (_) { out = []; } }
    this.cols.set(table, out);
    return out;
  }
  niveauTable(table) {
    const reel = this.nomReel(table);
    if (reel === null) return SYSTEME_PROTEGE;
    const bas = reel.toLowerCase();
    if (bas.startsWith('ext_')) return EXTENSION;
    if (TABLES_INTERDITES.includes(bas)) return SYSTEME_PROTEGE;
    if (TABLES_SENSIBLES.includes(bas)) return SENSIBLE;
    if (/(user|utilisateur|auth|session|token|secret|credential|password)/i.test(bas)) return SYSTEME_PROTEGE;
    return NORMAL;
  }
  inventaire() {
    return this.tablesExistantes().map(t => {
      const colonnes = {};
      for (const c of this.colonnesExistantes(t)) { const n = niveauColonne(c); if (n !== AUTORISE) colonnes[c] = n; }
      return { table: t, niveau: this.niveauTable(t), colonnes_protegees: Object.keys(colonnes).length ? colonnes : [] };
    });
  }
}
export function niveauColonne(colonne) {
  for (const [niveau, motifs] of MOTIFS_COLONNES) for (const m of motifs) if (m.test(colonne)) return niveau;
  return AUTORISE;
}
export const prefixeExtension = (identifiant) => 'ext_' + String(identifiant).toLowerCase().replace(/[^a-z0-9]/g, '_') + '_';
export const appartientA = (table, identifiant) => String(table).toLowerCase().startsWith(prefixeExtension(identifiant));
export function espacesEnConflit(a, b) {
  if (String(a).toLowerCase() === String(b).toLowerCase()) return false;
  const pa = prefixeExtension(a), pb = prefixeExtension(b);
  return pa.startsWith(pb) || pb.startsWith(pa);
}
export function masquer(colonne, valeur) {
  if (valeur === null || valeur === undefined || valeur === '') return valeur;
  const v = String(valeur);
  if (/(email|courriel|mail)$/i.test(colonne) && v.includes('@')) {
    const i = v.indexOf('@'), local = v.slice(0, i);
    return debut(local, Math.min(3, Math.max(1, lng(local) - 1))) + '***@' + v.slice(i + 1);
  }
  if (/(telephone|tel|mobile|portable)$/i.test(colonne)) {
    const chiffres = v.replace(/\D/g, '');
    if (chiffres.length < 4) return '••';
    return '•'.repeat(Math.max(0, chiffres.length - 2)) + chiffres.slice(-2);
  }
  return debut(v, 1) + '•'.repeat(Math.max(1, Math.min(lng(v) - 1, 8)));
}
export function filtrerLigne(ligne) {
  const out = {};
  for (const [col, val] of Object.entries(ligne)) {
    const n = niveauColonne(col);
    if (n === REFUSE) continue;
    out[col] = n === CAVIARDE ? (val === null ? null : '●●●●') : n === MASQUE ? masquer(col, val) : val;
  }
  return out;
}

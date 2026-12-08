// Journal de l'app (api/Journal.php) : une ligne par appel d'API (canal « api ») et une ligne d'audit
// par écriture en base (canal « donnees »), dans la table Journal, comme sur le serveur.
// Jamais bloquant : une panne de journalisation ne fait pas échouer l'écriture métier.
import { maintenant, alea } from './noyau.js';

const SENSIBLE = ['motdepasse', 'mot_de_passe', 'password', 'passwd', 'pwd', 'secret', 'token', 'access_token', 'refresh_token', 'id_token', 'apikey',
  'api_key', 'authorization', 'auth', 'cookie', 'session', 'csrf', 'clientsecret', 'client_secret', 'privatekey', 'private_key', 'vapid', 'signature',
  'hash', 'salt', 'resettoken'].map(m => m.replace(/_/g, ''));
const ORDRE = { debug: 10, info: 20, audit: 30, warning: 40, error: 50, critique: 60 };
/** Tables jamais auditées (bruit, boucle) — et la synchronisation tient son propre registre. */
const HORS_AUDIT = ['journal', 'sessions', 'pushsubscriptions', 'synchro_modifs', 'synchro_etat'];
const COLONNES = ['DateHeure', 'Niveau', 'Canal', 'Action', 'Message', 'UtilisateurId', 'Login', 'Role', 'Ip', 'UserAgent', 'Methode', 'Route', 'CodeHttp', 'DureeMs',
  'EntiteType', 'EntiteId', 'Avant', 'Apres', 'Contexte', 'RequestId'];
const SQL = `INSERT INTO Journal (${COLONNES.join(',')}) VALUES (${COLONNES.map(() => '?').join(',')})`;

const tronquer = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
export function nettoyer(t) {
  if (t === null || t === undefined) return null;
  const sortie = Array.isArray(t) ? [] : {};
  for (const [k, v] of Object.entries(t)) {
    const cle = String(k).toLowerCase().replace(/[-_ ]/g, '');
    const cible = Array.isArray(sortie) ? sortie.length : k;
    if (SENSIBLE.some(m => cle.includes(m))) sortie[cible] = '***';
    else if (v && typeof v === 'object' && !(v instanceof Uint8Array)) sortie[cible] = nettoyer(v);
    else if (v instanceof Uint8Array) sortie[cible] = `[${v.length} octets]`;
    else if (typeof v === 'string') sortie[cible] = tronquer(v, 500);
    else sortie[cible] = v;
  }
  return sortie;
}
const encoder = (v) => (v === null || v === undefined || (typeof v === 'object' && !Object.keys(v).length) ? null : JSON.stringify(v));

export class JournalApp {
  /** @param serveur Serveur (pour la base, la session et la requête en cours) */
  constructor(serveur) { this.s = serveur; this.requete = null; this.pret = null; this.enEcriture = false; }

  /** Début d'un appel d'API : identifiant de requête, méthode, route. */
  debut(methode, route, t0 = performance.now()) { return (this.requete = { id: alea(8), methode, route, t0 }); }
  fin() { this.requete = null; }

  tablePrete() {
    if (this.pret === null) { try { this.pret = this.s.db.tableExiste('Journal'); } catch (_) { this.pret = false; } }
    return this.pret;
  }
  niveauActif(niveau) {
    let min = 'info';
    try { min = String(this.s.db.fetchOne("SELECT Valeur FROM Configuration WHERE Cle = 'journal_niveau'")?.Valeur || 'info'); } catch (_) { /* défaut */ }
    return (ORDRE[niveau] ?? 20) >= (ORDRE[min] ?? 20) || niveau === 'audit';
  }

  /** Purge selon la durée de conservation, au plus une fois par jour (Journal::purgerSiNecessaire). */
  purgerSiNecessaire() {
    const jours = this.s.joursJournal();
    if (jours <= 0) return;
    const aujourdhui = maintenant().slice(0, 10), MARQUE = 'data/logs/.derniere-purge';
    if (this.purgeLe === aujourdhui) return;
    this.purgeLe = aujourdhui;
    try { if (new TextDecoder().decode(this.s.fichiers.lire(MARQUE) || new Uint8Array()).trim() === aujourdhui) return; } catch (_) { /* pas de marque */ }
    try { this.s.fichiers.ecrire(MARQUE, new TextEncoder().encode(aujourdhui)); } catch (_) { /* marque non écrite */ }
    try {
      const avant = this.s.db.totalModifications();
      this.s.db.brut('DELETE FROM Journal WHERE DateHeure < ?', [maintenant(new Date(Date.now() - jours * 86400000))]);
      const n = this.s.db.totalModifications() - avant;
      if (n > 0) this.log('info', 'systeme', `Purge du journal : ${n} entrée(s) de plus de ${jours} jours supprimée(s).`);
    } catch (_) { /* purge best-effort */ }
  }

  log(niveau, canal, message, ctx = {}) {
    if (this.enEcriture || !this.tablePrete()) return;
    try {
      if (!this.niveauActif(niveau)) return;
      this.purgerSiNecessaire();
      this.enEcriture = true;
      const u = this.s.session?.user || null;
      const r = this.requete || {};
      const extra = { ...ctx };
      for (const k of ['login', 'role', 'utilisateurId', 'action', 'entiteType', 'entiteId', 'codeHttp', 'dureeMs', '_avant', '_apres']) delete extra[k];
      const e = [maintenant(), niveau, String(canal).slice(0, 40), String(ctx.action ?? '').slice(0, 60), tronquer(String(message), 1000),
        ctx.utilisateurId ?? (u ? Number(u.Id) : null), String(ctx.login ?? u?.Login ?? '').slice(0, 80), String(ctx.role ?? u?.Role ?? '').slice(0, 40),
        '127.0.0.1', String(typeof navigator !== 'undefined' ? navigator.userAgent || '' : '').slice(0, 250), String(r.methode ?? 'CLI').slice(0, 10),
        String(r.route ?? '').slice(0, 60), ctx.codeHttp ?? null, ctx.dureeMs ?? null, String(ctx.entiteType ?? '').slice(0, 40), ctx.entiteId ?? null,
        encoder(nettoyer(ctx._avant ?? null)), encoder(nettoyer(ctx._apres ?? null)), encoder(nettoyer(Object.keys(extra).length ? extra : null)), r.id ?? alea(8)];
      // Écriture « brute » : n'altère ni le dernier identifiant inséré, ni l'audit.
      this.s.db.brut(SQL, e);
    } catch (_) { /* jamais bloquant */ } finally { this.enEcriture = false; }
  }

  /** Audit d'une écriture SQL (Database::auditerEcriture). */
  auditer(sql, params, idInsere) {
    if (this.enEcriture) return;
    const m = /^\s*(INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(sql);
    if (!m) return;
    const table = m[2];
    if (HORS_AUDIT.includes(table.toLowerCase())) return;
    const op = /^INSERT/i.test(m[1]) ? 'CREATE' : /^UPDATE/i.test(m[1]) ? 'UPDATE' : 'DELETE';
    let id = 0;
    if (op === 'CREATE') id = idInsere || 0;
    else {
      const w = /\bWHERE\b[\s\S]*?\bId\s*=\s*(:\w+|\?)/i.exec(sql);
      if (w) {
        let v;
        if (w[1] === '?') v = Array.isArray(params) ? params[(sql.slice(0, w.index + w[0].length).match(/\?/g) || []).length - 1] : undefined;
        else if (params && !Array.isArray(params)) v = params[w[1].slice(1)] ?? params[w[1]];
        if (v !== undefined && v !== null && v !== '' && !isNaN(Number(v))) id = Math.trunc(Number(v));
      }
    }
    this.log('audit', 'donnees', op + ' ' + table + (id ? '#' + id : ''), { action: op, entiteType: table, entiteId: id, champs: params ?? [] });
  }

  /** Ligne d'accès en fin d'appel d'API. */
  acces(action, code) {
    const duree = this.requete ? Math.round(performance.now() - this.requete.t0) : null;
    const lente = duree !== null && duree > 2000;
    this.log(code >= 500 ? 'error' : code >= 400 || lente ? 'warning' : 'info', 'api', action, { action, codeHttp: code, dureeMs: duree, lente: lente || null });
  }
}
export { ORDRE };

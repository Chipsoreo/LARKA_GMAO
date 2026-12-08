// Larka mobile — journal (api/routes/journal.php) : consultation, statistiques, détail d'une requête,
// export CSV, purge, et réception des pages vues, interactions (si activées) et erreurs du navigateur.
import { ErreurApi, ReponseBrute, NON_TRAITE, maintenant } from '../noyau.js';
import { ORDRE } from '../journal.js';
import { ficheCode, catalogueCodes } from '../codes-erreur.js';

const GERANTS = ['Admin', 'Gestionnaire'];
/** date('Y-m-d H:i:s', strtotime("-N days")) */
const ilYa = (jours) => maintenant(new Date(Date.now() - jours * 86400000));
const vrai = (v) => !(v === undefined || v === null || v === '' || v === '0' || v === 0 || v === false);
const entierPhp = (v) => { const n = parseInt(String(v ?? '').trim(), 10); return Number.isFinite(n) ? n : 0; };
const nettoyerNom = (v, motif, n) => String(v ?? '').replace(motif, '').slice(0, n);
/** fputcsv($f, $ligne, ';') */
const csv = (ligne) => ligne.map(v => {
  const t = v === null || v === undefined ? '' : String(v);
  return /[;"\\\n\r\t ]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}).join(';') + '\n';

export default function journal(s) {
  const db = s.db, J = s.journal;
  const gerant = () => { const u = s.requireAuth(); s.requireRole(u, GERANTS); return u; };

  s.route('journal', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    gerant();
    const where = [], p = {};
    for (const [param, col] of Object.entries({ niveau: 'Niveau', canal: 'Canal', login: 'Login', entiteType: 'EntiteType', requestId: 'RequestId', methode: 'Methode', route: 'Route' })) {
      const v = String(c.q[param] ?? '').trim();
      if (v !== '') { where.push(`${col} = :${param}`); p[param] = v; }
    }
    if (vrai(c.q.entiteId)) { where.push('EntiteId = :entiteId'); p.entiteId = entierPhp(c.q.entiteId); }
    if (vrai(c.q.codeMin)) { where.push('CodeHttp >= :codeMin'); p.codeMin = entierPhp(c.q.codeMin); }
    if (vrai(c.q.lentesMs)) { where.push('DureeMs >= :lentesMs'); p.lentesMs = entierPhp(c.q.lentesMs); }
    if (vrai(c.q.depuis)) { where.push('DateHeure >= :depuis'); p.depuis = String(c.q.depuis).slice(0, 19); }
    if (vrai(c.q.jusqua)) { where.push('DateHeure <= :jusqua'); p.jusqua = String(c.q.jusqua).slice(0, 19); }
    const q = String(c.q.q ?? '').trim();
    if (q !== '') { where.push('(LOWER(Message) LIKE :q OR LOWER(Contexte) LIKE :q OR LOWER(Avant) LIKE :q OR LOWER(Apres) LIKE :q)'); p.q = '%' + q.replace(/[A-Z]/g, x => x.toLowerCase()) + '%'; }
    if (vrai(c.q.niveauMin)) {
      const seuil = ORDRE[String(c.q.niveauMin).toLowerCase()] ?? 0;
      const gardes = Object.keys(ORDRE).filter(k => ORDRE[k] >= seuil);
      if (gardes.length) { where.push(`Niveau IN (${gardes.map((_, i) => ':nv' + i).join(',')})`); gardes.forEach((n, i) => { p['nv' + i] = n; }); }
    }
    const sqlWhere = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const limit = Math.min(500, Math.max(1, c.q.limit !== undefined ? entierPhp(c.q.limit) : 100));
    const offset = Math.max(0, entierPhp(c.q.offset ?? 0));
    try {
      const total = Number(db.valeur(`SELECT COUNT(*) AS n FROM Journal ${sqlWhere}`, p));
      return { items: db.fetchAll(`SELECT * FROM Journal ${sqlWhere} ORDER BY Id DESC LIMIT ${limit} OFFSET ${offset}`, p), total, limit, offset };
    } catch (_) { return { items: [], total: 0, limit, offset }; }
  });

  // Catalogue des codes d'erreur (explication et marche à suivre) : tout utilisateur connecté.
  s.route('journal_codes', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireAuth();
    const code = String(c.q.code ?? '').trim().toUpperCase();
    if (code !== '') {
      const f = ficheCode(code);
      if (!f) throw new ErreurApi(`Code « ${code} » inconnu.`, 404);
      return f;
    }
    return catalogueCodes();
  });

  s.route('journal_stats', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    gerant();
    const d = ilYa(Math.max(1, entierPhp(c.q.jours ?? 7)));
    try {
      return {
        parNiveau: db.fetchAll('SELECT Niveau, COUNT(*) AS Total FROM Journal WHERE DateHeure >= :d GROUP BY Niveau ORDER BY Total DESC', { d }),
        parCanal: db.fetchAll('SELECT Canal, COUNT(*) AS Total FROM Journal WHERE DateHeure >= :d GROUP BY Canal ORDER BY Total DESC', { d }),
        parJour: db.fetchAll('SELECT SUBSTR(DateHeure,1,10) AS Jour, COUNT(*) AS Total FROM Journal WHERE DateHeure >= :d GROUP BY SUBSTR(DateHeure,1,10) ORDER BY Jour', { d }),
        topErreurs: db.fetchAll("SELECT Message, COUNT(*) AS Total FROM Journal WHERE DateHeure >= :d AND Niveau IN ('error','critique') GROUP BY Message ORDER BY Total DESC LIMIT 10", { d }),
        lentes: db.fetchAll('SELECT Route, COUNT(*) AS Total, MAX(DureeMs) AS PireMs FROM Journal WHERE DateHeure >= :d AND DureeMs >= 2000 GROUP BY Route ORDER BY PireMs DESC LIMIT 10', { d }),
        actifs: db.fetchAll("SELECT Login, COUNT(*) AS Total FROM Journal WHERE DateHeure >= :d AND Login != '' GROUP BY Login ORDER BY Total DESC LIMIT 10", { d }),
      };
    } catch (_) { return { parNiveau: [], parCanal: [], parJour: [], topErreurs: [], lentes: [], actifs: [] }; }
  });

  s.route('journal_detail', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    gerant();
    const rid = String(c.q.requestId ?? '').trim();
    if (rid === '') throw new ErreurApi('requestId requis.', 400);
    try { return db.fetchAll('SELECT * FROM Journal WHERE RequestId = :r ORDER BY Id', { r: rid }); } catch (_) { return []; }
  });

  s.route('journal_export', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireRole(user, ['Admin']);
    const depuis = String(c.q.depuis ?? ilYa(7).slice(0, 10)).slice(0, 19);
    let lignes = [];
    try {
      lignes = db.fetchAll('SELECT DateHeure,Niveau,Canal,Action,Message,Login,Role,Ip,Methode,Route,CodeHttp,DureeMs,EntiteType,EntiteId,RequestId FROM Journal WHERE DateHeure >= :d ORDER BY Id DESC LIMIT 50000', { d: depuis });
    } catch (_) { lignes = []; }
    J.log('info', 'journal', 'Export CSV du journal', { action: 'EXPORT', lignes: lignes.length });
    let t = '﻿';
    if (lignes.length) t += csv(Object.keys(lignes[0]));
    for (const l of lignes) t += csv(Object.values(l));
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    return new ReponseBrute(new TextEncoder().encode(t), { 'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="journal-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.csv"` });
  });

  s.route('journal_purge', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    s.requireRole(user, ['Admin']);
    const b = c.body() || {};
    const jours = Math.max(0, b.jours === undefined || b.jours === null ? 30 : entierPhp(b.jours));
    if (jours < 30) throw new ErreurApi('Rétention minimale : les entrées de moins de 30 jours ne peuvent pas être purgées.', 400);
    const limite = ilYa(jours);
    const n = Number(db.valeur('SELECT COUNT(*) AS n FROM Journal WHERE DateHeure < :l', { l: limite }) ?? 0);
    db.brut('DELETE FROM Journal WHERE DateHeure < :l', { l: limite });
    J.log('warning', 'journal', `Purge manuelle du journal : ${n} entrée(s) supprimée(s)`, { action: 'PURGE', jours, supprimees: n });
    return { supprimees: n };
  });

  s.route('log_page', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(), b = c.body() || {};
    const page = nettoyerNom(b.page, /[^a-zA-Z0-9_-]/g, 40);
    if (page === '') return { recu: false };
    J.log('info', 'navigation', 'Page consultée : ' + page, { action: 'PAGE', page, precedente: nettoyerNom(b.precedente, /[^a-zA-Z0-9_-]/g, 40), login: user.Login ?? '', role: user.Role ?? '' });
    return { recu: true };
  });

  s.route('log_interactions', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    if (String(db.fetchOne("SELECT Valeur FROM Configuration WHERE Cle = 'journal_interactions'")?.Valeur ?? '') !== '1') return { actif: false };
    const b = c.body() || {};
    const evs = Array.isArray(b.evenements) ? b.evenements : b.evenements && typeof b.evenements === 'object' ? Object.values(b.evenements) : [];
    let n = 0;
    for (const e of evs.slice(0, 200)) {
      if (!e || typeof e !== 'object') continue;
      const type = String(e.type ?? '').slice(0, 20), quoi = String(e.quoi ?? '').trim().slice(0, 160);
      if (type === '' || quoi === '') continue;
      const libelle = { clic: 'Clic sur ' + quoi, saisie: 'Saisie dans ' + quoi, frappe: 'Frappe dans ' + quoi, soumission: 'Soumission ' + quoi, onglet: 'Onglet ' + quoi,
        inactivite: 'Inactivité — ' + quoi, action: quoi }[type] ?? `${type} : ${quoi}`;
      J.log('info', 'interaction', libelle, { action: type.toUpperCase(), page: nettoyerNom(e.page, /[^a-zA-Z0-9_\-#]/g, 40),
        valeur: 'valeur' in e ? String(e.valeur ?? '').slice(0, 200) : null, chemin: String(e.chemin ?? '').slice(0, 140), heure: String(e.t ?? '').slice(0, 12),
        login: user.Login ?? '', role: user.Role ?? '' });
      n++;
    }
    return { actif: true, recus: n };
  });

  s.route('log_client', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(), b = c.body() || {};
    const niveau = ['warning', 'error', 'critique'].includes(b.niveau) ? b.niveau : 'error';
    const msg = String(b.message ?? 'Erreur JavaScript').trim().slice(0, 500);
    J.log(niveau, 'client', msg, { action: 'JS', source: String(b.source ?? '').slice(0, 250), ligne: entierPhp(b.ligne), colonne: entierPhp(b.colonne),
      pile: String(b.pile ?? '').slice(0, 2000), page: String(b.page ?? '').slice(0, 250), navigateur: String(b.navigateur ?? '').slice(0, 250), login: user.Login ?? '', role: user.Role ?? '' });
    return { recu: true };
  });
}

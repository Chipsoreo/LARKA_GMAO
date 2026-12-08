// Cases complémentaires des fiches (biens, équipements, interventions, stock) :
// Database.php « CASES COMPLÉMENTAIRES DES FICHES » — définitions, historique des cases
// retirées, ressemblances (doublons probables), valeurs fusionnées dans la fiche.
import { maintenant } from './noyau.js';

export const TYPES_CASES = ['texte', 'texte_long', 'date', 'nombre'];
export const CIBLES = { biens: 'Biens', equipements: 'Equipements', interventions: 'Interventions', stock: 'Stock' };
const LIBELLES = { biens: 'biens', equipements: 'équipements', interventions: 'interventions', stock: 'articles du stock' };
const CLE = /^[a-z0-9_]{1,60}$/;
const SEUIL = 0.75;
const MOTS_VIDES = ['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'a', 'au', 'aux', 'en', 'et', 'un', 'une'];
const coupe = (s, n) => [...String(s)].slice(0, n).join('');

// Translittération ASCII (iconv //TRANSLIT)
const ascii = (t) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/œ/g, 'oe').replace(/Œ/g, 'OE').replace(/æ/g, 'ae').replace(/Æ/g, 'AE').replace(/[^\x00-\x7f]/g, '');
export function cleDeLibelle(libelle) {
  const t = ascii(libelle).replace(/[^A-Za-z0-9]+/g, '_').toLowerCase().replace(/^_+|_+$/g, '');
  return (t !== '' ? t : 'case').slice(0, 60);
}
export function motsLibelle(libelle) {
  return ascii(libelle).replace(/[^A-Za-z0-9]+/g, ' ').toLowerCase().split(' ').filter((m) => m !== '' && !MOTS_VIDES.includes(m)).join(' ');
}
function levenshtein(a, b) {
  const m = a.length, n = b.length; let p = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
  return p[n];
}
/** Database::similariteLibelles */
export function similarite(a, b) {
  a = motsLibelle(a).replace(/ /g, ''); b = motsLibelle(b).replace(/ /g, '');
  if (a === '' || b === '') return 0;
  if (a === b) return 1;
  a = a.slice(0, 120); b = b.slice(0, 120);
  const lev = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  const paires = (s) => { const p = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); p.set(k, (p.get(k) || 0) + 1); } return p; };
  const pa = paires(a), pb = paires(b);
  let communes = 0; for (const [k, n] of pa) communes += Math.min(n, pb.get(k) || 0);
  const total = [...pa.values()].reduce((x, y) => x + y, 0) + [...pb.values()].reduce((x, y) => x + y, 0);
  const dice = total ? 2 * communes / total : 0;
  return Math.round(Math.max(lev, dice) * 1000) / 1000;
}

export function champsPerso(s) {
  const db = s.db;
  const lireJson = (cle) => { try { const j = JSON.parse(s.getConfig(cle)); return Array.isArray(j) ? j : []; } catch (_) { return []; } };
  const normal = (d) => ({ cle: d.cle, libelle: coupe(String(d.libelle ?? d.cle).trim(), 80), type: TYPES_CASES.includes(d.type) ? d.type : 'texte' });

  function definitions(cible) {
    if (!CIBLES[cible]) return [];
    return lireJson('champs_perso_' + cible).filter((d) => d && typeof d === 'object' && CLE.test(String(d.cle ?? ''))).map((d) => {
      const e = normal(d);
      for (const k of ['creee_le', 'creee_par']) if (typeof d[k] === 'string') e[k] = coupe(d[k], 60);
      return e;
    });
  }
  function compter(cible, cle) {
    if (!CLE.test(cle) || !CIBLES[cible]) return 0;
    return Number(db.valeur(`SELECT COUNT(*) FROM ${CIBLES[cible]} WHERE ChampsPerso LIKE :motif`, { motif: '%"' + cle + '":%' })) || 0;
  }
  function historique(cible, avecCompte = false) {
    if (!CIBLES[cible]) return [];
    return lireJson('champs_perso_' + cible + '_historique').filter((d) => d && typeof d === 'object' && CLE.test(String(d.cle ?? ''))).map((d) => {
      const e = normal(d);
      for (const k of ['creee_le', 'creee_par', 'supprimee_le', 'supprimee_par']) e[k] = typeof d[k] === 'string' ? coupe(d[k], 60) : null;
      if (avecCompte) e.nb_fiches = compter(cible, e.cle);
      return e;
    });
  }
  function ressemblances(cible, defs) {
    const avant = definitions(cible), clesAvant = avant.map((e) => e.cle);
    const hist = historique(cible), clesHist = hist.map((e) => e.cle);
    const nouvelles = [];
    for (const d of defs) {
      if (!d || typeof d !== 'object') continue;
      const lib = String(d.libelle ?? '').trim();
      if (lib === '') continue;
      const cle = String(d.cle ?? '');
      if (cle !== '' && (clesAvant.includes(cle) || clesHist.includes(cle))) continue;
      nouvelles.push(lib);
    }
    const gardees = defs.filter((d) => d && typeof d === 'object' && clesAvant.includes(String(d.cle ?? ''))).map((d) => String(d.cle));
    const out = [];
    nouvelles.forEach((lib, i) => {
      const cands = [];
      for (const e of avant) cands.push({ ...e, statut: gardees.includes(e.cle) ? 'existante' : 'retiree_maintenant' });
      for (const e of hist) cands.push({ ...e, statut: 'supprimee' });
      nouvelles.forEach((autre, j) => { if (j < i) cands.push({ cle: '', libelle: autre, type: '', statut: 'nouvelle' }); });
      for (const c of cands) {
        const sim = similarite(lib, String(c.libelle));
        if (sim < SEUIL) continue;
        const r = { libelle: lib, ressemble_a: c.libelle, cle: c.cle, statut: c.statut, similarite: sim };
        if (c.statut === 'supprimee') { r.supprimee_le = c.supprimee_le ?? null; r.nb_fiches = compter(cible, String(c.cle)); }
        out.push(r);
      }
    });
    return out;
  }
  function enregistrer(cible, defs, login = '') {
    const avant = new Map(definitions(cible).map((e) => [e.cle, e]));
    const hist = new Map(historique(cible).map((e) => [e.cle, e]));
    const date = maintenant();
    const out = [], vues = new Set();
    for (const d of defs) {
      if (!d || typeof d !== 'object') continue;
      const lib = coupe(String(d.libelle ?? '').replace(/\s+/gu, ' ').trim(), 80);
      if (lib === '') continue;
      let cle = String(d.cle ?? '');
      if (!CLE.test(cle)) cle = cleDeLibelle(lib);
      const base = cle; let n = 2;
      while (vues.has(cle)) cle = base.slice(0, 56) + '_' + n++;
      vues.add(cle);
      const e = { cle, libelle: lib, type: TYPES_CASES.includes(d.type) ? d.type : 'texte' };
      const orig = avant.get(cle) ?? hist.get(cle) ?? null;
      const cl = orig?.creee_le ?? (orig ? null : date), cp = orig?.creee_par ?? (orig ? null : (login !== '' ? login : null));
      if (cl !== null && cl !== undefined) e.creee_le = cl;
      if (cp !== null && cp !== undefined) e.creee_par = cp;
      out.push(e);
      if (out.length >= 100) break;
    }
    const restaurees = [], retirees = [], creees = [];
    for (const cle of vues) {
      if (hist.has(cle)) { restaurees.push(hist.get(cle).libelle); hist.delete(cle); }
      else if (!avant.has(cle)) creees.push(cle);
    }
    for (const [cle, e] of avant) {
      if (vues.has(cle)) continue;
      hist.set(cle, { ...e, supprimee_le: date, supprimee_par: login !== '' ? login : null });
      retirees.push(e.libelle);
    }
    s.setConfig('champs_perso_' + cible, JSON.stringify(out));
    const garder = ['cle', 'libelle', 'type', 'creee_le', 'creee_par', 'supprimee_le', 'supprimee_par'];
    s.setConfig('champs_perso_' + cible + '_historique', JSON.stringify([...hist.values()].map((e) => Object.fromEntries(garder.filter((k) => k in e).map((k) => [k, e[k]])))));
    if ((creees.length || retirees.length || restaurees.length) && s.journal && s.journal.log) {
      const parts = [];
      const libCreees = creees.map((c) => (out.find((e) => e.cle === c) || {}).libelle ?? c);
      if (libCreees.length) parts.push('ajoutée(s) : « ' + libCreees.join(' », « ') + ' »');
      if (retirees.length) parts.push('retirée(s) : « ' + retirees.join(' », « ') + ' » (valeurs conservées)');
      if (restaurees.length) parts.push('restaurée(s) : « ' + restaurees.join(' », « ') + ' »');
      try { s.journal.log('info', 'inventaire', `Cases des fiches ${LIBELLES[cible]} ${parts.join(' ; ')}${login !== '' ? ' — par ' + login : ''}`, { cible }); } catch (_) { /* jamais bloquant */ }
    }
    return out;
  }
  function ajouter(cible, nouvelles, login = '') {
    const defs = definitions(cible), cles = defs.map((d) => d.cle);
    for (const d of nouvelles) {
      if (!d || typeof d !== 'object') continue;
      const cle = String(d.cle ?? '');
      if (cle !== '' && cles.includes(cle)) continue;
      defs.push(d); cles.push(cle);
    }
    return enregistrer(cible, defs, login);
  }
  /** Valeurs fusionnées avec celles déjà enregistrées (une valeur vide efface la case). */
  function valeurs(cible, id, vals) {
    const table = CIBLES[cible];
    if (!table || !vals || typeof vals !== 'object') return;
    const l = db.fetchOne(`SELECT ChampsPerso FROM ${table} WHERE Id = :id`, { id });
    if (!l) return;
    let cur; try { cur = JSON.parse(String(l.ChampsPerso ?? '')); } catch (_) { cur = {}; }
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) cur = {};
    for (const [k, brut] of Object.entries(vals)) {
      if (!CLE.test(k)) continue;
      const v = (brut === null || typeof brut === 'object' || brut === undefined) ? '' : String(brut === true ? 1 : brut === false ? '' : brut).trim();
      if (v === '') delete cur[k]; else cur[k] = coupe(v, 2000);
    }
    db.execute(`UPDATE ${table} SET ChampsPerso = :v WHERE Id = :id`, { v: Object.keys(cur).length ? JSON.stringify(cur) : null, id });
  }
  return { definitions, historique, ressemblances, enregistrer, ajouter, valeurs, compter };
}

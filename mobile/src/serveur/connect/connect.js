// Porte api/connect/Connect.php et les fonctions utilitaires de Pilote.php
// (ConnectPiloteBase::nombre, hoteValide, suivreChemin…), partagées par tout Connect.
import { maintenant } from '../noyau.js';

export const LOGIN_TECHNIQUE = 'larka.connect';
const z = (n) => String(n).padStart(2, '0');

// ── Dates : heure locale, comme date() et strtotime() côté PHP ──────────────
/** strtotime() pour « AAAA-MM-JJ[ HH:MM[:SS]] » ; null si illisible. Secondes. */
export function ts(s) {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(s ?? ''));
  if (!m) return null;
  return Math.floor(new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime() / 1000);
}
/** strtotime() d'un horodatage venu d'un équipement : ISO 8601 (« T », fraction, « Z » ou
 *  décalage), « AAAA-MM-JJ HH:MM:SS » (heure locale), sinon les formats lus par Date.parse
 *  (RFC 2822…). Secondes, ou null si illisible. */
export function tempsTexte(s) {
  s = String(s ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)?$/.exec(s);
  if (m) {
    const [a, mo, j, h, mi, se] = [+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)];
    if (!m[8]) return Math.floor(new Date(a, mo, j, h, mi, se).getTime() / 1000);
    let dec = 0;
    if (/^[+-]/.test(m[8])) { const d = m[8].replace(':', ''); dec = (d[0] === '-' ? -1 : 1) * (+d.slice(1, 3) * 60 + +(d.slice(3, 5) || 0)); }
    return Math.floor(Date.UTC(a, mo, j, h, mi, se) / 1000) - dec * 60;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}
/** date('Y-m-d H:i:s', t) */
export const dateHeure = (t) => maintenant(new Date(t * 1000));
/** date('Y-m-d', t) */
export const jour = (t) => dateHeure(t).slice(0, 10);
export const maintenantTs = () => Math.floor(Date.now() / 1000);
export { maintenant };

// ── Textes et nombres ────────────────────────────────────────────────────────
export const couper = (s, n) => [...String(s)].slice(0, n).join('');
/** ConnectDepot::texte */
export function texte(v, max) {
  const s = ['string', 'number', 'boolean'].includes(typeof v) ? String(v === true ? '1' : v === false ? '' : v).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '') : '';
  return couper(s, max);
}
const estNum = (t) => /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(t);
/** ConnectPiloteBase::nombre : nombre lu dans un texte « à la française » ou non. */
export function nombre(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : (Number.isNaN(v) ? NaN : v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v !== 'string') return null;
  let t = v.replace(/[   ]/g, '').trim();
  if (t === '') return null;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '');
  t = t.replace(/,/g, '.');
  return estNum(t) ? parseFloat(t) : null;
}
/** ConnectDepot::reel */
export function reel(v) { if (v === null || v === undefined || v === '') return null; const n = nombre(v); return n === null || !Number.isFinite(n) ? null : n; }
/** Connect::arrondi (round($v, 6)) */
export const arrondi = (v) => (v === null || v === undefined ? null : arrondiA(v, 6));
export function arrondiA(x, d) { if (!Number.isFinite(x)) return x; const r = Number(Math.round(Number(Math.abs(x) + 'e' + d)) + 'e-' + d); return Number.isFinite(r) ? Math.sign(x) * r : x; }
/** number_format($v, $dec, $sepDec, $sepMil) de PHP. */
export function numberFormat(v, dec = 0, sepDec = '.', sepMil = ',') {
  const r = arrondiA(Number(v), dec);
  let [e, f] = Math.abs(r).toFixed(dec).split('.');
  e = e.replace(/\B(?=(\d{3})+(?!\d))/g, sepMil);
  const neg = r < 0 && Number(Math.abs(r).toFixed(dec)) !== 0;
  return (neg ? '-' : '') + e + (dec > 0 ? sepDec + f : '');
}
/** ConnectAlarmes::nombreFr : « 1 234,5 », sans zéros inutiles ; « — » sans valeur. */
export function nombreFr(v, dec = 2) {
  if (v === null || v === undefined) return '—';
  const t = numberFormat(v, dec, ',', '\u202F');
  return t.includes(',') ? t.replace(/0+$/, '').replace(/,$/, '') : t;
}
/** ConnectPiloteBase::arrondiFloat32 */
export function arrondiFloat32(v) { if (v === 0 || !Number.isFinite(v)) return v; const c = 7 - Math.floor(Math.log10(Math.abs(v))) - 1; return arrondiA(v, Math.max(0, Math.min(12, c))); }
/** filter_var(…, FILTER_VALIDATE_BOOLEAN) */
export function booleen(v) { if (typeof v === 'boolean') return v; if (typeof v === 'number') return v === 1; return ['1', 'true', 'on', 'yes'].includes(String(v ?? '').trim().toLowerCase()); }
export const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
export const decoder = (j) => { try { const a = JSON.parse(String(j ?? '')); return a !== null && typeof a === 'object' ? a : {}; } catch (_) { return {}; } };
export const json = (a) => JSON.stringify(a);
export const vide = (v) => v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (typeof v === 'object' && Object.keys(v).length === 0);

/** filter_var(FILTER_VALIDATE_IP) */
export function estIp(h) {
  if (/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(h)) return 4;
  if (h.includes(':') && /^[0-9a-fA-F:.]+$/.test(h) && (h.match(/::/g) || []).length <= 1) return 6;
  return 0;
}
/** ConnectPiloteBase::hoteValide */
export function hoteValide(h) {
  if (h === '' || h.length > 253) return false;
  if (estIp(h)) return true;
  return /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(h);
}
/** IP privée, de liaison locale ou de bouclage (hotspot, câble direct). */
export function ipPrivee(ip) {
  if (estIp(ip) === 4) { const [a, b] = ip.split('.').map(Number); return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0 || a >= 240; }
  if (estIp(ip) === 6) return /^(::1$|f[cd]|fe[89ab])/i.test(ip);
  return false;
}

/** ConnectPiloteBase::suivreChemin : « a.b[0].c », « liste[nom=x].valeur », « *.v » */
export function suivreChemin(doc, chemin) {
  chemin = String(chemin).trim();
  if (chemin === '' || chemin === '$') return doc;
  if (chemin.startsWith('$.')) chemin = chemin.slice(2);
  const segs = [...chemin.matchAll(/\[([^\]=]+)=([^\]]*)\]|[^.[\]]+/gu)];
  let cur = doc;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg[0] === '*' && !seg[1]) {
      if (cur === null || typeof cur !== 'object') return null;
      const reste = segs.slice(i + 1).map(s => s[0]).join('.');
      const out = [];
      for (const el of Object.values(cur)) { const v = reste === '' ? el : suivreChemin(el, reste); if (v !== null && v !== undefined) out.push(v); }
      return out;
    }
    if (seg[1]) {
      if (cur === null || typeof cur !== 'object') return null;
      const trouve = Object.values(cur).find(el => el !== null && typeof el === 'object' && Object.prototype.hasOwnProperty.call(el, seg[1]) && String(el[seg[1]] === true ? '1' : el[seg[1]] === false || el[seg[1]] === null ? '' : el[seg[1]]) === seg[2]);
      if (trouve === undefined) return null;
      cur = trouve; continue;
    }
    const cle = seg[0];
    if (cur !== null && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, cle)) { cur = cur[cle]; continue; }
    return null;
  }
  return cur === undefined ? null : cur;
}
/** ConnectPiloteBase::sommeSiListe */
export function sommeSiListe(v) {
  if (!Array.isArray(v) || !v.length) return v;
  let s = 0;
  for (const x of v) { const n = ['string', 'number', 'boolean'].includes(typeof x) ? nombre(x) : null; if (n === null) return v; s += n; }
  return s;
}

// ── Chiffrement des secrets (ConfigCrypto : AES-256-GCM, « enc:v1: ») ───────
// La clé est propre à l'appareil (fichier « config.key ») : comme entre deux serveurs, des
// secrets venus d'ailleurs sont illisibles ici et doivent être ressaisis.
const PREFIXE = 'enc:v1:';
const hex = (o) => [...o].map(x => x.toString(16).padStart(2, '0')).join('');
const deHex = (h) => Uint8Array.from(h.match(/../g).map(x => parseInt(x, 16)));
const b64 = (o) => { let s = ''; for (const x of o) s += String.fromCharCode(x); return btoa(s); };
const deB64 = (t) => Uint8Array.from(atob(t), c => c.charCodeAt(0));
async function cle(fichiers) {
  let o = fichiers.lire('config.key');
  let h = o ? new TextDecoder().decode(o).trim() : '';
  if (!/^[0-9a-fA-F]{64}$/.test(h)) { h = hex(crypto.getRandomValues(new Uint8Array(32))); fichiers.ecrire('config.key', new TextEncoder().encode(h)); }
  return crypto.subtle.importKey('raw', deHex(h), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
/** Connect::chiffrer : null si aucun secret. */
export async function chiffrer(fichiers, secrets) {
  const garde = {};
  for (const [k, v] of Object.entries(secrets || {})) if (typeof v === 'string' && v !== '') garde[k] = v;
  if (!Object.keys(garde).length) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await cle(fichiers), new TextEncoder().encode(JSON.stringify(garde))));
  // WebCrypto rend chiffré‖étiquette ; ConfigCrypto range iv‖étiquette‖chiffré.
  const tag = c.subarray(c.length - 16), chiffre = c.subarray(0, c.length - 16);
  const tout = new Uint8Array(12 + 16 + chiffre.length); tout.set(iv); tout.set(tag, 12); tout.set(chiffre, 28);
  return PREFIXE + b64(tout);
}
/** Connect::dechiffrer : {} si rien, { _illisible: true } si la clé ne convient pas. */
export async function dechiffrer(fichiers, stocke) {
  if (stocke === null || stocke === undefined || stocke === '') return {};
  let clair = stocke;
  if (String(stocke).startsWith(PREFIXE)) {
    try {
      const o = deB64(String(stocke).slice(PREFIXE.length));
      if (o.length < 29) throw new Error('format');
      const iv = o.subarray(0, 12), tag = o.subarray(12, 28), chiffre = o.subarray(28);
      const c = new Uint8Array(chiffre.length + 16); c.set(chiffre); c.set(tag, chiffre.length);
      clair = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, await cle(fichiers), c));
    } catch (_) { return { _illisible: true }; }
  }
  const a = decoder(clair);
  return Array.isArray(a) ? {} : a;
}

// ── Réglages de Connect (config.json → « connect » côté serveur) ─────────────
// Dans l'app : fichier data/connect/reglages.json ; Connect est actif par défaut.
const REGLAGES = 'data/connect/reglages.json';
export const DEFAUTS = { actif: true, valeur_periodique_minutes: 15, conservation_jours: 400, ocpp: { actif: false } };
export function reglages(fichiers) {
  const o = fichiers.lire(REGLAGES);
  const lu = o ? decoder(new TextDecoder().decode(o)) : {};
  return { ...DEFAUTS, ...(Array.isArray(lu) ? {} : lu) };
}
export function reglage(fichiers, cle, defaut = null) { const r = reglages(fichiers); return Object.prototype.hasOwnProperty.call(r, cle) ? r[cle] : defaut; }
export function definirReglages(fichiers, modifs) { fichiers.ecrire(REGLAGES, new TextEncoder().encode(JSON.stringify({ ...reglages(fichiers), ...modifs }))); }

/** Connect::compteTechnique : compte des demandes automatiques, qui ne peut pas se connecter. */
export function compteTechnique(db, hacher, aujourdhui) {
  let u = db.fetchOne('SELECT Id, Login, Nom, Prenom FROM Utilisateurs WHERE LOWER(Login) = :l', { l: LOGIN_TECHNIQUE });
  if (!u) {
    const alea = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
    db.execute(`INSERT INTO Utilisateurs (Nom, Prenom, Login, MotDePasse, Role, DateCreation, Actif, Service, Poste)
                VALUES ('Connect', 'Larka', :l, :p, 'Demandeur', :d, 0, 'Larka Connect', :poste)`,
      { l: LOGIN_TECHNIQUE, p: hacher(alea), d: aujourdhui(), poste: 'Compte technique des demandes automatiques (ne peut pas se connecter)' });
    u = db.fetchOne('SELECT Id, Login, Nom, Prenom FROM Utilisateurs WHERE LOWER(Login) = :l', { l: LOGIN_TECHNIQUE });
  }
  return u || { Id: 0, Login: LOGIN_TECHNIQUE, Nom: 'Connect', Prenom: 'Larka' };
}

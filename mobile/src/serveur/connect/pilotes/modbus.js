// Porte api/connect/pilotes/Modbus.php : Modbus TCP (compteurs, centrales de mesure,
// automates, passerelles série).
import { PiloteBase, etape, ms, enDefaut, valeurLue, nombre } from './base.js';
import { arrondiFloat32, arrondiA } from '../connect.js';

const TYPES = { uint16: 1, int16: 1, uint32: 2, int32: 2, float32: 2, uint64: 4, int64: 4, float64: 4, bool: 1 };
const EXCEPTIONS = { 1: "fonction non gérée par l'équipement", 2: 'adresse de registre invalide', 3: 'valeur ou quantité refusée', 4: "défaut interne de l'équipement",
  5: 'requête acceptée, traitement long', 6: 'équipement occupé', 10: 'passerelle : chemin indisponible', 11: "passerelle : l'équipement derrière elle ne répond pas (unit id inexistant ou éteint)" };
const ECART_MAX = 8, LOT_MAX = 120;
const ORDRES = ['ABCD', 'CDAB', 'BADC', 'DCBA'];
const pdu = (...mots) => { const o = []; for (const [taille, v] of mots) { if (taille === 1) o.push(v & 0xFF); else o.push((v >> 8) & 0xFF, v & 0xFF); } return Uint8Array.from(o); };
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');

export function description() {
  return {
    protocole: 'modbus', libelle: 'Modbus TCP', resume: "Compteurs d'énergie, centrales de mesure, automates, passerelles Modbus.",
    collecte: 'interrogation', port_defaut: 502, intervalle_defaut: 60,
    hote: { libelle: "Adresse IP de l'équipement ou de la passerelle", requis: true }, identifiant: null,
    champs: [
      { cle: 'unite_defaut', libelle: 'Unit id par défaut', type: 'nombre', defaut: 1, aide: "Numéro d'esclave (1 à 247). Une passerelle peut en avoir plusieurs derrière elle : chaque point peut préciser le sien." },
      { cle: 'base_adresse', libelle: 'Numérotation des registres', type: 'choix', defaut: '0', options: [['0', 'À partir de 0 (registre 0 = premier)'], ['1', 'À partir de 1 (registre 1 = premier)']], aide: "La documentation de l'équipement l'indique. Les écritures « 40001 », « 30001 » sont reconnues dans les deux cas." },
      { cle: 'ordre_defaut', libelle: 'Ordre des mots par défaut (32/64 bits)', type: 'choix', defaut: 'ABCD', options: [['ABCD', 'ABCD — poids fort en premier'], ['CDAB', 'CDAB — mots inversés'], ['BADC', 'BADC — octets inversés'], ['DCBA', 'DCBA — tout inversé']], aide: 'Si un index lu paraît absurde (des centaines de millions), essayez CDAB.' },
      { cle: 'delai_secondes', libelle: 'Délai de réponse (s)', type: 'nombre', defaut: 4 },
    ],
    secrets: [],
    adresse: [
      { cle: 'unite', libelle: 'Unit id', type: 'nombre', aide: 'Vide = celui de la connexion.' },
      { cle: 'table', libelle: 'Table', type: 'choix', defaut: 'holding', options: [['holding', 'Registres de maintien (03)'], ['input', "Registres d'entrée (04)"], ['coil', 'Bobines (01)'], ['discrete', 'Entrées TOR (02)']] },
      { cle: 'registre', libelle: 'Registre', type: 'nombre', requis: true },
      { cle: 'type', libelle: 'Type de donnée', type: 'choix', defaut: 'uint16', options: [['uint16', 'Entier 16 bits non signé'], ['int16', 'Entier 16 bits signé'], ['uint32', 'Entier 32 bits non signé (2 registres)'], ['int32', 'Entier 32 bits signé (2 registres)'], ['float32', 'Réel 32 bits (2 registres)'], ['uint64', 'Entier 64 bits (4 registres)'], ['int64', 'Entier 64 bits signé (4 registres)'], ['float64', 'Réel 64 bits (4 registres)'], ['bool', "Booléen (bobine, entrée TOR ou bit d'un registre)"]] },
      { cle: 'ordre', libelle: 'Ordre des mots', type: 'choix', options: [['', 'Celui de la connexion'], ['ABCD', 'ABCD'], ['CDAB', 'CDAB'], ['BADC', 'BADC'], ['DCBA', 'DCBA']] },
      { cle: 'bit', libelle: 'Bit (0 à 15)', type: 'nombre', aide: "Pour lire un seul bit d'un registre (type booléen)." },
    ],
    ecriture: true, decouverte: false,
    aide_decouverte: "Modbus ne liste pas ses registres : reportez-les depuis la documentation de l'équipement. L'explorateur lit une plage brute pour les trouver.",
  };
}
function octets(regs, ordre) {
  if (ordre === 'CDAB' || ordre === 'DCBA') regs = [...regs].reverse();
  const b = [];
  for (const r of regs) { const hi = (r >> 8) & 0xFF, lo = r & 0xFF; if (ordre === 'BADC' || ordre === 'DCBA') b.push(lo, hi); else b.push(hi, lo); }
  return new DataView(Uint8Array.from(b).buffer);
}
export function decoder(regs, type, ordre = 'ABCD', bit = null) {
  if (type === 'bool') { const v = parseInt(regs[0] ?? 0, 10) || 0; return bit === null ? (v ? 1 : 0) : ((v >> bit) & 1); }
  if (type === 'uint16') return regs[0] & 0xFFFF;
  if (type === 'int16') { const v = regs[0] & 0xFFFF; return v >= 0x8000 ? v - 0x10000 : v; }
  const b = octets(regs, ordre);
  switch (type) {
    case 'uint32': return b.getUint32(0);
    case 'int32': return b.getInt32(0);
    case 'float32': return arrondiFloat32(b.getFloat32(0));
    case 'float64': return b.getFloat64(0);
    case 'uint64': case 'int64': {
      const hi = b.getUint32(0), lo = b.getUint32(4);
      if (type === 'int64' && hi >= 0x80000000) return -((0xFFFFFFFF - hi) * 4294967296 + (0xFFFFFFFF - lo) + 1);
      return hi * 4294967296 + lo;
    }
  }
  return null;
}
export function encoder(v, type, ordre = 'ABCD') {
  const rond = (x) => Math.sign(x) * Math.round(Math.abs(x));
  const dv = new DataView(new ArrayBuffer(8));
  let n;
  switch (type) {
    case 'uint16': case 'bool': return [rond(v) & 0xFFFF];
    case 'int16': { const i = rond(v); return [i < 0 ? (i + 0x10000) & 0xFFFF : i & 0xFFFF]; }
    case 'uint32': dv.setUint32(0, rond(v) >>> 0); n = 4; break;
    case 'int32': dv.setUint32(0, rond(v) >>> 0); n = 4; break;
    case 'float32': dv.setFloat32(0, v); n = 4; break;
    case 'float64': dv.setFloat64(0, v); n = 8; break;
    case 'uint64': case 'int64': dv.setBigInt64(0, BigInt(rond(v))); n = 8; break;
    default: return [rond(v) & 0xFFFF];
  }
  let mots = [];
  for (let i = 0; i < n; i += 2) { const hi = dv.getUint8(i), lo = dv.getUint8(i + 1); mots.push(ordre === 'BADC' || ordre === 'DCBA' ? (lo << 8) | hi : (hi << 8) | lo); }
  if (ordre === 'CDAB' || ordre === 'DCBA') mots = mots.reverse();
  return mots;
}

export class PiloteModbus extends PiloteBase {
  static description = description;
  constructor(c, env) { super(c, env); this.flux = null; this.tid = 0; }
  async fermer() { if (this.flux) { try { await this.flux.fermer(); } catch (_) { /* déjà fermée */ } this.flux = null; } }
  async connecter() {
    if (this.flux) return null;
    const [f, e] = await this.ouvrirTcp(this.hote(), this.port(502));
    this.flux = f;
    return f ? null : e;
  }
  async requete(unite, corpsPdu) {
    if (!this.flux) return [null, 'non connecté'];
    this.tid = (this.tid + 1) & 0xFFFF;
    const trame = new Uint8Array(7 + corpsPdu.length);
    const dv = new DataView(trame.buffer);
    dv.setUint16(0, this.tid); dv.setUint16(2, 0); dv.setUint16(4, corpsPdu.length + 1); dv.setUint8(6, unite);
    trame.set(corpsPdu, 7);
    try { await this.flux.ecrire(trame); } catch (_) { await this.fermer(); return [null, "connexion coupée pendant l'envoi"]; }
    const echeance = Date.now() + this.delaiReponse * 1000;
    for (;;) {
      const entete = await this.flux.lireExact(7, echeance);
      if (entete === null) { await this.fermer(); return [null, 'pas de réponse Modbus dans le délai']; }
      const e = new DataView(entete.buffer, entete.byteOffset, 7);
      const tid = e.getUint16(0), proto = e.getUint16(2), len = e.getUint16(4);
      if (len < 2 || len > 260) { await this.fermer(); return [null, 'trame Modbus invalide']; }
      const corps = await this.flux.lireExact(len - 1, echeance);
      if (corps === null) { await this.fermer(); return [null, 'réponse Modbus incomplète']; }
      if (tid !== this.tid) continue;
      if (proto !== 0) return [null, "protocole inattendu (ce n'est pas du Modbus TCP ?)"];
      if (corps[0] & 0x80) { const code = corps.length > 1 ? corps[1] : 0; return [null, `exception 0x${hex2(code)} : ${EXCEPTIONS[code] ?? 'code inconnu'}`]; }
      return [corps, null];
    }
  }
  normaliser(a) {
    const table = String(a.table ?? 'holding');
    const fc = { coil: 1, discrete: 2, holding: 3, input: 4 }[table] ?? 3;
    let reg = parseInt(a.registre ?? 0, 10) || 0, base = parseInt(this.param('base_adresse', 0), 10) || 0;
    if (reg >= 40001 && reg <= 49999 && fc === 3) { reg -= 40001; base = 0; }
    else if (reg >= 400001 && reg <= 465536 && fc === 3) { reg -= 400001; base = 0; }
    else if (reg >= 30001 && reg <= 39999 && fc === 4) { reg -= 30001; base = 0; }
    else if (reg >= 10001 && reg <= 19999 && fc === 2) { reg -= 10001; base = 0; }
    if (base === 1 && reg > 0) reg -= 1;
    let type = String(a.type ?? (fc <= 2 ? 'bool' : 'uint16'));
    if (!TYPES[type]) type = 'uint16';
    if (fc <= 2) type = 'bool';
    let ordre = String(a.ordre ?? '').toUpperCase();
    if (!ORDRES.includes(ordre)) { ordre = String(this.param('ordre_defaut', 'ABCD')).toUpperCase(); if (!ORDRES.includes(ordre)) ordre = 'ABCD'; }
    const pose = (v) => v !== undefined && v !== null && v !== '';
    const unite = pose(a.unite) ? parseInt(a.unite, 10) || 0 : parseInt(this.param('unite_defaut', 1), 10) || 0;
    const bit = pose(a.bit) ? Math.max(0, Math.min(15, parseInt(a.bit, 10) || 0)) : null;
    return { unite: Math.max(0, Math.min(255, unite)), fc, registre: Math.max(0, Math.min(65535, reg)), type, nb: TYPES[type], ordre, bit };
  }
  async lirePlage(unite, fc, debut, nb) {
    const [rep, err] = await this.requete(unite, pdu([1, fc], [2, debut], [2, nb]));
    if (rep === null) return [null, err];
    const n = rep.length > 1 ? rep[1] : 0;
    const donnees = rep.subarray(2, 2 + n);
    if (donnees.length < n) return [null, 'réponse tronquée'];
    if (fc <= 2) { const bits = []; for (let i = 0; i < nb; i++) bits.push(((donnees[Math.floor(i / 8)] ?? 0) >> (i % 8)) & 1); return [bits, null]; }
    if (donnees.length < 2 * nb) return [null, 'nombre de registres inattendu'];
    const regs = []; for (let i = 0; i < nb; i++) regs.push((donnees[2 * i] << 8) | donnees[2 * i + 1]);
    return [regs, null];
  }
  async lire(points) {
    const out = {};
    if (!points.length) return out;
    let e = await this.connecter();
    if (e !== null) { for (const p of points) out[parseInt(p.Id, 10)] = enDefaut(e.message); return out; }
    const groupes = new Map();
    for (const p of points) { const a = this.normaliser(p.Adresse !== null && typeof p.Adresse === 'object' ? p.Adresse : {}); const k = `${a.unite}:${a.fc}`; if (!groupes.has(k)) groupes.set(k, []); groupes.get(k).push({ p, a }); }
    const muettes = {};
    for (const liste0 of groupes.values()) {
      const liste = [...liste0].sort((x, y) => x.a.registre - y.a.registre);
      const lots = [];
      for (const el of liste) {
        const a = el.a, dernier = lots[lots.length - 1], fin = a.registre + a.nb;
        if (dernier && a.registre - dernier.fin <= ECART_MAX && fin - dernier.debut <= LOT_MAX) { dernier.fin = Math.max(dernier.fin, fin); dernier.els.push(el); continue; }
        lots.push({ debut: a.registre, fin, els: [el] });
      }
      for (const lot of lots) {
        const a0 = lot.els[0].a;
        if (muettes[a0.unite] !== undefined) { for (const el of lot.els) out[parseInt(el.p.Id, 10)] = enDefaut(muettes[a0.unite]); continue; }
        if (!this.flux && (e = await this.connecter()) !== null) { for (const el of lot.els) out[parseInt(el.p.Id, 10)] = enDefaut(e.message); continue; }
        const [vals, err] = await this.lirePlage(a0.unite, a0.fc, lot.debut, lot.fin - lot.debut);
        if (vals === null && lot.els.length > 1 && err !== null && err.includes('0x02')) {
          for (const el of lot.els) { const a = el.a; const [v1, e1] = await this.lirePlage(a.unite, a.fc, a.registre, a.nb); out[parseInt(el.p.Id, 10)] = v1 === null ? enDefaut(e1) : valeurLue(decoder(v1, a.type, a.ordre, a.bit)); }
          continue;
        }
        if (vals === null) { if (err !== null && err.includes('0x0B')) muettes[a0.unite] = err; for (const el of lot.els) out[parseInt(el.p.Id, 10)] = enDefaut(String(err)); continue; }
        for (const el of lot.els) {
          const a = el.a, tranche = vals.slice(a.registre - lot.debut, a.registre - lot.debut + a.nb);
          out[parseInt(el.p.Id, 10)] = tranche.length < a.nb ? enDefaut('registres manquants dans la réponse') : valeurLue(decoder(tranche, a.type, a.ordre, a.bit));
        }
      }
    }
    return out;
  }
  async explorer(unite, table, debut, nombre0) {
    const e = await this.connecter();
    if (e !== null) return { ok: false, message: e.message, demande_it: e.demande_it ?? null };
    const fc = { coil: 1, discrete: 2, holding: 3, input: 4 }[table] ?? 3;
    const base = parseInt(this.param('base_adresse', 0), 10) || 0, n = Math.max(1, Math.min(60, nombre0));
    const origine = Math.max(0, debut - (base === 1 ? 1 : 0));
    let [vals, err] = await this.lirePlage(unite, fc, origine, n);
    let absents = 0;
    if (vals === null && n > 1 && err !== null && err.includes('0x02')) {
      vals = [];
      for (let i = 0; i < n; i++) { const [v1] = await this.lirePlage(unite, fc, origine + i, 1); vals[i] = v1 === null ? null : v1[0]; if (v1 === null) absents++; }
      if (absents === n) return { ok: false, message: `${err} (aucun registre lisible dans cette plage)` };
    }
    if (vals === null) return { ok: false, message: String(err) };
    const lignes = vals.map((v, i) => {
      const l = { registre: debut + i, brut: v };
      if (v === null) { l.absent = true; return l; }
      if (fc >= 3) {
        l.int16 = decoder([v], 'int16');
        if (vals[i + 1] !== undefined && vals[i + 1] !== null) {
          const paire = [v, vals[i + 1]];
          l.uint32_abcd = decoder(paire, 'uint32', 'ABCD'); l.uint32_cdab = decoder(paire, 'uint32', 'CDAB');
          let f = decoder(paire, 'float32', 'ABCD'); l.float32_abcd = Number.isFinite(f) && Math.abs(f) < 1e12 ? arrondiA(f, 4) : null;
          f = decoder(paire, 'float32', 'CDAB'); l.float32_cdab = Number.isFinite(f) && Math.abs(f) < 1e12 ? arrondiA(f, 4) : null;
        }
      }
      return l;
    });
    return { ok: true, lignes, absents };
  }
  async ecrire(point, valeur) {
    const a = this.normaliser(point.Adresse !== null && typeof point.Adresse === 'object' ? point.Adresse : {});
    if (a.fc === 2 || a.fc === 4) return { ok: false, message: "Une entrée (TOR ou registre d'entrée) ne s'écrit pas : choisissez un registre de maintien ou une bobine." };
    const v = nombre(valeur);
    if (v === null) return { ok: false, message: 'Valeur non numérique.' };
    const brut = (v - Number(point.Decalage ?? 0)) / (Number(point.Coefficient ?? 1) || 1);
    const e = await this.connecter();
    if (e !== null) return { ok: false, message: e.message };
    let corps;
    if (a.fc === 1) corps = pdu([1, 5], [2, a.registre], [2, brut ? 0xFF00 : 0]);
    else if (a.type === 'bool' && a.bit !== null) {
      const [regs, err] = await this.lirePlage(a.unite, 3, a.registre, 1);
      if (regs === null) return { ok: false, message: `Lecture préalable impossible : ${err}` };
      const r = brut ? (regs[0] | (1 << a.bit)) : (regs[0] & ~(1 << a.bit));
      corps = pdu([1, 6], [2, a.registre], [2, r & 0xFFFF]);
    } else {
      const regs = encoder(brut, a.type, a.ordre);
      corps = regs.length === 1 ? pdu([1, 6], [2, a.registre], [2, regs[0]]) : pdu([1, 16], [2, a.registre], [2, regs.length], [1, 2 * regs.length], ...regs.map(r => [2, r]));
    }
    const [rep, err] = await this.requete(a.unite, corps);
    if (rep === null) return { ok: false, message: `Écriture refusée : ${err}` };
    return { ok: true, message: 'Valeur écrite.' };
  }
  async tester(points = []) {
    const etapes = [];
    const [f, e0] = await this.ouvrirTcp(this.hote(), this.port(502));
    etapes.push(e0);
    if (!f) return etapes;
    this.flux = f;
    const premier = points[0] ?? null;
    const a = this.normaliser(premier && premier.Adresse !== null && typeof premier.Adresse === 'object' ? premier.Adresse : {});
    const t0 = performance.now();
    const [vals, err] = await this.lirePlage(a.unite, a.fc, a.registre, a.nb);
    if (vals === null) {
      const exc = String(err).includes('exception');
      const msg = err === 'pas de réponse Modbus dans le délai'
        ? "La connexion est acceptée mais l'équipement ne répond pas en Modbus TCP (port d'un autre service ? passerelle série mal réglée ?)."
        : `L'équipement répond, mais refuse la lecture du registre ${a.registre} (unit ${a.unite}) : ${err}.`;
      etapes.push(etape('protocole', exc, exc ? `Dialogue Modbus établi. ${msg}` : msg, ms(t0)));
      if (!exc) return etapes;
    } else etapes.push(etape('protocole', true, `Dialogue Modbus établi (unit ${a.unite}, registre ${a.registre} = ${vals.join(' ')}).`, ms(t0)));
    if (points.length) {
      const res = await this.lire(points);
      const ok = Object.values(res).filter(r => r.valeur !== null).length, ko = Object.keys(res).length - ok;
      const detail = [];
      for (const p of points) { const r = res[parseInt(p.Id, 10)]; if (r && r.valeur === null) detail.push(`« ${p.Nom} » : ${r.erreur ?? 'illisible'}`); }
      etapes.push(etape('points', ko === 0, `${ok} point(s) lu(s)` + (ko ? `, ${ko} en échec — ${detail.slice(0, 3).join(' ; ')}` : '.')));
    }
    return etapes;
  }
}

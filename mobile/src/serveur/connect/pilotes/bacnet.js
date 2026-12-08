// Porte api/connect/pilotes/Bacnet.php : BACnet/IP (automates de GTB), en UDP.
import { PiloteBase, etape, ms, enDefaut, valeurLue, nombre, hoteValide, demandeIt } from './base.js';
import { arrondiFloat32, booleen } from '../connect.js';

export const OBJETS = { 'analog-input': 0, 'analog-output': 1, 'analog-value': 2, 'binary-input': 3, 'binary-output': 4, 'binary-value': 5, calendar: 6, command: 7, device: 8,
  'event-enrollment': 9, file: 10, group: 11, loop: 12, 'multi-state-input': 13, 'multi-state-output': 14, 'notification-class': 15, program: 16, schedule: 17, averaging: 18,
  'multi-state-value': 19, 'trend-log': 20, accumulator: 23, 'pulse-converter': 24, 'integer-value': 45, 'large-analog-value': 46, 'positive-integer-value': 48, 'network-port': 56 };
export const PROPRIETES = { 'present-value': 85, 'object-name': 77, 'object-list': 76, units: 117, description: 28, 'status-flags': 111, reliability: 103, 'out-of-service': 81,
  'priority-array': 87, 'relinquish-default': 104, 'state-text': 110, 'number-of-states': 74, 'active-text': 4, 'inactive-text': 46, 'event-state': 36, 'vendor-name': 121,
  'model-name': 70, 'firmware-revision': 44, 'object-type': 79, 'object-identifier': 75 };
const UNITES = { 62: '°C', 63: 'K', 64: '°F', 98: '%', 29: '%HR', 71: 'h', 72: 'min', 73: 's', 18: 'Wh', 19: 'kWh', 47: 'W', 48: 'kW', 80: 'm³', 82: 'L', 53: 'Pa', 54: 'kPa', 55: 'bar', 2: 'mA', 3: 'A', 5: 'V', 95: '' };
const FIABILITE = { 0: 'aucun défaut', 1: 'capteur absent', 2: 'au-dessus de la plage', 3: 'au-dessous de la plage', 4: 'boucle ouverte', 5: 'boucle en court-circuit', 6: 'sortie absente',
  7: 'non fiable', 8: 'erreur de procédé', 9: 'défaut multi-états', 10: 'erreur de configuration' };
const ERREURS = { '1:31': 'objet inconnu', '2:32': 'propriété inconnue', '2:40': 'écriture interdite (lecture seule)', '2:37': 'valeur hors plage', '2:9': 'type de donnée refusé',
  '5:5': 'service non pris en charge', '2:50': 'propriété non-tableau', '2:42': 'index de tableau invalide', '0:0': "erreur de l'équipement" };

// ── Encodage (chaînes d'octets représentées par des tableaux de nombres) ────
const concat = (...l) => { const o = []; for (const x of l) o.push(...x); return o; };
export function nonSigne(v) { if (v < 0x100) return [v]; if (v < 0x10000) return [v >> 8, v & 0xFF]; if (v < 0x1000000) return [v >> 16, (v >> 8) & 0xFF, v & 0xFF]; return [(v >>> 24) & 0xFF, (v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF]; }
export const ctx = (n, c) => (c.length <= 4 ? [(n << 4) | 0x08 | c.length, ...c] : [(n << 4) | 0x08 | 5, c.length, ...c]);
export function app(tag, c) { const l = c.length; if (l <= 4) return [(tag << 4) | l, ...c]; if (l < 254) return [(tag << 4) | 5, l, ...c]; return [(tag << 4) | 5, 254, l >> 8, l & 0xFF, ...c]; }
export function objId(type, instance) { const v = (((type & 0x3FF) << 22) | (instance & 0x3FFFFF)) >>> 0; return [v >>> 24, (v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF]; }
const reel32 = (v) => { const d = new DataView(new ArrayBuffer(4)); d.setFloat32(0, v); return [...new Uint8Array(d.buffer)]; };
const ent32 = (v) => { const d = new DataView(new ArrayBuffer(4)); d.setInt32(0, v); return [...new Uint8Array(d.buffer)]; };
function trame(apdu, reponseAttendue) { const npdu = [0x01, reponseAttendue ? 0x04 : 0x00], l = 4 + npdu.length + apdu.length; return Uint8Array.from([0x81, 0x0A, l >> 8, l & 0xFF, ...npdu, ...apdu]); }
export function trameWhoIs(diffusion) { return Uint8Array.from([0x81, diffusion ? 0x0B : 0x0A, 0, 8, 0x01, 0x00, 0x10, 0x08]); }

// ── Décodage ─────────────────────────────────────────────────────────────────
function lireTag(b, pos) {
  if (pos.p >= b.length) return null;
  const o = b[pos.p++];
  let tag = o >> 4;
  if (tag === 15) { if (pos.p >= b.length) return null; tag = b[pos.p++]; }
  const estCtx = !!(o & 0x08), lvt = o & 0x07;
  if (estCtx && lvt === 6) return { tag, ctx: true, ouvre: true, ferme: false, len: 0 };
  if (estCtx && lvt === 7) return { tag, ctx: true, ouvre: false, ferme: true, len: 0 };
  if (!estCtx && tag === 1) return { tag: 1, ctx: false, ouvre: false, ferme: false, len: 0, bool: lvt };
  let len = lvt;
  if (lvt === 5) {
    if (pos.p >= b.length) return null;
    len = b[pos.p++];
    if (len === 254) { len = ((b[pos.p] ?? 0) << 8) | (b[pos.p + 1] ?? 0); pos.p += 2; }
    else if (len === 255) { len = (((b[pos.p] ?? 0) << 24) >>> 0) + ((b[pos.p + 1] ?? 0) << 16) + ((b[pos.p + 2] ?? 0) << 8) + (b[pos.p + 3] ?? 0); pos.p += 4; }
  }
  return { tag, ctx: estCtx, ouvre: false, ferme: false, len };
}
const entierDe = (c) => { let v = 0; for (const x of c) v = v * 256 + x; return v; };
const hex = (c) => [...c].map(x => x.toString(16).padStart(2, '0')).join('');
function valeurApp(t, b, pos) {
  if (t.tag === 1 && !t.ctx) return ['bool', t.bool];
  const c = b.subarray(pos.p, pos.p + t.len);
  pos.p += t.len;
  switch (t.tag) {
    case 0: return ['null', null];
    case 2: return ['unsigned', entierDe(c)];
    case 3: { let v = entierDe(c); const bits = 8 * c.length; if (bits > 0 && v >= 2 ** (bits - 1)) v -= 2 ** bits; return ['signed', v]; }
    case 4: return ['real', c.length === 4 ? arrondiFloat32(new DataView(c.buffer, c.byteOffset, 4).getFloat32(0)) : null];
    case 5: return ['double', c.length === 8 ? new DataView(c.buffer, c.byteOffset, 8).getFloat64(0) : null];
    case 6: return ['octets', hex(c)];
    case 7: {
      const jeu = c[0] ?? 0, txt = c.subarray(1);
      let s;
      if (jeu === 4) { s = ''; for (let i = 0; i + 1 < txt.length; i += 2) s += String.fromCharCode((txt[i] << 8) | txt[i + 1]); }
      else if (jeu === 5) s = new TextDecoder('latin1').decode(txt);
      else { try { s = new TextDecoder('utf-8', { fatal: true }).decode(txt); } catch (_) { s = new TextDecoder('latin1').decode(txt); } }
      return ['texte', s];
    }
    case 8: {
      const inutilises = c[0] ?? 0; let bits = [];
      for (let i = 1; i < c.length; i++) for (let k = 7; k >= 0; k--) bits.push((c[i] >> k) & 1);
      if (inutilises > 0) bits = bits.slice(0, Math.max(0, bits.length - inutilises));
      return ['bits', bits];
    }
    case 9: return ['enum', entierDe(c)];
    case 10: return ['date', hex(c)];
    case 11: return ['heure', hex(c)];
    case 12: { const v = entierDe(c); return ['objet', [Math.floor(v / 4194304) & 0x3FF, v % 4194304]]; }
  }
  return ['inconnu', hex(c)];
}
function valeursJusqua(b, pos, fermante) {
  const vals = [];
  while (pos.p < b.length) {
    const sauve = pos.p, t = lireTag(b, pos);
    if (t === null) break;
    if (t.ferme && t.tag === fermante) return vals;
    if (t.ctx) { if (t.ouvre) { valeursJusqua(b, pos, t.tag); continue; } pos.p += t.len; continue; }
    vals.push(valeurApp(t, b, pos));
    if (pos.p === sauve) break;
  }
  return vals;
}
export function apduDe(dg) {
  if (dg.length < 6 || dg[0] !== 0x81) return null;
  const fn = dg[1];
  let p = 4;
  if (fn === 0x04) p += 6; else if (fn !== 0x0A && fn !== 0x0B) return null;
  if ((dg[p] ?? 0) !== 0x01) return null;
  const ctl = dg[p + 1] ?? 0;
  p += 2;
  if (ctl & 0x80) return null;
  if (ctl & 0x20) p += 3 + (dg[p + 2] ?? 0);
  if (ctl & 0x08) p += 3 + (dg[p + 2] ?? 0);
  if (ctl & 0x20) p += 1;
  return p < dg.length ? dg.subarray(p) : null;
}
/** I-Am : numéro d'automate, ou null. */
export function iAm(dg) {
  const a = apduDe(dg);
  if (a === null || a.length < 3 || a[0] !== 0x10 || a[1] !== 0x00) return null;
  const pos = { p: 2 }, t = lireTag(a, pos);
  if (!t || t.ctx || t.tag !== 12) return null;
  const v = valeurApp(t, a, pos);
  return v[0] === 'objet' && v[1][0] === 8 ? v[1][1] : null;
}
export function typeObjet(nom) { nom = String(nom).toLowerCase().trim(); if (Object.prototype.hasOwnProperty.call(OBJETS, nom)) return OBJETS[nom]; return /^\d+$/.test(nom) ? parseInt(nom, 10) : null; }
export function nomObjet(type) { const n = Object.keys(OBJETS).find(k => OBJETS[k] === type); return n ?? String(type); }
export function propriete(nom) { nom = String(nom).toLowerCase().trim(); if (nom === '') return 85; if (Object.prototype.hasOwnProperty.call(PROPRIETES, nom)) return PROPRIETES[nom]; return /^\d+$/.test(nom) ? parseInt(nom, 10) : null; }
function scalaire(vals) {
  if (!vals || !vals.length) return [null, null];
  const [t, v] = vals[0];
  if (['real', 'double', 'unsigned', 'signed', 'enum', 'bool'].includes(t)) return [v === null ? 0 : Number(v), null];
  if (t === 'texte') return [nombre(v), String(v)];
  if (t === 'bits') return [null, v.join('')];
  if (t === 'null') return [null, 'null'];
  return [null, ['string', 'number', 'boolean'].includes(typeof v) ? String(v) : JSON.stringify(v)];
}

export function description() {
  return {
    protocole: 'bacnet', libelle: 'BACnet/IP', resume: 'Automates de GTB : chauffage, ventilation, climatisation, éclairage.', collecte: 'interrogation', port_defaut: 47808, intervalle_defaut: 60,
    hote: { libelle: "Adresse IP de l'automate", requis: true },
    identifiant: { libelle: "N° d'automate (device instance)", requis: false, aide: "Vide : Larka le demande à l'automate (Who-Is) pendant le test." },
    champs: [
      { cle: 'priorite_ecriture', libelle: "Priorité d'écriture (1 à 16)", type: 'nombre', defaut: 8, aide: '8 = opérateur manuel (usage courant). 16 = la plus faible : une programmation horaire reprend la main.' },
      { cle: 'lecture_groupee', libelle: 'Lecture groupée (ReadPropertyMultiple)', type: 'booleen', defaut: true },
      { cle: 'delai_secondes', libelle: 'Délai de réponse (s)', type: 'nombre', defaut: 3 },
    ],
    secrets: [],
    adresse: [
      { cle: 'objet', libelle: "Type d'objet", type: 'choix', defaut: 'analog-input', requis: true, options: Object.keys(OBJETS).filter(k => OBJETS[k] !== 8 && OBJETS[k] !== 56).map(k => [k, k]) },
      { cle: 'instance', libelle: 'Instance', type: 'nombre', requis: true },
      { cle: 'propriete', libelle: 'Propriété', type: 'texte', defaut: 'present-value' },
      { cle: 'priorite', libelle: "Priorité d'écriture", type: 'nombre', aide: 'Vide = celle de la connexion.' },
    ],
    ecriture: true, decouverte: true, avertissement: "BACnet n'a aucune authentification : toute écriture passe par la confirmation d'identité de Larka.",
  };
}

export class PiloteBacnet extends PiloteBase {
  static description = description;
  constructor(c, env) { super(c, env); this.flux = null; this.invoke = 0; this.rpmConnu = null; if ((Number(this.param('delai_secondes', 0)) || 0) <= 0) this.delaiReponse = 3; }
  async fermer() { if (this.flux) { try { await this.flux.fermer(); } catch (_) { /* déjà fermée */ } this.flux = null; } }
  async ouvrir() {
    if (this.flux) return null;
    const hote = this.hote();
    if (hote === '' || !hoteValide(hote)) return etape('reseau', false, hote === '' ? "Adresse de l'automate non renseignée." : `Adresse invalide : « ${hote} ».`);
    try { this.flux = await this.reseau.udp({ hote, port: this.port(47808) }); }
    catch (e) { return etape('reseau', false, `Impossible d'ouvrir une socket UDP vers ${hote} : ${e.message}`); }
    return null;
  }
  async envoyer(octets) { try { await this.flux.envoyer(octets); } catch (_) { /* comme fwrite côté serveur : l'absence de réponse le dira */ } }
  async confirme(service, corps, essais = 2) {
    const e = await this.ouvrir();
    if (e !== null) return [null, e.message];
    let derniere = 'pas de réponse BACnet';
    for (let essai = 0; essai < essais; essai++) {
      this.invoke = (this.invoke + 1) & 0xFF;
      await this.envoyer(trame([0x00, 0x05, this.invoke, service, ...corps], true));
      const echeance = Date.now() + this.delaiReponse * 1000;
      while (Date.now() < echeance) {
        const r = await this.flux.recevoir(echeance);
        if (r === null) break;
        if (r.erreur) { derniere = 'aucun service BACnet sur ce port (port UDP fermé)'; await new Promise(ok => setTimeout(ok, 20)); continue; }
        const rep = apduDe(r.octets);
        if (rep === null) continue;
        const type = rep[0] >> 4, id = rep[1] ?? 0;
        if (type === 3 && (rep[0] & 0x08)) return [null, 'réponse segmentée (trop longue) non prise en charge'];
        if (id !== this.invoke) continue;
        if (type === 2) return [new Uint8Array(0), null];
        if (type === 3) return [rep.subarray(3), null];
        if (type === 5) {
          const pos = { p: 3 }, cl = lireTag(rep, pos), c1 = cl ? valeurApp(cl, rep, pos) : [null, 0], co = lireTag(rep, pos), c2 = co ? valeurApp(co, rep, pos) : [null, 0];
          const cle = `${parseInt(c1[1], 10) || 0}:${parseInt(c2[1], 10) || 0}`;
          return [null, 'erreur BACnet : ' + (ERREURS[cle] ?? `classe ${c1[1]}, code ${c2[1]}`), cle];
        }
        if (type === 6) return [null, `requête rejetée par l'automate (motif ${rep[2] ?? 0})`, 'rejet'];
        if (type === 7) return [null, `requête interrompue par l'automate (motif ${rep[2] ?? 0})`, 'abandon'];
      }
    }
    return [null, derniere];
  }
  async lirePropriete(type, instance, prop, index = null) {
    let corps = concat(ctx(0, objId(type, instance)), ctx(1, nonSigne(prop)));
    if (index !== null) corps = concat(corps, ctx(2, nonSigne(index)));
    const [rep, err] = await this.confirme(12, corps);
    if (rep === null) return [null, err];
    const pos = { p: 0 };
    while (pos.p < rep.length) {
      const t = lireTag(rep, pos);
      if (t === null) break;
      if (t.ouvre && t.tag === 3) return [valeursJusqua(rep, pos, 3), null];
      if (!t.ouvre && !t.ferme) pos.p += t.len;
    }
    return [null, 'réponse sans valeur'];
  }
  async lireMultiple(refs) {
    let corps = [];
    for (const [type, inst, prop] of refs) {
      corps = concat(corps, ctx(0, objId(type, inst)), [0x1E], ctx(0, nonSigne(prop)));
      if (prop === 85) { corps = concat(corps, ctx(0, nonSigne(111))); if ([0, 3, 13].includes(type)) corps = concat(corps, ctx(0, nonSigne(103))); }
      corps.push(0x1F);
    }
    const [rep, err, code] = await this.confirme(14, corps);
    if (rep === null) return [null, err + (code === 'rejet' || code === '5:5' ? '|rpm-inconnu' : '')];
    const out = {};
    const pos = { p: 0 };
    let objet = null;
    while (pos.p < rep.length) {
      const t = lireTag(rep, pos);
      if (t === null) break;
      if (t.ctx && t.tag === 0 && !t.ouvre && !t.ferme) { const v = entierDe(rep.subarray(pos.p, pos.p + t.len)); pos.p += t.len; objet = `${Math.floor(v / 4194304) & 0x3FF}:${v % 4194304}`; continue; }
      if (t.ctx && t.tag === 2 && !t.ouvre) {
        const prop = entierDe(rep.subarray(pos.p, pos.p + t.len)); pos.p += t.len;
        const sauve = pos.p;
        let t2 = lireTag(rep, pos);
        if (t2 && t2.ctx && t2.tag === 3 && !t2.ouvre) { pos.p += t2.len; t2 = lireTag(rep, pos); }
        if (t2 && t2.ouvre && t2.tag === 4) out[`${objet}:${prop}`] = [valeursJusqua(rep, pos, 4), null];
        else if (t2 && t2.ouvre && t2.tag === 5) { const ev = valeursJusqua(rep, pos, 5); const cle = `${parseInt(ev[0]?.[1] ?? 0, 10) || 0}:${parseInt(ev[1]?.[1] ?? 0, 10) || 0}`; out[`${objet}:${prop}`] = [null, ERREURS[cle] ?? `erreur ${cle}`]; }
        else pos.p = sauve;
        continue;
      }
      if (!t.ouvre && !t.ferme) pos.p += t.len;
    }
    return [out, null];
  }
  adresse(a) {
    let objet = String(a.objet ?? ''), instance = a.instance ?? null;
    const m = /^\s*([a-z-]+|\d+)\s*[,:]\s*(\d+)\s*$/i.exec(objet);
    if (m) { objet = m[1]; instance = m[2]; }
    const type = typeObjet(objet);
    const num = (v) => typeof v === 'number' || (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)\s*$/.test(v));
    if (type === null || instance === null || instance === '' || !num(instance)) return null;
    const prop = propriete(String(a.propriete ?? 'present-value'));
    if (prop === null) return null;
    const prio = parseInt((a.priorite ?? '') !== '' && a.priorite !== null && a.priorite !== undefined ? a.priorite : this.param('priorite_ecriture', 8), 10) || 0;
    return [type, Math.trunc(Number(instance)), prop, Math.max(1, Math.min(16, prio))];
  }
  async lire(points) {
    const out = {}, refs = new Map();
    for (const p of points) {
      const a = this.adresse(p.Adresse !== null && typeof p.Adresse === 'object' ? p.Adresse : {});
      if (a === null) { out[parseInt(p.Id, 10)] = enDefaut("adresse BACnet incomplète (type d'objet et instance)"); continue; }
      refs.set(parseInt(p.Id, 10), a);
    }
    if (!refs.size) return out;
    const e = await this.ouvrir();
    if (e !== null) { for (const id of refs.keys()) out[id] = enDefaut(e.message); return out; }
    const groupee = booleen(this.param('lecture_groupee', true)) && this.rpmConnu !== false;
    if (groupee) {
      const ids = [...refs.keys()];
      for (let i = 0; i < ids.length; i += 12) {
        const lot = ids.slice(i, i + 12);
        const [res, err] = await this.lireMultiple(lot.map(id => refs.get(id).slice(0, 3)));
        if (res === null) {
          if (String(err).includes('rpm-inconnu')) { this.rpmConnu = false; break; }
          if (String(err).includes('pas de réponse') || String(err).includes('port UDP fermé')) { for (const id of refs.keys()) out[id] = out[id] ?? enDefaut(String(err)); return out; }
          for (const id of lot) out[id] = enDefaut(String(err));
          continue;
        }
        this.rpmConnu = true;
        for (const id of lot) {
          const [type, inst, prop] = refs.get(id), cle = `${type}:${inst}`;
          const [vals, e1] = res[`${cle}:${prop}`] ?? [null, 'propriété absente de la réponse'];
          if (vals === null) { out[id] = enDefaut(String(e1)); continue; }
          const [v, txt] = scalaire(vals);
          let qualite = 'bonne';
          const flags = res[`${cle}:111`]?.[0]?.[0]?.[1] ?? null, fiab = res[`${cle}:103`]?.[0]?.[0]?.[1] ?? 0;
          if (Array.isArray(flags) && ((flags[1] ?? 0) === 1 || (flags[3] ?? 0) === 1)) qualite = 'mauvaise';
          if ((parseInt(fiab, 10) || 0) !== 0) qualite = 'mauvaise';
          const r = valeurLue(v, txt, qualite);
          if ((parseInt(fiab, 10) || 0) !== 0) r.erreur = 'automate : ' + (FIABILITE[parseInt(fiab, 10)] ?? `fiabilité ${fiab}`);
          else if (qualite === 'mauvaise') r.erreur = 'automate : point en défaut ou hors service';
          out[id] = r;
        }
      }
      if (this.rpmConnu !== false) return out;
    }
    for (const [id, [type, inst, prop]] of refs) {
      if (out[id] !== undefined) continue;
      const [vals, err] = await this.lirePropriete(type, inst, prop);
      if (vals === null) { out[id] = enDefaut(String(err)); continue; }
      const [v, txt] = scalaire(vals);
      out[id] = valeurLue(v, txt);
    }
    return out;
  }
  async ecrire(point, valeur) {
    const a = this.adresse(point.Adresse !== null && typeof point.Adresse === 'object' ? point.Adresse : {});
    if (a === null) return { ok: false, message: 'Adresse BACnet incomplète.' };
    const [type, inst, prop, prio] = a;
    let val, libelle;
    if (valeur === null || valeur === 'relacher') { val = app(0, []); libelle = "Commande relâchée (l'automate reprend la main)."; }
    else {
      const v = nombre(valeur);
      if (v === null) return { ok: false, message: 'Valeur non numérique.' };
      const brut = (v - Number(point.Decalage ?? 0)) / (Number(point.Coefficient ?? 1) || 1);
      const rond = (x) => Math.sign(x) * Math.round(Math.abs(x));
      if ([3, 4, 5].includes(type)) val = app(9, nonSigne(brut ? 1 : 0));
      else if ([13, 14, 19, 48].includes(type)) val = app(2, nonSigne(Math.max(1, rond(brut))));
      else if (type === 45) val = app(3, ent32(rond(brut)));
      else val = app(4, reel32(brut));
      libelle = 'Valeur écrite.';
    }
    const corps = concat(ctx(0, objId(type, inst)), ctx(1, nonSigne(prop)), [0x3E], val, [0x3F], ctx(4, nonSigne(prio)));
    const [rep, err] = await this.confirme(15, corps, 1);
    if (rep === null) return { ok: false, message: 'Écriture refusée : ' + err };
    return { ok: true, message: `${libelle} (priorité ${prio})` };
  }
  async numeroAutomate() {
    const id = String(this.c.Identifiant ?? '').trim();
    if (id !== '' && /^\d+$/.test(id)) return parseInt(id, 10);
    const [vals] = await this.lirePropriete(8, 4194303, 75);
    if (vals && (vals[0]?.[0] ?? '') === 'objet') return vals[0][1][1];
    if ((await this.ouvrir()) !== null) return null;
    await this.envoyer(trame([0x10, 0x08], false));
    const echeance = Date.now() + 1500;
    while (Date.now() < echeance) {
      const r = await this.flux.recevoir(echeance);
      if (r === null) break;
      if (r.erreur) continue;
      const n = iAm(r.octets);
      if (n !== null) return n;
    }
    return null;
  }
  async identite() {
    const num = await this.numeroAutomate();
    if (num === null) return { numero: null, nom: '', fabricant: '', modele: '', emplacement: '' };
    let muet = false;
    const texte = async (prop) => {
      if (muet) return '';
      const [v, err] = await this.lirePropriete(8, num, prop);
      if (v === null && err !== null && !String(err).startsWith('erreur BACnet')) muet = true;
      return String(scalaire(v)[1] ?? '').trim();
    };
    return { numero: num, nom: await texte(77), fabricant: await texte(121), modele: await texte(70), emplacement: await texte(58) };
  }
  async tester(points = []) {
    const etapes = [];
    const e = await this.ouvrir();
    if (e !== null) return [e];
    const hote = this.hote(), port = this.port(47808), t0 = performance.now();
    const num = await this.numeroAutomate();
    if (num === null) {
      etapes.push(etape('reseau', false, `Aucune réponse BACnet de ${hote}:${port} (UDP). En UDP, ce silence ne distingue pas un pare-feu d'un automate éteint ou d'un mauvais port : seule une réponse BACnet fait foi.`, ms(t0), { demande_it: demandeIt(hote, port, 'UDP') }));
      return etapes;
    }
    const [nom, err] = await this.lirePropriete(8, num, 77);
    const [fab] = await this.lirePropriete(8, num, 121);
    etapes.push(etape('reseau', true, `${hote}:${port} répond en BACnet/IP.`, ms(t0)));
    etapes.push(etape('protocole', nom !== null, nom !== null ? `Automate n° ${num} « ${scalaire(nom)[1]} »` + (fab && fab.length ? ` — ${scalaire(fab)[1]}` : '') + '.' : `Automate n° ${num} trouvé, mais son nom est illisible : ${err}.`, ms(t0), { identifiant: num }));
    if (points.length) {
      const res = await this.lire(points);
      const ok = Object.values(res).filter(r => r.valeur !== null || (r.texte ?? null) !== null).length, ko = Object.keys(res).length - ok;
      const det = [];
      for (const p of points) { const r = res[parseInt(p.Id, 10)]; if (r && r.valeur === null && (r.texte ?? null) === null) det.push(`« ${p.Nom} » : ${r.erreur ?? 'illisible'}`); }
      etapes.push(etape('points', ko === 0, `${ok} point(s) lu(s)` + (ko ? `, ${ko} en échec — ${det.slice(0, 3).join(' ; ')}` : '.')));
    }
    etapes.push(etape('droits', null, "BACnet n'a pas d'authentification : les écritures sont protégées par Larka (confirmation d'identité, plage permise, journal)."));
    return etapes;
  }
  async decouvrir() {
    const num = await this.numeroAutomate();
    if (num === null) return [];
    const [liste] = await this.lirePropriete(8, num, 76);
    let objets = [];
    if (liste === null) {
      const [n] = await this.lirePropriete(8, num, 76, 0);
      const total = parseInt(n?.[0]?.[1] ?? 0, 10) || 0;
      for (let i = 1; i <= Math.min(total, 400); i++) { const [v] = await this.lirePropriete(8, num, 76, i); if (v && v[0][0] === 'objet') objets.push(v[0][1]); }
    } else for (const [t, v] of liste) if (t === 'objet') objets.push(v);
    const props = [];
    for (const [type, inst] of objets.slice(0, 300)) {
      if ([8, 56, 15, 6, 17, 20, 9, 10, 16].includes(type)) continue;
      const [nomV] = await this.lirePropriete(type, inst, 77), [valV] = await this.lirePropriete(type, inst, 85);
      let unite = '';
      if ([0, 1, 2, 46].includes(type)) { const [u] = await this.lirePropriete(type, inst, 117); unite = UNITES[parseInt(u?.[0]?.[1] ?? 95, 10)] ?? ''; }
      const nom = String(scalaire(nomV)[1] ?? `${nomObjet(type)} ${inst}`);
      const [val, txt] = scalaire(valV);
      let nature = [1, 2].includes(type) ? 'consigne' : ([3, 4, 5, 13, 14, 19].includes(type) ? 'etat' : 'mesure');
      if (/d[ée]faut|alarm|fault|panne/iu.test(nom)) nature = 'alarme';
      if (/heure|d[ée]marrage|compteur|index|energy|énergie/iu.test(nom) || unite === 'h' || unite === 'kWh') nature = 'compteur';
      if (type === 2 && !/consigne|setpoint|cons/iu.test(nom) && nature === 'consigne') nature = 'mesure';
      props.push({ nom, code: `${nomObjet(type)},${inst}`, adresse: { objet: nomObjet(type), instance: inst, propriete: 'present-value' }, unite, nature, valeur: val ?? txt, ecriture: [1, 2, 4, 5, 14, 19].includes(type) });
    }
    return props;
  }
}

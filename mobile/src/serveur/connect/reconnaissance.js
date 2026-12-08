// Porte api/connect/Reconnaissance.php : ce que le PC releveur a trouvé sur un appareil hors
// réseau (rapport brut) → protocole, réglages et points proposés. Calcul pur.
import { couper, estIp } from './connect.js';
import { adresseHotspot } from './depot.js';
import { typeObjet } from './pilotes/bacnet.js';
import { arrondiA, maintenant } from './connect.js';

export const MAX_OCTETS = 1500000;
export const MAX_POINTS = 400;
const IGNORER = /^(enable|enabled|actif|active|mode|phase|id|slot|startup|powernoload|connectors|setupconnectors|partition|hw|sw\d*|swrelease|serial.*|language|lang)$/i;
const SOMMABLE = /(energ|index|puiss|power|conso|kwh|wh$|volume|debit|flow)/i;
const NON_SOMMABLE = /(factor|^pf$|cos|volt|tension|freq|courant|current|thd|temp|humid|pression|pressure|percent|taux|ratio)/i;
const LIBELLES = { indexenergyactimport: 'Énergie active', indexenergyactexport: 'Énergie active exportée', indexenergyreactimportpositive: 'Énergie réactive +',
  indexenergyreactimportnegative: 'Énergie réactive −', puissanceactive: 'Puissance active', puissancereactive: 'Puissance réactive', puissanceapparente: 'Puissance apparente',
  voltage: 'Tension', tension: 'Tension', current: 'Intensité', courant: 'Intensité', freq: 'Fréquence', frequency: 'Fréquence', pf: 'Facteur de puissance',
  thd: "Taux d'harmoniques", operatingtime: 'Durée de fonctionnement', temperature: 'Température', temp: 'Température' };
const objet = (v) => v !== null && typeof v === 'object';
const scal = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const enTexte = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : objet(v) ? 'Array' : String(v));
const num = (v) => typeof v === 'number' || (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v));
const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const valeurs = (v) => (Array.isArray(v) ? v : objet(v) ? Object.values(v) : v === null || v === undefined ? [] : [v]);

/** Valide et réduit un rapport reçu ; [rapport, erreur]. */
export function normaliser(r) {
  if (!objet(r)) return [null, 'Rapport illisible.'];
  if (new TextEncoder().encode(JSON.stringify(r)).length > MAX_OCTETS) return [null, 'Rapport trop volumineux.'];
  const txt = (v, n) => couper(enTexte(v), n);
  const out = { quand: maintenant(), version: txt(r.version ?? '', 20), adresses: [] };
  for (const a of valeurs(r.adresses).slice(0, 4)) {
    if (!objet(a)) continue;
    const ip = enTexte(a.ip ?? '');
    if (!estIp(ip) || !adresseHotspot(ip)) continue;
    const docs = [];
    for (const d of valeurs(a.documents).slice(0, 12)) {
      if (!objet(d)) continue;
      const url = enTexte(d.url ?? '');
      if (!/^https?:\/\/[^/\s]+(\/[^\s]*)?$/i.test(url)) continue;
      docs.push({ url: txt(url, 300), code: entier(d.code ?? 0), type: txt(d.type ?? '', 100), corps: txt(d.corps ?? '', 400000) });
    }
    let mb = objet(a.modbus) ? a.modbus : null;
    if (mb) {
      const regs = {};
      for (const [k, v] of Object.entries(objet(mb.registres) ? mb.registres : {})) { if (Object.keys(regs).length >= 4000) break; if (num(k) && num(v)) regs[entier(k)] = entier(v) & 0xFFFF; }
      mb = { unite: entier(mb.unite ?? 1), table: (mb.table ?? 'holding') === 'input' ? 'input' : 'holding', registres: regs };
    }
    out.adresses.push({ ip, ports: valeurs(a.ports).map(entier).filter(p => p > 0 && p < 65536), documents: docs, modbus: mb, bacnet: normaliserBacnet(a.bacnet ?? null) });
  }
  return [out, null];
}
function normaliserBacnet(b) {
  if (!objet(b) || b.instance === undefined || !num(b.instance)) return null;
  const instance = entier(b.instance);
  if (instance < 0 || instance > 4194303) return null;
  const txt = (v, n) => couper((scal(v) ? enTexte(v) : '').trim(), n);
  const objets = [];
  for (const o of valeurs(b.objets).slice(0, MAX_POINTS)) {
    if (!objet(o) || !objet(o.adresse)) continue;
    const type = enTexte(o.adresse.objet ?? ''), inst = o.adresse.instance ?? null;
    if (typeObjet(type) === null || !num(inst) || entier(inst) < 0 || entier(inst) > 4194303) continue;
    const v = o.valeur ?? null;
    objets.push({ nom: txt(o.nom ?? '', 150) || `${type} ${inst}`, code: `${type},${entier(inst)}`, adresse: { objet: type, instance: entier(inst), propriete: 'present-value' },
      unite: txt(o.unite ?? '', 20), nature: ['mesure', 'consigne', 'etat', 'alarme', 'compteur'].includes(o.nature ?? '') ? o.nature : 'mesure',
      valeur: typeof v === 'number' ? v : (scal(v) ? txt(v, 100) : null) });
  }
  const port = entier(b.port ?? 47808);
  return { instance, port: port > 0 && port < 65536 ? port : 47808, nom: txt(b.nom ?? '', 150), fabricant: txt(b.fabricant ?? '', 100), modele: txt(b.modele ?? '', 100),
    emplacement: txt(b.emplacement ?? '', 150), objets };
}

/** Ce que l'écran propose : { suggestion, points, resume }. */
export function analyser(r, existants = [], pa = null) {
  if (!r || !objet(r) || !Object.keys(r).length) return { suggestion: null, points: [], resume: [] };
  let meilleur = null;
  const resume = [];
  for (const a of r.adresses ?? []) {
    resume.push(a.ip + ' : ' + (a.ports.length ? 'ports ' + a.ports.join(', ') : 'aucun port ouvert'));
    for (const d of a.documents) {
      let doc; try { doc = JSON.parse(d.corps); } catch (_) { doc = null; }
      if (!objet(doc) || d.code < 200 || d.code >= 300) continue;
      const pts = pointsJson(doc);
      const n = pts.filter(p => !p.total).length;
      if (n === 0) continue;
      if (!meilleur || n > meilleur.n) meilleur = { n, doc: d, points: pts, ip: a.ip };
    }
  }
  let suggestion = null, points = [], bacnet = null;
  for (const a of r.adresses ?? []) if (a.bacnet) { bacnet = { ...a.bacnet, ip: a.ip }; break; }
  if (bacnet) {
    const qui = (bacnet.nom + (bacnet.fabricant !== '' || bacnet.modele !== '' ? ' — ' + `${bacnet.fabricant} ${bacnet.modele}`.trim() : '')).trim();
    resume.push(`BACnet : automate n° ${bacnet.instance}` + (qui !== '' ? ` (${qui})` : '') + `, ${bacnet.objets.length} point(s)`);
    suggestion = { protocole: 'bacnet', hote: bacnet.ip, port: bacnet.port, identifiant: String(bacnet.instance), parametres: { priorite_ecriture: 8, lecture_groupee: true, delai_secondes: 3 },
      libelle: `BACnet/IP — ${bacnet.ip}, automate n° ${bacnet.instance}` + (bacnet.nom !== '' ? ` « ${bacnet.nom} »` : '') };
    for (const o of bacnet.objets) points.push({ ...o, coche: o.nature === 'compteur' });
    meilleur = null;
  }
  if (meilleur) {
    const m = /^([a-z][a-z0-9+.-]*):\/\/([^/:?#]*)(?::(\d+))?([^?#]*)(?:\?([^#]*))?/i.exec(meilleur.doc.url) || [];
    const base = (m[1] ?? 'http').toLowerCase() + '://' + (m[2] || meilleur.ip) + (m[3] ? ':' + m[3] : '');
    const chemin = (m[4] || '/') + (m[5] !== undefined ? '?' + m[5] : '');
    suggestion = { protocole: 'rest', hote: '', port: null, parametres: { url_base: base, mode: 'par_point', url_point: chemin, delai_secondes: 10, auth: 'aucune' }, libelle: `API REST (JSON) — ${base}${chemin}` };
    for (const p of meilleur.points) points.push({ nom: p.nom, code: couper(p.chemin, 100), nature: p.nature, unite: p.unite, adresse: { id: couper(p.chemin, 100), chemin: p.chemin }, valeur: p.valeur, coche: !!p.total || !!p.seul });
  } else if (!bacnet) {
    for (const a of r.adresses ?? []) {
      if (!a.ports.includes(502) || !a.modbus || !Object.keys(a.modbus.registres).length) continue;
      suggestion = { protocole: 'modbus', hote: a.ip, port: 502, parametres: { unite_defaut: a.modbus.unite, base_adresse: '0', ordre_defaut: 'ABCD', delai_secondes: 6 },
        libelle: `Modbus TCP — ${a.ip}:502, unit id ${a.modbus.unite}` };
      points = pointsModbus(a.modbus);
      break;
    }
  }
  for (const p of points) {
    p.deja = false;
    for (const ex of existants) {
      const ea = objet(ex.Adresse) ? ex.Adresse : {};
      if (enTexte(ex.Code ?? '') === p.code || (p.adresse.chemin !== undefined && enTexte(ea.chemin ?? '') === p.adresse.chemin)
        || (p.adresse.objet !== undefined && enTexte(ea.objet ?? '') === p.adresse.objet && entier(ea.instance ?? -1) === entier(p.adresse.instance))
        || (p.adresse.registre !== undefined && entier(ea.registre ?? -1) === entier(p.adresse.registre))) { p.deja = true; break; }
    }
  }
  return { suggestion, points: points.slice(0, MAX_POINTS), resume };
}
export function pointsJson(doc) { const out = []; parcourir(doc, '', '', '', out); if (out.length === 1) out[0].seul = true; return out; }
function nomDans(el) { for (const k of ['Name', 'name', 'Nom', 'nom', 'Label', 'label', 'Libelle', 'libelle', 'Description']) if (typeof el[k] === 'string' && el[k].trim() !== '') return el[k].trim(); return ''; }
function inactif(el) { if (!objet(el) || Array.isArray(el)) return false; for (const k of ['Enable', 'enable', 'Enabled', 'enabled', 'Actif', 'actif']) if (k in el && (el[k] === 0 || el[k] === false || el[k] === '0')) return true; return false; }
function libelleCle(cle) {
  const k = cle.toLowerCase();
  if (LIBELLES[k]) return LIBELLES[k];
  const t = cle.replace(/(?<=[a-z0-9])(?=[A-Z])|[_-]+/g, ' ').trim();
  return t.slice(0, 1).toUpperCase() + t.slice(1);
}
export function uniteDe(cle) {
  const k = cle.toLowerCase();
  for (const [re, u] of [[/energ.*react|react.*energ/, 'kVArh'], [/energ|kwh/, 'kWh'], [/(puiss|power).*react|react/, 'VAr'], [/apparent/, 'VA'], [/puiss|power/, 'W'],
    [/volt|tension/, 'V'], [/current|courant|intens/, 'A'], [/freq/, 'Hz'], [/temp/, '°C'], [/humid/, '%']]) if (re.test(k)) return u;
  return '';
}
const natureDe = (cle) => (/energ|index|kwh|compteur|counter|totali/i.test(cle) ? 'compteur' : 'mesure');
const nombreJson = (v) => typeof v === 'number';
function parcourir(noeud, chemin, nom, suffixe, out) {
  if (out.length >= MAX_POINTS || !objet(noeud) || inactif(noeud)) return;
  const nomIci = (!Array.isArray(noeud) && nomDans(noeud)) || nom;
  if (Array.isArray(noeud)) {
    const objets = noeud.filter(e => objet(e) && !Array.isArray(e) && !inactif(e));
    const parent = (chemin.split('.').pop() || '').toLowerCase();
    const phases = noeud.length === 3 && /channel|phase|voie/.test(parent);
    const nomGroupe = nomIci || (objets.length ? nomDans(objets[0]) : '');
    if (objets.length >= 2) {
      const cles = new Map();
      for (const o of objets) for (const [k, v] of Object.entries(o)) if (nombreJson(v)) cles.set(k, (cles.get(k) ?? 0) + 1);
      for (const [k, n] of cles) {
        if (n < 2 || IGNORER.test(k) || !SOMMABLE.test(k) || NON_SOMMABLE.test(k)) continue;
        let somme = 0;
        for (const o of objets) if (nombreJson(o[k])) somme += o[k];
        out.push({ chemin: (chemin === '' ? '' : chemin + '.') + `*.${k}`, nom: ((nomGroupe ? `${nomGroupe} — ` : '') + libelleCle(k) + ' (total)').trim(),
          unite: uniteDe(k), nature: natureDe(k), valeur: arrondiA(somme, 4), total: true });
      }
    }
    noeud.forEach((e, i) => { if (!inactif(e)) parcourir(e, (chemin === '' ? '' : chemin + '.') + i, nomGroupe, phases ? 'L' + (i + 1) : String(i + 1), out); });
    return;
  }
  for (const [k, v] of Object.entries(noeud)) {
    const c = (chemin === '' ? '' : chemin + '.') + k;
    if (objet(v)) { parcourir(v, c, nomIci, suffixe, out); continue; }
    if (!nombreJson(v) || IGNORER.test(k)) continue;
    if (out.length >= MAX_POINTS) return;
    out.push({ chemin: c, nom: ((nomIci ? `${nomIci} — ` : '') + libelleCle(k) + (suffixe !== '' ? ` (${suffixe})` : '')).trim(), unite: uniteDe(k), nature: natureDe(k),
      valeur: Number.isInteger(v) ? v : arrondiA(v, 4) });
  }
}
/** Registres Modbus qui ressemblent à une tension ou une fréquence. */
export function pointsModbus(mb) {
  const r = mb.registres, out = [];
  const ajouter = (nom, reg, type, ordre, unite, coef, v) => out.push({ nom, code: `mb-${reg}-${type}` + (ordre !== 'ABCD' ? `-${ordre}` : ''), nature: 'mesure', unite,
    adresse: { table: mb.table, registre: reg, type, ordre }, valeur: arrondiA(v, 3), coche: false, coefficient: coef });
  for (const [ks, v] of Object.entries(r)) {
    const i = +ks;
    if (v >= 2100 && v <= 2550) ajouter(`Tension ? (registre ${i}, ×0,1)`, i, 'uint16', 'ABCD', 'V', 0.1, v / 10);
    else if (v >= 4950 && v <= 5050) ajouter(`Fréquence ? (registre ${i}, ×0,01)`, i, 'uint16', 'ABCD', 'Hz', 0.01, v / 100);
    if (r[i + 1] !== undefined) {
      for (const [ordre, [a, b]] of [['ABCD', [v, r[i + 1]]], ['CDAB', [r[i + 1], v]]]) {
        const d = new DataView(new ArrayBuffer(4)); d.setUint16(0, a); d.setUint16(2, b);
        const f = d.getFloat32(0);
        if (!Number.isFinite(f)) continue;
        if (f >= 200 && f <= 260) ajouter(`Tension ? (registres ${i}-${i + 1}, réel ${ordre})`, i, 'float32', ordre, 'V', 1, f);
        else if (f >= 49.5 && f <= 50.5) ajouter(`Fréquence ? (registres ${i}-${i + 1}, réel ${ordre})`, i, 'float32', ordre, 'Hz', 1, f);
      }
    }
    if (out.length >= 60) break;
  }
  return out;
}

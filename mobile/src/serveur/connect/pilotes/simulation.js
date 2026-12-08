// Porte api/connect/pilotes/Simulation.php : équipements fictifs calculés (démonstration,
// formation, essais) — aucune connexion réseau. Mêmes courbes que le serveur, à la
// seconde près (bruit déterministe par crc32).
import { PiloteBase, etape, enDefaut, valeurLue, nombre } from './base.js';
import { crc32 } from '../crc32.js';
import { booleen, arrondiA, dateHeure, maintenantTs, decoder } from '../connect.js';

export const PAS = 900;
const PAS_INTEGRATION = 300;
export const PROFILS = {
  temperature_exterieure: ['Température extérieure', '°C', 'mesure', null], temperature_interieure: ['Température intérieure', '°C', 'mesure', null],
  humidite: ['Humidité relative', '%', 'mesure', null], co2: ["Qualité de l'air (CO₂)", 'ppm', 'mesure', null],
  puissance: ['Puissance électrique appelée', 'kW', 'mesure', 600.0], index_electrique: ['Index électrique', 'kWh', 'compteur', 600.0],
  debit_eau: ["Débit d'eau", 'm³/h', 'mesure', 6.0], index_eau: ['Index eau', 'm³', 'compteur', 6.0], index_chaleur: ['Index chaleur (calories)', 'MWh', 'compteur', null],
  etat_chaudiere: ['Marche chaudière', '', 'etat', null], consigne: ['Consigne de chauffage', '°C', 'consigne', null],
};
const CHALEUR_PAR_DJU = 0.12;
const normes = new Map();
const D = (t) => new Date(t * 1000);
const heureDec = (t) => { const d = D(t); return d.getHours() + d.getMinutes() / 60; };
const isoJour = (t) => (D(t).getDay() + 6) % 7 + 1;
const jourAnnee = (t) => { const d = D(t); return Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(d.getFullYear(), 0, 1)) / 86400000); };
const ymd = (t) => dateHeure(t).slice(0, 10);
const tsLocal = (a, mo, j, h = 0, mi = 0, s = 0) => Math.floor(new Date(a, mo - 1, j, h, mi, s).getTime() / 1000);

export function description() {
  return {
    protocole: 'simulation', libelle: 'Simulateur intégré',
    resume: 'Équipements fictifs calculés par Larka : démonstration, formation, essais de règles et de relevés automatiques — sans matériel ni programme à lancer.',
    collecte: 'interrogation', port_defaut: null, intervalle_defaut: 300, hote: null, identifiant: null,
    champs: [
      { cle: 'historique_jours', libelle: 'Historique produit à la première lecture (jours)', type: 'nombre', defaut: 30, aide: "0 : aucun. Jusqu'à 400 jours, calculés en quelques secondes : courbes et relevés automatiques tout de suite disponibles." },
      { cle: 'occupation', libelle: 'Occupation du bâtiment', type: 'choix', defaut: 'bureaux', options: [['bureaux', 'Bureaux (lundi au vendredi, 8 h - 18 h)'], ['ecole', 'École (vacances scolaires, mercredi après-midi)'], ['continu', 'Continu (jour et nuit)']] },
      { cle: 'incidents', libelle: 'Incidents simulés (panne de chauffage, fuite, salle surpeuplée, classe confinée)', type: 'booleen', defaut: true },
    ],
    secrets: [],
    adresse: [
      { cle: 'profil', libelle: 'Grandeur simulée', type: 'choix', requis: true, defaut: 'temperature_interieure', options: Object.entries(PROFILS).map(([k, p]) => [k, p[0] + (p[1] !== '' ? ` (${p[1]})` : '')]) },
      { cle: 'conso_jour', libelle: 'Consommation moyenne par jour', type: 'nombre', aide: 'Index, puissance, débit : kWh, m³ ou MWh par jour (index chaleur : MWh par degré-jour). Vide : valeur type.' },
      { cle: 'index_initial', libelle: 'Index de départ', type: 'nombre', defaut: 0 },
      { cle: 'graine', libelle: 'Variante', type: 'nombre', defaut: 1, aide: 'Deux points du même profil et de variantes différentes ne suivent pas la même courbe.' },
    ],
    ecriture: true, decouverte: true,
  };
}
export const estCompteur = (p) => ['index_electrique', 'index_eau', 'index_chaleur'].includes(p);

export function bruit(graine, t, periode) {
  const k = Math.floor(t / periode);
  let f = (t - k * periode) / periode;
  f = f * f * (3 - 2 * f);
  const a = (crc32(`${graine}|${periode}|${k}`) / 4294967295) * 2 - 1, b = (crc32(`${graine}|${periode}|${k + 1}`) / 4294967295) * 2 - 1;
  return a + (b - a) * f;
}
export const incident = (graine, type, t, proba) => (crc32(`${graine}|${type}|${ymd(t)}`) % 10000) / 10000 < proba;
function vacancesScolaires(t) {
  const d = D(t), md = (d.getMonth() + 1) * 100 + d.getDate();
  return [[101, 103], [212, 226], [412, 426], [705, 831], [1019, 1102], [1220, 1231]].some(([a, b]) => md >= a && md <= b);
}
export function occupation(type, t) {
  const h = heureDec(t), j = isoJour(t);
  if (type === 'continu') return h >= 7 && h < 21 ? 1 : 0.6;
  if (type === 'ecole') {
    if (vacancesScolaires(t) || j >= 6) return 0;
    if (j === 3 && h >= 12) return 0;
    if (h >= 8 && h < 17) return 1;
    return (h >= 7 && h < 8) || (h >= 17 && h < 18.5) ? 0.4 : 0;
  }
  if (j >= 6) return 0;
  if (h >= 8 && h < 18) return 1;
  return (h >= 7 && h < 8) || (h >= 18 && h < 19) ? 0.5 : 0;
}
function norme(type, base, amp) {
  const k = `${type}:${base}:${amp}`;
  if (normes.has(k)) return normes.get(k);
  let s = 0, n = 0;
  const lundi = tsLocal(2024, 3, 4);
  for (let t = lundi; t < lundi + 7 * 86400; t += 900) { s += base + amp * occupation(type, t); n++; }
  normes.set(k, Math.max(0.01, s / n));
  return normes.get(k);
}
const formeChaleur = (type, t) => { const h = heureDec(t); if (h >= 5 && h < 9) return 1.8; return occupation(type, t) > 0 ? 1 : 0.6; };
function normeChaleur(type) {
  const k = `chaleur:${type}`;
  if (normes.has(k)) return normes.get(k);
  let s = 0, n = 0;
  const lundi = tsLocal(2024, 3, 4);
  for (let t = lundi; t < lundi + 7 * 86400; t += 900) { s += formeChaleur(type, t); n++; }
  normes.set(k, Math.max(0.01, s / n));
  return normes.get(k);
}
export function exterieure(site, t) {
  const doy = jourAnnee(t), h = heureDec(t);
  return 11.5 - 8.5 * Math.cos(2 * Math.PI * (doy - 20) / 365.25) + 4.0 * Math.sin(2 * Math.PI * (h - 9) / 24) + 3.0 * bruit(site + ':meteo', t, 6 * 3600);
}
export function moyenneJour(site, t) {
  const d = D(t), midi = tsLocal(d.getFullYear(), d.getMonth() + 1, d.getDate(), 12);
  return 11.5 - 8.5 * Math.cos(2 * Math.PI * (jourAnnee(t) - 20) / 365.25) + 3.0 * bruit(site + ':meteo', midi, 6 * 3600);
}
export function taux(m, t) {
  const occ = occupation(m.occupation, t), h = heureDec(t), doy = jourAnnee(t);
  switch (m.profil) {
    case 'puissance': case 'index_electrique': {
      const saison = 1 + 0.15 * Math.cos(2 * Math.PI * (doy - 15) / 365.25), forme = (0.4 + 1.6 * occ) / norme(m.occupation, 0.4, 1.6);
      return Math.max(0, m.cj / 24 * saison * forme * (1 + 0.06 * bruit(m.graine, t, 1800)));
    }
    case 'debit_eau': case 'index_eau': {
      const forme = (0.15 + 1.85 * occ) / norme(m.occupation, 0.15, 1.85);
      let v = m.cj / 24 * forme * (1 + 0.2 * bruit(m.graine, t, 1200));
      if (m.incidents && incident(m.graine, 'fuite', t, 0.03) && (h < 5 || h >= 22)) v += 0.25 * m.cj / 24;
      return Math.max(0, v);
    }
    case 'index_chaleur': {
      const dju = Math.max(0, 18 - moyenneJour(m.site, t));
      if (dju <= 0) return 0;
      if (m.incidents && incident(m.site, 'panne', t, 0.05) && h >= 5 && h < 13) return 0;
      return m.cj * dju / 24 * formeChaleur(m.occupation, t) / normeChaleur(m.occupation);
    }
  }
  return 0;
}
export function integrale(m, t1, t2) {
  if (t2 <= t1) return 0;
  let s = 0;
  for (let t = t1; t < t2; t += PAS_INTEGRATION) { const dt = Math.min(PAS_INTEGRATION, t2 - t); s += taux(m, Math.trunc(t + dt / 2)) * dt / 3600; }
  return s;
}
export function valeur(m, t) {
  const h = heureDec(t), occ = occupation(m.occupation, t), inc = m.incidents;
  switch (m.profil) {
    case 'temperature_exterieure': return exterieure(m.site, t);
    case 'temperature_interieure': {
      const tmoy = moyenneJour(m.site, t);
      if (inc && incident(m.site, 'panne', t, 0.05) && tmoy < 15 && h >= 5 && h < 13) return 15.2 + 0.4 * bruit(m.graine, t, 1800);
      if (tmoy < 15) return (occ > 0 ? m.consigne : 17.5) + 0.35 * bruit(m.graine, t, 2700);
      const v = 21 + 0.35 * (exterieure(m.site, t) - 15) + 0.8 * occ;
      return Math.max(19, Math.min(28.5, v + 0.3 * bruit(m.graine, t, 2700)));
    }
    case 'humidite': return 47 + 7 * bruit(m.graine, t, 10800) + 4 * occ;
    case 'co2': {
      let v = 420 + occ * (380 + 220 * (0.5 + 0.5 * bruit(m.graine, t, 1800)));
      v += occ * 220 * Math.max(0, 1 - Math.abs(h - 10.5) / 1.5) + occ * 160 * Math.max(0, 1 - Math.abs(h - 15) / 1.5);
      if (inc && m.occupation === 'ecole') { if (occ > 0 && h >= 13.5 && h < 16 && incident(m.graine, 'confinement', t, 0.10)) v = 1620 + 160 * bruit(m.graine, t, 900); }
      else if (inc && incident(m.graine, 'reunion', t, 0.12) && isoJour(t) <= 5 && h >= 18 && h < 21) v = 1380 + 140 * bruit(m.graine, t, 900);
      return v;
    }
    case 'puissance': case 'debit_eau': return taux(m, t);
    case 'etat_chaudiere': {
      if (moyenneJour(m.site, t) >= 15) return 0;
      if (inc && incident(m.site, 'panne', t, 0.05) && h >= 5 && h < 13) return 0;
      return occ > 0 || (h >= 5 && h < 8) ? 1 : 0;
    }
    case 'consigne': return m.consigne;
  }
  return 0;
}
export function modeleDe(connexion, adresse, pointId) {
  const profil = String(adresse.profil ?? '');
  let cj = nombre(adresse.conso_jour ?? null);
  const type = PROFILS[profil]?.[3] ?? null;
  if (profil === 'index_chaleur') cj = cj !== null && cj > 0 ? cj : CHALEUR_PAR_DJU;
  else if (cj === null || cj <= 0) cj = type ?? 0;
  const c = connexion.consigne;
  return { profil, cj, graine: `${parseInt(adresse.graine ?? 1, 10) || 0}:${pointId}`, site: `site:${parseInt(connexion.passerelle ?? 0, 10) || 0}`,
    occupation: ['bureaux', 'ecole', 'continu'].includes(connexion.occupation ?? '') ? connexion.occupation : 'bureaux',
    incidents: !!(connexion.incidents ?? true), consigne: (typeof c === 'number' || (typeof c === 'string' && c.trim() !== '' && !isNaN(c))) ? Number(c) : 20.5 };
}
const adresseDe = (p) => (p.Adresse !== null && typeof p.Adresse === 'object' ? p.Adresse : decoder(p.Adresse ?? ''));

export class PiloteSimulation extends PiloteBase {
  static description = description;
  async tester() { return [etape('simulateur', true, "Simulateur intégré prêt : aucune connexion réseau n'est utilisée.", 0)]; }
  async decouvrir() {
    const n = maintenantTs();
    return Object.entries(PROFILS).map(([k, p]) => {
      const adr = { profil: k, graine: 1 };
      return { nom: p[0], code: k, adresse: adr, unite: p[1], nature: p[2], valeur: estCompteur(k) ? null : arrondiA(valeur(this.modele(adr, 0), n), 2), ecriture: k === 'consigne' };
    });
  }
  async ecrire(point, v0) {
    if ((adresseDe(point).profil ?? '') !== 'consigne') return { ok: false, message: "Seule la consigne d'un simulateur se pilote." };
    const v = nombre(v0);
    if (v === null) return { ok: false, message: 'Valeur numérique attendue.' };
    const e = this.etat(); e.consigne = arrondiA(v, 2); this.ecrireEtat(e);
    return { ok: true, message: `Consigne appliquée au simulateur : ${String(arrondiA(v, 2)).replace('.', ',')} °C.` };
  }
  async lire(points) {
    const now = maintenantTs(), histo = Math.max(0, Math.min(400, parseInt(this.param('historique_jours', 0), 10) || 0));
    const out = {};
    for (const p of points) {
      const id = parseInt(p.Id, 10), a = adresseDe(p), profil = String(a.profil ?? '');
      if (!PROFILS[profil]) { out[id] = enDefaut('grandeur simulée inconnue'); continue; }
      const m = this.modele(a, id), coef = Number(p.Coefficient ?? 1) || 1, dec = Number(p.Decalage ?? 0);
      const tsDe = (s) => Math.floor(new Date(String(s).replace(' ', 'T')).getTime() / 1000);
      const derLecture = p.DerniereLecture ? tsDe(p.DerniereLecture) : null, derHisto = p.DernierEnregistrement ? tsDe(p.DernierEnregistrement) : null;
      let t = null, idx = null;
      if (derLecture && p.DerniereValeur !== null && p.DerniereValeur !== undefined && (p.DerniereQualite ?? '') !== 'mauvaise') { t = derLecture; idx = (Number(p.DerniereValeur) - dec) / coef; }
      let depart = null;
      if (!derLecture && !derHisto && histo > 0) depart = now - histo * 86400;
      else if (derHisto && (now - derHisto) > 2 * PAS) depart = derHisto;
      const serie = [];
      if (depart !== null) {
        depart = Math.min(now, Math.max(depart, now - 400 * 86400));
        let x = Math.floor(depart / PAS) * PAS + PAS;
        if (t === null) { t = x - PAS; idx = Number(a.index_initial ?? 0) || 0; }
        for (; x < now; x += PAS) {
          if (x <= t) continue;
          let v;
          if (estCompteur(profil)) { idx += integrale(m, t, x); t = x; v = idx; } else v = valeur(m, x);
          serie.push({ horodatage: dateHeure(x), valeur: arrondiA(v, 4), qualite: 'bonne' });
        }
      }
      let v;
      if (estCompteur(profil)) { if (t === null) { t = now; idx = Number(a.index_initial ?? 0) || 0; } if (now > t) idx += integrale(m, t, now); v = idx; }
      else v = valeur(m, now);
      out[id] = { ...valeurLue(arrondiA(v, 4), profil === 'etat_chaudiere' ? (v >= 0.5 ? 'marche' : 'arrêt') : null, 'bonne', dateHeure(now)), ...(serie.length ? { serie } : {}) };
    }
    return out;
  }
  modele(adresse, pointId) {
    return modeleDe({ passerelle: parseInt(this.c.Id ?? 0, 10) || 0, occupation: String(this.param('occupation', 'bureaux')), incidents: booleen(this.param('incidents', true)), consigne: this.etat().consigne ?? null }, adresse, pointId);
  }
  fichierEtat() { return `data/connect/simulation/${String(this.c._tenant ?? 'default').replace(/[^A-Za-z0-9_.-]/g, '_')}-${parseInt(this.c.Id ?? 0, 10) || 0}.json`; }
  etat() { const o = this.env.fichiers?.lire(this.fichierEtat()); const j = o ? decoder(new TextDecoder().decode(o)) : {}; return Array.isArray(j) ? {} : j; }
  ecrireEtat(e) { this.env.fichiers?.ecrire(this.fichierEtat(), new TextEncoder().encode(JSON.stringify(e))); }
}

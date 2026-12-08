// Porte api/connect/Detection.php : « qu'y a-t-il sur ce réseau que Larka sait raccorder ? »
// Depuis le téléphone, sur le Wi-Fi de l'entreprise : Modbus TCP, BACnet/IP (Who-Is),
// MQTT, interfaces web / API, dossiers CSV de l'app. Adresses internes seulement, lecture
// seule (poignées de main), budget de temps borné.
import { estIp, hoteValide, couper } from './connect.js';
import { ip2long, long2ip, interne, hoteUrl } from './batiments.js';
import * as Batiments from './batiments.js';
import { trameWhoIs, iAm, PiloteBacnet } from './pilotes/bacnet.js';
import { RACINE } from './pilotes/csv.js';

export const MAX_ADRESSES = 1024;
export const PROTOCOLES = ['modbus', 'bacnet', 'mqtt', 'rest', 'csv', 'ocpp'];
export const PORTS = { modbus: [502], bacnet: [47808], mqtt: [1883, 8883], rest: [80, 443, 8080, 8443] };
const PORTS_TLS = [443, 8443, 8883];
const PARALLELE = 96;          // un téléphone tient moins de connexions simultanées qu'un serveur
const INDICES_GTB = /niagara|desigo|sauter|ecostruxure|struxureware|schneider|trend|distech|wago|siemens|honeywell|metasys|johnson controls|delta controls|loytec|beckhoff|webvision|neuron|chirpstack|thingsboard|node-red|home assistant|lorawan|ocpp|supervis|gtb|gtc|bms|scada|hvac|cvc|chauffage|energy|énergie|compteur|meter/i;
const PORTS_EMPREINTE = { 135: 'windows', 139: 'windows', 445: 'windows', 3389: 'windows', 9100: 'imprimante', 631: 'imprimante', 515: 'imprimante', 62078: 'mobile', 548: 'mac' };
const SIGNATURES = {
  imprimante: /printer|imprimante|laserjet|officejet|deskjet|designjet|brother|epson|canon|kyocera|ricoh|xerox|lexmark|konica|bizhub|sharp mx|oki data|cups\b|ipp\b/i,
  nas: /synology|diskstation|\bdsm\b|qnap|truenas|freenas|readynas|asustor|unraid/i,
  box: /freebox|livebox|bbox|sfr box|fritz!?box|router|routeur|tp-?link|netgear|ubiquiti|unifi|mikrotik|routeros|openwrt|dd-wrt|draytek|zyxel|linksys|aruba|fortigate|fortinet|pfsense|opnsense|sophos|stormshield|meraki|access point|procurve/i,
  camera: /hikvision|dahua|axis communications|ip camera|caméra|webcam|network video|\bnvr\b|\bdvr\b|foscam|reolink|vivotek/i,
  windows: /microsoft-httpapi|microsoft-iis|iis windows|internet information services/i,
};
export const RAISONS = { windows: 'PC Windows sans protocole technique : un poste de travail, sans doute', imprimante: 'imprimante', nas: 'serveur de fichiers (NAS)',
  box: "box, routeur, pare-feu ou point d'accès Wi-Fi", camera: 'caméra ou enregistreur vidéo', mobile: 'téléphone ou tablette', mac: 'ordinateur Mac', page: 'page web sans API ni indice de GTB' };
const enc = new TextEncoder();
const z = (n) => String(n).padStart(2, '0');
const jourHeure = (t) => { const d = new Date(t * 1000); return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()} à ${z(d.getHours())}:${z(d.getMinutes())}`; };
const hp = (ip, port) => (ip.includes(':') ? `[${ip}]` : ip) + ':' + port;
const latin1 = (o) => Array.from(o, (b) => String.fromCharCode(b)).join('');
function texteDe(o) { try { return new TextDecoder('utf-8', { fatal: true }).decode(o); } catch (_) { return latin1(o); } }
const ENTITES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', ucirc: 'û', icirc: 'î', euro: '€', copy: '©', reg: '®' };
const entites = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (t, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITES[e.toLowerCase()] ?? t));

/** Adresses à sonder d'après une saisie libre : [adresses, erreurs]. */
export async function cibles(plage, max = MAX_ADRESSES, reseau = null) {
  const ips = new Set(), erreurs = [];
  const morceaux = String(plage).trim().split(/[\s,;]+/).filter(x => x !== '');
  if (!morceaux.length) return [[], ['Indiquez les adresses à parcourir, par exemple 192.168.20.0/24.']];
  const ajouter = (ip, saisie) => {
    if (!interne(ip)) { erreurs.push(`« ${saisie} » : ${ip} n'est pas une adresse du réseau interne (Larka ne parcourt pas Internet).`); return false; }
    ips.add(ip);
    if (ips.size > max) { erreurs.push(`Plus de ${max} adresses : réduisez la plage (un /22 au plus).`); return null; }
    return true;
  };
  externe: for (const m of morceaux) {
    let x;
    if ((x = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(m))) {
      const n = +x[2], base = ip2long(x[1]);
      if (base === false || n > 32) { erreurs.push(`« ${m} » : plage invalide.`); continue; }
      if (n < 22) { erreurs.push(`« ${m} » : plage trop large (${max} adresses au plus, soit un /22).`); continue; }
      const masque = n === 0 ? 0 : ((0xFFFFFFFF << (32 - n)) >>> 0);
      let debut = (base & masque) >>> 0, fin = (debut | (~masque >>> 0)) >>> 0;
      if (n <= 30) { debut++; fin--; }
      for (let i = debut; i <= fin; i++) { const r = ajouter(long2ip(i), m); if (r === null) break externe; if (r === false) continue externe; }
      continue;
    }
    if ((x = /^(\d{1,3}(?:\.\d{1,3}){3})-(\d{1,3}(?:\.\d{1,3}){3}|\d{1,3})$/.exec(m))) {
      const a = ip2long(x[1]);
      const b = x[2].includes('.') ? ip2long(x[2]) : (a === false ? false : (((a & 0xFFFFFF00) >>> 0) | +x[2]) >>> 0);
      if (a === false || b === false || b < a || (+x[2] > 255 && !x[2].includes('.'))) { erreurs.push(`« ${m} » : intervalle invalide.`); continue; }
      if (b - a + 1 > max) { erreurs.push(`« ${m} » : plus de ${max} adresses.`); continue; }
      for (let i = a; i <= b; i++) { const r = ajouter(long2ip(i), m); if (r === null) break externe; if (r === false) continue externe; }
      continue;
    }
    if (estIp(m)) { if (ajouter(m, m) === null) break; continue; }
    if (hoteValide(m)) {
      let ip = null;
      try { ip = reseau && reseau.resoudre ? await reseau.resoudre(m) : null; } catch (_) { ip = null; }
      if (!ip || !estIp(ip)) { erreurs.push(`« ${m} » : nom inconnu du serveur (DNS).`); continue; }
      if (ajouter(ip, m) === null) break;
      continue;
    }
    erreurs.push(`« ${m} » : ni une adresse, ni une plage, ni un nom.`);
  }
  return [[...ips], erreurs];
}

/** Sous-réseaux du téléphone (un /24 autour de chaque adresse), proposés dans l'écran. */
export async function suggestions(reseau) {
  const out = new Map();
  let ifs = [];
  try { ifs = reseau && reseau.interfaces ? await reseau.interfaces() : []; } catch (_) { ifs = []; }
  for (const i of ifs) {
    const ip = String(i.adresse ?? '');
    if (estIp(ip) !== 4 || ip.startsWith('127.') || !interne(ip)) continue;
    const m = ip2long(String(i.masque || '255.255.255.0')) || 0;
    let n = m.toString(2).split('').filter(c => c === '1').length;
    n = Math.max(22, Math.min(30, n || 24));
    if (n < 24) n = 24;
    const r = long2ip((ip2long(ip) & ((0xFFFFFFFF << (32 - n)) >>> 0)) >>> 0) + '/' + n;
    if (!out.has(r)) out.set(r, { plage: r, interface: String(i.nom ?? ''), adresse: ip });
  }
  return [...out.values()];
}

const equipement = (protocole, hote, port, nom, details, confiance, parametres = {}, identifiant = '', plus = {}) =>
  ({ protocole, hote, port, identifiant, nom: couper(nom.trim(), 120), details: couper(details.trim(), 400), confiance, parametres, ...plus });

/** Clé d'un équipement trouvé : la même pour « déjà raccordé » et pour « ignoré ». */
export function cle(t) {
  const p = String(t.protocole ?? '');
  if (p === 'csv') return 'csv|' + String(t.parametres?.dossier ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (p === 'ocpp') return 'ocpp|' + String(t.identifiant ?? '').toLowerCase();
  return `${p}|${String(t.hote ?? '').toLowerCase()}|${parseInt(t.port ?? 0, 10) || 0}`;
}
const rangIp = (ip) => { const l = ip2long(ip); return l === false ? 'z' + ip : String(l).padStart(10, '0'); };

/** Nature de la machine et raison d'écarter ce qui n'est pas un équipement technique. */
export function qualifier(t, ports) {
  const sig = String(t._signature ?? '');
  delete t._signature;
  let type = '';
  if (sig !== '') for (const [k, re] of Object.entries(SIGNATURES)) if (re.test(sig)) { type = k; break; }
  if (type === '') for (const k of ['imprimante', 'mobile', 'mac', 'windows']) if (ports[k]) { type = k; break; }
  t.machine = type;
  t.ecarte = null;
  if ((t.protocole ?? '') !== 'rest') {
    if (type === 'windows') t.details = String(t.details).trimEnd() + ' Sur un PC Windows : un PC relais (passerelle logicielle) ?';
    return;
  }
  if (['imprimante', 'nas', 'box', 'camera', 'mobile', 'mac'].includes(type)) t.ecarte = RAISONS[type];
  else if (type === 'windows' && (t.confiance ?? '') !== 'probable') t.ecarte = RAISONS.windows;
  else if ((t.confiance ?? '') === 'possible') t.ecarte = RAISONS.page;
  else if (type === 'windows') t.details = String(t.details).trimEnd() + ' Sur un PC Windows (serveur de supervision ?).';
}

export class Detection {
  /** budget, délais en secondes ; env : { reseau, fichiers }. */
  constructor(env, budget = 90.0, delaiTcp = 1.0, delaiReponse = 1.5) {
    this.env = env;
    this.fin = Date.now() + Math.max(5.0, Math.min(170.0, budget)) * 1000;
    this.delaiTcp = Math.max(0.2, Math.min(5.0, delaiTcp));
    this.delaiReponse = Math.max(0.3, Math.min(5.0, delaiReponse));
    this.stats = { adresses: 0, sondes_tcp: 0, ports_ouverts: 0, whois: 0 };
  }
  get reseau() { if (!this.env.reseau) throw new Error("Pas d'accès au réseau sur cet appareil."); return this.env.reseau; }
  statistiques() { return this.stats; }
  tempsEcoule() { return Date.now() > this.fin; }

  async detecter(ips, protocoles, demandes = {}) {
    protocoles = PROTOCOLES.filter(p => protocoles.includes(p));
    this.stats.adresses = ips.length;
    const ports = this.ports(demandes, ips.length);
    const trouves = [];
    if (protocoles.includes('bacnet') && ips.length) trouves.push(...await this.bacnet(ips, ports.bacnet));
    const protoDe = new Map();
    for (const p of ['modbus', 'mqtt', 'rest']) if (protocoles.includes(p)) for (const port of ports[p]) { if (!protoDe.has(port)) protoDe.set(port, []); protoDe.get(port).push(p); }
    const liste = [];
    for (const ip of ips) for (const port of protoDe.keys()) liste.push([ip, port]);
    const ouverts = liste.length ? await this.ouvertsTcp(liste) : [];
    this.stats.ports_ouverts = ouverts.length;
    for (const [ip, port] of ouverts) {
      if (Date.now() > this.fin) break;
      for (const p of protoDe.get(port)) {
        const r = p === 'modbus' ? await this.sondeModbus(ip, port) : p === 'mqtt' ? await this.sondeMqtt(ip, port) : await this.sondeHttp(ip, port);
        if (r) { trouves.push(r); break; }
      }
    }
    const machines = await this.empreintes(trouves);
    for (const t of trouves) qualifier(t, machines[t.hote ?? ''] ?? {});
    if (protocoles.includes('csv')) trouves.push(...dossiersCsv(this.env.fichiers));
    trouves.sort((a, b) => { const x = [rangIp(a.hote ?? ''), a.port ?? 0, a.protocole], y = [rangIp(b.hote ?? ''), b.port ?? 0, b.protocole];
      for (let i = 0; i < 3; i++) { if (x[i] < y[i]) return -1; if (x[i] > y[i]) return 1; } return 0; });
    return trouves;
  }
  async empreintes(trouves) {
    const ips = new Set();
    for (const t of trouves) { const ip = String(t.hote ?? ''); if (estIp(ip)) ips.add(ip); }
    if (!ips.size || this.fin - Date.now() < 2000) return {};
    const liste = [];
    for (const ip of ips) for (const port of Object.keys(PORTS_EMPREINTE)) liste.push([ip, +port]);
    const out = {};
    for (const [ip, port] of await this.ouvertsTcp(liste)) (out[ip] ??= {})[PORTS_EMPREINTE[port]] = true;
    return out;
  }
  ports(demandes, adresses = MAX_ADRESSES) {
    const max = Math.max(8, Math.min(64, Math.floor(8 * MAX_ADRESSES / Math.max(1, adresses))));
    const out = {};
    for (const [p, defaut] of Object.entries(PORTS)) {
      const d = demandes && typeof demandes === 'object' ? demandes[p] : undefined;
      const liste = [...new Set((Array.isArray(d) ? d : d === undefined || d === null ? [] : Object.values(typeof d === 'object' ? d : [d])).map(x => parseInt(x, 10) || 0).filter(x => x > 0 && x < 65536))];
      out[p] = liste.length ? liste.slice(0, max) : defaut;
    }
    return out;
  }
  /** Ports TCP ouverts parmi les cibles, PARALLELE connexions à la fois. */
  async ouvertsTcp(liste) {
    const ouverts = [];
    let i = 0;
    const travailleur = async () => {
      while (i < liste.length && Date.now() < this.fin) {
        const [ip, port] = liste[i++];
        this.stats.sondes_tcp++;
        try {
          const s = await this.reseau.tcp(ip, port, { delai: Math.min(this.delaiTcp * 1000, Math.max(1, this.fin - Date.now())) });
          ouverts.push([ip, port, i]);
          s.fermer().catch(() => {});
        } catch (_) { /* fermé, filtré ou absent */ }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLELE, liste.length) }, travailleur));
    return ouverts.sort((a, b) => a[2] - b[2]).map(([ip, port]) => [ip, port]);
  }
  async ouvrir(ip, port, tls = false, verifier = false) {
    try { return await this.reseau.tcp(ip, port, { delai: (this.delaiTcp + (tls ? 1.0 : 0)) * 1000, tls, ignorerCertificat: !verifier }); } catch (_) { return null; }
  }

  async sondeModbus(ip, port) {
    let f = await this.ouvrir(ip, port);
    if (!f) return null;
    const requete = async (tid, unite, pdu) => {
      try { await f.ecrire(Uint8Array.from([tid >> 8, tid & 255, 0, 0, (pdu.length + 1) >> 8, (pdu.length + 1) & 255, unite, ...pdu])); } catch (_) { return null; }
      const ech = Date.now() + this.delaiReponse * 1000;
      const h = await f.lireExact(7, ech);
      if (h === null) return null;
      const tidR = (h[0] << 8) | h[1], proto = (h[2] << 8) | h[3], len = (h[4] << 8) | h[5];
      if (proto !== 0 || len < 2 || len > 260) return { invalide: true };
      const corps = await f.lireExact(len - 1, ech);
      if (corps === null || tidR !== tid) return { invalide: true };
      return { pdu: corps };
    };
    let unite = 1;
    let r = await requete(0x4C31, 1, [0x03, 0, 0, 0, 1]);
    if (r === null) {
      await f.fermer(); f = await this.ouvrir(ip, port);
      if (!f) return null;
      unite = 255;
      r = await requete(0x4C32, 255, [0x03, 0, 0, 0, 1]);
    }
    if (r === null || r.invalide) {
      await f.fermer();
      return port === 502 ? equipement('modbus', ip, port, `Équipement Modbus ${ip}`, "Port 502 ouvert, mais aucune réponse Modbus à l'unit id 1 ni 255.", 'possible', { unite_defaut: 1 }) : null;
    }
    const fc = r.pdu[0], ex = r.pdu.length > 1 ? r.pdu[1] : 0;
    let detail = (fc & 0x80)
      ? `Répond en Modbus TCP (unit id ${unite}, exception 0x${ex.toString(16).toUpperCase().padStart(2, '0')}${ex === 0x0B ? ' : passerelle, aucun esclave derrière ce numéro' : ''}).`
      : `Répond en Modbus TCP (unit id ${unite}, registre 0 lu).`;
    const id = {};
    const ri = await requete(0x4C33, unite, [0x2B, 0x0E, 0x01, 0x00]);
    if (ri && ri.pdu && ri.pdu[0] === 0x2B && ri.pdu.length >= 7) {
      const b = ri.pdu, nb = b[6];
      let pos = 7;
      for (let k = 0; k < nb && pos + 2 <= b.length; k++) { const oid = b[pos], len = b[pos + 1]; id[oid] = latin1(b.subarray(pos + 2, pos + 2 + len)).trim(); pos += 2 + len; }
    }
    await f.fermer();
    const ident = `${id[0] ?? ''} ${id[1] ?? ''}`.trim();
    if (ident !== '') detail += ` ${ident}` + (id[2] ? ` (${id[2]})` : '') + '.';
    return equipement('modbus', ip, port, (ident !== '' ? ident : 'Équipement Modbus') + ` — ${ip}`, detail, 'sure', { unite_defaut: unite }, '', { fabricant: id[0] ?? '', modele: id[1] ?? '' });
  }

  async sondeMqtt(ip, port) {
    const tls = PORTS_TLS.includes(port);
    const f = await this.ouvrir(ip, port, tls);
    if (!f) return null;
    const chaine = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
    const alea = [...crypto.getRandomValues(new Uint8Array(3))].map(x => x.toString(16).padStart(2, '0')).join('');
    const corps = [...chaine('MQTT'), 0x04, 0x02, 0, 10, ...chaine('larka-detection-' + alea)];
    let rep = null;
    try { await f.ecrire(Uint8Array.from([0x10, corps.length, ...corps])); rep = await f.lireExact(4, Date.now() + this.delaiReponse * 1000); } catch (_) { rep = null; }
    if (rep !== null && rep[0] === 0x20) { try { await f.ecrire(Uint8Array.from([0xE0, 0])); } catch (_) { /* rien */ } }
    await f.fermer();
    if (rep === null || rep[0] !== 0x20 || rep[1] !== 2) return null;
    const code = rep[3];
    const etat = code === 0 ? 'ouvert (sans identifiants)' : [4, 5].includes(code) ? 'protégé : identifiant et mot de passe requis' : `répond (code de refus ${code})`;
    return equipement('mqtt', ip, port, `Broker MQTT — ${ip}`, `Broker MQTT ${etat}` + (tls ? ', chiffré (TLS).' : '.'), 'sure', { tls, verifier_certificat: false }, '', { identifiants_requis: [4, 5].includes(code) });
  }

  async sondeHttp(ip, port) {
    const tls = PORTS_TLS.includes(port);
    let verifie = true;
    let f = tls ? await this.ouvrir(ip, port, true, true) : await this.ouvrir(ip, port);
    if (!f && tls) { verifie = false; f = await this.ouvrir(ip, port, true, false); }
    if (!f) return null;
    const morceaux = [];
    let taille = 0;
    try {
      await f.ecrire(enc.encode(`GET / HTTP/1.1\r\nHost: ${hp(ip, port)}\r\nUser-Agent: Larka-Connect-Detection\r\nAccept: application/json, text/html;q=0.8, */*;q=0.5\r\nConnection: close\r\n\r\n`));
      const ech = Date.now() + this.delaiReponse * 1000;
      while (taille < 16384 && Date.now() < ech) {
        const limite = Math.min(ech, Date.now() + 200);
        const m = await f.lireQuelconque(limite);
        if (m === null) {
          if (Date.now() < limite - 5) break;                                  // fermée par l'autre bout
          const t = latin1(concat(morceaux));
          if (t.includes('\r\n\r\n') && taille > 2048) break;
          continue;
        }
        morceaux.push(m); taille += m.length;
      }
    } catch (_) { /* réponse partielle */ }
    await f.fermer();
    const brutO = concat(morceaux), brut = latin1(brutO);
    const st = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(brut);
    if (!st) return null;
    const code = +st[1];
    const coupe = brut.indexOf('\r\n\r\n');
    const entetes = coupe < 0 ? brut : brut.slice(0, coupe);
    const corps = coupe < 0 ? '' : texteDe(brutO.subarray(coupe + 4));
    const h = (nom) => { const m = new RegExp('^' + nom + ':\\s*(.+)$', 'mi').exec(entetes); return m ? m[1].trim() : ''; };
    const serveur = h('Server'), type = h('Content-Type').toLowerCase(), auth = h('WWW-Authenticate');
    const mt = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(corps);
    let titre = mt ? entites(mt[1].replace(/<[^>]*>/g, '')).trim() : '';
    titre = couper(titre.replace(/\s+/gu, ' '), 80);
    const json = type.includes('json');
    const indices = INDICES_GTB.test(serveur + ' ' + titre + ' ' + couper(corps, 4000));
    const base = `${tls ? 'https' : 'http'}://${hp(ip, port)}`;
    const quoi = json ? 'API JSON' : 'Interface web';
    const nom = (titre !== '' ? titre : (serveur !== '' ? serveur : quoi)) + ` — ${ip}` + ([80, 443].includes(port) ? '' : `:${port}`);
    const detail = `${quoi} (HTTP ${code}` + (serveur !== '' ? `, ${serveur}` : '') + ')' + (titre !== '' ? ` « ${titre} »` : '')
      + (auth !== '' || code === 401 ? ' — authentification demandée' : '') + (tls && !verifie ? ' — certificat non reconnu (auto-signé ?)' : '') + '.';
    return equipement('rest', ip, port, nom, detail, json || indices ? 'probable' : 'possible',
      { url_base: base, verifier_certificat: verifie, auth: auth.toLowerCase().startsWith('bearer') ? 'bearer' : (auth !== '' || code === 401 ? 'basic' : 'aucune') },
      '', { json, _signature: serveur + ' ' + titre + ' ' + auth });
  }

  /** Who-Is à chaque adresse et en diffusion sur chaque sous-réseau ; I-Am recueillis ; identité lue. */
  async bacnet(ips, ports) {
    const voulues = new Set(ips), diffusions = new Set();
    for (const ip of ips) if (estIp(ip) === 4 && !ip.startsWith('127.')) diffusions.add(long2ip((ip2long(ip) | 0xFF) >>> 0));
    const quiEst = trameWhoIs(false), quiEstDiffuse = trameWhoIs(true);
    const reponses = new Map();
    let s;
    try { s = await this.reseau.udp({ diffusion: true }); } catch (_) { return []; }
    const lire = async (jusqua) => {
      for (;;) {
        const r = await s.recevoir(jusqua);
        if (!r) return;
        if (!r.octets) continue;
        const num = iAm(r.octets);
        if (num !== null && voulues.has(r.hote)) reponses.set(`${r.hote}|${r.port}`, [r.hote, r.port, num]);
      }
    };
    try {
      let k = 0;
      for (const port of ports) {
        for (const b of diffusions) { try { await s.envoyer(b, port, quiEstDiffuse); } catch (_) { /* diffusion refusée */ } this.stats.whois++; }
        for (const ip of ips) {
          if (estIp(ip) !== 4) continue;
          try { await s.envoyer(ip, port, quiEst); } catch (_) { /* injoignable */ }
          this.stats.whois++;
          if (++k % 64 === 0) await lire(Date.now() + 2);
        }
      }
      await lire(Math.min(this.fin, Date.now() + 2000));
    } finally { await s.fermer(); }
    const out = [];
    for (const [ip, port, num] of reponses.values()) {
      let id = { nom: '', fabricant: '', modele: '', emplacement: '' };
      if (Date.now() < this.fin) {
        try {
          const p = new PiloteBacnet({ Id: 0, Nom: 'détection', Protocole: 'bacnet', Hote: ip, Port: port, Identifiant: String(num), params: { delai_secondes: this.delaiReponse }, secret: {} }, this.env);
          id = await p.identite();
          await p.fermer();
        } catch (_) { /* l'I-Am suffit */ }
      }
      const fab = `${id.fabricant ?? ''} ${id.modele ?? ''}`.trim();
      const nom = (id.nom ?? '') !== '' ? id.nom : `Automate BACnet n° ${num}`;
      const empl = String(id.emplacement ?? '').trim();
      out.push(equipement('bacnet', ip, port, `${nom} — ${ip}`, `Automate BACnet/IP n° ${num}` + (fab !== '' ? ` — ${fab}` : '') + '.' + (empl !== '' ? ` Emplacement : ${empl}.` : ''),
        'sure', {}, String(num), { fabricant: id.fabricant ?? '', modele: id.modele ?? '', emplacement: empl }));
    }
    return out;
  }
}
function concat(l) { const t = l.reduce((n, x) => n + x.length, 0), o = new Uint8Array(t); let k = 0; for (const x of l) { o.set(x, k); k += x.length; } return o; }

/** Dossiers (racine des imports de l'app, deux niveaux dessous) qui contiennent des fichiers CSV. */
export function dossiersCsv(fichiers) {
  if (!fichiers) return [];
  const parDossier = new Map();
  for (const c of fichiers.lister(RACINE + '/')) {
    const d = c.slice(0, c.lastIndexOf('/')), prof = d.split('/').length - RACINE.split('/').length;
    if (prof > 2 || !/\.csv$/i.test(c) || !/\.(csv|CSV)$/.test(c)) continue;
    if (!parDossier.has(d)) parDossier.set(d, []);
    parDossier.get(d).push(c);
  }
  const out = [];
  for (const d of [...parDossier.keys()].sort().slice(0, 200)) {
    const liste = parDossier.get(d);
    const recent = Math.max(...liste.map(c => Math.floor((fichiers.modifie ? fichiers.modifie(c) ?? Date.now() : Date.now()) / 1000)));
    out.push(equipement('csv', '', null, 'Exports CSV — ' + d.split('/').pop(), `${liste.length} fichier(s) CSV, le plus récent du ${jourHeure(recent)} (${d}).`, 'probable', { dossier: d }, '', { dossier: d }));
  }
  return out;
}

/** Ce qui est déjà raccordé, et le bâtiment deviné. */
export function rapprocher(trouves, passerelles, batiments = null, cible = null) {
  const parCle = new Map(), batParReseau = new Map();
  const reseau24 = (ip) => long2ip((ip2long(ip) & 0xFFFFFF00) >>> 0);
  for (const pa of passerelles) {
    const prm = pa.Parametres && typeof pa.Parametres === 'object' ? pa.Parametres : {};
    const proto = String(pa.Protocole);
    let hote = String(pa.Hote ?? '').toLowerCase(), port = parseInt(pa.Port ?? 0, 10) || 0;
    if (proto === 'rest') {
      const m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d+))?/i.exec(String(prm.url_base ?? ''));
      if (m && m[2]) { hote = m[2].replace(/^\[|\]$/g, '').toLowerCase(); port = m[3] ? +m[3] : (m[1].toLowerCase() === 'https' ? 443 : 80); }
    }
    if (proto === 'csv') parCle.set('csv|' + String(prm.dossier ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''), parseInt(pa.Id, 10));
    else if (proto === 'ocpp') parCle.set('ocpp|' + String(pa.Identifiant ?? '').toLowerCase(), parseInt(pa.Id, 10));
    else if (hote !== '') parCle.set(`${proto}|${hote}|${port}`, parseInt(pa.Id, 10));
    const ip = estIp(hote) === 4 ? hote : '';
    if (ip !== '' && parseInt(pa.BatimentId ?? 0, 10)) { const r = reseau24(ip); if (!batParReseau.has(r)) batParReseau.set(r, new Set()); batParReseau.get(r).add(parseInt(pa.BatimentId, 10)); }
  }
  for (const t of trouves) {
    t.deja = parCle.get(cle(t)) ?? null;
    if (batiments !== null) {
      const g = Batiments.deviner(t, batiments);
      t.batimentId = g.id; t.batimentPar = g.par;
      if (t.batimentId === null && cible !== null) { t.batimentId = cible; t.batimentPar = 'cible'; }
      continue;
    }
    const bats = (t.hote ?? '') !== '' && estIp(t.hote) === 4 ? [...(batParReseau.get(reseau24(t.hote)) ?? [])] : [];
    t.batimentId = bats.length === 1 ? bats[0] : null;
    t.batimentPar = t.batimentId ? 'appris' : null;
  }
  return trouves;
}
export { hoteUrl };

// Porte api/connect/pilotes/Mqtt.php : MQTT 3.1.1 (capteurs radio LoRaWAN, passerelles IoT).
//
// Larka se connecte à chaque collecte avec une SESSION PERSISTANTE (clean session = 0,
// identifiant client stable) et un abonnement en QoS 1 : le broker garde les messages
// entre deux passages et les remet tous, chacun avec son horodatage.
import { PiloteBase, etape, ms, enDefaut, valeurLue, nombre } from './base.js';
import { booleen, suivreChemin, sommeSiListe, tempsTexte, dateHeure, maintenant } from '../connect.js';

const enc = new TextEncoder(), dec = new TextDecoder();
const u8 = (...l) => { const t = l.reduce((n, x) => n + x.length, 0), o = new Uint8Array(t); let k = 0; for (const x of l) { o.set(x, k); k += x.length; } return o; };
const n16 = (v) => Uint8Array.from([(v >> 8) & 0xFF, v & 0xFF]);
function longueur(n) { const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; o.push(b); } while (n > 0); return Uint8Array.from(o); }
const chaine = (s) => { const b = typeof s === 'string' ? enc.encode(s) : s; return u8(n16(b.length), b); };
const objet = (v) => v !== null && typeof v === 'object';
/** (string)$v de PHP pour une valeur JSON décodée. */
const enTexte = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : objet(v) ? 'Array' : String(v));
/** basename() de PHP (séparateur « / »). */
const basename = (s) => { const t = s.replace(/\/+$/, ''); return t === '' ? (s.startsWith('/') ? '' : '') : t.slice(t.lastIndexOf('/') + 1); };
/** json_decode($m, true) : [valeur, erreur ?]. */
function decoder(m) { try { return [JSON.parse(m), false]; } catch (_) { return [null, true]; } }
const filtrerSegments = (txt) => String(txt).split(/[\r\n,]+/);

/** Un filtre MQTT (« + », « # ») correspond-il au sujet ? */
export function correspond(filtre, sujet) {
  if (filtre === sujet || filtre === '#') return true;
  const f = filtre.split('/'), s = sujet.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= s.length) return false;
    if (f[i] !== '+' && f[i] !== s[i]) return false;
  }
  return f.length === s.length;
}

/** Valeur et horodatage d'un message pour un point, ou null s'il ne le concerne pas. */
export function extraire(adresse, sujet, message, recu) {
  const filtre = String(adresse.sujet ?? '').trim();
  if (filtre === '' || !correspond(filtre, sujet)) return null;
  const [doc, erreur] = decoder(message);
  const fc = String(adresse.filtre_chemin ?? '').trim();
  if (fc !== '') {
    if (!objet(doc)) return null;
    if (enTexte(suivreChemin(doc, fc)) !== enTexte(adresse.filtre_valeur ?? '')) return null;
  }
  const chemin = String(adresse.chemin ?? '').trim();
  let brut = chemin === '' ? (objet(doc) ? null : (!erreur ? doc : message)) : (objet(doc) ? sommeSiListe(suivreChemin(doc, chemin)) : null);
  if (brut === undefined) brut = null;
  if (brut === null && chemin !== '') return null;
  let horo = recu;
  const hc = String(adresse.horodatage_chemin ?? '').trim();
  if (hc !== '' && objet(doc)) {
    const h = suivreChemin(doc, hc);
    const num = typeof h === 'number' || (typeof h === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(h));
    if (num) { const f = parseFloat(h); horo = dateHeure(Math.trunc(f > 1e11 ? f / 1000 : f)); }
    else if (typeof h === 'string') { const t = tempsTexte(h); if (t !== null) horo = dateHeure(t); }
  }
  if (typeof brut === 'boolean') brut = brut ? 1 : 0;
  const scal = ['string', 'number', 'boolean'].includes(typeof brut);
  const v = nombre(scal ? brut : null);
  const txt = v === null && scal ? enTexte(brut) : null;
  return { valeur: v, texte: txt, horodatage: horo };
}

/** Champs numériques (ou booléens) d'un message, en chemins « a.b.c » (ordre conservé). */
function feuilles(doc, prefixe = '', prof = 0, out = new Map()) {
  const paires = Array.isArray(doc) ? doc.map((v, i) => [String(i), v]) : Object.entries(doc);
  for (const [k, v] of paires) {
    const chemin = prefixe === '' ? k : `${prefixe}.${k}`;
    if (objet(v) && prof < 3) feuilles(v, chemin, prof + 1, out);
    else if ((typeof v === 'number' || typeof v === 'boolean') && !out.has(chemin)) out.set(chemin, typeof v === 'boolean' ? (v ? 1 : 0) : v);
  }
  return out;
}
function uniteDevinee(c) {
  for (const [k, u] of [['_m3', 'm³'], ['m3', 'm³'], ['_lh', 'L/h'], ['kwh', 'kWh'], ['_kw', 'kW'], ['pct', '%'], ['temp', '°C'], ['humid', '%HR']]) if (c.toLowerCase().includes(k)) return u;
  return '';
}
function natureDevinee(c) {
  c = c.toLowerCase();
  if (['alarme', 'alarm', 'fuite', 'leak'].some(x => c.includes(x))) return 'alarme';
  if (['index', 'total', 'kwh'].some(x => c.includes(x))) return 'compteur';
  return 'mesure';
}
async function sha1Hex(texte) { const h = new Uint8Array(await crypto.subtle.digest('SHA-1', enc.encode(texte))); return [...h].map(x => x.toString(16).padStart(2, '0')).join(''); }

export class PiloteMqtt extends PiloteBase {
  static description() {
    return {
      protocole: 'mqtt', libelle: 'MQTT',
      resume: 'Capteurs radio (LoRaWAN via un serveur réseau), passerelles IoT, compteurs communicants.',
      collecte: 'abonnement', port_defaut: 1883, intervalle_defaut: 60,
      hote: { libelle: 'Adresse du broker', requis: true },
      identifiant: { libelle: 'Identifiant client MQTT', requis: false, aide: 'Vide : Larka en choisit un, stable, pour que le broker garde les messages entre deux collectes.' },
      champs: [
        { cle: 'sujets', libelle: 'Sujets à suivre (un par ligne)', type: 'texte_long', defaut: '', aide: 'Filtres MQTT, « + » et « # » acceptés, ex. larka/eau/+/up. Vide : les sujets des points suffisent.' },
        { cle: 'tls', libelle: 'Connexion chiffrée (TLS)', type: 'booleen', defaut: false },
        { cle: 'verifier_certificat', libelle: 'Vérifier le certificat du broker', type: 'booleen', defaut: true },
        { cle: 'session_persistante', libelle: 'Session persistante (aucun message perdu)', type: 'booleen', defaut: true },
        { cle: 'attente_secondes', libelle: 'Écoute après le dernier message (s)', type: 'nombre', defaut: 1.5 },
      ],
      secrets: [{ cle: 'utilisateur', libelle: 'Utilisateur', type: 'texte' }, { cle: 'mot_de_passe', libelle: 'Mot de passe', type: 'secret' }],
      adresse: [
        { cle: 'sujet', libelle: 'Sujet', type: 'texte', requis: true, aide: 'Ex. larka/eau/70B3D5E75E000101/up' },
        { cle: 'chemin', libelle: 'Chemin de la valeur dans le message', type: 'texte', aide: 'Ex. index_m3 ou data.temperature. Vide : le message entier est la valeur.' },
        { cle: 'filtre_chemin', libelle: 'Filtrer sur le champ', type: 'texte', aide: 'Facultatif, ex. devEUI.' },
        { cle: 'filtre_valeur', libelle: 'Valeur attendue', type: 'texte' },
        { cle: 'horodatage_chemin', libelle: "Chemin de l'horodatage", type: 'texte', aide: 'Facultatif, ex. horodatage. Vide : heure de réception.' },
        { cle: 'sujet_ecriture', libelle: "Sujet d'écriture", type: 'texte' },
        { cle: 'gabarit', libelle: 'Message écrit', type: 'texte', aide: '{valeur} est remplacé, ex. {"consigne": {valeur}}' },
      ],
      ecriture: true, decouverte: true,
    };
  }
  constructor(c, env) { super(c, env); this.flux = null; this.paquetId = 0; this.sessionPresente = null; this.enAttente = []; }

  async fermer() {
    if (this.flux) { const f = this.flux; this.flux = null; try { await f.ecrire(Uint8Array.from([0xE0, 0x00])); } catch (_) { /* déjà coupé */ } await f.fermer(); }
  }
  async envoyer(type, corps) {
    if (!this.flux) return false;
    try { await this.flux.ecrire(u8([type], longueur(corps.length), corps)); return true; } catch (_) { return false; }
  }
  /** Paquet complet : [type, drapeaux, corps] ou null (délai). Échéances en ms (Date.now()). */
  async recevoir(echeance) {
    const e = await this.flux.lireExact(1, echeance);
    if (e === null) return null;
    let mult = 1, len = 0;
    for (let i = 0; i < 4; i++) {
      const b = await this.flux.lireExact(1, echeance);
      if (b === null) return null;
      len += (b[0] & 0x7F) * mult;
      if ((b[0] & 0x80) === 0) break;
      mult *= 128;
    }
    const corps = len > 0 ? await this.flux.lireExact(len, echeance + 2000) : new Uint8Array(0);
    if (corps === null) return null;
    return [e[0] >> 4, e[0] & 0x0F, corps];
  }

  /** Identifiant propre à CET appareil, à l'organisation et à la connexion (23 caractères au plus) :
   *  le serveur Larka et un téléphone branchés sur le même broker ne se volent pas leurs messages. */
  async identifiantClient(suffixe = '') {
    const id = String(this.c.Identifiant ?? '').trim();
    if (id !== '') return id + suffixe;
    const f = this.env.fichiers, CHEMIN = 'data/connect/appareil.id';
    let graine = f && f.lire(CHEMIN) ? dec.decode(f.lire(CHEMIN)).trim() : '';
    if (graine === '') { graine = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join(''); if (f) f.ecrire(CHEMIN, enc.encode(graine)); }
    const inst = (await sha1Hex('mobile|' + graine)).slice(0, 4);
    const tenant = (String(this.c._tenant ?? 'default').replace(/[^a-z0-9]/gi, '') || 'x').slice(0, 8);
    return `lk${inst}-${tenant}-${parseInt(this.c.Id ?? 0, 10) || 0}`.slice(0, 23 - suffixe.length) + suffixe;
  }

  /** Connexion + CONNACK : liste d'étapes, la dernière en échec si la connexion n'aboutit pas. */
  async connecter(persistante, suffixe = '') {
    const etapes = [];
    const tls = booleen(this.param('tls', false)), verif = booleen(this.param('verifier_certificat', true));
    const [f, e] = await this.ouvrirTcp(this.hote(), this.port(tls ? 8883 : 1883), tls, !verif);
    etapes.push(e);
    if (!f) return etapes;
    this.flux = f;
    const user = this.secretVal('utilisateur'), mdp = this.secretVal('mot_de_passe');
    const flags = (persistante ? 0x00 : 0x02) | (user !== '' ? 0x80 : 0) | (mdp !== '' ? 0x40 : 0);
    const corps = u8(chaine('MQTT'), [0x04, flags], n16(60), chaine(await this.identifiantClient(suffixe)), user !== '' ? chaine(user) : [], mdp !== '' ? chaine(mdp) : []);
    const t0 = performance.now();
    await this.envoyer(0x10, corps);
    const rep = await this.recevoir(Date.now() + this.delaiReponse * 1000);
    if (rep === null || rep[0] !== 2) {
      etapes.push(etape('protocole', false, 'Le port répond, mais pas en MQTT (aucun CONNACK).', ms(t0)));
      await this.fermer();
      return etapes;
    }
    const code = rep[2].length > 1 ? rep[2][1] : 0xFF;
    this.sessionPresente = ((rep[2].length ? rep[2][0] : 0) & 1) ? 'oui' : 'non';
    const textes = { 1: 'version de protocole refusée', 2: 'identifiant client refusé', 3: 'service MQTT indisponible', 4: 'identifiant ou mot de passe incorrect', 5: 'connexion non autorisée' };
    if (code !== 0) {
      etapes.push(etape([4, 5].includes(code) ? 'droits' : 'protocole', false, `Broker MQTT : ${textes[code] ?? `refus (code ${code})`}.`, ms(t0)));
      const fl = this.flux; this.flux = null; await fl.fermer();
      return etapes;
    }
    etapes.push(etape('protocole', true, 'Broker MQTT joint' + (persistante ? ' (session persistante' + (this.sessionPresente === 'oui' ? ' retrouvée' : ' créée') + ')' : '') + '.', ms(t0)));
    return etapes;
  }

  /** Abonnements : [filtres acceptés, filtres refusés]. */
  async abonner(filtres) {
    filtres = [...new Set(filtres.map(f => f.trim()).filter(f => f !== ''))];
    if (!filtres.length) return [[], []];
    this.paquetId = (this.paquetId % 65535) + 1;
    await this.envoyer(0x82, u8(n16(this.paquetId), ...filtres.map(f => u8(chaine(f), [0x01]))));
    const echeance = Date.now() + this.delaiReponse * 1000, tampon = [];
    let p;
    while ((p = await this.recevoir(echeance)) !== null) {
      if (p[0] === 9) {
        const codes = p[2].subarray(2), ok = [], ko = [];
        filtres.forEach((f, i) => ((i < codes.length ? codes[i] : 0x80) === 0x80 ? ko : ok).push(f));
        this.enAttente = tampon;
        return [ok, ko];
      }
      if (p[0] === 3) tampon.push(p);             // message déjà remis avant le SUBACK
    }
    return [[], filtres];
  }

  /** Messages reçus jusqu'au silence : [{ sujet, message, recu }]. Durées en secondes. */
  async ecouter(silence, budget, max = 5000) {
    const messages = [], vus = new Set(), fin = Date.now() + budget * 1000;
    const traiter = async ([, drap, c]) => {
      const qos = (drap >> 1) & 3, l = (c[0] << 8) | c[1];
      const sujetO = c.subarray(2, 2 + l);
      let pos = 2 + l;
      if (qos > 0) { await this.envoyer(qos === 2 ? 0x50 : 0x40, c.slice(pos, pos + 2)); pos += 2; }
      const sujet = dec.decode(sujetO), msg = dec.decode(c.subarray(pos));
      const cle = sujet + '\0' + msg;
      if (vus.has(cle)) return;                     // doublon (QoS 1) : déjà vu
      vus.add(cle);
      messages.push({ sujet, message: msg, recu: maintenant() });
    };
    for (const p of this.enAttente) await traiter(p);
    this.enAttente = [];
    while (messages.length < max && Date.now() < fin) {
      const p = await this.recevoir(Math.min(fin, Date.now() + silence * 1000));
      if (p === null) break;
      if (p[0] === 3) await traiter(p);
      else if (p[0] === 6) await this.envoyer(0x70, p[2].slice(0, 2));   // PUBREL → PUBCOMP
    }
    return messages;
  }

  /** Filtres à suivre : ceux de la connexion + les sujets des points. */
  filtres(points) {
    const f = filtrerSegments(this.param('sujets', '') ?? '');
    for (const p of points) { const s = String(p.Adresse?.sujet ?? '').trim(); if (s !== '') f.push(s); }
    return f;
  }

  async lire(points) {
    const out = {};
    if (!points.length) return out;
    const persistante = booleen(this.param('session_persistante', true));
    const etapes = await this.connecter(persistante), derniere = etapes[etapes.length - 1];
    if (!this.flux || !derniere.ok) { for (const p of points) out[parseInt(p.Id, 10)] = enDefaut(String(derniere.message)); return out; }
    const [, ko] = await this.abonner(this.filtres(points));
    const messages = await this.ecouter(Math.max(0.3, parseFloat(this.param('attente_secondes', 1.5)) || 0), 12.0);
    await this.fermer();
    for (const p of points) {
      const a = objet(p.Adresse) ? p.Adresse : {};
      const serie = [];
      for (const m of messages) { const x = extraire(a, m.sujet, m.message, m.recu); if (x !== null) serie.push(x); }
      if (!serie.length) continue;                  // aucun message pour ce point : rien de nouveau (ce n'est pas une panne)
      serie.sort((x, y) => (x.horodatage < y.horodatage ? -1 : x.horodatage > y.horodatage ? 1 : 0));
      const d = serie[serie.length - 1];
      const r = valeurLue(d.valeur, d.texte, d.valeur === null && d.texte === null ? 'mauvaise' : 'bonne', d.horodatage);
      r.serie = serie.slice(0, -1);
      out[parseInt(p.Id, 10)] = r;
    }
    for (const p of points) {
      const s = String(p.Adresse?.sujet ?? '').trim();
      if (s !== '' && ko.includes(s)) out[parseInt(p.Id, 10)] = enDefaut(`abonnement refusé par le broker : ${s}`);
    }
    return out;
  }

  async ecrire(point, valeur) {
    const a = objet(point.Adresse) ? point.Adresse : {};
    const sujet = String(a.sujet_ecriture ?? '').trim();
    if (sujet === '' || sujet.includes('+') || sujet.includes('#')) return { ok: false, message: "Sujet d'écriture non renseigné (ou contenant un joker)." };
    const v = nombre(valeur);
    if (v === null) return { ok: false, message: 'Valeur non numérique.' };
    const coef = parseFloat(point.Coefficient ?? 1) || 1.0;
    const brut = (v - (parseFloat(point.Decalage ?? 0) || 0)) / coef;
    let txt = brut.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    const gabarit = String(a.gabarit ?? '') || '{valeur}';
    const message = gabarit.split('{valeur}').join(txt);
    const etapes = await this.connecter(false, '-ecr');
    if (!this.flux || !etapes[etapes.length - 1].ok) return { ok: false, message: String(etapes[etapes.length - 1].message) };
    this.paquetId = (this.paquetId % 65535) + 1;
    await this.envoyer(0x32, u8(chaine(sujet), n16(this.paquetId), enc.encode(message)));
    const echeance = Date.now() + this.delaiReponse * 1000;
    let acquitte = false, p;
    while ((p = await this.recevoir(echeance)) !== null) if (p[0] === 4) { acquitte = true; break; }
    await this.fermer();
    return acquitte ? { ok: true, message: `Message publié sur ${sujet}.` } : { ok: false, message: "Le broker n'a pas accusé réception de la publication." };
  }

  async tester(points = []) {
    const etapes = await this.connecter(false, '-test');
    if (!this.flux || !etapes[etapes.length - 1].ok) return etapes;
    // Sans sujet ni point : tout écouter (une ligne vide n'est pas un filtre).
    let filtres = this.filtres(points).map(f => f.trim()).filter(f => f !== '');
    if (!filtres.length) filtres = ['#'];
    const [ok, ko] = await this.abonner(filtres);
    if (ko.length) etapes.push(etape('droits', false, `Abonnement refusé par le broker : ${ko.join(', ')}.`));
    else etapes.push(etape('droits', true, `Abonnement accepté : ${ok.slice(0, 4).join(', ')}${ok.length > 4 ? '…' : ''}.`));
    const msgs = await this.ecouter(3.0, 6.0, 500);
    await this.fermer();
    if (!msgs.length) {
      etapes.push(etape('donnees', null, 'Aucun message reçu en quelques secondes : les capteurs émettent peut-être '
        + "moins souvent (LoRaWAN : toutes les 15 min à 1 h). Ce n'est pas une erreur."));
    } else {
      const sujets = [...new Set(msgs.map(m => m.sujet))];
      etapes.push(etape('donnees', true, `${msgs.length} message(s) reçu(s) sur ${sujets.length} sujet(s) : ${sujets.slice(0, 3).join(', ')}${sujets.length > 3 ? '…' : ''}.`));
    }
    return etapes;
  }

  async decouvrir() {
    const etapes = await this.connecter(false, '-decouverte');
    if (!this.flux || !etapes[etapes.length - 1].ok) return [];
    let filtres = filtrerSegments(this.param('sujets', '') ?? '').map(f => f.trim()).filter(f => f !== '' && f !== '0');
    if (!filtres.length) filtres = ['#'];
    await this.abonner(filtres);
    const msgs = await this.ecouter(4.0, 8.0, 2000);
    await this.fermer();
    const props = [], vus = new Set();
    for (const m of [...msgs].reverse()) {                    // le plus récent d'abord
      if (vus.has(m.sujet)) continue;
      vus.add(m.sujet);
      const [doc] = decoder(m.message);
      const court = basename(m.sujet.split('/up').join(''));
      if (!objet(doc)) {
        const v = nombre(m.message);
        if (v !== null) props.push({ nom: court, code: m.sujet, adresse: { sujet: m.sujet, chemin: '' }, unite: '', nature: 'mesure', valeur: v });
        continue;
      }
      const prem = ['compteur', 'nom', 'name', 'deviceName'].map(k => (Array.isArray(doc) ? undefined : doc[k])).find(x => x !== undefined && x !== null);
      const nomBase = enTexte(prem ?? court);
      for (const [chemin, v] of feuilles(doc)) {
        if (/(fcnt|rssi|snr|frequency|port|devaddr)$/i.test(chemin)) continue;
        props.push({ nom: `${nomBase} — ${chemin}`, code: `${m.sujet}#${chemin}`,
          adresse: { sujet: m.sujet, chemin, horodatage_chemin: !Array.isArray(doc) && doc.horodatage !== undefined && doc.horodatage !== null ? 'horodatage' : (!Array.isArray(doc) && doc.time !== undefined && doc.time !== null ? 'time' : '') },
          unite: uniteDevinee(chemin), nature: natureDevinee(chemin), valeur: v });
      }
    }
    return props.slice(0, 200);
  }
}

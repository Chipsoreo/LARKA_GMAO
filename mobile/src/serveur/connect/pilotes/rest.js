// Porte api/connect/pilotes/Rest.php : API REST (JSON) d'un superviseur de GTB, d'une
// plateforme de télérelève… Lecture « liste » (une requête pour tous les points) ou
// « par point » ; erreurs passagères (5xx, délai) retentées une fois.
import { PiloteBase, etape, ms, enDefaut, valeurLue, nombre } from './base.js';
import { booleen, suivreChemin, sommeSiListe, tempsTexte, dateHeure } from '../connect.js';
import { vide } from '../../extensions/validation/php.js';

const dec = new TextDecoder();
const objet = (v) => v !== null && typeof v === 'object';
const enTexte = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : objet(v) ? 'Array' : String(v));
const paires = (v) => (Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v));
const a = (o, k) => (objet(o) && !Array.isArray(o) ? o[k] : Array.isArray(o) && /^\d+$/.test(k) ? o[+k] : undefined);
const aCle = (o, k) => (Array.isArray(o) ? /^\d+$/.test(k) && +k < o.length : objet(o) && Object.prototype.hasOwnProperty.call(o, k));
/** json_decode($s, true) : undefined si ce n'est pas du JSON. */
function decoder(s) { try { return JSON.parse(s); } catch (_) { return undefined; } }
/** rawurlencode() de PHP. */
const rawurlencode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
/** addslashes() de PHP. */
const addslashes = (s) => s.replace(/([\\'"])/g, '\\$1').replace(/\0/g, '\\0');
const pause = (n) => new Promise((ok) => setTimeout(ok, n));
/** parse_url() de PHP, pour l'hôte et le port seulement. */
function hoteEtPort(base) {
  let m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d*))?/i.exec(base);
  if (m) return { schema: m[1], hote: m[2], port: m[3] ? +m[3] : null };
  m = /^([^:/?#]+):(\d+)(?:[/?#]|$)/.exec(base);
  return m ? { schema: '', hote: m[1], port: +m[2] } : { schema: '', hote: '', port: null };
}

export class PiloteRest extends PiloteBase {
  static description() {
    return {
      protocole: 'rest', libelle: 'API REST (JSON)',
      resume: 'Superviseurs de GTB récents, plateformes de télérelève, supervisions de bornes de recharge.',
      collecte: 'interrogation', port_defaut: null, intervalle_defaut: 60, hote: null, identifiant: null,
      champs: [
        { cle: 'url_base', libelle: "Adresse de l'API", type: 'texte', requis: true, aide: 'Ex. http://10.0.12.5:8080/api/v1' },
        { cle: 'auth', libelle: 'Authentification', type: 'choix', defaut: 'aucune',
          options: [['aucune', 'Aucune'], ['bearer', 'Jeton (Authorization: Bearer)'], ['basic', 'Identifiant et mot de passe (Basic)'], ['entete', 'Clé dans un en-tête']] },
        { cle: 'entete_cle', libelle: "Nom de l'en-tête de la clé", type: 'texte', defaut: 'X-API-Key' },
        { cle: 'mode', libelle: 'Lecture', type: 'choix', defaut: 'liste', options: [['liste', 'Une requête rend tous les points'], ['par_point', 'Une requête par point']] },
        { cle: 'url_liste', libelle: 'Chemin de la liste des points', type: 'texte', defaut: '/points' },
        { cle: 'chemin_liste', libelle: 'Chemin du tableau dans la réponse', type: 'texte', defaut: '', aide: 'Vide si la réponse est directement un tableau, sinon ex. data.items.' },
        { cle: 'cle_id', libelle: "Champ identifiant d'un point", type: 'texte', defaut: 'id' },
        { cle: 'cle_valeur', libelle: 'Champ valeur', type: 'texte', defaut: 'valeur' },
        { cle: 'cle_qualite', libelle: 'Champ qualité (facultatif)', type: 'texte', defaut: 'qualite' },
        { cle: 'cle_horodatage', libelle: 'Champ horodatage (facultatif)', type: 'texte', defaut: 'horodatage' },
        { cle: 'cle_nom', libelle: 'Champ libellé (découverte)', type: 'texte', defaut: 'nom' },
        { cle: 'cle_unite', libelle: 'Champ unité (découverte)', type: 'texte', defaut: 'unite' },
        { cle: 'url_point', libelle: "Gabarit d'URL d'un point", type: 'texte', defaut: '/points/{id}' },
        { cle: 'ecriture_methode', libelle: "Méthode d'écriture", type: 'choix', defaut: 'PUT', options: [['PUT', 'PUT'], ['POST', 'POST'], ['PATCH', 'PATCH']] },
        { cle: 'ecriture_corps', libelle: "Corps d'écriture", type: 'texte', defaut: '{"valeur": {valeur}}' },
        { cle: 'url_alarmes', libelle: 'Chemin des alarmes (facultatif)', type: 'texte', defaut: '', aide: 'Les alarmes du superviseur deviennent des alarmes Larka (et des demandes si vous le souhaitez).' },
        { cle: 'alarmes_vers_demande', libelle: 'Créer une demande pour les alarmes majeures', type: 'booleen', defaut: false },
        { cle: 'verifier_certificat', libelle: 'Vérifier le certificat (HTTPS)', type: 'booleen', defaut: true },
        { cle: 'delai_secondes', libelle: 'Délai de réponse (s)', type: 'nombre', defaut: 8 },
      ],
      secrets: [{ cle: 'jeton', libelle: 'Jeton ou clé', type: 'secret' }, { cle: 'utilisateur', libelle: 'Identifiant (Basic)', type: 'texte' }, { cle: 'mot_de_passe', libelle: 'Mot de passe (Basic)', type: 'secret' }],
      adresse: [
        { cle: 'id', libelle: "Identifiant du point dans l'API", type: 'texte', requis: true },
        { cle: 'chemin', libelle: 'Chemin de la valeur (facultatif)', type: 'texte',
          aide: "Vide : le champ valeur de la connexion. « a.0.b » suit les clés et les rangs ; « a.*.b » additionne les b de tous les éléments de a (les trois phases d'un départ, par exemple)." },
      ],
      ecriture: true, decouverte: true,
    };
  }
  constructor(c, env) {
    super(c, env);
    this.cacheListe = null;
    this.sansReessai = false;
    if ((parseFloat(this.param('delai_secondes', 0)) || 0) <= 0) this.delaiReponse = 8.0;
  }
  base() { return String(this.param('url_base', '')).trim().replace(/\/+$/, ''); }
  url(chemin) { return /^https?:\/\//i.test(chemin) ? chemin : this.base() + '/' + chemin.replace(/^\/+/, ''); }
  entetes() {
    const h = { Accept: 'application/json', 'User-Agent': 'Larka-Connect/1' };
    const auth = String(this.param('auth', 'aucune'));
    if (auth === 'bearer' && this.secretVal('jeton') !== '') h.Authorization = 'Bearer ' + this.secretVal('jeton');
    if (auth === 'basic') h.Authorization = 'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(this.secretVal('utilisateur') + ':' + this.secretVal('mot_de_passe'))));
    if (auth === 'entete' && this.secretVal('jeton') !== '') h[String(this.param('entete_cle', 'X-API-Key')).replace(/[^A-Za-z0-9-]/g, '') || 'X-API-Key'] = this.secretVal('jeton');
    return h;
  }

  /** Requête HTTP : { code, corps, erreur, ms } ; erreur passagère retentée une fois si reessayer. */
  async http(methode, url, corps = null, avecAuth = true, reessayer = true) {
    if (!/^https?:\/\/[^\s/?#]+/i.test(url)) return { code: 0, corps: '', erreur: "adresse de l'API invalide (http://… ou https://…)", ms: 0.0 };
    const essais = reessayer && !this.sansReessai ? 2 : 1;
    let r = null;
    for (let i = 0; i < essais; i++) {
      r = await this.httpUneFois(methode, url, corps, avecAuth);
      if (r.erreur === null && r.code < 500) return r;
      if (i + 1 < essais) await pause(300);
    }
    return r;
  }
  async httpUneFois(methode, url, corps, avecAuth) {
    const t0 = performance.now();
    const h = avecAuth ? this.entetes() : { Accept: 'application/json', 'User-Agent': 'Larka-Connect/1' };
    if (corps !== null) h['Content-Type'] = 'application/json';
    const verif = booleen(this.param('verifier_certificat', true));
    try {
      const r = await this.reseau.http(url, { methode, entetes: h, corps, delai: Math.ceil(this.delaiReponse) * 1000, ignorerCertificat: !verif });
      return { code: r.statut, corps: dec.decode(r.octets), erreur: null, ms: ms(t0) };
    } catch (e) {
      const texte = { delai: 'délai de réponse dépassé', refus: "connexion refusée (rien n'écoute sur ce port)", nom: 'nom inconnu du réseau (DNS)', route: 'aucune route vers cet équipement' }[e.code];
      return { code: 0, corps: '', erreur: texte || String(e.message || 'connexion impossible'), ms: ms(t0) };
    }
  }
  static messageHttp(r) {
    if (r.erreur !== null) return r.erreur;
    if (r.code === 401) return 'HTTP 401 : authentification refusée (jeton ou mot de passe)';
    if (r.code === 403) return 'HTTP 403 : accès refusé à ce jeton';
    if (r.code === 404) return "HTTP 404 : adresse inconnue de l'API";
    if (r.code === 422) return "HTTP 422 : valeur refusée par l'API";
    if (r.code === 503) return 'HTTP 503 : superviseur indisponible (maintenance ?)';
    if (r.code >= 500) return `HTTP ${r.code} : erreur du superviseur`;
    return `HTTP ${r.code}`;
  }

  /** Points de l'API (mode liste), en cache le temps d'une collecte : { points: Map } | { erreur }. */
  async liste() {
    if (this.cacheListe !== null) return this.cacheListe;
    const r = await this.http('GET', this.url(String(this.param('url_liste', '/points'))));
    if (r.erreur !== null || r.code >= 300) return (this.cacheListe = { erreur: PiloteRest.messageHttp(r) });
    const doc = decoder(r.corps);
    if (!objet(doc)) return (this.cacheListe = { erreur: "réponse qui n'est pas du JSON" });
    const t = suivreChemin(doc, String(this.param('chemin_liste', '')));
    if (!objet(t)) return (this.cacheListe = { erreur: 'tableau des points introuvable dans la réponse' });
    const cle = String(this.param('cle_id', 'id')), parId = new Map();
    for (const [k, el] of paires(t)) {
      if (!objet(el)) continue;
      parId.set(aCle(el, cle) ? enTexte(a(el, cle)) : k, el);
    }
    return (this.cacheListe = { points: parId });
  }

  versValeur(el, adresse) {
    const chemin = String(adresse.chemin ?? '').trim() || String(this.param('cle_valeur', 'valeur'));
    let brut = objet(el) ? sommeSiListe(suivreChemin(el, chemin)) : el;
    if (brut === undefined) brut = null;
    if (typeof brut === 'boolean') brut = brut ? 1 : 0;
    const scal = ['string', 'number'].includes(typeof brut);
    const v = nombre(scal ? brut : null);
    const txt = v === null && scal ? enTexte(brut) : null;
    let qualite = 'bonne';
    const cq = String(this.param('cle_qualite', 'qualite'));
    if (objet(el) && cq !== '' && aCle(el, cq)) {
      const q = enTexte(a(el, cq)).toLowerCase();
      if (!['bonne', 'good', 'ok', 'valid', 'valide', '1', 'true', ''].includes(q)) qualite = 'mauvaise';
    }
    if (v === null && txt === null) qualite = 'mauvaise';
    let horo = null;
    const ch = String(this.param('cle_horodatage', 'horodatage'));
    if (objet(el) && ch !== '' && typeof a(el, ch) === 'string') { const t = tempsTexte(a(el, ch)); if (t !== null) horo = dateHeure(t); }
    const r = valeurLue(v, txt, qualite, horo);
    if (qualite === 'mauvaise') r.erreur = 'qualité signalée mauvaise par le superviseur';
    return r;
  }

  async lire(points) {
    const out = {};
    if (String(this.param('mode', 'liste')) === 'liste') {
      const l = await this.liste();
      for (const p of points) {
        const ad = objet(p.Adresse) ? p.Adresse : {};
        if (l.erreur !== undefined) { out[parseInt(p.Id, 10)] = enDefaut(l.erreur); continue; }
        const id = enTexte(ad.id ?? '');
        out[parseInt(p.Id, 10)] = l.points.has(id) ? this.versValeur(l.points.get(id), ad) : enDefaut(`point « ${id} » absent de la liste de l'API`);
      }
      return out;
    }
    const gabarit = String(this.param('url_point', '/points/{id}')), deja = new Map();
    for (const p of points) {
      const ad = objet(p.Adresse) ? p.Adresse : {};
      const u = this.url(gabarit.split('{id}').join(rawurlencode(enTexte(ad.id ?? ''))));
      if (!deja.has(u)) deja.set(u, await this.http('GET', u));
      const r = deja.get(u);
      if (r.erreur !== null || r.code >= 300) { out[parseInt(p.Id, 10)] = enDefaut(PiloteRest.messageHttp(r)); continue; }
      const doc = decoder(r.corps);
      out[parseInt(p.Id, 10)] = (doc === undefined || doc === null) && r.corps.trim() !== 'null' ? enDefaut("réponse qui n'est pas du JSON") : this.versValeur(doc ?? null, ad);
    }
    return out;
  }

  /** Alarmes actives du superviseur, normalisées, ou null si non configuré / illisible. */
  async alarmes() {
    const chemin = String(this.param('url_alarmes', '')).trim();
    if (chemin === '') return null;
    const r = await this.http('GET', this.url(chemin));
    if (r.erreur !== null || r.code >= 300) return null;
    const doc = decoder(r.corps);
    if (!objet(doc)) return null;
    const out = [], prem = (o, ...k) => { for (const c of k) { const v = a(o, c); if (v !== undefined && v !== null) return v; } return undefined; };
    const couper = (s, n) => [...s].slice(0, n).join('');
    for (const [, al] of paires(doc)) {
      if (!objet(al)) continue;
      out.push({
        code: couper(enTexte(prem(al, 'code', 'id') ?? ''), 80),
        message: couper(enTexte(prem(al, 'message', 'libelle', 'description') ?? 'Alarme'), 300),
        gravite: enTexte(prem(al, 'gravite', 'severity') ?? 'mineure'),
        equipement: couper(enTexte(prem(al, 'equipement', 'equipment') ?? ''), 80),
      });
    }
    return out;
  }

  async ecrire(point, valeur) {
    const ad = objet(point.Adresse) ? point.Adresse : {};
    const v = nombre(valeur);
    if (v === null) return { ok: false, message: 'Valeur non numérique.' };
    const coef = parseFloat(point.Coefficient ?? 1) || 1.0;
    const brut = (v - (parseFloat(point.Decalage ?? 0) || 0)) / coef;
    const txt = brut.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    let corps = String(this.param('ecriture_corps', '{"valeur": {valeur}}')).split('{valeur}').join(txt);
    corps = corps.split('{id}').join(addslashes(enTexte(ad.id ?? '')));
    const d = decoder(corps);
    if (d === undefined || d === null) return { ok: false, message: "Le corps d'écriture n'est pas du JSON valide." };
    let m = String(this.param('ecriture_methode', 'PUT')).toUpperCase();
    if (!['PUT', 'POST', 'PATCH'].includes(m)) m = 'PUT';
    const url = this.url(String(this.param('url_point', '/points/{id}')).split('{id}').join(rawurlencode(enTexte(ad.id ?? ''))));
    const r = await this.http(m, url, corps, true, false);
    if (r.erreur !== null || r.code >= 300) {
      let detail = '';
      const doc = decoder(r.corps);
      if (objet(doc)) { for (const c of ['erreur', 'error', 'message']) { const x = a(doc, c); if (x !== undefined && x !== null) { detail = enTexte(x); break; } } }
      return { ok: false, message: 'Écriture refusée : ' + PiloteRest.messageHttp(r) + (detail !== '' ? ` — ${detail}` : '') };
    }
    return { ok: true, message: `Valeur écrite (HTTP ${r.code}).` };
  }

  async tester(points = []) {
    this.sansReessai = true;
    const etapes = [];
    const u = hoteEtPort(this.base());
    if (!u.hote) return [etape('reseau', false, "Adresse de l'API non renseignée ou invalide.")];
    const port = u.port ?? (u.schema.toLowerCase() === 'https' ? 443 : 80);
    const [f, e] = await this.ouvrirTcp(u.hote, port);
    etapes.push(e);
    if (!f) return etapes;
    await f.fermer();
    const urlListe = this.url(String(this.param('url_liste', '/points')));
    if (String(this.param('auth', 'aucune')) !== 'aucune') {
      const sans = await this.http('GET', urlListe, null, false, false);
      if (sans.code === 401 || sans.code === 403) etapes.push(etape('protocole', true, `L'API répond et exige bien une authentification (HTTP ${sans.code} sans jeton).`, sans.ms));
    }
    this.cacheListe = null;
    if (String(this.param('mode', 'liste')) === 'liste') {
      const r = await this.http('GET', urlListe);
      if (r.erreur !== null || r.code >= 300) { etapes.push(etape([401, 403].includes(r.code) ? 'droits' : 'protocole', false, PiloteRest.messageHttp(r) + '.', r.ms)); return etapes; }
      const l = await this.liste();
      if (l.erreur !== undefined) { etapes.push(etape('protocole', false, l.erreur[0].toUpperCase() + l.erreur.slice(1) + '.', r.ms)); return etapes; }
      etapes.push(etape('droits', true, `Accès accordé : ${l.points.size} point(s) publiés par l'API.`, r.ms));
    }
    if (points.length) {
      const res = await this.lire(points);
      const vals = Object.values(res);
      const ok = vals.filter(x => x.valeur !== null || (x.texte ?? null) !== null).length, ko = vals.length - ok;
      const det = [];
      for (const p of points) { const x = res[parseInt(p.Id, 10)]; if (x && x.valeur === null && (x.texte ?? null) === null) det.push(`« ${p.Nom} » : ${x.erreur ?? 'illisible'}`); }
      etapes.push(etape('points', ko === 0, `${ok} point(s) lu(s)` + (ko ? `, ${ko} en échec — ${det.slice(0, 3).join(' ; ')}` : '.')));
    }
    return etapes;
  }

  async decouvrir() {
    this.cacheListe = null;
    const l = await this.liste();
    if (l.erreur !== undefined) return [];
    const cn = String(this.param('cle_nom', 'nom')), cu = String(this.param('cle_unite', 'unite')), cv = String(this.param('cle_valeur', 'valeur'));
    const props = [];
    for (const [id, el] of l.points) {
      const v = this.versValeur(el, {});
      const nom = enTexte(a(el, cn) ?? id);
      const ecr = !vide(a(el, 'ecriture')) || !vide(a(el, 'writable'));
      const nature = ecr ? 'consigne' : (/d[ée]faut|alarm|fault/i.test(nom + id) ? 'alarme' : (/heure|d[ée]marrage|index|compteur/i.test(nom + id) ? 'compteur' : (typeof a(el, cv) === 'boolean' ? 'etat' : 'mesure')));
      props.push({ nom, code: id, adresse: { id }, unite: enTexte(a(el, cu) ?? ''), nature, valeur: v.valeur ?? v.texte, ecriture: ecr });
    }
    return props;
  }
}

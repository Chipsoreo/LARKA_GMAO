// Réseau de Connect dans l'app : le serveur tourne dans un worker, qui n'a pas accès aux
// greffons Capacitor. Chaque appel part vers la page (pont.js), qui le passe au greffon natif
// « LarkaReseau » (natif/larka-reseau, ReseauPlugin.java) et renvoie la
// réponse ; les octets reçus arrivent en événements (« tcp », « udp »). Octets en base64.
import { Tampon, ErreurReseau, httpSurTcp } from './reseau.js';

const b64 = (o) => { let s = ''; for (let i = 0; i < o.length; i += 0x8000) s += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000)); return btoa(s); };
const deB64 = (t) => Uint8Array.from(atob(t || ''), (c) => c.charCodeAt(0));

/** envoyer(message) poste vers la page ; rend { reseau, recevoir(message) → bool }. */
export function creerReseauPont(envoyer) {
  let n = 0;
  const attentes = new Map(), tcp = new Map(), udp = new Map(), orphelins = new Map();
  const appel = (methode, args = {}) => new Promise((ok, ko) => {
    const k = ++n;
    attentes.set(k, [ok, ko]);
    envoyer({ type: 'reseau', n: k, methode, args });
  });
  // Événement arrivé avant que l'ouverture ne soit connue ici : gardé, puis rejoué.
  const livrer = (canal, d) => {
    const cible = (canal === 'tcp' ? tcp : udp).get(d.id);
    if (cible) cible(d); else { if (!orphelins.has(canal + d.id)) orphelins.set(canal + d.id, []); orphelins.get(canal + d.id).push(d); }
  };
  const inscrire = (canal, id, f) => { (canal === 'tcp' ? tcp : udp).set(id, f); for (const d of orphelins.get(canal + id) || []) f(d); orphelins.delete(canal + id); };

  const reseau = {
    async tcp(hote, port, { delai = 3000, tls = false, ignorerCertificat = false } = {}) {
      const { id } = await appel('tcpOuvrir', { hote, port, delai, tls, ignorerCertificat });
      const t = new Tampon();
      inscrire('tcp', id, (d) => { if (d.octets) t.pousser(deB64(d.octets)); if (d.ferme) { t.fermer(); tcp.delete(id); } });
      return {
        ecrire: (o) => appel('tcpEcrire', { id, octets: b64(o) }),
        lireExact: (k, e) => t.lireExact(k, e), lireQuelconque: (e) => t.lireQuelconque(e),
        fermer: async () => { tcp.delete(id); t.fermer(); try { await appel('tcpFermer', { id }); } catch (_) { /* déjà fermée */ } },
      };
    },
    async udp({ hote = null, port = null, diffusion = false } = {}) {
      const { id } = await appel('udpOuvrir', { hote, port, diffusion });
      const recus = [];
      let attente = null;
      inscrire('udp', id, (d) => { recus.push(d.erreur ? { erreur: d.erreur } : { hote: d.hote, port: d.port, octets: deB64(d.octets) }); if (attente) { const a = attente; attente = null; a(); } });
      return {
        envoyer: (...args) => { const [h, p, o] = args.length === 1 ? [null, null, args[0]] : args; return appel('udpEnvoyer', { id, hote: h, port: p, octets: b64(o) }); },
        async recevoir(echeance) {
          while (!recus.length) { const reste = echeance - Date.now(); if (reste <= 0) return null; await new Promise((r) => { const tm = setTimeout(() => { attente = null; r(); }, reste); attente = () => { clearTimeout(tm); r(); }; }); }
          return recus.shift();
        },
        fermer: async () => { udp.delete(id); try { await appel('udpFermer', { id }); } catch (_) { /* déjà fermée */ } },
      };
    },
    http(url, options) { return httpSurTcp(reseau, url, options); },
    async interfaces() { return (await appel('interfaces')).liste || []; },
    async resoudre(nom) { return (await appel('resoudre', { nom })).adresse || null; },
  };
  /** Message venu de la page : réponse ou événement. Rend true s'il était pour le réseau. */
  function recevoir(m) {
    if (!m || typeof m !== 'object') return false;
    if (m.type === 'reseau-rep') {
      const a = attentes.get(m.n);
      if (!a) return true;
      attentes.delete(m.n);
      m.ok ? a[0](m.valeur || {}) : a[1](new ErreurReseau(m.code || 'erreur', m.message || 'erreur réseau'));
      return true;
    }
    if (m.type === 'reseau-evt') { livrer(m.canal, m.donnees || {}); return true; }
    return false;
  }
  return { reseau, recevoir };
}

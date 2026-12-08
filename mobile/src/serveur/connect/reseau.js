// Accès réseau de Connect. Un pilote ne connaît que cette interface :
//
//   reseau.tcp(hote, port, { delai, tls })  → socket   (erreur .code : 'refus' | 'delai' | 'route' | 'nom' | …)
//   socket.ecrire(Uint8Array) ; socket.lireExact(n, echeanceMs) → Uint8Array | null ;
//   socket.lireQuelconque(echeanceMs) → Uint8Array | null ; socket.fermer()
//   reseau.udp({ diffusion })               → { envoyer(hote, port, octets), recevoir(echeanceMs) → { hote, port, octets } | null, fermer() }
//   reseau.http(url, { methode, entetes, corps, delai, ignorerCertificat }) → { statut, entetes, octets }
//   reseau.interfaces()                     → [{ adresse, masque, nom }]
//
// Deux réalisations : reseau-node.js (banc d'essai) et le greffon natif de l'app
// (relais worker → page → greffon Capacitor, voir moteur.js et pont.js).

/** Tampon d'octets reçus, lu par morceaux exacts avec échéance (stream_select + fread côté PHP). */
export class Tampon {
  constructor() { this.morceaux = []; this.taille = 0; this.ferme = false; this.attente = null; }
  pousser(o) { if (o && o.length) { this.morceaux.push(o); this.taille += o.length; } this.reveiller(); }
  fermer() { this.ferme = true; this.reveiller(); }
  reveiller() { const a = this.attente; this.attente = null; if (a) a(); }
  prendre(n) {
    const out = new Uint8Array(n);
    let k = 0;
    while (k < n) { const m = this.morceaux[0], pris = Math.min(n - k, m.length); out.set(m.subarray(0, pris), k); k += pris; if (pris === m.length) this.morceaux.shift(); else this.morceaux[0] = m.subarray(pris); }
    this.taille -= n;
    return out;
  }
  async patienter(echeance) {
    const reste = echeance - Date.now();
    if (reste <= 0) return false;
    await new Promise((ok) => { const t = setTimeout(() => { this.attente = null; ok(); }, reste); this.attente = () => { clearTimeout(t); ok(); }; });
    return true;
  }
  async lireExact(n, echeance) {
    while (this.taille < n) { if (this.ferme) return null; if (!(await this.patienter(echeance))) return this.taille >= n ? this.prendre(n) : null; }
    return this.prendre(n);
  }
  async lireQuelconque(echeance) {
    while (this.taille === 0) { if (this.ferme) return null; if (!(await this.patienter(echeance))) return null; }
    return this.prendre(this.taille);
  }
}
export class ErreurReseau extends Error { constructor(code, message) { super(message); this.code = code; } }

// ── HTTP/1.1 sur une connexion TCP du réseau ────────────────────────────────
// Dans l'app, les requêtes vers une API d'équipement passent par le socket TCP natif (TLS
// compris) : toutes les méthodes (PATCH…), aucun mandataire, et pas de blocage « HTTP en
// clair » d'Android pour les équipements du réseau interne.
const enc = new TextEncoder();
const joindre = (l) => { const t = l.reduce((n, x) => n + x.length, 0), o = new Uint8Array(t); let k = 0; for (const x of l) { o.set(x, k); k += x.length; } return o; };
function chercher(o, motif, depuis = 0) { outer: for (let i = depuis; i <= o.length - motif.length; i++) { for (let j = 0; j < motif.length; j++) if (o[i + j] !== motif[j]) continue outer; return i; } return -1; }
const CRLF2 = [13, 10, 13, 10];
/** Corps « chunked » décodé, ou null s'il n'est pas encore complet. */
function dechunker(o) {
  const out = [];
  let p = 0;
  for (;;) {
    const fl = chercher(o, [13, 10], p);
    if (fl < 0) return null;
    const n = parseInt(new TextDecoder().decode(o.subarray(p, fl)).split(';')[0].trim(), 16);
    if (!Number.isFinite(n)) return joindre(out);
    if (n === 0) return joindre(out);
    if (fl + 2 + n + 2 > o.length) return null;
    out.push(o.subarray(fl + 2, fl + 2 + n));
    p = fl + 2 + n + 2;
  }
}
export async function httpSurTcp(reseau, url, { methode = 'GET', entetes = {}, corps = null, delai = 10000, ignorerCertificat = false } = {}) {
  let u;
  try { u = new URL(url); } catch (_) { throw new ErreurReseau('url', 'adresse invalide'); }
  const tls = u.protocol === 'https:';
  if (!tls && u.protocol !== 'http:') throw new ErreurReseau('url', 'adresse invalide');
  const port = u.port ? Number(u.port) : (tls ? 443 : 80), hote = u.hostname.replace(/^\[|\]$/g, '');
  const fin = Date.now() + delai;
  const s = await reseau.tcp(hote, port, { delai: Math.min(delai, 10000), tls, ignorerCertificat });
  try {
    const b = corps === null || corps === undefined ? null : (typeof corps === 'string' ? enc.encode(corps) : corps);
    const lignes = [`${methode} ${u.pathname || '/'}${u.search} HTTP/1.1`, `Host: ${u.host}`, 'Connection: close'];
    for (const [k, v] of Object.entries(entetes)) if (!/^(host|connection|content-length)$/i.test(k)) lignes.push(`${k}: ${v}`);
    if (b || !['GET', 'HEAD'].includes(methode)) lignes.push(`Content-Length: ${b ? b.length : 0}`);
    await s.ecrire(joindre([enc.encode(lignes.join('\r\n') + '\r\n\r\n'), b || new Uint8Array(0)]));
    let recu = new Uint8Array(0), tete = -1, longueur = null, chunked = false, sansCorps = false;
    for (;;) {
      if (tete >= 0) {
        const c = recu.subarray(tete + 4);
        if (sansCorps || (longueur !== null && c.length >= longueur) || (chunked && dechunker(c) !== null)) break;
      }
      const m = await s.lireQuelconque(fin);
      if (m === null) { if (Date.now() >= fin) throw new ErreurReseau('delai', 'délai de réponse dépassé'); break; }
      recu = joindre([recu, m]);
      if (tete < 0 && (tete = chercher(recu, CRLF2)) >= 0) {
        const t = new TextDecoder('latin1').decode(recu.subarray(0, tete));
        const lg = /^content-length:\s*(\d+)/mi.exec(t); if (lg) longueur = Number(lg[1]);
        chunked = /^transfer-encoding:\s*chunked/mi.test(t);
        const st = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(t);
        sansCorps = methode === 'HEAD' || (st && (st[1] === '204' || st[1] === '304' || st[1][0] === '1'));
      }
    }
    if (tete < 0) throw new ErreurReseau('protocole', recu.length ? "réponse qui n'est pas du HTTP" : 'connexion fermée sans réponse');
    const t = new TextDecoder('latin1').decode(recu.subarray(0, tete)).split('\r\n');
    const st = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(t[0]);
    if (!st) throw new ErreurReseau('protocole', "réponse qui n'est pas du HTTP");
    const h = {};
    for (const l of t.slice(1)) { const i = l.indexOf(':'); if (i > 0) { const k = l.slice(0, i).trim().toLowerCase(), v = l.slice(i + 1).trim(); h[k] = h[k] !== undefined ? h[k] + ', ' + v : v; } }
    let octets = recu.subarray(tete + 4);
    if (chunked) octets = dechunker(octets) ?? octets;
    else if (longueur !== null) octets = octets.subarray(0, longueur);
    return { statut: Number(st[1]), entetes: h, octets: sansCorps ? new Uint8Array(0) : octets };
  } finally { await s.fermer(); }
}

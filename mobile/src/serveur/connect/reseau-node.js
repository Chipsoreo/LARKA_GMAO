// Réseau de Connect sous Node (banc d'essai, outils) : node:net, node:dgram, fetch.
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import os from 'node:os';
import dns from 'node:dns';
import { Tampon, ErreurReseau } from './reseau.js';

const codeDe = (e) => ({ ECONNREFUSED: 'refus', ETIMEDOUT: 'delai', EHOSTUNREACH: 'route', ENETUNREACH: 'route', ENOTFOUND: 'nom', EAI_AGAIN: 'nom' }[e.code] ?? e.code ?? 'erreur');
export const reseauNode = {
  tcp(hote, port, { delai = 3000, tls: chiffre = false, ignorerCertificat = false } = {}) {
    return new Promise((ok, ko) => {
      const t = new Tampon();
      const s = chiffre ? tls.connect({ host: hote, port, servername: net.isIP(hote) ? undefined : hote, rejectUnauthorized: !ignorerCertificat }) : net.connect({ host: hote, port });
      const minuterie = setTimeout(() => { s.destroy(); ko(new ErreurReseau('delai', 'Connection timed out')); }, delai);
      s.once(chiffre ? 'secureConnect' : 'connect', () => {
        clearTimeout(minuterie);
        ok({ ecrire: (o) => new Promise((r, x) => s.write(o, (e) => (e ? x(e) : r()))), lireExact: (n, e) => t.lireExact(n, e), lireQuelconque: (e) => t.lireQuelconque(e), fermer: async () => { s.destroy(); t.fermer(); } });
      });
      s.on('data', (d) => t.pousser(new Uint8Array(d)));
      s.on('close', () => t.fermer());
      s.on('error', (e) => { clearTimeout(minuterie); t.fermer(); ko(new ErreurReseau(codeDe(e), e.message)); });
    });
  },
  /** UDP : connectée à un équipement ({ hote, port } : seules ses réponses sont reçues, et un port
   *  fermé est signalé — comme une socket UDP connectée en PHP), ou libre ({ diffusion }). */
  udp({ hote = null, port = null, diffusion = false } = {}) {
    return new Promise((ok, ko) => {
      const s = dgram.createSocket(hote && net.isIP(hote) === 6 ? 'udp6' : 'udp4'), recus = [];
      let attente = null;
      const reveiller = () => { if (attente) { const a = attente; attente = null; a(); } };
      s.on('message', (m, ri) => { recus.push({ hote: ri.address, port: ri.port, octets: new Uint8Array(m) }); reveiller(); });
      s.on('error', (e) => { if (e.code === 'ECONNREFUSED') { recus.push({ erreur: 'refus' }); reveiller(); } });
      const pret = () => ok({
        envoyer: (...args) => {
          const [h, p, o] = args.length === 1 ? [null, null, args[0]] : args;
          return new Promise((r, x) => { const fin = (e) => (e ? x(new ErreurReseau(codeDe(e), e.message)) : r()); if (h === null) s.send(o, fin); else s.send(o, p, h, fin); });
        },
        async recevoir(echeance) {
          while (!recus.length) { const reste = echeance - Date.now(); if (reste <= 0) return null; await new Promise((r) => { const t = setTimeout(() => { attente = null; r(); }, reste); attente = () => { clearTimeout(t); r(); }; }); }
          return recus.shift();
        },
        fermer: async () => { try { s.close(); } catch (_) { /* déjà fermée */ } },
      });
      s.bind(0, () => {
        if (diffusion) s.setBroadcast(true);
        if (hote === null) return pret();
        s.connect(port, hote, (e) => (e ? ko(new ErreurReseau(codeDe(e), e.message)) : pret()));
      });
    });
  },
  async http(url, { methode = 'GET', entetes = {}, corps = null, delai = 10000 } = {}) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), delai);
    try {
      const r = await fetch(url, { method: methode, headers: entetes, body: corps, signal: ctl.signal });
      const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
      return { statut: r.status, entetes: h, octets: new Uint8Array(await r.arrayBuffer()) };
    } catch (e) {
      throw new ErreurReseau(e.name === 'AbortError' ? 'delai' : codeDe(e.cause || e), String((e.cause && e.cause.message) || e.message));
    } finally { clearTimeout(t); }
  },
  async resoudre(nom) { const r = await dns.promises.lookup(nom, { family: 4 }).catch(() => dns.promises.lookup(nom)); return r.address; },
  async interfaces() {
    const out = [];
    for (const [nom, liste] of Object.entries(os.networkInterfaces())) for (const i of liste) if (i.family === 'IPv4' && !i.internal) out.push({ adresse: i.address, masque: i.netmask, nom });
    return out;
  },
};

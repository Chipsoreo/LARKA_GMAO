// Porte api/connect/Pilote.php (ConnectPiloteBase) : socle commun des pilotes.
// Le réseau passe par `env.reseau` (voir ../reseau.js) : sockets de Node pour le
// banc d'essai, greffon natif de l'app sur téléphone.
import { hoteValide, nombre } from '../connect.js';
import { maintenant } from '../../noyau.js';

export const etape = (code, ok, message, ms = null, plus = {}) => ({ etape: code, ok, message, ms: ms === null ? null : Math.round(ms), ...plus });
export const ms = (t0) => performance.now() - t0;
export const enDefaut = (erreur, qualite = 'mauvaise') => ({ valeur: null, texte: null, qualite, erreur });
export function valeurLue(valeur, texte = null, qualite = 'bonne', horodatage = null) {
  let v = typeof valeur === 'number' ? valeur : (typeof valeur === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(valeur) ? parseFloat(valeur) : null);
  if (v !== null && !Number.isFinite(v)) { v = null; qualite = 'mauvaise'; }
  return { valeur: v, texte, qualite, horodatage };
}
export { nombre, hoteValide };

/** Texte de la demande d'ouverture de flux à transmettre au service informatique. */
export function demandeIt(hote, port, transport, source = '') {
  return "Bonjour,\n\nPour raccorder Larka à un équipement technique du bâtiment, merci d'autoriser le flux suivant :\n\n"
    + `  • source      : ${source !== '' ? `téléphone Larka (${source})` : 'téléphone Larka'}\n`
    + `  • destination : ${hote}\n  • port        : ${port}/${transport.toLowerCase()}\n`
    + "  • sens        : du téléphone Larka vers l'équipement uniquement\n  • usage       : lecture des mesures (supervision et GMAO)\n\nMerci.";
}
/** ConnectPiloteBase::diagnosticEchec, d'après le code d'erreur rendu par la couche réseau. */
export function diagnosticEchec(hote, port, transport, code, message, duree) {
  const e = String(message || '').toLowerCase();
  if (code === 'nom' || e.includes('getaddrinfo') || e.includes('enotfound') || e.includes('unknownhost'))
    return etape('reseau', false, `Le nom « ${hote} » est inconnu du réseau (DNS). Utilisez l'adresse IP, ou faites déclarer ce nom.`, duree);
  if (code === 'refus' || e.includes('econnrefused') || e.includes('refused'))
    return etape('reseau', false, `${hote}:${port} REFUSE la connexion : l'équipement répond, mais rien n'écoute sur ce port (service arrêté, mauvais port, ou passerelle désactivée).`, duree);
  if (code === 'route' || e.includes('ehostunreach') || e.includes('enetunreach') || e.includes('unreachable'))
    return etape('reseau', false, `${hote} est inaccessible depuis ce téléphone (aucune route) : réseau ou VLAN séparé, ou Wi-Fi de l'entreprise non connecté.`, duree, { demande_it: demandeIt(hote, port, transport) });
  if (code === 'delai' || e.includes('timeout') || e.includes('timed out') || e === '')
    return etape('reseau', false, `${hote}:${port} ne répond pas : probablement filtré par un pare-feu, ou équipement éteint.`, duree, { demande_it: demandeIt(hote, port, transport) });
  return etape('reseau', false, `${hote}:${port} injoignable : ${message || 'erreur ' + code}.`, duree, { demande_it: demandeIt(hote, port, transport) });
}

export class PiloteBase {
  /** connexion : { Id, Nom, Protocole, Hote, Port, Identifiant, params, secret } ; env : { fichiers, reseau } */
  constructor(connexion, env = {}) {
    this.c = { ...connexion, params: connexion.params && typeof connexion.params === 'object' ? connexion.params : {}, secret: connexion.secret && typeof connexion.secret === 'object' ? connexion.secret : {} };
    this.env = env;
    this.delaiConnexion = 3;
    this.delaiReponse = 4;
    const d = Number(this.param('delai_secondes', 0)) || 0;
    if (d > 0) this.delaiReponse = Math.max(0.5, Math.min(30, d));
  }
  get reseau() { if (!this.env.reseau) throw new Error("Pas d'accès au réseau sur cet appareil."); return this.env.reseau; }
  async fermer() {}
  async decouvrir() { return []; }
  async ecrire() { return { ok: false, message: "Ce protocole n'accepte pas d'écriture." }; }
  param(cle, defaut = null) { const v = this.c.params[cle]; return v === null || v === undefined || v === '' ? defaut : v; }
  secretVal(cle) { return String(this.c.secret[cle] ?? ''); }
  hote() { return String(this.c.Hote ?? '').trim(); }
  port(defaut) { const p = parseInt(this.c.Port ?? 0, 10) || 0; return p > 0 && p < 65536 ? p : defaut; }
  maintenant() { return maintenant(); }

  /** Ouvre une connexion TCP : [socket, étape] (socket null en cas d'échec). */
  async ouvrirTcp(hote, port, tls = false, ignorerCertificat = false) {
    if (hote === '') return [null, etape('reseau', false, "Adresse de l'équipement non renseignée.")];
    if (!hoteValide(hote)) return [null, etape('reseau', false, `Adresse invalide : « ${hote} ».`)];
    const t0 = performance.now();
    try {
      const s = await this.reseau.tcp(hote, port, { delai: this.delaiConnexion * 1000, tls, ignorerCertificat });
      return [s, etape('reseau', true, `${hote}:${port} joignable.`, ms(t0))];
    } catch (e) {
      return [null, diagnosticEchec(hote, port, 'TCP', e.code, e.message, ms(t0))];
    }
  }
}

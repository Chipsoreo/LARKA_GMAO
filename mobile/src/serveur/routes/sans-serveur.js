// Écrans de Larka 4.0.0 qui interrogent le serveur au démarrage ou à l'ouverture,
// et leur réponse dans l'app :
//   icones_choisies           icônes Lucide choisies par l'organisation (api/IconesLucide.php) : converti
//   chorus_visibility         Chorus Pro : service en ligne de l'État, passe par le serveur central
//   france_legifrance_config  Légifrance : idem
//   config_serveur            config.json : l'app n'en a pas
//   org_api_acces, org_api_pages, org_api   API de l'organisation : réglées sur le serveur
//   push_subscriptions        notifications push : l'app n'en reçoit pas (aucun abonnement)
// Chaque réponse a la forme attendue par l'interface, qui masque alors d'elle-même ce
// qui ne sert pas (au lieu d'un « action inconnue » dans la console).
import { ErreurApi, NON_TRAITE } from '../noyau.js';

const MAX_ICONES = 500;
const NOM_ICONE = /^[a-z0-9-]{1,60}$/;

export default function (s) {
  // ── Icônes choisies (IconesLucide::choisies / css / ajouter) ──────────────
  let bibliotheque = null;
  const biblio = async () => {
    if (!bibliotheque) { const j = await s.icones().catch(() => null); bibliotheque = (j && j.icones && typeof j.icones === 'object') ? j.icones : {}; }
    return bibliotheque;
  };
  const existe = (b, nom) => NOM_ICONE.test(nom) && Object.prototype.hasOwnProperty.call(b, nom);
  const regle = (b, nom) => {
    if (!existe(b, nom)) return '';
    const corps = String((b[nom] || [])[1] ?? '');
    const svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>"
      + corps.replace(/"/g, "'") + '</svg>';
    // rawurlencode, puis les mêmes caractères remis en clair que le PHP
    const uri = encodeURIComponent(svg).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())
      .replace(/%20/g, ' ').replace(/%3D/g, '=').replace(/%3A/g, ':').replace(/%2F/g, '/').replace(/%27/g, "'").replace(/%2C/g, ',').replace(/%3B/g, ';');
    return `.lk-${nom}{--lk:url("data:image/svg+xml,${uri}")}`;
  };
  const choisies = (b) => { let j; try { j = JSON.parse(s.getConfig('icones_choisies') || 'null'); } catch (_) { j = null; } return Array.isArray(j) ? j.filter((n) => typeof n === 'string' && existe(b, n)) : []; };
  s.route('icones_choisies', async (c) => {
    const user = s.requireAuth();
    const b = await biblio();
    if (c.methode === 'GET') { const noms = choisies(b); return { noms, css: noms.map((n) => regle(b, n)).filter(Boolean).join('\n') }; }
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée.', 405);
    const nom = String((c.body() || {}).nom ?? '');
    if (!existe(b, nom)) throw new ErreurApi('Icône inconnue de Lucide : « ' + [...nom].slice(0, 60).join('') + ' ».', 400);
    const noms = choisies(b);
    if (!noms.includes(nom)) {
      if (noms.length >= MAX_ICONES) throw new ErreurApi(`Trop d'icônes choisies (${MAX_ICONES} au plus).`, 400);
      noms.push(nom);
      s.setConfig('icones_choisies', JSON.stringify(noms));
    }
    return { nom, css: regle(b, nom) };
  });

  // ── Services en ligne de l'État ───────────────────────────────────────────
  s.route('chorus_visibility', (c) => {
    const user = s.requireAuth();
    const email = String(user.Email ?? '');
    return { allowed: false, reason: "Chorus Pro passe par le serveur Larka de l'établissement : il n'est pas disponible dans l'application.",
      current_email: email, current_provider: user.Provider ?? 'local', current_domain: email.includes('@') ? email.split('@').pop().toLowerCase() : '' };
  });
  s.route('france_legifrance_config', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireAuth();
    return { service: 'Légifrance Sandbox', actif: false, configured: false, host: '', api_base_url: '', oauth_url: '', scope: '', version: '2.4.2', available_calls: [] };
  });

  // ── Configuration du serveur : pas de config.json dans l'app ──────────────
  s.route('config_serveur', () => {
    s.requireRole(s.requireAuth(), ['Admin', 'Gestionnaire']);
    throw new ErreurApi("Sans objet dans l'application : les réglages du serveur se font sur le serveur Larka.", 404);
  });

  // ── Notifications push : pas d'abonnement dans l'app (service worker absent) ──
  s.route('push_subscriptions', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireRole(s.requireAuth(), ['Admin', 'Gestionnaire']);
    return { subscriptions: [], total: 0 };
  });

  // ── API de l'organisation : réglées et appelées par le serveur ────────────
  s.route('org_api_acces', () => { s.requireAuth(); return { autorise: false }; });
  s.route('org_api_pages', () => { s.requireAuth(); return { pages: [] }; });
  s.route('org_api', () => {
    s.requireAuth();
    throw new ErreurApi("Les API de l'organisation sont réglées et appelées par le serveur Larka : elles ne sont pas disponibles dans l'application.", 403);
  });
}

// Ce que l'interface demande au démarrage et qui, dans l'app, n'a pas de
// serveur derrière : mises à jour, multi-établissements, présence réseau,
// assistant, journal serveur, extensions. Chaque réponse dit « absent » dans la
// forme attendue par l'interface, pour qu'elle masque d'elle-même ces parties.
import { ErreurApi, NON_TRAITE } from '../noyau.js';

/** TenantResolver::loginCssError : CSS décoratif de l'écran de connexion. */
function erreurCss(css) {
  if (css === '') return null;
  if (new TextEncoder().encode(css).length > 8000) return 'CSS personnalisé trop long (8 Ko maximum).';
  if (/[<>]/.test(css)) return 'Le CSS ne doit pas contenir « < » ni « > ».';
  const c = css.toLowerCase().replace(/\s+/g, '');
  const interdits = { 'url(': 'url()', '@import': '@import', '@charset': '@charset', '@font-face': '@font-face', '@scope': '@scope', 'expression(': 'expression()',
    'javascript:': 'javascript:', 'behavior:': 'behavior', '-moz-binding': '-moz-binding', 'position:fixed': 'position:fixed', 'position:sticky': 'position:sticky', 'pointer-events': 'pointer-events' };
  for (const [motif, nom] of Object.entries(interdits)) {
    if (c.includes(motif)) return `Élément CSS interdit pour des raisons de sécurité : « ${nom} ». Les chargements externes (url(), @import, @font-face), le positionnement `
      + 'fixed/sticky et pointer-events ne sont pas autorisés. Utilisez transform / opacity / @keyframes pour vos animations.';
  }
  return null;
}

export default function (s) {
  const lecture = (action, reponse, auth = true) => s.route(action, (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    if (auth) s.requireAuth();
    return typeof reponse === 'function' ? reponse(c) : reponse;
  });

  // ── Personnalisation de l'écran de connexion ──────────────────────────────
  // Sur le serveur, réglage du Super Admin (TenantResolver::getBranding / setBranding).
  // Dans l'app il n'y a pas de Super Admin : l'appareil est à son gestionnaire, qui
  // la règle lui-même (menu Administration → Personnalisation). Rangée dans la
  // Configuration de l'appareil, sous « mobile_branding ».
  const DEFAUT_BRANDING = { mode: 'default', title: '', subtitle: '', logo_image: '', theme_accent: '', bg_mode: 'animated', theme_bg1: '', theme_bg2: '', custom_mode: 'classic', custom_css: '', kofi_enabled: false };
  const branding = () => {
    const d = { ...DEFAUT_BRANDING };
    let j = null; try { j = JSON.parse(s.getConfig('mobile_branding') || 'null'); } catch (_) { j = null; }
    if (j && typeof j === 'object') for (const k of Object.keys(DEFAUT_BRANDING)) if (j[k] !== undefined && j[k] !== null) d[k] = j[k];
    if (!['default', 'image'].includes(d.mode)) d.mode = 'default';
    if (!['animated', 'gradient'].includes(d.bg_mode)) d.bg_mode = 'animated';
    if (!['classic', 'css'].includes(d.custom_mode)) d.custom_mode = 'classic';
    d.kofi_enabled = false;            // lien de soutien : jamais dans l'app (règles des magasins)
    return d;
  };
  lecture('superadmin_branding_public', () => branding(), false);
  s.route('superadmin_branding', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireRole(s.requireAuth(), ['Admin', 'Gestionnaire']);
    return branding();
  });
  s.route('superadmin_branding_save', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    s.requireRole(s.requireAuth(), ['Admin', 'Gestionnaire']);
    const b = c.body() || {};
    const logo = String(b.logo_image ?? '');
    if (logo !== '' && !/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/i.test(logo)) throw new ErreurApi("Format d'image non supporté (PNG, JPEG, GIF, WEBP ou SVG attendu).");
    if (logo.length > 700000) throw new ErreurApi("Image trop volumineuse (≈ 500 Ko max). Réduisez-la avant l'envoi.");
    const css = String(b.custom_css ?? '');
    const err = erreurCss(css);
    if (err) throw new ErreurApi(err);
    const hex = (v) => { v = String(v ?? '').trim(); return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v) ? v.toLowerCase() : ''; };
    const choix = (v, liste, d) => liste.includes(v) ? v : d;
    s.setConfig('mobile_branding', JSON.stringify({
      mode: choix(b.mode, ['default', 'image'], 'default'), title: String(b.title ?? '').trim(), subtitle: String(b.subtitle ?? '').trim(), logo_image: logo,
      theme_accent: hex(b.theme_accent), bg_mode: choix(b.bg_mode, ['animated', 'gradient'], 'animated'), theme_bg1: hex(b.theme_bg1), theme_bg2: hex(b.theme_bg2),
      custom_mode: choix(b.custom_mode, ['classic', 'css'], 'classic'), custom_css: css, kofi_enabled: false,
    }));
    return { message: 'Apparence de la connexion mise à jour.' };
  });
  lecture('superadmin_status', { multi_tenant: false, has_superadmin: false, needs_setup: false, current_tenant: { key: 'default', nom: 'Larka', couleur: '#3b82f6' }, microsoft_enabled: false }, false);
  s.route('superadmin_me', () => { throw new ErreurApi('Non authentifié en tant que super admin.', 401); });

  // Mises à jour : l'app se met à jour par sa boutique ou par une nouvelle installation.
  lecture('maj_etat', () => ({ droits: false, actif: false, locale: { version: String(s.version || '').replace(/^V/, ''), libelle: s.version || '' }, distante: null, disponible: false, verifie_le: null, erreur: null, a_verifier: false }));

  lecture('assistant_status', { actif: false, fournisseur: '', local: false, mode: 'fiable', timeout_ms: 150000, prechauffage: false, ia_disponible: false });
  lecture('presence_apercu', { disponible: false, raison: 'desactive', total: 0, surSite: 0, aDistance: 0, minutes: 15, ipUniforme: false });
  lecture('presence_effectif', { disponible: false, raison: 'desactive', total: 0, enLigne: 0 });

  // Journal (pages vues, interactions, erreurs du navigateur) : routes/journal.js.
}

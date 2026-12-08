// Larka mobile — images de fond d'écran personnelles (api/routes/thematiques.php) :
//   fonds_lister, fond_televerser, fond_image, fond_supprimer
// Chaque utilisateur a son dossier, data/fonds/<jeton>/, jeton = HMAC-SHA256("fond:<Id>", clé secrète)
// comme sur le serveur. L'image est reconnue par son contenu (PNG, JPEG, WebP) et nommée d'après lui.
import { ErreurApi, ReponseBrute, NON_TRAITE } from '../noyau.js';

const NOM = /^fond-[a-f0-9]{12}\.(png|jpg|webp)$/;
const MIMES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const hex = (o) => [...new Uint8Array(o)].map(x => x.toString(16).padStart(2, '0')).join('');

function typeImage(o) {
  if (o.length >= 8 && o[0] === 0x89 && o[1] === 0x50 && o[2] === 0x4E && o[3] === 0x47 && o[4] === 0x0D && o[5] === 0x0A && o[6] === 0x1A && o[7] === 0x0A) return 'png';
  if (o.length >= 3 && o[0] === 0xFF && o[1] === 0xD8 && o[2] === 0xFF) return 'jpg';
  if (o.length >= 12 && String.fromCharCode(...o.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...o.subarray(8, 12)) === 'WEBP') return 'webp';
  return null;
}

export default function fonds(s) {
  const f = () => s.fichiers;
  /** securite.secret_key de config.json (s'il y en a un sur l'appareil), sinon la valeur par défaut du serveur. */
  function cleSecrete() {
    try { const c = JSON.parse(new TextDecoder().decode(f().lire('config.json'))); if (c?.securite?.secret_key) return String(c.securite.secret_key); } catch (_) { /* absent */ }
    return 'GMAO_SECRET_KEY_CHANGE_ME';
  }
  async function dossier(user) {
    const cle = await crypto.subtle.importKey('raw', new TextEncoder().encode(cleSecrete()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const jeton = hex(await crypto.subtle.sign('HMAC', cle, new TextEncoder().encode('fond:' + (parseInt(user.Id, 10) || 0)))).slice(0, 32);
    return `data/fonds/${jeton}/`;
  }
  /** thematiques_peut_deposer : gestionnaire, ou rôle accordé par un module déclaratif qui a un écran « apparence ». */
  async function peutDeposer(user) {
    const role = String(user.Role ?? '');
    if (role === 'Gestionnaire' || role === 'Admin') return true;
    try {
      const reg = s.extensions;   // registre des modules (routes/extensions.js), validé avant usage
      if (!reg) return false;
      await reg.pret();
      for (const [id, man] of Object.entries(reg.actives())) {
        if (!man.donnees?.declaratif) continue;
        const pages = man.declaration?.pages ?? [];
        if (!(Array.isArray(pages) ? pages : Object.values(pages)).some(p => p?.vue?.type === 'apparence')) continue;
        if (reg.rolesAccordes(id, man).includes(role)) return true;
      }
    } catch (_) { return false; }
    return false;
  }

  s.route('fonds_lister', async (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth(), d = await dossier(user);
    return f().lister(d).map(x => x.slice(d.length)).filter(n => n !== '' && !n.includes('/')).sort();
  });
  s.route('fond_televerser', async (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    if (!(await peutDeposer(user))) throw new ErreurApi('L\'écran Apparence n\'est pas ouvert à votre rôle.', 403);
    const envoi = c.formulaire().fichiers.fichier;
    if (!envoi) throw new ErreurApi('Aucun fichier reçu.', 400);
    if (envoi.octets.length > 4 * 1024 * 1024) throw new ErreurApi('Image trop volumineuse (4 Mo maximum).', 400);
    const ext = typeImage(envoi.octets);
    if (!ext) throw new ErreurApi('Format non reconnu (PNG, JPG ou WEBP attendu).', 400);
    const nom = 'fond-' + hex(await crypto.subtle.digest('SHA-1', envoi.octets)).slice(0, 12) + '.' + ext;
    f().ecrire((await dossier(user)) + nom, envoi.octets);
    s.journal.log('audit', 'thematiques', 'Image de fond ajoutée : ' + nom + ' par ' + (user.Login ?? '?'));
    return { fichier: nom };
  });
  s.route('fond_image', async (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    const nom = String(c.q.f ?? ''), introuvable = () => new ReponseBrute(new TextEncoder().encode('Introuvable.'), { 'content-type': 'text/html; charset=UTF-8' }, 404);
    if (!NOM.test(nom)) return introuvable();
    const o = f().lire((await dossier(user)) + nom);
    if (!o) return introuvable();
    return new ReponseBrute(o, { 'content-type': MIMES[nom.split('.').pop()] ?? 'application/octet-stream', 'cache-control': 'private, max-age=86400' });
  });
  s.route('fond_supprimer', async (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    if (!(await peutDeposer(user))) throw new ErreurApi('L\'écran Apparence n\'est pas ouvert à votre rôle.', 403);
    const nom = String((c.body() || {}).fichier ?? '');
    if (!NOM.test(nom)) throw new ErreurApi('Nom invalide.', 400);
    const chemin = (await dossier(user)) + nom;
    if (f().existe(chemin)) f().supprimer(chemin);
    return { supprimee: true };
  });
}

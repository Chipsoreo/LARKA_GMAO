// Larka mobile — médias des procédures d'urgence (api/routes/urgences.php, api/UrgencesAcl.php).
//   urgences_media_upload (POST multipart) : Admin / Gestionnaire, photo ou vidéo
//   urgences_media        (GET)            : lecture, requêtes Range comprises (vidéo)
//   urgences_media_delete (DELETE / POST)  : Admin / Gestionnaire
// Les fichiers vivent dans data/urgences/ ; la liste des médias, dans la configuration
// « urgences_config » (categorie.medias). Un média d'une catégorie « Gestionnaires
// uniquement » n'est servi qu'aux Admin / Gestionnaire.
import { ErreurApi, ReponseBrute, NON_TRAITE, alea } from '../noyau.js';

const DOSSIER = 'data/urgences/';
const EXTENSIONS = {
  png: ['photo', 'image/png'], jpg: ['photo', 'image/jpeg'], jpeg: ['photo', 'image/jpeg'], gif: ['photo', 'image/gif'], webp: ['photo', 'image/webp'],
  mp4: ['video', 'video/mp4'], m4v: ['video', 'video/mp4'], webm: ['video', 'video/webm'], ogv: ['video', 'video/ogg'], mov: ['video', 'video/quicktime'],
};
const NOM = new RegExp('^urg_(?:photo|video)_[0-9]+_[a-f0-9]{6,32}\\.(?:' + Object.keys(EXTENSIONS).join('|') + ')$');
const nomValide = (n) => NOM.test(n);
const extension = (n) => { const i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i + 1).toLowerCase(); };
const estGestionnaire = (u) => ['Admin', 'Gestionnaire'].includes(u?.Role ?? '');

/** Signature binaire contre l'extension annoncée (un .php renommé en .jpg est refusé). */
function signatureOk(o, ext) {
  const t = (d, f) => { for (let i = 0; i < d.length; i++) if (o[i + (f || 0)] !== d.charCodeAt(i)) return false; return o.length >= d.length + (f || 0); };
  switch (ext) {
    case 'png': return t('\x89PNG\r\n\x1a\n');
    case 'jpg': case 'jpeg': return t('\xFF\xD8\xFF');
    case 'gif': return t('GIF87a') || t('GIF89a');
    case 'webp': return t('RIFF') && t('WEBP', 8);
    case 'mp4': case 'm4v': return t('ftyp', 4);
    case 'mov': return ['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pnot'].some(a => t(a, 4));
    case 'webm': case 'ogv': return t('\x1A\x45\xDF\xA3') || t('OggS');
  }
  return false;
}

/** Configuration des procédures, telle que l'écrit l'écran (structure vide si absente ou illisible). */
export function lireConfigUrgences(db) {
  try {
    const v = db.fetchOne('SELECT Valeur FROM Configuration WHERE Cle = :cle', { cle: 'urgences_config' })?.Valeur;
    if (v) { const p = JSON.parse(v); if (p && typeof p === 'object' && !Array.isArray(p) && Array.isArray(p.categories)) return p; }
  } catch (_) { /* configuration absente */ }
  return { categories: [] };
}
/** Retire les catégories réservées aux gestionnaires (config_check). */
export function filtrerConfigUrgences(cfg, user) {
  if (estGestionnaire(user)) return cfg;
  return { ...cfg, categories: (cfg.categories || []).filter(c => c && typeof c === 'object' && !Array.isArray(c) && (c.visibilite ?? 'tous') !== 'gestionnaires') };
}
/** Média réservé ? (inconnu de la configuration : réservé, comme côté PHP). */
function reserve(db, fichier) {
  for (const cat of lireConfigUrgences(db).categories) {
    if (!cat || typeof cat !== 'object') continue;
    for (const m of Array.isArray(cat.medias) ? cat.medias : []) {
      if (m && typeof m === 'object' && (m.fichier ?? '') === fichier) return (cat.visibilite ?? 'tous') === 'gestionnaires';
    }
  }
  return true;
}
const texte404 = (msg = 'Fichier introuvable.', statut = 404) => new ReponseBrute(new TextEncoder().encode(msg), { 'content-type': 'text/plain; charset=utf-8' }, statut);

export default function urgences(s) {
  const db = s.db, f = () => s.fichiers;

  s.route('urgences_media_upload', (c) => {
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    const envoi = c.formulaire().fichiers.file;
    if (!envoi) throw new ErreurApi('Aucun fichier envoyé.', 400);
    const ext = extension(String(envoi.nom || ''));
    if (!EXTENSIONS[ext]) throw new ErreurApi('Format non supporté. Photos : PNG, JPG, GIF, WebP — Vidéos : MP4, WebM, OGV, MOV.', 415);
    const [type, mime] = EXTENSIONS[ext];
    const maxMo = type === 'video' ? 150 : 15, taille = envoi.octets.length;
    if (taille > Math.floor(maxMo * 1024 * 1024)) throw new ErreurApi(`Fichier trop volumineux (max ${maxMo} Mo pour une ${type === 'video' ? 'vidéo' : 'photo'}).`, 413);
    if (!signatureOk(envoi.octets, ext)) throw new ErreurApi(`Le contenu du fichier ne correspond pas à son extension (.${ext}). Fichier refusé.`, 415);
    const fichier = `urg_${type}_${Math.floor(Date.now() / 1000)}_${alea(6)}.${ext}`;
    f().ecrire(DOSSIER + fichier, envoi.octets);
    let nom = String(envoi.nom).replace(/[\r\n\x00-\x1f\x7f"<>/\\]/g, '_');
    nom = nom.slice(nom.lastIndexOf('/') + 1);
    if (nom === '' || nom === '.' || nom === '..') nom = 'fichier.' + ext;
    if (nom.length > 120) nom = nom.slice(0, 120);
    return { id: 'm_' + alea(5), type, fichier, nom, mime, taille };
  });

  s.route('urgences_media', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    const fichier = String(c.q.f ?? '');
    if (!nomValide(fichier)) return texte404();
    const mime = EXTENSIONS[extension(fichier)][1];
    const o = f().lire(DOSSIER + fichier);
    if (!o) return texte404();
    if (!estGestionnaire(user) && reserve(db, fichier)) return texte404('Accès refusé.', 403);
    const taille = o.length;
    const entetes = { 'content-type': mime, 'x-content-type-options': 'nosniff', 'content-disposition': `inline; filename="${fichier}"`, 'cache-control': 'private, max-age=3600', 'accept-ranges': 'bytes' };
    // Requête Range (déplacement dans une vidéo) ; « bytes=-N » = les N derniers octets.
    const plage = String(c.entetes.range ?? c.entetes.Range ?? '').trim();
    const m = /^bytes=(\d*)-(\d*)$/.exec(plage);
    if (plage && m) {
      const refus = () => new ReponseBrute(new Uint8Array(0), { 'content-range': `bytes */${taille}` }, 416);
      let debut, fin;
      if (m[1] === '' && m[2] === '') return refus();
      if (m[1] === '') { const n = parseInt(m[2], 10); if (n <= 0) return refus(); debut = Math.max(0, taille - n); fin = taille - 1; }
      else { debut = parseInt(m[1], 10); fin = m[2] === '' ? taille - 1 : parseInt(m[2], 10); }
      if (debut > fin || debut >= taille) return refus();
      fin = Math.min(fin, taille - 1);
      return new ReponseBrute(o.subarray(debut, fin + 1), { ...entetes, 'content-range': `bytes ${debut}-${fin}/${taille}`, 'content-length': String(fin - debut + 1) }, 206);
    }
    return new ReponseBrute(o, { ...entetes, 'content-length': String(taille) });
  });

  s.route('urgences_media_delete', (c) => {
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    if (c.methode !== 'DELETE' && c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    const fichier = String(c.body().fichier ?? c.q.f ?? '');
    if (!nomValide(fichier)) throw new ErreurApi('Nom de fichier invalide.', 400);
    if (f().existe(DOSSIER + fichier)) f().supprimer(DOSSIER + fichier);   // déjà absent : réussi quand même
    return 'OK';
  });
}

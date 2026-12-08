// Porte api/extensions/Paquet.php (vérification d'un paquet .larka) et la partie
// « examen » de Registre.php : d'un fichier .larka à un module prêt à installer.
import { CONSTANTES as K } from '../constantes.js';
import { entreesZip, lireDansZip } from '../../outils/zip.js';
import { Invalide } from './expression-compilation.js';
import { validerManifeste, empreinte, examiner, risqueGlobal } from './manifeste.js';
import { capacitesRequises } from './schema.js';
import { imagesDeclarees } from './schema-layout.js';
import { motif, chaine, vide, tableau } from './php.js';

const RE_CHEMIN = motif(K.PAQ_RE_CHEMIN);
const echapper = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
const dec = new TextDecoder();
async function sha256(o) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', o))].map(x => x.toString(16).padStart(2, '0')).join(''); }
const extractible = (nom) => ['extension.json', 'README.md', 'LICENSE'].includes(nom) || /^parties\/[a-zA-Z0-9_-]{1,60}\.json$/.test(nom) || /^assets\/[a-zA-Z0-9_\-.]{1,80}$/.test(nom);

/** ExtPaquet::verifier : contrôle l'archive sans rien en extraire. */
export async function verifierPaquet(o) {
  if (!o || !o.length) throw new Invalide('Fichier vide.');
  if (o.length > K.PAQ_TAILLE_MAX_PAQUET) throw new Invalide(`Paquet trop volumineux : ${(Math.round(o.length / 1048576 * 10) / 10)} Mo (maximum ${K.PAQ_TAILLE_MAX_PAQUET / 1048576} Mo).`);
  if (!(o[0] === 0x50 && o[1] === 0x4b && o[2] === 0x03 && o[3] === 0x04)) throw new Invalide("Ce fichier n'est pas un paquet Larka : signature absente. Un paquet .larka est une archive scellée produite par l'auteur de l'extension, pas un dossier compressé à la main.");
  const methode = o[8] | (o[9] << 8), nomLong = o[26] | (o[27] << 8);
  if (dec.decode(o.subarray(30, 30 + nomLong)) !== 'mimetype' || methode !== 0) throw new Invalide("Ce fichier ressemble à une archive ZIP ordinaire, pas à un paquet Larka. La première entrée doit être « mimetype », stockée sans compression. Si vous avez compressé un dossier vous-même, utilisez plutôt l'outil de construction de paquet fourni avec la documentation.");
  if (dec.decode(o.subarray(30 + nomLong, 30 + nomLong + K.PAQ_MIMETYPE.length)) !== K.PAQ_MIMETYPE) throw new Invalide("Type de paquet inattendu : ce n'est pas une extension Larka.");
  let entrees;
  try { entrees = entreesZip(o); } catch (_) { throw new Invalide('Archive illisible ou corrompue (code 19). Le fichier a-t-il été tronqué au téléchargement ?'); }
  if (entrees.length > K.PAQ_ENTREES_MAX) throw new Invalide(`Paquet refusé : ${entrees.length} entrées (maximum ${K.PAQ_ENTREES_MAX}).`);
  let total = 0;
  for (const e of entrees) {
    const nom = e.nom;
    if (nom.endsWith('/')) continue;
    if (nom.includes('\0')) throw new Invalide("Paquet refusé : nom d'entrée contenant un octet nul.");
    if (nom.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(nom) || /^[a-zA-Z]:/.test(nom) || nom.includes('\\'))
      throw new Invalide(`Paquet refusé : l'entrée « ${echapper(nom)} » sort du paquet. Une archive qui tente d'écrire hors de son dossier n'est pas une extension, c'est une attaque.`);
    if (!RE_CHEMIN.test(nom)) throw new Invalide(`Paquet refusé : l'entrée « ${echapper(nom)} » n'est pas à un emplacement prévu. Les fichiers doivent être à la racine (extension.json, README.md) ou dans serveur/, client/ ou assets/.`);
    const point = nom.lastIndexOf('.'), base = nom.slice(nom.lastIndexOf('/') + 1);
    const ext = point > nom.lastIndexOf('/') && base.lastIndexOf('.') >= 0 ? nom.slice(point + 1).toLowerCase() : '';
    if (!['mimetype', 'SIGNATURE', 'LICENSE'].includes(nom) && !K.PAQ_TYPES_AUTORISES.includes(ext)) throw new Invalide(`Paquet refusé : type de fichier « .${ext} » non autorisé (${echapper(nom)}).`);
    if (['php', 'js', 'css', 'html', 'htm', 'svg', 'phar', 'sh', 'py', 'wasm'].includes(ext)) throw new Invalide(`Paquet refusé : « ${echapper(nom)} ». Un module est un module de données — il ne contient que sa déclaration extension.json, un README et des images. Larka n'exécute aucun code fourni par un module.`);
    if (e.taille > K.PAQ_TAILLE_MAX_FICHIER) throw new Invalide(`Paquet refusé : « ${echapper(nom)} » fait ${Math.round(e.taille / 1048576 * 10) / 10} Mo (maximum ${K.PAQ_TAILLE_MAX_FICHIER / 1048576} Mo).`);
    if (e.tailleCompressee > 0 && e.taille / e.tailleCompressee > K.PAQ_RATIO_MAX) throw new Invalide(`Paquet refusé : taux de compression anormal sur « ${echapper(nom)} » — archive probablement piégée.`);
    total += e.taille;
    if (total > K.PAQ_TAILLE_MAX_DEPLIE) throw new Invalide(`Paquet refusé : plus de ${K.PAQ_TAILLE_MAX_DEPLIE / 1048576} Mo une fois déplié.`);
  }
  const brut = await lireDansZip(o, 'extension.json');
  if (!brut) throw new Invalide('Le paquet ne contient pas de fichier extension.json à sa racine.');
  let m; try { m = JSON.parse(dec.decode(brut)); } catch (_) { m = null; }
  if (!tableau(m) || vide(m.identifiant)) throw new Invalide('Le manifeste du paquet est illisible ou sans identifiant.');
  return { identifiant: chaine(m.identifiant), nom: chaine(m.nom ?? m.identifiant), version: chaine(m.version ?? '?'), auteur: chaine(m.auteur ?? '?'),
    entrees: entrees.length, taille_paquet: o.length, taille_deplie: total, empreinte_paquet: await sha256(o), signe: entrees.some(e => e.nom === 'SIGNATURE'), _entrees: entrees };
}

/**
 * Ouvre, vérifie et valide un paquet .larka, comme ExtPaquet::deplierPourExamen + ExtManifeste::charger.
 * Rend { info, fichiers (chemin → octets, ce qui serait déplié), manifeste, empreinte, requises, risque, examen, images }.
 */
export async function ouvrirPaquet(o) {
  const info = await verifierPaquet(o);
  const fichiers = {};
  for (const e of info._entrees) {
    if (e.nom.endsWith('/') || e.nom === 'mimetype' || !extractible(e.nom)) continue;
    fichiers[e.nom] = await lireDansZip(o, e.nom, K.PAQ_TAILLE_MAX_FICHIER);
  }
  delete info._entrees;
  if (!fichiers['extension.json']) throw new Invalide('Manifeste extension.json introuvable.');
  if (fichiers['extension.json'].length > 2 * 1024 * 1024) throw new Invalide('Manifeste illisible ou anormalement volumineux (2 Mo au maximum).');
  let brut; try { brut = JSON.parse(dec.decode(fichiers['extension.json'])); } catch (_) { throw new Invalide('Manifeste JSON invalide : Syntax error'); }
  const manifeste = validerManifeste(brut, (c) => (fichiers[c] ? dec.decode(fichiers[c]) : null), info.identifiant);
  const emp = await empreinte(fichiers);
  const images = {};
  for (const c of Object.keys(fichiers)) if (/^assets\/[a-zA-Z0-9_-]{1,80}\.(png|jpg|jpeg|webp)$/.test(c)) images[c] = fichiers[c];
  return { info, fichiers, manifeste, empreinte: emp, requises: capacitesRequises(manifeste), risque: risqueGlobal(manifeste.capacites), examen: examiner(manifeste, emp), images, imagesDeclarees: imagesDeclarees(manifeste) };
}

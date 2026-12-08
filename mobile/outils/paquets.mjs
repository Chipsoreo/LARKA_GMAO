// npm run paquets — les deux archives d'une version de Larka (pour une release GitHub, par exemple) :
//
//   LARKA_GMAO-<version>-web.zip      le serveur (application web PHP), sans le dossier mobile/.
//                                     Si « npm run apk » a déposé l'app dans telechargements/,
//                                     elle y est : le serveur la propose (QR, mises à jour).
//   LARKA_GMAO-<version>-android.zip  l'app mobile : ce dossier, plus larka-web/ (les fichiers de
//                                     l'interface dont la construction a besoin). Se construit seule :
//                                     npm run apk. Posée DANS le dossier d'un serveur, « npm run apk »
//                                     dépose aussi l'APK dans son dossier telechargements/.
//
//   node outils/paquets.mjs [dossier de sortie]      (défaut : dist/paquets/)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ici = path.resolve(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname)), '..');
const racine = path.resolve(ici, '..');
if (!fs.existsSync(path.join(racine, 'api/index.php'))) {
  console.error('✗ Ce script se lance depuis le dossier mobile/ d\'un Larka complet (serveur + app).'); process.exit(1);
}
const version = JSON.parse(fs.readFileSync(path.join(racine, 'version.json'), 'utf8')).version;
const sortie = path.resolve(process.argv[2] || path.join(ici, 'dist/paquets'));
fs.mkdirSync(sortie, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'larka-paquets-'));

const rel = (base, p) => path.relative(base, p).split(path.sep).join('/');
// Jamais dans une archive : secrets, données d'une installation, dépendances, produits de construction.
const SECRETS = /(^|\/)(\.env|config\.json|config\.key|tenants\.json|[^/]*\.jks|signature\.properties|[^/]*\.keystore)$/i;
const donnee = (r) => /^data\//.test(r) && !/(^|\/)(\.gitkeep|\.htaccess|LISEZ-MOI[^/]*|README[^/]*)$/.test(r);

function copier(src, dest, garder) {
  fs.cpSync(src, dest, { recursive: true, filter: (p) => { const r = rel(src, p); return r === '' || garder(r, fs.statSync(p).isDirectory()); } });
}
function zipper(dossier, nom, nomFichier = nom) {
  const fichier = path.join(sortie, nomFichier + '.zip');
  fs.rmSync(fichier, { force: true });
  let r = spawnSync('zip', ['-qr', '-X', fichier, nom], { cwd: path.dirname(dossier), stdio: 'inherit' });
  if (r.error) r = spawnSync('python3', ['-c', 'import shutil,sys; shutil.make_archive(sys.argv[1], "zip", sys.argv[2], sys.argv[3])', fichier.replace(/\.zip$/, ''), path.dirname(dossier), nom], { stdio: 'inherit' });
  if (r.status !== 0) { console.error('✗ Impossible de créer ' + fichier + ' (ni « zip » ni « python3 »)'); process.exit(1); }
  console.log(`✓ ${fichier} (${(fs.statSync(fichier).size / 1048576).toFixed(1)} Mo)`);
}

// ── Serveur ─────────────────────────────────────────────────────────────────
const nomWeb = `LARKA_GMAO-${version}`;
// Archives PUBLIQUES : ce qui sert à installer et utiliser Larka, rien de l'atelier.
// Restent au dépôt : outils/ (épreuves — la carte de ce contre quoi Larka se défend —,
// simulateurs, outils de langue et d'icônes) et le rapport détaillé des correctifs de
// sécurité (les notes de version en donnent le résumé).
const ATELIER_WEB = /^(outils|\.github)(\/|$)|^Documentations\/RAPPORT-SECURITE[^/]*$/;
// Extensions : Larka n'installe que les paquets (.larka, .larka_thematique) ; les dossiers
// sources à côté en sont la copie lisible. Dans l'archive publique : les paquets seuls, et une
// sélection d'exemples (les autres restent au dépôt et reviendront avec la V5).
const MODULES_PUBLICS = ['larka.moteur-apparence', 'larka.prestataires', 'larka.qualite-air', 'larka.meteo'];
const EXEMPLES_LISIBLES = ['larka.prestataires', 'larka.meteo'];   // sources recopiées dans Documentations/exemples/modules/
const extensionPublique = (r) => {
  if (!/^extensions\/(modules|themes|langues|config)\//.test(r)) return true;
  if (/^extensions\/(modules|themes|langues)\/[^/]+\/./.test(r)) return false;            // dossier source : doublon du paquet
  if (/^extensions\/(modules|themes|langues)\/[^/]+$/.test(r) && !/\.larka(_thematique)?$/.test(r)) return false;
  const m = /^extensions\/modules\/(.+)-\d+\.\d+\.\d+\.larka$/.exec(r);
  if (m) return MODULES_PUBLICS.includes(m[1]);
  const c = /^extensions\/config\/([^/]+)/.exec(r);
  if (c && c[1] !== 'LISEZ-MOI.md') return MODULES_PUBLICS.includes(c[1].replace(/\.json$/, ''));
  return true;
};
copier(racine, path.join(tmp, nomWeb), (r) => !/^(mobile|node_modules|\.git)(\/|$)/.test(r) && !ATELIER_WEB.test(r) && extensionPublique(r)
  && !SECRETS.test(r) && !donnee(r) && !/(^|\/)\.DS_Store$/.test(r));
for (const id of EXEMPLES_LISIBLES) {
  const src = path.join(racine, 'extensions/modules', id);
  if (fs.existsSync(src)) fs.cpSync(src, path.join(tmp, nomWeb, 'Documentations/exemples/modules', id), { recursive: true });
}
zipper(path.join(tmp, nomWeb), nomWeb, `${nomWeb}-web`);
// L'app livrée doit être celle de cette version (sa version suit celle du serveur).
try {
  const fiche = JSON.parse(fs.readFileSync(path.join(racine, 'telechargements/larka.json'), 'utf8'));
  const apk = fs.readFileSync(path.join(racine, 'telechargements/larka.apk'));
  const sha = crypto.createHash('sha256').update(apk).digest('hex');
  if (fiche.version !== version) console.log(`  ⚠ telechargements/larka.apk est l'app ${fiche.versionName}, pas une ${version}-rN : reconstruisez-la (npm run apk)`);
  else if (fiche.sha256 !== sha) console.log('  ⚠ telechargements/larka.apk ne correspond pas à larka.json (empreinte SHA-256) : recopiez les deux fichiers ensemble');
  else console.log(`  app livrée : ${fiche.versionName} (sha256 ${sha.slice(0, 12)}…)`);
} catch (_) { /* pas d'app : signalé ci-dessous */ }
if (!fs.existsSync(path.join(racine, 'telechargements/larka.apk'))) console.log('  (sans app dans telechargements/ : lancez d\'abord « npm run apk » pour que le serveur la propose)');

// ── App Android ─────────────────────────────────────────────────────────────
const nomApp = `LARKA_GMAO-${version}-android`;
const dossierApp = path.join(tmp, nomApp);
// Le banc d'essai (essais/) reste au dépôt : il compare l'app à un serveur PHP de développement.
copier(ici, dossierApp, (r) => !/^(node_modules|www|dist|larka-web|essais)(\/|$)/.test(r)
  && !/^android\/(\.gradle|build|app\/build|app\/src\/main\/assets\/public|capacitor-cordova-android-plugins\/src\/main)(\/|$)/.test(r)
  && !/^android\/(local\.properties|app\/src\/main\/assets\/capacitor\.(config|plugins)\.json)$/.test(r)
  && !SECRETS.test(r));
const web = path.join(dossierApp, 'larka-web');
for (const f of ['index.html', 'js', 'css', 'lang', 'extensions', 'favicon.svg', 'icon.png', 'icon-512.png', 'manifest.webmanifest',
  'LICENSE', 'licenses', 'THIRD-PARTY-NOTICES.md', 'version.json', 'demo', 'api/index.php', 'api/AideFiches.php']) {
  if (fs.existsSync(path.join(racine, f))) { fs.mkdirSync(path.dirname(path.join(web, f)), { recursive: true }); fs.cpSync(path.join(racine, f), path.join(web, f), { recursive: true }); }
}
fs.writeFileSync(path.join(web, 'LISEZ-MOI.txt'), `Copie des fichiers de l'interface de Larka ${version} dont la construction de l'app a besoin
(npm run apk les y prend). Ce n'est pas un serveur : le serveur est dans LARKA_GMAO-${version}-web.zip.
`);
zipper(dossierApp, nomApp);
fs.rmSync(tmp, { recursive: true, force: true });

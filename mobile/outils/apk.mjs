// npm run apk — construit l'app Android signée, toujours de la même façon.
//
//   1. dépendances installées si besoin (npm install) ;
//   2. clé de publication : créée la PREMIÈRE fois dans ~/.larka/android/ (ou $LARKA_CLES),
//      puis toujours réutilisée. Sans la même clé, Android refuse d'installer une nouvelle
//      version par-dessus l'ancienne : il faudrait désinstaller, ce qui efface les données ;
//   3. numéro de version : tiré de la version de Larka (2.1.1 → 20101) suivi d'un compteur de
//      constructions (gardé avec la clé) : 2010101, 2010102… toujours croissant ;
//   4. construction (app + Android), signature ;
//   5. dist/larka.apk + dist/larka.json ; si l'app est construite dans le dossier d'un serveur
//      Larka, copie dans son dossier telechargements/ (QR « Installer l'app », mises à jour).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const ici = path.resolve(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname)), '..');
const windows = process.platform === 'win32';
const larka = fs.existsSync(path.join(ici, 'larka-web/api/index.php')) ? path.join(ici, 'larka-web') : path.join(ici, '..');
const cles = path.resolve(process.env.LARKA_CLES || path.join(os.homedir(), '.larka', 'android'));
const coffre = path.join(cles, 'larka-release.jks');
const proprietes = path.join(cles, 'signature.properties');
const compteurs = path.join(cles, 'versions.json');

const etape = (t) => console.log(`\n\x1b[1m▶ ${t}\x1b[0m`);
const lancer = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: windows, ...opts });
  if (r.status !== 0) { console.error(`\n✗ Échec : ${cmd} ${args.join(' ')}`); process.exit(r.status || 1); }
};

// ── 1. Dépendances ──────────────────────────────────────────────────────────
if (!fs.existsSync(path.join(ici, 'node_modules/@capacitor/android'))) {
  etape('Installation des dépendances (npm install)');
  lancer('npm', ['install'], { cwd: ici });
}

// ── 2. Clé de publication ───────────────────────────────────────────────────
function trouverKeytool() {
  const noms = windows ? ['keytool.exe'] : ['keytool'];
  const candidats = [];
  if (process.env.JAVA_HOME) candidats.push(path.join(process.env.JAVA_HOME, 'bin'));
  try {
    const java = execFileSync(windows ? 'where' : 'which', ['java'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
    if (java) candidats.push(path.dirname(fs.realpathSync(java)));
  } catch (_) { /* pas de java dans le PATH */ }
  for (const d of ['/opt/android-studio/jbr/bin', path.join(os.homedir(), 'android-studio/jbr/bin'), '/usr/local/android-studio/jbr/bin',
    'C:\\Program Files\\Android\\Android Studio\\jbr\\bin']) candidats.push(d);
  try { for (const j of fs.readdirSync('/usr/lib/jvm')) candidats.push(path.join('/usr/lib/jvm', j, 'bin')); } catch (_) { /* rien */ }
  for (const d of candidats) for (const n of noms) if (fs.existsSync(path.join(d, n))) return path.join(d, n);
  try { execFileSync(noms[0], ['-help'], { stdio: 'ignore' }); return noms[0]; } catch (_) { return null; }
}

if (!fs.existsSync(coffre) || !fs.existsSync(proprietes)) {
  if (fs.existsSync(coffre) !== fs.existsSync(proprietes)) {
    console.error(`✗ ${cles} est incomplet (il faut larka-release.jks ET signature.properties). Restaurez votre copie de ce dossier.`);
    process.exit(1);
  }
  etape(`Création de la clé de publication (une seule fois) dans ${cles}`);
  const keytool = trouverKeytool();
  if (!keytool) { console.error('✗ keytool introuvable : il vient avec Java (JDK 17 ou plus), nécessaire de toute façon pour construire l\'app.'); process.exit(1); }
  fs.mkdirSync(cles, { recursive: true, mode: 0o700 });
  const mdp = crypto.randomBytes(24).toString('base64url');
  // Mot de passe passé par l'environnement, jamais sur la ligne de commande (visible des autres
  // utilisateurs du PC dans la liste des processus).
  lancer(keytool, ['-genkeypair', '-keystore', coffre, '-storetype', 'PKCS12', '-alias', 'larka', '-keyalg', 'RSA', '-keysize', '4096',
    '-validity', '10000', '-storepass:env', 'LARKA_MDP_CLE', '-keypass:env', 'LARKA_MDP_CLE', '-dname', 'CN=Larka GMAO, O=Larka'],
    { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, LARKA_MDP_CLE: mdp } });
  fs.writeFileSync(proprietes, [
    '# Clé de publication de l\'app Larka (outils/apk.mjs). À GARDER : sans elle, plus de mise à jour possible.',
    `storeFile=${coffre.replace(/\\/g, '/')}`, `storePassword=${mdp}`, 'keyAlias=larka', `keyPassword=${mdp}`, ''].join('\n'), { mode: 0o600 });
  try { fs.chmodSync(coffre, 0o600); } catch (_) { /* Windows */ }
  console.log(`
\x1b[43m\x1b[30m  IMPORTANT  \x1b[0m Sauvegardez MAINTENANT le dossier ${cles}
  (sur une clé USB, un coffre de mots de passe… plusieurs copies, hors de ce PC).
  Toutes les versions futures de l'app doivent être signées avec cette clé : si elle est
  perdue, les tablettes ne pourront plus être mises à jour sans désinstaller l'app (et donc
  perdre les données qui ne sont pas sur le serveur). Ne le mettez jamais dans un dépôt Git.
  Sur un autre PC : copiez ce dossier au même endroit, ou indiquez-le avec LARKA_CLES=…`);
} else {
  // Ancien chemin du coffre (dossier déplacé, autre PC) : on suit le dossier actuel.
  const p = fs.readFileSync(proprietes, 'utf8');
  if (!p.includes(`storeFile=${coffre.replace(/\\/g, '/')}`)) fs.writeFileSync(proprietes, p.replace(/^storeFile=.*$/m, `storeFile=${coffre.replace(/\\/g, '/')}`), { mode: 0o600 });
}

// ── 3. Numéro de version ────────────────────────────────────────────────────
// Capacitor 8 exige Node 22 : le dire tout de suite, pas après la construction de l'interface.
if (parseInt(process.versions.node, 10) < 22) {
  console.error(`✗ Node ${process.versions.node} : il faut Node 22 ou plus (Capacitor 8). Sur Debian : paquets NodeSource 22.x.`);
  process.exit(1);
}
const version = JSON.parse(fs.readFileSync(path.join(larka, 'version.json'), 'utf8')).version;
const [a, b, c] = String(version).split('.').map((x) => parseInt(x, 10) || 0);
const base = a * 10000 + b * 100 + c;
let deja = {};
try { deja = JSON.parse(fs.readFileSync(compteurs, 'utf8')); } catch (_) { deja = {}; }
const rev = (deja[version] || 0) + 1;
if (rev > 99) { console.error(`✗ 99 constructions de la version ${version} : passez à la version suivante de Larka.`); process.exit(1); }
const versionCode = base * 100 + rev;
const versionName = `${version}-r${rev}`;
etape(`Larka ${version} → app ${versionName} (code ${versionCode})`);

// ── 4. Construction ─────────────────────────────────────────────────────────
const env = { ...process.env, LARKA_APP_VERSION: versionName, LARKA_APP_CODE: String(versionCode) };
etape('Construction de l\'app');
lancer(process.execPath, [path.join(ici, 'construire.mjs'), larka], { cwd: ici, env });
lancer(process.execPath, [path.join(ici, 'outils/preparer-natif.mjs')], { cwd: ici, env });
lancer('npx', ['cap', 'sync', 'android'], { cwd: ici, env });
etape('Construction Android et signature');
lancer(windows ? 'gradlew.bat' : './gradlew', ['assembleRelease', `-PlarkaSignature=${proprietes}`, `-PlarkaVersionCode=${versionCode}`, `-PlarkaVersionName=${versionName}`],
  { cwd: path.join(ici, 'android'), env });

// ── 5. Résultat ─────────────────────────────────────────────────────────────
const produit = path.join(ici, 'android/app/build/outputs/apk/release/app-release.apk');
if (!fs.existsSync(produit)) { console.error(`✗ APK introuvable : ${produit}`); process.exit(1); }
deja[version] = rev;
fs.writeFileSync(compteurs, JSON.stringify(deja, null, 2));
const dist = path.join(ici, 'dist');
fs.mkdirSync(dist, { recursive: true });
const octets = fs.readFileSync(produit);
const fiche = { version, versionName, versionCode, taille: octets.length, sha256: crypto.createHash('sha256').update(octets).digest('hex'), date: new Date().toISOString() };
fs.writeFileSync(path.join(dist, 'larka.apk'), octets);
fs.writeFileSync(path.join(dist, `larka-${versionName}.apk`), octets);
fs.writeFileSync(path.join(dist, 'larka.json'), JSON.stringify(fiche, null, 2));
let serveur = null;
const racineServeur = path.join(ici, '..');
if (fs.existsSync(path.join(racineServeur, 'api/index.php')) && fs.existsSync(path.join(racineServeur, 'router.php'))) {
  serveur = path.join(racineServeur, 'telechargements');
  fs.mkdirSync(serveur, { recursive: true });
  fs.writeFileSync(path.join(serveur, 'larka.apk'), octets);
  fs.writeFileSync(path.join(serveur, 'larka.json'), JSON.stringify(fiche, null, 2));
}
console.log(`
\x1b[32m✓ App ${versionName} prête\x1b[0m (${(octets.length / 1048576).toFixed(1)} Mo)
  ${path.join(dist, 'larka.apk')}
  ${serveur ? `copiée aussi dans ${serveur} : le serveur la propose (QR « Installer l'app », mises à jour).`
    : `Pour que votre serveur la propose : copiez dist/larka.apk et dist/larka.json dans son dossier telechargements/.`}
  Clé de publication : ${cles} (gardez-en des copies).`);

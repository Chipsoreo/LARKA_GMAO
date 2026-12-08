// Construit l'app mobile de Larka dans www/ :
//   interface de Larka (inchangée) + serveur de Larka en JavaScript + SQLite.
//   node construire.mjs [racine de Larka]
//   (défaut : larka-web/ s'il existe — paquet Android autonome —, sinon le dossier parent)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

const ici = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const larka = path.resolve(process.argv[2] || (fs.existsSync(path.join(ici, 'larka-web/api/index.php')) ? path.join(ici, 'larka-web') : path.join(ici, '..')));
const www = path.join(ici, 'www');
if (!fs.existsSync(path.join(larka, 'api/index.php'))) { console.error(`Larka introuvable dans ${larka}`); process.exit(1); }

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www, { recursive: true });

// 1. Interface : les fichiers que le navigateur charge, tels quels.
for (const f of ['index.html', 'js', 'css', 'favicon.svg', 'icon.png', 'icon-512.png', 'LICENSE', 'licenses', 'THIRD-PARTY-NOTICES.md']) {
  if (fs.existsSync(path.join(larka, f))) fs.cpSync(path.join(larka, f), path.join(www, f), { recursive: true });
}
fs.mkdirSync(path.join(www, 'lang'), { recursive: true });
fs.copyFileSync(path.join(larka, 'lang/traductions.json'), path.join(www, 'lang/traductions.json'));

fs.copyFileSync(path.join(ici, 'node_modules/bcryptjs/LICENSE'), path.join(www, 'licenses/BCRYPTJS-LICENSE.txt'));

// Version de l'app (posée par « npm run apk ») : comparée à celle que propose le serveur central.
fs.writeFileSync(path.join(www, 'app-version.json'), JSON.stringify({ versionName: process.env.LARKA_APP_VERSION || null, versionCode: Number(process.env.LARKA_APP_CODE) || 0 }));

// 1 bis. Allègement de la copie (les sources de Larka ne sont pas touchées) : espaces et
//    commentaires retirés, syntaxe compactée, mais tous les noms gardés (les scripts de
//    l'interface se partagent des fonctions globales). Bibliothèques déjà réduites
//    (*.min.js, vendor/) laissées telles quelles ; en cas d'erreur, le fichier reste intact.
//    LARKA_SANS_REDUCTION=1 pour construire sans (débogage).
if (!process.env.LARKA_SANS_REDUCTION) {
  const { transformSync } = await import('esbuild');
  let avant = 0, apres = 0;
  const reduire = (f, loader) => {
    const src = fs.readFileSync(f, 'utf8');
    try {
      const { code } = transformSync(src, { loader, minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false, target: ['chrome100'], charset: 'utf8', legalComments: 'inline', logLevel: 'silent' });
      if (code.length < src.length) { fs.writeFileSync(f, code); avant += src.length; apres += code.length; }
    } catch { /* syntaxe que esbuild refuse : copie d'origine */ }
  };
  (function parcourir(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'vendor') parcourir(f); }
      else if (/\.js$/.test(e.name) && !/\.min\.js$/.test(e.name)) reduire(f, 'js');
      else if (/\.css$/.test(e.name) && !/\.min\.css$/.test(e.name)) reduire(f, 'css');
    }
  })(path.join(www, 'js'));
  (function parcourir(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) parcourir(f); else if (/\.css$/.test(e.name)) reduire(f, 'css'); } })(path.join(www, 'css'));
  const tr = path.join(www, 'lang/traductions.json'), brut = fs.readFileSync(tr, 'utf8'), compact = JSON.stringify(JSON.parse(brut));
  fs.writeFileSync(tr, compact); avant += brut.length; apres += compact.length;
  console.log(`interface allégée : ${(avant / 1048576).toFixed(2)} → ${(apres / 1048576).toFixed(2)} Mo`);
}

// 2. Page : le pont est chargé avant tout le reste ; pas de manifeste ni de
//    service worker dans l'app (ils n'ont de sens que servis par un serveur).
let page = fs.readFileSync(path.join(www, 'index.html'), 'utf8');
// Même règle que la CSP du serveur (api/Csp.php) : aucun script inline, ni élément <script>
// ni attribut on…="…" (l'interface passe par data-lk-click). Le pont de Capacitor n'est pas
// concerné : il est injecté avant cette balise (ou au démarrage du document), hors de la page.
const CSP = "default-src 'self'; base-uri 'self'; form-action 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; "
  + "script-src 'self' 'wasm-unsafe-eval' blob:; script-src-elem 'self' blob:; script-src-attr 'none'; "
  + "style-src 'self' 'unsafe-inline'; font-src 'self' data:; "
  + "worker-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' blob: data:; object-src 'none'";
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(page)) { console.error('index.html : script inline, refusé par la CSP de l\'app'); process.exit(1); }
const tete = `<meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${CSP}">
  <script src="moteur/pont.js"></script>
  <link rel="stylesheet" href="moteur/mobile.css">`;
if (!page.includes('<meta charset="UTF-8">')) { console.error('index.html : <meta charset> introuvable'); process.exit(1); }
page = page.replace('<meta charset="UTF-8">', tete)
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace(/(href|src)="\/(favicon\.svg|icon\.png)"/g, '$1="$2"');
fs.writeFileSync(path.join(www, 'index.html'), page);

// 3. Moteur : serveur JavaScript + SQLite (worker), puis le pont et sa feuille de style.
execFileSync(process.execPath, [path.join(ici, 'construire-moteur.mjs'), path.join(www, 'moteur'), 'src/moteur.js', larka], { stdio: 'inherit' });
await build({ entryPoints: [path.join(ici, 'src/pont.js')], outfile: path.join(www, 'moteur/pont.js'), minify: true, target: ['chrome100'], logLevel: 'warning' });
fs.copyFileSync(path.join(ici, 'src/mobile.css'), path.join(www, 'moteur/mobile.css'));

const taille = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? taille(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
console.log(`www/ prêt : ${(taille(www) / 1048576).toFixed(1)} Mo`);

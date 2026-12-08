// Assemble le moteur de l'app : le serveur de Larka en JavaScript (src/serveur/)
// et SQLite en WebAssembly, dans un seul worker.
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { livrees, aideFiches } from './outils/livrees.mjs';
const racine = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const sortie = process.argv[2] || path.join(racine, 'www/moteur');
const larka = path.resolve(process.argv[4] || path.join(racine, '..'));
let version = '';
try { version = 'V' + JSON.parse(fs.readFileSync(path.join(larka, 'version.json'), 'utf8')).version; } catch (_) { /* inconnue */ }

fs.rmSync(sortie, { recursive: true, force: true });
await build({
  entryPoints: [path.join(racine, process.argv[3] || 'src/moteur.js')],
  bundle: true, format: 'esm', outdir: sortie, minify: true, target: ['chrome100'],
  loader: { '.sql': 'text' },
  define: { __LARKA_VERSION__: JSON.stringify(version) },
  entryNames: '[name]', logLevel: 'warning',
});
// SQLite cherche son fichier .wasm à côté du worker.
fs.copyFileSync(path.join(racine, 'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm'), path.join(sortie, 'sqlite3.wasm'));
// Packs de langue, thèmes et modules livrés avec Larka : chargés par le worker à la demande.
fs.writeFileSync(path.join(sortie, 'livrees.json'), JSON.stringify(livrees(larka)));
// Fiches de l'écran Aide : lues à la demande, à l'ouverture de l'écran.
fs.writeFileSync(path.join(sortie, 'aide.json'), JSON.stringify(aideFiches(larka)));
for (const f of fs.readdirSync(sortie)) console.log(String(fs.statSync(path.join(sortie, f)).size).padStart(10), f);

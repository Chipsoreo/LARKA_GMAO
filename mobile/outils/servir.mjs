// Essai dans un navigateur, sans téléphone : sert www/ sur http://127.0.0.1:8200
// (un simple serveur de fichiers — aucun PHP : tout tourne dans la page).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const www = path.join(path.dirname(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname))), 'www');
const port = Number(process.argv[2]) || 8200;
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml',
  png: 'image/png', wasm: 'application/wasm', woff2: 'font/woff2', pack: 'application/octet-stream' };
http.createServer((req, rep) => {
  const chemin = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  const fichier = path.join(www, chemin || 'index.html');
  if (!fichier.startsWith(www) || !fs.existsSync(fichier) || fs.statSync(fichier).isDirectory()) { rep.writeHead(404); return rep.end('Introuvable'); }
  rep.writeHead(200, { 'Content-Type': TYPES[path.extname(fichier).slice(1)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(fichier).pipe(rep);
}).listen(port, '127.0.0.1', () => console.log(`Larka mobile (essai) : http://127.0.0.1:${port}/`));

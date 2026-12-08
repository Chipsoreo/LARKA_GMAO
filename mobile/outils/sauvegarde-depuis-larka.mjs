// Fabrique une sauvegarde « Larka mobile » (.larkasauvegarde) à partir d'une
// installation Larka en SQLite : on la restaure ensuite dans l'app
// (écran de connexion → Sauvegarde → Restaurer) pour retrouver ses données.
//   node outils/sauvegarde-depuis-larka.mjs <racine de l'installation> <fichier.larkasauvegarde>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const [racine, sortie] = process.argv.slice(2);
if (!racine || !sortie) { console.error('Usage : node outils/sauvegarde-depuis-larka.mjs <racine> <fichier.larkasauvegarde>'); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(path.join(racine, 'config.json'), 'utf8'));
if ((cfg.base_de_donnees?.driver || 'sqlite') !== 'sqlite') { console.error('Cette installation n\'est pas en SQLite : migrez-la d\'abord (outil de migration de Larka).'); process.exit(1); }
const EXCLUS = /^data\/(cache|run|sessions|rate_limits|logs|backups|maj)\//;
const fichiers = [];
(function parcourir(rel) {
  const abs = path.join(racine, rel);
  if (!fs.existsSync(abs)) return;
  if (fs.statSync(abs).isDirectory()) { for (const f of fs.readdirSync(abs).sort()) parcourir(rel + '/' + f); return; }
  if (EXCLUS.test(rel) || /\.gitkeep$|-(wal|shm)$/.test(rel)) return;
  fichiers.push([rel, fs.readFileSync(abs)]);
}).call(null, 'data');
for (const f of ['.env', 'config.key']) if (fs.existsSync(path.join(racine, f))) fichiers.push([f, fs.readFileSync(path.join(racine, f))]);
// Réglages de l'app : base locale, rien qui dépende d'un serveur.
fichiers.push(['config.json', Buffer.from(JSON.stringify({
  _: 'Larka mobile : installation locale sur cet appareil (SQLite), sans serveur.',
  serveur: { host: '127.0.0.1', port: 0, env: 'prod', fuseau_horaire: cfg.serveur?.fuseau_horaire || '' },
  base_de_donnees: { driver: 'sqlite', path: cfg.base_de_donnees?.path || 'data/gmao.db' },
  superadmin_db: { driver: 'sqlite', path: cfg.superadmin_db?.path || 'data/superadmin.db' },
  securite: { session_duree_heures: 720 }, sauvegardes: { actif: false },
  microsoft_oauth: { actif: false }, google_oauth: { actif: false }, sharepoint: { actif: false },
  plans_presence: { actif: false }, push: { actif: false }, assistant: { actif: false }, smtp: { host: '' },
}, null, 2))]);
const tete = Buffer.from(JSON.stringify({ larka_mobile: 1, date: new Date().toISOString(), fichiers: fichiers.map(([p, d]) => [p, d.length]) }));
const n = Buffer.alloc(4); n.writeUInt32LE(tete.length, 0);
fs.writeFileSync(sortie, zlib.gzipSync(Buffer.concat([n, tete, ...fichiers.map(f => f[1])]), { level: 6 }));
console.log(`${fichiers.length} fichiers → ${sortie} (${(fs.statSync(sortie).size / 1048576).toFixed(1)} Mo)`);

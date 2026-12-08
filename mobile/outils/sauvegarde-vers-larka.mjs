// Le jour où un serveur prend le relais : dépose une sauvegarde de l'app
// (.larkasauvegarde) dans une installation Larka en SQLite. On migre ensuite,
// si on veut, vers MariaDB ou PostgreSQL avec l'outil de migration de Larka.
//   node outils/sauvegarde-vers-larka.mjs <fichier.larkasauvegarde> <racine de l'installation> [--ecraser]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const args = process.argv.slice(2);
const ecraser = args.includes('--ecraser');
const [archive, racine] = args.filter(a => !a.startsWith('--'));
if (!archive || !racine) { console.error('Usage : node outils/sauvegarde-vers-larka.mjs <fichier.larkasauvegarde> <racine> [--ecraser]'); process.exit(1); }
if (!fs.existsSync(path.join(racine, 'api/index.php'))) { console.error(`${racine} n'est pas une installation de Larka.`); process.exit(1); }
const brut = zlib.gunzipSync(fs.readFileSync(archive));
const n = brut.readUInt32LE(0);
const tete = JSON.parse(brut.subarray(4, 4 + n).toString('utf8'));
if (tete.larka_mobile !== 1 || !Array.isArray(tete.fichiers)) { console.error('Ce fichier n\'est pas une sauvegarde Larka mobile.'); process.exit(1); }
if (fs.existsSync(path.join(racine, 'data/gmao.db')) && !ecraser) {
  console.error('Cette installation a déjà une base (data/gmao.db). Relancez avec --ecraser pour la remplacer (faites-en d\'abord une copie).'); process.exit(1);
}
let pos = 4 + n, poses = 0; const aCote = [];
for (const [rel, taille] of tete.fichiers) {
  const octets = brut.subarray(pos, pos + taille); pos += taille;
  if (rel.includes('..') || path.isAbsolute(rel)) { console.error('Sauvegarde invalide.'); process.exit(1); }
  if (rel === 'config.json') continue;                          // les réglages du serveur restent ceux du serveur
  let cible = path.join(racine, rel);
  if ((rel === '.env' || rel === 'config.key') && fs.existsSync(cible) && !fs.readFileSync(cible).equals(octets)) {
    cible += '.mobile'; aCote.push(rel);                        // on n'écrase jamais les secrets du serveur
  }
  fs.mkdirSync(path.dirname(cible), { recursive: true });
  fs.writeFileSync(cible, octets); poses++;
}
console.log(`${poses} fichiers déposés dans ${racine} (sauvegarde du ${tete.date}).`);
if (aCote.length) console.log(`Secrets du téléphone posés à côté (${aCote.map(f => f + '.mobile').join(', ')}) : ceux du serveur n'ont pas été remplacés. Si des mots de passe enregistrés dans Larka (SMTP, tenants) ne se déchiffrent plus, reprenez GMAO_SECRET_KEY et config.key du téléphone.`);
console.log('config.json doit indiquer : "base_de_donnees": { "driver": "sqlite", "path": "data/gmao.db" }. Redémarrez Larka, puis connectez-vous avec les comptes du téléphone.');

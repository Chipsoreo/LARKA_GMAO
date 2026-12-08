// Fabrique les images sources de l'icône et de l'écran de lancement (assets/),
// à partir du logo de Larka. Ensuite : npx capacitor-assets generate
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
const ici = path.dirname(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname)));
const BLEU = '#2B7BE6', NUIT = '#0a1628';
const glyphe = `<g transform="translate(-9.5,5.5)"><rect x="40" y="28" width="15" height="56" rx="7" fill="#FFFFFF"/><rect x="40" y="69" width="44" height="15" rx="7" fill="#FFFFFF"/><rect x="63" y="25" width="30" height="30" rx="9" fill="#FFFFFF"/><rect x="63" y="25" width="30" height="30" rx="9" fill="#FFFFFF" transform="rotate(45 78 40)"/><circle cx="78" cy="40" r="8" fill="${BLEU}"/></g>`;
const svg = (contenu, fond) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">${fond ? `<rect width="120" height="120" fill="${fond}"/>` : ''}${contenu}</svg>`);
const ecrire = (nom, tampon, taille) => sharp(tampon, { density: 600 }).resize(taille, taille).png().toFile(path.join(ici, 'assets', nom));
fs.mkdirSync(path.join(ici, 'assets'), { recursive: true });
await ecrire('icon-only.png', svg(glyphe, BLEU), 1024);
await ecrire('icon-background.png', svg('', BLEU), 1024);
// Icône adaptative Android : le dessin tient dans les 2/3 centraux.
await ecrire('icon-foreground.png', svg(`<g transform="translate(60 60) scale(.62) translate(-60 -60)">${glyphe}</g>`), 1024);
const lancement = svg(`<g transform="translate(60 60) scale(.2) translate(-60 -60)"><rect width="120" height="120" rx="27" fill="${BLEU}"/>${glyphe}</g>`, NUIT);
await ecrire('splash.png', lancement, 2732);
await ecrire('splash-dark.png', lancement, 2732);
console.log('assets/ : icône et écran de lancement prêts');

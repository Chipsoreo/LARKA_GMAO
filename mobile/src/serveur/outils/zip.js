// Lecture d'un fichier dans une archive ZIP (paquets .larka, .larka_thematique),
// sans bibliothèque : répertoire central, entrées stockées ou compressées (deflate).
const u16 = (o, p) => o[p] | (o[p + 1] << 8);
const u32 = (o, p) => (o[p] | (o[p + 1] << 8) | (o[p + 2] << 16) | (o[p + 3] << 24)) >>> 0;

/** Liste les entrées : [{ nom, methode, tailleCompressee, taille, position }]. Lève une erreur si l'archive est illisible. */
export function entreesZip(o) {
  let fin = -1;
  for (let p = o.length - 22; p >= Math.max(0, o.length - 65557); p--) if (u32(o, p) === 0x06054b50) { fin = p; break; }
  if (fin < 0) throw new Error('Archive illisible.');
  const nb = u16(o, fin + 10);
  let p = u32(o, fin + 16);
  const entrees = [];
  for (let i = 0; i < nb; i++) {
    if (p + 46 > o.length || u32(o, p) !== 0x02014b50) throw new Error('Archive illisible.');
    const n = u16(o, p + 28), extra = u16(o, p + 30), com = u16(o, p + 32);
    entrees.push({ nom: new TextDecoder().decode(o.subarray(p + 46, p + 46 + n)), methode: u16(o, p + 10), tailleCompressee: u32(o, p + 20), taille: u32(o, p + 24), position: u32(o, p + 42) });
    p += 46 + n + extra + com;
  }
  return entrees;
}

/** Contenu d'une entrée (Uint8Array), ou null si elle n'existe pas. `max` borne la taille décompressée. */
export async function lireDansZip(o, nom, max = 64 * 1024 * 1024) {
  const e = entreesZip(o).find(x => x.nom === nom);
  if (!e) return null;
  if (e.taille > max) throw new Error('Fichier trop volumineux dans l\'archive.');
  const p = e.position;
  if (u32(o, p) !== 0x04034b50) throw new Error('Archive illisible.');
  const debut = p + 30 + u16(o, p + 26) + u16(o, p + 28);
  const brut = o.subarray(debut, debut + e.tailleCompressee);
  if (e.methode === 0) return brut.slice();
  if (e.methode !== 8) throw new Error('Archive illisible (compression non prise en charge).');
  // La taille annoncée par l'archive peut mentir (« bombe » de décompression) : la taille réelle
  // est comptée pendant la décompression, interrompue dès qu'elle dépasse `max`.
  const lecteur = new Blob([brut]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const morceaux = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lecteur.read();
    if (done) break;
    total += value.length;
    if (total > max) { try { await lecteur.cancel(); } catch (_) { /* déjà close */ } throw new Error('Fichier trop volumineux dans l\'archive.'); }
    morceaux.push(value);
  }
  const sortie = new Uint8Array(total);
  let p2 = 0;
  for (const m of morceaux) { sortie.set(m, p2); p2 += m.length; }
  return sortie;
}

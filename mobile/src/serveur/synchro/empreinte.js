// Valeurs canoniques et empreintes de lignes : les mêmes que api/Synchro.php (canon, nombre,
// empreinte), pour comparer une ligne du téléphone à celle du serveur sans la transférer.

/** Synchro::nombre */
export function nombre(f) {
  if (!Number.isFinite(f)) return String(f);
  if (Math.floor(f) === f && Math.abs(f) < 1e15) return f.toFixed(0);
  const [mant, exp] = f.toExponential(9).split('e');
  return mant.replace(/0+$/, '').replace(/\.$/, '') + 'e' + exp;
}

const NUMERIQUE = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
/** Synchro::canon — texteNumerique : la base du serveur rend les nombres en texte (PostgreSQL, MariaDB). */
export function canon(v, texteNumerique = false) {
  if (v === null || v === undefined) return '\0';
  if (v === true) return '1';
  if (v === false) return '0';
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < 1e15 ? String(v) : nombre(v);
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return [...v].map(o => o.toString(16).padStart(2, '0')).join('');
  const s = String(v);
  if (texteNumerique && s !== '' && NUMERIQUE.test(s)) return nombre(parseFloat(s));
  return s;
}

const hex = (o) => [...new Uint8Array(o)].map(x => x.toString(16).padStart(2, '0')).join('');
/** Synchro::empreinte — 16 premiers caractères du SHA-1 des « colonne=valeur » triés. */
export async function empreinte(ligne, colonnes, texteNumerique = false) {
  const p = [...colonnes].sort().map(c => c + '=' + canon(ligne[c], texteNumerique));
  return hex(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(p.join('\x1f')))).slice(0, 16);
}

/** Deux valeurs égales au sens de la synchronisation (types de SQLite et du JSON confondus). */
export const egales = (a, b) => canon(a) === canon(b);

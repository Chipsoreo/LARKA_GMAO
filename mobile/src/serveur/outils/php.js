// Petits équivalents PHP, là où la valeur exacte rendue compte (réponses comparées au serveur PHP).

/** Nombre flottant tel que l'écrit json_encode (serialize_precision = -1) : 1.0e-5, 1.0e+25… */
export function flottantPhp(x) {
  if (!Number.isFinite(x)) return null;
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  const [m, e] = x.toExponential().split('e');
  const decpt = parseInt(e, 10) + 1;
  if (decpt < -3 || decpt > 17) return (m.includes('.') ? m : m + '.0') + 'e' + (e[0] === '-' ? e : '+' + e.replace('+', ''));
  return String(x);
}

const echapper = (s) => {
  let o = '"';
  for (const c of String(s)) {
    const n = c.codePointAt(0);
    if (c === '"') o += '\\"';
    else if (c === '\\') o += '\\\\';
    else if (c === '/') o += '\\/';
    else if (c === '\b') o += '\\b';
    else if (c === '\f') o += '\\f';
    else if (c === '\n') o += '\\n';
    else if (c === '\r') o += '\\r';
    else if (c === '\t') o += '\\t';
    else if (n < 0x20) o += '\\u' + n.toString(16).padStart(4, '0');
    else if (n < 0x80) o += c;
    else if (n <= 0xFFFF) o += '\\u' + n.toString(16).padStart(4, '0');
    else { const v = n - 0x10000; o += '\\u' + (0xD800 + (v >> 10)).toString(16) + '\\u' + (0xDC00 + (v & 0x3FF)).toString(16); }
  }
  return o + '"';
};

/**
 * json_encode($v) sans option, pour une valeur venue de json_decode($x, true) : un objet aux clés
 * 0, 1, 2… (ou vide) redevient une liste, comme un tableau PHP. Rend false si un nombre n'est pas
 * fini (json_encode échoue alors).
 */
export function jsonEncode(v) {
  try { return enc(v); } catch (e) { if (e === ECHEC) return false; throw e; }
}
const ECHEC = Symbol('échec');
function enc(v) {
  if (v === null || v === undefined) return 'null';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'number') { const f = flottantPhp(v); if (f === null) throw ECHEC; return f; }
  if (typeof v === 'string') return echapper(v);
  if (Array.isArray(v)) return '[' + v.map(enc).join(',') + ']';
  const cles = Object.keys(v);
  if (cles.every((k, i) => k === String(i))) return '[' + cles.map(k => enc(v[k])).join(',') + ']';
  return '{' + cles.map(k => echapper(k) + ':' + enc(v[k])).join(',') + '}';
}

const NUM = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/;
/** (float)$v : début numérique d'une chaîne, 0 sinon ; tableau non vide = 1. */
export function floatPhp(v) {
  if (v === null || v === undefined || v === false) return 0;
  if (v === true) return 1;
  if (typeof v === 'number') return v;
  if (Array.isArray(v)) return v.length ? 1 : 0;
  if (typeof v === 'object') return Object.keys(v).length ? 1 : 0;
  const m = NUM.exec(String(v));
  return m ? parseFloat(m[0]) : 0;
}
/** (int)$v. */
export function intPhp(v) {
  const f = floatPhp(v);
  return Number.isFinite(f) ? Math.trunc(f) : 0;
}
/** basename() (séparateur « / »). */
export function basenamePhp(s) {
  s = String(s ?? '').replace(/\/+$/, '');
  return s.slice(s.lastIndexOf('/') + 1);
}
/** pathinfo($s, PATHINFO_EXTENSION). */
export function extensionPhp(s) {
  const b = basenamePhp(s), k = b.lastIndexOf('.');
  return k < 0 ? '' : b.slice(k + 1);
}
/** trim() de PHP (espace, \t, \n, \r, \0, \x0B). */
export const trimPhp = (s) => String(s ?? '').replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
/** Valeur « vraie » au sens de PHP pour une chaîne (?: , if) : ni '' ni '0'. */
export const chaineVraie = (s) => s !== '' && s !== '0';

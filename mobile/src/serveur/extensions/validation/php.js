// Petites fonctions qui reproduisent le comportement de PHP là où il diffère de
// JavaScript : la validation d'un module doit refuser et accepter exactement
// les mêmes déclarations que le serveur.
export const objet = (v) => v !== null && typeof v === 'object';
/** is_array() : en PHP, un objet JSON et une liste JSON sont tous deux des tableaux. */
export const tableau = objet;
export const taille = (v) => (Array.isArray(v) ? v.length : objet(v) ? Object.keys(v).length : 0);
export const scalaire = (v) => ['string', 'number', 'boolean'].includes(typeof v);
/** (string)$v */
export const chaine = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : objet(v) ? 'Array' : String(v));
/** empty($v) */
export const vide = (v) => v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (objet(v) && taille(v) === 0);
/** isset($v) */
export const pose = (v) => v !== undefined && v !== null;
/** (int)$v */
export function entier(v) { if (v === true) return 1; if (objet(v)) return taille(v) ? 1 : 0; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; }
/** (float)$v */
export function flottant(v) { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? n : 0; }
export const estNumerique = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v) && v.trim() !== '');
/** mb_strlen / mb_substr */
export const longueur = (s) => [...String(s)].length;
export const couper = (s, n, debut = 0) => [...String(s)].slice(debut, debut + n).join('');
/** Valeurs d'un tableau PHP (liste ou objet), dans l'ordre. */
export const valeurs = (v) => (Array.isArray(v) ? v : objet(v) ? Object.values(v) : []);
/** Paires [clé, valeur] d'un tableau PHP ; pour une liste, les clés sont les indices. */
export const paires = (v) => (Array.isArray(v) ? v.map((x, i) => [i, x]) : objet(v) ? Object.entries(v) : []);
/** (array)$v : un scalaire devient une liste d'un élément, null une liste vide. */
export const enTableau = (v) => (v === null || v === undefined ? [] : objet(v) ? v : [v]);
export const uniques = (liste) => [...new Set(liste)];
/** Tableau PHP vide ou non : rend [] (liste) si l'objet construit est vide, pour le même JSON que PHP. */
export const ouListe = (o) => (taille(o) ? o : []);
/** ucfirst() */
export const majuscule = (s) => (s === '' ? s : s[0].toUpperCase() + s.slice(1));
/** preg_match avec un motif écrit à la PHP (« /…/i », « #…# »). */
export function motif(m) { const f = m.lastIndexOf(m[0]); return new RegExp(m.slice(1, f), m.slice(f + 1).replace(/[^imsu]/g, '')); }
/** trim() de PHP */
export const rogner = (s) => String(s).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

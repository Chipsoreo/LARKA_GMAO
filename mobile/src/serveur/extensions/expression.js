// Porte api/extensions/declaratif/Expression.php, partie ÉVALUATION : les
// formules d'un module arrivent déjà compilées en arbre dans sa déclaration
// (la compilation se fait côté PHP, à la validation du module).
// Aucun eval : l'arbre est parcouru, les fonctions sont une liste close.
const z = (n) => String(n).padStart(2, '0');
const chaine = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : Array.isArray(v) || typeof v === 'object' ? 'Array' : String(v));
const estNum = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v));
const flottant = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const entier = (v) => Math.trunc(flottant(v));
const arrondi = (x, d) => { const r = Number(Math.round(Number(Math.abs(x) + 'e' + d)) + 'e-' + d); return Number.isFinite(r) ? Math.sign(x) * r : x; };
const lettres = (s) => [...s];
const vrai = (v) => (typeof v === 'string' ? v !== '' && v !== '0' && v.toLowerCase() !== 'false' : Array.isArray(v) ? v.length > 0 : v !== null && typeof v === 'object' ? Object.keys(v).length > 0 : !!v);
function egal(g, d) {
  if (g === null || g === undefined || d === null || d === undefined) return (g ?? null) === (d ?? null);
  if (estNum(g) && estNum(d)) return flottant(g) === flottant(d);
  if (typeof g === 'boolean' || typeof d === 'boolean') return vrai(g) === vrai(d);
  return chaine(g) === chaine(d);
}
/** Égalité « == » de PHP, pour in_array() sans mode strict. */
function egalLache(a, b) {
  if (a === null || a === undefined) return b === null || b === undefined || b === '' || b === false || b === 0;
  if (b === null || b === undefined) return egalLache(b, a);
  if (typeof a === 'boolean' || typeof b === 'boolean') return vrai(a) === vrai(b);
  if (estNum(a) && estNum(b)) return flottant(a) === flottant(b);
  return chaine(a) === chaine(b);
}
const comparer = (g, d) => { if (estNum(g) && estNum(d)) return Math.sign(flottant(g) - flottant(d)); const a = chaine(g), b = chaine(d); return a < b ? -1 : a > b ? 1 : 0; };
function aplatir(a) { const out = []; const va = (x) => { if (Array.isArray(x)) x.forEach(va); else if (x !== null && typeof x === 'object') Object.values(x).forEach(va); else out.push(x); }; va(a); return out; }
const nombres = (a) => aplatir(a).filter(estNum).map(flottant);
const somme = (n) => n.reduce((x, y) => x + y, 0);
const uniques = (liste) => { const out = []; for (const v of liste) if (!out.some(x => egalLache(x, v))) out.push(v); return out; };

// ── Dates (heure locale, comme date() et strtotime() côté PHP) ──────────────
/** Horodatage en secondes ; 0 si la valeur n'est pas une date. */
function ts(v) {
  if (estNum(v)) return entier(v);
  const s = chaine(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
  if (m) {
    if (m[7]) { const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}${m[7].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`); return Number.isNaN(t) ? 0 : Math.floor(t / 1000); }
    const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    return Number.isNaN(d.getTime()) ? 0 : Math.floor(d.getTime() / 1000);
  }
  const fr = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);                       // « m/d/Y » pour strtotime()
  if (fr) { const d = new Date(+fr[3], +fr[1] - 1, +fr[2]); return Number.isNaN(d.getTime()) ? 0 : Math.floor(d.getTime() / 1000); }
  return 0;
}
const D = (t) => new Date(t * 1000);
const jour = (d) => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
const heure = (d) => `${z(d.getHours())}:${z(d.getMinutes())}`;
const dateOu = (v, f) => { const t = ts(v); return t ? f(D(t), t) : null; };
function isoComplet(d) { const o = -d.getTimezoneOffset(), a = Math.abs(o); return `${jour(d)}T${heure(d)}:${z(d.getSeconds())}${o >= 0 ? '+' : '-'}${z(Math.floor(a / 60))}:${z(a % 60)}`; }
function decaler(v, n, unite) {
  return dateOu(v, (d) => { if (unite === 'days') d.setDate(d.getDate() + n); else if (unite === 'months') d.setMonth(d.getMonth() + n); else d.setFullYear(d.getFullYear() + n); return jour(d); });
}
const ecart = (a, b, unite) => { const x = ts(a), y = ts(b); return x && y ? Math.floor((x - y) / unite) : null; };
function ecartMois(a, b) { const x = ts(a), y = ts(b); if (!x || !y) return null; const p = D(x), q = D(y); return (p.getFullYear() - q.getFullYear()) * 12 + (p.getMonth() - q.getMonth()); }
function semaineIso(d) { const c = new Date(d.getFullYear(), d.getMonth(), d.getDate()); c.setDate(c.getDate() + 3 - ((c.getDay() + 6) % 7)); const an = new Date(c.getFullYear(), 0, 4); return 1 + Math.round(((c - an) / 86400000 - 3 + ((an.getDay() + 6) % 7)) / 7); }
const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOIS = [null, 'janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

// ── Textes ───────────────────────────────────────────────────────────────────
function remplir(v, n, c, gauche) { n = Math.max(0, Math.min(n, 200)); if (c === '') c = ' '; while (lettres(v).length < n) v = gauche ? c + v : v + c; return v; }
const sansAccents = (v) => v.replace(/œ/g, 'oe').replace(/Œ/g, 'OE').replace(/æ/g, 'ae').replace(/Æ/g, 'AE').replace(/ß/g, 'ss').replace(/€/g, 'EUR').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '');
function masquer(v, debut, fin) { const l = lettres(v), n = l.length; debut = Math.max(0, Math.min(debut, n)); fin = Math.max(0, Math.min(fin, n - debut)); const cache = n - debut - fin; return cache <= 0 ? v : l.slice(0, debut).join('') + '•'.repeat(cache) + l.slice(n - fin).join(''); }
const euros = (x) => { const [e, d] = Math.abs(arrondi(x, 2)).toFixed(2).split('.'); return (x < 0 ? '-' : '') + e.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + d + ' €'; };
function trier(a) { const x = aplatir(a); x.sort((p, q) => (estNum(p) && estNum(q) ? flottant(p) - flottant(q) : comparer(chaine(p), chaine(q)))); return x.map(chaine).join(', '); }

const FONCTIONS = {
  sum: (a) => somme(nombres(a)),
  avg: (a) => { const n = nombres(a); return n.length ? somme(n) / n.length : null; },
  min: (a) => { const n = nombres(a); return n.length ? Math.min(...n) : null; },
  max: (a) => { const n = nombres(a); return n.length ? Math.max(...n) : null; },
  count: (a) => aplatir(a).length,
  length: (a) => (a[0] !== null && typeof a[0] === 'object' ? Object.keys(a[0]).length : lettres(chaine(a[0])).length),
  contains: (a) => (a[0] !== null && typeof a[0] === 'object' ? Object.values(a[0]).some(x => egalLache(x, a[1])) : chaine(a[0]).includes(chaine(a[1]))),
  startsWith: (a) => chaine(a[0]).startsWith(chaine(a[1])),
  endsWith: (a) => chaine(a[0]).endsWith(chaine(a[1])),
  lower: (a) => chaine(a[0]).toLowerCase(),
  upper: (a) => chaine(a[0]).toUpperCase(),
  trim: (a) => chaine(a[0]).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, ''),
  replace: (a) => (chaine(a[1]) === '' ? chaine(a[0]) : chaine(a[0]).split(chaine(a[1])).join(chaine(a[2]))),
  concat: (a) => a.map(chaine).join(''),
  round: (a) => arrondi(flottant(a[0]), entier(a[1] ?? 0)),
  floor: (a) => Math.floor(flottant(a[0])),
  ceil: (a) => Math.ceil(flottant(a[0])),
  abs: (a) => Math.abs(flottant(a[0])),
  now: () => isoComplet(new Date()),
  today: () => jour(new Date()),
  date: (a) => dateOu(a[0], jour),
  formatDate: (a) => dateOu(a[0], (d) => { const j = `${z(d.getDate())}/${z(d.getMonth() + 1)}`, an = d.getFullYear(); switch (chaine(a[1])) { case 'long': return `${j}/${an} ${heure(d)}`; case 'jour': return j; case 'mois': return `${z(d.getMonth() + 1)}/${an}`; case 'annee': return String(an); case 'iso': return jour(d); case 'heure': return heure(d); default: return `${j}/${an}`; } }),
  addDays: (a) => decaler(a[0], entier(a[1]), 'days'),
  addMonths: (a) => decaler(a[0], entier(a[1]), 'months'),
  addYears: (a) => decaler(a[0], entier(a[1]), 'years'),
  addHours: (a) => dateOu(a[0], (d, t) => { const x = D(t + entier(a[1]) * 3600); return `${jour(x)} ${heure(x)}`; }),
  addMinutes: (a) => dateOu(a[0], (d, t) => { const x = D(t + entier(a[1]) * 60); return `${jour(x)} ${heure(x)}`; }),
  diffDays: (a) => ecart(a[0], a[1], 86400),
  diffHours: (a) => ecart(a[0], a[1], 3600),
  diffMinutes: (a) => ecart(a[0], a[1], 60),
  diffMonths: (a) => ecartMois(a[0], a[1]),
  diffYears: (a) => Math.floor((ecartMois(a[0], a[1]) ?? 0) / 12),
  year: (a) => D(ts(a[0])).getFullYear(),
  month: (a) => D(ts(a[0])).getMonth() + 1,
  day: (a) => D(ts(a[0])).getDate(),
  weekNumber: (a) => semaineIso(D(ts(a[0]))),
  dayName: (a) => JOURS[D(ts(a[0])).getDay()] ?? null,
  monthName: (a) => MOIS[D(ts(a[0])).getMonth() + 1] ?? null,
  quarter: (a) => Math.ceil((D(ts(a[0])).getMonth() + 1) / 3),
  isWeekend: (a) => [0, 6].includes(D(ts(a[0])).getDay()),
  startOfMonth: (a) => { const d = D(ts(a[0])); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-01`; },
  endOfMonth: (a) => { const d = D(ts(a[0])); return jour(new Date(d.getFullYear(), d.getMonth() + 1, 0)); },
  startOfYear: (a) => `${D(ts(a[0])).getFullYear()}-01-01`,
  endOfYear: (a) => `${D(ts(a[0])).getFullYear()}-12-31`,
  daysInMonth: (a) => { const d = D(ts(a[0])); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); },
  age: (a) => { const n = ts(a[0]); if (!n) return null; const r = D(a[1] === undefined || a[1] === null ? Math.floor(Date.now() / 1000) : ts(a[1])), d = D(n); let ans = r.getFullYear() - d.getFullYear(); if ((r.getMonth() + 1) * 100 + r.getDate() < (d.getMonth() + 1) * 100 + d.getDate()) ans--; return ans; },
  workDays: (a) => { let x = ts(a[0]), y = ts(a[1]); if (!x || !y) return null; if (x > y) [x, y] = [y, x]; if ((y - x) / 86400 > 3660) return null; let n = 0; for (let t = x; t <= y; t += 86400) if (![0, 6].includes(D(t).getDay())) n++; return n; },
  isPast: (a) => ts(a[0]) > 0 && ts(a[0]) < Date.now() / 1000,
  isFuture: (a) => ts(a[0]) > Date.now() / 1000,
  isEmpty: (a) => estVide(a[0]),
  isNull: (a) => a[0] === null || a[0] === undefined,
  not: (a) => !vrai(a[0]),
  if: (a) => (vrai(a[0]) ? a[1] : a[2]),
  coalesce: (a) => a.find(v => v !== null && v !== undefined && v !== '') ?? null,
  substring: (a) => { const l = lettres(chaine(a[0])), d = entier(a[1]); const deb = d < 0 ? Math.max(0, l.length + d) : d; if (a[2] === undefined || a[2] === null) return l.slice(deb).join(''); const n = entier(a[2]); return (n < 0 ? l.slice(deb, l.length + n) : l.slice(deb, deb + n)).join(''); },
  padStart: (a) => remplir(chaine(a[0]), entier(a[1]), chaine(a[2] ?? '0'), true),
  padEnd: (a) => remplir(chaine(a[0]), entier(a[1]), chaine(a[2] ?? ' '), false),
  capitalize: (a) => { const l = lettres(chaine(a[0])); return (l[0] ?? '').toUpperCase() + l.slice(1).join(''); },
  title: (a) => chaine(a[0]).toLowerCase().replace(/(^|[^\p{L}\p{N}'’])(\p{L})/gu, (m, p, c) => p + c.toUpperCase()),
  initials: (a) => lettres(chaine(a[0]).trim().split(/[\s-]+/u).filter(m => m !== '').map(m => lettres(m)[0].toUpperCase()).join('')).slice(0, 6).join(''),
  slug: (a) => sansAccents(chaine(a[0])).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
  repeat: (a) => chaine(a[0]).repeat(Math.max(0, Math.min(entier(a[1]), 500))),
  reverse: (a) => lettres(chaine(a[0])).reverse().join(''),
  indexOf: (a) => { const i = chaine(a[0]).indexOf(chaine(a[1])); return i < 0 ? -1 : lettres(chaine(a[0]).slice(0, i)).length; },
  split: (a) => { const v = chaine(a[0]), sep = chaine(a[1]); if (sep === '') return v; const p = v.split(sep); return a[2] === undefined || a[2] === null ? p.length : (p[entier(a[2])] ?? null); },
  lines: (a) => chaine(a[0]).split(/\r\n|\r|\n/).length,
  wordCount: (a) => (chaine(a[0]).match(/[A-Za-zàâäéèêëîïôöùûüçÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ'-]+/g) || []).filter(m => /[A-Za-zàâäéèêëîïôöùûüçÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ]/.test(m)).length,
  stripAccents: (a) => sansAccents(chaine(a[0])),
  mask: (a) => masquer(chaine(a[0]), entier(a[1] ?? 2), entier(a[2] ?? 2)),
  pow: (a) => Math.pow(flottant(a[0]), flottant(a[1])),
  sqrt: (a) => (flottant(a[0]) < 0 ? null : Math.sqrt(flottant(a[0]))),
  mod: (a) => (entier(a[1]) === 0 ? null : entier(a[0]) % entier(a[1])),
  clamp: (a) => Math.max(flottant(a[1]), Math.min(flottant(a[0]), flottant(a[2]))),
  percent: (a) => (flottant(a[1]) === 0 ? null : arrondi(flottant(a[0]) / flottant(a[1]) * 100, entier(a[2] ?? 1))),
  ratio: (a) => (flottant(a[1]) === 0 ? null : flottant(a[0]) / flottant(a[1])),
  sign: (a) => Math.sign(flottant(a[0])),
  roundTo: (a) => (flottant(a[1]) === 0 ? flottant(a[0]) : arrondi(flottant(a[0]) / flottant(a[1]), 0) * flottant(a[1])),
  toNumber: (a) => { const s = chaine(a[0]).replace(/,/g, '.'); return estNum(s) ? flottant(s) : (a[1] ?? null); },
  euros: (a) => euros(flottant(a[0])),
  ifEmpty: (a) => (estVide(a[0]) ? a[1] : a[0]),
  switch: (a) => { const n = a.length; for (let i = 1; i + 1 < n; i += 2) if (egal(a[0], a[i])) return a[i + 1]; return (n - 1) % 2 === 1 ? a[n - 1] : null; },
  between: (a) => comparer(a[0], a[1]) >= 0 && comparer(a[0], a[2]) <= 0,
  first: (a) => aplatir([a[0]])[0] ?? null,
  last: (a) => { const x = aplatir([a[0]]); return x.length ? x[x.length - 1] : null; },
  nth: (a) => aplatir([a[0]])[entier(a[1])] ?? null,
  join: (a) => aplatir([a[0]]).map(chaine).join(chaine(a[1] ?? ', ')),
  unique: (a) => uniques(aplatir(a)).length,
  sortAsc: (a) => trier(a),
  median: (a) => { const n = nombres(a).sort((x, y) => x - y), c = n.length; return !c ? null : c % 2 ? n[(c - 1) / 2] : (n[c / 2 - 1] + n[c / 2]) / 2; },
  anyOf: (a) => aplatir(a).slice(1).some(x => egalLache(x, a[0])),
  allOf: (a) => { const r = aplatir(a).slice(1); return uniques(r).length === 1 && r.some(x => egalLache(x, a[0])); },
};
function estVide(v) { return v === null || v === undefined || v === '' || v === 0 || v === '0' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && v !== null && !Array.isArray(v) && !Object.keys(v).length); }

function noeud(n, ctx, p) {
  if (p > 30) return null;
  switch (n.t) {
    case 'litteral': return n.v;
    case 'reference': { let c = ctx; for (const m of n.chemin) { if (c === null || typeof c !== 'object' || !(m in c)) return null; c = c[m]; } return c === undefined ? null : c; }
    case 'unaire': { const v = noeud(n.v, ctx, p + 1); return n.op === '-' ? -flottant(v) : !vrai(v); }
    case 'binaire': {
      if (n.op === '&&') return vrai(noeud(n.g, ctx, p + 1)) && vrai(noeud(n.d, ctx, p + 1));
      if (n.op === '||') return vrai(noeud(n.g, ctx, p + 1)) || vrai(noeud(n.d, ctx, p + 1));
      const g = noeud(n.g, ctx, p + 1), d = noeud(n.d, ctx, p + 1);
      switch (n.op) {
        case '+': return typeof g === 'string' || typeof d === 'string' ? chaine(g) + chaine(d) : flottant(g) + flottant(d);
        case '-': return flottant(g) - flottant(d);
        case '*': return flottant(g) * flottant(d);
        case '/': return flottant(d) === 0 ? null : flottant(g) / flottant(d);
        case '%': return entier(d) === 0 ? null : entier(g) % entier(d);
        case '==': return egal(g, d);
        case '!=': case '<>': return !egal(g, d);
        case '>': return comparer(g, d) > 0;
        case '<': return comparer(g, d) < 0;
        case '>=': return comparer(g, d) >= 0;
        case '<=': return comparer(g, d) <= 0;
        default: return null;
      }
    }
    case 'appel': { const f = FONCTIONS[n.nom]; return f ? f(n.args.map(a => noeud(a, ctx, p + 1))) : null; }
    default: return null;
  }
}
/** Évalue un arbre compilé dans un contexte { record, user, reglages, today, variables }. */
export function evaluer(arbre, contexte) { const r = noeud(arbre, contexte, 0); return r === undefined ? null : r; }

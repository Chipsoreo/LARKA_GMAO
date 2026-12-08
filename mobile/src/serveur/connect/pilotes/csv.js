// Porte api/connect/pilotes/Csv.php : fichiers CSV déposés par une GTB (exports de
// télérelève, extractions de superviseur). Pièges gérés : encodage Windows ou UTF-8 (BOM),
// séparateur deviné, lignes parasites avant les titres, fichier en cours d'écriture,
// fichier tronqué, valeur non numérique, fichier en double.
//
// Dans l'app, les fichiers sont ceux déposés sur le téléphone dans data/connect/imports/…
// (fichiers de l'app, `env.fichiers`) : c'est la seule racine autorisée.
import { PiloteBase, etape, enDefaut, valeurLue, nombre } from './base.js';
import { dateHeure, tempsTexte } from '../connect.js';

export const RACINE = 'data/connect/imports';
const z = (n) => String(n).padStart(2, '0');
const maintenant = () => Math.floor(Date.now() / 1000);
async function sha1(o) { const h = new Uint8Array(await crypto.subtle.digest('SHA-1', typeof o === 'string' ? new TextEncoder().encode(o) : o)); return [...h].map(x => x.toString(16).padStart(2, '0')).join(''); }
const rogner = (s, car = ' \t\n\r\0\x0B') => { let a = 0, b = s.length; while (a < b && car.includes(s[a])) a++; while (b > a && car.includes(s[b - 1])) b--; return s.slice(a, b); };
const majuscule = (s) => (s === '' ? s : s[0].toUpperCase() + s.slice(1));

/** Chemin normalisé (« a/./b/../c » → « a/c »), ou null s'il sort des fichiers de l'app. */
function normaliser(chemin) {
  if (chemin.startsWith('/') || /^[a-z]:[\\/]/i.test(chemin)) return null;
  const out = [];
  for (const seg of chemin.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!out.length) return null; out.pop(); } else out.push(seg);
  }
  return out.join('/');
}
const estDossier = (fichiers, d) => d === RACINE || d === '' || RACINE.startsWith(d + '/') || (fichiers && fichiers.lister(d + '/').length > 0);

export function racines() { return [RACINE]; }
/** Dossier s'il est sous la racine autorisée : [dossier, null] ou [null, raison]. */
export function dossierAutorise(dossier, fichiers) {
  dossier = rogner(String(dossier ?? ''));
  if (dossier === '') return [null, 'Dossier non renseigné.'];
  if (dossier.includes('\0')) return [null, 'Chemin invalide.'];
  // Chemin absolu : hors des fichiers de l'app, donc hors de la racine autorisée.
  if (/^([\/\\]|[a-z]:[\\/])/i.test(dossier)) return [null, horsRacine(dossier)];
  const reel = normaliser(dossier);
  if (reel === null || !estDossier(fichiers, reel)) return [null, `Le dossier « ${dossier} » n'existe pas (ou n'est pas lisible par le serveur).`];
  if (reel === RACINE || reel.startsWith(RACINE + '/')) return [reel, null];
  return [null, horsRacine(dossier)];
}
const horsRacine = (dossier) => `Le dossier « ${dossier} » est hors des racines autorisées. L'administrateur du serveur peut en ajouter `
  + `dans config.json (connect.csv_racines). Racines actuelles : ${racines().join(', ')}.`;

/** str_getcsv($ligne, $sep, '"', $echap) de PHP ($echap : '' par défaut, ou '\\' : le caractère
 *  qui le suit dans un champ entre guillemets est pris tel quel, l'échappement compris, comme PHP). */
export function strGetcsv(l, sep, echap = '') {
  if (l === '') return [null];
  const out = [];
  let i = 0;
  for (;;) {
    let j = i;
    while (j < l.length && (l[j] === ' ' || l[j] === '\t') && l[j] !== sep) j++;
    if (l[j] === '"') {
      let v = ''; j++;
      for (;;) {
        if (j >= l.length) break;
        if (echap && l[j] === echap && j + 1 < l.length) { v += l[j] + l[j + 1]; j += 2; continue; }
        if (l[j] === '"') { if (l[j + 1] === '"') { v += '"'; j += 2; continue; } j++; break; }
        v += l[j++];
      }
      const k = l.indexOf(sep, j);
      v += k < 0 ? l.slice(j) : l.slice(j, k);
      out.push(v);
      if (k < 0) return out;
      i = k + sep.length;
    } else {
      const k = l.indexOf(sep, i);
      out.push(k < 0 ? l.slice(i) : l.slice(i, k));
      if (k < 0) return out;
      i = k + sep.length;
    }
  }
}

const TRANSLIT = { œ: 'oe', æ: 'ae', ß: 'ss', ø: 'o', đ: 'd', ł: 'l', þ: 'th', ð: 'd', ı: 'i' };
/** Csv::norm : minuscules, sans accents, lettres et chiffres seulement. */
export function norm(s) {
  s = rogner(String(s), ' \t"\'').toLowerCase();
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[œæßøđłþðı]/g, (c) => TRANSLIT[c]).replace(/[^a-z0-9]/g, '');
}
function devinerSeparateur(l) {
  const n = (c) => l.split(c).length - 1;
  let meilleur = ';', max = n(';');
  for (const c of [',', '\t']) if (n(c) > max) { max = n(c); meilleur = c; }
  return meilleur;
}
/** DateTime::createFromFormat('!' . $f, $texte) pour les formats du pilote ; null si refusé. */
function depuisFormat(f, texte) {
  const motifs = { d: '(\\d{1,2})', m: '(\\d{1,2})', Y: '(\\d{1,4})', H: '(\\d{1,2})', i: '(\\d{2})', s: '(\\d{2})' };
  const ordre = [];
  const re = new RegExp('^' + [...f].map(c => (motifs[c] ? (ordre.push(c), motifs[c]) : c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))).join('') + '$');
  const m = re.exec(texte);
  if (!m) return null;
  const v = { Y: 1970, m: 1, d: 1, H: 0, i: 0, s: 0 };
  ordre.forEach((c, k) => { v[c] = +m[k + 1]; });
  const d = new Date(v.Y, v.m - 1, v.d, v.H, v.i, v.s);
  if (v.Y < 100) d.setFullYear(v.Y);
  return `${String(d.getFullYear()).padStart(4, '0')}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
}
/** strtotime() des dates « JJ-MM-AAAA » / « JJ.MM.AAAA » (et ISO) ; secondes ou null. */
function strtotime(t) {
  const m = /^(\d{1,2})[-.](\d{1,2})[-.](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t.trim());
  if (m) { const [j, mo, a] = [+m[1], +m[2], +m[3]]; if (mo < 1 || mo > 12 || j < 1 || j > 31) return null; return Math.floor(new Date(a, mo - 1, j, +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime() / 1000); }
  return tempsTexte(t);
}
/** glob() : un motif de nom (« * », « ? », « […] »), sans les fichiers cachés pour « * » en tête. */
function motifRegex(motif) {
  let r = '';
  for (let i = 0; i < motif.length; i++) {
    const c = motif[i];
    if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else if (c === '[') { const k = motif.indexOf(']', i + 2); if (k < 0) r += '\\['; else { let cl = motif.slice(i + 1, k); if (cl[0] === '!') cl = '^' + cl.slice(1); r += '[' + cl.replace(/\\/g, '\\\\') + ']'; i = k; } }
    else r += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + r + '$');
}

export class PiloteCsv extends PiloteBase {
  static description() {
    return {
      protocole: 'csv', libelle: 'Fichiers CSV déposés',
      resume: 'GTB qui exportent des fichiers dans un dossier (partage réseau, FTP synchronisé).',
      collecte: 'fichier', port_defaut: null, intervalle_defaut: 300, hote: null, identifiant: null,
      champs: [
        { cle: 'dossier', libelle: 'Dossier des fichiers', type: 'texte', requis: true, aide: "Sous une racine autorisée par l'administrateur du serveur (par défaut data/connect/imports)." },
        { cle: 'motif', libelle: 'Noms de fichiers', type: 'texte', defaut: '*.csv', aide: 'Ex. GTB_EXPORT_*.csv' },
        { cle: 'format', libelle: 'Disposition', type: 'choix', defaut: 'long', options: [['long', 'Une ligne par valeur (repère, valeur)'], ['large', 'Une colonne par point']] },
        { cle: 'encodage', libelle: 'Encodage', type: 'choix', defaut: 'auto', options: [['auto', 'Détection automatique'], ['utf-8', 'UTF-8'], ['windows-1252', 'Windows (cp1252)'], ['iso-8859-1', 'ISO-8859-1']] },
        { cle: 'separateur', libelle: 'Séparateur', type: 'choix', defaut: 'auto', options: [['auto', 'Détection automatique'], [';', 'Point-virgule'], [',', 'Virgule'], ['tab', 'Tabulation']] },
        { cle: 'col_repere', libelle: 'Colonne du repère (format long)', type: 'texte', defaut: 'Repère' },
        { cle: 'col_valeur', libelle: 'Colonne de la valeur (format long)', type: 'texte', defaut: 'Valeur' },
        { cle: 'col_date', libelle: 'Colonne de la date', type: 'texte', defaut: 'Date' },
        { cle: 'col_heure', libelle: "Colonne de l'heure (si séparée)", type: 'texte', defaut: 'Heure' },
        { cle: 'col_etat', libelle: "Colonne de l'état (facultatif)", type: 'texte', defaut: 'Etat' },
        { cle: 'col_libelle', libelle: 'Colonne du libellé (découverte)', type: 'texte', defaut: 'Libellé' },
        { cle: 'col_unite', libelle: "Colonne de l'unité (découverte)", type: 'texte', defaut: 'Unité' },
        { cle: 'format_date', libelle: 'Format de date', type: 'choix', defaut: 'd/m/Y', options: [['d/m/Y', 'JJ/MM/AAAA'], ['Y-m-d', 'AAAA-MM-JJ'], ['m/d/Y', 'MM/JJ/AAAA'], ['d.m.Y', 'JJ.MM.AAAA']] },
        { cle: 'etats_normaux', libelle: 'États considérés comme normaux', type: 'texte', defaut: 'Normal,OK,Bon', aide: "Tout autre état rend la mesure douteuse (et peut déclencher une règle d'alarme)." },
        { cle: 'stabilite_secondes', libelle: "Attendre qu'un fichier soit stable depuis (s)", type: 'nombre', defaut: 10 },
        { cle: 'age_max_jours', libelle: 'Au premier passage, ignorer les fichiers plus vieux que (jours)', type: 'nombre', defaut: 7 },
      ],
      secrets: [],
      adresse: [{ cle: 'repere', libelle: 'Repère (format long)', type: 'texte', aide: 'Ex. GYM_TAMB' }, { cle: 'colonne', libelle: 'Colonne (format large)', type: 'texte' }],
      ecriture: false, decouverte: true,
    };
  }
  constructor(c, env) { super(c, env); this.lus = []; }
  p(cle, defaut) { const v = this.param(cle, defaut); return v === true ? '1' : v === false ? '' : String(v); }
  entier(cle, defaut) { const n = parseFloat(this.param(cle, defaut)); return Number.isFinite(n) ? Math.trunc(n) : 0; }

  /** Texte du fichier et encodage retenu. */
  texte(brut) {
    let enc = this.p('encodage', 'auto');
    if (brut[0] === 0xEF && brut[1] === 0xBB && brut[2] === 0xBF) { brut = brut.subarray(3); enc = 'utf-8'; }
    if (enc === 'auto') { try { new TextDecoder('utf-8', { fatal: true }).decode(brut); enc = 'utf-8'; } catch (_) { enc = 'windows-1252'; } }
    if (enc === 'utf-8') return [new TextDecoder('utf-8').decode(brut), enc];
    if (enc === 'windows-1252') return [new TextDecoder('windows-1252').decode(brut), enc];
    return [Array.from(brut, (b) => String.fromCharCode(b)).join(''), enc];          // ISO-8859-1 strict
  }

  analyser(brut) {
    const [txt, enc] = this.texte(brut);
    const lignes = txt.split(/\r\n|\n|\r/);
    while (lignes.length && rogner(lignes[lignes.length - 1]) === '') lignes.pop();
    let sep = this.p('separateur', 'auto');
    if (sep === 'tab') sep = '\t';
    const format = this.p('format', 'long');
    const attendues = format === 'long' ? [norm(this.p('col_repere', 'Repère')), norm(this.p('col_valeur', 'Valeur'))] : [norm(this.p('col_date', 'Date'))];
    let entete = -1;
    for (let i = 0; i < Math.min(30, lignes.length); i++) {
      const l = lignes[i];
      if (rogner(l) === '') continue;
      const s = sep === 'auto' ? devinerSeparateur(l) : sep;
      const champs = strGetcsv(l, s).map(x => norm(x ?? ''));
      if (attendues.filter(a => champs.includes(a)).length === attendues.length) { entete = i; sep = s; break; }
    }
    const res = { ok: false, encodage: enc, separateur: sep === '\t' ? 'tab' : sep, entete, colonnes: [], lignes: [], incompletes: 0, avertissements: [] };
    if (entete < 0) {
      res.erreur = 'ligne de titres introuvable (colonnes attendues : ' + (format === 'long' ? `${this.p('col_repere', 'Repère')}, ${this.p('col_valeur', 'Valeur')}` : this.p('col_date', 'Date')) + ')';
      return res;
    }
    if (entete > 0) res.avertissements.push(`${entete} ligne(s) avant les titres, ignorée(s)`);
    if (enc !== 'utf-8') res.avertissements.push(`encodage ${enc} converti en UTF-8`);
    const cols = strGetcsv(lignes[entete], sep);
    res.colonnes = cols.map(c => rogner(c ?? ''));
    const n = cols.length;
    for (let i = entete + 1; i < lignes.length; i++) {
      if (rogner(lignes[i]) === '') continue;
      const c = strGetcsv(lignes[i], sep);
      if (c.length < n) { res.incompletes++; continue; }       // ligne tronquée
      const l = new Map();
      res.colonnes.forEach((col, k) => l.set(col, c[k]));
      res.lignes.push(l);
    }
    if (res.incompletes) res.avertissements.push(`${res.incompletes} ligne(s) incomplète(s) ignorée(s) (fichier tronqué ?)`);
    res.ok = true;
    return res;
  }

  colonne(colonnes, voulue) {
    voulue = rogner(voulue);
    if (voulue === '') return null;
    const m = /^#(\d+)$/.exec(voulue);
    if (m) return colonnes[+m[1] - 1] ?? null;
    const n = norm(voulue);
    for (const c of colonnes) if (norm(c) === n) return c;
    return null;
  }

  /** Horodatage d'une ligne (date + heure), ou null. */
  horodatage(ligne, colonnes, repli) {
    const cd = this.colonne(colonnes, this.p('col_date', 'Date')), ch = this.colonne(colonnes, this.p('col_heure', 'Heure'));
    const d = cd !== null ? rogner(String(ligne.get(cd) ?? '')) : '';
    if (d === '') return repli ? dateHeure(repli) : null;
    const h = ch !== null ? rogner(String(ligne.get(ch) ?? '')) : '';
    const fmt = this.p('format_date', 'd/m/Y'), texte = rogner(d + ' ' + h);
    for (const f of [fmt + ' H:i:s', fmt + ' H:i', fmt]) { const r = depuisFormat(f, texte); if (r !== null) return r; }
    const t = strtotime(texte.replace(/\//g, '-'));
    return t !== null ? dateHeure(t) : (repli ? dateHeure(repli) : null);
  }

  /** Valeurs par repère (long) ou par colonne (large) : Map clé → [[horo, valeur, normal, etat] …]. */
  valeurs(a, mtime) {
    const out = new Map(), ajouter = (k, x) => { if (!out.has(k)) out.set(k, []); out.get(k).push(x); };
    const format = this.p('format', 'long');
    const normaux = this.p('etats_normaux', 'Normal,OK,Bon').split(',').map(norm);
    const cr = this.colonne(a.colonnes, this.p('col_repere', 'Repère')), cv = this.colonne(a.colonnes, this.p('col_valeur', 'Valeur')), ce = this.colonne(a.colonnes, this.p('col_etat', 'Etat'));
    const exclues = [this.colonne(a.colonnes, this.p('col_date', 'Date')), this.colonne(a.colonnes, this.p('col_heure', 'Heure'))].filter(x => x !== null && x !== '' && x !== '0');
    for (const l of a.lignes) {
      const horo = this.horodatage(l, a.colonnes, mtime);
      if (format === 'long') {
        if (cr === null || cv === null) break;
        const etat = ce !== null ? rogner(String(l.get(ce) ?? '')) : '';
        ajouter(rogner(String(l.get(cr) ?? '')), [horo, rogner(String(l.get(cv) ?? '')), etat === '' || normaux.includes(norm(etat)), etat]);
      } else {
        for (const [col, val] of l) { if (exclues.includes(col)) continue; ajouter(rogner(String(col)), [horo, rogner(String(val ?? '')), true, '']); }
      }
    }
    return out;
  }

  /** Fichiers du dossier, du plus ancien au plus récent. */
  fichiers(dossier) {
    const f = this.env.fichiers;
    if (!f) return [];
    const motif = (this.p('motif', '*.csv').trim() || '*.csv').replace(/\/+$/, '').split('/').pop();
    const re = motifRegex(motif), cache = !motif.startsWith('.');
    const stable = Math.max(0, this.entier('stabilite_secondes', 10)), t = maintenant();
    const out = [];
    for (const c of f.lister(dossier + '/')) {
      const nom = c.slice(dossier.length + 1);
      if (nom.includes('/') || (cache && nom.startsWith('.')) || !re.test(nom)) continue;
      const o = f.lire(c);
      if (!o) continue;
      const mtime = Math.floor((f.modifie ? f.modifie(c) ?? Date.now() : Date.now()) / 1000);
      out.push({ chemin: c, nom, taille: o.length, mtime, stable: t - mtime >= stable });
    }
    out.sort((x, y) => x.mtime - y.mtime || (x.nom < y.nom ? -1 : x.nom > y.nom ? 1 : 0));
    return out;
  }
  fichiersLus() { return this.lus; }

  async lire(points) {
    const out = {};
    this.lus = [];
    const [dossier, raison] = dossierAutorise(this.p('dossier', ''), this.env.fichiers);
    if (dossier === null) { for (const p of points) out[parseInt(p.Id, 10)] = enDefaut(raison); return out; }
    const deja = this.c._fichiers_traites && typeof this.c._fichiers_traites === 'object' ? { ...this.c._fichiers_traites } : {};
    const premier = !Object.keys(deja).length;
    const ageMax = Math.max(0, this.entier('age_max_jours', 7));
    const series = new Map();
    let nb = 0;
    const format = this.p('format', 'long');
    for (const f of this.fichiers(dossier)) {
      if (!f.stable) continue;                                     // encore en cours d'écriture
      if (premier && ageMax > 0 && f.mtime < maintenant() - ageMax * 86400) continue;
      if (f.taille > 20 * 1024 * 1024) { this.lus.push({ ...f, statut: 'rejete', message: 'fichier trop volumineux (> 20 Mo)', empreinte: await sha1(f.nom + f.taille + f.mtime), nb: 0 }); continue; }
      const brut = this.env.fichiers.lire(f.chemin);
      if (!brut) continue;
      const empreinte = await sha1(brut);
      if (Object.prototype.hasOwnProperty.call(deja, empreinte)) {
        // Même contenu sous un AUTRE nom (export en double) : noté une fois, jamais relu.
        const cleDoublon = empreinte + '#' + f.nom;
        if (String(deja[empreinte]) !== f.nom && !Object.prototype.hasOwnProperty.call(deja, cleDoublon)) {
          this.lus.push({ ...f, statut: 'doublon', message: `contenu identique à « ${deja[empreinte]} », déjà lu`, empreinte: cleDoublon, nb: 0 });
          deja[cleDoublon] = f.nom;
        }
        continue;
      }
      deja[empreinte] = f.nom;
      if (++nb > 50) break;                                        // le reste au passage suivant
      const a = this.analyser(brut);
      if (!a.ok) { this.lus.push({ ...f, statut: 'rejete', message: a.erreur ?? 'illisible', empreinte, nb: 0 }); continue; }
      const vals = this.valeurs(a, f.mtime);
      let compte = 0;
      for (const p of points) {
        const adr = p.Adresse && typeof p.Adresse === 'object' ? p.Adresse : {};
        const cle = rogner(String(adr[format === 'long' ? 'repere' : 'colonne'] ?? ''));
        if (cle === '' || !vals.has(cle)) continue;
        const id = parseInt(p.Id, 10);
        if (!series.has(id)) series.set(id, []);
        for (const [horo, val, normal, etat] of vals.get(cle)) {
          const v = nombre(val);
          series.get(id).push({ valeur: v, texte: v === null ? val : (normal ? null : etat), horodatage: horo, qualite: v === null || !normal ? 'mauvaise' : 'bonne',
            erreur: v === null ? `valeur non numérique « ${val} »` : (normal ? null : `état « ${etat} » signalé par la GTB`) });
          compte++;
        }
      }
      this.lus.push({ ...f, statut: a.incompletes ? 'incomplet' : 'importe', message: a.avertissements.join(' ; '), empreinte, nb: compte });
    }
    for (const [id, s] of series) {
      s.sort((x, y) => { const a = String(x.horodatage ?? ''), b = String(y.horodatage ?? ''); return a < b ? -1 : a > b ? 1 : 0; });
      const d = s.pop();
      const r = valeurLue(d.valeur, d.texte, d.qualite, d.horodatage);
      if (d.erreur) r.erreur = d.erreur;
      r.serie = s;
      out[id] = r;
    }
    return out;
  }

  async tester(points = []) {
    const etapes = [];
    const [dossier, raison] = dossierAutorise(this.p('dossier', ''), this.env.fichiers);
    if (dossier === null) return [etape('reseau', false, String(raison))];
    const fichiers = this.fichiers(dossier);
    if (!fichiers.length) return [etape('reseau', true, `Dossier accessible : ${dossier}.`), etape('protocole', false, `Aucun fichier « ${this.p('motif', '*.csv')} » dans ce dossier pour l'instant.`)];
    const dernier = fichiers[fichiers.length - 1];
    const dm = new Date(dernier.mtime * 1000);
    etapes.push(etape('reseau', true, `Dossier accessible : ${fichiers.length} fichier(s), le plus récent du ${z(dm.getDate())}/${z(dm.getMonth() + 1)}/${dm.getFullYear()} à ${z(dm.getHours())}:${z(dm.getMinutes())}.`));
    const stables = fichiers.filter(f => f.stable);
    if (!stables.length) return [...etapes, etape('protocole', false, "Les fichiers sont encore en cours d'écriture : réessayez dans quelques secondes.")];
    const f = stables[stables.length - 1];
    if (!dernier.stable) etapes.push(etape('donnees', null, `« ${dernier.nom} » est en cours d'écriture : il sera lu au prochain passage.`));
    const a = this.analyser(this.env.fichiers.lire(f.chemin) || new Uint8Array(0));
    if (!a.ok) return [...etapes, etape('protocole', false, `« ${f.nom} » : ${majuscule(String(a.erreur))}.`)];
    const vals = this.valeurs(a, f.mtime);
    etapes.push(etape('protocole', true, `« ${f.nom} » compris : ${vals.size} repère(s), séparateur « ${a.separateur} »` + (a.avertissements.length ? ' — ' + a.avertissements.join(' ; ') : '') + '.'));
    if (points.length) {
      const cle = this.p('format', 'long') === 'long' ? 'repere' : 'colonne', absents = [];
      for (const p of points) { const r = rogner(String(p.Adresse?.[cle] ?? '')); if (!vals.has(r)) absents.push(`« ${p.Nom} » (${r})`); }
      etapes.push(etape('points', !absents.length, absents.length ? `${absents.length} point(s) absent(s) du dernier fichier : ${absents.slice(0, 4).join(', ')}` : `${points.length} point(s) présents dans le dernier fichier.`));
    }
    return etapes;
  }

  async decouvrir() {
    const [dossier] = dossierAutorise(this.p('dossier', ''), this.env.fichiers);
    if (dossier === null) return [];
    const stables = this.fichiers(dossier).filter(f => f.stable);
    if (!stables.length) return [];
    const f = stables[stables.length - 1];
    const a = this.analyser(this.env.fichiers.lire(f.chemin) || new Uint8Array(0));
    if (!a.ok) return [];
    const format = this.p('format', 'long');
    const cl = this.colonne(a.colonnes, this.p('col_libelle', 'Libellé')), cu = this.colonne(a.colonnes, this.p('col_unite', 'Unité')), cr = this.colonne(a.colonnes, this.p('col_repere', 'Repère'));
    const props = [];
    for (const [cle, serie] of this.valeurs(a, f.mtime)) {
      const der = serie[serie.length - 1];
      let libelle = cle, unite = '';
      if (format === 'long' && cr !== null) {
        for (const l of a.lignes) {
          if (rogner(String(l.get(cr) ?? '')) !== cle) continue;
          if (cl !== null && rogner(String(l.get(cl) ?? '')) !== '') libelle = rogner(String(l.get(cl)));
          if (cu !== null) unite = rogner(String(l.get(cu) ?? ''));
          break;
        }
      }
      const nature = /index|compteur|cumul/i.test(libelle + cle) ? 'compteur' : 'mesure';
      props.push({ nom: libelle, code: cle, adresse: { [format === 'long' ? 'repere' : 'colonne']: cle }, unite, nature, valeur: nombre(der[1]) ?? der[1] });
    }
    return props;
  }
}

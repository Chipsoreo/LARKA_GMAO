// Porte api/extensions/declaratif/Moteur.php, PARTIE 2 : validation de la
// saisie, droits par écran, export. Complète la classe Moteur (moteur.js).
import { Moteur, bas, nombre, ent, videPhp, chaine } from './moteur.js';
import { ErreurUtilisateur } from './securite.js';
import { evaluer } from './expression.js';
import { CONSTANTES } from './constantes.js';
import { aujourdhui } from '../noyau.js';

const z = (n) => String(n).padStart(2, '0');
const estNumerique = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v));
const jourFr = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const dansJours = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return aujourdhui(d); };
const lng = (s) => [...s].length;
const couper = (s, n) => [...s].slice(0, n).join('');
/** « /motif/iu » (PHP) → RegExp. */
function motifPhp(m) { const f = m.lastIndexOf(m[0]); return new RegExp(m.slice(1, f), m.slice(f + 1).replace(/[^imsu]/g, '')); }
/** strtotime() pour les formes qu'envoie l'interface : « AAAA-MM-JJ », « AAAA-MM-JJ HH:MM[:SS] », avec « T ». */
function horodatage(s) {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?\s*$/.exec(s);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}
function champsExposes(page) {
  const vue = page.vue || {};
  if (!videPhp(vue.layout)) {
    const out = [];
    const parcourir = (n) => { for (const c of n.composants || []) { if (c.champ !== undefined && c.champ !== null) out.push(String(c.champ)); if (c.composants !== undefined && c.composants !== null) parcourir(c); } };
    parcourir(vue.layout);
    return out;
  }
  if (!videPhp(vue.champs_formulaire) && typeof vue.champs_formulaire === 'object') return Object.values(vue.champs_formulaire).map(String);
  return null;
}

Object.assign(Moteur.prototype, {
  exporter(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    this.autoriseeSur(jeuNom, 'exporter');
    const lignes = this.lister(jeuNom, charge).lignes;
    const g = (t) => '"' + String(t).replace(/"/g, '""') + '"';
    const csv = [Object.values(jeu.champs).map(c => g(c.libelle)).join(';')];
    for (const l of lignes) csv.push(Object.keys(jeu.champs).map(c => g(chaine(l[c] ?? ''))).join(';'));
    return { nom: `${jeuNom}-${aujourdhui()}.csv`, contenu: csv.join('\r\n') };
  },

  valider(jeu, saisie, jeuNom, idCourant) {
    const out = {};
    const erreur = (m) => { throw new ErreurUtilisateur(m); };
    for (const [cle, champInitial] of Object.entries(jeu.champs)) {
      let champ = champInitial;
      if (idCourant <= 0 && !(cle in saisie) && champ.defaut_arbre !== undefined && champ.defaut_arbre !== null) {
        try { saisie[cle] = evaluer(champ.defaut_arbre, { today: aujourdhui(), user: { nom: this.utilisateur.Login ?? '' } }); } catch (_) { /* défaut indisponible : champ vide */ }
      }
      if (!videPhp(champ.lecture_seule) && idCourant > 0) continue;
      if (idCourant > 0 && !(cle in saisie)) continue;
      if ((champ.type ?? '') === 'formule') continue;
      const brut = saisie[cle] ?? null;
      const lib = champ.libelle;
      if (champ.type === 'booleen') { out[cle] = !videPhp(brut) ? 1 : 0; continue; }
      if (brut === null || (typeof brut === 'string' && brut.trim() === '')) {
        const defaut = champ.defaut ?? null;
        if (defaut !== null && defaut !== '') { out[cle] = defaut; continue; }
        if (champ.obligatoire) erreur(`« ${lib} » est obligatoire.`);
        out[cle] = null;
        continue;
      }
      switch (champ.type) {
        case 'entier': case 'decimal': {
          if (!estNumerique(brut)) erreur(`« ${lib} » doit être un nombre.`);
          const v = champ.type === 'entier' ? Math.trunc(Number(brut)) : Number(brut);
          if (champ.min !== null && champ.min !== undefined && v < champ.min) erreur(`« ${lib} » doit valoir au moins ${champ.min}.`);
          if (champ.max !== null && champ.max !== undefined && v > champ.max) erreur(`« ${lib} » ne peut pas dépasser ${champ.max}.`);
          out[cle] = v; break;
        }
        case 'date': {
          const s = chaine(brut).trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) erreur(`« ${lib} » doit être une date (AAAA-MM-JJ).`);
          const borner = (borne, op, texte) => { if ((op === '<' && s < borne) || (op === '>' && s > borne)) erreur(`« ${lib} » ${texte} ${jourFr(borne)}.`); };
          for (const [b, op, texte] of [['min_jours', '<', 'ne peut pas être antérieure au'], ['max_jours', '>', 'ne peut pas être postérieure au']])
            if (champ[b] !== undefined && champ[b] !== null) borner(dansJours(ent(champ[b])), op, texte);
          for (const [b, op, texte] of [['min_date', '<', 'ne peut pas être antérieure au'], ['max_date', '>', 'ne peut pas être postérieure au']])
            if (!videPhp(champ[b])) borner(champ[b] === 'today' ? aujourdhui() : champ[b], op, texte);
          out[cle] = s; break;
        }
        case 'lien': {
          const id = ent(brut);
          if (id <= 0) { if (!videPhp(champ.obligatoire)) erreur(`« ${lib} » est obligatoire.`); out[cle] = null; break; }
          const existe = this.securite.requeter({ action: 'COUNT', table: champ.vers, ou: { Id: id } }).nombre ?? 0;
          if (existe < 1) erreur(`« ${lib} » : l'enregistrement sélectionné n'existe pas ou plus.`);
          out[cle] = id; break;
        }
        case 'heure':
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(chaine(brut))) erreur(`« ${lib} » : heure attendue au format HH:MM, par exemple 14:30.`);
          out[cle] = chaine(brut); break;
        case 'horodatage': {
          const t = horodatage(chaine(brut));
          if (t === null) erreur(`« ${lib} » : date et heure invalides.`);
          out[cle] = t; break;
        }
        case 'couleur':
          if (!/^#[0-9a-f]{6}$/i.test(chaine(brut))) erreur(`« ${lib} » : couleur attendue au format #rrggbb.`);
          out[cle] = chaine(brut).toLowerCase(); break;
        case 'note': {
          const n = ent(brut);
          if (n < 0 || n > 5) erreur(`« ${lib} » : note de 0 à 5.`);
          out[cle] = n; break;
        }
        case 'pourcentage': {
          const n = nombre(chaine(brut).replace(/,/g, '.'));
          if (n < 0 || n > 100) erreur(`« ${lib} » : pourcentage de 0 à 100.`);
          out[cle] = n; break;
        }
        case 'duree': {
          const v = chaine(brut).trim();
          const m = /^(\d{1,3})\s*[h:]\s*(\d{1,2})?$/i.exec(v);
          if (m) out[cle] = ent(m[1]) * 60 + ent(m[2] ?? 0);
          else if (/^\d+$/.test(v)) out[cle] = ent(v);
          else erreur(`« ${lib} » : durée attendue en minutes (90) ou en heures (1h30).`);
          if (out[cle] > 100000) erreur(`« ${lib} » : durée trop longue.`);
          break;
        }
        case 'choix_multiple': {
          const choisis = (brut !== null && typeof brut === 'object') ? Object.values(brut) : chaine(brut).split(',').filter(x => !videPhp(x));
          const valides = [];
          for (const x0 of choisis) {
            const x = chaine(x0).trim();
            if (x === '') continue;
            if (!champ.valeurs.includes(x)) erreur(`« ${lib} » : valeur « ${x} » inattendue. Choix : ${champ.valeurs.join(', ')}.`);
            valides.push(x);
          }
          out[cle] = [...new Set(valides)].join(', '); break;
        }
        case 'choix': {
          if (!videPhp(champ.liste)) {
            const r = this.resoudreListes({ [jeuNom]: jeu })[jeuNom].champs[cle];
            champ = { ...champ, valeurs: r.valeurs ?? [] };
            if (!videPhp(r.libre)) champ.libre = true;
            if (!champ.valeurs.length) { out[cle] = couper(chaine(brut), 120); break; }
          }
          if (!videPhp(champ.libre)) { out[cle] = couper(chaine(brut), 120); break; }
          if (!champ.valeurs.includes(brut)) {
            if (idCourant > 0 && brut === this.valeurActuelle(jeuNom, idCourant, cle)) { out[cle] = brut; break; }
            erreur(`« ${lib} » : valeur inattendue. Choix possibles : ${champ.valeurs.join(', ')}.`);
          }
          out[cle] = brut; break;
        }
        default: {
          const s = chaine(brut).trim();
          if (lng(s) > champ.max) erreur(`« ${lib} » dépasse ${champ.max} caractères.`);
          if (s !== '' && !videPhp(champ.format_saisie)) {
            const f = CONSTANTES.FORMATS_SAISIE[champ.format_saisie];
            if (!motifPhp(f.motif).test(s)) erreur(`« ${lib} » : ${String(f.libelle).toLowerCase()} attendu, par exemple « ${f.exemple} ».`);
          }
          out[cle] = s;
        }
      }
      if (!videPhp(champ.unique) && out[cle] !== null) {
        for (const l of this.securite.requeter({ action: 'SELECT', table: this.table(jeuNom), colonnes: ['id'], ou: { [cle]: out[cle] }, limite: 2 }).lignes)
          if (ent(l.id) !== idCourant) erreur(`« ${lib} » : la valeur « ${out[cle]} » est déjà utilisée.`);
      }
    }
    return out;
  },

  triDemande(jeu, charge) {
    const t = charge.tri ?? null;
    const out = {};
    if (t === null || typeof t !== 'object') return out;
    for (const [champ, sens] of Object.entries(t)) {
      if (!jeu.champs[champ] || (jeu.champs[champ].type ?? '') === 'formule') continue;
      out[champ] = String(sens).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
    }
    return out;
  },
  pageDe(jeuNom) {
    for (const p of this.declaration.pages || []) if (p.vue.source === jeuNom) return p;
    throw new ErreurUtilisateur('Aucune page ne présente ce jeu de données.');
  },
  pageCle(cle) { return (this.declaration.pages || []).find(p => chaine(p.cle ?? '') === cle) ?? null; },
  autoriseeSur(jeuNom, action) {
    if (this.surfaces(jeuNom, action).length) return;
    throw new ErreurUtilisateur("Cette opération n'est pas prévue par le module.");
  },
  /** Écrans par lesquels cet utilisateur atteint ce jeu de données (éventuellement pour une action donnée). */
  surfaces(jeuNom, action = null) {
    const role = chaine(this.utilisateur.Role ?? '');
    const out = [];
    for (const p of this.declaration.pages || []) {
      if ((p.vue?.source ?? null) !== jeuNom) continue;
      if (!(p.roles || []).includes(role)) continue;
      if (action !== null && !(p.vue.actions || []).includes(action)) continue;
      out.push(p);
    }
    if (action === null || action === 'creer') {
      for (const a of this.declaration.ancrages || []) {
        if ((a.type ?? '') !== 'formulaire' || (a.source ?? null) !== jeuNom) continue;
        const page = this.pageCle(chaine(a.page ?? ''));
        if (page === null || !(page.roles || []).includes(role)) continue;
        out.push(page);
      }
    }
    return out;
  },
  lisibleSur(jeuNom) {
    if (!(this.declaration.pages || []).some(p => (p.vue?.source ?? null) === jeuNom)) return;
    if (this.surfaces(jeuNom).length) return;
    throw new ErreurUtilisateur('Cet écran ne vous est pas destiné.');
  },
  /** Champs que ces écrans laissent saisir ; null = tous. */
  champsSaisissables(surfaces) {
    const union = new Set();
    for (const p of surfaces) { const e = champsExposes(p); if (e === null) return null; e.forEach(c => union.add(c)); }
    return [...union];
  },
  ecarterChampsNonExposes(saisie, surfaces) {
    const permis = this.champsSaisissables(surfaces);
    if (permis === null) return saisie;
    const out = {};
    for (const [k, v] of Object.entries(saisie)) if (permis.includes(k)) out[k] = v;
    return out;
  },
});
export { bas };

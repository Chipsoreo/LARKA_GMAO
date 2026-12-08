// Porte api/extensions/declaratif/Moteur.php — PARTIE 3 (API des modules 1.5 et 1.6) :
//   statistiques()  indicateurs, graphiques et tableaux d'une page, calculés PAR LA BASE
//                   (action AGREGER de la couche de sécurité) ;
//   importer()      import d'un tableur dans un jeu (lots de 500, simulation possible) ;
//   api()           pages « api » : refusées dans l'app (les API de l'organisation sont
//                   réglées et appelées par le serveur Larka) ;
//   enrichirMesures()  champs « mesure » : Larka Connect n'est pas lu par les modules dans
//                   l'app — la case dit « indisponible », comme le serveur quand Connect est fermé ;
//   perimetreLecture() / perimetreEcriture()  un demandeur ne voit que ses fiches.
import { Moteur, chaine, ent } from './moteur.js';
import { ErreurUtilisateur } from './securite.js';
import { CONSTANTES as K } from './constantes.js';
import { maintenant } from '../noyau.js';

const IMPORT_LOT = 500;
const FONCTION = { nombre: 'NOMBRE', somme: 'SOMME', moyenne: 'MOYENNE', min: 'MIN', max: 'MAX', distincts: 'DISTINCTS' };
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const z = (n) => String(n).padStart(2, '0');
const estNum = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v));
const num = (v) => (v === null || v === undefined ? null : estNum(v) ? Number(v) : null);
const flt = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const arrondi6 = (x) => Math.round(x * 1e6) / 1e6;
/** Comparaison de sort() (SORT_REGULAR) : nombres entre eux, sinon texte. */
const cmpPhp = (a, b) => (estNum(a) && estNum(b) ? Number(a) - Number(b) : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

// ── Dates ISO (semaines « 2026-S05 », jours, mois) ──────────────────────────
function dateIso(s) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s)); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null; }
function semaineIso(d) {
  const t = new Date(d.getTime()); const jour = (t.getUTCDay() + 6) % 7;   // lundi = 0
  t.setUTCDate(t.getUTCDate() - jour + 3);                                // jeudi de la semaine
  const annee = t.getUTCFullYear();
  const premier = new Date(Date.UTC(annee, 0, 4));
  const semaine = 1 + Math.round(((t - premier) / 86400000 - 3 + ((premier.getUTCDay() + 6) % 7)) / 7);
  return `${annee}-S${z(semaine)}`;
}
function lundiDeSemaine(annee, semaine) {
  const j4 = new Date(Date.UTC(annee, 0, 4)); const lundi = new Date(j4.getTime() - ((j4.getUTCDay() + 6) % 7) * 86400000);
  return new Date(lundi.getTime() + (semaine - 1) * 7 * 86400000);
}
function periodesContinues(cles, periode) {
  if (cles.length < 2) return cles;
  const suivante = {
    jour: (k) => { const d = dateIso(k); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); },
    mois: (k) => { let [a, m] = String(k).split('-').map(Number); m++; if (m > 12) { m = 1; a++; } return `${a}-${z(m)}`; },
    annee: (k) => String(ent(k) + 1),
    semaine: (k) => { const d = lundiDeSemaine(ent(String(k).slice(0, 4)), ent(String(k).slice(6, 8))); d.setUTCDate(d.getUTCDate() + 7); return semaineIso(d); },
    trimestre: (k) => { const a = ent(String(k).slice(0, 4)), t = ent(String(k).slice(6, 7)); return t >= 4 ? `${a + 1}-T1` : `${a}-T${t + 1}`; },
  }[periode];
  const out = [cles[0]], fin = cles[cles.length - 1];
  const avant = (x, y) => (estNum(x) && estNum(y) ? Number(x) < Number(y) : String(x) < String(y));
  while (avant(out[out.length - 1], fin) && out.length < 400) out.push(suivante(out[out.length - 1]));
  return out;
}

/** Saisie d'un tableur → formats du formulaire (Moteur::normaliserImport). */
function normaliserImport(jeu, saisie) {
  const plat = (s) => String(s).replace(/[éèêë]/g, 'e').replace(/[àâ]/g, 'a').replace(/[îï]/g, 'i').replace(/ô/g, 'o').replace(/[ùû]/g, 'u').replace(/ç/g, 'c').replace(/[ÉÈ]/g, 'E')
    .replace(/\s+/gu, ' ').trim().toLowerCase();
  const out = { ...saisie };
  for (const [cle, v] of Object.entries(saisie)) {
    const c = (jeu.champs || {})[cle];
    if (!c || (v !== null && typeof v === 'object')) continue;
    const s = chaine(v).trim();
    if (s === '') { out[cle] = ''; continue; }
    switch (c.type ?? '') {
      case 'entier': case 'decimal': case 'pourcentage': case 'note': {
        let n = s.replace(/[   €%]/g, '');
        if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(n)) n = n.replace(/\./g, '');
        out[cle] = n.replace(/,/g, '.');
        break;
      }
      case 'date': {
        let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
        if (m) { const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])); if (d.getUTCFullYear() === +m[3] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[1]) out[cle] = `${m[3].padStart(4, '0')}-${z(m[2])}-${z(m[1])}`; }
        else if ((m = /^(\d{4}-\d{2}-\d{2})[ T]/.exec(s))) out[cle] = m[1];
        break;
      }
      case 'booleen': out[cle] = ['1', 'oui', 'o', 'vrai', 'x', 'yes', 'y', 'true'].includes(plat(s)) ? 1 : 0; break;
      case 'heure': { const m = /^(\d{1,2})\s*[h:]\s*(\d{2})?$/i.exec(s); if (m) out[cle] = `${z(+m[1])}:${z(+(m[2] ?? 0))}`; break; }
      case 'choix': for (const val of (c.valeurs || [])) if (plat(chaine(val)) === plat(s)) { out[cle] = val; break; } break;
      case 'choix_multiple': {
        const liste = [];
        for (const x of s.split(/\s*[,;|]\s*/)) {
          let trouve = x;
          for (const val of (c.valeurs || [])) if (plat(chaine(val)) === plat(x)) { trouve = val; break; }
          if (trouve !== '') liste.push(trouve);
        }
        out[cle] = liste;
        break;
      }
      case 'lien': if (!/^\d+$/.test(s)) throw new ErreurUtilisateur(`« ${c.libelle ?? cle} » : indiquez le numéro de la fiche liée (colonne « id » d'un export).`); break;
      default: break;
    }
  }
  return out;
}

Object.assign(Moteur.prototype, {
  perimetreLecture() { return (this.utilisateur.Role ?? '') === 'Demandeur' ? { cree_par: chaine(this.utilisateur.Login ?? '\0') } : {}; },
  perimetreEcriture() { return ['Demandeur', 'Visionneur'].includes(chaine(this.utilisateur.Role ?? '')) ? { cree_par: chaine(this.utilisateur.Login ?? '\0') } : {}; },

  enrichirMesures(lignes, jeu) {
    const mesures = Object.entries(jeu.champs || {}).filter(([, c]) => (c.type ?? '') === 'mesure');
    if (!mesures.length || !lignes.length) return lignes;
    for (const l of lignes) for (const [cle, m] of mesures) {
      const obj = ent(l[m.de] ?? 0);
      l[cle] = obj > 0 && m.grandeur === 'etat' ? 'indisponible' : null;
      l[cle + '_etat'] = obj > 0 ? 'indisponible' : null;
    }
    return lignes;
  },

  statistiques(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    this.lisibleSur(jeuNom);
    const vide = { indicateurs: [], graphiques: [], tableaux: [] };
    const cle = chaine(charge.page_cle ?? '');
    let vue = null;
    for (const p of this.surfaces(jeuNom)) {
      if (!p.vue || !p.vue.statistiques) continue;
      if (cle === '' || (p.cle ?? '') === cle) { vue = p.vue; break; }
    }
    if (vue === null || !vue.statistiques) return vide;
    const st = vue.statistiques;
    let base = {};
    for (const f of vue.filtres || []) { const v = (charge.filtres || {})[f.champ] ?? null; if (v !== null && v !== '') base[f.champ] = v; }
    base = { ...base, ...this.perimetreLecture() };
    const champs = { ...K.CHAMPS_AUDIT, ...jeu.champs };
    const table = this.table(jeuNom);
    const agreger = (grouper, periodes, mesures, filtre) => this.securite.requeter({
      action: 'AGREGER', table, ou: { ...(filtre && !Array.isArray(filtre) ? filtre : {}), ...base }, grouper, periodes,
      mesures: mesures.map(m => ({ fonction: FONCTION[m.agregat], colonne: m.champ })),
    });

    // Indicateurs : un appel par filtre distinct (6 mesures au plus par appel).
    const parFiltre = new Map();
    (st.indicateurs || []).forEach((ind, i) => { const k = JSON.stringify(ind.filtre); if (!parFiltre.has(k)) parFiltre.set(k, []); parFiltre.get(k).push(i); });
    const valeurs = {};
    for (const [f, idx] of parFiltre) {
      for (let d = 0; d < idx.length; d += 6) {
        const lot = idx.slice(d, d + 6);
        const r = agreger([], {}, lot.map(i => st.indicateurs[i]), JSON.parse(f) || {});
        const ligne = r.lignes[0] || {};
        lot.forEach((i, k) => { valeurs[i] = num(ligne['m' + k] ?? null); });
      }
    }
    const indicateurs = (st.indicateurs || []).map((ind, i) => ({ libelle: ind.libelle, valeur: valeurs[i] ?? null, format: ind.format, unite: ind.unite, decimales: ind.decimales, couleur: ind.couleur ?? null }));

    const graphiques = (st.graphiques || []).map(g => {
      const [etiquettes, , series, tronque] = this.regrouper(agreger, champs, g, [g.valeur]);
      return { titre: g.titre, forme: g.forme, format: g.format, unite: g.unite, decimales: g.decimales, couleur: g.couleur ?? null, etiquettes, series, tronque };
    });
    const tableaux = (st.tableaux || []).map(t => {
      const [etiquettes, , series, tronque] = this.regrouper(agreger, champs, { ...t, series: null, cumul: false }, t.colonnes);
      return { titre: t.titre, entete: chaine(champs[t.par]?.libelle ?? t.par),
        colonnes: t.colonnes.map(c => ({ libelle: c.libelle, format: c.format, unite: c.unite, decimales: c.decimales })),
        lignes: etiquettes.map((e, k) => ({ libelle: e, valeurs: series.map(s => s.valeurs[k] ?? null) })), tronque };
    });
    return { indicateurs, graphiques, tableaux };
  },

  /** [étiquettes, clés, séries [{nom, couleur, valeurs}], tronqué] (Moteur::regrouper). */
  regrouper(agreger, champs, g, mesures) {
    const par = g.par, periode = g.periode ?? null, serie = g.series ?? null;
    const sqlPeriode = { jour: 'jour', semaine: 'jour', mois: 'mois', trimestre: 'mois', annee: 'annee' }[periode] ?? null;
    const r = agreger([par, serie].filter(x => x !== null && x !== undefined && x !== ''), sqlPeriode ? { [par]: sqlPeriode } : {}, mesures, g.filtre ?? []);
    const tronque = !!r.tronque;
    // acc[i] : Map(série → Map(clé → {v, s, c}))
    const acc = mesures.map(() => new Map());
    for (const l of r.lignes) {
      let k = l.g0 ?? null;
      k = k === null || k === '' ? '' : String(k);
      if (periode === 'semaine' && k !== '') { const d = dateIso(k.slice(0, 10)); k = d ? semaineIso(d) : k; }
      if (periode === 'trimestre' && k !== '') k = k.slice(0, 4) + '-T' + (Math.floor((Math.max(1, ent(k.slice(5, 7))) - 1) / 3) + 1);
      const sv = serie !== null ? chaine(l.g1 ?? '') : '';
      mesures.forEach((m, i) => {
        const v = l['m' + i] ?? null;
        if (!acc[i].has(sv)) acc[i].set(sv, new Map());
        const parCle = acc[i].get(sv);
        if (!parCle.has(k)) parCle.set(k, { v: null, s: 0, c: 0 });
        const a = parCle.get(k);
        switch (m.agregat) {
          case 'nombre': case 'somme': case 'distincts': a.v = (a.v ?? 0) + flt(v); break;
          case 'min': if (v !== null) a.v = a.v === null ? flt(v) : Math.min(a.v, flt(v)); break;
          case 'max': if (v !== null) a.v = a.v === null ? flt(v) : Math.max(a.v, flt(v)); break;
          case 'moyenne': a.s += flt(l['s' + i] ?? 0); a.c += ent(l['c' + i] ?? 0); a.v = a.c ? a.s / a.c : null; break;
          default: break;
        }
      });
    }
    let cles = [];
    { const vues = new Set(); for (const parSerie of acc) for (const parCle of parSerie.values()) for (const k of parCle.keys()) if (!vues.has(k)) { vues.add(k); cles.push(k); } }
    if (periode !== null) cles = periodesContinues(cles.filter(k => k !== '').sort(cmpPhp), periode);
    const valeurDe = (i, sv, k) => acc[i]?.get(sv)?.get(String(k))?.v ?? null;
    const total = (k) => { let t = 0; for (const sv of (acc[0] || new Map()).keys()) t += flt(valeurDe(0, sv, k) ?? 0); return t; };
    const libelles = this.libellesGroupe(champs[par] ?? {}, par, cles, periode);
    const tri = g.tri ?? 'valeur';
    if (periode === null) {
      if (tri === 'libelle') cles.sort((a, b) => natcasecmpLocal(libelles[a] ?? a, libelles[b] ?? b));
      else cles.sort((a, b) => total(b) - total(a));
    }
    const limite = ent(g.limite ?? 50);
    let autres = [];
    if (cles.length > limite) {
      if (periode !== null) cles = cles.slice(-limite);
      else { autres = cles.slice(limite - 1); cles = cles.slice(0, limite - 1); }
    }
    const nomsSeries = serie !== null ? [...(acc[0] || new Map()).keys()].sort(cmpPhp) : [''];
    const libSeries = serie !== null ? this.libellesGroupe(champs[serie] ?? {}, serie, nomsSeries, null) : {};
    const couleursSeries = (serie !== null ? champs[serie]?.couleurs : champs[par]?.couleurs) || {};
    const series = [];
    mesures.forEach((m, i) => {
      for (const sv of nomsSeries) {
        const vals = cles.map(k => {
          let v = valeurDe(i, sv, k);
          if (v === null && periode !== null && ['nombre', 'somme', 'distincts'].includes(m.agregat)) v = 0;
          return v === null ? null : arrondi6(v);
        });
        if (autres.length && ['nombre', 'somme'].includes(m.agregat)) { let t = 0; for (const k of autres) t += flt(valeurDe(i, sv, k) ?? 0); vals.push(arrondi6(t)); }
        if (g.cumul) { let c = 0; vals.forEach((v, j) => { if (v !== null) c += v; vals[j] = arrondi6(c); }); }
        series.push({ nom: serie !== null ? (libSeries[sv] ?? sv) : (mesures[i].libelle ?? ''), couleur: serie !== null ? (couleursSeries[sv] ?? null) : null, valeurs: vals });
      }
    });
    const etiquettes = cles.map(k => libelles[k] ?? String(k));
    const couleursPar = serie === null ? cles.map(k => couleursSeries[k] ?? null) : [];
    if (autres.length && ['nombre', 'somme'].includes(mesures[0].agregat)) { etiquettes.push('Autres'); couleursPar.push(null); }
    if (serie === null && series.length) series[0].couleurs = couleursPar;
    return [etiquettes, cles, series, tronque];
  },

  /** Libellés lisibles d'un regroupement (lien → nom, booléen → Oui/Non, période → « déc. 2026 »). */
  libellesGroupe(champ, nom, cles, periode) {
    const out = {};
    for (const k0 of cles) {
      const k = String(k0);
      if (k === '') { out[k] = '(vide)'; continue; }
      out[k] = periode === 'jour' ? `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`
        : periode === 'mois' ? `${MOIS[ent(k.slice(5, 7)) - 1] ?? k.slice(5, 7)} ${k.slice(0, 4)}`
          : periode === 'semaine' ? `S${k.slice(6)} ${k.slice(0, 4)}`
            : periode === 'trimestre' ? `${k.slice(5)} ${k.slice(0, 4)}` : k;
      if (periode === null && (champ.type ?? '') === 'booleen') out[k] = ent(k) ? 'Oui' : 'Non';
    }
    if ((champ.type ?? '') === 'lien') {
      const lignes = cles.filter(k => ent(k) > 0).map(k => ({ [nom]: ent(k) }));
      try {
        for (const l of this.enrichirLiens(lignes, { champs: { [nom]: champ } })) if (l[nom + '_libelle']) out[String(l[nom])] = chaine(l[nom + '_libelle']);
      } catch (_) { /* identifiants laissés tels quels */ }
    }
    return out;
  },

  importer(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    const surfaces = this.surfaces(jeuNom, 'creer');
    if (!surfaces.length) throw new ErreurUtilisateur("La création n'est pas prévue par cet écran : rien ne peut y être importé.");
    const permis = this.champsSaisissables(surfaces);
    const champs = [];
    for (const [cle, c] of Object.entries(jeu.champs || {})) {
      if (['formule', 'mesure'].includes(c.type ?? '')) continue;
      if (permis !== null && !permis.includes(cle)) continue;
      champs.push({ cle, libelle: chaine(c.libelle ?? cle), type: chaine(c.type ?? 'texte'),
        obligatoire: !!c.obligatoire && (c.defaut ?? null) === null && c.defaut_arbre === undefined,
        valeurs: Array.isArray(c.valeurs) ? c.valeurs : c.valeurs && typeof c.valeurs === 'object' ? Object.values(c.valeurs) : (c.valeurs == null ? [] : [c.valeurs]) });
    }
    const lignes = Array.isArray(charge.lignes) ? charge.lignes : charge.lignes && typeof charge.lignes === 'object' ? Object.values(charge.lignes) : [];
    if (!lignes.length) return { champs, lot: IMPORT_LOT };
    if (lignes.length > IMPORT_LOT) throw new ErreurUtilisateur(`Au plus ${IMPORT_LOT} lignes par envoi.`);
    const simuler = !!charge.simuler && charge.simuler !== '0';
    const qui = chaine(this.utilisateur.Login ?? '?');
    let valides = 0, crees = 0;
    const erreurs = [];
    lignes.forEach((l, i) => {
      const numero = l && typeof l === 'object' && l._ligne !== undefined && l._ligne !== null ? ent(l._ligne) : i + 2;
      let saisie = l && typeof l === 'object' && l.valeurs && typeof l.valeurs === 'object' ? l.valeurs : {};
      try {
        saisie = this.ecarterChampsNonExposes(saisie, surfaces);
        saisie = normaliserImport(jeu, saisie);
        const valeurs = this.valider(jeu, saisie, jeuNom, 0);
        valides++;
        if (simuler) return;
        const t = maintenant();
        Object.assign(valeurs, { modifie_le: t, modifie_par: qui, cree_le: t, cree_par: qui });
        this.securite.requeter({ action: 'INSERT', table: this.table(jeuNom), valeurs });
        crees++;
      } catch (e) {
        if (!(e instanceof ErreurUtilisateur)) throw e;
        if (erreurs.length < 1000) erreurs.push({ ligne: numero, message: e.message });
      }
    });
    return { champs, total: lignes.length, valides, crees, erreurs, simulation: simuler };
  },

  api(charge) {
    const page = this.pageCle(chaine(charge.page_cle ?? ''));
    const role = chaine(this.utilisateur.Role ?? '');
    if (page === null || (page.vue?.type ?? '') !== 'api' || !(page.roles || []).includes(role)) throw new ErreurUtilisateur('Page introuvable ou fermée à votre rôle.');
    throw new ErreurUtilisateur("Les API de l'organisation sont réglées et appelées par le serveur Larka : cette page n'est pas disponible dans l'application.");
  },
});

/** strnatcasecmp() (même règle que moteur.js) */
function natcasecmpLocal(a, b) {
  const d = (s) => String(s).replace(/[A-Z]+/g, m => m.toLowerCase()).match(/\d+|\D+/g) || [];
  const x = d(a), y = d(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const nx = /^\d/.test(x[i]), ny = /^\d/.test(y[i]);
    if (nx && ny) { const c = parseInt(x[i], 10) - parseInt(y[i], 10); if (c) return c; continue; }
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
}

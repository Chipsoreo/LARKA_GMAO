// Porte api/extensions/declaratif/Schema.php — PARTIE 4 : validerPage(), un
// écran du module (liste ou calendrier), ses colonnes, filtres, tris, actions.
import { validerCondition } from './condition.js';
import { Invalide, nomTechnique, couleur } from './schema-base.js';
import { validerLayout } from './schema-layout.js';
import { CONSTANTES as K } from '../constantes.js';
import { tableau, taille, chaine, vide, pose, entier, longueur, couper, valeurs, paires, enTableau, scalaire, rogner } from './php.js';

const CONNUS = ['Gestionnaire', 'Admin', 'Visionneur', 'Demandeur'];
const a = (o, cle) => Object.prototype.hasOwnProperty.call(o, cle);
const borne = (v, min, max) => Math.max(min, Math.min(v, max));
const iconeDe = (v, defaut) => chaine(v ?? defaut).toLowerCase().replace(/[^a-z0-9-]/g, '');

function calendrier(c, champs, cle, requis) {
  if (!requis) return [];
  if (!tableau(c)) throw new Invalide(`Page « ${cle} » : « calendrier » attend un objet.`);
  const out = {};
  for (const [role, types] of [['jour', ['date', 'choix']], ['creneau', ['choix']], ['ressource', ['choix']]]) {
    const nom = chaine(c[role] ?? '');
    if (!a(champs, nom)) throw new Invalide(`Page « ${cle} » : calendrier.${role} — champ « ${nom} » inconnu. Une grille a besoin d'un jour, d'un créneau et d'une ressource.`);
    if (!types.includes(champs[nom].type)) throw new Invalide(`Page « ${cle} » : calendrier.${role} doit être de type ${types.join(' ou ')}, « ${nom} » est ${champs[nom].type}.`);
    out[role] = nom;
  }
  const occ = chaine(c.occupant ?? '');
  if (occ !== '') { if (!a(champs, occ)) throw new Invalide(`Page « ${cle} » : calendrier.occupant — champ « ${occ} » inconnu.`); out.occupant = occ; }
  out.largeur_jour_px = pose(c.largeur_jour_px) ? borne(entier(c.largeur_jour_px), 60, 400) : null;
  out.largeur_creneau_px = pose(c.largeur_creneau_px) ? borne(entier(c.largeur_creneau_px), 50, 300) : null;
  const det = chaine(c.detail ?? '');
  if (det !== '') { if (!a(champs, det)) throw new Invalide(`Page « ${cle} » : calendrier.detail — champ « ${det} » inconnu.`); out.detail = det; }
  const etat = chaine(c.etat ?? '');
  if (etat !== '') {
    if (!a(champs, etat) || champs[etat].type !== 'choix') throw new Invalide(`Page « ${cle} » : calendrier.etat doit être un champ « choix ».`);
    out.etat = etat;
    const connues = champs[etat].valeurs ?? [];
    out.masquer = valeurs(enTableau(c.masquer ?? [])).map(chaine).filter(v => connues.includes(v));
    out.occupe = valeurs(enTableau(c.occupe ?? [])).map(chaine).filter(v => connues.includes(v));
  }
  return out;
}
function largeurs(l, champs, cle) {
  if (vide(l)) return [];
  if (!tableau(l)) throw new Invalide(`Page « ${cle} » : « largeurs » attend un objet { "colonne": pixels }.`);
  const out = {};
  for (const [col, px] of paires(l)) { if (!a(champs, String(col))) throw new Invalide(`Page « ${cle} » : largeur sur « ${col} », champ inconnu.`); out[String(col)] = borne(entier(px), 30, 800); }
  return taille(out) ? out : [];
}
function actionsRapides(liste, champs, cle) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide(`Page « ${cle} » : « actions_rapides » attend un tableau.`);
  if (taille(liste) > 6) throw new Invalide(`Page « ${cle} » : six actions rapides au maximum — au-delà, la colonne devient une barre d'outils et la liste se lit mal.`);
  return valeurs(liste).map(x => {
    const ar = tableau(x) ? x : {};
    const ch = chaine(ar.champ ?? '');
    if (!a(champs, ch)) throw new Invalide(`Page « ${cle} » : action rapide sur « ${ch} », champ inconnu.`);
    if ((champs[ch].type ?? '') !== 'choix') throw new Invalide(`Page « ${cle} » : action rapide sur « ${ch} » de type « ${champs[ch].type} ». Un bouton pose une valeur connue : seuls les champs « choix » en ont.`);
    const v = chaine(ar.valeur ?? ''), connues = champs[ch].valeurs ?? [];
    if (connues.length && !connues.includes(v)) throw new Invalide(`Page « ${cle} » : « ${v} » n'est pas une valeur de « ${ch} ». Valeurs : ${connues.join(', ')}`);
    return { champ: ch, valeur: v, libelle: couper(chaine(ar.libelle ?? v), 24), couleur: couleur(ar.couleur ?? '#2563eb', `action rapide de « ${cle} »`) };
  });
}

/** PHP « $x ?: $d » sur une chaîne : '' et '0' sont faux. */
const ouSinon = (x, d) => (x === '' || x === '0' ? d : x);
/** Schema::validerStatistiques : indicateurs, graphiques et tableaux calculés par la base. */
function statistiques(st, champs, cle, requis) {
  if (st === null || st === undefined || (Array.isArray(st) && !st.length)) {
    if (requis) throw new Invalide(`Page « ${cle} » : une vue « statistiques » décrit au moins un indicateur, un graphique ou un tableau (clé « statistiques »).`);
    return null;
  }
  if (!tableau(st)) throw new Invalide(`Page « ${cle} » : « statistiques » attend un objet {indicateurs, graphiques, tableaux}.`);
  const tous = { ...K.CHAMPS_AUDIT, ...champs };
  for (const k of Object.keys(K.CHAMPS_AUDIT)) if (a(champs, k)) tous[k] = champs[k];
  const noms = [...Object.keys(champs), ...Object.keys(K.CHAMPS_AUDIT).filter(k => !a(champs, k))];
  const ou = (quoi) => `Page « ${cle} », statistiques.${quoi}`;
  const champStocke = (nom, quoi) => {
    if (!a(tous, nom)) throw new Invalide(`${ou(quoi)} : champ « ${nom} » inconnu. Champs : ${noms.join(', ')}.`);
    const t = chaine(tous[nom].type ?? '');
    if (['formule', 'mesure'].includes(t) || !vide(tous[nom].calcule)) throw new Invalide(`${ou(quoi)} : « ${nom} » est calculé à l'affichage (type « ${t} ») ; les statistiques sont calculées par la base, sur les champs enregistrés.`);
    return tous[nom];
  };
  const numeriques = ['entier', 'decimal', 'pourcentage', 'note', 'duree'];
  const groupables = ['texte', 'choix', 'booleen', 'lien', 'date', 'horodatage', 'entier', 'note', 'heure'];
  const agregat = (x, quoi, periodeFine = false) => {
    if (!tableau(x)) x = { agregat: chaine(x) };
    const ag = chaine(x.agregat ?? 'nombre');
    if (!K.STAT_AGREGATS.includes(ag)) throw new Invalide(`${ou(quoi)} : agrégat « ${ag} » inconnu. Agrégats : ${K.STAT_AGREGATS.join(', ')}.`);
    const champ = chaine(x.champ ?? '');
    if (ag === 'nombre' && champ === '') return { agregat: 'nombre', champ: null };
    if (champ === '') throw new Invalide(`${ou(quoi)} : l'agrégat « ${ag} » porte sur un champ (« champ »).`);
    const def = champStocke(champ, quoi);
    if (['somme', 'moyenne', 'min', 'max'].includes(ag) && !numeriques.includes(def.type ?? '')) throw new Invalide(`${ou(quoi)} : « ${ag} » de « ${champ} » (type « ${def.type} ») — seuls les nombres se somment ou se moyennent.`);
    if (ag === 'distincts' && periodeFine) throw new Invalide(`${ou(quoi)} : « distincts » ne se regroupe pas par semaine ou trimestre (un même élément compterait deux fois). Choisissez jour, mois ou année.`);
    return { agregat: ag, champ };
  };
  const filtre = (f, quoi) => {
    if (f === null || f === undefined || (Array.isArray(f) && !f.length)) return [];
    if (!tableau(f) || taille(f) > 5) throw new Invalide(`${ou(quoi)} : « filtre » attend au plus 5 égalités {"champ": valeur}.`);
    const out = {};
    for (const [c, v] of paires(f)) {
      champStocke(String(c), quoi);
      if (!scalaire(v) && v !== null) throw new Invalide(`${ou(quoi)} : filtre sur « ${c} » : une valeur simple est attendue.`);
      out[String(c)] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
    }
    return taille(out) ? out : [];
  };
  const groupe = (par, periode, quoi) => {
    par = chaine(par);
    const def = champStocke(par, quoi);
    const t = chaine(def.type ?? '');
    if (!groupables.includes(t)) throw new Invalide(`${ou(quoi)} : on ne regroupe pas sur « ${par} » (type « ${t} »). Types possibles : ${groupables.join(', ')}.`);
    periode = periode === null || periode === undefined || periode === '' ? null : chaine(periode);
    if (periode !== null && !K.STAT_PERIODES.includes(periode)) throw new Invalide(`${ou(quoi)} : période « ${periode} » inconnue. Périodes : ${K.STAT_PERIODES.join(', ')}.`);
    if (['date', 'horodatage'].includes(t)) periode ??= 'mois';
    else if (periode !== null) throw new Invalide(`${ou(quoi)} : une période ne s'applique qu'à une date (« ${par} » est de type « ${t} »).`);
    return { par, periode };
  };
  const format = (x, quoi) => {
    const f = chaine(x.format ?? 'nombre');
    if (!K.STAT_FORMATS.includes(f)) throw new Invalide(`${ou(quoi)} : format « ${f} » inconnu. Formats : ${K.STAT_FORMATS.join(', ')}.`);
    return { format: f, unite: couper(rogner(chaine(x.unite ?? '')), 12), decimales: borne(entier(x.decimales ?? (f === 'entier' ? 0 : 1)), 0, 4) };
  };
  const out = { indicateurs: [], graphiques: [], tableaux: [] };
  valeurs(enTableau(st.indicateurs ?? [])).forEach((ind, i) => {
    const q = `indicateurs[${i}]`;
    if (!tableau(ind)) throw new Invalide(`${ou(q)} : objet attendu.`);
    if (i >= 12) throw new Invalide(`${ou('indicateurs')} : 12 indicateurs au plus.`);
    out.indicateurs.push({ libelle: ouSinon(couper(rogner(chaine(ind.libelle ?? '')), 60), 'Indicateur ' + (i + 1)), ...agregat(ind, q), filtre: filtre(ind.filtre ?? null, q), ...format(ind, q),
      ...(pose(ind.couleur) ? { couleur: couleur(ind.couleur, ou(q)) } : {}) });
  });
  valeurs(enTableau(st.graphiques ?? [])).forEach((g, i) => {
    const q = `graphiques[${i}]`;
    if (!tableau(g)) throw new Invalide(`${ou(q)} : objet attendu.`);
    if (i >= 8) throw new Invalide(`${ou('graphiques')} : 8 graphiques au plus.`);
    const forme = chaine(g.forme ?? 'barres');
    if (!K.STAT_FORMES.includes(forme)) throw new Invalide(`${ou(q)} : forme « ${forme} » inconnue. Formes : ${K.STAT_FORMES.join(', ')}.`);
    const grp = groupe(g.par ?? '', g.periode ?? null, q);
    let series = null;
    if (!vide(g.series)) {
      if (['secteurs', 'anneau'].includes(forme)) throw new Invalide(`${ou(q)} : un graphique en secteurs ne se découpe pas en séries.`);
      series = groupe(g.series, null, q + '.series').par;
      if (series === grp.par) throw new Invalide(`${ou(q)} : « series » et « par » désignent le même champ.`);
    }
    const tri = chaine(g.tri ?? '');
    if (tri !== '' && !['valeur', 'libelle', 'chronologique'].includes(tri)) throw new Invalide(`${ou(q)} : tri « ${tri} » inconnu (valeur, libelle, chronologique).`);
    out.graphiques.push({ titre: couper(rogner(chaine(g.titre ?? '')), 80), forme, ...grp, series,
      valeur: agregat(g.valeur ?? 'nombre', q + '.valeur', ['semaine', 'trimestre'].includes(grp.periode)), filtre: filtre(g.filtre ?? null, q),
      limite: borne(entier(g.limite ?? (grp.periode ? 60 : 12)), 1, 100), tri: tri !== '' ? tri : (grp.periode ? 'chronologique' : 'valeur'), cumul: !vide(g.cumul),
      ...format(g, q), ...(pose(g.couleur) ? { couleur: couleur(g.couleur, ou(q)) } : {}) });
  });
  valeurs(enTableau(st.tableaux ?? [])).forEach((t, i) => {
    const q = `tableaux[${i}]`;
    if (!tableau(t)) throw new Invalide(`${ou(q)} : objet attendu.`);
    if (i >= 4) throw new Invalide(`${ou('tableaux')} : 4 tableaux au plus.`);
    const grp = groupe(t.par ?? '', t.periode ?? null, q);
    const cols = valeurs(enTableau(t.colonnes ?? [{ agregat: 'nombre', libelle: 'Nombre' }])).map((c, j) => {
      if (j >= 6) throw new Invalide(`${ou(q)} : 6 colonnes au plus.`);
      return { libelle: ouSinon(couper(rogner(chaine(c.libelle ?? '')), 40), 'Valeur ' + (j + 1)), ...agregat(c, `${q}.colonnes[${j}]`, ['semaine', 'trimestre'].includes(grp.periode)), ...format(c, `${q}.colonnes[${j}]`) };
    });
    out.tableaux.push({ titre: couper(rogner(chaine(t.titre ?? '')), 80), ...grp, colonnes: cols, filtre: filtre(t.filtre ?? null, q), limite: borne(entier(t.limite ?? 50), 1, 200),
      tri: grp.periode ? 'chronologique' : 'valeur' });
  });
  if (!out.indicateurs.length && !out.graphiques.length && !out.tableaux.length) {
    if (requis) throw new Invalide(`Page « ${cle} » : « statistiques » ne décrit ni indicateur, ni graphique, ni tableau.`);
    return null;
  }
  return out;
}

export function validerPage(page, jeux, apis = []) {
  if (!tableau(page)) throw new Invalide('Page : objet attendu.');
  const cle = chaine(page.cle ?? '');
  if (!/^[a-z0-9_]{1,30}$/.test(cle)) throw new Invalide(`Page : clé « ${cle} » invalide.`);
  const titre = chaine(page.titre ?? '');
  if (titre === '' || longueur(titre) > 40) throw new Invalide('Page : « titre » obligatoire, 40 caractères maximum.');
  const roles = valeurs(enTableau(page.roles ?? ['Gestionnaire']));
  for (const r of roles) if (!CONNUS.includes(r)) throw new Invalide(`Page : rôle inconnu « ${chaine(r)} ».`);
  const vue = page.vue ?? [];
  if (tableau(vue) && (vue.type ?? '') === 'apparence')
    return { cle: nomTechnique(cle, 'page'), titre: couper(titre, 40), icone: iconeDe(page.icone, 'palette'), roles, vue: { type: 'apparence' } };
  if (tableau(vue) && (vue.type ?? '') === 'api') return pageApi(page, vue, cle, titre, roles, apis);
  const TYPES_VUE = ['liste', 'calendrier', 'statistiques'];
  if (!tableau(vue) || !TYPES_VUE.includes(vue.type ?? 'liste')) throw new Invalide(`Page « ${cle} » : type de vue « ${tableau(vue) ? chaine(vue.type ?? '?') : '?'} » inconnu. Types : ${TYPES_VUE.join(', ')}.`);
  const source = chaine(vue.source ?? '');
  if (!tableau(jeux) || !a(jeux, source)) throw new Invalide(`Page : source « ${source} » inconnue. Jeux déclarés : ${Object.keys(tableau(jeux) ? jeux : {}).join(', ')}.`);
  const champs = jeux[source].champs;
  const verifierChamps = (liste, quoi) => valeurs(enTableau(liste)).map(c => {
    const nom = tableau(c) ? chaine(c.champ ?? '') : chaine(c);
    if (!a(champs, nom)) throw new Invalide(`Page, ${quoi} : le champ « ${nom} » n'existe pas dans « ${source} ». Champs : ${Object.keys(champs).join(', ')}.`);
    return tableau(c) ? { ...c, champ: nom } : { champ: nom };
  });
  const noms = (liste, quoi) => verifierChamps(liste, quoi).map(c => c.champ);
  const colonnes = vue.colonnes ?? Object.keys(champs).slice(0, 6);
  // Une page de synthèse ne montre pas de fiches : aucune action, sauf si l'auteur en déclare.
  const actions = valeurs(enTableau(vue.actions ?? ((vue.type ?? 'liste') === 'statistiques' ? [] : ['creer', 'modifier', 'supprimer', 'exporter']))).filter(x => ['creer', 'modifier', 'supprimer', 'exporter'].includes(x));
  const tri = {};
  for (const [c, sens] of paires(enTableau(vue.tri ?? []))) {
    if (!a(champs, String(c))) throw new Invalide(`Page, tri : champ « ${c} » inconnu.`);
    if ((champs[c].type ?? '') === 'mesure') throw new Invalide(`Page « ${cle} », tri : « ${c} » est une mesure lue en direct, elle n'existe pas en base. Triez sur un champ saisi.`);
    tri[c] = chaine(sens).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
  }
  const totaux = [];
  for (const c of noms(vue.totaux ?? [], 'totaux')) {
    const t = champs[c].type ?? '';
    const mesureChiffree = t === 'mesure' && ['nombre', 'entier'].includes(champs[c].nature ?? '');
    if (!['entier', 'decimal', 'formule'].includes(t) && !mesureChiffree) throw new Invalide(`Page « ${cle} » : « ${c} » ne peut pas être totalisé (type « ${t} »). Seuls les nombres, les formules et les mesures chiffrées le peuvent.`);
    totaux.push(c);
  }
  const filtres = (liste) => {
    const out = verifierChamps(liste, 'filtres');
    for (const f of out) { const t = champs[f.champ].type ?? ''; if (t !== 'choix' && t !== 'booleen') throw new Invalide(`Page « ${cle} » : filtre sur « ${f.champ} » de type « ${t} ». Un filtre se dessine à partir de valeurs connues : seuls « choix » et « booleen » en ont. Pour un texte ou une date, utilisez la recherche ou le tri.`); }
    return out;
  };
  let grouper = null;
  if (!vide(vue.grouper_par)) {
    grouper = noms([vue.grouper_par], 'grouper_par')[0] ?? null;
    if (grouper !== null && ['formule', 'mesure'].includes(champs[grouper].type ?? '')) throw new Invalide(`Page « ${cle} » : on ne regroupe pas sur un champ calculé — il n'existe pas en base, le regroupement ne porterait que sur la page affichée.`);
  }
  const surlignage = [];
  for (const regle of valeurs(enTableau(vue.surligner ?? []))) {
    if (!tableau(regle)) continue;
    const coul = couleur(regle.couleur ?? 'orange', `Page « ${cle} », surlignage`);
    const c = validerCondition(regle.si ?? null, champs);
    if (!c.ok) throw new Invalide(`Page « ${cle} », surlignage : ${c.erreur}`);
    surlignage.push({ si: c.arbre, couleur: coul, libelle: couper(chaine(regle.libelle ?? ''), 40) });
    if (surlignage.length >= 20) break;
  }
  const layout = validerLayout(vue.layout ?? null, champs, cle);
  const cf = vue.champs_formulaire ?? [];
  if (layout !== null && !(tableau(cf) && taille(cf) === 0)) throw new Invalide(`Page « ${cle} » : « layout » et « champs_formulaire » décrivent tous deux les champs du formulaire. Gardez-en un seul — le layout place les champs et suffit donc à les choisir ; « champs_formulaire » reste utile quand on ne veut pas dessiner de mise en page.`);
  if (layout !== null) {
    const orphelins = Object.entries(champs).filter(([nom, c]) => (c.type ?? '') !== 'formule' && !vide(c.obligatoire) && !layout._champs_places.includes(nom) && !a(c, 'defaut')).map(([nom]) => nom);
    if (orphelins.length) { const p = orphelins.length > 1; throw new Invalide(`Page « ${cle} » : le formulaire ne place pas « ${orphelins.join(' », « ')} », ${p ? 'qui sont obligatoires' : 'qui est obligatoire'} et sans valeur par défaut. L'écran s'afficherait, se remplirait, et l'enregistrement serait refusé sur une valeur que personne ne pouvait saisir. Placez ${p ? 'ces champs' : 'ce champ'} dans la mise en page, ou donnez-leur un « defaut ».`); }
  }
  const type = vue.type ?? 'liste';
  return { cle, titre, icone: iconeDe(page.icone, 'puzzle'), roles,
    vue: { type, source, colonnes: verifierChamps(colonnes, 'colonnes'), recherche: noms(vue.recherche ?? [], 'recherche').map(c => {
      if ((champs[c].type ?? '') === 'mesure') throw new Invalide(`Page « ${cle} », recherche : « ${c} » est une mesure lue en direct ; la recherche porte sur les champs saisis.`);
      return c; }), filtres: filtres(vue.filtres ?? []), tri: taille(tri) ? tri : [], actions,
      totaux, grouper_par: grouper, surligner: surlignage, tri_utilisateur: (vue.tri_utilisateur ?? true) !== false, colonnes_formulaire: borne(entier(vue.colonnes_formulaire ?? 3), 1, 6),
      actions_rapides: actionsRapides(vue.actions_rapides ?? [], champs, cle), calendrier: calendrier(vue.calendrier ?? [], champs, cle, type === 'calendrier'),
      statistiques: statistiques(vue.statistiques ?? null, champs, cle, type === 'statistiques'),
      largeurs: largeurs(vue.largeurs ?? [], champs, cle), champs_formulaire: noms(vue.champs_formulaire ?? [], 'champs_formulaire').map(c => {
        if ((champs[c].type ?? '') === 'mesure') throw new Invalide(`Page « ${cle} », champs_formulaire : « ${c} » est une mesure — elle se lit, elle ne se saisit pas.`);
        return c; }), par_page: borne(entier(vue.par_page ?? 50), 5, 200), layout } };
}

/**
 * Vue « api » (Schema::validerPage → ApiPage::valider) : une page d'API sur les API de
 * l'organisation déclarées dans « apis ». Dans l'application, ces API ne sont pas
 * joignables (réglées et appelées par le serveur Larka) : la page est gardée telle que
 * déclarée, pour qu'une sauvegarde repasse au serveur intacte, sans être revalidée en
 * détail ici — c'est le serveur qui l'exécute et la contrôle.
 */
function pageApi(page, vue, cle, titre, roles, apis) {
  if (!taille(apis)) throw new Invalide(`Page « ${cle} » : une vue « api » utilise les API déclarées dans « apis » — aucune ne l'est.`);
  return { cle: nomTechnique(cle, 'page'), titre, icone: iconeDe(page.icone, 'cloud'), roles,
    vue: { type: 'api', actions: [], description: couper(chaine(vue.description ?? ''), 300), variables: vue.variables ?? [], requetes: vue.requetes ?? [], blocs: vue.blocs ?? [] } };
}

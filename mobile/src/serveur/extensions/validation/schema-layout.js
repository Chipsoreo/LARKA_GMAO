// Porte api/extensions/declaratif/Schema.php — PARTIE 3 : validerLayout(), la
// mise en page d'un formulaire (grille, sections, champs, textes, images).
import { CONSTANTES as K } from '../constantes.js';
import { validerCondition } from './condition.js';
import { Invalide, couleur } from './schema-base.js';
import { tableau, taille, chaine, vide, pose, entier, scalaire, estNumerique, couper, valeurs, motif, rogner } from './php.js';

const a = (o, cle) => Object.prototype.hasOwnProperty.call(o, cle);
const renseigne = (o, cle) => a(o, cle) && o[cle] !== null && o[cle] !== '';
const borne = (v, min, max) => Math.max(min, Math.min(v, max));
const IMAGE = motif(K.LAYOUT_IMAGE_CHEMIN);

function refuserClesInconnues(obj, permises, quoi, page) {
  const inconnues = Object.keys(obj).filter(k => !permises.includes(k)).sort();
  if (!inconnues.length) return;
  throw new Invalide(`Page « ${page} », ${quoi} : propriété(s) inconnue(s) « ${inconnues.join(' », « ')} ». Propriétés acceptées : ${permises.join(', ')}. Une mise en page décrit une disposition ; elle ne transporte ni style libre, ni balisage, ni comportement.`);
}
function layoutEntier(v, min, max, defaut, quoi, page) {
  if (v === null || v === undefined || v === '') return defaut;
  if (typeof v === 'boolean' || !estNumerique(v)) throw new Invalide(`Page « ${page} », layout : « ${quoi} » attend un nombre entier, reçu « ${scalaire(v) ? chaine(v) : 'array'} ».`);
  return borne(entier(v), min, max);
}
function layoutDimension(obj, nomCle, pxCle, catalogue, min, max, page) {
  const aNom = renseigne(obj, nomCle), aPx = renseigne(obj, pxCle);
  if (aNom && aPx) throw new Invalide(`Page « ${page} », layout : « ${nomCle} » et « ${pxCle} » déclarent la même dimension. Gardez-en un seul — le nom pour le cas courant, les pixels quand il faut une valeur précise.`);
  if (aPx) return layoutEntier(obj[pxCle], min, max, min, pxCle, page);
  if (!aNom) return null;
  const k = rogner(chaine(obj[nomCle])).toLowerCase();
  if (!a(catalogue, k)) throw new Invalide(`Page « ${page} », layout : « ${nomCle} » — valeur « ${k} » inconnue. Valeurs : ${Object.keys(catalogue).join(', ')}, ou « ${pxCle} » pour une taille précise.`);
  return catalogue[k];
}
function layoutAlignement(v, catalogue, quoi, page, defaut) {
  if (v === null || v === undefined || v === '') return defaut;
  const k = rogner(chaine(v)).toLowerCase();
  if (!pose(catalogue[k]) || !a(catalogue, k)) throw new Invalide(`Page « ${page} », layout : « ${quoi} » — alignement « ${k} » inconnu. Valeurs : ${Object.keys(catalogue).join(', ')}.`);
  return catalogue[k];
}
function placement(el, page, colonnes, quoi) {
  const largeur = layoutEntier(el.largeur ?? null, 1, colonnes, 1, 'largeur', page);
  const hauteur = layoutEntier(el.hauteur ?? null, 1, K.LAYOUT_MAX_LIGNES, 1, 'hauteur', page);
  const x = pose(el.x) ? layoutEntier(el.x, 1, colonnes, 1, 'x', page) : null;
  const y = pose(el.y) ? layoutEntier(el.y, 1, K.LAYOUT_MAX_LIGNES, 1, 'y', page) : null;
  if (x !== null && x + largeur - 1 > colonnes) throw new Invalide(`Page « ${page} », ${quoi} : commence colonne ${x} et occupe ${largeur} colonne(s) — il dépasse la grille de ${colonnes} colonnes. Réduisez « largeur », avancez « x », ou élargissez la grille.`);
  return { x, y, largeur, hauteur };
}
function verifierMinMax(v, page) {
  for (const [mi, ma] of [['largeur_min_px', 'largeur_max_px'], ['hauteur_min_px', 'hauteur_max_px']])
    if (pose(v[mi]) && pose(v[ma]) && v[mi] > v[ma]) throw new Invalide(`Page « ${page} », layout : « ${mi} » (${v[mi]}) dépasse « ${ma} » (${v[ma]}) — aucune dimension ne satisferait les deux.`);
}
function condition(el, champs, page, quoi) {
  if (!pose(el.visible_si)) return null;
  const c = validerCondition(el.visible_si, champs);
  if (!c.ok) throw new Invalide(`Page « ${page} », ${quoi}, visible_si : ${c.erreur}`);
  return c.arbre;
}
function dimensionsPx(v, el, cles, page) {
  for (const k of cles) { if (!a(el, k) || el[k] === null) continue; v[k] = layoutEntier(el[k], K.LAYOUT_MIN_PX, K.LAYOUT_MAX_PX, K.LAYOUT_MIN_PX, k, page); }
}
const hauteurNommee = (el, page) => layoutDimension(el, 'taille', 'hauteur_px', K.LAYOUT_TAILLES, K.LAYOUT_MIN_PX, K.LAYOUT_MAX_PX, page);

function responsive(liste, page) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide(`Page « ${page} » : « responsive » attend un tableau de paliers, par exemple [{"en_dessous_de_px":640,"colonnes":1}].`);
  if (taille(liste) > K.LAYOUT_MAX_RESPONSIVE) throw new Invalide(`Page « ${page} » : ${K.LAYOUT_MAX_RESPONSIVE} paliers responsive au maximum.`);
  const out = [];
  for (const p of valeurs(liste)) {
    if (!tableau(p)) throw new Invalide(`Page « ${page} » : un palier responsive est un objet {"en_dessous_de_px":640,"colonnes":1}.`);
    refuserClesInconnues(p, K.LAYOUT_CLES_PALIER, 'palier responsive', page);
    out.push({ en_dessous_de_px: layoutDimension(p, 'sous', 'en_dessous_de_px', K.LAYOUT_SEUILS, 240, 2560, page) ?? 640,
      colonnes: layoutEntier(p.colonnes ?? null, 1, K.LAYOUT_MAX_COLONNES, 1, 'colonnes', page),
      gap_px: layoutDimension(p, 'espacement', 'gap_px', K.LAYOUT_ESPACEMENTS, 0, K.LAYOUT_MAX_GAP_PX, page) });
  }
  return out.sort((x, y) => y.en_dessous_de_px - x.en_dessous_de_px);
}

function conteneur(c, champs, page, profondeur, etat, racine) {
  if (profondeur > K.LAYOUT_MAX_PROFONDEUR) throw new Invalide(`Page « ${page} » : sections imbriquées sur plus de ${K.LAYOUT_MAX_PROFONDEUR} niveaux. Au-delà, un formulaire ne se lit plus — et une imbrication sans fin ne se dessine pas.`);
  refuserClesInconnues(c, racine ? K.LAYOUT_CLES_RACINE : K.LAYOUT_CLES_SECTION, racine ? 'layout' : 'section', page);
  const out = {};
  if (racine) {
    const type = chaine(c.type ?? 'grille');
    if (!K.LAYOUT_TYPES.includes(type)) throw new Invalide(`Page « ${page} » : mise en page de type « ${type} » inconnue. Types : ${K.LAYOUT_TYPES.join(', ')}.`);
    out.type = type;
  }
  const colonnes = layoutEntier(c.colonnes ?? null, 1, K.LAYOUT_MAX_COLONNES, 12, 'colonnes', page);
  out.colonnes = colonnes;
  const gap = layoutDimension(c, 'espacement', 'gap_px', K.LAYOUT_ESPACEMENTS, 0, K.LAYOUT_MAX_GAP_PX, page) ?? 12;
  out.gap_x_px = layoutEntier(c.gap_x_px ?? null, 0, K.LAYOUT_MAX_GAP_PX, gap, 'gap_x_px', page);
  out.gap_y_px = layoutEntier(c.gap_y_px ?? null, 0, K.LAYOUT_MAX_GAP_PX, gap, 'gap_y_px', page);
  if (racine) {
    out.marges_px = layoutDimension(c, 'marges', 'marges_px', K.LAYOUT_MARGES, 0, K.LAYOUT_MAX_GAP_PX, page) ?? 0;
    out.responsive = responsive(c.responsive ?? [], page);
  }
  out.alignement_h = layoutAlignement(c.alignement_h ?? null, K.LAYOUT_ALIGN_H, 'alignement_h', page, 'stretch');
  out.alignement_v = layoutAlignement(c.alignement_v ?? null, K.LAYOUT_ALIGN_V, 'alignement_v', page, 'stretch');
  const liste = c.composants ?? [];
  if (!tableau(liste)) throw new Invalide(`Page « ${page} », layout : « composants » attend un tableau.`);
  out.composants = valeurs(liste).map(el => composant(el, champs, page, colonnes, profondeur, etat));
  if (!out.composants.length) throw new Invalide(`Page « ${page} », ${racine ? 'layout' : 'section'} : aucun composant. ${racine ? 'Une mise en page vide masquerait tout le formulaire.' : 'Une section vide dessine un cadre autour de rien.'}`);
  return out;
}

function composant(el, champs, page, colonnes, profondeur, etat) {
  if (!tableau(el) || !taille(el)) throw new Invalide(`Page « ${page} », layout : un composant est un objet. Exemple : {"champ":"statut","x":1,"y":1,"largeur":6}.`);
  if (++etat.compteur > K.LAYOUT_MAX_COMPOSANTS) throw new Invalide(`Page « ${page} » : plus de ${K.LAYOUT_MAX_COMPOSANTS} composants dans la mise en page. Au-delà, ce n'est plus un écran qu'on décrit : c'est une génération automatique partie en boucle, et elle doit échouer ici plutôt que devant l'utilisateur.`);
  const natures = ['champ', 'section', 'espace', 'texte', 'image'].filter(k => a(el, k));
  if (natures.length !== 1) throw new Invalide(`Page « ${page} », layout : un composant déclare exactement une nature — « champ », « section », « texte », « image » ou « espace ». Reçu : ${natures.length ? '« ' + natures.join(' », « ') + ' »' : 'aucune'}.`);
  const nature = natures[0];
  const alignH = (defaut) => layoutAlignement(el.alignement_h ?? null, K.LAYOUT_ALIGN_H, 'alignement_h', page, defaut);

  if (nature === 'section') {
    const v = { ...conteneur(el, champs, page, profondeur + 1, etat, false), nature: 'section' };
    for (const [k, x] of Object.entries(placement(el, page, colonnes, 'section'))) if (!(k in v)) v[k] = x;
    let titre = rogner(chaine(el.section ?? ''));
    if (titre === '' || titre === '1') titre = rogner(chaine(el.titre ?? ''));
    v.titre = couper(titre, 60);
    const style = chaine(el.style ?? 'section');
    if (!K.LAYOUT_STYLES_SECTION.includes(style)) throw new Invalide(`Page « ${page} », layout : habillage de section « ${style} » inconnu. Habillages : ${K.LAYOUT_STYLES_SECTION.join(', ')}.`);
    v.style = style;
    if (pose(el.couleur)) v.couleur = couleur(el.couleur, `Page « ${page} », section`);
    v.repliable = !vide(el.repliable);
    v.repliee = v.repliable && !vide(el.repliee);
    const h = hauteurNommee(el, page);
    if (h !== null) v.hauteur_px = h;
    dimensionsPx(v, el, ['hauteur_min_px', 'hauteur_max_px'], page);
    verifierMinMax(v, page);
    v.visible_si = condition(el, champs, page, 'section');
    return v;
  }
  if (nature === 'champ') {
    refuserClesInconnues(el, K.LAYOUT_CLES_CHAMP, 'composant', page);
    const nom = chaine(el.champ);
    if (!pose(champs[nom]) || !a(champs, nom)) throw new Invalide(`Page « ${page} », layout : le champ « ${nom} » n'existe pas dans ce jeu. Champs : ${Object.keys(champs).join(', ')}.`);
    if ((champs[nom].type ?? '') === 'formule') throw new Invalide(`Page « ${page} », layout : « ${nom} » est un champ calculé. Il se lit dans la liste, il ne se saisit pas — le placer dans un formulaire offrirait une case dont la valeur serait écartée à l'enregistrement.`);
    if (etat.places.has(nom)) throw new Invalide(`Page « ${page} », layout : le champ « ${nom} » est placé deux fois. Deux cases pour une même donnée : l'utilisateur en remplit une, et rien ne dit laquelle est enregistrée.`);
    etat.places.add(nom);
    const v = { nature: 'champ', champ: nom, ...placement(el, page, colonnes, 'composant') };
    const h = hauteurNommee(el, page);
    if (h !== null) v.hauteur_px = h;
    dimensionsPx(v, el, ['largeur_px', 'largeur_min_px', 'largeur_max_px', 'hauteur_min_px', 'hauteur_max_px'], page);
    verifierMinMax(v, page);
    v.alignement_h = alignH('stretch');
    v.alignement_v = layoutAlignement(el.alignement_v ?? null, K.LAYOUT_ALIGN_V, 'alignement_v', page, 'stretch');
    v.masquer_libelle = !vide(el.masquer_libelle);
    v.visible_si = condition(el, champs, page, 'composant');
    return v;
  }
  if (nature === 'texte') {
    refuserClesInconnues(el, K.LAYOUT_CLES_TEXTE, 'texte', page);
    const texte = rogner(chaine(el.texte));
    if (texte === '') throw new Invalide(`Page « ${page} », layout : un composant « texte » ne peut pas être vide.`);
    const style = chaine(el.style ?? 'normal');
    if (!K.LAYOUT_STYLES_TEXTE.includes(style)) throw new Invalide(`Page « ${page} », layout : style de texte « ${style} » inconnu. Styles : ${K.LAYOUT_STYLES_TEXTE.join(', ')}.`);
    const v = { nature: 'texte', texte: couper(texte, K.LAYOUT_MAX_TEXTE), style, ...placement(el, page, colonnes, 'texte') };
    v.alignement_h = alignH('start');
    v.visible_si = condition(el, champs, page, 'texte');
    return v;
  }
  if (nature === 'image') {
    refuserClesInconnues(el, K.LAYOUT_CLES_IMAGE, 'image', page);
    const chemin = rogner(chaine(el.image));
    if (!IMAGE.test(chemin)) throw new Invalide(`Page « ${page} », layout : image « ${chemin} » — chemin attendu sous assets/, par exemple « assets/photo.jpg ». Formats : png, jpg, webp. Ni adresse extérieure (ce serait une sortie réseau), ni image encodée dans le JSON, ni SVG — ce dernier peut contenir un script.`);
    if (!a(el, 'description')) throw new Invalide(`Page « ${page} », layout : l'image « ${chemin} » n'a pas de « description ». Une image sans description n'existe pas pour qui ne la voit pas. Écrivez ce qu'elle montre, ou « "description": "" » si elle est purement décorative.`);
    const v = { nature: 'image', image: chemin, description: couper(rogner(chaine(el.description)), K.LAYOUT_MAX_TEXTE), ...placement(el, page, colonnes, 'image') };
    const cadrage = chaine(el.cadrage ?? 'contenir');
    if (!a(K.LAYOUT_CADRAGES, cadrage)) throw new Invalide(`Page « ${page} », layout : cadrage « ${cadrage} » inconnu. Cadrages : ${Object.keys(K.LAYOUT_CADRAGES).join(', ')}.`);
    v.cadrage = K.LAYOUT_CADRAGES[cadrage];
    const arrondi = chaine(el.arrondi ?? 'leger');
    if (!a(K.LAYOUT_ARRONDIS, arrondi)) throw new Invalide(`Page « ${page} », layout : arrondi « ${arrondi} » inconnu. Arrondis : ${Object.keys(K.LAYOUT_ARRONDIS).join(', ')}.`);
    v.arrondi = K.LAYOUT_ARRONDIS[arrondi];
    const h = hauteurNommee(el, page);
    if (h !== null) v.hauteur_px = h;
    dimensionsPx(v, el, ['hauteur_min_px', 'hauteur_max_px', 'largeur_max_px'], page);
    verifierMinMax(v, page);
    v.alignement_h = alignH('stretch');
    v.visible_si = condition(el, champs, page, 'image');
    return v;
  }
  refuserClesInconnues(el, K.LAYOUT_CLES_ESPACE, 'espace', page);
  const v = { nature: 'espace', ...placement(el, page, colonnes, 'espace') };
  const h = hauteurNommee(el, page);
  if (h !== null) v.hauteur_px = h;
  return v;
}

/** Mise en page validée (avec « _champs_places »), ou null s'il n'y en a pas. */
export function validerLayout(layout, champs, page) {
  if (layout === null || layout === undefined) return null;
  if (!tableau(layout) || !taille(layout)) throw new Invalide(`Page « ${page} » : « layout » attend un objet, par exemple {"type":"grille","colonnes":12,"composants":[…]}.`);
  const etat = { compteur: 0, places: new Set() };
  const out = conteneur(layout, champs, page, 0, etat, true);
  out._champs_places = [...etat.places];
  return out;
}
/** Images qu'une déclaration validée référence (logo, images de mise en page). */
export function imagesDeclarees(d) {
  const out = [];
  if (!vide(d.logo)) out.push(chaine(d.logo));
  const parcourir = (n) => { if (!tableau(n)) return; if (!Array.isArray(n) && typeof n.image === 'string' && IMAGE.test(rogner(n.image))) out.push(rogner(n.image)); for (const v of valeurs(n)) if (tableau(v)) parcourir(v); };
  for (const p of valeurs(d.pages ?? [])) if (tableau(p) && tableau(p.vue) && !vide(p.vue.layout)) parcourir(p.vue.layout);
  return [...new Set(out)];
}

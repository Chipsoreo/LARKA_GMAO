// Porte api/extensions/declaratif/Schema.php — PARTIE 2 : validerJeu(), la
// description d'un jeu de données (ses champs, leurs types, leurs contraintes).
import { CONSTANTES as K } from '../constantes.js';
import { niveauColonne, REFUSE } from '../politique.js';
import { compiler } from './expression-compilation.js';
import { validerCondition } from './condition.js';
import { Invalide, nomTechnique, couleur } from './schema-base.js';
import { tableau, taille, chaine, vide, pose, entier, flottant, scalaire, couper, valeurs, paires, majuscule, rogner } from './php.js';

const FORMATS_FORMULE = ['nombre', 'monnaie', 'pourcent', 'texte', 'date', 'heure', 'duree', 'octets', 'entier', 'distance', 'surface', 'temperature', 'telephone'];
const LARGEURS = { petit: 1, moyen: 2, grand: 3, pleine: 12 };
const a = (o, cle) => Object.prototype.hasOwnProperty.call(o, cle);
const borne = (v, min, max) => Math.max(min, Math.min(v, max));
/** Compile « {{ … }} » ou lève Invalide préfixé. */
function expression(texte, prefixe) { try { return compiler(texte); } catch (e) { throw new Invalide(prefixe + e.message); } }

export function validerJeu(nom, jeu) {
  if (!tableau(jeu)) throw new Invalide(`Jeu « ${nom} » : objet attendu.`);
  const champs = jeu.champs ?? [];
  if (!tableau(champs) || !taille(champs)) throw new Invalide(`Jeu « ${nom} » : aucun champ déclaré.`);
  if (taille(champs) > K.MAX_CHAMPS) throw new Invalide(`Jeu « ${nom} » : trop de champs (maximum ${K.MAX_CHAMPS}).`);
  const out = {};
  for (const [cle0, champ] of paires(champs)) {
    const cle = nomTechnique(String(cle0), 'champ');
    if (cle === 'id') throw new Invalide('Le champ « id » est fourni par Larka : ne le déclarez pas.');
    if (!tableau(champ)) throw new Invalide(`Champ « ${cle} » : objet attendu.`);
    if (niveauColonne(cle) === REFUSE) throw new Invalide(`Champ « ${cle} » : ce nom est réservé. Les colonnes évoquant un secret (mot de passe, jeton, clé, empreinte) ne peuvent pas être déclarées : Larka ne les renverrait jamais, et un module de données n'a pas vocation à conserver des secrets.`);
    const type = chaine(champ.type ?? 'texte');
    const libelle = () => couper(chaine(champ.libelle ?? majuscule(cle)), 60), aide = () => couper(chaine(champ.aide ?? ''), 160);

    if (type === 'formule') {
      let expr = rogner(chaine(champ.expression ?? ''));
      if (expr === '') throw new Invalide(`Champ « ${cle} » de type « formule » : le champ « expression » est obligatoire. Exemple : "{{record.quantite * record.prix}}"`);
      if (expr.startsWith('{{') && expr.endsWith('}}')) expr = rogner(expr.slice(2, -2));
      out[cle] = { type: 'formule', libelle: libelle(), expression: expr, arbre: expression(expr, `Champ « ${cle} » : `),
        format: FORMATS_FORMULE.includes(champ.format ?? '') ? champ.format : 'texte', calcule: true, obligatoire: false, unique: false, aide: aide() };
      continue;
    }
    if (type === 'lien') {
      const vers = chaine(champ.vers ?? '');
      if (!a(K.CIBLES_LIEN, vers)) throw new Invalide(`Champ « ${cle} » de type « lien » : cible « ${vers} » inconnue. Cibles possibles : ${Object.keys(K.CIBLES_LIEN).join(', ')}`);
      out[cle] = { type: 'lien', vers, libelle: couper(chaine(champ.libelle ?? K.CIBLES_LIEN[vers].libelle), 60), obligatoire: !vide(champ.obligatoire), unique: false, aide: aide() };
      if (!vide(champ.groupe)) out[cle].groupe = couper(chaine(champ.groupe), 40);
      continue;
    }
    // Mesure lue sur le bâtiment connecté : pas de colonne, comme une formule. Le lien visé
    // peut être déclaré plus bas : vérifié en deuxième passe (resoudreMesure).
    if (type === 'mesure') {
      const inconnues = Object.keys(champ).filter(k => !['type', 'de', 'grandeur', 'libelle', 'aide', 'groupe', 'masque_liste'].includes(k));
      if (inconnues.length) throw new Invalide(`Champ « ${cle} » de type « mesure » : propriété « ${inconnues.join(' », « ')} » inconnue. Propriétés : de, grandeur, libelle, aide, groupe, masque_liste. Une mesure se lit, elle ne se saisit pas : ni défaut, ni obligation, ni bornes.`);
      out[cle] = { type: 'mesure', de: chaine(champ.de ?? ''), grandeur: chaine(champ.grandeur ?? ''), libelle: libelle(), calcule: true, obligatoire: false, unique: false, aide: aide() };
      if (!vide(champ.groupe)) out[cle].groupe = couper(chaine(champ.groupe), 40);
      if (!vide(champ.masque_liste)) out[cle].masque_liste = true;
      continue;
    }
    if (!a(K.TYPES, type)) throw new Invalide(`Champ « ${cle} » : type « ${type} » inconnu. Types disponibles : ${Object.keys(K.TYPES).join(', ')}.`);
    const propre = { type, libelle: libelle(), obligatoire: !vide(champ.obligatoire), unique: !vide(champ.unique), aide: aide() };
    const texte = type === 'texte' || type === 'texte_long';

    if (type === 'date' || type === 'horodatage') {
      for (const b of ['min_date', 'max_date']) {
        if (vide(champ[b])) continue;
        const v = rogner(chaine(champ[b]));
        if (v !== 'today' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Invalide(`Champ « ${cle} » : « ${b} » attend une date AAAA-MM-JJ ou le mot « today ».`);
        propre[b] = v;
      }
    }
    if (['entier', 'decimal', 'pourcentage'].includes(type) && pose(champ.pas)) propre.pas = borne(flottant(champ.pas), 0.0001, 1000000);
    if (!vide(champ.largeur)) {
      const l = chaine(champ.largeur).toLowerCase();
      if (!a(LARGEURS, l)) throw new Invalide(`Champ « ${cle} » : largeur « ${l} » inconnue. Largeurs : ${Object.keys(LARGEURS).join(', ')}`);
      propre.largeur = l;
    }
    if (!vide(champ.masque_liste)) propre.masque_liste = true;
    if (type === 'choix_multiple') {
      const v = champ.valeurs ?? [];
      if (!tableau(v) || !taille(v)) throw new Invalide(`Champ « ${cle} » de type « choix_multiple » : listez ses « valeurs ».`);
      if (taille(v) > 120) throw new Invalide(`Trop de valeurs pour « ${cle} » (120 maximum).`);
      propre.valeurs = valeurs(v).map(x => couper(chaine(x), 60));
    }
    if (!vide(champ.exemple)) propre.exemple = couper(chaine(champ.exemple), 60);
    if (!vide(champ.suggestions) && texte) {
      propre.suggestions = true;
      if (!vide(champ.suggestions_source)) {
        const src = chaine(champ.suggestions_source);
        if (!a(K.SOURCES_SUGGESTION, src)) throw new Invalide(`Champ « ${cle} » : source de suggestions « ${src} » inconnue. Sources : ${Object.keys(K.SOURCES_SUGGESTION).join(', ')}`);
        propre.suggestions_source = src;
      }
    }
    if (!vide(champ.lecture_seule)) propre.lecture_seule = true;
    if (!vide(champ.unite)) propre.unite = couper(chaine(champ.unite), 12);
    if (!vide(champ.format_saisie)) {
      const f = chaine(champ.format_saisie);
      if (!a(K.FORMATS_SAISIE, f)) throw new Invalide(`Champ « ${cle} » : format de saisie « ${f} » inconnu. Formats : ${Object.keys(K.FORMATS_SAISIE).join(', ')}`);
      if (!texte) throw new Invalide(`Champ « ${cle} » : un format de saisie ne s'applique qu'à un champ texte (celui-ci est « ${type} »).`);
      propre.format_saisie = f;
    }
    if (type === 'choix' && !vide(champ.couleurs) && tableau(champ.couleurs)) {
      const couleurs = {};
      for (const [valeur, c] of paires(champ.couleurs)) couleurs[String(valeur)] = couleur(c, `Champ « ${cle} »`);
      propre.couleurs = couleurs;
    }
    if (type === 'choix') {
      let v = champ.valeurs ?? champ.valeurs_initiales ?? [];
      const adossee = !vide(champ.liste) || (a(champ, 'modifiable') && !vide(champ.modifiable));
      if ((!tableau(v) || !taille(v)) && !adossee) throw new Invalide(`Champ « ${cle} » de type choix : « valeurs » est obligatoire — c'est la liste de base. Elle peut être écrite ici, tenue à part : "valeurs": { "$ref": "parties/ma-liste.json" }, ou confiée à Configuration en nommant sa catégorie : "liste": "MaCategorie".`);
      if (!tableau(v)) v = [];
      if (taille(v) > K.MAX_CHOIX) throw new Invalide(`Champ « ${cle} » : trop de valeurs (${K.MAX_CHOIX} au maximum).`);
      const modifiable = a(champ, 'modifiable') ? (vide(champ.modifiable) ? 0 : 1) : (!vide(champ.liste) ? 1 : 0);
      propre.valeurs = valeurs(v).map(x => couper(chaine(x), 60));
      propre.modifiable = modifiable;
      if (modifiable === 1) {
        let cat = chaine(champ.liste ?? champ.categorie ?? '');
        if (cat === '') cat = 'ext_module_' + cle;          // (le PHP n'a pas l'identifiant du module à cet endroit)
        if (!/^[A-Za-z][A-Za-z0-9_ -]{0,40}$/.test(cat)) throw new Invalide(`Champ « ${cle} » : nom de liste « ${cat} » invalide.`);
        propre.liste = cat; propre.max = 120;
      }
      propre.ajout_autorise = !vide(champ.ajout_autorise);
      propre.libre = !vide(champ.libre);
      if (modifiable === 1) propre.amorce = { ajout: propre.ajout_autorise ? 1 : 0, libre: propre.libre ? 1 : 0 };
    }
    if (pose(champ.largeur_px)) propre.largeur_px = borne(entier(champ.largeur_px), 40, 1200);
    if (pose(champ.hauteur_px)) propre.hauteur_px = borne(entier(champ.hauteur_px), 40, 800);
    if (type === 'entier' || type === 'decimal') {
      propre.min = pose(champ.min) ? flottant(champ.min) : null;
      propre.max = pose(champ.max) ? flottant(champ.max) : null;
    } else if (type === 'date') {
      propre.min_jours = pose(champ.min_jours) ? borne(entier(champ.min_jours), -3650, 3650) : null;
      propre.max_jours = pose(champ.max_jours) ? borne(entier(champ.max_jours), -3650, 3650) : null;
      if (propre.min_jours !== null && propre.max_jours !== null && propre.min_jours > propre.max_jours) throw new Invalide(`Champ « ${cle} » : « min_jours » dépasse « max_jours » — aucune date ne satisferait les deux.`);
    } else if (texte) propre.max = borne(entier(champ.max ?? 200), 1, type === 'texte_long' ? 5000 : 500);
    if (pose(champ.defaut) && scalaire(champ.defaut)) propre.defaut = champ.defaut;
    if (pose(champ.visible_si)) propre.visible_si = champ.visible_si;      // compilé en seconde passe
    if (!vide(champ.groupe)) propre.groupe = couper(chaine(champ.groupe), 40);
    out[cle] = propre;
  }
  for (const [cle, champ] of Object.entries(out)) if (champ.type === 'mesure') out[cle] = resoudreMesure(cle, champ, out);
  for (const [cle, champ] of Object.entries(out)) {
    const d = champ.defaut ?? null;
    if (typeof d !== 'string' || !d.includes('{{')) continue;
    const nue = rogner(d);
    if (nue.startsWith('{{') && nue.endsWith('}}')) champ.defaut_arbre = expression(rogner(nue.slice(2, -2)), `Champ « ${cle} », valeur par défaut : `);
  }
  for (const [cle, champ] of Object.entries(out)) {
    if (!pose(champ.visible_si)) continue;
    const v = validerCondition(champ.visible_si, out);
    if (!v.ok) throw new Invalide(`Champ « ${cle} », visible_si : ${v.erreur}`);
    champ.visible_si = v.arbre;
  }
  return { libelle: couper(chaine(jeu.libelle ?? majuscule(nom)), 60), libelle_pluriel: couper(chaine(jeu.libelle_pluriel ?? (chaine(jeu.libelle ?? majuscule(nom)) + 's')), 60), champs: out };
}

/** Schema::resoudreMesure : le lien lu existe-t-il, vise-t-il le bâtiment connecté, fournit-il la grandeur ? */
function resoudreMesure(cle, champ, champs) {
  const de = champ.de;
  const liensConnect = Object.keys(champs).filter(k => (champs[k].type ?? '') === 'lien' && (K.CIBLES_LIEN[champs[k].vers]?.servi_par ?? '') === 'connect');
  if (de === '' || !a(champs, de)) throw new Invalide(`Champ « ${cle} » de type « mesure » : « de » doit nommer le champ « lien » de cette fiche qui désigne le point, la connexion ou le bâtiment à lire. `
    + (liensConnect.length ? `Liens possibles : ${liensConnect.join(', ')}.` : 'Ce jeu n\'en déclare aucun : ajoutez par exemple {"type": "lien", "vers": "points_connect"}.'));
  const lien = champs[de], vers = chaine(lien.vers ?? '');
  if ((lien.type ?? '') !== 'lien' || !a(K.GRANDEURS_MESURE, vers)) throw new Invalide(`Champ « ${cle} » de type « mesure » : « ${de} » n'est pas un lien vers le bâtiment connecté. Cibles lisibles : ${Object.keys(K.GRANDEURS_MESURE).join(', ')}.`);
  const catalogue = K.GRANDEURS_MESURE[vers];
  const grandeur = champ.grandeur !== '' ? champ.grandeur : (vers === 'points_connect' ? 'valeur' : 'etat');
  if (!a(catalogue, grandeur)) throw new Invalide(`Champ « ${cle} » : grandeur « ${grandeur} » inconnue pour un lien vers « ${vers} ». Grandeurs : ${Object.keys(catalogue).join(', ')}.`);
  const r = { ...champ, de, vers, grandeur, nature: catalogue[grandeur].nature };
  if (r.nature === 'etat') r.valeurs = Object.keys(K.ETATS_MESURE);
  return r;
}

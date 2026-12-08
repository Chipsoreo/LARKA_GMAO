// Porte api/extensions/declaratif/Schema.php — PARTIE 1 : noms, couleurs,
// icônes, retouches d'interface, dossiers de fichiers. (L'habillage —
// vocabulaire, variables, langues — est dans routes/thematiques.js.)
import { CONSTANTES as K } from '../constantes.js';
import { Invalide } from './expression-compilation.js';
import { objet, tableau, taille, chaine, vide, entier, longueur, couper, valeurs, paires, enTableau, uniques, ouListe, majuscule, rogner } from './php.js';

export { Invalide };
export const ROLES = K.ROLES;

export function nomTechnique(nom, quoi) {
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(nom)) throw new Invalide(`Nom de ${quoi} « ${nom} » invalide : minuscules, chiffres et underscore, commençant par une lettre.`);
  return nom;
}
export function icone(v) { const t = rogner(chaine(v)); return /^[a-z0-9][a-z0-9-]{0,39}$/.test(t) ? t : couper(t, 4); }
export function couleur(v, ou) {
  v = rogner(chaine(v));
  if (Object.prototype.hasOwnProperty.call(K.COULEURS, v)) return K.COULEURS[v];
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) { if (v.length === 4) v = '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]; return v.toLowerCase(); }
  throw new Invalide(`${ou} : couleur « ${v} » invalide. Attendu : un hexadécimal (« #0b6e4f », « #abc ») ou un nom parmi ${Object.keys(K.COULEURS).join(', ')}.`);
}

// ── Éléments de l'interface qu'un module peut retoucher (Elements.php) ──────
const elementIntouchable = (cle) => K.ELT_INTOUCHABLES.includes(cle);
const elementExiste = (cle) => Object.prototype.hasOwnProperty.call(K.ELT_MENUS, cle) && !elementIntouchable(cle);
export const elementLibelle = (cle) => K.ELT_MENUS[cle] ?? cle;

export function validerInterface(liste) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide('Champ « interface » : tableau attendu.');
  if (taille(liste) > K.MAX_RETOUCHES) throw new Invalide("Douze retouches d'interface au maximum.");
  const out = [];
  for (const r of valeurs(liste)) {
    if (!tableau(r)) throw new Invalide('Une retouche est un objet. Exemple : {"element":"chorus","operation":"masquer"}');
    const el = chaine(r.element ?? ''), op = chaine(r.operation ?? '');
    if (!K.ELT_OPERATIONS.includes(op)) throw new Invalide(`Retouche : opération « ${op} » inconnue. Opérations : ${K.ELT_OPERATIONS.join(', ')}`);
    if (elementIntouchable(el)) throw new Invalide(`Retouche : « ${el} » ne peut pas être retouché. Le journal, les extensions, la configuration et les comptes sont les écrans par lesquels on constate ce qu'un module fait et par lesquels on le retire : un module qui pourrait les masquer se mettrait hors de portée.`);
    if (!elementExiste(el)) throw new Invalide(`Retouche : élément « ${el} » inconnu. Éléments : ${Object.keys(K.ELT_MENUS).filter(c => !elementIntouchable(c)).join(', ')}`);
    const v = { element: el, operation: op, roles: [] };
    for (const ro of valeurs(enTableau(r.roles ?? []))) { if (!ROLES.includes(ro)) throw new Invalide(`Retouche : rôle inconnu « ${chaine(ro)} ».`); v.roles.push(ro); }
    v.roles = uniques(v.roles);
    if (op === 'renommer') {
      const lib = rogner(chaine(r.libelle ?? ''));
      if (lib === '' || longueur(lib) > 40) throw new Invalide('Retouche « renommer » : « libelle » obligatoire, 40 caractères au maximum.');
      v.libelle = lib;
      if (!vide(r.icone)) v.icone = icone(r.icone);
    }
    if (op === 'rediriger') {
      const vers = chaine(r.vers ?? '');
      if (!/^[a-z0-9_]{1,30}$/.test(vers)) throw new Invalide('Retouche « rediriger » : « vers » doit nommer une page de ce module.');
      v.vers = vers;
      if (!vide(r.libelle)) v.libelle = couper(rogner(chaine(r.libelle)), 40);
    }
    out.push(v);
  }
  return out;
}

function rolesFichiers(roles, nom) {
  const out = [];
  for (const r of valeurs(enTableau(roles))) { if (!ROLES.includes(r)) throw new Invalide(`Dossier « ${nom} » : rôle inconnu « ${chaine(r)} ».`); out.push(r); }
  return out.length ? uniques(out) : ['Gestionnaire', 'Admin'];
}
export function validerFichiers(liste) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide('Champ « fichiers » : objet attendu.');
  if (taille(liste) > K.MAX_DOSSIERS) throw new Invalide('Huit dossiers de fichiers au maximum.');
  const natures = Object.keys(K.NATURES_FICHIER).join(', ');
  const out = {};
  for (const [cle, d0] of paires(liste)) {
    const nom = nomTechnique(String(cle), 'dossier de fichiers');
    const d = tableau(d0) ? d0 : { natures: [chaine(d0)] };
    let nat = d.natures ?? d.nature ?? [];
    if (typeof nat === 'string') nat = [nat];
    if (!tableau(nat) || !taille(nat)) throw new Invalide(`Dossier « ${nom} » : indiquez ses « natures ». Natures : ${natures}`);
    const propres = [];
    for (const n0 of valeurs(nat)) { const n = chaine(n0); if (!Object.prototype.hasOwnProperty.call(K.NATURES_FICHIER, n)) throw new Invalide(`Dossier « ${nom} » : nature « ${n} » inconnue. Natures : ${natures}`); propres.push(n); }
    out[nom] = { nom, natures: uniques(propres), libelle: couper(chaine(d.libelle ?? majuscule(nom)), 60), aide: couper(chaine(d.aide ?? ''), 160), import: !vide(d.import),
      roles: rolesFichiers(d.roles ?? ['Gestionnaire', 'Admin'], nom), max_fichiers: Math.max(1, Math.min(entier(d.max_fichiers ?? 100), 1000)) };
  }
  return ouListe(out);
}

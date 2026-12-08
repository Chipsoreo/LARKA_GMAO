// Porte api/extensions/References.php : une déclaration peut être répartie sur
// plusieurs fichiers du paquet, reliés par { "$ref": "parties/x.json" }.
import { CONSTANTES as K } from '../constantes.js';
import { Invalide } from './expression-compilation.js';
import { objet, pose, taille, motif } from './php.js';

/** lecteur(chemin) → texte du fichier, ou null s'il est absent du paquet. */
export function resoudreReferences(decl, lecteur) {
  let inclusions = 0;
  const RE = motif(K.REF_RE_PARTIE);
  function noeud(n, profondeur, pile) {
    if (!objet(n)) return n;
    if (profondeur > K.REF_PROFONDEUR_MAX) throw new Invalide(`Références trop imbriquées (${K.REF_PROFONDEUR_MAX} niveaux au maximum). Une partie qui en inclut une autre qui en inclut une autre devient aussi difficile à suivre que le fichier unique qu'elle remplaçait.`);
    if (!Array.isArray(n) && pose(n.$ref)) return inclure(n, profondeur, pile);
    if (Array.isArray(n)) return n.map(v => noeud(v, profondeur, pile));
    const out = {};
    for (const [cle, v] of Object.entries(n)) out[cle] = noeud(v, profondeur, pile);
    return out;
  }
  function inclure(n, profondeur, pile) {
    const chemin = n.$ref;
    if (typeof chemin !== 'string' || !RE.test(chemin)) throw new Invalide(`Référence « ${typeof chemin === 'string' ? chemin : '?'} » invalide. Attendu : « parties/<nom>.json » — un fichier du paquet, sans sous-dossier ni remontée.`);
    if (pile.includes(chemin)) throw new Invalide(`Référence circulaire : « ${chemin} » s'inclut lui-même (${pile.join(' → ')} → ${chemin}).`);
    if (++inclusions > K.REF_INCLUSIONS_MAX) throw new Invalide(`Trop d'inclusions (${K.REF_INCLUSIONS_MAX} au maximum). Une déclaration qui en demande davantage est probablement engendrée par une boucle.`);
    const brut = lecteur(chemin);
    if (brut === null || brut === undefined) throw new Invalide(`Référence « ${chemin} » : fichier absent du paquet. Les parties doivent être livrées avec le module.`);
    if (new TextEncoder().encode(brut).length > K.REF_TAILLE_MAX) throw new Invalide(`Référence « ${chemin} » : fichier trop volumineux.`);
    let contenu;
    try { contenu = JSON.parse(brut); } catch (_) { throw new Invalide(`Référence « ${chemin} » : JSON invalide — Syntax error`); }
    contenu = noeud(contenu, profondeur + 1, [...pile, chemin]);
    const surcharges = {};
    for (const [cle, v] of Object.entries(n)) if (cle !== '$ref') surcharges[cle] = noeud(v, profondeur, pile);
    if (!taille(surcharges)) return contenu;
    if (!objet(contenu)) throw new Invalide(`Référence « ${chemin} » : le fichier ne contient pas un objet, il ne peut pas être surchargé.`);
    return Array.isArray(contenu) ? { ...Object.fromEntries(contenu.map((v, i) => [i, v])), ...surcharges } : { ...contenu, ...surcharges };
  }
  const out = noeud(decl, 0, []);
  if (!objet(out)) throw new Invalide('La déclaration ne peut pas être remplacée entièrement par une référence.');
  return out;
}
export function contientReference(decl) {
  if (!objet(decl)) return false;
  for (const [cle, v] of Object.entries(decl)) { if (cle === '$ref' && !Array.isArray(decl)) return true; if (objet(v) && contientReference(v)) return true; }
  return false;
}

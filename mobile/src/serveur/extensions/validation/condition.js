// Porte api/extensions/declaratif/Condition.php, partie COMPILATION : les
// conditions « visible si », « règle si »… d'un module, vérifiées à la validation.
// (L'évaluation se fait dans l'interface ; le serveur ne fait que valider.)
import { CONSTANTES as K } from '../constantes.js';
import { compiler as compilerExpression, Invalide } from './expression-compilation.js';

const OPERATEURS = K.COND_OPERATEURS, LOGIQUES = K.COND_LOGIQUES;
const objet = (v) => v !== null && typeof v === 'object';
const taille = (v) => (Array.isArray(v) ? v.length : Object.keys(v).length);
const scalaire = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const chaine = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : String(v));
function levenshtein(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { let avant = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, avant + (a[i - 1] === b[j - 1] ? 0 : 1)); avant = t; } }
  return d[b.length];
}
function plusProche(op) {
  let meilleur = null, d = Infinity;
  for (const o of Object.keys(OPERATEURS)) { const x = levenshtein(op.toLowerCase(), o); if (x < d) { d = x; meilleur = o; } }
  return d <= 4 ? meilleur : null;
}

/** Compile une condition ; champsConnus : { nom: définition } (vide = pas de contrôle des noms). */
export function compilerCondition(c, champsConnus = {}, profondeur = 0) {
  if (profondeur > K.COND_PROFONDEUR_MAX) throw new Invalide(`Condition trop imbriquée (${K.COND_PROFONDEUR_MAX} niveaux maximum).`);
  if (!objet(c) || !taille(c)) throw new Invalide('Condition : objet attendu, par exemple {"champ":"statut","operateur":"egal","valeur":"urgent"}');
  for (const logique of LOGIQUES) {
    if (c[logique] === undefined || c[logique] === null) continue;
    if (!objet(c[logique]) || !taille(c[logique])) throw new Invalide(`Condition « ${logique} » : liste non vide attendue.`);
    if (taille(c[logique]) > K.COND_CLAUSES_MAX) throw new Invalide(`Condition : ${K.COND_CLAUSES_MAX} clauses au maximum.`);
    return { t: 'groupe', logique, clauses: Object.values(c[logique]).map(s => compilerCondition(s, champsConnus, profondeur + 1)) };
  }
  const champ = chaine(c.champ ?? '');
  if (champ === '') throw new Invalide(`Condition : champ « champ » obligatoire. Groupes possibles : ${LOGIQUES.join(', ')}.`);
  const connus = Object.keys(objet(champsConnus) ? champsConnus : {});
  if (connus.length && (champsConnus[champ] === undefined || champsConnus[champ] === null)) throw new Invalide(`Condition : le champ « ${champ} » n'existe pas. Champs : ${connus.join(', ')}`);
  const op = chaine(c.operateur ?? 'egal');
  if (!Object.prototype.hasOwnProperty.call(OPERATEURS, op)) {
    const proche = plusProche(op);
    throw new Invalide(`Opérateur « ${op} » inconnu.${proche ? ` Vouliez-vous dire « ${proche} » ?` : ''} Opérateurs : ${Object.keys(OPERATEURS).join(', ')}`);
  }
  const noeud = { t: 'clause', champ, operateur: op };
  if (OPERATEURS[op]) {
    if (!('valeur' in c)) throw new Invalide(`Condition sur « ${champ} » : l'opérateur « ${op} » attend une « valeur ».`);
    const v = c.valeur;
    if (op === 'entre') { if (!objet(v) || taille(v) !== 2) throw new Invalide(`Condition « entre » sur « ${champ} » : valeur attendue sous la forme [min, max].`); }
    else if (['parmi', 'pas_parmi', 'commence_par_un_de', 'contient_un_de'].includes(op)) { if (!objet(v) || !taille(v)) throw new Invalide(`Condition « ${op} » sur « ${champ} » : liste de valeurs attendue.`); }
    else if (!scalaire(v) && v !== null) throw new Invalide(`Condition sur « ${champ} » : valeur simple attendue.`);
    if (typeof v === 'string' && v.includes('{{')) {
      const nue = v.trim();
      if (nue.startsWith('{{') && nue.endsWith('}}')) {
        try { noeud.expression = compilerExpression(nue.slice(2, -2).trim()); }
        catch (e) { throw new Invalide(`Condition sur « ${champ} » : ${e.message}`); }
      }
    }
    noeud.valeur = v;
  }
  return noeud;
}
/** { ok, arbre } ou { ok: false, erreur }. */
export function validerCondition(c, champs = {}) {
  try { return { ok: true, arbre: compilerCondition(c, champs) }; } catch (e) { return { ok: false, erreur: e.message }; }
}

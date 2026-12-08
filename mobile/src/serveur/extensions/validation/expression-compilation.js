// Porte api/extensions/declaratif/Expression.php, partie COMPILATION : une
// formule écrite par l'auteur d'un module devient un arbre, évalué ensuite par
// expression.js. Analyse à la main, sans eval ; fonctions en liste close.
import { CONSTANTES as K } from '../constantes.js';

export class Invalide extends Error {}
const FONCTIONS = K.EXPR_FONCTIONS, PRECEDENCE = K.EXPR_PRECEDENCE;
const OPERATEURS = ['&&', '||', '==', '!=', '>=', '<=', '<>', '+', '-', '*', '/', '%', '>', '<', '!'];
const espace = (c) => c === ' ' || (c >= '\t' && c <= '\r');
const chiffre = (c) => c >= '0' && c <= '9';
const lettre = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

function analyser(s) {
  const lexemes = [], n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (espace(c)) { i++; continue; }
    if (c === "'" || c === '"') {
      let val = ''; i++;
      while (i < n && s[i] !== c) { if (s[i] === '\\' && i + 1 < n) val += s[++i]; else val += s[i]; i++; }
      if (i >= n) throw new Invalide('Expression : chaîne non fermée.');
      i++;
      lexemes.push({ type: 'texte', valeur: val });
      continue;
    }
    if (chiffre(c) || (c === '.' && i + 1 < n && chiffre(s[i + 1]))) {
      let val = '';
      while (i < n && (chiffre(s[i]) || s[i] === '.')) val += s[i++];
      lexemes.push({ type: 'nombre', valeur: val });
      continue;
    }
    if (lettre(c) || c === '_') {
      let val = '';
      while (i < n && (lettre(s[i]) || chiffre(s[i]) || s[i] === '_' || s[i] === '.')) val += s[i++];
      lexemes.push({ type: 'nom', valeur: val });
      continue;
    }
    if (c === '(' || c === ')' || c === ',') { lexemes.push({ type: c, valeur: c }); i++; continue; }
    const op = OPERATEURS.find(o => s.startsWith(o, i));
    if (!op) throw new Invalide(`Expression : caractère « ${c} » non autorisé.`);
    lexemes.push({ type: 'op', valeur: op }); i += op.length;
  }
  return lexemes;
}
function levenshtein(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let avant = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, avant + (a[i - 1] === b[j - 1] ? 0 : 1)); avant = t; }
  }
  return d[b.length];
}
function plusProche(nom) {
  let meilleur = null, d = Infinity;
  for (const f of Object.keys(FONCTIONS)) { const x = levenshtein(nom.toLowerCase(), f.toLowerCase()); if (x < d) { d = x; meilleur = f; } }
  return d <= 3 ? meilleur : null;
}

/** Compile une formule en arbre ; lève Invalide avec un message pour l'auteur. */
export function compiler(source) {
  if ([...source].length > K.EXPR_LONGUEUR_MAX) throw new Invalide(`Expression trop longue (${K.EXPR_LONGUEUR_MAX} caractères maximum).`);
  const lexemes = analyser(source);
  let position = 0, noeuds = 0;
  const compter = () => { if (++noeuds > K.EXPR_NOEUDS_MAX) throw new Invalide(`Expression trop complexe (${K.EXPR_NOEUDS_MAX} éléments maximum).`); };
  const type = () => (lexemes[position] ? lexemes[position].type : '');
  function expression(minPrecedence, profondeur) {
    if (profondeur > K.EXPR_PROFONDEUR_MAX) throw new Invalide(`Expression trop imbriquée (${K.EXPR_PROFONDEUR_MAX} niveaux maximum).`);
    let gauche = terme(profondeur);
    while (position < lexemes.length) {
      const l = lexemes[position];
      if (l.type !== 'op') break;
      const p = PRECEDENCE[l.valeur] ?? null;
      if (p === null || p < minPrecedence) break;
      position++;
      const droite = expression(p + 1, profondeur + 1);
      compter();
      gauche = { t: 'binaire', op: l.valeur, g: gauche, d: droite };
    }
    return gauche;
  }
  function terme(profondeur) {
    if (position >= lexemes.length) throw new Invalide('Expression incomplète.');
    const l = lexemes[position++];
    compter();
    if (l.type === 'op' && (l.valeur === '-' || l.valeur === '!')) return { t: 'unaire', op: l.valeur, v: terme(profondeur + 1) };
    if (l.type === 'nombre') return { t: 'litteral', v: l.valeur.includes('.') ? (parseFloat(l.valeur) || 0) : (parseInt(l.valeur, 10) || 0) };
    if (l.type === 'texte') return { t: 'litteral', v: l.valeur };
    if (l.type === '(') {
      const e = expression(0, profondeur + 1);
      if (type() !== ')') throw new Invalide('Expression : parenthèse non fermée.');
      position++;
      return e;
    }
    if (l.type === 'nom') {
      const nom = l.valeur;
      if (type() === '(') {
        position++;
        const args = [];
        if (type() !== ')') for (;;) { args.push(expression(0, profondeur + 1)); if (type() === ',') { position++; continue; } break; }
        if (type() !== ')') throw new Invalide(`Expression : parenthèse non fermée après « ${nom} ».`);
        position++;
        if (!Object.prototype.hasOwnProperty.call(FONCTIONS, nom)) {
          const proche = plusProche(nom);
          throw new Invalide(`Fonction « ${nom} » inconnue.${proche ? ` Vouliez-vous dire « ${proche} » ?` : ''} Fonctions : ${Object.keys(FONCTIONS).join(', ')}`);
        }
        const [mini, maxi] = FONCTIONS[nom], c = args.length;
        if (c < mini || (maxi >= 0 && c > maxi)) throw new Invalide(`Fonction « ${nom} » : ${c} argument(s) fourni(s), ${mini === maxi ? `${mini} attendu(s)` : `entre ${mini} et ${maxi < 0 ? 'plusieurs' : maxi}`}.`);
        return { t: 'appel', nom, args };
      }
      const bas = nom.toLowerCase();
      if (bas === 'true') return { t: 'litteral', v: true };
      if (bas === 'false') return { t: 'litteral', v: false };
      if (bas === 'null') return { t: 'litteral', v: null };
      return { t: 'reference', chemin: nom.split('.') };
    }
    throw new Invalide(`Expression : « ${l.valeur} » inattendu.`);
  }
  const arbre = expression(0, 0);
  if (position < lexemes.length) throw new Invalide(`Expression : « ${lexemes[position].valeur} » inattendu.`);
  return arbre;
}

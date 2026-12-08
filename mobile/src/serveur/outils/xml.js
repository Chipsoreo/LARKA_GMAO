// Lecture XML minimale (SVG, KML, GPX importés sur un plan) : un worker n'a pas de DOMParser.
// Rend un arbre { nom, local, attrs, enfants, texte } ou lève une erreur si le document n'est pas
// bien formé (simplexml_load_string rend alors false). Aucune ressource externe n'est jamais lue ;
// seules les entités prédéfinies et numériques sont reconnues.
const ENTITES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const NOM = /^[A-Za-z_:À-￿][\w.:\-·À-￿]*/;

function decoder(s) {
  return s.replace(/&([^;&\s]*);?/g, (tout, e) => {
    if (!tout.endsWith(';')) throw new Error('Entité mal formée');
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10FFFF) throw new Error('Référence de caractère invalide');
      return String.fromCodePoint(n);
    }
    if (!(e in ENTITES)) throw new Error(`Entité « ${e} » non définie`);
    return ENTITES[e];
  });
}

export function lireXml(source) {
  let s = String(source), i = 0;
  if (s.charCodeAt(0) === 0xFEFF) i = 1;
  const pile = [];
  let racine = null;
  const fin = (motif, depuis) => { const k = s.indexOf(motif, depuis); if (k < 0) throw new Error('Document XML incomplet'); return k; };
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const texte = s.slice(i, lt < 0 ? s.length : lt);
    if (texte) {
      if (pile.length) pile[pile.length - 1].texte += decoder(texte);
      else if (texte.trim()) throw new Error('Texte hors de l\'élément racine');
    }
    if (lt < 0) break;
    i = lt;
    if (s.startsWith('<!--', i)) { i = fin('-->', i + 4) + 3; continue; }
    if (s.startsWith('<![CDATA[', i)) {
      const k = fin(']]>', i + 9);
      if (!pile.length) throw new Error('CDATA hors de l\'élément racine');
      pile[pile.length - 1].texte += s.slice(i + 9, k); i = k + 3; continue;
    }
    if (s.startsWith('<?', i)) { i = fin('?>', i + 2) + 2; continue; }
    if (s.startsWith('<!DOCTYPE', i)) {
      // Sous-ensemble interne entre crochets éventuel : sauté en entier.
      let j = i + 9, prof = 0;
      for (; j < s.length; j++) { const c = s[j]; if (c === '[') prof++; else if (c === ']') prof--; else if (c === '>' && prof <= 0) break; }
      if (j >= s.length) throw new Error('Document XML incomplet');
      i = j + 1; continue;
    }
    if (s[i + 1] === '/') {
      const k = fin('>', i + 2), nom = s.slice(i + 2, k).trim();
      const el = pile.pop();
      if (!el || el.nom !== nom) throw new Error(`Balise fermante </${nom}> inattendue`);
      i = k + 1; continue;
    }
    // Balise ouvrante
    let j = i + 1;
    const m = NOM.exec(s.slice(j, j + 200));
    if (!m) throw new Error('Nom de balise invalide');
    const el = { nom: m[0], local: m[0].includes(':') ? m[0].slice(m[0].indexOf(':') + 1) : m[0], attrs: {}, enfants: [], texte: '' };
    j += m[0].length;
    let auto = false;
    for (;;) {
      const debut = j;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (j >= s.length) throw new Error('Document XML incomplet');
      if (s[j] === '>') { j++; break; }
      if (s[j] === '/' && s[j + 1] === '>') { auto = true; j += 2; break; }
      if (j === debut) throw new Error('Attributs mal séparés');
      const a = NOM.exec(s.slice(j, j + 200));
      if (!a) throw new Error('Nom d\'attribut invalide');
      j += a[0].length;
      while (/\s/.test(s[j] || '')) j++;
      if (s[j] !== '=') throw new Error('Attribut sans valeur');
      j++;
      while (/\s/.test(s[j] || '')) j++;
      const q = s[j];
      if (q !== '"' && q !== "'") throw new Error('Valeur d\'attribut sans guillemets');
      const k = fin(q, j + 1), v = s.slice(j + 1, k);
      if (v.includes('<')) throw new Error('« < » dans une valeur d\'attribut');
      // Normalisation des blancs d'attribut (XML 1.0 § 3.3.3), puis entités.
      const val = decoder(v.replace(/[\t\n\r]/g, ' '));
      if (a[0] in el.attrs) throw new Error('Attribut en double');
      el.attrs[a[0]] = val;
      j = k + 1;
    }
    if (pile.length) pile[pile.length - 1].enfants.push(el);
    else if (racine) throw new Error('Plusieurs éléments racine');
    else racine = el;
    if (!auto) pile.push(el);
    i = j;
  }
  if (pile.length) throw new Error(`Balise <${pile[pile.length - 1].nom}> non fermée`);
  if (!racine) throw new Error('Aucun élément');
  return racine;
}

/** Descendants (ordre du document) dont le nom local vérifie le test — `//*[local-name()=…]`. */
export function descendants(el, test) {
  const out = [];
  (function v(e) { for (const c of e.enfants) { if (test(c.local)) out.push(c); v(c); } })(el);
  return out;
}
/** Enfants directs de ce nom local. */
export const enfants = (el, local) => el.enfants.filter(c => c.local === local);
/** (string)$el->nom de SimpleXML : texte du premier enfant de ce nom, '' s'il n'y en a pas. */
export const texteEnfant = (el, local) => el.enfants.find(c => c.local === local)?.texte ?? '';
/** $el['attr'] : valeur de l'attribut (sans préfixe), ou undefined. */
export const attr = (el, nom) => (Object.prototype.hasOwnProperty.call(el.attrs, nom) && !nom.includes(':') ? el.attrs[nom] : undefined);

// Porte api/extensions/Config.php : listes de choix et réglages d'un module,
// gardés dans des fichiers (extensions/config/<module>/listes.json).
// Dans l'app, un fichier livré avec Larka sert de départ tant que rien n'a été écrit.
const RE_ID = /^[a-z0-9][a-z0-9.-]{0,64}$/;
const objet = (v) => v !== null && typeof v === 'object';
const vrai = (v) => !(v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (objet(v) && !Object.keys(v).length));

export class Config {
  /** fichiers : stockage de l'app ; livrees : { '<module>': { 'listes.json': {...}, 'reglages.json': {...} } } */
  constructor(fichiers, livrees) { this.f = fichiers; this.livrees = livrees || {}; }
  chemin(identifiant, fichier) { return RE_ID.test(identifiant) && ['listes.json', 'reglages.json'].includes(fichier) ? `extensions/config/${identifiant}/${fichier}` : null; }
  lire(identifiant, fichier) {
    const c = this.chemin(identifiant, fichier);
    if (c === null) return {};
    const o = this.f.lire(c);
    let j = null;
    if (o) { try { j = JSON.parse(new TextDecoder().decode(o)); } catch (_) { j = null; } }
    else j = (this.livrees[identifiant] || {})[fichier] ?? null;
    return objet(j) && !Array.isArray(j) ? j : {};
  }
  ecrire(identifiant, fichier, contenu) {
    const c = this.chemin(identifiant, fichier);
    if (c === null) return false;
    this.f.ecrire(c, new TextEncoder().encode(JSON.stringify(contenu, null, 4) + '\n'));
    return true;
  }
  listesDeclarees(declaration) {
    const out = {};
    for (const jeu of Object.values(objet(declaration.donnees) ? declaration.donnees : {})) {
      for (const c of Object.values(jeu.champs || {})) {
        if ((c.type ?? '') !== 'choix' || !vrai(c.liste) || !vrai(c.modifiable)) continue;
        const cat = String(c.liste), amorce = objet(c.amorce) ? c.amorce : {};
        const libre = vrai(amorce.libre) || vrai(c.libre), valeurs = Object.values(c.valeurs ?? []);
        if (!out[cat]) { out[cat] = { libelle: String(c.libelle ?? cat), obligatoire: vrai(c.obligatoire), libre, valeurs }; continue; }
        out[cat].libre = out[cat].libre || libre;
        out[cat].obligatoire = out[cat].obligatoire || vrai(c.obligatoire);
        out[cat].valeurs = [...new Set([...out[cat].valeurs, ...valeurs])];
      }
    }
    return out;
  }
  initialiser(identifiant, declaration) {
    if (!RE_ID.test(identifiant)) return {};
    const existantes = this.lire(identifiant, 'listes.json'), fusion = { ...existantes };
    let nouvelles = 0;
    for (const [cat, def] of Object.entries(this.listesDeclarees(declaration))) if (!(cat in fusion)) { fusion[cat] = def; nouvelles++; }
    if (!Object.keys(existantes).length || nouvelles > 0) this.ecrire(identifiant, 'listes.json', Object.keys(fusion).length ? fusion : []);
    return fusion;
  }
  listes(identifiant, declaration) {
    let f = this.lire(identifiant, 'listes.json');
    if (!Object.keys(f).length) f = this.initialiser(identifiant, declaration);
    return Object.keys(f).length ? f : this.listesDeclarees(declaration);
  }
  ajouterValeur(identifiant, declaration, categorie, valeur) {
    const listes = this.listes(identifiant, declaration);
    if (!listes[categorie]) return false;
    const vals = Object.values(listes[categorie].valeurs ?? []);
    if (vals.includes(valeur)) return true;
    listes[categorie].valeurs = [...vals, valeur];
    return this.ecrire(identifiant, 'listes.json', listes);
  }
}

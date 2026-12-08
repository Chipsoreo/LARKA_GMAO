// Porte api/extensions/declaratif/Moteur.php, PARTIE 3 : création des tables,
// listes configurables, réglages, traduction, description envoyée à l'interface.
import { Moteur, ent, videPhp, chaine } from './moteur.js';
import { ErreurUtilisateur } from './securite.js';
import { CONSTANTES } from './constantes.js';

const objet = (v) => v !== null && typeof v === 'object';
const vrai = (v) => !videPhp(v);
const copie = (v) => JSON.parse(JSON.stringify(v));

Object.assign(Moteur.prototype, {
  /** À l'installation : crée (ou complète) une table par jeu de données. */
  preparer() {
    const faites = [];
    for (const [nom, jeu] of Object.entries(this.declaration.donnees || {})) {
      const colonnes = {};
      for (const [cle, champ] of Object.entries(jeu.champs)) { if ((champ.type ?? '') === 'formule') continue; colonnes[cle] = CONSTANTES.TYPES[champ.type].sql; }
      for (const [cle, def] of Object.entries(CONSTANTES.CHAMPS_AUDIT)) colonnes[cle] = def.type;
      faites.push(this.securite.creerTable(nom, colonnes));
      if (!videPhp(this.declaration.donnees)) { try { this.registre.config.initialiser(this.identifiant, this.declaration); } catch (_) { /* configuration non écrite : valeurs déclarées */ } }
      const ajoutees = this.securite.completerTable(nom, colonnes);
      if (ajoutees.length) faites[faites.length - 1].colonnes_ajoutees = ajoutees;
    }
    return faites;
  },

  /** Remplace les valeurs des champs « liste » par celles de la configuration du module. */
  resoudreListes(donnees) {
    if (!objet(donnees) || !Object.values(donnees).some(j => Object.values(j.champs).some(c => vrai(c.liste)))) return donnees;
    let listes = {};
    try { listes = this.registre.config.listes(this.identifiant, this.declaration); } catch (_) { /* config illisible : valeurs déclarées */ }
    const out = copie(donnees);
    for (const jeu of Object.values(out)) for (const c of Object.values(jeu.champs)) {
      if (!vrai(c.liste)) continue;
      const def = listes[chaine(c.liste)] ?? null;
      const declarees = c.valeurs ?? [];
      c.valeurs = def && objet(def.valeurs) ? Object.values(def.valeurs).map(chaine) : declarees;
      c.obligatoire = (def ? vrai(def.obligatoire) : false) || vrai(c.obligatoire);
      c.libre = def !== null ? vrai(def.libre) : vrai(c.libre);
    }
    return out;
  },

  reglagesAffichables() {
    const declares = this.declaration.reglages ?? [];
    if (!objet(declares) || Array.isArray(declares)) return declares;
    const out = copie(declares);
    for (const r of Object.values(out)) {
      if ((r.applique ?? '') !== 'langue') continue;
      r.valeurs = [...new Set(['fr', ...Object.keys(objet(this.declaration.langues) && !Array.isArray(this.declaration.langues) ? this.declaration.langues : {})])];
    }
    return out;
  },
  fichierReglages() { return `data/extensions/${this.identifiant}.reglages.json`; },
  reglagesPoses() { const j = this.registre.lireJson(this.fichierReglages()); return objet(j) && !Array.isArray(j) ? j : {}; },
  reglages() {
    const declares = this.declaration.reglages ?? [];
    if (!objet(declares) || !Object.keys(declares).length) return [];
    const poses = this.reglagesPoses(), deposee = this.registre.configDeposee(this.identifiant);
    const out = {};
    for (const [cle, r] of Object.entries(declares)) out[cle] = cle in poses ? poses[cle] : cle in deposee ? deposee[cle] : (r.defaut ?? null);
    return out;
  },
  definirReglages(valeurs) {
    const out = {};
    const langues = () => ['fr', ...Object.keys(objet(this.declaration.langues) && !Array.isArray(this.declaration.langues) ? this.declaration.langues : {})];
    for (const [cle, r] of Object.entries(objet(this.declaration.reglages) ? this.declaration.reglages : {})) {
      if (!(cle in valeurs)) continue;
      const v = valeurs[cle], lib = r.libelle, s = chaine(v);
      switch (r.type) {
        case 'entier': out[cle] = ent(v === true ? 1 : v); break;
        case 'decimal': { const n = parseFloat(s.replace(/,/g, '.')); out[cle] = Number.isFinite(n) ? n : 0; break; }
        case 'booleen': out[cle] = vrai(v); break;
        case 'couleur':
          if (!/^#[0-9a-f]{6}$/i.test(s)) throw new ErreurUtilisateur(`« ${lib} » : couleur attendue (#rrggbb).`);
          out[cle] = s.toLowerCase(); break;
        case 'choix':
          if ((r.applique ?? '') === 'langue') {
            if (!langues().includes(s)) throw new ErreurUtilisateur(`« ${lib} » : langue inconnue. Langues : ${langues().join(', ')}.`);
          } else if (!r.valeurs.includes(s)) throw new ErreurUtilisateur(`« ${lib} » : valeur inattendue. Choix : ${r.valeurs.join(', ')}.`);
          out[cle] = s; break;
        case 'date':
          if (s !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ErreurUtilisateur(`« ${lib} » : date attendue (AAAA-MM-JJ).`);
          out[cle] = s; break;
        default: out[cle] = [...s].slice(0, 500).join('');
      }
    }
    this.registre.ecrireJson(this.fichierReglages(), Object.keys(out).length ? out : []);
    return Object.keys(out).length ? out : [];
  },

  traduire(decl, langue) {
    const l = objet(decl.langues) ? decl.langues : {};
    const t = l[langue] ?? l[String(langue).split('-')[0]] ?? null;
    if (!objet(t) || !Object.keys(t).length) return decl;
    const tr = (v) => (v !== null && v !== undefined && t[v] !== undefined && t[v] !== null ? t[v] : (v ?? null));
    const out = copie(decl);
    for (const jeu of Object.values(objet(out.donnees) ? out.donnees : {})) {
      jeu.libelle = tr(jeu.libelle);
      for (const c of Object.values(jeu.champs)) {
        c.libelle = tr(c.libelle ?? null);
        if (vrai(c.aide)) c.aide = tr(c.aide);
        if (vrai(c.groupe)) c.groupe = tr(c.groupe);
      }
    }
    for (const p of out.pages || []) p.titre = tr(p.titre);
    return out;
  },

  /** Ce que l'interface reçoit pour dessiner les écrans du module. */
  descriptionClient() {
    let langue = null;
    const poses = this.reglagesPoses();
    for (const [cle, r] of Object.entries(objet(this.declaration.reglages) ? this.declaration.reglages : {})) {
      if ((r.applique ?? '') !== 'langue') continue;
      const pose = poses[cle] ?? null;
      if (pose !== null && pose !== '') langue = chaine(pose);
    }
    langue ??= chaine(this.utilisateur.Langue ?? this.utilisateur.langue ?? 'fr');
    const d = this.declaration, decl = this.traduire(d, langue);
    return {
      identifiant: this.identifiant, nom: d.nom ?? this.identifiant, reglages: this.reglages(), declaration_reglages: this.reglagesAffichables(),
      themes: CONSTANTES.THEMES, vocabulaire: d.vocabulaire ?? [], variables: d.variables ?? [], langues: d.langues ?? [], langue,
      donnees: this.resoudreListes(decl.donnees), pages: decl.pages, ancrages: d.ancrages ?? [], fichiers: d.fichiers ?? [], calculs: d.calculs ?? [], partage: d.partage ?? [],
    };
  },
});

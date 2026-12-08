// Porte api/extensions/declaratif/Moteur.php : fait vivre un module déclaratif
// (ses jeux de données, ses écrans) à partir de sa seule déclaration.
// PARTIE 1 : lecture, enregistrement, suppression, liens, suggestions, ancrages.
// La partie 2 (droits par écran, validation de la saisie, réglages, export,
// fichiers) est dans moteur-saisie.js et complète cette classe.
import { Securite, ErreurUtilisateur } from './securite.js';
import * as P from './politique.js';
import { evaluer } from './expression.js';
import { CONSTANTES } from './constantes.js';
import { aujourdhui, maintenant } from '../noyau.js';

export const bas = (s) => String(s ?? '').toLowerCase();
export const nombre = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
export const ent = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
export const videPhp = (v) => v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (Array.isArray(v) && !v.length) || (typeof v === 'object' && v !== null && !Array.isArray(v) && !Object.keys(v).length);
export const chaine = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : String(v));
const estNumerique = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && /^[\s]*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v));
const arrondi = (x, d) => Number(Math.round(Number(x + 'e' + d)) + 'e-' + d);
/** strnatcasecmp() de PHP : ordre naturel (les nombres comptent comme des nombres), sans casse ASCII. */
export function natcasecmp(a, b) {
  const d = (s) => String(s).replace(/[A-Z]+/g, m => m.toLowerCase()).match(/\d+|\D+/g) || [];
  const x = d(a), y = d(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const nx = /^\d/.test(x[i]), ny = /^\d/.test(y[i]);
    if (nx && ny) { const c = parseInt(x[i], 10) - parseInt(y[i], 10); if (c) return c; continue; }
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
}
/** Valeur d'une colonne quel que soit sa casse (la base rend « Id », le module écrit « id »). */
const valeurCol = (ligne, colonne) => { const c = bas(colonne); for (const [k, v] of Object.entries(ligne)) if (bas(k) === c) return chaine(v); return ''; };
const cleId = (ligne) => { for (const [k, v] of Object.entries(ligne)) if (bas(k) === 'id') return ent(v); return 0; };
const libelleDe = (ligne, affichage, id) => affichage.map(a => valeurCol(ligne, a)).filter(x => !videPhp(x)).join(' ').trim() || ('#' + id);

export class Moteur {
  /** registre : accès aux autres modules actifs (partages) et aux fichiers de réglages. */
  constructor(identifiant, declaration, capacites, registre, utilisateur) {
    this.identifiant = identifiant;
    this.declaration = declaration;
    this.capacites = capacites;
    this.registre = registre;
    this.db = registre.db;
    this.utilisateur = utilisateur || {};
    this.securite = new Securite(this.db, registre.politique, identifiant, capacites);
  }
  table(jeu) { return P.prefixeExtension(this.identifiant) + jeu; }
  jeu(nom) { const j = (this.declaration.donnees || {})[nom]; if (j === undefined || j === null) throw new ErreurUtilisateur('Jeu de données inconnu.'); return j; }

  // ── Enrichissements d'une liste de lignes ────────────────────────────────
  calculer(calcul, ligne) {
    const i = String(calcul.de).indexOf('/');
    const fournisseur = String(calcul.de).slice(0, i), nomPartage = String(calcul.de).slice(i + 1);
    const actif = this.registre.actives()[fournisseur];
    if (!actif) return null;
    const partage = (actif.declaration.partage || {})[nomPartage];
    if (!partage) return null;
    if (calcul.champ !== undefined && calcul.champ !== null && !partage.champs.includes(calcul.champ)) return null;
    const ou = {};
    for (const [cle, val] of Object.entries(calcul.ou || {})) {
      if (!partage.champs.includes(cle)) return null;
      ou[cle] = String(val).startsWith('@') ? (ligne[String(val).slice(1)] ?? null) : val;
    }
    let r;
    try {
      r = new Securite(this.db, this.registre.politique, fournisseur, ['donnees.table_privee'])
        .requeter({ action: 'SELECT', table: P.prefixeExtension(fournisseur) + partage.source, colonnes: partage.champs, ou, limite: 1000 });
    } catch (_) { return null; }
    const col = calcul.champ ?? 'id';
    const valeurs = r.lignes.filter(l => col in l).map(l => nombre(l[col]));
    const somme = valeurs.reduce((a, b) => a + b, 0);
    switch (calcul.type) {
      case 'compte': return r.lignes.length;
      case 'somme': return somme;
      case 'moyenne': return valeurs.length ? somme / valeurs.length : null;
      case 'minimum': return valeurs.length ? Math.min(...valeurs) : null;
      case 'maximum': return valeurs.length ? Math.max(...valeurs) : null;
      default: return null;
    }
  }
  enrichirFormules(lignes, jeu) {
    const formules = Object.entries(jeu.champs).filter(([, c]) => (c.type ?? '') === 'formule');
    if (!formules.length) return lignes;
    const base = { user: { nom: this.utilisateur.Login ?? '', role: this.utilisateur.Role ?? '' }, reglages: this.reglages(), today: aujourdhui(), variables: this.declaration.variables ?? [] };
    for (const ligne of lignes) for (const [cle, champ] of formules) {
      try { ligne[cle] = evaluer(champ.arbre, { ...base, record: ligne }); } catch (_) { ligne[cle] = null; }
    }
    return lignes;
  }
  enrichirLiens(lignes, jeu) {
    const liens = Object.entries(jeu.champs).filter(([, c]) => (c.type ?? '') === 'lien');
    if (!liens.length || !lignes.length) return lignes;
    for (const [cle, champ] of liens) {
      if (!lignes.some(l => ent(l[cle]) > 0)) continue;
      const affichage = (CONSTANTES.CIBLES_LIEN[champ.vers] || {}).affichage ?? ['Id'];
      const index = new Map();
      try {
        for (const c of this.securite.requeter({ action: 'SELECT', table: champ.vers, colonnes: ['Id', ...affichage], limite: 1000 }).lignes) { const id = cleId(c); index.set(id, libelleDe(c, affichage, id)); }
      } catch (_) { continue; }
      for (const l of lignes) { const v = ent(l[cle] ?? 0); l[cle + '_libelle'] = v > 0 ? (index.get(v) ?? `Supprimé (#${v})`) : null; }
    }
    return lignes;
  }
  enrichirCalculs(lignes) {
    const calculs = Object.entries(this.declaration.calculs || {});
    if (!calculs.length) return lignes;
    for (const ligne of lignes) for (const [nom, c] of calculs) ligne[nom] = this.calculer(c, ligne);
    return lignes;
  }

  // ── Actions ──────────────────────────────────────────────────────────────
  lister(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    this.lisibleSur(jeuNom);
    const vue = this.pageDe(jeuNom).vue;
    const ou = {};
    for (const f of vue.filtres || []) { const v = (charge.filtres || {})[f.champ] ?? null; if (v !== null && v !== '') ou[f.champ] = v; }
    Object.assign(ou, this.perimetreLecture());   // le périmètre l'emporte sur un filtre homonyme
    const parPage = Math.max(5, Math.min(ent(vue.par_page ?? 50), 200));
    const page = Math.max(1, ent(charge.page ?? 1));
    const recherche = chaine(charge.recherche ?? '').trim();
    const triVue = !videPhp(vue.tri) ? vue.tri : { id: 'DESC' };
    const triDemande = this.triDemande(jeu, charge);
    const r = this.securite.requeter({ action: 'SELECT', table: this.table(jeuNom), colonnes: ['*'], ou, tri: !videPhp(triDemande) ? triDemande : triVue,
      limite: recherche !== '' ? 1000 : parPage, depuis: recherche !== '' ? 0 : (page - 1) * parPage });
    const total = this.securite.requeter({ action: 'COUNT', table: this.table(jeuNom), ou }).nombre ?? 0;
    let lignes = r.lignes;
    const q = recherche.toLowerCase();
    if (q !== '' && !videPhp(vue.recherche)) lignes = lignes.filter(l => vue.recherche.some(c => bas(chaine(l[c] ?? '')).includes(q)));
    lignes = this.enrichirCalculs(this.enrichirFormules(this.enrichirMesures(this.enrichirLiens(lignes, jeu), jeu), jeu));
    const totaux = {}; let nt = 0;
    for (const c of ((this.declaration.pages || [])[0]?.vue?.totaux) || []) { totaux[c] = lignes.filter(l => c in l).reduce((a, l) => a + nombre(l[c]), 0); nt++; }
    return { totaux: nt ? totaux : [], page, par_page: parPage, total, pages: Math.max(1, Math.ceil(total / parPage)), lignes, nombre: lignes.length, total_avant_recherche: r.nombre, jeu: jeuNom };
  }
  valeurActuelle(jeuNom, id, champ) {
    try {
      const l = this.securite.requeter({ action: 'SELECT', table: this.table(jeuNom), colonnes: [champ], ou: { id }, limite: 1 }).lignes[0];
      return l === undefined ? null : chaine(l[champ] ?? '');
    } catch (_) { return null; }
  }
  enregistrer(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    const id = ent(charge.id ?? 0);
    const surfaces = this.surfaces(jeuNom, id > 0 ? 'modifier' : 'creer');
    if (!surfaces.length) throw new ErreurUtilisateur(id > 0 ? "La modification n'est pas prévue par cet écran." : "La création n'est pas prévue par cet écran.");
    let saisie = (charge.valeurs !== null && typeof charge.valeurs === 'object') ? { ...charge.valeurs } : {};
    saisie = this.ecarterChampsNonExposes(saisie, surfaces, jeuNom);
    const valeurs = this.valider(jeu, saisie, jeuNom, id);
    const qui = chaine(this.utilisateur.Login ?? '?');
    valeurs.modifie_le = maintenant(); valeurs.modifie_par = qui;
    if (id <= 0) { valeurs.cree_le = maintenant(); valeurs.cree_par = qui; }
    if (id > 0) {
      this.securite.requeter({ action: 'UPDATE', table: this.table(jeuNom), valeurs, ou: { id } });
      return { id, cree: false };
    }
    return { id: this.securite.requeter({ action: 'INSERT', table: this.table(jeuNom), valeurs }).id, cree: true };
  }
  supprimer(jeuNom, charge) {
    this.jeu(jeuNom);
    this.autoriseeSur(jeuNom, 'supprimer');
    const id = ent(charge.id ?? 0);
    if (id <= 0) throw new ErreurUtilisateur('Identifiant manquant.');
    return { supprimees: this.securite.requeter({ action: 'SUPPRIMER', table: this.table(jeuNom), ou: { id } }).affectees };
  }
  cibles(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    this.lisibleSur(jeuNom);
    const champ = jeu.champs[chaine(charge.champ ?? '')];
    if (!champ || (champ.type ?? '') !== 'lien') throw new ErreurUtilisateur('Champ de lien inconnu.');
    const affichage = (CONSTANTES.CIBLES_LIEN[champ.vers] || {}).affichage ?? ['Id'];
    const r = this.securite.requeter({ action: 'SELECT', table: champ.vers, colonnes: ['Id', ...affichage], limite: 500 });
    const q = chaine(charge.recherche ?? '').trim().toLowerCase();
    const out = [];
    for (const l of r.lignes) { const id = cleId(l), lib = libelleDe(l, affichage, id); if (q !== '' && !lib.toLowerCase().includes(q)) continue; out.push({ id, libelle: lib }); }
    out.sort((a, b) => natcasecmp(a.libelle, b.libelle));
    return { valeurs: out.slice(0, 200), total: out.length };
  }
  suggestions(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    this.lisibleSur(jeuNom);
    const cle = chaine(charge.champ ?? ''), champ = jeu.champs[cle];
    if (!champ || videPhp(champ.suggestions)) throw new ErreurUtilisateur('Ce champ ne propose pas de suggestions.');
    const r = this.securite.requeter({ action: 'SELECT', table: this.table(jeuNom), colonnes: [cle], limite: 2000 });
    const q = chaine(charge.recherche ?? '').trim().toLowerCase();
    const vues = new Map();
    const voir = (v, n) => { if (v === '' || (q !== '' && !v.toLowerCase().includes(q))) return; vues.set(v, (vues.get(v) ?? 0) + n); };
    if (!videPhp(champ.suggestions_source)) {
      const src = CONSTANTES.SOURCES_SUGGESTION[champ.suggestions_source];
      if (src.table === null) {
        if (this.capacites.includes('donnees.lire:noms')) {
          try { for (const u of this.db.fetchAll('SELECT Prenom, Nom FROM Utilisateurs WHERE Actif = 1 ORDER BY Nom, Prenom LIMIT 500')) voir((valeurCol(u, 'Prenom') + ' ' + valeurCol(u, 'Nom')).trim(), 0); } catch (_) { /* comptes indisponibles */ }
        }
      } else {
        try {
          for (const l of this.securite.requeter({ action: 'SELECT', table: src.table, colonnes: src.colonnes, limite: 1000 }).lignes)
            voir(src.colonnes.map(c => valeurCol(l, c)).filter(x => !videPhp(x)).join(' ').trim(), 0);
        } catch (_) { /* source indisponible : suggestions du module seules */ }
      }
    }
    for (const l of r.lignes) voir(chaine(l[cle] ?? '').trim(), 1);
    const cles = [...vues.keys()].sort((a, b) => {
      const da = (q !== '' && a.toLowerCase().startsWith(q)) ? 0 : 1, db = (q !== '' && b.toLowerCase().startsWith(q)) ? 0 : 1;
      if (da !== db) return da - db;
      if (vues.get(a) !== vues.get(b)) return vues.get(b) - vues.get(a);
      return natcasecmp(a, b);
    });
    return { valeurs: cles.slice(0, 20), total: cles.length };
  }
  ajouterValeurListe(jeuNom, charge) {
    const jeu = this.jeu(jeuNom);
    const cle = chaine(charge.champ ?? ''), champ = jeu.champs[cle];
    if (!champ || videPhp(champ.liste)) throw new ErreurUtilisateur("Ce champ n'accepte pas l'ajout de valeurs.");
    let surfaces = this.surfaces(jeuNom, 'creer');
    if (!surfaces.length) surfaces = this.surfaces(jeuNom, 'modifier');
    const permis = surfaces.length ? this.champsSaisissables(surfaces) : [];
    if (!surfaces.length || (permis !== null && !permis.includes(cle))) throw new ErreurUtilisateur("Ce champ n'est pas à votre saisie sur cet écran.");
    const categorie = chaine(champ.liste);
    const amorce = (champ.amorce !== null && typeof champ.amorce === 'object') ? champ.amorce : {};
    if (videPhp(champ.ajout_autorise) && videPhp(amorce.ajout)) throw new ErreurUtilisateur("Ce champ n'accepte pas l'ajout de valeurs.");
    const def = this.registre.config.listes(this.identifiant, this.declaration)[categorie] ?? null;
    const valeur = chaine(charge.valeur ?? '').trim();
    if (valeur === '' || [...valeur].length > 60) throw new ErreurUtilisateur('Valeur vide ou trop longue (60 caractères).');
    if (((def && def.valeurs) || []).includes(valeur)) return { ajoutee: false, valeur };
    this.registre.config.ajouterValeur(this.identifiant, this.declaration, categorie, valeur);
    return { ajoutee: true, valeur };
  }
  ancrage(charge) {
    const i = ent(charge.index ?? -1);
    const a = (this.declaration.ancrages || [])[i];
    if (a === undefined || i < 0) throw new ErreurUtilisateur('Ancrage inconnu.');
    this.lisibleSur(chaine(a.source ?? ''));
    const ou = (a.filtre !== null && typeof a.filtre === 'object' && !Array.isArray(a.filtre)) ? { ...a.filtre } : {};
    if (a.type === 'liste_liee' && charge.valeur_lien !== undefined && charge.valeur_lien !== null) ou[a.champ_lien] = ent(charge.valeur_lien);
    if (a.type === 'marqueurs' && charge.etage !== undefined && charge.etage !== null) ou[a.champ_etage] = ent(charge.etage);
    const r = this.securite.requeter({ action: a.type === 'compteur' ? 'COUNT' : 'SELECT', table: this.table(a.source), colonnes: ['*'], ou, tri: a.type === 'liste_liee' ? { id: 'DESC' } : {}, limite: 500 });
    let valeur = r.nombre ?? 0;
    if (a.type === 'jauge') {
      const nombres = (r.lignes || []).filter(l => a.champ in l && estNumerique(l[a.champ])).map(l => nombre(l[a.champ]));
      const somme = nombres.reduce((x, y) => x + y, 0);
      valeur = arrondi(a.agregat === 'somme' ? somme : !nombres.length ? 0 : a.agregat === 'moyenne' ? somme / nombres.length : a.agregat === 'minimum' ? Math.min(...nombres) : a.agregat === 'maximum' ? Math.max(...nombres) : 0, 2);
    }
    let lignes = r.lignes ?? [];
    if (a.type === 'liste_liee' && lignes.length) {
      // Une liste liée montre le plus récent d'abord, avec ses liens, mesures et formules.
      const jeu = this.jeu(chaine(a.source));
      lignes = this.enrichirFormules(this.enrichirMesures(this.enrichirLiens(lignes, jeu), jeu), jeu);
    }
    return { type: a.type, libelle: a.libelle, nombre: valeur, lignes, declaration: a };
  }
}

// Porte api/routes/thematiques.php (thèmes et packs de langue) et la partie de
// api/extensions/declaratif/Schema.php qui valide une thématique (vocabulaire,
// variables, langues). Une thématique ne porte que des valeurs — ni écran, ni
// données : ce qui en déclare est un module, refusé ici.
// Non repris : fonds d'écran personnels (fonds_*).
import { ErreurApi, NON_TRAITE, vide } from '../noyau.js';
import { lireDansZip } from '../outils/zip.js';

const DOSSIER = 'data/thematiques/';
const ETAT = DOSSIER + '.etat.json';
const ID = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const TYPES_VARIABLE = ['couleur', 'px', 'texte', 'nombre', 'choix', 'image', 'ombre', 'bordure'];
const CIBLES_VARIABLE = ['css', 'libelle'];
const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
const couper = (v, n) => [...String(v)].slice(0, n).join('');
const scalaire = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const chaine = (v) => (v === true ? '1' : v === false || v === null || v === undefined ? '' : String(v));
const objet = (v) => v !== null && typeof v === 'object';
const taille = (v) => (Array.isArray(v) ? v.length : objet(v) ? Object.keys(v).length : 0);

// ── Validation (ExtSchemaDeclaratif::valider, branche « habillage ») ────────
export class Refus extends Error {}
function nomTechnique(nom, quoi) {
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(nom)) throw new Refus(`Nom de ${quoi} « ${nom} » invalide : minuscules, chiffres et underscore, commençant par une lettre.`);
  return nom;
}
export function validerVocabulaire(decl) {
  if (vide(decl)) return [];
  if (!objet(decl)) throw new Refus('Champ « vocabulaire » : objet attendu.');
  if (taille(decl) > 500) throw new Refus('Cinq cents variables au maximum.');
  const out = {};
  for (const [cle, v] of Object.entries(decl)) {
    const nom = nomTechnique(String(cle), 'variable');
    if (!objet(v)) throw new Refus(`Variable « ${nom} » : objet attendu.`);
    const type = chaine(v.type ?? 'texte');
    if (!TYPES_VARIABLE.includes(type)) throw new Refus(`Variable « ${nom} » : type « ${type} » inconnu. Types : ${TYPES_VARIABLE.join(', ')}`);
    const cible = chaine(v.cible ?? 'css');
    if (!CIBLES_VARIABLE.includes(cible)) throw new Refus(`Variable « ${nom} » : cible « ${cible} » inconnue. Cibles : ${CIBLES_VARIABLE.join(', ')}`);
    const prop = { type, cible, libelle: couper(chaine(v.libelle ?? nom), 60) };
    if (cible === 'css') {
      const css = chaine(v.variable ?? '');
      if (!/^--[a-z][a-z0-9-]{0,40}$/.test(css)) throw new Refus(`Variable « ${nom} » : « variable » attendue sous la forme « --nom-css ».`);
      prop.variable = css;
    } else prop.libelle_source = couper(chaine(v.libelle_source ?? nom), 80);
    if (type === 'px' || type === 'nombre') {
      prop.min = v.min !== undefined && v.min !== null ? (parseFloat(v.min) || 0) : 0;
      prop.max = v.max !== undefined && v.max !== null ? (parseFloat(v.max) || 0) : 1000;
      if (prop.min >= prop.max) throw new Refus(`Variable « ${nom} » : « min » doit être inférieur à « max ».`);
    }
    if (type === 'choix') {
      if (vide(v.valeurs) || !objet(v.valeurs)) throw new Refus(`Variable « ${nom} » de type « choix » : listez ses « valeurs ».`);
      prop.valeurs = Object.values(v.valeurs).slice(0, 120).map(x => couper(chaine(x), 120));
    }
    if (v.defaut !== undefined && v.defaut !== null && scalaire(v.defaut)) prop.defaut = v.defaut;
    out[nom] = prop;
  }
  return out;
}
export function validerVariables(decl) {
  if (vide(decl)) return [];
  if (!objet(decl)) throw new Refus('Champ « variables » : objet attendu.');
  const de = chaine(decl.de ?? '');
  if (!ID.test(de)) throw new Refus('Champ « variables.de » : identifiant du module qui publie le vocabulaire, sous la forme « vendeur.module ».');
  const valeurs = decl.valeurs ?? [];
  if (!objet(valeurs) || taille(valeurs) === 0) throw new Refus('Champ « variables.valeurs » : au moins une valeur.');
  if (taille(valeurs) > 500) throw new Refus('Cinq cents valeurs au maximum.');
  const propre = (liste) => {
    const out = {}; let n = 0;
    for (const [nom, v] of Object.entries(liste)) { if (!scalaire(v)) continue; out[couper(nom, 40)] = typeof v === 'string' ? couper(v, 200) : v; n++; }
    return n ? out : [];
  };
  const sombre = decl.valeurs_sombre ?? [];
  if (!objet(sombre)) throw new Refus('Champ « variables.valeurs_sombre » : objet attendu.');
  if (taille(sombre) > 500) throw new Refus('Cinq cents valeurs au maximum en variante sombre.');
  return { de, valeurs: propre(valeurs), valeurs_sombre: propre(sombre), libelle: couper(chaine(decl.libelle ?? ''), 60) };
}
export function validerLangues(liste) {
  if (vide(liste)) return [];
  if (!objet(liste)) throw new Refus('Champ « langues » : objet attendu.');
  const out = {};
  for (const [code, trad] of Object.entries(liste)) {
    if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(code)) throw new Refus(`Langue « ${code} » : code attendu de la forme « fr », « en » ou « fr-BE ».`);
    if (!objet(trad)) continue;
    if (taille(trad) > 20000) throw new Refus(`Langue « ${code} » : 20000 libellés au maximum.`);
    const t = {}; let n = 0;
    for (const [k, v] of Object.entries(trad)) { if (!scalaire(v)) continue; t[couper(k, 200)] = couper(chaine(v), 400); n++; }
    out[code] = n ? t : [];
  }
  return Object.keys(out).length ? out : [];
}
/** Valide une thématique ; rend la déclaration normalisée ou lève Refus. */
export function validerThematique(source) {
  const d = { ...source };
  if ((d.format ?? '') !== 'declaratif/1') throw new Refus('Champ « format » attendu : « declaratif/1 ».');
  for (const r of ['webhooks', 'webhook', 'integrations', 'domaines_reseau'])
    if (!vide(d[r])) throw new Refus(`Un module déclaratif ne peut pas déclarer « ${r} » : la sortie réseau est réservée aux modules à code. Un module de données pouvant contacter un serveur extérieur serait un moyen d'exfiltration, et devrait alors être relu comme du code. Voir Documentations/EXTENSIONS.md, capacité « reseau.sortant ».`);
  for (const i of ['serveur', 'client', 'hooks'])
    if (!vide(d[i])) throw new Refus(`Un module déclaratif ne peut pas déclarer « ${i} » : il ne contient aucun code. Retirez ce champ, ou publiez un module classique.`);
  if (vide(d.vocabulaire) && vide(d.variables) && vide(d.langues))
    throw new Refus("Un module doit décrire au moins un jeu de données (« donnees »), ou habiller l'application (« interface ») ou traduire des libellés (« langues »).");
  // Réglages, fichiers et retouches d'interface appartiennent aux modules : pas encore repris dans l'app.
  for (const c of ['reglages', 'fichiers', 'interface'])
    if (!vide(d[c])) throw new Refus(`Cette thématique déclare « ${c} » : ce n'est pas encore pris en charge dans l'app.`);
  d.donnees = []; d.pages = []; d.ancrages = []; d.partage = []; d.calculs = [];
  d.vocabulaire = validerVocabulaire(d.vocabulaire ?? []);
  d.variables = validerVariables(d.variables ?? []);
  d.langues = validerLangues(d.langues ?? []);
  d.reglages = []; d.fichiers = []; d.interface = [];
  d.declaratif = true;
  return d;
}

/** version_compare($a, $b, '>') pour des versions « 1.2.3 ». */
function plusRecente(a, b) {
  const p = (v) => String(v).split(/[.\-+_]/).map(x => (/^\d+$/.test(x) ? parseInt(x, 10) : -1));
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d > 0; }
  return false;
}
/** array_merge de deux tableaux associatifs PHP. */
const fusion = (a, b) => ({ ...(objet(a) && !Array.isArray(a) ? a : {}), ...(objet(b) && !Array.isArray(b) ? b : {}) });

export default function (s) {
  const f = s.fichiers;
  const lireJson = (chemin) => { const o = f.lire(chemin); if (!o) return null; try { const j = JSON.parse(new TextDecoder().decode(o)); return objet(j) ? j : null; } catch (_) { return null; } };
  const etat = () => { const j = lireJson(ETAT); return j && !Array.isArray(j) ? j : {}; };
  const deposees = () => f.lister(DOSSIER).filter(c => c.endsWith('.json') && !c.slice(DOSSIER.length).startsWith('.') && !c.slice(DOSSIER.length).includes('/'));

  /** Un pack livré avec Larka, déposé puis dépassé par une version plus récente : remis à niveau, traductions ajoutées gardées. */
  async function actualiserLivrees() {
    if (s._thematiquesActualisees) return;
    s._thematiquesActualisees = true;
    const livrees = (await s.livrees()).thematiques || [];
    for (const chemin of deposees()) {
      const inst = lireJson(chemin) || {};
      const id = String(inst.identifiant ?? '');
      if (!/^larka\.[a-z0-9-]+$/.test(id) || chemin !== DOSSIER + id + '.json') continue;
      const src = livrees.find(x => x && x.identifiant === id);
      if (!src || !plusRecente(src.version ?? '0', inst.version ?? '0')) continue;
      let valide;
      try { valide = validerThematique(src); } catch (_) { continue; }
      for (const [code, trad] of Object.entries(objet(inst.langues) ? inst.langues : {}))
        if (objet(trad) && objet(valide.langues) && objet(valide.langues[code])) valide.langues[code] = { ...trad, ...valide.langues[code] };
      f.ecrire(chemin, enc(valide));
    }
  }
  /** Packs de langue complets (≥ 90 % du catalogue) livrés avec Larka : proposés sans dépôt. */
  async function livreesCompletes() {
    const l = await s.livrees();
    const sortie = [];
    for (const j of l.thematiques || []) {
      if (!objet(j) || !/^larka\.langue-[a-z]{2}(-[a-z]{2})?$/.test(String(j.identifiant ?? ''))) continue;
      const langues = Object.values(objet(j.langues) ? j.langues : {}).filter(objet);
      const n = langues.length ? Math.max(...langues.map(taille)) : 0;
      if (!l.catalogue || n < 0.9 * l.catalogue) continue;
      sortie.push(j);
    }
    return sortie;
  }
  async function lister() {
    await actualiserLivrees();
    const out = [], vus = new Set(), e = etat();
    for (const chemin of deposees()) {
      const j = lireJson(chemin);
      if (!j || vide(j.identifiant)) continue;
      out.push({ identifiant: j.identifiant, active: e[j.identifiant] ?? true, nom: j.nom ?? j.identifiant, version: j.version ?? '', auteur: j.auteur ?? '',
        description: j.description ?? '', vocabulaire: j.vocabulaire ?? [], variables: j.variables ?? [], langues: j.langues ?? [] });
      vus.add(j.identifiant);
    }
    for (const j of await livreesCompletes()) {
      if (vus.has(j.identifiant)) continue;
      out.push({ identifiant: j.identifiant, active: e[j.identifiant] ?? true, nom: j.nom ?? j.identifiant, version: j.version ?? '', auteur: j.auteur ?? 'Larka',
        description: j.description ?? '', vocabulaire: [], variables: [], langues: j.langues ?? [], livree: true });
    }
    return out;
  }
  s.thematiques = lister;

  s.route('thematiques', async (c) => { if (c.methode !== 'GET') return NON_TRAITE; s.requireAuth(); return lister(); });

  s.route('thematiques_langue', async (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const code = String(c.q.langue ?? '');
    if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(code) || code === 'fr') return { libelles: [] };
    let dico = {}, n = 0;
    for (const t of await lister()) {
      if ((t.active ?? true) === false) continue;
      const l = objet(t.langues) ? (t.langues[code] ?? t.langues[code.slice(0, 2)] ?? null) : null;
      if (objet(l) && !Array.isArray(l)) { dico = { ...dico, ...l }; n++; }
    }
    return { libelles: n && Object.keys(dico).length ? dico : [] };
  });

  s.route('thematique_importer', async (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    if (!['Gestionnaire', 'Admin'].includes(user.Role)) throw new ErreurApi("Le dépôt de thématiques n'est pas ouvert à votre rôle.", 403);
    const envoi = c.formulaire().fichiers.fichier;
    if (!envoi) throw new ErreurApi('Aucun fichier reçu.', 400);
    if (envoi.octets.length > 2 * 1024 * 1024) throw new ErreurApi('Fichier trop volumineux (2 Mo maximum).', 400);
    if (!envoi.nom.toLowerCase().endsWith('.larka_thematique')) throw new ErreurApi('Un fichier « .larka_thematique » est attendu.', 400);
    let brut;
    try { brut = await lireDansZip(envoi.octets, 'extension.json', 1024 * 1024 + 1); } catch (_) { throw new ErreurApi('Archive illisible.', 400); }
    if (!brut) throw new ErreurApi('Le fichier ne contient pas de déclaration « extension.json ».', 400);
    if (brut.length > 1024 * 1024) throw new ErreurApi('Déclaration trop volumineuse.', 400);
    let d; try { d = JSON.parse(new TextDecoder().decode(brut)); } catch (_) { d = null; }
    if (!objet(d)) throw new ErreurApi('Déclaration illisible (JSON invalide).', 400);
    if ((d.format ?? '') !== 'declaratif/1') throw new ErreurApi('Format inattendu : « declaratif/1 » est requis.', 400);
    if (!ID.test(chaine(d.identifiant ?? ''))) throw new ErreurApi('Identifiant invalide (attendu « vendeur.nom »).', 400);
    if (!vide(d.donnees) || !vide(d.pages)) throw new ErreurApi("Ce fichier déclare des données ou un écran : ce n'est pas une thématique, mais un module. Installez-le depuis l'écran Extensions.", 400);
    if (vide(d.variables) && vide(d.langues) && vide(d.vocabulaire)) throw new ErreurApi('Cette thématique ne contient ni thème ni traduction.', 400);
    let valide;
    try { valide = validerThematique(d); } catch (e) { if (e instanceof Refus) throw new ErreurApi('Thématique refusée : ' + e.message, 400); throw e; }
    f.ecrire(DOSSIER + String(valide.identifiant).replace(/[^a-z0-9.-]/g, '') + '.json', enc(valide));
    return { importee: true, identifiant: valide.identifiant, nom: valide.nom };
  });

  const identifiant = (v) => { const id = chaine(v ?? ''); if (!ID.test(id)) throw new ErreurApi('Identifiant invalide.', 400); return id; };

  s.route('thematique_activer', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, ['Admin', 'Gestionnaire']);
    const b = c.body(), id = identifiant(b.identifiant);
    const e = etat(); e[id] = !vide(b.active);
    f.ecrire(ETAT, enc(e));
    return { identifiant: id, active: e[id] };
  });

  s.route('thematique_fusionner', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, ['Admin', 'Gestionnaire']);
    const b = c.body(), cible = identifiant(b.cible), source = identifiant(b.source);
    if (cible === source) throw new ErreurApi('Sélectionnez deux thématiques différentes.', 400);
    if (!f.existe(DOSSIER + cible + '.json') || !f.existe(DOSSIER + source + '.json')) throw new ErreurApi('Thématique introuvable.', 404);
    const a = lireJson(DOSSIER + cible + '.json') || {}, o = lireJson(DOSSIER + source + '.json') || {};
    const nature = (x) => (!vide(x.variables) ? 'theme' : '') + (!vide(x.langues) ? 'langue' : '');
    if (nature(a) !== '' && nature(o) !== '' && nature(a) !== nature(o))
      throw new ErreurApi("Ces deux thématiques ne sont pas de même nature : un thème ne se fusionne qu'avec un thème, un pack de langue avec un pack de langue.", 400);
    let ajouts = 0;
    for (const [code, trad] of Object.entries(objet(o.langues) ? o.langues : {})) {
      if (!objet(a.langues) || Array.isArray(a.langues)) a.langues = {};
      const avant = taille(a.langues[code] ?? []);
      a.langues[code] = fusion(a.langues[code], trad);
      ajouts += taille(a.langues[code]) - avant;
    }
    if (objet(o.variables) && !vide(o.variables.valeurs)) {
      if (!objet(a.variables) || Array.isArray(a.variables)) a.variables = {};
      if (!vide(a.variables.de) && !vide(o.variables.de) && a.variables.de !== o.variables.de)
        throw new ErreurApi("Ces deux thèmes ne s'appuient pas sur le même moteur : la fusion n'aurait pas de sens.", 400);
      a.variables.de = a.variables.de ?? o.variables.de;
      const avant = taille(a.variables.valeurs ?? []);
      a.variables.valeurs = fusion(a.variables.valeurs, o.variables.valeurs);
      ajouts += taille(a.variables.valeurs) - avant;
    }
    f.ecrire(DOSSIER + cible + '.json', enc(a));
    return { fusionnee: true, ajouts, nom: a.nom ?? cible };
  });

  s.route('thematique_supprimer', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, ['Admin', 'Gestionnaire']);
    const id = identifiant(c.body().identifiant);
    f.supprimer(DOSSIER + id + '.json');
    return { supprimee: true };
  });
}

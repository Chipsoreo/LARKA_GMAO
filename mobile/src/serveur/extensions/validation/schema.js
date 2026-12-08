// Porte api/extensions/declaratif/Schema.php — PARTIE 5 : valider(), le point
// d'entrée, et ce qui reste : partages, calculs, réglages, ancrages, capacités.
import { CONSTANTES as K } from '../constantes.js';
import { validerVocabulaire, validerVariables, validerLangues } from '../../routes/thematiques.js';
import { Invalide, nomTechnique, couleur, icone, validerInterface, validerFichiers } from './schema-base.js';
import { validerJeu } from './schema-jeu.js';
import { validerPage } from './schema-page.js';
import { tableau, taille, chaine, vide, pose, scalaire, couper, valeurs, paires, enTableau, majuscule, rogner, entier } from './php.js';

const a = (o, cle) => Object.prototype.hasOwnProperty.call(o, cle);
/** Les validateurs d'habillage lèvent leur propre type d'erreur : on l'unifie. */
const habillage = (f, v) => { try { return f(v); } catch (e) { throw new Invalide(e.message); } };

function validerPartages(liste, jeux) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide('Champ « partage » : tableau attendu.');
  if (taille(liste) > 20) throw new Invalide('Vingt partages au maximum.');
  const out = {};
  for (const p of valeurs(liste)) {
    if (!tableau(p)) throw new Invalide('Un partage est un objet : {"nom":"stock_cles","source":"cles","champs":["numero","exemplaires"]}');
    const nom = nomTechnique(chaine(p.nom ?? ''), 'partage'), source = chaine(p.source ?? '');
    if (!a(jeux, source)) throw new Invalide(`Partage « ${nom} » : jeu « ${source} » inconnu.`);
    const champs = jeux[source].champs;
    const publies = valeurs(enTableau(p.champs ?? [])).map(c0 => { const c = chaine(c0); if (!a(champs, c)) throw new Invalide(`Partage « ${nom} » : le champ « ${c} » n'existe pas dans « ${source} ».`); return c; });
    if (!publies.length) throw new Invalide(`Partage « ${nom} » : indiquez les champs publiés. Un partage sans liste publierait tout — ce n'est pas un partage.`);
    out[nom] = { nom, source, champs: publies, libelle: rogner(chaine(p.libelle ?? nom)) };
  }
  return taille(out) ? out : [];
}
function validerCalculs(liste) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide('Champ « calculs » : tableau attendu.');
  if (taille(liste) > 40) throw new Invalide('Quarante calculs au maximum.');
  const OPERATIONS = ['somme', 'compte', 'moyenne', 'minimum', 'maximum'];
  const out = {};
  for (const [cle, c] of paires(liste)) {
    const nom = nomTechnique(String(cle), 'calcul');
    if (!tableau(c)) throw new Invalide(`Calcul « ${nom} » : objet attendu.`);
    const type = chaine(c.type ?? '');
    if (!OPERATIONS.includes(type)) throw new Invalide(`Calcul « ${nom} » : opération « ${type} » inconnue. Opérations : ${OPERATIONS.join(', ')}`);
    const de = chaine(c.de ?? '');
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.[a-z0-9]([a-z0-9-]*[a-z0-9])?\/[a-z][a-z0-9_]*$/.test(de)) throw new Invalide(`Calcul « ${nom} » : « de » doit désigner un partage sous la forme « vendeur.module/nom_du_partage ».`);
    const v = { nom, type, de, libelle: rogner(chaine(c.libelle ?? nom)), ou: {} };
    if (type !== 'compte') {
      if (vide(c.champ)) throw new Invalide(`Calcul « ${nom} » : « champ » obligatoire pour une opération « ${type} ».`);
      v.champ = nomTechnique(chaine(c.champ), 'champ de calcul');
    }
    for (const [k, val] of paires(enTableau(c.ou ?? []))) { const kk = nomTechnique(String(k), 'condition de calcul'); if (scalaire(val)) v.ou[kk] = chaine(val); }
    if (!taille(v.ou)) v.ou = [];
    out[nom] = v;
  }
  return taille(out) ? out : [];
}
function validerReglages(liste) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide('Champ « reglages » : objet attendu.');
  if (taille(liste) > 60) throw new Invalide('Soixante réglages au maximum.');
  const out = {};
  for (const [cle0, r0] of paires(liste)) {
    const cle = nomTechnique(String(cle0), 'réglage');
    const r = tableau(r0) ? { ...r0 } : { type: 'texte', defaut: r0 };
    const type = chaine(r.type ?? 'texte');
    if (!K.TYPES_REGLAGE.includes(type)) throw new Invalide(`Réglage « ${cle} » : type « ${type} » inconnu. Types : ${K.TYPES_REGLAGE.join(', ')}`);
    const v = { type, libelle: couper(chaine(r.libelle ?? majuscule(cle)), 60), aide: couper(chaine(r.aide ?? ''), 160) };
    if (type === 'choix') {
      const estLangue = (r.applique ?? '') === 'langue';
      if (!estLangue && (vide(r.valeurs) || !tableau(r.valeurs))) throw new Invalide(`Réglage « ${cle} » de type « choix » : listez ses « valeurs ».`);
      if (estLangue) r.valeurs = r.valeurs ?? [];
      v.valeurs = valeurs(r.valeurs).slice(0, 120).map(x => couper(chaine(x), 60));
    }
    if (type === 'couleur' && pose(r.defaut)) r.defaut = couleur(r.defaut, `Réglage « ${cle} »`);
    if (pose(r.defaut) && scalaire(r.defaut)) v.defaut = r.defaut;
    if (!vide(r.applique)) {
      const ap = chaine(r.applique);
      if (!a(K.APPARENCE, ap)) throw new Invalide(`Réglage « ${cle} » : « ${ap} » n'est pas un élément d'apparence. Possibles : ${Object.keys(K.APPARENCE).join(', ')}`);
      const attendu = K.APPARENCE[ap].type;
      if (type !== attendu) throw new Invalide(`Réglage « ${cle} » : « ${ap} » attend un réglage de type « ${attendu} », celui-ci est « ${type} ».`);
      if (ap === 'langue') { v.applique = ap; out[cle] = v; continue; }
      if (attendu === 'choix' && v.valeurs.some(x => !K.APPARENCE[ap].valeurs.includes(x))) throw new Invalide(`Réglage « ${cle} » : valeurs possibles pour « ${ap} » : ${K.APPARENCE[ap].valeurs.join(', ')}`);
      v.applique = ap;
    }
    out[cle] = v;
  }
  return taille(out) ? out : [];
}
function validerAncrages(liste, jeux) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide('Champ « ancrages » : tableau attendu.');
  if (taille(liste) > 24) throw new Invalide('Vingt-quatre ancrages au maximum.');
  return valeurs(liste).map(an => {
    if (!tableau(an)) throw new Invalide('Un ancrage déclaratif est un objet, pas un nom. Exemple : {"emplacement":"dashboard.tuiles","type":"compteur","source":"cles","libelle":"Clés"}');
    const type = chaine(an.type ?? '');
    if (!a(K.ANCRAGES, type)) throw new Invalide(`Type d'ancrage « ${type} » inconnu. Types : ${Object.keys(K.ANCRAGES).join(', ')}`);
    const spec = K.ANCRAGES[type], emplacement = chaine(an.emplacement ?? '');
    if (!spec.emplacements.includes(emplacement)) throw new Invalide(`L'ancrage « ${type} » ne se place pas dans « ${emplacement} ». Emplacements possibles : ${spec.emplacements.join(', ')}`);
    const source = chaine(an.source ?? '');
    if (!a(jeux, source)) throw new Invalide(`Ancrage « ${type} » : jeu de données « ${source} » inconnu.`);
    const champs = jeux[source].champs;
    const verifier = (c) => { if (!a(champs, c)) throw new Invalide(`Ancrage « ${type} » : le champ « ${c} » n'existe pas dans « ${source} ». Champs : ${Object.keys(champs).join(', ')}`); return c; };
    const v = { type, emplacement, source, libelle: rogner(chaine(an.libelle ?? jeux[source].libelle)), filtre: {} };
    for (const r of spec.requis) { if (vide(an[r])) throw new Invalide(`Ancrage « ${type} » : champ « ${r} » obligatoire.`); v[r] = verifier(chaine(an[r])); }
    for (const [c, val] of paires(enTableau(an.filtre ?? []))) if (scalaire(val)) v.filtre[verifier(String(c))] = val;
    if (!taille(v.filtre)) v.filtre = [];
    if (type === 'liste_liee') {
      const cl = champs[v.champ_lien] ?? {};
      if (emplacement === 'connect.point' && ((cl.type ?? '') !== 'lien' || (cl.vers ?? '') !== 'points_connect')) throw new Invalide(`Ancrage « liste_liee » dans « connect.point » : « ${v.champ_lien} » doit être un lien vers points_connect.`);
      v.colonnes = valeurs(enTableau(an.colonnes ?? Object.keys(champs).slice(0, 4))).map(c => verifier(chaine(c)));
    }
    if (type === 'formulaire') {
      const pg = chaine(an.page ?? '');
      if (pg === '' || !/^[a-z][a-z0-9_]{0,39}$/.test(pg)) throw new Invalide('Ancrage « formulaire » : champ « page » obligatoire — la page dont le formulaire sera repris.');
      v.page = pg; v.libelle = couper(chaine(an.libelle ?? 'Module'), 40); v.icone = icone(an.icone ?? '');
    }
    if (type === 'marqueurs') { v.icone = icone(an.icone ?? ''); v.etiquette = verifier(chaine(an.etiquette ?? Object.keys(champs)[0])); }
    if (type === 'jauge') {
      const OPS = ['somme', 'moyenne', 'minimum', 'maximum'], op = chaine(an.agregat ?? 'somme');
      if (!OPS.includes(op)) throw new Invalide(`Ancrage « jauge » : agrégat « ${op} » inconnu. Agrégats : ${OPS.join(', ')}`);
      const t = champs[v.champ].type ?? '';
      if (!['entier', 'decimal', 'pourcentage', 'duree', 'formule'].includes(t)) throw new Invalide(`Ancrage « jauge » : « ${v.champ} » n'est pas un nombre (type « ${t} »).`);
      v.agregat = op; v.unite = couper(chaine(an.unite ?? ''), 12);
    }
    if (type === 'compteur' || type === 'jauge') {
      if (!vide(an.icone)) v.icone = icone(an.icone);
      v.couleur = pose(an.couleur) ? couleur(an.couleur, `Ancrage « ${type} »`) : '#1b3a5c';
    }
    return v;
  });
}

/** Schema::validerApis : alias → nom de l'API dans Configuration → API. */
function validerApis(apis) {
  if (apis === null || apis === undefined || (Array.isArray(apis) && !apis.length)) return [];
  if (!tableau(apis) || Array.isArray(apis)) throw new Invalide("« apis » : objet { \"alias\": { \"nom\": \"Nom de l'API dans Configuration → API\" } } attendu.");
  if (taille(apis) > 6) throw new Invalide('« apis » : 6 API au plus.');
  const out = {};
  for (const [alias, a0] of paires(apis)) {
    if (!/^[a-z][a-z0-9_]{0,19}$/.test(alias)) throw new Invalide(`« apis » : alias « ${alias} » invalide (minuscules, chiffres, _).`);
    const x = typeof a0 === 'string' ? { nom: a0 } : a0;
    const nom = tableau(x) ? rogner(chaine(x.nom ?? '').replace(/[\x00-\x1f\x7f]/gu, '')) : '';
    if (nom === '' || [...nom].length > 80) throw new Invalide(`« apis.${alias}.nom » : nom de l'API dans Configuration → API (80 caractères au plus).`);
    const cat = chaine(x.catalogue ?? '');
    if (cat !== '' && !/^[a-z0-9][a-z0-9-]{0,59}$/.test(cat)) throw new Invalide(`« apis.${alias}.catalogue » : identifiant d'une entrée du catalogue vérifié (minuscules, chiffres, tirets).`);
    const lib = couper(rogner(chaine(x.libelle ?? nom)), 60);
    out[alias] = { nom, libelle: lib === '' || lib === '0' ? nom : lib, description: couper(rogner(chaine(x.description ?? '')), 300), ...(cat !== '' ? { catalogue: cat } : {}) };
  }
  return out;
}

/** Schema::validerAlarmes : où le module veut voir inscrites les alarmes techniques de Larka Connect. */
function validerAlarmes(liste, jeux) {
  if (vide(liste)) return [];
  if (!tableau(liste)) throw new Invalide('Champ « alarmes » : tableau attendu.');
  if (!Array.isArray(liste)) liste = [liste];
  if (liste.length > K.MAX_RECEPTIONS_ALARMES) throw new Invalide(`Champ « alarmes » : ${K.MAX_RECEPTIONS_ALARMES} réceptions au maximum.`);
  const ATTR = K.ATTRIBUTS_ALARME, out = [], jeuxVus = new Set();
  liste.forEach((r, i) => {
    const quoi = `Alarmes (réception ${i + 1})`;
    if (!tableau(r)) throw new Invalide(`${quoi} : objet attendu.`);
    let inconnues = Object.keys(r).filter(k => !['jeu', 'si', 'champs', 'historique_jours'].includes(k));
    if (inconnues.length) throw new Invalide(`${quoi} : propriété « ${inconnues.join(' », « ')} » inconnue. Propriétés : jeu, si, champs, historique_jours.`);
    const jeu = chaine(r.jeu ?? '');
    if (!a(jeux, jeu)) throw new Invalide(`${quoi} : jeu « ${jeu} » inconnu. Jeux : ${Object.keys(jeux).join(', ')}.`);
    if (jeuxVus.has(jeu)) throw new Invalide(`${quoi} : le jeu « ${jeu} » reçoit déjà les alarmes. Réunissez les filtres dans une seule réception.`);
    jeuxVus.add(jeu);
    const champs = jeux[jeu].champs;
    const corr = r.champs ?? null;
    if (!tableau(corr) || !taille(corr)) throw new Invalide(`${quoi} : « champs » est obligatoire — la correspondance entre les champs du jeu et les attributs de l'alarme, par exemple {"alarme": "@alarme", "debut": "@debut"}.`);
    const propre = {}, cible = {};
    for (const [nomChamp0, source] of paires(corr)) {
      const nomChamp = String(nomChamp0);
      if (!a(champs, nomChamp)) throw new Invalide(`${quoi} : le champ « ${nomChamp} » n'existe pas dans « ${jeu} ».`);
      const c = champs[nomChamp];
      if (!vide(c.calcule)) throw new Invalide(`${quoi} : « ${nomChamp} » est calculé, il ne peut rien recevoir.`);
      const m = typeof source === 'string' ? /^@([a-z_]+)$/.exec(source) : null;
      if (!m || !a(ATTR, m[1])) throw new Invalide(`${quoi} : « ${nomChamp} » ← « ${scalaire(source) ? chaine(source) : '?'} » : attribut inconnu. Attributs : @${Object.keys(ATTR).join(', @')}.`);
      const attr = m[1];
      if (a(cible, attr)) throw new Invalide(`${quoi} : @${attr} est envoyé deux fois (« ${cible[attr]} » et « ${nomChamp} »).`);
      const def = ATTR[attr];
      const typeChamp = (c.type ?? '') === 'lien' ? 'lien:' + (c.vers ?? '') : chaine(c.type ?? '');
      if (!def.types.includes(typeChamp)) throw new Invalide(`${quoi} : @${attr} ne peut pas aller dans « ${nomChamp} » (type « ${typeChamp} »). Types acceptés : ${def.types.join(', ')}.`);
      if ((c.type ?? '') === 'choix' && def.valeurs && vide(c.modifiable)) {
        const manque = def.valeurs.filter(v => !(c.valeurs ?? []).includes(v));
        if (manque.length) throw new Invalide(`${quoi} : le choix « ${nomChamp} » doit proposer toutes les valeurs de @${attr} (${def.valeurs.join(', ')}) ; il manque : ${manque.join(', ')}.`);
      }
      propre[nomChamp] = attr; cible[attr] = nomChamp;
    }
    if (!a(cible, 'alarme')) throw new Invalide(`${quoi} : « @alarme » doit être reçu dans un champ entier. C'est la clé : sans elle, Larka ne saurait pas quelle ligne mettre à jour à la fin de l'alarme, ni éviter de l'inscrire deux fois.`);
    const si = r.si ?? [];
    if (!tableau(si)) throw new Invalide(`${quoi} : « si » doit être un objet.`);
    inconnues = Object.keys(si).filter(k => !['gravites', 'origines', 'points_de'].includes(k));
    if (inconnues.length) throw new Invalide(`${quoi} : filtre « ${inconnues.join(' », « ')} » inconnu. Filtres : gravites, origines, points_de.`);
    const filtre = {};
    for (const [cleF, attr] of [['gravites', 'gravite'], ['origines', 'origine']]) {
      if (!pose(si[cleF])) continue;
      const vals = [...new Set(valeurs(enTableau(si[cleF])).map(chaine))];
      const connues = ATTR[attr].valeurs;
      if (!vals.length || vals.some(v => !connues.includes(v))) throw new Invalide(`${quoi} : « si.${cleF} » — valeurs possibles : ${connues.join(', ')}.`);
      filtre[cleF] = vals;
    }
    if (pose(si.points_de)) {
      const pd = chaine(si.points_de);
      const i2 = pd.indexOf('.'), pj = i2 < 0 ? pd : pd.slice(0, i2), pc = i2 < 0 ? '' : pd.slice(i2 + 1);
      const lc = jeux[pj]?.champs?.[pc] ?? null;
      if (!lc || (lc.type ?? '') !== 'lien' || (lc.vers ?? '') !== 'points_connect') throw new Invalide(`${quoi} : « si.points_de » doit désigner un champ « lien » vers points_connect, sous la forme « jeu.champ » (reçu : « ${pd} »).`);
      filtre.points_de = { jeu: pj, champ: pc };
    }
    out.push({ jeu, champs: propre, si: taille(filtre) ? filtre : [], historique_jours: Math.max(0, Math.min(entier(r.historique_jours ?? 30), 90)) });
  });
  return out;
}

function capacitesBase(d) {
  const parLien = [];
  for (const jeu of valeurs(d.donnees ?? [])) for (const c of valeurs((tableau(jeu) ? jeu.champs : null) ?? [])) {
    if ((c.type ?? '') === 'lien') parLien.push('donnees.lire:' + c.vers);
    if ((c.type ?? '') === 'mesure' && !vide(c.vers)) parLien.push('donnees.lire:' + c.vers);
    if (!vide(c.suggestions_source)) {
      const t = K.SOURCES_SUGGESTION[c.suggestions_source].table;
      const cap = t === null ? 'donnees.lire:noms' : { Biens: 'donnees.lire:biens', Equipements: 'donnees.lire:equipements', Interventions: 'donnees.lire:interventions' }[t];
      if (cap) parLien.push(cap);
    }
  }
  const base = [];
  if (!vide(d.pages)) base.push('ui.page');
  if (!vide(d.donnees)) base.push('donnees.table_privee');
  if (!vide(d.fichiers)) { base.push('fichiers.dossier'); if (valeurs(d.fichiers).some(f => tableau(f) && !vide(f.import))) base.push('fichiers.import'); }
  if (!vide(d.interface)) base.push('ui.retouche');
  if (!vide(d.alarmes)) base.push('connect.alarmes');
  if (!vide(d.apis)) base.push('api.organisation');
  return [...new Set([...base, ...parLien])];
}
/** Capacités qu'une déclaration validée exige, déduites de ce qu'elle déclare. */
export function capacitesRequises(d) { const b = capacitesBase(d); return !vide(d.ancrages) ? [...new Set([...b, 'ui.ancrage'])] : b; }

export function resume(d) {
  const libelleType = (t) => (K.TYPES[t] && K.TYPES[t].libelle) ?? (t === 'formule' ? 'Champ calculé' : t);
  const jeux = paires(d.donnees ?? []).map(([nom, jeu]) => ({ nom, libelle: jeu.libelle_pluriel ?? jeu.libelle ?? nom, champs: taille(jeu.champs),
    detail: valeurs(jeu.champs).map(c => `${c.libelle ?? ''} (${libelleType(chaine(c.type ?? ''))})`).join(', ') }));
  const pages = valeurs(d.pages ?? []).map(p => { const act = tableau(p.vue) && tableau(p.vue.actions) ? valeurs(p.vue.actions) : []; const titre = chaine(p.titre ?? ''); return act.length ? `${titre} — ${act.join(', ')}` : titre; });
  return { jeux, pages };
}

/** Valide une déclaration « declaratif/1 » et la rend normalisée ; lève Invalide sinon. */
export function valider(source) {
  const d = { ...source };
  if ((d.format ?? '') !== K.FORMAT) throw new Invalide(`Champ « format » attendu : « ${K.FORMAT} ».`);
  for (const r of ['webhooks', 'webhook', 'integrations', 'domaines_reseau'])
    if (!vide(d[r])) throw new Invalide(`Un module déclaratif ne peut pas déclarer « ${r} » : la sortie réseau est réservée aux modules à code. Un module de données pouvant contacter un serveur extérieur serait un moyen d'exfiltration, et devrait alors être relu comme du code. Voir Documentations/EXTENSIONS.md, capacité « reseau.sortant ».`);
  for (const i of ['serveur', 'client', 'hooks'])
    if (!vide(d[i])) throw new Invalide(`Un module déclaratif ne peut pas déclarer « ${i} » : il ne contient aucun code. Retirez ce champ, ou publiez un module classique.`);
  // API de l'organisation présentées par le module (pages « api »).
  d.apis = validerApis(d.apis ?? []);
  const jeux = d.donnees ?? [];
  const sansJeu = !tableau(jeux) || !taille(jeux);
  const estHabillage = !vide(d.vocabulaire) || !vide(d.variables) || !vide(d.langues);
  const sansApi = Array.isArray(d.apis) && !d.apis.length;
  if (sansJeu && !estHabillage && sansApi) throw new Invalide("Un module doit décrire au moins un jeu de données (« donnees »), ou habiller l'application (« interface »), traduire des libellés (« langues ») ou présenter des API de l'organisation (« apis »).");
  if (sansJeu) {
    const pages = [];
    let avecApparence = false;
    for (const pg of valeurs(enTableau(d.pages ?? []))) {
      const t = tableau(pg) && tableau(pg.vue) ? (pg.vue.type ?? '') : '';
      if (t !== 'apparence' && !(t === 'api' && !sansApi)) throw new Invalide('Un module sans jeu de données ne peut déclarer que des pages de type « apparence » ou « api ».');
      if (t === 'apparence') avecApparence = true;
      if (pages.length >= K.MAX_PAGES) throw new Invalide(`Trop de pages (maximum ${K.MAX_PAGES}).`);
      pages.push(validerPage(pg, {}, d.apis));
    }
    if (!sansApi && !pages.some(x => (x.vue.type ?? '') === 'api')) throw new Invalide('« apis » déclarées, mais aucune page de type « api » ne les utilise.');
    d.donnees = []; d.pages = []; d.ancrages = []; d.partage = []; d.calculs = [];
    d.vocabulaire = habillage(validerVocabulaire, d.vocabulaire ?? []);
    d.variables = habillage(validerVariables, d.variables ?? []);
    d.langues = habillage(validerLangues, d.langues ?? []);
    d.reglages = validerReglages(d.reglages ?? []);
    d.fichiers = validerFichiers(d.fichiers ?? []);
    d.interface = validerInterface(d.interface ?? []);
    d.declaratif = true;
    d.pages = pages;
    if (avecApparence) d._page_apparence = true;
    return d;
  }
  if (taille(jeux) > K.MAX_JEUX) throw new Invalide(`Trop de jeux de données (maximum ${K.MAX_JEUX}).`);
  const valides = {};
  for (const [nom, jeu] of paires(jeux)) valides[nomTechnique(String(nom), 'jeu de données')] = validerJeu(String(nom), jeu);
  d.donnees = valides;
  d.vocabulaire = habillage(validerVocabulaire, d.vocabulaire ?? []);
  d.variables = habillage(validerVariables, d.variables ?? []);
  d.reglages = validerReglages(d.reglages ?? []);
  d.fichiers = validerFichiers(d.fichiers ?? []);
  d.interface = validerInterface(d.interface ?? []);
  d.langues = habillage(validerLangues, d.langues ?? []);
  d.partage = validerPartages(d.partage ?? [], d.donnees);
  d.calculs = validerCalculs(d.calculs ?? []);
  d.alarmes = validerAlarmes(d.alarmes ?? [], d.donnees);
  if (!vide(d.logo)) {
    const logo = chaine(d.logo);
    if (!/^assets\/[a-zA-Z0-9_-]{1,60}\.(png|jpg|jpeg|webp)$/.test(logo)) throw new Invalide("Champ « logo » : chemin attendu sous assets/, par exemple « assets/logo.png ». Formats : png, jpg, webp. Le SVG n'est pas accepté : il peut contenir du script.");
    d.logo = logo;
  }
  d.ancrages = validerAncrages(d.ancrages ?? [], d.donnees);
  const pages = d.pages ?? [];
  if (!tableau(pages) || !taille(pages)) throw new Invalide('Aucune page déclarée (« pages »).');
  if (taille(pages) > K.MAX_PAGES) throw new Invalide(`Trop de pages (maximum ${K.MAX_PAGES}).`);
  d.pages = valeurs(pages).map(p => validerPage(p, d.donnees, d.apis));
  return d;
}

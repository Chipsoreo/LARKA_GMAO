// Porte api/extensions/Manifeste.php, Capacites.php, Ancrages.php et la partie
// « examen » de Registre.php : d'un extension.json brut au manifeste validé, à
// son empreinte, et au rapport montré avant installation.
import { CONSTANTES as K, LIVRES } from '../constantes.js';
import { prefixeExtension } from '../politique.js';
import { Invalide } from './expression-compilation.js';
import { resoudreReferences, contientReference } from './references.js';
import { valider as validerSchema, capacitesRequises } from './schema.js';
import { tableau, taille, chaine, vide, pose, longueur, valeurs, motif, majuscule } from './php.js';

const a = (o, cle) => Object.prototype.hasOwnProperty.call(o, cle);
const ROLES_OPTIONNELS = ['Visionneur', 'Demandeur'];
const ACTIONS = ['dp_lister', 'dp_statistiques', 'dp_api', 'dp_enregistrer', 'dp_supprimer', 'dp_exporter', 'dp_ancrage', 'dp_cibles', 'dp_reglages', 'dp_definir_reglages', 'dp_suggestions', 'dp_ajouter_valeur', 'dp_importer'];
/** version_compare($a, $b) pour des versions numériques « 1.2.3 ». */
export function comparerVersions(x, y) {
  const p = (v) => String(v).split(/[.\-+_]/).map(s => (/^\d+$/.test(s) ? parseInt(s, 10) : -1));
  const u = p(x), v = p(y);
  for (let i = 0; i < Math.max(u.length, v.length); i++) { const d = (u[i] ?? 0) - (v[i] ?? 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
function levenshtein(s, t) {
  const d = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) { let avant = d[0]; d[0] = i; for (let j = 1; j <= t.length; j++) { const x = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, avant + (s[i - 1] === t[j - 1] ? 0 : 1)); avant = x; } }
  return d[t.length];
}

// ── Capacités (Capacites.php) ───────────────────────────────────────────────
let _catalogue = null;
export function catalogueCapacites() {
  if (_catalogue) return _catalogue;
  const cat = { ...K.CAP_AUTRES };
  for (const [cle, d] of Object.entries(K.CAP_DOMAINES)) {
    const depuis = d.depuis ?? '1.0';
    cat['donnees.lire:' + cle] = { depuis, libelle: 'Lire : ' + d.libelle,
      detail: d.nominatif ? 'Contient des données personnelles (noms, contacts, affectations). Sortie RGPD à documenter.' : (d.detail ?? 'Consultation seule, aucune modification possible avec cette capacité.'),
      risque: d.nominatif ? K.CAP_RISQUE_ELEVE : K.CAP_RISQUE_MOYEN };
    if (!vide(d.lecture_seule)) continue;
    cat['donnees.ecrire:' + cle] = { depuis, libelle: 'Créer et modifier : ' + d.libelle,
      detail: "L'extension peut ajouter et modifier ces enregistrements. La suppression reste refusée : elle n'est jamais accordée à une extension.", risque: K.CAP_RISQUE_ELEVE };
  }
  return (_catalogue = cat);
}
function catalogueSelonFormat(declaratif) {
  const cat = catalogueCapacites();
  if (!declaratif) return cat;
  return { ...cat, 'ui.ancrage': { depuis: '1.1', libelle: 'Afficher des encarts dans les pages existantes',
    detail: "Le module demande une primitive (tuile, repères, liste liée) que LARKA dessine elle-même, aux emplacements prévus. Aucun code du module ne s'exécute dans la page.", risque: K.CAP_RISQUE_MOYEN } };
}
export function risqueGlobal(capacites, declaratif = false) {
  const cat = catalogueSelonFormat(declaratif), ordre = { [K.CAP_RISQUE_FAIBLE]: 0, [K.CAP_RISQUE_MOYEN]: 1, [K.CAP_RISQUE_ELEVE]: 2, [K.CAP_RISQUE_CRITIQUE]: 3 };
  let max = K.CAP_RISQUE_FAIBLE;
  for (const c of capacites) { const r = (cat[c] && cat[c].risque) ?? K.CAP_RISQUE_CRITIQUE; if ((ordre[r] ?? 3) > ordre[max]) max = r; }
  return max;
}
export function capacitesPourAffichage(capacites, declaratif = false) {
  const ordre = { [K.CAP_RISQUE_CRITIQUE]: 0, [K.CAP_RISQUE_ELEVE]: 1, [K.CAP_RISQUE_MOYEN]: 2, [K.CAP_RISQUE_FAIBLE]: 3 };
  const cat = catalogueSelonFormat(declaratif);
  return capacites.map(c => { const m = cat[c] ?? null; return { capacite: c, libelle: (m && m.libelle) ?? c, detail: (m && m.detail) ?? 'Capacité inconnue de cette version de Larka — sera refusée.', risque: m ? m.risque : K.CAP_RISQUE_CRITIQUE, connue: m !== null }; })
    .sort((x, y) => (ordre[x.risque] ?? 0) - (ordre[y.risque] ?? 0));
}

function messageInconnu(genre, valeur, connus, feminin = false) {
  let msg = `${majuscule(genre)}${feminin ? ' inconnue' : ' inconnu'} : « ${valeur} ». `;
  let meilleur = connus.find(k => valeur !== '' && k !== valeur && (k.startsWith(valeur) || valeur.startsWith(k))) ?? null;
  if (meilleur === null) {
    let distance = Infinity;
    for (const k of connus) { const d = levenshtein(valeur, k); if (d < distance) { distance = d; meilleur = k; } }
    if (distance === 0 || distance > Math.max(3, Math.trunc(longueur(valeur) / 4))) meilleur = null;
  }
  msg += meilleur !== null ? `Vouliez-vous dire « ${meilleur} » ? ` : `Ce serveur fournit l'API d'extensions ${K.CAP_VERSION_API} : si l'extension a été écrite pour une version plus récente, déclarez « api_min » dans son manifeste et mettez Larka à jour. `;
  return msg + 'Liste exacte : ?action=ext_catalogue';
}

/**
 * Valide un manifeste. `brut` : contenu de extension.json (objet) ; `lecteur(chemin)` : texte d'un
 * autre fichier du paquet (pour les « $ref ») ; `nomAttendu` : identifiant attendu (dossier ou paquet).
 */
export function validerManifeste(brut, lecteur, nomAttendu) {
  if (!tableau(brut)) throw new Invalide('Manifeste JSON invalide : Syntax error');
  let m = contientReference(brut) ? resoudreReferences(brut, lecteur) : brut;
  const req = (k) => { if (typeof m[k] === 'string' && m[k] !== '') return m[k]; throw new Invalide(`Champ obligatoire manquant ou vide : « ${k} ».`); };
  const id = req('identifiant');
  if (!motif(K.MAN_RE_IDENTIFIANT).test(id)) throw new Invalide(`Identifiant « ${id} » invalide. Format attendu : vendeur.nom (minuscules, chiffres et tirets, ex. « acme.suivi-garanties »).`);
  if (nomAttendu !== id) throw new Invalide(`L'emplacement « ${nomAttendu} » ne correspond pas à l'identifiant déclaré « ${id} ».`);
  const version = req('version'), RE_VERSION = motif(K.MAN_RE_VERSION);
  if (!RE_VERSION.test(version)) throw new Invalide(`Version « ${version} » invalide (attendu : 1.2.3).`);
  req('nom'); req('auteur'); req('description');
  for (const [k, max] of [['nom', 80], ['auteur', 120], ['description', 500]]) if (longueur(m[k]) > max) throw new Invalide(`Champ « ${k} » trop long (max ${max} caractères).`);
  const min = m.larka_min ?? '1.0.0';
  if (typeof min !== 'string' || !RE_VERSION.test(min)) throw new Invalide('Champ « larka_min » invalide.');
  if (comparerVersions(LIVRES.larka, min) < 0) throw new Invalide(`Cette extension exige Larka ${min} ou supérieur (version installée : ${LIVRES.larka}).`);
  if ((m.format ?? '') !== K.FORMAT) throw new Invalide(`Seuls les modules déclaratifs sont acceptés. Ajoutez "format": "${K.FORMAT}" et décrivez vos données et vos écrans en JSON : Larka n'exécute plus de code fourni par un module. Voir Documentations/MODULES-DECLARATIFS.md.`);
  m = validerSchema(m);
  m.declaratif = true;
  m.capacites = capacitesRequises(m);
  m.actions = [...ACTIONS]; m.hooks = []; m.client = [];
  if (!vide(m.pages)) {
    const resume = (p) => ({ cle: p.cle, titre: p.titre, icone: p.icone, roles: p.roles });
    m.page = resume(m.pages[0]); m.pages_menu = m.pages.map(resume);
  }
  const apiMin = m.api_min ?? null;
  if (apiMin !== null) {
    if (typeof apiMin !== 'string' || !/^\d{1,3}\.\d{1,3}$/.test(apiMin)) throw new Invalide('Champ « api_min » invalide (attendu : 1.1).');
    if (comparerVersions(apiMin, K.CAP_VERSION_API) > 0) throw new Invalide(`Cette extension exige l'API d'extensions ${apiMin}, or ce serveur fournit la version ${K.CAP_VERSION_API}. Mettez Larka à jour, ou installez une version de l'extension prévue pour votre installation.`);
  }
  const caps = m.capacites;
  for (const c of caps) if (!a(catalogueCapacites(), c)) throw new Invalide(messageInconnu('capacité', c, Object.keys(catalogueCapacites()), true));
  m.domaines_reseau = [];
  if (pose(m.page)) {
    const p = m.page;
    if (!caps.includes('ui.page')) throw new Invalide('Une page est déclarée sans la capacité « ui.page ».');
    p.icone = typeof p.icone === 'string' ? p.icone.toLowerCase().replace(/[^a-z0-9-]/g, '') : 'puzzle';
  }
  const anc = m.ancrages ?? [];
  for (const x of valeurs(anc)) if (!tableau(x) || !a(K.ANC_CATALOGUE, chaine(x.emplacement ?? ''))) throw new Invalide(messageInconnu("emplacement d'ancrage", tableau(x) ? chaine(x.emplacement ?? '?') : '?', Object.keys(K.ANC_CATALOGUE)));
  m.ancrages = valeurs(anc);
  if (m.ancrages.length && !caps.includes('ui.ancrage')) throw new Invalide('Des ancrages sont déclarés sans la capacité « ui.ancrage ».');
  m.hooks = [];
  return m;
}

/** SHA-256 en hexadécimal. */
async function sha256(octets) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', octets))].map(o => o.toString(16).padStart(2, '0')).join(''); }
/** json_encode() de PHP pour une chaîne (barres obliques et caractères non ASCII échappés). */
const jsonPhp = (s) => JSON.stringify(s).replace(/\//g, '\\/').replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
/** Empreinte d'un module : condensé des condensés de ses fichiers ({ chemin: Uint8Array }). */
export async function empreinte(fichiers) {
  const chemins = Object.keys(fichiers).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const morceaux = [];
  for (const c of chemins) morceaux.push(`${jsonPhp(c)}:"${await sha256(fichiers[c])}"`);
  return sha256(new TextEncoder().encode(chemins.length ? `{${morceaux.join(',')}}` : '[]'));
}

/** Schema::resume (partie « alarmes ») : ce que Larka écrira de lui-même, jeu par jeu. */
function resumeAlarmes(d) {
  return valeurs(d.alarmes ?? []).map(r => {
    const jeu = d.donnees?.[r.jeu]?.libelle_pluriel ?? r.jeu;
    const si = [];
    if (!vide(r.si?.gravites)) si.push('gravité ' + r.si.gravites.join(' ou '));
    if (!vide(r.si?.origines)) si.push('origine ' + r.si.origines.join(' ou '));
    if (!vide(r.si?.points_de)) si.push(`points suivis par « ${r.si.points_de.jeu}.${r.si.points_de.champ} »`);
    return `Alarmes techniques → ${jeu}${si.length ? ' (' + si.join(', ') + ')' : ''} : ${valeurs(r.champs).map(a => '@' + a).join(', ')}`;
  });
}

function resumerDeclaration(d) {
  const jeux = Object.entries(tableau(d.donnees) && !Array.isArray(d.donnees) ? d.donnees : {}).map(([nom, jeu]) => ({ nom, libelle: jeu.libelle ?? nom, champs: taille(jeu.champs),
    calcules: valeurs(jeu.champs).filter(c => ['formule', 'mesure'].includes(c.type ?? '')).length, table: prefixeExtension(chaine(d.identifiant ?? '')) + nom }));
  const ancrages = valeurs(d.ancrages ?? []).filter(tableau).map(x => ({ type: x.type ?? '', emplacement: x.emplacement ?? '', libelle: x.libelle ?? '' }));
  const partages = valeurs(d.partage ?? []).map(p => ({ nom: p.nom, champs: p.champs }));
  const calculs = Object.entries(tableau(d.calculs) && !Array.isArray(d.calculs) ? d.calculs : {}).map(([n, c]) => ({ nom: n, type: c.type, de: c.de }));
  const actions = [];
  for (const j of jeux) { const s = j.calcules > 1 ? 's' : ''; actions.push(`Créera une table « ${j.table} » pour y tenir ${String(j.libelle).toLowerCase()}${j.calcules ? ` (${j.calcules} valeur${s} calculée${s} à l'affichage)` : ''}.`); }
  for (const pg of valeurs(d.pages ?? [])) {
    actions.push(`Ajoutera l'onglet « ${pg.titre} » au menu, visible par : ${pg.roles.join(', ')}.`);
    const v = pg.vue ?? {}, act = v.actions ?? [], verbes = [];
    if (act.includes('creer')) verbes.push('saisir');
    if (act.includes('modifier')) verbes.push('modifier');
    if (act.includes('supprimer')) verbes.push('supprimer');
    if (act.includes('exporter')) verbes.push('exporter en CSV');
    if (verbes.length) actions.push(`Depuis cet onglet, les utilisateurs pourront ${verbes.join(', ')} ces enregistrements.`);
    if (!vide(v.recherche)) actions.push(`La recherche portera sur : ${v.recherche.join(', ')}.`);
  }
  const ecrans = { 'dashboard.tuiles': 'sur le tableau de bord', 'connect.supervision': 'en tête de la supervision des bâtiments', 'connect.point': "sous la courbe d'un point de Larka Connect" };
  for (const x of ancrages) actions.push(x.type === 'compteur' || x.type === 'jauge' ? `Affichera une tuile « ${x.libelle} » ${ecrans[x.emplacement] ?? 'sur le tableau de bord'}.`
    : x.type === 'marqueurs' ? "Posera des repères sur les plans, et permettra d'en ajouter depuis la barre d'outils."
      : x.type === 'liste_liee' ? (x.emplacement === 'connect.point' ? `Affichera « ${x.libelle} » ${ecrans['connect.point']}.` : `Affichera « ${x.libelle} » dans la fiche concernée.`) : `S'insérera dans ${x.emplacement}.`);
  for (const pa of partages) actions.push(`Publiera « ${pa.nom} » aux autres modules : ${pa.champs.join(', ')}. Aucune autre donnée ne sortira.`);
  for (const ca of calculs) actions.push(`Lira une valeur agrégée (${ca.type}) chez le module « ${String(ca.de).split('/')[0]} ». Elle restera vide tant que ce module n'est pas installé.`);
  // Connectivité des bâtiments, alarmes reçues, API de l'organisation (Registre::resumerDeclaration).
  const lus = []; let mesures = 0;
  for (const jeu of valeurs(d.donnees ?? [])) for (const c of valeurs(jeu.champs ?? [])) {
    if ((c.type ?? '') === 'lien' && !lus.includes(c.vers)) lus.push(c.vers);
    if ((c.type ?? '') === 'mesure') mesures++;
  }
  if (mesures) actions.push(`Lira en direct ${mesures} mesure${mesures > 1 ? 's' : ''} sur les points, équipements ou bâtiments raccordés à Larka Connect (dernière valeur, état, statistiques).`);
  for (const phrase of resumeAlarmes(d)) actions.push(`Recevra les alarmes techniques : Larka inscrira lui-même chaque alarme, puis sa fin. ${phrase}.`);
  for (const x of valeurs(d.apis ?? [])) actions.push(`Appellera l'API « ${x.nom} » enregistrée dans Configuration → API de l'organisation, avec son adresse et ses identifiants (que le module ne voit pas), une fois qu'un compte qui a l'onglet API l'y aura autorisé. N'y enverra que ce que l'utilisateur saisit ; les réponses sont affichées, pas enregistrées.`
    + (pose(x.catalogue) ? ` (Ou l'API ajoutée depuis l'entrée « ${x.catalogue} » du catalogue vérifié, quel que soit son nom.)` : ''));
  const garanties = [
    !lus.length ? 'Ne lira ni ne modifiera aucune donnée existante de Larka.' : `Ne modifiera aucune donnée existante de Larka ; il lit seulement celles que désignent ses liens (${lus.join(', ')}).`,
    vide(d.apis) ? 'Ne contactera aucun serveur extérieur.' : "Ne contactera aucun autre serveur que les API de l'organisation citées, à leur adresse enregistrée ; n'y enverra aucune donnée de Larka.",
    "N'exécute aucun code : tout ce qui précède est dessiné par Larka.",
  ];
  if (lus.includes('points_connect') || lus.includes('connexions_connect') || mesures) garanties.push("N'écrira jamais vers un équipement : aucune consigne, aucune commande, aucun acquittement d'alarme.");
  return { actions, garanties,
    jeux, pages: valeurs(d.pages ?? []).map(p => ({ titre: p.titre, roles: p.roles })),
    roles_optionnels: (((d.pages ?? [])[0] || {}).roles ?? []).filter(r => ROLES_OPTIONNELS.includes(r)), ancrages, partage: partages, calculs };
}

/** Rapport d'examen d'un manifeste validé (hors état local : déjà installé, capacités déjà accordées). */
export function examiner(m, empreinteModule) {
  const libelleAncrage = (nom) => (K.ANC_CATALOGUE[nom] && K.ANC_CATALOGUE[nom].libelle) ?? nom;
  return {
    identifiant: m.identifiant, nom: m.nom, version: m.version, auteur: m.auteur, description: m.description, logo: m.logo ?? null, empreinte: empreinteModule,
    deja_accordees: [], deja_installee: false,
    capacites: capacitesPourAffichage(m.capacites, true), risque: risqueGlobal(m.capacites, true), domaines_reseau: m.domaines_reseau ?? [], hooks: [],
    ancrages: m.ancrages.map(x => ({ nom: chaine(x.emplacement ?? ''), libelle: `${libelleAncrage(chaine(x.emplacement ?? ''))} — ${x.type} « ${x.libelle ?? ''} », dessiné par Larka`,
      page: (K.ANC_CATALOGUE[chaine(x.emplacement ?? '')] || {}).page ?? '', declaratif: true })),
    declaratif: true, format: 'declaratif', resume_declaration: resumerDeclaration(m),
    analyse: { verdict: 'note', bloquants: [], avertissements: [], fichiers: 0, lignes: 0, remarques: ['Pack de données : aucun code à analyser.'] },
    bloquants_mode: [], installable: true,
    avertissement: "Ce module est un module de données : il décrit ce qu'il ajoute, et c'est Larka qui l'affiche. Aucun code fourni par son auteur ne sera exécuté. Vérifiez ci-dessous ce qu'il va créer.",
  };
}

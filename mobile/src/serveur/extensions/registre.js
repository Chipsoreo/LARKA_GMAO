// Porte api/extensions/Registre.php : quels modules sont installés, actifs, pour
// quels rôles, et l'aiguillage de leurs actions vers le moteur déclaratif.
//
// Comme sur le serveur, un module installé est un dossier de fichiers
// (data/extensions/code/<id>/), validé à chaque démarrage par validation/ —
// réécriture JavaScript de la validation PHP, vérifiée identique
// (essais/valider-modules.mjs). Un paquet téléversé et un paquet livré avec
// Larka suivent le même chemin. Une sauvegarde passe donc telle quelle de l'app
// au serveur et inversement, modules tiers compris.
import { LIVRES } from './constantes.js';
import { Politique, prefixeExtension, espacesEnConflit } from './politique.js';
import { Config } from './config.js';
import { Moteur } from './moteur.js';
import './moteur-saisie.js';
import './moteur-reglages.js';
import './moteur-stats.js';
import { ErreurUtilisateur, RefusSecurite } from './securite.js';
import { validerManifeste, empreinte as calculerEmpreinte, examiner as examinerManifeste, risqueGlobal } from './validation/manifeste.js';
import { capacitesRequises } from './validation/schema.js';
import { ouvrirPaquet } from './validation/paquet.js';

const ROLES_OPTIONNELS = ['Visionneur', 'Demandeur'];
const ACTIONS_ADMINISTRATION = ['dp_definir_reglages'];
const ID = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const ETAT = 'data/extensions/etat.json';
const CODE = 'data/extensions/code/';
const z = (n) => String(n).padStart(2, '0');
const objet = (v) => v !== null && typeof v === 'object';
const vrai = (v) => !(v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (objet(v) && !Object.keys(v).length));
/** date('c') */
export function dateIso(d = new Date()) { const o = -d.getTimezoneOffset(), a = Math.abs(o); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}${o >= 0 ? '+' : '-'}${z(Math.floor(a / 60))}:${z(a % 60)}`; }
const inter = (a, b) => a.filter(x => b.includes(x));

export class Registre {
  constructor(db, fichiers) {
    this.db = db; this.f = fichiers;
    this.politique = new Politique(db);
    this.config = new Config(fichiers, LIVRES.config);
    this.utilisateur = {};
    this._etat = null;
    this.attente = new Map();            // jeton → identifiant (paquet examiné, en attente d'installation)
  }
  definirUtilisateur(u) { this.utilisateur = u || {}; }
  actif() { return true; }
  apiExtensions() { return LIVRES.api_extensions; }
  livre(id) { return Object.prototype.hasOwnProperty.call(LIVRES.modules, id) ? LIVRES.modules[id] : null; }
  /** Octets d'un paquet livré avec Larka. */
  octetsLivre(id) { const bin = atob(LIVRES.modules[id].octets); return Uint8Array.from(bin, c => c.charCodeAt(0)); }
  configDeposee(id) { const j = LIVRES.deposee[id]; return objet(j) && !Array.isArray(j) ? j : {}; }

  lireJson(chemin) { const o = this.f.lire(chemin); if (!o) return null; try { return JSON.parse(new TextDecoder().decode(o)); } catch (_) { return null; } }
  ecrireJson(chemin, valeur) { this.f.ecrire(chemin, new TextEncoder().encode(JSON.stringify(valeur, null, 4))); }
  etat() { if (this._etat === null) { const j = this.lireJson(ETAT); this._etat = objet(j) && !Array.isArray(j) ? j : {}; } return this._etat; }
  ecrireEtat(e) { this._etat = e; this.ecrireJson(ETAT, Object.keys(e).length ? e : []); }
  majEtat(id, modifs) { const e = this.etat(); e[id] = { ...(e[id] || {}), ...modifs }; this.ecrireEtat(e); }

  /** Modules dont le dossier est présent, installés ou non. */
  presents() { return [...new Set(this.f.lister(CODE).map(c => c.slice(CODE.length).split('/')[0]))].filter(id => ID.test(id) && this.present(id)).sort(); }
  present(id) { return this.f.existe(CODE + id + '/extension.json'); }
  fichiersDe(id) { const out = {}; for (const c of this.f.lister(CODE + id + '/')) out[c.slice(CODE.length + id.length + 1)] = this.f.lire(c); return out; }

  /**
   * Valide les dossiers de modules présents (au premier appel, puis après chaque dépôt).
   * Le résultat — manifeste validé ou erreur — est gardé en mémoire.
   */
  async pret() {
    if (this._valides && !this._aRevalider) return;
    // L'app 2.1.1 de novembre 2026 (première version JavaScript) déposait un simple marqueur au lieu
    // des fichiers du module : on le remplace par le paquet livré, et on rétablit ce qu'elle avait
    // pu suspendre à tort.
    for (const id of this.presents()) {
      const o = this.f.lire(CODE + id + '/extension.json');
      let j = null; try { j = JSON.parse(new TextDecoder().decode(o)); } catch (_) { /* illisible : la validation le dira */ }
      if (!j || !j._app || !this.livre(id)) continue;
      const p = await ouvrirPaquet(this.octetsLivre(id));
      this.deposer(id, p.fichiers);
      const e = this.etat()[id];
      if (e) this.majEtat(id, { empreinte: p.empreinte, ...(String(e.suspendue ?? '').startsWith('Le code a été modifié') ? { active: true, suspendue: null } : {}) });
    }
    const valides = new Map();
    for (const id of this.presents()) {
      const fichiers = this.fichiersDe(id);
      try {
        let brut;
        try { brut = JSON.parse(new TextDecoder().decode(fichiers['extension.json'])); } catch (_) { throw new Error('Manifeste JSON invalide : Syntax error'); }
        const m = validerManifeste(brut, (c) => (fichiers[c] ? new TextDecoder().decode(fichiers[c]) : null), id);
        valides.set(id, { manifeste: m, empreinte: await calculerEmpreinte(fichiers) });
      } catch (e) { valides.set(id, { erreur: e.message }); }
    }
    this._valides = valides; this._aRevalider = false;
  }
  /** Dépose les fichiers d'un paquet vérifié à la place du dossier précédent. */
  deposer(id, fichiers) {
    for (const c of this.f.lister(CODE + id + '/')) this.f.supprimer(c);
    for (const [c, o] of Object.entries(fichiers)) this.f.ecrire(CODE + id + '/' + c, o);
    this._aRevalider = true;
  }
  manifeste(id) {
    if (!ID.test(id)) throw new Error("Identifiant d'extension invalide.");
    const v = this._valides && this._valides.get(id);
    if (!v) throw new Error(`Extension « ${id} » introuvable.`);
    if (v.erreur) throw new Error(v.erreur);
    const m = v.manifeste;
    return { id, donnees: m, declaration: m, empreinte: v.empreinte, requises: capacitesRequises(m), risque: risqueGlobal(m.capacites), capacites: m.capacites || [],
      page: m.page ?? null, actions: m.actions ?? [], hooks: m.hooks ?? [], ancrages: m.ancrages ?? [], nom: m.nom, version: m.version };
  }

  rolesAccordes(id, man) {
    const declares = (man.page && man.page.roles) ?? ['Gestionnaire'];
    const e = this.etat()[id] || {};
    if (!Array.isArray(e.roles_accordes)) return declares;
    const accordes = inter(inter(e.roles_accordes.map(String), ROLES_OPTIONNELS), declares);
    return [...new Set([...inter(declares, ['Gestionnaire', 'Admin']), ...accordes])];
  }

  inventaire() {
    const etat = this.etat();
    return this.presents().map(id => {
      const ligne = { identifiant: id, installee: id in etat };
      let man;
      try { man = this.manifeste(id); }
      catch (ex) { return { ...ligne, valide: false, erreur: ex.message, active: false, nom: id, risque: 'critique', incompatible: ex.message.includes("API d'extensions") }; }
      const e = etat[id] || {};
      return {
        ...ligne, nom: man.nom, version: man.version, auteur: man.donnees.auteur, description: man.donnees.description,
        capacites: man.capacites, risque: man.risque, page: man.page, hooks: man.hooks, actions: man.actions,
        active: vrai(e.active), suspendue: e.suspendue ?? null, echecs: parseInt(e.echecs ?? 0, 10) || 0, installe_le: e.installe_le ?? null,
        logo: man.donnees.logo ?? null, affectee_tenant: true, roles_effectifs: this.rolesAccordes(id, man),
        roles_optionnels: inter((man.page && man.page.roles) ?? [], ROLES_OPTIONNELS), valide: true, erreur: null,
        capacites_nouvelles: man.capacites.filter(c => !(e.capacites_accordees ?? []).includes(c)),
        code_modifie: e.empreinte !== undefined && e.empreinte !== null && e.empreinte !== man.empreinte,
      };
    });
  }
  /** Rapport d'examen d'un manifeste validé, complété de l'état local. */
  rapportDe(m, emp) {
    const e = this.etat()[m.identifiant];
    return { ...examinerManifeste(m, emp), deja_accordees: Object.values((e && e.capacites_accordees) ?? []), deja_installee: !!e };
  }
  examiner(id) { const man = this.manifeste(id); return this.rapportDe(man.donnees, man.empreinte); }
  paquetsDisponibles() {
    const installees = Object.keys(this.etat());
    return Object.values(LIVRES.modules).filter(m => !(this.sansApiOrganisation && m.api_organisation)).map(m => ({ fichier: m.paquet.fichier, chemin: 'extensions/modules/' + m.paquet.fichier, valide: true,
      identifiant: m.paquet.identifiant, nom: m.paquet.nom, version: m.paquet.version, auteur: m.paquet.auteur, deja_installe: installees.includes(m.paquet.identifiant) }));
  }
  paquet(fichier) { return Object.values(LIVRES.modules).find(m => m.paquet.fichier === fichier) ?? null; }

  /** Ouvre et examine un paquet (téléversé ou livré) ; le garde en attente d'installation sous un jeton. */
  async examinerPaquet(octets, jeton) {
    const p = await ouvrirPaquet(octets);
    this.attente.set(jeton, octets);
    const { _entrees, ...info } = p.info;
    return { jeton, paquet: info, rapport: this.rapportDe(p.manifeste, p.empreinte) };
  }
  /** Installe un paquet en attente (ExtPaquet::installer puis installer()). */
  async installerPaquet(jeton, capacites, parQui, roles) {
    const octets = this.attente.get(jeton);
    if (!octets) return null;
    const p = await ouvrirPaquet(octets);                     // revérifié
    const id = p.info.identifiant;
    // Pages « api » : les API de l'organisation sont réglées et appelées par le serveur
    // Larka ; dans l'app, le module n'aurait que des pages en erreur. On le dit avant.
    if (p.manifeste && p.manifeste.apis && Object.keys(p.manifeste.apis).length) {
      throw new ErreurUtilisateur(`« ${p.info.nom ?? id} » interroge des API de l'organisation (Configuration → API), que seul le serveur Larka appelle : il ne s'installe pas dans l'application. Installez-le sur le serveur.`);
    }
    const precedents = this.fichiersDe(id);
    this.deposer(id, p.fichiers);
    await this.pret();
    let rapport;
    try { rapport = this.installer(id, capacites, parQui, roles); }
    catch (e) {
      // Installation refusée (capacités…) : le paquet reste déposé, comme sur le serveur.
      throw e;
    }
    this.f.ecrire(`data/extensions/paquets/${id}-${p.info.version}.larka`, octets);
    this.attente.delete(jeton);
    void precedents;
    return { installee: true, extension: id, rapport };
  }

  moteur(man) { return new Moteur(man.id, man.declaration, man.requises, this, this.utilisateur); }

  installer(id, capacitesAcceptees, parQui, rolesChoisis = null) {
    const man = this.manifeste(id), rapport = this.examiner(id);
    const manquantes = man.capacites.filter(c => !capacitesAcceptees.includes(c));
    if (manquantes.length) throw new Error(`Capacités non acceptées : ${manquantes.join(', ')}. L'extension ne peut pas fonctionner sans elles.`);
    const enTrop = capacitesAcceptees.filter(c => !man.capacites.includes(c));
    if (enTrop.length) throw new Error(`Capacités acceptées qui ne figurent pas au manifeste : ${enTrop.join(', ')}.`);
    for (const installe of Object.keys(this.etat())) {
      if (!espacesEnConflit(id, installe)) continue;
      throw new Error(`Installation refusée : l'identifiant « ${id} » partage son espace de tables (${prefixeExtension(id)}) avec le module déjà installé « ${installe} ». Deux modules ne peuvent pas se répondre du même préfixe : choisissez un identifiant qui ne soit ni le début de l'autre, ni le même une fois les points et les tirets ramenés à « _ ».`);
    }
    const declares = (man.page && man.page.roles) ?? ['Gestionnaire'];
    const roles = rolesChoisis === null ? inter(declares, ROLES_OPTIONNELS) : inter(inter(rolesChoisis.map(String), ROLES_OPTIONNELS), declares);
    this.majEtat(id, { active: true, capacites_accordees: [...man.capacites], roles_accordes: roles, empreinte: man.empreinte, version: man.version,
      installe_le: dateIso(), installe_par: parQui, echecs: 0, suspendue: null });
    if (vrai(man.donnees.declaratif)) this.moteur(man).preparer();
    return rapport;
  }
  activer(id, actif, parQui) {
    if (!(id in this.etat())) throw new Error('Extension non installée : ' + id);
    this.majEtat(id, { active: actif, suspendue: null, echecs: 0, modifie_par: parQui, modifie_le: dateIso() });
  }
  desinstaller(id) { const e = this.etat(); delete e[id]; this.ecrireEtat(e); }
  suspendre(id, raison) { this.majEtat(id, { active: false, suspendue: raison, suspendue_le: dateIso() }); }
  relancer(id) {
    const e = this.etat();
    if (!(id in e)) throw new Error(`Module « ${id} » non installé.`);
    delete e[id].suspendue; e[id].echecs = 0; e[id].active = true;
    this.ecrireEtat(e);
  }
  definirRoles(id, roles) {
    const man = this.actives()[id];
    if (!man) throw new Error(`Module « ${id} » inconnu ou inactif.`);
    const declares = (man.page && man.page.roles) ?? ['Gestionnaire'];
    this.majEtat(id, { roles_accordes: inter(inter(roles.map(String), ROLES_OPTIONNELS), declares) });
    return this.rolesAccordes(id, man);
  }
  diagnostic(id) {
    const e = this.etat()[id];
    if (!e) return `Module « ${id} » non installé sur ce serveur.`;
    if (vrai(e.suspendue)) return 'Module suspendu : ' + e.suspendue;
    if (!vrai(e.active)) return "Module installé mais désactivé. Réactivez-le depuis l'écran Modules.";
    if (!this.present(id)) return 'Les fichiers du module sont introuvables. Réimportez le paquet.';
    return `Module « ${id} » indisponible pour une raison indéterminée.`;
  }

  /** Modules installés, actifs et intacts : identifiant → manifeste. */
  actives() {
    const out = {};
    for (const [id, e] of Object.entries(this.etat())) {
      if (!vrai(e.active)) continue;
      let man;
      try { man = this.manifeste(id); } catch (_) { this.suspendre(id, 'Dossier introuvable.'); continue; }
      if ((e.empreinte ?? '') !== man.empreinte) { this.suspendre(id, "Le code a été modifié après validation. Réexaminez l'extension avant de la réactiver."); continue; }
      const nouvelles = man.capacites.filter(c => !(e.capacites_accordees ?? []).includes(c));
      if (nouvelles.length) { this.suspendre(id, `Nouvelles permissions demandées (${nouvelles.join(', ')}) : validation requise.`); continue; }
      if (vrai(man.donnees.declaratif)) { try { this.config.initialiser(id, man.declaration); } catch (_) { /* configuration non inscriptible */ } }
      out[id] = man;
    }
    return out;
  }
  visiblePour(id) {
    const man = this.actives()[id];
    if (!man) return false;
    const role = String(this.utilisateur.Role ?? '');
    return ['Gestionnaire', 'Admin'].includes(role) || this.rolesAccordes(id, man).includes(role);
  }

  executerAction(id, action, charge) {
    const man = this.actives()[id];
    if (!man) throw new Error(this.diagnostic(id));
    if (!man.actions.includes(action)) throw new Error(`Action « ${action} » non déclarée par l'extension « ${id} ».`);
    const role = this.utilisateur.Role ?? '';
    if (role !== 'Gestionnaire' && role !== 'Admin' && !this.rolesAccordes(id, man).includes(role)) throw new Error('Permission insuffisante pour cette extension.');
    if (ACTIONS_ADMINISTRATION.includes(action) && !['Gestionnaire', 'Admin'].includes(role)) throw new Error("Le réglage d'un module revient à son gestionnaire.");
    if (!vrai(man.donnees.declaratif)) throw new Error('Format de module non pris en charge.');
    try {
      const m = this.moteur(man);
      const jeu = String(charge.jeu ?? Object.keys(man.declaration.donnees || {})[0]);
      switch (action) {
        case 'dp_lister': return m.lister(jeu, charge);
        case 'dp_statistiques': return m.statistiques(jeu, charge);
        case 'dp_api': return m.api(charge);
        case 'dp_importer': return m.importer(jeu, charge);
        case 'dp_enregistrer': return m.enregistrer(jeu, charge);
        case 'dp_supprimer': return m.supprimer(jeu, charge);
        case 'dp_exporter': return m.exporter(jeu, charge);
        case 'dp_ancrage': return m.ancrage(charge);
        case 'dp_reglages': return m.reglages();
        case 'dp_definir_reglages': return m.definirReglages(objet(charge.valeurs) ? charge.valeurs : {});
        case 'dp_cibles': return m.cibles(jeu, charge);
        case 'dp_suggestions': return m.suggestions(jeu, charge);
        case 'dp_ajouter_valeur': return m.ajouterValeurListe(jeu, charge);
        default: throw new Error('Action déclarative inconnue : ' + action);
      }
    } catch (e) {
      if (e instanceof ErreurUtilisateur || e instanceof RefusSecurite) throw e;
      this.comptabiliserEchec(id, e);
      throw new Error(`Le module « ${man.nom} » a échoué : ${e.message}`);
    }
  }
  comptabiliserEchec(id, e) {
    const n = (parseInt((this.etat()[id] || {}).echecs ?? 0, 10) || 0) + 1;
    this.majEtat(id, { echecs: n, dernier_echec: dateIso(), dernier_message: [...String(e.message)].slice(0, 300).join('') });
    if (n >= 3) this.suspendre(id, '3 échecs consécutifs. Dernier message : ' + [...String(e.message)].slice(0, 200).join(''));
  }

  /** Ce que l'interface reçoit : les modules que cet utilisateur peut voir. */
  descriptionClient() {
    const role = this.utilisateur.Role ?? '', gest = ['Gestionnaire', 'Admin'].includes(role);
    const out = [];
    for (const [id, man] of Object.entries(this.actives())) {
      const roles = this.rolesAccordes(id, man);
      if (!gest && !roles.includes(role)) continue;
      const decl = vrai(man.donnees.declaratif), d = man.declaration;
      out.push({
        identifiant: id, vocabulaire: decl ? (d.vocabulaire ?? []) : [], variables: decl ? (d.variables ?? []) : [], langues: decl ? (d.langues ?? []) : [],
        nom: man.nom, version: man.version, page: man.page,
        pages: (man.donnees.pages_menu ?? []).filter(pg => (pg.roles ?? []).includes(role) && (gest || inter(pg.roles ?? [], roles).includes(role))),
        scripts: [],
        logo: vrai(man.donnees.logo) ? `api/index.php?action=ext_image&extension=${encodeURIComponent(id)}&fichier=${encodeURIComponent(man.donnees.logo)}&v=${man.empreinte.slice(0, 12)}` : null,
        actions: man.actions, ancrages: man.ancrages, declaratif: decl, declaration: decl ? this.moteur(man).descriptionClient() : null,
      });
    }
    return out;
  }
  image(id, relatif) {
    if (!ID.test(id) || !/^assets\/[a-zA-Z0-9_-]{1,80}\.(png|jpg|jpeg|webp)$/.test(relatif)) return null;
    if (!this.present(id)) return null;
    return this.f.lire(CODE + id + '/' + relatif);
  }
}

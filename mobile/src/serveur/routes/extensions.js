// Porte api/routes/extensions.php : modules complémentaires.
// Non repris dans l'app : construction de paquet, journal de sécurité,
// fichiers de module (ext_fichiers*), politique de données.
import { ErreurApi, ReponseBrute, NON_TRAITE } from '../noyau.js';
import { Registre } from '../extensions/registre.js';
import { ErreurUtilisateur } from '../extensions/securite.js';

const ID = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const GEST = ['Admin', 'Gestionnaire'];
const objet = (v) => v !== null && typeof v === 'object';
const vrai = (v) => !(v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false || (objet(v) && !Object.keys(v).length));
const couper = (v, n) => [...String(v)].slice(0, n).join('');
const aleaHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map(o => o.toString(16).padStart(2, '0')).join('');

export default function (s) {
  const reg = new Registre(s.db, s.fichiers);
  // Dans l'app : les modules à pages « API de l'organisation » ne sont pas proposés (refusés à l'installation).
  reg.sansApiOrganisation = !!s.dansApp;
  s.extensions = reg;
  // Chaque action attend que les dossiers de modules aient été validés.
  const route = (nom, f) => s.route(nom, async (c) => { await reg.pret(); return f(c); });
  const gestionnaire = () => { const u = s.requireAuth(); s.requireRole(u, GEST); return u; };
  const tenter = (f) => { try { return f(); } catch (e) { if (e instanceof ErreurApi) throw e; throw new ErreurApi(e.message, 400); } };

  route('ext_manifeste', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    reg.definirUtilisateur(s.requireAuth());
    return { actif: true, isolation_client: 'iframe', extensions: reg.descriptionClient() };
  });
  route('ext_inventaire', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    gestionnaire();
    return { actif: true, api_extensions: reg.apiExtensions(), zip_disponible: true, securite: { ok: true, bloquants: [], avertissements: [] },
      extensions: reg.inventaire(), paquets_disponibles: reg.paquetsDisponibles() };
  });
  route('ext_examiner', (c) => { if (c.methode !== 'GET') return NON_TRAITE; gestionnaire(); return tenter(() => reg.examiner(String(c.q.extension ?? ''))); });

  route('ext_installer', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = gestionnaire();
    s.limiter('ext_install_' + (user.Login ?? '?'), 10, 600);
    const b = c.body();
    if (!vrai(b.confirmation)) throw new ErreurApi("Confirmation explicite requise : le champ « confirmation » doit être vrai. L'installation ajoute des écrans, des données ou un habillage à votre application.", 400);
    reg.definirUtilisateur(user);
    return tenter(() => ({ installee: true, rapport: reg.installer(String(b.extension ?? ''), Array.isArray(b.capacites) ? b.capacites : [], String(user.Login ?? '?'), Array.isArray(b.roles) ? b.roles : null) }));
  });
  route('ext_activer', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = gestionnaire(), b = c.body();
    return tenter(() => { reg.activer(String(b.extension ?? ''), vrai(b.actif), String(user.Login ?? '?')); return 'OK'; });
  });
  route('ext_desinstaller', (c) => { if (c.methode !== 'DELETE') return NON_TRAITE; gestionnaire(); reg.desinstaller(String(c.q.extension ?? '')); return 'OK'; });
  route('ext_relancer', (c) => { if (c.methode !== 'POST') return NON_TRAITE; gestionnaire(); return tenter(() => { reg.relancer(String(c.body().extension ?? '')); return 'OK'; }); });

  route('ext_reglages', (c) => {
    gestionnaire();
    const id = String(c.q.extension ?? '');
    if (!ID.test(id)) throw new ErreurApi('Identifiant invalide.', 400);
    const fichier = `data/extensions/${id}.reglages.json`;
    if (c.methode === 'GET') { const j = reg.lireJson(fichier); return vrai(j) ? j : []; }
    if (c.methode === 'PUT') {
      const texte = JSON.stringify(c.body(), null, 4);
      if (new TextEncoder().encode(texte).length > 256 * 1024) throw new ErreurApi('Réglages trop volumineux (max 256 Ko).', 413);
      s.fichiers.ecrire(fichier, new TextEncoder().encode(texte));
      return 'OK';
    }
    return NON_TRAITE;
  });
  route('ext_roles', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    gestionnaire();
    const b = c.body();
    if (!Array.isArray(b.roles)) throw new ErreurApi('Champ « roles » attendu : un tableau, éventuellement vide.', 400);
    return tenter(() => ({ roles: reg.definirRoles(String(b.extension ?? ''), b.roles) }));
  });

  route('ext_config_listes', (c) => {
    if (c.methode === 'GET') {
      gestionnaire();
      const out = [];
      for (const [id, man] of Object.entries(reg.actives())) {
        if (!vrai(man.donnees.declaratif)) continue;
        const listes = reg.config.listes(id, man.declaration);
        if (!Object.keys(listes).length) continue;
        out.push({ identifiant: id, module: man.declaration.nom ?? id, fichier: reg.config.chemin(id, 'listes.json'), listes });
      }
      return out;
    }
    if (c.methode === 'POST') {
      gestionnaire();
      const b = c.body(), id = String(b.identifiant ?? '');
      const man = reg.actives()[id];
      if (!man) throw new ErreurApi('Module inconnu ou inactif.', 404);
      const connues = Object.keys(reg.config.listesDeclarees(man.declaration));
      const recu = b.listes ?? {};
      if (!objet(recu)) throw new ErreurApi('Format attendu : un objet de listes.', 400);
      const propre = {};
      for (const [cat, def0] of Object.entries(recu)) {
        if (!connues.includes(cat)) continue;
        const def = objet(def0) ? def0 : {};
        let valeurs = [];
        const brutes = def.valeurs === undefined || def.valeurs === null ? [] : objet(def.valeurs) ? Object.values(def.valeurs) : [def.valeurs];
        for (const v0 of brutes) { const v = String(v0 === true ? '1' : v0 === false || v0 === null ? '' : v0).trim(); if (v === '' || [...v].length > 60) continue; if (!valeurs.includes(v)) valeurs.push(v); }
        if (valeurs.length > 200) valeurs = valeurs.slice(0, 200);
        propre[cat] = { libelle: couper(def.libelle ?? cat, 60), obligatoire: vrai(def.obligatoire), libre: vrai(def.libre), valeurs };
      }
      reg.config.ecrire(id, 'listes.json', Object.keys(propre).length ? propre : []);
      return { listes: Object.keys(propre).length ? propre : [] };
    }
    return NON_TRAITE;
  });
  route('ext_categories_listes', (c) => { if (c.methode !== 'GET') return NON_TRAITE; s.requireAuth(); return []; });

  // Paquets livrés avec Larka, ou téléversés : examen, puis installation sur jeton.
  const refus = async (f) => { try { return await f(); } catch (e) { if (e instanceof ErreurApi) throw e; throw new ErreurApi(e.message, 400); } };
  route('ext_importer_local', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    gestionnaire();
    const nom = String(c.body().fichier ?? '');
    if (!/^[A-Za-z0-9._-]{1,120}\.larka$/.test(nom) || nom.includes('..')) throw new ErreurApi('Nom de paquet invalide.', 400);
    // Comme ExtPaquet::dossiersSources : paquets livrés, puis ceux gardés à l'installation (data/extensions/paquets).
    const m = reg.paquet(nom);
    const octets = m ? reg.octetsLivre(m.paquet.identifiant) : reg.f.lire('data/extensions/paquets/' + nom);
    if (!octets) throw new ErreurApi('Paquet introuvable sur le disque.', 404);
    return refus(() => reg.examinerPaquet(octets, aleaHex(16)));
  });
  route('ext_televerser', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = gestionnaire();
    s.limiter('ext_upload_' + (user.Login ?? '?'), 20, 600);
    const f = c.formulaire().fichiers.paquet;
    if (!f) throw new ErreurApi('Aucun fichier reçu, ou téléversement interrompu.', 400);
    if (!['.larka', '.larka_thematique'].some(e => f.nom.toLowerCase().endsWith(e))) throw new ErreurApi("Seuls les paquets .larka ou .larka_thematique sont acceptés. Un dossier compressé à la main n'en est pas un.", 400);
    return refus(() => reg.examinerPaquet(f.octets, aleaHex(16)));
  });
  route('ext_installer_paquet', async (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = gestionnaire(), b = c.body(), jeton = String(b.jeton ?? '');
    if (!/^[a-f0-9]{32}$/.test(jeton)) throw new ErreurApi('Jeton invalide.', 400);
    if (!vrai(b.confirmation)) throw new ErreurApi('Confirmation explicite requise : installer une extension exécute du code tiers sur ce serveur.', 400);
    if (!reg.attente.has(jeton)) throw new ErreurApi('Paquet introuvable ou expiré. Téléversez-le à nouveau.', 404);
    reg.definirUtilisateur(user);
    return refus(() => reg.installerPaquet(jeton, Array.isArray(b.capacites) ? b.capacites : [], String(user.Login ?? '?'), Array.isArray(b.roles) ? b.roles : null));
  });

  route('ext_image', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireAuth();
    const fichier = String(c.q.fichier ?? ''), octets = reg.image(String(c.q.extension ?? ''), fichier);
    if (!octets) return new ReponseBrute(new Uint8Array(0), {}, 404);
    const ext = fichier.split('.').pop().toLowerCase();
    return new ReponseBrute(octets, { 'content-type': { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[ext], 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
  });

  route('ext_appel', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(), b = c.body();
    const extension = String(b.extension ?? ''), cible = String(b.action ?? '');
    const charge = objet(b.charge) ? b.charge : {};
    if (!ID.test(extension)) throw new ErreurApi("Identifiant d'extension invalide.", 400);
    if (!/^[a-z0-9_]{1,40}$/.test(cible)) throw new ErreurApi("Nom d'action invalide.", 400);
    if (new TextEncoder().encode(JSON.stringify(charge)).length > 512 * 1024) throw new ErreurApi('Charge utile trop volumineuse (max 512 Ko).', 413);
    s.limiter(`ext_appel_${extension}_${user.Login ?? '?'}`, 120, 60);
    reg.definirUtilisateur(user);
    try { return reg.executerAction(extension, cible, charge); }
    catch (e) { if (e instanceof ErreurApi) throw e; throw new ErreurApi(e.message, e instanceof ErreurUtilisateur ? 400 : 400); }
  });
}

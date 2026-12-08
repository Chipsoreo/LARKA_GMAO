// Larka mobile — plans interactifs (api/routes/plans.php, Database.php « Plan* »).
//   plans_batiments / plans_etages / plans_elements / plans_liens : CRUD
//   plans_set_personne, plans_calques (renommer / supprimer un calque)
//   plans_upload_fond, plans_list_files, plans_file, plans_delete_file, plans_attach_file, plans_fond_image
//   plans_import : CSV, DXF, GeoJSON, SVG, KML, KMZ, GPX, Shapefile (.shp ou .zip)
// Les images de fond vivent dans data/plans/ (une seule installation sur l'appareil).
// plans_upload_limits (réglages PHP du serveur) est sans objet dans l'app.
import { ErreurApi, ReponseBrute, NON_TRAITE, maintenant, alea } from '../noyau.js';
import { strGetcsv } from '../connect/pilotes/csv.js';
import { lireXml, descendants, enfants, texteEnfant, attr } from '../outils/xml.js';
import { entreesZip, lireDansZip } from '../outils/zip.js';
import { jsonEncode, floatPhp, intPhp, basenamePhp, extensionPhp, trimPhp, chaineVraie } from '../outils/php.js';

const LECT = ['Admin', 'Gestionnaire', 'Visionneur'];
const GEST = ['Admin', 'Gestionnaire'];
const DOSSIER = 'data/plans/';
const MIMES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' };
const enc = new TextEncoder();
const texteBrut = (msg, statut, type = 'text/plain') => new ReponseBrute(enc.encode(msg), { 'content-type': type }, statut);
/** $d['x'] ?? défaut (null compris). */
const ou = (v, d) => (v === undefined || v === null ? d : v);
/** Valeur d'une clé de la table Configuration ('' si absente). */
export const configuration = (db, cle) => { const l = db.fetchOne('SELECT Valeur FROM Configuration WHERE Cle = ?', [cle]); return (l && l.Valeur) ?? ''; };
/** Coordonnées comme json_encode : nombres flottants à la manière de PHP ; '' si l'encodage échoue. */
const coordsJson = (c) => { const j = jsonEncode(c); return j === false ? '' : j; };

// Database::couleurSure : #rgb, #rrggbb ou #rrggbbaa uniquement, sinon le défaut.
const couleurSure = (c, defaut = '#3b82f6') => (typeof c === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(c.trim())) ? c.trim() : defaut;

export default function plans(s) {
  const db = s.db, f = () => s.fichiers;

  // ── Base (Database.php) ─────────────────────────────────────────────────────
  const B = {
    batiments: () => db.fetchAll('SELECT * FROM PlanBatiments ORDER BY Nom'),
    ajouterBatiment(d, login) {
      const t = maintenant();
      db.execute('INSERT INTO PlanBatiments (Nom,Adresse,Couleur,Latitude,Longitude,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (?,?,?,?,?,?,?,?,?)',
        [ou(d.nom, ''), ou(d.adresse, ''), couleurSure(d.couleur), ou(d.latitude, null), ou(d.longitude, null), t, login, t, login]);
      return db.lastId();
    },
    modifierBatiment(id, d, login) {
      db.execute('UPDATE PlanBatiments SET Nom=?,Adresse=?,Couleur=?,Latitude=?,Longitude=?,UpdatedAt=?,UpdatedBy=? WHERE Id=?',
        [ou(d.nom, ''), ou(d.adresse, ''), couleurSure(d.couleur), ou(d.latitude, null), ou(d.longitude, null), maintenant(), login, id]);
    },
    supprimerBatiment(id) {
      for (const et of db.fetchAll('SELECT Id FROM PlanEtages WHERE BatimentId=?', [id])) {
        db.execute('DELETE FROM PlanLiens WHERE ElementId IN (SELECT Id FROM PlanElements WHERE EtageId=?)', [et.Id]);
        db.execute('DELETE FROM PlanElements WHERE EtageId=?', [et.Id]);
      }
      db.execute('DELETE FROM PlanEtages WHERE BatimentId=?', [id]);
      db.execute('DELETE FROM PlanBatiments WHERE Id=?', [id]);
    },
    etages: (batId) => (batId ? db.fetchAll('SELECT * FROM PlanEtages WHERE BatimentId=? ORDER BY Niveau', [batId]) : db.fetchAll('SELECT * FROM PlanEtages ORDER BY BatimentId, Niveau')),
    etage: (id) => db.fetchOne('SELECT * FROM PlanEtages WHERE Id=?', [id]),
    ajouterEtage(d, login) {
      const t = maintenant();
      db.execute('INSERT INTO PlanEtages (BatimentId,Nom,Niveau,FondImage,FondLargeur,FondHauteur,Echelle,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [intPhp(ou(d.batimentId, 0)), ou(d.nom, ''), intPhp(ou(d.niveau, 0)), ou(d.fondImage, null), intPhp(ou(d.fondLargeur, 1000)), intPhp(ou(d.fondHauteur, 700)),
          floatPhp(ou(d.echelle, 0.05)), t, login, t, login]);
      return db.lastId();
    },
    modifierEtage(id, d, login) {
      // RefMetre et TailleMarqueurs ne changent que s'ils sont fournis.
      const cols = ['Nom=?', 'Niveau=?', 'FondLargeur=?', 'FondHauteur=?', 'Echelle=?'];
      const p = [ou(d.nom, ''), intPhp(ou(d.niveau, 0)), intPhp(ou(d.fondLargeur, 1000)), intPhp(ou(d.fondHauteur, 700)), floatPhp(ou(d.echelle, 0.05))];
      if ('refMetre' in d) {
        const rm = d.refMetre;
        cols.push('RefMetre=?'); p.push(rm === null || rm === '' ? null : typeof rm === 'string' ? rm : jsonEncode(rm));
      }
      if ('tailleMarqueurs' in d) { const tm = floatPhp(d.tailleMarqueurs); cols.push('TailleMarqueurs=?'); p.push(tm > 0 ? tm : 1); }
      db.execute(`UPDATE PlanEtages SET ${cols.join(',')},UpdatedAt=?,UpdatedBy=? WHERE Id=?`, [...p, maintenant(), login, id]);
    },
    fond: (id, chemin) => db.execute('UPDATE PlanEtages SET FondImage=?,UpdatedAt=? WHERE Id=?', [chemin, maintenant(), id]),
    supprimerEtage(id) {
      db.execute('DELETE FROM PlanLiens WHERE ElementId IN (SELECT Id FROM PlanElements WHERE EtageId=?)', [id]);
      db.execute('DELETE FROM PlanElements WHERE EtageId=?', [id]);
      db.execute('DELETE FROM PlanEtages WHERE Id=?', [id]);
    },
    elements: (etageId) => (etageId ? db.fetchAll('SELECT * FROM PlanElements WHERE EtageId=? ORDER BY Id', [etageId]) : db.fetchAll('SELECT * FROM PlanElements ORDER BY EtageId, Id')),
    ajouterElement(d, login) {
      const t = maintenant();
      const coords = typeof d.coords === 'string' ? d.coords : coordsJson(ou(d.coords, []));
      db.execute(`INSERT INTO PlanElements (EtageId,TypeElement,SousType,Calque,Nom,Couleur,Opacite,Coords,Icone,Description,AfficherAnnuaire,EstPersonne,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [intPhp(ou(d.etageId, 0)), ou(d.typeElement, 'point'), ou(d.sousType, ''), ou(d.calque, 'Plan'), ou(d.nom, ''), couleurSure(d.couleur),
          floatPhp(ou(d.opacite, 0.3)), coords, ou(d.icone, ''), ou(d.description, ''), vrai(d.afficherAnnuaire) ? 1 : 0, vrai(d.estPersonne) ? 1 : 0, t, login, t, login]);
      return db.lastId();
    },
    modifierElement(id, d, login) {
      const coords = typeof d.coords === 'string' ? d.coords : coordsJson(ou(d.coords, []));
      const cols = ['Nom=?', 'SousType=?', 'Calque=?', 'Couleur=?', 'Opacite=?', 'Coords=?', 'Icone=?', 'Description=?'];
      const p = [ou(d.nom, ''), ou(d.sousType, ''), ou(d.calque, 'Plan'), couleurSure(d.couleur), floatPhp(ou(d.opacite, 0.3)), coords, ou(d.icone, ''), ou(d.description, '')];
      if ('afficherAnnuaire' in d) { cols.push('AfficherAnnuaire=?'); p.push(vrai(d.afficherAnnuaire) ? 1 : 0); }
      db.execute(`UPDATE PlanElements SET ${cols.join(',')},UpdatedAt=?,UpdatedBy=? WHERE Id=?`, [...p, maintenant(), login, id]);
    },
    supprimerElement(id) {
      db.execute('DELETE FROM PlanLiens WHERE ElementId=?', [id]);
      db.execute('DELETE FROM PlanElements WHERE Id=?', [id]);
    },
    /** Nombre de lignes touchées par une instruction (rowCount de PDO). */
    compter(sql, p) { const avant = db.modifications(); db.execute(sql, p); return db.modifications() - avant; },
  };
  /** !empty($v) de PHP. */
  function vrai(v) { return !(v === undefined || v === null || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && v && !Array.isArray(v) && !Object.keys(v).length)); }
  /** Sous-objet du corps (PHP : get_body() rend toujours un tableau). */
  const corps = (c) => { const b = c.body(); return b && typeof b === 'object' ? b : {}; };

  /** plans_fichier() : chemin d'un fichier du dossier des plans, ou null. */
  function fichierPlan(nom) {
    nom = basenamePhp(nom);
    if (nom === '' || nom.includes('..')) return null;
    return f().existe(DOSSIER + nom) ? DOSSIER + nom : null;
  }
  function servir(chemin, ext) {
    const o = f().lire(chemin);
    return new ReponseBrute(o, { 'content-type': MIMES[ext] ?? 'application/octet-stream', 'content-length': String(o.length),
      'content-disposition': `inline; filename="${basenamePhp(chemin)}"`, 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' });
  }

  // ── CRUD ─────────────────────────────────────────────────────────────────────
  s.route('plans_batiments', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') return B.batiments();
    if (c.methode === 'POST') { s.requireRole(user, GEST); return { id: B.ajouterBatiment(corps(c), user.Login) }; }
    if (c.methode === 'PUT') { s.requireRole(user, GEST); B.modifierBatiment(c.id, corps(c), user.Login); return 'OK'; }
    if (c.methode === 'DELETE') { s.requireRole(user, GEST); db.transaction(() => B.supprimerBatiment(c.id)); return 'OK'; }
    return NON_TRAITE;
  });
  s.route('plans_etages', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') return B.etages(chaineVraie(String(c.q.batiment_id ?? '')) ? c.q.batiment_id : null);
    if (c.methode === 'POST') { s.requireRole(user, GEST); return { id: B.ajouterEtage(corps(c), user.Login) }; }
    if (c.methode === 'PUT') { s.requireRole(user, GEST); B.modifierEtage(c.id, corps(c), user.Login); return 'OK'; }
    if (c.methode === 'DELETE') { s.requireRole(user, GEST); db.transaction(() => B.supprimerEtage(c.id)); return 'OK'; }
    return NON_TRAITE;
  });
  s.route('plans_elements', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') return B.elements(chaineVraie(String(c.q.etage_id ?? '')) ? c.q.etage_id : null);
    if (c.methode === 'POST') { s.requireRole(user, GEST); return { id: B.ajouterElement(corps(c), user.Login) }; }
    if (c.methode === 'PUT') { s.requireRole(user, GEST); B.modifierElement(c.id, corps(c), user.Login); return 'OK'; }
    if (c.methode === 'DELETE') { s.requireRole(user, GEST); db.transaction(() => B.supprimerElement(c.id)); return 'OK'; }
    return NON_TRAITE;
  });
  s.route('plans_set_personne', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    const b = corps(c);
    const elementId = intPhp(ou(b.elementId, 0));
    if (elementId <= 0) throw new ErreurApi('elementId invalide');
    let pd = ou(b.personneData, null);
    if (pd !== null && typeof pd === 'object') pd = jsonEncode(pd);
    const ref = b.refUtilisateurId;
    db.execute('UPDATE PlanElements SET RefUtilisateurId=?, PersonneData=? WHERE Id=?',
      [vrai(ref) ? intPhp(ref) : null, pd !== null && pd !== '' ? pd : null, elementId]);
    return 'OK';
  });
  s.route('plans_liens', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') {
      const e = c.q.element_id;
      return chaineVraie(String(e ?? '')) ? db.fetchAll('SELECT * FROM PlanLiens WHERE ElementId=?', [e]) : db.fetchAll('SELECT * FROM PlanLiens ORDER BY ElementId');
    }
    if (c.methode === 'POST') {
      s.requireRole(user, GEST); const d = corps(c);
      db.execute('INSERT INTO PlanLiens (ElementId,AssetType,AssetId) VALUES (?,?,?)', [intPhp(ou(d.elementId, 0)), ou(d.assetType, 'Bien'), intPhp(ou(d.assetId, 0))]);
      return { id: db.lastId() };
    }
    if (c.methode === 'DELETE') { s.requireRole(user, GEST); db.execute('DELETE FROM PlanLiens WHERE Id=?', [c.id]); return 'OK'; }
    return NON_TRAITE;
  });
  s.route('plans_calques', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const b = corps(c);
    if (c.methode === 'PUT') {
      return { updated: B.compter('UPDATE PlanElements SET Calque=? WHERE EtageId=? AND Calque=?', [String(ou(b.newName, '')), intPhp(ou(b.etageId, 0)), String(ou(b.oldName, ''))]) };
    }
    if (c.methode === 'DELETE') {
      const eid = intPhp(ou(c.q.etage_id, 0)), nom = String(ou(c.q.name, ''));
      return db.transaction(() => {
        db.execute('DELETE FROM PlanLiens WHERE ElementId IN (SELECT Id FROM PlanElements WHERE EtageId=? AND Calque=?)', [eid, nom]);
        return { deleted: B.compter('DELETE FROM PlanElements WHERE EtageId=? AND Calque=?', [eid, nom]) };
      });
    }
    return NON_TRAITE;
  });

  // ── Images de fond ───────────────────────────────────────────────────────────
  s.route('plans_upload_fond', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    const form = c.formulaire(), envoi = form.fichiers.file;
    if (!envoi) throw new ErreurApi('Aucun fichier envoyé');
    const etageId = intPhp(ou(form.champs.etage_id, ou(c.q.etage_id, 0)));
    if (etageId <= 0) throw new ErreurApi('etage_id invalide');
    const ext = extensionPhp(envoi.nom).toLowerCase();
    if (!['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf'].includes(ext)) throw new ErreurApi('Format non supporté (formats acceptés : PNG, JPG, GIF, WebP, PDF).');
    const nom = `plan_${etageId}_${Math.floor(Date.now() / 1000)}_${alea(3)}.${ext}`;
    f().ecrire(DOSSIER + nom, envoi.octets);
    B.fond(etageId, DOSSIER + nom);
    return { path: DOSSIER + nom };
  });
  s.route('plans_list_files', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    const lies = {};
    for (const et of B.etages(null)) {
      if (vrai(et.FondImage)) lies[basenamePhp(et.FondImage)] = { etage_id: intPhp(et.Id), etage_nom: et.Nom ?? '', niveau: et.Niveau ?? 0, batiment_id: et.BatimentId ?? null };
    }
    const fichiers = [];
    for (const chemin of [...f().lister(DOSSIER)].sort()) {
      const nom = chemin.slice(DOSSIER.length);
      if (nom.includes('/')) continue;
      const ext = extensionPhp(nom).toLowerCase();
      if (!['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'svg'].includes(ext)) continue;
      fichiers.push({ name: nom, size: f().lire(chemin).length, mtime: Math.floor((f().modifie?.(chemin) ?? Date.now()) / 1000), ext, linked: lies[nom] ?? null });
    }
    // Non rattachés d'abord (à traiter), puis du plus récent au plus ancien ; tri stable comme PHP 8.
    fichiers.sort((a, b) => ((a.linked === null ? 0 : 1) - (b.linked === null ? 0 : 1)) || (b.mtime - a.mtime));
    return { files: fichiers };
  });
  s.route('plans_file', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    const nom = basenamePhp(c.q.name ?? '');
    if (nom === '' || nom.includes('..')) return texteBrut('Nom invalide', 400);
    const chemin = fichierPlan(nom);
    if (!chemin) return texteBrut('Fichier introuvable', 404);
    return servir(chemin, extensionPhp(chemin).toLowerCase());
  });
  s.route('plans_delete_file', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée : cette action modifie des données (POST requis).', 405);
    const nom = basenamePhp(corps(c).name ?? '');
    if (nom === '' || nom.includes('..')) throw new ErreurApi('Nom invalide');
    const chemin = fichierPlan(nom);
    if (!chemin) throw new ErreurApi('Fichier introuvable');
    for (const et of B.etages(null)) if (vrai(et.FondImage) && basenamePhp(et.FondImage) === nom) throw new ErreurApi('Fichier rattaché à un étage. Détachez-le d\'abord.');
    f().supprimer(chemin);
    return { ok: true };
  });
  s.route('plans_attach_file', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée : cette action modifie des données (POST requis).', 405);
    const b = corps(c);
    const nom = basenamePhp(b.name ?? ''), etageId = intPhp(ou(b.etage_id, 0));
    if (nom === '' || nom.includes('..')) throw new ErreurApi('Nom invalide');
    if (etageId <= 0) throw new ErreurApi('etage_id invalide');
    if (!fichierPlan(nom)) throw new ErreurApi('Fichier introuvable');
    B.fond(etageId, DOSSIER + nom);
    return { ok: true, path: DOSSIER + nom };
  });
  s.route('plans_fond_image', (c) => {
    const user = s.requireAuth();
    if ((user.Role ?? '') === 'Demandeur') {
      if (configuration(db, 'plans_demandeur_actif') !== '1') throw new ErreurApi('Accès refusé.', 403);
    } else s.requireRole(user, LECT);
    const etageId = intPhp(ou(c.q.etage_id, 0));
    if (etageId <= 0) throw new ErreurApi('etage_id invalide');
    const etage = B.etage(etageId);
    if (!etage || !vrai(etage.FondImage)) return texteBrut('Pas d\'image de fond', 404, 'text/plain; charset=utf-8');
    const chemin = fichierPlan(basenamePhp(String(etage.FondImage)));
    if (!chemin) return texteBrut('Fichier introuvable.', 404, 'text/plain; charset=utf-8');
    return servir(chemin, extensionPhp(chemin).toLowerCase());
  });

  // ── Import ───────────────────────────────────────────────────────────────────
  s.route('plans_import', async (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    const form = c.formulaire(), envoi = form.fichiers.file;
    if (!envoi) throw new ErreurApi('Aucun fichier envoyé. Vérifiez que le fichier est bien sélectionné.');
    const etageId = ou(form.champs.etage_id, ou(c.q.etage_id, null));
    if (!vrai(etageId)) throw new ErreurApi('etage_id requis');
    const ext = extensionPhp(envoi.nom).toLowerCase();
    let format = ext, n = 0;
    const ajouter = (d) => { B.ajouterElement({ etageId: intPhp(etageId), ...d }, user.Login); n++; };
    const texte = () => new TextDecoder().decode(envoi.octets);
    try {
      if (ext === 'csv') importCsv(texte(), ajouter);
      else if (ext === 'dxf') importDxf(texte(), ajouter);
      else if (ext === 'geojson' || ext === 'json') importGeoJson(texte(), ajouter);
      else if (ext === 'svg') importSvg(texte(), ajouter);
      else if (ext === 'kml') importKml(texte(), ajouter);
      else if (ext === 'kmz') {
        let liste; try { liste = entreesZip(envoi.octets); } catch (_) { throw new Error('KMZ illisible.'); }
        for (const e of liste) {
          if (extensionPhp(e.nom).toLowerCase() === 'kml') importKml(new TextDecoder().decode(await lireDansZip(envoi.octets, e.nom)), ajouter);
        }
      } else if (ext === 'zip' || ext === 'shp') {
        let shp = envoi.octets;
        if (ext === 'zip') {
          shp = null;
          let liste; try { liste = entreesZip(envoi.octets); } catch (_) { throw new Error('ZIP illisible.'); }
          for (const e of liste) if (extensionPhp(e.nom).toLowerCase() === 'shp') shp = await lireDansZip(envoi.octets, e.nom);
          if (!shp) throw new Error('ZIP ne contient pas de .shp');
        }
        importShapefile(shp, ajouter);
        format = 'shapefile';
      } else if (ext === 'gpx') importGpx(texte(), ajouter);
      else {
        throw new ErreurApi(`Format « .${ext} » non supporté. Formats acceptés : CSV, DXF, GeoJSON, SVG, KML, KMZ, GPX, Shapefile (.zip/.shp).`, 400);
      }
    } catch (e) {
      if (e instanceof ErreurApi) throw e;
      throw new ErreurApi('Erreur import : ' + (e.message || String(e)), 500);
    }
    return { imported: n, format };
  });
}

// ── Importeurs (un par format), mêmes éléments que le serveur PHP ──────────────

function importCsv(contenu, ajouter) {
  const lignes = contenu.split('\n').filter(l => l !== '' && l !== '0');
  if (!lignes.length) return;
  const entete = lignes.shift();
  const sep = (entete.split(';').length > entete.split(',').length) ? ';' : ',';
  const cols = strGetcsv(entete, sep, '\\').map(x => trimPhp(x).toLowerCase());
  for (const l of lignes) {
    const row = strGetcsv(l, sep, '\\');
    if (row.length < 3) continue;
    const m = {};
    cols.forEach((col, i) => { m[col] = trimPhp(row[i] ?? ''); });
    let coords = ou(m.coords, ou(m.coordonnees, '[]'));
    if (!coords.startsWith('[')) coords = '[]';
    ajouter({ typeElement: ou(m.type, 'point'), sousType: ou(m.sous_type, ou(m.soustype, '')), nom: ou(m.nom, ou(m.name, '')), couleur: ou(m.couleur, ou(m.color, '#3b82f6')),
      opacite: floatPhp(ou(m.opacite, ou(m.opacity, 0.4))), coords, icone: ou(m.icone, ''), description: ou(m.description, '') });
  }
}

function importGeoJson(contenu, ajouter) {
  let geo;
  try { geo = JSON.parse(contenu); } catch (_) { geo = null; }
  if (geo === null || geo === false || geo === 0 || geo === '' || geo === '0' || (Array.isArray(geo) && !geo.length) || (typeof geo === 'object' && !Array.isArray(geo) && !Object.keys(geo).length)) throw new Error('JSON invalide');
  const prop = (o, k) => (o && typeof o === 'object' ? o[k] : undefined);
  // foreach PHP : un tableau (liste ou objet décodé) est parcouru, autre chose ne l'est pas.
  const liste = (x) => (Array.isArray(x) ? x : x && typeof x === 'object' ? Object.values(x) : []);
  const features = ou(prop(geo, 'features'), [geo]);
  for (const ft of liste(features)) {
    const geom = ou(prop(ft, 'geometry'), ft), props = ou(prop(ft, 'properties'), {});
    const gtype = String(ou(prop(geom, 'type'), '')).toLowerCase();
    let type = 'zone', coords = [];
    const c = prop(geom, 'coordinates');
    const paire = (p) => [floatPhp(p?.[1]), floatPhp(p?.[0])];
    if (gtype === 'point') { type = 'point'; coords = [paire(c)]; }
    else if (gtype === 'linestring') { type = 'trait'; for (const p of liste(c)) coords.push(paire(p)); }
    else if (gtype === 'polygon') { type = 'zone'; for (const p of liste(ou(prop(c, 0), []))) coords.push(paire(p)); }
    if (!coords.length) continue;
    ajouter({ typeElement: type, sousType: ou(prop(props, 'sous_type'), ''), nom: ou(prop(props, 'nom'), ou(prop(props, 'name'), '')),
      couleur: ou(prop(props, 'couleur'), ou(prop(props, 'color'), '#3b82f6')), opacite: floatPhp(ou(prop(props, 'opacite'), 0.4)),
      coords: coordsJson(coords), icone: '', description: ou(prop(props, 'description'), 'Import GeoJSON') });
  }
}

function xmlOuErreur(contenu, quoi) { try { return lireXml(contenu); } catch (_) { throw new Error(quoi + ' invalide'); } }
/** (string)($el['a'] ?? $el['b'] ?? défaut) */
const attrOu = (el, noms, d) => { for (const n of noms) { const v = attr(el, n); if (v !== undefined) return v; } return d; };

function importSvg(contenu, ajouter) {
  const svg = xmlOuErreur(contenu, 'SVG');
  // SimpleXML : xpath('//…') part du document, racine comprise.
  const tous = (test) => [svg, ...descendants(svg, () => true)].filter(e => test(e.local));
  const fl = (el, a) => floatPhp(attr(el, a));
  for (const l of tous(n => n === 'line')) {
    const x1 = fl(l, 'x1'), y1 = fl(l, 'y1'), x2 = fl(l, 'x2'), y2 = fl(l, 'y2');
    ajouter({ typeElement: 'trait', sousType: '', nom: 'Ligne SVG', couleur: attrOu(l, ['stroke'], '#3b82f6'), opacite: 0.6, coords: coordsJson([[y1, x1], [y2, x2]]), icone: '', description: 'Import SVG' });
  }
  for (const p of tous(n => n === 'polyline' || n === 'polygon')) {
    const poly = p.local === 'polygon';
    const pts = trimPhp(attr(p, 'points') ?? '').split(/[ \t\n\r\v\f,]+/);
    const coords = [];
    for (let i = 0; i < pts.length - 1; i += 2) coords.push([floatPhp(pts[i + 1]), floatPhp(pts[i])]);
    if (!coords.length) continue;
    ajouter({ typeElement: poly ? 'zone' : 'trait', sousType: '', nom: (poly ? 'Polygone' : 'Polyligne') + ' SVG', couleur: attrOu(p, ['stroke', 'fill'], '#3b82f6'),
      opacite: poly ? 0.4 : 0.6, coords: coordsJson(coords), icone: '', description: 'Import SVG' });
  }
  for (const c of tous(n => n === 'circle')) {
    const cx = fl(c, 'cx'), cy = fl(c, 'cy'), r = fl(c, 'r'), coords = [];
    for (let a = 0; a < 16; a++) { const ang = a * 2 * Math.PI / 16; coords.push([cy + r * Math.sin(ang), cx + r * Math.cos(ang)]); }
    ajouter({ typeElement: 'zone', sousType: '', nom: 'Cercle SVG', couleur: attrOu(c, ['fill', 'stroke'], '#3b82f6'), opacite: 0.4, coords: coordsJson(coords), icone: '', description: 'Import SVG' });
  }
  for (const r of tous(n => n === 'rect')) {
    const x = fl(r, 'x'), y = fl(r, 'y'), w = fl(r, 'width'), h = fl(r, 'height');
    ajouter({ typeElement: 'zone', sousType: '', nom: 'Rectangle SVG', couleur: attrOu(r, ['fill', 'stroke'], '#3b82f6'), opacite: 0.4,
      coords: coordsJson([[y, x], [y, x + w], [y + h, x + w], [y + h, x]]), icone: '', description: 'Import SVG' });
  }
  for (const p of tous(n => n === 'path')) {
    const d = attr(p, 'd') ?? '';
    if (!chaineVraie(d)) continue;
    const coords = [];
    let cx = 0, cy = 0, premier = true;
    for (const m of d.matchAll(/([MLml])[ \t\n\r\v\f]*([\-\d.]+)[, \t\n\r\v\f]+([\-\d.]+)/g)) {
      const cmd = m[1], x = floatPhp(m[2]), y = floatPhp(m[3]);
      if (cmd === 'M' || (cmd === 'm' && premier)) { cx = x; cy = y; }
      else if (cmd === 'L') { cx = x; cy = y; }
      else if (cmd === 'l' || cmd === 'm') { cx += x; cy += y; }
      coords.push([cy, cx]);
      premier = false;
    }
    if (coords.length < 2) continue;
    const ferme = /[Zz]/.test(d);
    ajouter({ typeElement: ferme ? 'zone' : 'trait', sousType: '', nom: 'Path SVG', couleur: attrOu(p, ['stroke', 'fill'], '#3b82f6'), opacite: ferme ? 0.4 : 0.6,
      coords: coordsJson(coords), icone: '', description: 'Import SVG' });
  }
}

function importKml(contenu, ajouter) {
  const kml = xmlOuErreur(contenu, 'KML');
  const placemarks = [kml, ...descendants(kml, () => true)].filter(e => e.local === 'Placemark');
  const tuples = (txt, min) => {
    const coords = [];
    for (const t of trimPhp(txt).split(/[ \t\n\r\v\f]+/)) { const p = t.split(','); if (p.length < 2) continue; coords.push([floatPhp(p[1]), floatPhp(p[0])]); }
    return coords.length < min ? null : coords;
  };
  for (const pm of placemarks) {
    const nom = texteEnfant(pm, 'name'), desc = texteEnfant(pm, 'description');
    const description = chaineVraie(desc) ? desc : 'Import KML';
    for (const pt of descendants(pm, n => n === 'Point')) for (const c of enfants(pt, 'coordinates')) {
      const p = trimPhp(c.texte).split(',');
      if (p.length < 2) continue;
      ajouter({ typeElement: 'point', sousType: '', nom, couleur: '#3b82f6', opacite: 0.6, coords: coordsJson([[floatPhp(p[1]), floatPhp(p[0])]]), icone: 'circle', description });
    }
    for (const ls of descendants(pm, n => n === 'LineString')) for (const c of enfants(ls, 'coordinates')) {
      const coords = tuples(c.texte, 2);
      if (coords) ajouter({ typeElement: 'trait', sousType: '', nom, couleur: '#3b82f6', opacite: 0.6, coords: coordsJson(coords), icone: '', description });
    }
    const vus = new Set();
    for (const pg of descendants(pm, n => n === 'Polygon')) for (const ob of descendants(pg, n => n === 'outerBoundaryIs')) for (const c of descendants(ob, n => n === 'coordinates')) {
      if (vus.has(c)) continue; vus.add(c);   // xpath : un nœud n'apparaît qu'une fois
      const coords = tuples(c.texte, 3);
      if (coords) ajouter({ typeElement: 'zone', sousType: '', nom, couleur: '#3b82f6', opacite: 0.4, coords: coordsJson(coords), icone: '', description });
    }
  }
}

function importGpx(contenu, ajouter) {
  const gpx = xmlOuErreur(contenu, 'GPX');
  const tous = [gpx, ...descendants(gpx, () => true)];
  for (const w of tous.filter(e => e.local === 'wpt')) {
    ajouter({ typeElement: 'point', sousType: '', nom: texteEnfant(w, 'name'), couleur: '#3b82f6', opacite: 0.6,
      coords: coordsJson([[floatPhp(attr(w, 'lat')), floatPhp(attr(w, 'lon'))]]), icone: 'circle', description: 'Import GPX' });
  }
  for (const seg of tous.filter(e => e.local === 'trkseg')) {
    const coords = enfants(seg, 'trkpt').map(p => [floatPhp(attr(p, 'lat')), floatPhp(attr(p, 'lon'))]);
    if (coords.length < 2) continue;
    ajouter({ typeElement: 'trait', sousType: '', nom: 'Trace GPX', couleur: '#3b82f6', opacite: 0.6, coords: coordsJson(coords), icone: '', description: 'Import GPX' });
  }
}

function importShapefile(o, ajouter) {
  if (o.length < 100) throw new Error('SHP corrompu (header).');
  const v = new DataView(o.buffer, o.byteOffset, o.byteLength);
  let p = 100;
  while (p + 8 <= o.length) {
    const num = v.getUint32(p, false), octets = v.getUint32(p + 4, false) * 2;
    p += 8;
    if (p + octets > o.length) break;
    const corps = new DataView(o.buffer, o.byteOffset + p, octets);
    p += octets;
    if (octets < 4) continue;
    const type = corps.getUint32(0, true);
    if (type === 0) continue;
    if (type === 1) {
      const x = corps.getFloat64(4, true), y = corps.getFloat64(12, true);
      ajouter({ typeElement: 'point', sousType: '', nom: 'Point SHP #' + num, couleur: '#3b82f6', opacite: 0.6, coords: coordsJson([[y, x]]), icone: 'circle', description: 'Import Shapefile' });
    } else if (type === 3 || type === 5) {
      const nParts = corps.getUint32(36, true), nPoints = corps.getUint32(40, true);
      const parts = []; for (let i = 0; i < nParts; i++) parts.push(corps.getUint32(44 + i * 4, true));
      parts.push(nPoints);
      const base = 44 + nParts * 4;
      for (let k = 0; k < nParts; k++) {
        const coords = [];
        for (let i = parts[k]; i < parts[k + 1]; i++) coords.push([corps.getFloat64(base + i * 16 + 8, true), corps.getFloat64(base + i * 16, true)]);
        if (coords.length < 2) continue;
        const zone = type === 5;
        ajouter({ typeElement: zone ? 'zone' : 'trait', sousType: '', nom: (zone ? 'Polygone' : 'Polyligne') + ' SHP #' + num, couleur: '#3b82f6',
          opacite: zone ? 0.4 : 0.6, coords: coordsJson(coords), icone: '', description: 'Import Shapefile' });
      }
    }
  }
}

function importDxf(contenu, ajouter) {
  const L = contenu.replace(/\r/g, '').split('\n'), total = L.length;
  const t = (k) => trimPhp(L[k] ?? '');
  const els = [];
  let i = 0;
  while (i < total) { if (t(i) === 'ENTITIES') break; i++; }
  i++;
  // Lit les paires « code / valeur » d'une entité jusqu'au code 0 suivant.
  const paires = (fn) => { i += 2; while (i < total - 1) { const c = intPhp(t(i)), v = t(i + 1); if (c === 0) break; fn(c, v); i += 2; } };
  while (i < total - 1) {
    const code = intPhp(t(i)), val = t(i + 1);
    if (code === 0 && val === 'ENDSEC') break;
    if (code === 0 && val === 'LINE') {
      let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
      paires((c, v) => { if (c === 10) x1 = floatPhp(v); if (c === 20) y1 = floatPhp(v); if (c === 11) x2 = floatPhp(v); if (c === 21) y2 = floatPhp(v); });
      els.push({ type: 'trait', coords: [[y1, x1], [y2, x2]], nom: 'Ligne DXF' }); continue;
    }
    if (code === 0 && val === 'POINT') {
      let x = 0, y = 0;
      paires((c, v) => { if (c === 10) x = floatPhp(v); if (c === 20) y = floatPhp(v); });
      els.push({ type: 'point', coords: [[y, x]], nom: 'Point DXF' }); continue;
    }
    if (code === 0 && val === 'LWPOLYLINE') {
      const pts = []; let cx = 0, cy = 0, ferme = false;
      paires((c, v) => {
        if (c === 70) ferme = (intPhp(v) & 1) === 1;
        if (c === 10) { if (cx || cy) pts.push([cy, cx]); cx = floatPhp(v); }
        if (c === 20) cy = floatPhp(v);
      });
      if (cx || cy) pts.push([cy, cx]);
      els.push({ type: ferme ? 'zone' : 'trait', coords: pts, nom: 'Polyligne DXF' }); continue;
    }
    if (code === 0 && val === 'CIRCLE') {
      let cx = 0, cy = 0, r = 1;
      paires((c, v) => { if (c === 10) cx = floatPhp(v); if (c === 20) cy = floatPhp(v); if (c === 40) r = floatPhp(v); });
      const pts = [];
      for (let a = 0; a < 16; a++) { const ang = a * 2 * Math.PI / 16; pts.push([cy + r * Math.sin(ang), cx + r * Math.cos(ang)]); }
      els.push({ type: 'zone', coords: pts, nom: 'Cercle DXF' }); continue;
    }
    i += 2;
  }
  for (const e of els) ajouter({ typeElement: e.type, sousType: '', nom: e.nom, couleur: '#3b82f6', opacite: 0.5, coords: coordsJson(e.coords), icone: '', description: 'Import DXF' });
}


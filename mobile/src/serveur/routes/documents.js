// Porte api/routes/documents.php et api/DocumentsAcl.php : pièces jointes
// (photos, PDF…) des fiches, rangées dans la base comme sur le serveur.
// Non repris : liens SharePoint (sans objet sans serveur) — une copie locale
// déjà présente dans une base importée reste consultable.
import { ErreurApi, ReponseBrute, NON_TRAITE, maintenant, entier } from '../noyau.js';

const MIME_AUTORISES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
const MAX_PAR_CATEGORIE = 4;
const TAILLE_MAX_MO = 25;
const MODULES = { Bien: ['biens'], Equipement: ['equipements'], Stock: ['stock'], Contrat: ['contrats'], Intervention: ['interventions'], PlanMaintenance: ['interventions'], ReleverEnergie: ['energie', 'carbone'] };
const EN_LIGNE = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'application/pdf'];

function decoder64(texte, strict) {
  let t = String(texte ?? '').replace(/[\s]/g, '');
  if (strict && /[^A-Za-z0-9+/=]/.test(t)) return null;
  t = t.replace(/[^A-Za-z0-9+/]/g, '');
  try {
    const bin = atob(t.slice(0, t.length - (t.length % 4 === 1 ? 1 : 0)));
    const o = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i);
    return o;
  } catch (_) { return strict ? null : new Uint8Array(0); }
}
function signature(o) {
  if (!o.length) return null;
  const debut = (...b) => b.every((v, i) => o[i] === v);
  const ascii = (pos, t) => [...t].every((ch, i) => o[pos + i] === ch.charCodeAt(0));
  if (ascii(0, '%PDF-')) return 'application/pdf';
  if (debut(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (debut(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (debut(0x50, 0x4b, 0x03, 0x04)) return 'application/zip';
  return null;
}
const nomDeBase = (n) => { const p = String(n).replace(/\/+$/, '').split('/'); return p[p.length - 1]; };

export default function (s) {
  const db = s.db;
  const gestion = (u) => ['Admin', 'Gestionnaire'].includes(u.Role);
  function demandeDe(id, u) {
    const uid = entier(u.Id);
    if (uid <= 0 || id <= 0) return false;
    const l = db.fetchOne('SELECT UtilisateurId FROM DemandesIntervention WHERE Id = :id', { id });
    return !!l && entier(l.UtilisateurId) === uid;
  }
  function peutLire(u, type, eid) {
    if (gestion(u)) return true;
    const role = u.Role ?? '';
    if (type === 'Demande') return ['Visionneur', 'Technicien'].includes(role) || demandeDe(eid, u);
    const modules = MODULES[type];
    if (!modules) return false;
    if (role === 'Visionneur' || role === 'Technicien') return true;
    if (role === 'Demandeur') { const acces = s.accesLecture(u); return modules.some(m => acces.includes(m)); }
    return false;
  }
  const peutEcrire = (u, type, eid) => gestion(u) || (type === 'Demande' && demandeDe(eid, u));
  function entiteDe(docId) {
    if (docId <= 0) return null;
    const l = db.fetchOne('SELECT EntiteType, EntiteId FROM Documents WHERE Id = :id', { id: docId });
    return l ? { type: String(l.EntiteType ?? ''), id: entier(l.EntiteId) } : null;
  }
  function exigerLecture(u, docId) {
    const e = entiteDe(docId);
    if (!e || !peutLire(u, e.type, e.id)) throw new ErreurApi('Document introuvable.', 404);
    return e;
  }
  function exigerEntite(u, type, eid, ecriture) {
    if (type === '' || !/^[A-Za-z_]{1,40}$/.test(type) || eid <= 0) throw new ErreurApi('Entité invalide.', 400);
    if (!peutLire(u, type, eid)) throw new ErreurApi('Permission insuffisante.', 403);
    if (ecriture && !peutEcrire(u, type, eid)) throw new ErreurApi('Permission insuffisante.', 403);
  }
  function contenu(doc) {
    const sp = String(doc.SharePointUrl ?? '').trim() !== '';
    let mime = String(doc.TypeMime ?? 'application/octet-stream');
    let nom = nomDeBase(String(doc.NomFichier ?? 'fichier').replace(/[\r\n\x00-\x1f\x7f"]/g, '_'));
    if (sp) {
      if (String(doc.Donnees ?? '') === '') throw new ErreurApi("Ce document SharePoint n'a pas de copie dans Larka : ouvrez-le depuis SharePoint.", 404);
      mime = String(doc.CopieLocaleMime ?? '') || mime;
      if (mime === 'application/pdf' && !/\.pdf$/i.test(nom)) nom = (nom.replace(/\.[^.]*$/, '') || 'document') + '.pdf';
    }
    return { nom, mime, bin: decoder64(doc.Donnees, false), sp };
  }
  const donnees = (id) => db.fetchOne('SELECT NomFichier, TypeMime, Donnees, SharePointUrl AS "SharePointUrl", CopieLocaleMime AS "CopieLocaleMime" FROM Documents WHERE Id=:id', { id });

  s.route('documents', (c) => {
    const user = s.requireAuth();
    const type = String(c.q.type ?? ''), eid = entier(c.q.eid);
    if (c.methode === 'GET') {
      exigerEntite(user, type, eid, false);
      return db.fetchAll(
        `SELECT Id,EntiteType,EntiteId,NomFichier,TypeMime,Categorie,Taille,DateAjout,AjoutePar,
         SharePointUrl AS "SharePointUrl", SharePointDriveItemId AS "SharePointDriveItemId", SharePointDriveId AS "SharePointDriveId",
         SharePointSiteId AS "SharePointSiteId", SharePointLastSync AS "SharePointLastSync",
         CopieLocaleMime AS "CopieLocaleMime", CopieLocaleDate AS "CopieLocaleDate", CopieLocalePar AS "CopieLocalePar"
         FROM Documents WHERE EntiteType=:t AND EntiteId=:id ORDER BY DateAjout DESC`, { t: type, id: eid });
    }
    if (c.methode === 'DELETE') {
      if (!c.id || c.id <= 0) throw new ErreurApi('Identifiant invalide.', 400);
      const e = exigerLecture(user, c.id);
      if (!peutEcrire(user, e.type, e.id)) throw new ErreurApi('Permission insuffisante.', 403);
      db.execute('DELETE FROM Documents WHERE Id=:id', { id: c.id });
      return 'OK';
    }
    if (c.methode === 'POST') {
      exigerEntite(user, type, eid, true);
      const b = c.body();
      const cat = b.categorie ?? 'autre', mime = b.mime ?? 'application/octet-stream', data = b.data ?? '';
      let nom = nomDeBase(String(b.nom ?? 'fichier').replace(/[\r\n\x00-\x1f\x7f"<>/\\]/g, '_'));
      if (nom === '' || nom === '.' || nom === '..') nom = 'fichier';
      if (new TextEncoder().encode(nom).length > 200) nom = new TextDecoder().decode(new TextEncoder().encode(nom).subarray(0, 200)).replace(/�+$/, '');
      if (!MIME_AUTORISES.includes(mime)) throw new ErreurApi(`Type de fichier non autorisé : ${mime}.`, 415);
      const octets = decoder64(data, true);
      if (!octets) throw new ErreurApi('Données base64 invalides.', 400);
      const detecte = signature(octets);
      if (String(mime).toLowerCase().includes('svg')) throw new ErreurApi('Type SVG refusé pour des raisons de sécurité (XSS).', 415);
      if (EN_LIGNE.includes(String(mime).toLowerCase()) && detecte !== null && detecte !== mime)
        throw new ErreurApi(`Le contenu du fichier ne correspond pas au type annoncé (${mime} / détecté: ${detecte}).`, 415);
      if (entier(db.valeur('SELECT COUNT(*) FROM Documents WHERE EntiteType=:t AND EntiteId=:id AND Categorie=:cat', { t: type, id: eid, cat })) >= MAX_PAR_CATEGORIE)
        throw new ErreurApi(`Limite de ${MAX_PAR_CATEGORIE} fichiers ${cat} atteinte.`, 400);
      if (octets.length > TAILLE_MAX_MO * 1024 * 1024) throw new ErreurApi(`Fichier trop volumineux (max ${TAILLE_MAX_MO} Mo).`, 413);
      db.execute('INSERT INTO Documents (EntiteType,EntiteId,NomFichier,TypeMime,Categorie,Taille,Donnees,DateAjout,AjoutePar) VALUES (:t,:eid,:nom,:mime,:cat,:taille,:data,:date,:login)',
        { t: type, eid, nom, mime, cat, taille: octets.length, data, date: maintenant(), login: user.Login });
      return { id: db.lastId() };
    }
    return NON_TRAITE;
  });

  s.route('document_download', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    if (!c.id || c.id <= 0) throw new ErreurApi('Identifiant invalide.', 400);
    exigerLecture(user, c.id);
    const doc = donnees(c.id);
    if (!doc) throw new ErreurApi('Document introuvable.', 404);
    const x = contenu(doc);
    if (x.sp && s.getConfig('sharepoint_lecture_seule') === '1') throw new ErreurApi('Téléchargement désactivé : ces documents sont en consultation seule.', 403);
    return new ReponseBrute(x.bin, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${x.nom}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
  });

  s.route('document_preview', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth();
    if (!c.id || c.id <= 0) throw new ErreurApi('Identifiant invalide.', 400);
    exigerLecture(user, c.id);
    const doc = donnees(c.id);
    if (!doc) throw new ErreurApi('Document introuvable.', 404);
    const x = contenu(doc);
    const lectureSeule = x.sp && s.getConfig('sharepoint_lecture_seule') === '1';
    const affichable = EN_LIGNE.includes(x.mime.toLowerCase());
    if (lectureSeule && !affichable) throw new ErreurApi('Téléchargement désactivé : ces documents sont en consultation seule.', 403);
    const entetes = affichable
      ? { 'content-type': x.mime, 'content-disposition': `inline; filename="${x.nom}"`, 'cache-control': lectureSeule ? 'no-store, no-cache, must-revalidate' : 'private, max-age=3600' }
      : { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${x.nom}"` };
    entetes['x-content-type-options'] = 'nosniff';
    return new ReponseBrute(x.bin, entetes);
  });
}

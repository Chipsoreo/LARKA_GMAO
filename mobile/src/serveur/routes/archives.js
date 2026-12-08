// Porte api/routes/archives.php : boîtes, dossiers, recherche, bordereaux.
import { ErreurApi, ReponseBrute, NON_TRAITE, maintenant, entier, vide } from '../noyau.js';

const LECT = ['Admin', 'Gestionnaire', 'Visionneur'];
const GEST = ['Admin', 'Gestionnaire'];
const n = (v) => (v === undefined ? null : v);
const MIMES_SURS = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/msword', 'text/csv'];

export default function (s) {
  const db = s.db;

  const boite = (d) => [d.numeroBoite, n(d.service), n(d.agentResponsable), n(d.dateVersement), n(d.nombreBoites), n(d.numeroVersement), n(d.datesExtremes),
    n(d.localisation), n(d.anneeRevision), n(d.batiment), n(d.emplacement), n(d.dua), n(d.sortFinal), n(d.periode), n(d.dureeArchivage),
    n(d.description), d.statut ?? 'Active', n(d.codeBarre)];
  s.route('archives_boites', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') return db.fetchAll('SELECT * FROM ArchivesBoite ORDER BY NumeroBoite');
    s.requireRole(user, GEST);
    const t = maintenant();
    if (c.methode === 'POST' || c.methode === 'PUT') {
      const d = c.body();
      if (d.numeroBoite === undefined || d.numeroBoite === null) throw new ErreurApi('Numéro de boîte requis.');
      if (c.methode === 'POST') {
        db.execute(`INSERT INTO ArchivesBoite
          (NumeroBoite,Service,AgentResponsable,DateVersement,NombreBoites,NumeroVersement,DatesExtremes,Localisation,AnneeRevision,
           Batiment,Emplacement,DUA,SortFinal,Periode,DureeArchivage,Description,Statut,CodeBarre,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [...boite(d), t, user.Login, t, user.Login]);
        return { id: db.lastId() };
      }
      db.execute(`UPDATE ArchivesBoite SET
        NumeroBoite=?,Service=?,AgentResponsable=?,DateVersement=?,NombreBoites=?,NumeroVersement=?,DatesExtremes=?,Localisation=?,AnneeRevision=?,
        Batiment=?,Emplacement=?,DUA=?,SortFinal=?,Periode=?,DureeArchivage=?,Description=?,Statut=?,CodeBarre=?,UpdatedAt=?,UpdatedBy=?
        WHERE Id=?`, [...boite(d), t, user.Login, c.id]);
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      db.transaction(() => { db.execute('DELETE FROM ArchivesDossier WHERE BoiteId=?', [c.id]); db.execute('DELETE FROM ArchivesBoite WHERE Id=?', [c.id]); });
      return 'OK';
    }
    return NON_TRAITE;
  });

  const dossier = (d) => [n(d.boiteId), n(d.numeroBoite), n(d.numeroDossier), n(d.nomPrenom), n(d.commune), n(d.departement), n(d.service),
    n(d.annee), n(d.mois), n(d.jour), n(d.numeroMandat), n(d.periode), n(d.dua), n(d.sortFinal), n(d.dureeArchivage), n(d.description),
    n(d.emplacement), n(d.dateSolde), n(d.codeBarre), d.statut ?? 'Archive', n(d.typeDemande)];
  s.route('archives_dossiers', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') return db.fetchAll('SELECT * FROM ArchivesDossier ORDER BY CreatedAt DESC, Id DESC');
    s.requireRole(user, GEST);
    const t = maintenant();
    if (c.methode === 'POST') {
      db.execute(`INSERT INTO ArchivesDossier
        (BoiteId,NumeroBoite,NumeroDossier,NomPrenom,Commune,Departement,Service,Annee,Mois,Jour,
         NumeroMandat,Periode,DUA,SortFinal,DureeArchivage,Description,Emplacement,DateSolde,CodeBarre,Statut,TypeDemande,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [...dossier(c.body()), t, user.Login, t, user.Login]);
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') {
      db.execute(`UPDATE ArchivesDossier SET
        BoiteId=?,NumeroBoite=?,NumeroDossier=?,NomPrenom=?,Commune=?,Departement=?,Service=?,
        Annee=?,Mois=?,Jour=?,NumeroMandat=?,Periode=?,DUA=?,SortFinal=?,DureeArchivage=?,
        Description=?,Emplacement=?,DateSolde=?,CodeBarre=?,Statut=?,TypeDemande=?,UpdatedAt=?,UpdatedBy=?
        WHERE Id=?`, [...dossier(c.body()), t, user.Login, c.id]);
      return 'OK';
    }
    if (c.methode === 'DELETE') { db.execute('DELETE FROM ArchivesDossier WHERE Id=?', [c.id]); return 'OK'; }
    return NON_TRAITE;
  });

  const FILTRES = [['annee', 'Annee', 0], ['mois', 'Mois', 0], ['jour', 'Jour', 0], ['numeroBoite', 'NumeroBoite', 1], ['numeroDossier', 'NumeroDossier', 1],
    ['nomPrenom', 'NomPrenom', 1], ['commune', 'Commune', 1], ['departement', 'Departement', 1], ['service', 'Service', 1], ['numeroMandat', 'NumeroMandat', 1],
    ['periode', 'Periode', 1], ['dureeArchivage', 'DureeArchivage', 0], ['sortFinal', 'SortFinal', 0], ['dua', 'DUA', 1], ['description', 'Description', 1],
    ['emplacement', 'Emplacement', 1], ['codeBarre', 'CodeBarre', 0], ['statut', 'Statut', 0]];
  s.route('archives_recherche', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, LECT);
    const ou = ['1=1'], p = [];
    for (const [cle, col, partiel] of FILTRES) {
      const v = c.q[cle];
      if (vide(v)) continue;
      ou.push(partiel ? `${col} LIKE ?` : `${col} = ?`); p.push(partiel ? `%${v}%` : v);
    }
    return db.fetchAll(`SELECT * FROM ArchivesDossier WHERE ${ou.join(' AND ')} ORDER BY Annee DESC, NumeroDossier, Id LIMIT 500`, p);
  });

  s.route('archives_bordereaux', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') return db.fetchAll('SELECT Id,Type,Numero,DateBordereau,Service,Statut,Localisation,BoiteId,Description,NomFichier,TypeMime,Taille,CreatedAt,CreatedBy FROM ArchivesBordereau ORDER BY DateBordereau DESC');
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      const d = c.body();
      if (d.type === undefined || d.type === null) throw new ErreurApi('Type requis.');
      db.execute(`INSERT INTO ArchivesBordereau (Type,Numero,DateBordereau,Service,Statut,Localisation,BoiteId,Description,NomFichier,TypeMime,Taille,Donnees,CreatedAt,CreatedBy)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [d.type, n(d.numero), n(d.dateBordereau), n(d.service), (d.statut ?? '') !== '' ? String(d.statut) : 'Attente Archivage',
          ['nous', 'presta', 'boite'].includes(d.localisation) ? d.localisation : null, !vide(d.boiteId) ? entier(d.boiteId) : null,
          n(d.description), n(d.nomFichier), n(d.typeMime), d.taille ?? 0, n(d.donnees), maintenant(), user.Login]);
      return { id: db.lastId() };
    }
    if (c.methode === 'DELETE') { db.execute('DELETE FROM ArchivesBordereau WHERE Id=?', [c.id]); return 'OK'; }
    return NON_TRAITE;
  });

  s.route('archives_bordereau_download', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, LECT);
    const doc = db.fetchOne('SELECT * FROM ArchivesBordereau WHERE Id=?', [c.id]);
    if (!doc) throw new ErreurApi('Bordereau introuvable.', 404);
    const mime = String(doc.TypeMime ?? '').toLowerCase();
    const parties = String(doc.NomFichier || 'bordereau').replace(/[\r\n\x00-\x1f\x7f"<>/\\]/g, '_').split('/');
    const nom = parties[parties.length - 1] || 'bordereau';
    let octets;
    try { const bin = atob(String(doc.Donnees ?? '').replace(/[^A-Za-z0-9+/]/g, '')); octets = Uint8Array.from(bin, ch => ch.charCodeAt(0)); } catch (_) { octets = new Uint8Array(0); }
    return new ReponseBrute(octets, { 'content-type': MIMES_SURS.includes(mime) ? mime : 'application/octet-stream', 'content-disposition': `attachment; filename="${nom}"`, 'x-content-type-options': 'nosniff' });
  });
}

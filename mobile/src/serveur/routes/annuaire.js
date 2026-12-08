// Larka mobile — annuaire cartographié (api/routes/annuaire.php) : plans d'étage en lecture
// seule avec les personnes rattachées aux points. Ouvert aux Admin / Gestionnaire / Visionneur,
// et aux autres rôles quand « plans_demandeur_actif » vaut '1'.
// Présence et agenda Microsoft (Graph) : sans objet dans l'app — même réponse qu'un serveur
// où la présence n'est pas activée.
import { ErreurApi } from '../noyau.js';
import { configuration } from './plans.js';
import { intPhp } from '../outils/php.js';

const GERANTS = ['Admin', 'Gestionnaire', 'Visionneur'];

export default function annuaire(s) {
  const db = s.db;
  const actif = () => configuration(db, 'plans_demandeur_actif') === '1';
  function garde() {
    const user = s.requireAuth();
    if (GERANTS.includes(user.Role ?? '')) return user;
    if (!actif()) throw new ErreurApi('Module Plans non activé pour votre profil.', 403);
    return user;
  }
  const lecture = (c) => { if (c.methode !== 'GET') throw new ErreurApi('Méthode non supportée', 405); };

  s.route('annuaire_status', () => {
    const user = s.requireAuth();
    const a = actif();
    return { actif: a, canView: GERANTS.includes(user.Role ?? '') || a };
  });
  s.route('annuaire_batiments', (c) => {
    garde(); lecture(c);
    return db.fetchAll('SELECT Id, Nom, Adresse, Couleur FROM PlanBatiments ORDER BY Nom');
  });
  s.route('annuaire_etages', (c) => {
    garde(); lecture(c);
    const b = intPhp(c.q.batiment_id ?? 0);
    return b ? db.fetchAll('SELECT * FROM PlanEtages WHERE BatimentId=? ORDER BY Niveau, Nom', [b]) : db.fetchAll('SELECT * FROM PlanEtages ORDER BY BatimentId, Niveau, Nom');
  });
  s.route('annuaire_textes', (c) => {
    garde(); lecture(c);
    const e = intPhp(c.q.etage_id ?? 0);
    if (e <= 0) throw new ErreurApi('etage_id invalide');
    return db.fetchAll("SELECT Id, Nom, Coords, Couleur, SousType, Calque FROM PlanElements WHERE EtageId=? AND TypeElement='texte' AND AfficherAnnuaire=1", [e]);
  });
  s.route('annuaire_points', (c) => {
    garde(); lecture(c);
    const e = intPhp(c.q.etage_id ?? 0);
    if (e <= 0) throw new ErreurApi('etage_id invalide');
    const points = db.fetchAll(`SELECT Id, Nom, Coords, Couleur, Icone, SousType, Calque, RefUtilisateurId, PersonneData FROM PlanElements
      WHERE EtageId=? AND TypeElement='point' AND (RefUtilisateurId IS NOT NULL OR (PersonneData IS NOT NULL AND PersonneData <> ''))`, [e]);
    const ids = [...new Set(points.map(p => intPhp(p.RefUtilisateurId ?? 0)).filter(x => x > 0))];
    const fiches = {};
    if (ids.length) {
      for (const u of db.fetchAll(`SELECT Id, Nom, Prenom, Service, Poste, Email, Tel, TelPro, TelMobile, OfficeLocation, PhotoUrl, PartagePresencePlan, MasquerPresence, MicrosoftId
        FROM Utilisateurs WHERE (Actif IS NULL OR Actif <> 0) AND Id IN (${ids.map(() => '?').join(',')})`, ids)) fiches[intPhp(u.Id)] = u;
    }
    const out = [];
    for (const p of points) {
      const uid = intPhp(p.RefUtilisateurId ?? 0);
      let u = null;
      if (uid > 0) u = fiches[uid] ?? null;
      else if (p.PersonneData !== null && p.PersonneData !== '' && p.PersonneData !== '0') {
        let m = null; try { m = JSON.parse(p.PersonneData); } catch (_) { m = null; }
        if (m !== null && typeof m === 'object') {
          const v = (k) => m[k] ?? '';
          u = { Id: null, Nom: v('Nom'), Prenom: v('Prenom'), Service: v('Service'), Poste: v('Poste'), Email: v('Email'), Tel: v('Tel'), TelPro: v('TelPro'),
            TelMobile: v('TelMobile'), OfficeLocation: v('OfficeLocation'), PhotoUrl: '', PartagePresencePlan: 0, Manuel: true };
        }
      }
      if (!u) continue;
      out.push({ ElementId: intPhp(p.Id), Coords: p.Coords ?? null, Couleur: p.Couleur ?? '#2b7be6', Icone: p.Icone ?? 'pin', PointNom: p.Nom ?? '', Categorie: p.SousType ?? '', user: u });
    }
    return out;
  });
  s.route('annuaire_consent', (c) => {
    const user = s.requireAuth();
    if (c.methode === 'GET') {
      const l = db.fetchOne('SELECT MasquerPresence FROM Utilisateurs WHERE Id=?', [user.Id]);
      return { partage: intPhp(l?.MasquerPresence ?? 0) ? 0 : 1 };
    }
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    const b = c.body() || {}, v = b.partage;
    const partage = !(v === undefined || v === null || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && !v.length)) ? 1 : 0;
    db.execute('UPDATE Utilisateurs SET MasquerPresence=? WHERE Id=?', [partage ? 0 : 1, user.Id]);
    return { partage };
  });
  s.route('annuaire_presence', (c) => {
    garde();
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    return { enabled: false, available: false, reason: 'disabled', presences: [] };
  });
  s.route('annuaire_agenda', (c) => {
    garde();
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée', 405);
    return { enabled: false, available: false, reason: 'disabled', slots: [] };
  });
}

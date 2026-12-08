// Larka mobile — réseaux de chaleur et Base Carbone ADEME (api/routes/energie.php) :
//   energie_recherche_reseau (recherche locale, après mise à jour des réseaux courants)
//   energie_import_reseau    (saisie manuelle ou CSV lu par l'écran)
//   energie_proxy_ademe      (recherche dans la Base Carbone : appel direct depuis l'app si elle est en ligne)
import { ErreurApi } from '../noyau.js';
import { floatPhp } from '../outils/php.js';

// Arrêté du 11 avril 2025 (DPE), annexe 7 — données 2023 : CO₂ et CO₂ ACV en g/kWh, taux EnR&R en %.
const RESEAUX = [
  ['7501C', 'CPCU', 'Paris', 'CPCU (Engie)', 127, 149, 56], ['7502C', 'Réseau de froid Climespace', 'Paris', 'Climespace (Engie)', null, null, null],
  ['6915C', 'Réseau Centre Métropole', 'Lyon', 'Dalkia', 68, 95, 72], ['6916C', 'Réseau Lyon Confluence', 'Lyon', 'Dalkia', 24, 51, 90],
  ['1318C', 'Réseau de Marseille', 'Marseille', 'Dalkia', 98, 125, 65], ['3101C', 'Réseau du Mirail', 'Toulouse', 'Eneriance (Coriance)', 22, 49, 99],
  ['3103C', 'Réseau de Blagnac (Ritouret)', 'Blagnac', 'Blagnac Énergies Vertes (Véolia)', 78, 105, 76],
  ['3112C', 'Réseau Plaine Campus', 'Toulouse', 'Toulouse Énergie Durable (Dalkia)', 58, 85, 70], ['3113C', 'Réseau Toulouse Nord-Est', 'Toulouse', '—', null, null, null],
  ['4420C', 'Réseau Nantes', 'Nantes', 'Idex', 52, 79, 80], ['3323C', 'Réseau Bordeaux Mériadeck', 'Bordeaux', 'Régaz-Bordeaux', 48, 75, 83],
  ['6718C', 'Réseau Strasbourg', 'Strasbourg', 'R-CUA', 58, 85, 77], ['3529C', 'Réseau Rennes', 'Rennes', 'Engie Réseaux', 49, 76, 82],
  ['5906C', 'Réseau Lille', 'Lille', 'Dalkia', 104, 131, 62], ['0613C', 'Réseau Nice', 'Nice', 'Dalkia', 182, 209, 22],
  ['3818C', 'Réseau Grenoble', 'Grenoble', 'CCIAG', 30, 57, 88], ['2116C', 'Réseau Dijon', 'Dijon', 'Sodien', 45, 72, 84],
  ['7614C', 'Réseau Rouen', 'Rouen', 'Dalkia', 108, 135, 60], ['4918C', 'Réseau Angers', 'Angers', 'Alter Energies', 28, 55, 90],
  ['3725C', 'Réseau Tours', 'Tours', 'Cofely', 68, 95, 73], ['5107C', 'Réseau Reims', 'Reims', 'Coriance', 53, 80, 79],
  ['8001C', 'Réseau Amiens', 'Amiens', 'Amiens Energies', 32, 59, 87], ['5720C', 'Réseau Metz', 'Metz', 'UEM', 52, 79, 81],
  ['6306C', 'Réseau Clermont-Ferrand', 'Clermont-Ferrand', 'Dalkia', 76, 103, 70], ['2506C', 'Réseau Besançon', 'Besançon', 'Dalkia', 44, 71, 85],
  ['8710C', 'Réseau Limoges', 'Limoges', 'Dalkia', 38, 65, 86], ['1411C', 'Réseau Caen', 'Caen', 'Dalkia', 120, 147, 55],
  ['4512C', 'Réseau Orléans', 'Orléans', 'Orléans Énergie', 56, 83, 78], ['7208C', 'Réseau Le Mans', 'Le Mans', 'Setram Énergie', 35, 62, 87],
  ['9201C', 'Réseau Boulogne-Billancourt', 'Boulogne-Billancourt', 'Idex', 62, 89, 76], ['9303C', 'Réseau Bobigny', 'Bobigny', 'Dalkia', 58, 85, 78],
  ['9403C', 'Réseau Créteil', 'Créteil', 'Dalkia', 25, 52, 91], ['9105C', 'Réseau Évry', 'Évry', 'Dalkia', 47, 74, 83],
  ['9505C', 'Réseau Cergy-Pontoise', 'Cergy', 'Dalkia', 64, 91, 75], ['9202C', 'Réseau Issy-les-Moulineaux', 'Issy-les-Moulineaux', 'IDEX', 44, 71, 84],
  ['9302C', 'Réseau Saint-Denis', 'Saint-Denis', 'Engie', 86, 113, 67], ['9402C', 'Réseau Vitry-sur-Seine', 'Vitry-sur-Seine', 'SEMHACH', 30, 57, 89],
  ['9404C', 'Réseau Ivry-sur-Seine', 'Ivry-sur-Seine', 'CPCU', 82, 109, 68], ['7803C', 'Réseau Versailles', 'Versailles', 'Dalkia', 98, 125, 63],
  ['0000C', 'Autres réseaux de chaleur (défaut)', 'France', '—', 183, 210, 50],
];
const ou = (v, d) => (v === undefined || v === null ? d : v);
/** Valeur liée telle que PDO la reçoit d'un corps JSON (un tableau devient « Array »). */
const lien = (v) => (v === undefined || v === null ? null : typeof v === 'object' ? 'Array' : v);

export default function reseauxChaleur(s) {
  const db = s.db;
  function upsert(d) {
    const id = ou(d.idReseau, '');
    const l = db.fetchOne('SELECT Id FROM ReseauChaleur WHERE IdReseau=?', [lien(id)]);
    const v = [lien(d.nom), lien(d.commune), lien(d.gestionnaire), lien(d.co2), lien(d.co2acv), lien(d.tauxEnRR)];
    if (l) db.execute('UPDATE ReseauChaleur SET Nom=?,Commune=?,Gestionnaire=?,CO2=?,CO2ACV=?,TauxEnRR=?,DateMaj=CURRENT_TIMESTAMP WHERE Id=?', [...v, l.Id]);
    else db.execute('INSERT INTO ReseauChaleur (IdReseau,Nom,Commune,Gestionnaire,CO2,CO2ACV,TauxEnRR) VALUES (?,?,?,?,?,?,?)', [lien(id), ...v]);
  }

  s.route('energie_recherche_reseau', (c) => {
    const user = s.requireAuth();
    s.requireLecture(user, ['Admin', 'Gestionnaire', 'Visionneur'], 'energie');
    const q = String(c.q.q ?? '');
    if (new TextEncoder().encode(q).length < 2) throw new ErreurApi('Recherche trop courte (min 2 caractères).');
    db.transaction(() => { for (const r of RESEAUX) upsert({ idReseau: r[0], nom: r[1], commune: r[2], gestionnaire: r[3], co2: r[4], co2acv: r[5], tauxEnRR: r[6] }); });
    const motif = '%' + q + '%';
    const reel = (v) => (v === null || v === undefined ? null : floatPhp(v));
    return db.fetchAll('SELECT * FROM ReseauChaleur WHERE Nom LIKE ? OR Commune LIKE ? OR IdReseau LIKE ? OR Gestionnaire LIKE ? ORDER BY Commune, Nom LIMIT 50', [motif, motif, motif, motif])
      .map(r => ({ id_reseau: r.IdReseau ?? '', nom: r.Nom ?? '', commune: r.Commune ?? '', gestionnaire: r.Gestionnaire ?? '', co2: reel(r.CO2), co2_acv: reel(r.CO2ACV), taux_enrr: reel(r.TauxEnRR) }));
  });

  s.route('energie_import_reseau', (c) => {
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode non supportée : cette action modifie des données (POST requis).', 405);
    const b = c.body() || {}, r0 = b.reseaux;
    const liste = r0 && typeof r0 === 'object' ? (Array.isArray(r0) ? r0 : Object.values(r0)) : [];
    if (!liste.length || !r0 || typeof r0 !== 'object') throw new ErreurApi('Aucun réseau à importer.');
    let n = 0;
    db.transaction(() => {
      for (const r of liste) {
        const x = r && typeof r === 'object' ? r : {};
        const id = ou(x.idReseau, ou(x.id_reseau, ''));
        if (id === '' || id === '0' || id === 0 || id === false || (Array.isArray(id) && !id.length)) continue;
        upsert({ idReseau: id, nom: x.nom, commune: x.commune, gestionnaire: x.gestionnaire, co2: x.co2, co2acv: ou(x.co2_acv, x.co2acv), tauxEnRR: ou(x.taux_enrr, x.tauxEnRR) });
        n++;
      }
    });
    return { imported: n };
  });

  s.route('energie_proxy_ademe', async (c) => {
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    const q = String(c.q.q ?? ''), qs = String(c.q.qs ?? '');
    let taille = parseInt(c.q.size ?? 20, 10) || 0;
    if (taille > 50) taille = 50;
    const p = new URLSearchParams({ size: String(taille), select: ["Identifiant_de_l'élément", 'Nom_base_français', 'Nom_attribut_français', 'Nom_frontière_français', 'Unité_français',
      'Total_poste_non_décomposé', 'CO2f', 'CH4f', 'N2O', "Statut_de_l'élément", 'Type_Ligne', 'Structure', 'Localisation_géographique', 'Incertitude'].join(',') });
    if (qs !== '' && qs !== '0') p.set('qs', qs);
    else if (q !== '' && q !== '0') { p.set('q', q); p.set('q_mode', 'simple'); }
    let texte;
    try {
      const ctrl = new AbortController(), minuterie = setTimeout(() => ctrl.abort(), 15000);
      try {
        const r = await fetch('https://data.ademe.fr/data-fair/api/v1/datasets/base-carboner/lines?' + p, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
        texte = await r.text();
      } finally { clearTimeout(minuterie); }
    } catch (_) { throw new ErreurApi('Impossible de contacter l\'API ADEME (data.ademe.fr).'); }
    let data;
    try { data = JSON.parse(texte); } catch (_) { data = null; }
    if (data === null) throw new ErreurApi('Réponse ADEME invalide.');
    return data;
  });
}

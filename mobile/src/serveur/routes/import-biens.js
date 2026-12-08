// Larka mobile — import de biens / équipements en masse (api/routes/inventaire.php, « import_biens ») :
// le fichier Excel / CSV est lu par l'écran, qui envoie les lignes ; ici l'analyse (aperçu « dryRun »),
// la création des valeurs de listes et des cases complémentaires, puis l'import ligne par ligne.
import { ErreurApi, aujourdhui } from '../noyau.js';

/** strtolower de PHP 8 : ASCII seulement. */
const minuscules = (s) => String(s).replace(/[A-Z]/g, (c) => c.toLowerCase());
const trim = (s) => String(s).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
/** (string)$v pour une valeur venue du JSON. */
const chaine = (v) => (v === null || v === undefined || v === false ? '' : v === true ? '1' : typeof v === 'object' ? 'Array' : String(v));
const ou = (v, d) => (v === undefined || v === null ? d : v);
const vide = (v) => v === undefined || v === null || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const mbSub = (s, n) => [...s].slice(0, n).join('');
const z2 = (n) => String(n).padStart(2, '0');

function checkdate(m, d, y) {
  if (m < 1 || m > 12 || d < 1 || y < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}
/** Dates réelles seulement (ISO, française, numéro de série Excel, « 10 janvier 2020 »), sinon null. */
export function lireDate(v) {
  if (vide(v)) return null;
  const s = trim(chaine(v));
  if (s === '' || s === '0' || s === 'null' || s === 'NULL') return null;
  const ok = (y, mo, d) => {
    y = parseInt(y, 10) || 0; mo = parseInt(mo, 10) || 0; d = parseInt(d, 10) || 0;
    if (y < 100) y += y < 50 ? 2000 : 1900;
    return y >= 1900 && y <= 2100 && checkdate(mo, d, y) ? `${String(y).padStart(4, '0')}-${z2(mo)}-${z2(d)}` : null;
  };
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) return ok(m[1], m[2], m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?!\d)/.exec(s);
  if (m) return ok(m[3], m[2], m[1]);
  if (/^\d{5}(\.\d+)?$/.test(s) && parseFloat(s) > 20000 && parseFloat(s) < 80000) {
    // round() de PHP : à l'écart de zéro pour les demis.
    const x = (parseFloat(s) - 25569) * 86400, r = Math.sign(x) * Math.round(Math.abs(x));
    return new Date(r * 1000).toISOString().slice(0, 10);
  }
  const MOIS = [['janv', 1], ['jan', 1], ['fevr', 2], ['fev', 2], ['feb', 2], ['mars', 3], ['mar', 3], ['avr', 4], ['apr', 4], ['mai', 5], ['may', 5], ['juin', 6], ['jun', 6],
    ['juil', 7], ['jul', 7], ['aout', 8], ['aug', 8], ['sept', 9], ['sep', 9], ['oct', 10], ['nov', 11], ['dec', 12]];
  const n = minuscules(s.replace(/[éè]/g, 'e').replace(/û/g, 'u').replace(/É/g, 'e').replace(/Û/g, 'u'));
  m = /^(?:(\d{1,2})(?:er)?\s+)?([a-z]{3,9})\.?\s+(\d{4})$/.exec(n);
  if (m) for (const [k, no] of MOIS) if (m[2].startsWith(k)) return ok(m[3], no, m[1] !== undefined && m[1] !== '' ? m[1] : 1);
  return null;
}
/** Montants : séparateurs de milliers et décimale reconnus ; null = présent mais illisible. */
export function lireNombre(v) {
  if (v === null || v === undefined || v === '' || v === false) return 0;
  if (typeof v === 'number') return v;
  let s = trim(chaine(v));
  if (s === '' || s === '-') return 0;
  let neg = false;
  const p = /^\((.*)\)$/s.exec(s);
  if (p) { neg = true; s = p[1]; }
  s = s.replace(/[\s   '’]|€|eur(os?)?|ht|ttc/giu, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (s === '' || !/^[0-9.,]+$/.test(s)) return null;
  const pt = s.lastIndexOf('.'), vg = s.lastIndexOf(',');
  if (pt >= 0 && vg >= 0) {
    const dec = pt > vg ? '.' : ',';
    s = s.split(dec === '.' ? ',' : '.').join('').replace(/,/g, '.');
  } else if (vg >= 0) {
    s = s.split(',').length - 1 > 1 ? s.replace(/,/g, '') : s.replace(/,/g, '.');
  } else if (pt >= 0 && s.split('.').length - 1 > 1) {
    s = s.replace(/\./g, '');
  }
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  return neg ? -parseFloat(s) : parseFloat(s);
}
const nombre = (v) => { const n = lireNombre(v); return n === null ? 0 : n; };
const nettoyer = (v) => {
  if (v === null || v === undefined) return '';
  const s = trim(chaine(v)), m = /^(\d+)\.0+$/.exec(s);
  return m ? m[1] : s;
};

const MOTS_EQUIP = ['cvc', 'plomberie', 'plomb', 'electricite', 'elec', 'ssi', 'incendie', 'chauffage', 'climatisation', 'ventilation', 'clim', 'sanitaire', 'ascenseur',
  'serrurerie', 'menuiserie', 'toiture', 'eclairage', 'extincteur', 'detection', 'alarme', 'cloture', 'voirie', 'gaz', 'reseau eau'];
const TYPES_CASES = ['texte', 'texte_long', 'date', 'nombre'];
const CLES_CHAMPS = {
  biens: ['numero', 'famille', 'sousFamille', 'statut', 'numeroSerie', 'etat', 'dateCommande', 'dateLivraison', 'prix', 'infoProduit', 'batiment', 'etage', 'numeroBureau',
    'nomPrenom', 'affecteUserId', 'commentaireSortie', 'dateSortie'],
  equipements: ['numero', 'famille', 'sousFamille', 'statut', 'numeroSerie', 'etat', 'dateCommande', 'dateLivraison', 'dateInstallation', 'prix', 'infoProduit', 'marque',
    'modele', 'fournisseur', 'batiment', 'etage', 'numeroBureau', 'nomPrenom', 'observations', 'commentaireSortie', 'dateSortie'],
};

/**
 * @param aides { ajouterBien(d, login), modifierBien(id, d, login), ajouterEquipement, modifierEquipement, definitionsCases(cible),
 *                enregistrerCases(cible, defs), valeursCases(cible, id, vals) }
 */
export function brancherImportBiens(s, aides) {
  const db = s.db;
  s.route('import_biens', (c) => {
    const user = s.requireAuth();
    s.requireRole(user, ['Admin', 'Gestionnaire']);
    if (c.methode !== 'POST') throw new ErreurApi('Méthode invalide.', 405);
    const corps = c.body() || {};
    const dryRun = !vide(corps.dryRun);
    let cible = ou(corps.target, 'biens');
    if (!['biens', 'equipements', 'auto'].includes(cible)) cible = 'biens';
    const items = ou(corps.biens, []);
    if (!items || typeof items !== 'object') throw new ErreurApi('Format invalide : items doit être un tableau.');
    // Tableau PHP : une liste, ou un objet décodé (clés gardées pour l'index des lignes).
    const entrees = Array.isArray(items) ? items.map((b, i) => [i, b]) : Object.entries(items).map(([k, b]) => [/^\d+$/.test(k) ? Number(k) : k, b]);
    if (entrees.length > 10000) throw new ErreurApi('Trop d\'enregistrements (max 10000 par import — découpez en lots).');

    const cats = cible === 'equipements' ? ['FamilleEquipement', 'SousFamilleEquipement', 'StatutEquipement', 'EtatAsset', 'Batiment']
      : cible === 'auto' ? ['FamilleBien', 'SousFamilleBien', 'StatutBien', 'FamilleEquipement', 'SousFamilleEquipement', 'StatutEquipement', 'EtatAsset', 'Batiment']
        : ['FamilleBien', 'SousFamilleBien', 'StatutBien', 'EtatAsset', 'Batiment'];

    // ── Phase 1 : l'existant ──
    const existBiens = {}, existEquips = {};
    if (cible === 'equipements' || cible === 'auto') for (const r of db.fetchAll('SELECT Id, Numero FROM Equipements WHERE DateSuppression IS NULL ORDER BY Numero')) if (!vide(r.Numero)) existEquips[minuscules(trim(r.Numero))] = Number(r.Id);
    if (cible === 'biens' || cible === 'auto') for (const r of db.fetchAll('SELECT Id, Numero FROM Biens WHERE DateSuppression IS NULL ORDER BY Numero')) if (!vide(r.Numero)) existBiens[minuscules(trim(r.Numero))] = Number(r.Id);
    const dicoDe = (tg) => (cible === 'auto' ? (tg === 'equipements' ? existEquips : existBiens) : cible === 'equipements' ? existEquips : existBiens);
    const listes = {};
    for (const cat of cats) {
      listes[cat] = {};
      for (const r of db.fetchAll('SELECT * FROM Listes WHERE Categorie = ? AND Actif = 1 ORDER BY Ordre, Valeur', [cat])) listes[cat][minuscules(trim(r.Valeur))] = r.Valeur;
    }

    // ── Phase 2 : analyse ──
    const erreurs = [], avert = [];
    const DATES = { dateCommande: 'Date commande', dateLivraison: 'Date livraison', dateInstallation: 'Date installation', dateSortie: 'Date de sortie' };
    const NOMBRES = { prix: 'Prix', _AmortCum: 'Amortissements cumulés', _VNC: 'VNC' };
    let suffixes = 0;
    const aAjouter = Object.fromEntries(cats.map(k => [k, []])), vus = Object.fromEntries(cats.map(k => [k, {}]));
    let aCreer = [], aMaj = [], aIgnorer = [];
    const biens = new Map(entrees.map(([i, b]) => [i, b && typeof b === 'object' ? { ...b } : {}]));

    for (const [i, b0] of entrees) {
      const b = b0 && typeof b0 === 'object' ? b0 : {};
      const ligne = ou(b._row, typeof i === 'number' ? i + 2 : i + '2');
      const item = biens.get(i);
      let numero = trim(chaine(ou(b.numero, '')));
      const m0 = /^(\d+)\.0+$/.exec(numero); if (m0) numero = m0[1];
      item.numero = numero;
      for (const f of ['_NumeroImmo', '_BC']) { let v = trim(chaine(ou(b[f], ''))); const m2 = /^(\d+)\.0+$/.exec(v); if (m2) v = m2[1]; item[f] = v; }
      if (numero === '') { erreurs.push({ row: ligne, champ: 'N°', message: 'N° vide : ligne ignorée' }); continue; }
      if ([...numero].length > 100) { erreurs.push({ row: ligne, numero: mbSub(numero, 40) + '…', champ: 'N°', message: 'N° trop long (100 caractères au plus) : ligne ignorée' }); continue; }
      for (const [k, lib] of Object.entries(DATES)) {
        const brut = trim(chaine(ou(b[k + '_brut'], ou(b[k], ''))));
        if (brut !== '' && lireDate(brut) === null) avert.push({ row: ligne, numero, champ: lib, valeur: mbSub(brut, 60), message: 'date non reconnue : importée vide' });
      }
      for (const [k, lib] of Object.entries(NOMBRES)) {
        const brut = ou(b[k + '_brut'], ou(b[k], ''));
        let n;
        if (typeof brut === 'string' && trim(brut) !== '' && lireNombre(brut) === null) avert.push({ row: ligne, numero, champ: lib, valeur: mbSub(trim(brut), 60), message: 'montant non reconnu : importé à 0' });
        else if (k === 'prix' && (n = lireNombre(brut)) !== null && n < 0) avert.push({ row: ligne, numero, champ: lib, valeur: String(n), message: 'montant négatif' });
      }
      let tg = cible;
      if (cible === 'auto') {
        tg = b._targetGuess ?? null;
        if (!['biens', 'equipements'].includes(tg)) {
          const fam = minuscules(trim(chaine(ou(b.famille, '')))).normalize('NFD').replace(/[̀-ͯ]/g, '');
          tg = MOTS_EQUIP.some(k => fam.includes(k)) ? 'equipements' : 'biens';
        }
        item._targetGuess = tg;
      }
      const eq = tg === 'equipements';
      const parCat = [[eq ? 'FamilleEquipement' : 'FamilleBien', b.famille], [eq ? 'SousFamilleEquipement' : 'SousFamilleBien', b.sousFamille],
        [eq ? 'StatutEquipement' : 'StatutBien', b.statut], ['EtatAsset', b.etat], ['Batiment', b.batiment]];
      for (const [cat, val] of parCat) {
        const v = trim(chaine(ou(val, '')));
        if (v === '' || !(cat in listes)) continue;
        const k = minuscules(v);
        if (!(k in listes[cat]) && !(k in vus[cat])) { vus[cat][k] = v; aAjouter[cat].push(v); }
      }
      (minuscules(numero) in dicoDe(tg) ? aMaj : aCreer).push(i);
    }

    // Doublons internes : « 10776 », « 10776-2 », « 10776-3 »…
    const vusNum = {};
    for (const liste of [aCreer, aMaj]) {
      for (const i of liste) {
        const orig = trim(chaine(ou(biens.get(i).numero, ''))), k = minuscules(orig);
        if (!(k in vusNum)) { vusNum[k] = 1; continue; }
        vusNum[k]++;
        let neuf = orig + '-' + vusNum[k], kn = minuscules(neuf);
        while (kn in vusNum) { vusNum[k]++; neuf = orig + '-' + vusNum[k]; kn = minuscules(neuf); }
        biens.get(i).numero = neuf; vusNum[kn] = 1; suffixes++;
      }
    }
    const tous = [...aCreer, ...aMaj];
    aCreer = []; aMaj = [];
    for (const i of tous) {
      const it = biens.get(i);
      (minuscules(trim(chaine(ou(it.numero, '')))) in dicoDe(cible === 'auto' ? ou(it._targetGuess, 'biens') : cible) ? aMaj : aCreer).push(i);
    }
    if (ou(corps.dedup, 'update') === 'skip') { aIgnorer = aMaj; aMaj = []; }

    const nePas = {};
    const tableau = (v) => (v === null || v === undefined ? [] : Array.isArray(v) ? v : typeof v === 'object' ? Object.values(v) : [v]);
    const npc = ou(corps.listesNePasCreer, []);
    for (const [cat, vals] of (npc && typeof npc === 'object' ? Object.entries(npc) : [[0, npc]])) {
      for (const v of tableau(vals)) (nePas[String(cat)] ??= {})[minuscules(trim(chaine(v)))] = true;
    }
    const listesSortie = {};
    for (const [cat, vals] of Object.entries(aAjouter)) {
      const garde = [...new Set(vals)].filter(v => !nePas[cat]?.[minuscules(trim(chaine(v)))]);
      if (garde.length) listesSortie[cat] = garde;
    }

    // Cases complémentaires (colonnes du fichier sans champ Larka)
    const nouvelles = [];
    for (const d of tableau(ou(corps.champsPersoNouveaux, []))) {
      if (d && typeof d === 'object' && /^[a-z0-9_]{1,60}$/.test(chaine(ou(d.cle, ''))) && trim(chaine(ou(d.libelle, ''))) !== '') {
        nouvelles.push({ cle: d.cle, libelle: mbSub(trim(chaine(d.libelle)), 80), type: TYPES_CASES.includes(d.type) ? d.type : 'texte' });
      }
    }
    const ciblesLignes = {};
    for (const i of [...aCreer, ...aMaj]) ciblesLignes[cible === 'auto' ? ou(biens.get(i)._targetGuess, 'biens') : cible] = true;
    const casesACreer = {}, casesRessemblances = [];
    for (const cb of Object.keys(ciblesLignes)) {
      const defsCb = aides.definitionsCases(cb);
      const existantes = defsCb.map(d => d.cle);
      const aCreerCb = [];
      for (const d of nouvelles) if (!existantes.includes(d.cle)) { casesACreer[d.libelle] = true; aCreerCb.push(d); }
      // Case créée par l'import qui ressemble à une case existante ou retirée : signalée dans l'aperçu.
      if (aCreerCb.length) {
        for (const r of aides.ressemblancesCases(cb, [...defsCb, ...aCreerCb])) {
          if (r.statut === 'retiree_maintenant') continue;   // l'import ne retire rien
          casesRessemblances.push({ ...r, cible: cb });
        }
      }
    }
    const champsMappes = Array.isArray(corps.champsMappes) ? corps.champsMappes.filter(x => typeof x === 'string')
      : corps.champsMappes && typeof corps.champsMappes === 'object' ? Object.values(corps.champsMappes).filter(x => typeof x === 'string') : null;

    if (dryRun) {
      let rb = 0, re = 0, sortis = 0;
      for (const i of [...aCreer, ...aMaj]) {
        const it = biens.get(i);
        if (ou(it._targetGuess, cible) === 'equipements') re++; else rb++;
        if (!vide(it._isSorti)) sortis++;
      }
      return { toCreate: aCreer.length, toUpdate: aMaj.length, toSkip: aIgnorer.length, errors: erreurs.slice(0, 500), avertissements: avert.slice(0, 1000),
        nbAvertissements: avert.length, listesToCreate: listesSortie, totalParsed: entrees.length, duplicatesSuffixed: suffixes, routedBiens: rb, routedEquipements: re,
        sortis, casesACreer: Object.keys(casesACreer), casesRessemblances };
    }

    // ── Phase 3 : import ──
    let crees = 0, maj = 0, echecs = 0, listesAjoutees = 0, comptaCreees = 0;
    const login = user.Login;
    db.transaction(() => {
      for (const [cat, vals] of Object.entries(listesSortie)) {
        for (const v of vals) {
          try {
            db.execute('INSERT INTO Listes (Categorie, Valeur, Ordre, Actif, Obligatoire, SaisieLibre) VALUES (?, ?, 0, 1, 0, 0)', [cat, v]);
            listesAjoutees++; listes[cat][minuscules(trim(v))] = v;
          } catch (_) { /* valeur refusée : la fiche garde sa valeur */ }
        }
      }
      const clesPerso = { biens: [], equipements: [] };
      for (const cb of ['biens', 'equipements']) {
        try {
          if (nouvelles.length && ciblesLignes[cb]) aides.ajouterCases(cb, nouvelles, String(user.Login ?? ''));
          clesPerso[cb] = aides.definitionsCases(cb).map(d => d.cle);
        } catch (e) { erreurs.push({ row: '—', message: 'Cases complémentaires non créées : ' + mbSub(String(e.message), 150) }); }
      }

      for (const i of [...aCreer, ...aMaj]) {
        const b = biens.get(i);
        const tg = cible === 'auto' ? ou(b._targetGuess, 'biens') : cible;
        let d;
        db.execute('SAVEPOINT import_ligne');
        try {
          const n = (k) => nettoyer(ou(b[k], ''));
          const ouDefaut = (v, def) => (v !== '' && v !== '0' ? v : def);
          if (tg === 'equipements') {
            d = { numero: n('numero'), famille: ouDefaut(n('famille'), 'Plomberie'), sousFamille: n('sousFamille'), infoProduit: n('infoProduit'), numeroSerie: n('numeroSerie'),
              marque: n('marque'), modele: n('modele'), fournisseur: n('fournisseur'), batiment: n('batiment'), etage: n('etage'), numeroBureau: n('numeroBureau'),
              nomPrenom: n('nomPrenom'), observations: n('observations'), statut: ouDefaut(n('statut'), 'Commande'), etat: ouDefaut(n('etat'), 'Stock'),
              dateCommande: lireDate(ou(b.dateCommande, null)), dateLivraison: lireDate(ou(b.dateLivraison, null)), dateInstallation: lireDate(ou(b.dateInstallation, null)),
              prix: nombre(ou(b.prix, 0)), dateSortie: lireDate(ou(b.dateSortie, null)) ?? '', commentaireSortie: n('commentaireSortie') };
          } else {
            d = { numero: n('numero'), famille: ouDefaut(n('famille'), 'Mobilier'), sousFamille: n('sousFamille'), infoProduit: n('infoProduit'), numeroSerie: n('numeroSerie'),
              batiment: n('batiment'), etage: n('etage'), numeroBureau: n('numeroBureau'), nomPrenom: n('nomPrenom'), dateSortie: lireDate(ou(b.dateSortie, null)) ?? '',
              commentaireSortie: n('commentaireSortie'), statut: ouDefaut(n('statut'), 'Livre'), etat: ouDefaut(n('etat'), 'Stock'),
              dateCommande: lireDate(ou(b.dateCommande, null)), dateLivraison: lireDate(ou(b.dateLivraison, null)), prix: nombre(ou(b.prix, 0)) };
          }
          const dico = dicoDe(tg), k = minuscules(d.numero);
          let id;
          if (k in dico && champsMappes !== null) {
            const ex = db.fetchOne(`SELECT * FROM ${tg === 'equipements' ? 'Equipements' : 'Biens'} WHERE Id = ?`, [dico[k]]);
            if (ex) for (const cle of CLES_CHAMPS[tg]) {
              if (cle === 'numero' || champsMappes.includes(cle)) continue;
              const col = cle[0].toUpperCase() + cle.slice(1);
              if (col in ex) d[cle] = ex[col] ?? '';
            }
          }
          if (k in dico) {
            (tg === 'equipements' ? aides.modifierEquipement : aides.modifierBien)(dico[k], d, login);
            id = dico[k]; maj++;
          } else {
            id = (tg === 'equipements' ? aides.ajouterEquipement : aides.ajouterBien)(d, login);
            dico[k] = id; crees++;
          }
          if (b.champsPerso && typeof b.champsPerso === 'object' && !vide(b.champsPerso) && id) {
            const vals = {};
            for (const [cle, v] of Object.entries(b.champsPerso)) if (clesPerso[tg].includes(cle)) vals[cle] = v;
            if (Object.keys(vals).length) aides.valeursCases(tg, Number(id), vals);
          }
          if (tg === 'biens') {
            const numImmo = nettoyer(ou(b._NumeroImmo, '')), bc = nettoyer(ou(b._BC, ''));
            const amort = nombre(ou(b._AmortCum, 0)), vnc = nombre(ou(b._VNC, 0));
            if ((numImmo !== '' || amort > 0 || vnc > 0 || bc !== '') && id) {
              const dateAcq = lireDate(ou(b.dateCommande, null));
              const ex = db.fetchOne('SELECT Id FROM GestionMateriel WHERE AssetType = :t AND AssetId = :id', { t: 'Bien', id });
              const p = { AssetType: 'Bien', AssetId: id, NumeroImmo: numImmo, CompteImmo: '', Exercice: dateAcq ? dateAcq.slice(0, 4) : '', BonDeCommande: bc,
                DateMiseEnService: lireDate(ou(b.dateLivraison, null)), NumeroMandat: '', DateAchat: dateAcq, ValeurAchat: nombre(ou(b.prix, 0)), ValeurVenale: vnc,
                DureeAmortissement: 0, MontantDuMarche: 0, DateBascule: null, AnnualiteAmortissement: 0, DepreciationTotal: amort, DateCalculDepreciation: aujourdhui(),
                User7: '', Item: '' };
              db.execute('SAVEPOINT import_compta');
              try {
                const cols = Object.keys(p);
                if (ex) db.execute(`UPDATE GestionMateriel SET ${cols.map(c2 => `${c2} = :${c2}`).join(', ')} WHERE Id = :Id`, { ...p, Id: Number(ex.Id) });
                else { db.execute(`INSERT INTO GestionMateriel (${cols.join(',')}) VALUES (:${cols.join(', :')})`, p); comptaCreees++; }
                db.execute('RELEASE SAVEPOINT import_compta');
              } catch (e) {
                db.execute('ROLLBACK TO SAVEPOINT import_compta'); db.execute('RELEASE SAVEPOINT import_compta');
                erreurs.push({ row: ou(b._row, '?'), message: 'Compta : ' + e.message });
              }
            }
          }
          db.execute('RELEASE SAVEPOINT import_ligne');
        } catch (e) {
          db.execute('ROLLBACK TO SAVEPOINT import_ligne'); db.execute('RELEASE SAVEPOINT import_ligne');
          echecs++;
          let msg = String(e.message || e);
          if (/UNIQUE constraint/.test(msg)) msg = 'Numéro déjà utilisé en base : ' + (d?.numero ?? '?');
          else if (/NOT NULL constraint/.test(msg)) msg = 'Champ obligatoire vide en base';
          else if (msg.length > 200) msg = msg.slice(0, 200) + '…';
          erreurs.push({ row: ou(b._row, '?'), numero: d?.numero ?? '', message: msg });
        }
      }
    });
    return { created: crees, updated: maj, failed: echecs, comptaCreated: comptaCreees, listesAdded: listesAjoutees, errors: erreurs.slice(0, 500),
      totalProcessed: crees + maj + echecs, duplicatesSuffixed: suffixes };
  });
}

// Porte api/connect/Liaisons.php : « le relevé d'aujourd'hui va ici ». Un point (index de
// compteur) alimente un compteur du module Énergie selon un calendrier ; échéances
// manquées rattrapées, index en baisse et consommation hors norme mis en attente.
import { maintenant, ts, dateHeure, maintenantTs, couper, nombreFr, arrondiA, LOGIN_TECHNIQUE } from './connect.js';
import { prochaine, libelle } from './planif.js';
import { enHotspot } from './depot.js';
import { jourHeure } from './alarmes.js';

const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const flottant = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const vide = (v) => v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false;
const z = (n) => String(n).padStart(2, '0');
const sec = (d) => Math.floor(d.getTime() / 1000);
const fmt = (d) => dateHeure(sec(d));
const ymd = (d) => fmt(d).slice(0, 10);
const jma = (t) => { const d = new Date(t * 1000); return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()}`; };
const hm = (t) => { const d = new Date(t * 1000); return `${z(d.getHours())}:${z(d.getMinutes())}`; };
const depuisTexte = (s) => new Date((ts(s) ?? 0) * 1000);

export class Liaisons {
  constructor(depot, alarmes) { this.depot = depot; this.db = depot.db; this.alarmes = alarmes; this.stats = { echeances: 0, releves: 0, anomalies: 0, manquants: 0 }; }

  /** Traite les échéances dues (et celles qui ont été manquées). */
  executerDues(maintenantD = null, maxParLiaison = 60) {
    const now = maintenantD ?? new Date();
    const liaisons = this.db.fetchAll(`SELECT l.*, pt.Nom AS PointNom, pt.Unite AS PointUnite, pt.Decimales AS PointDecimales, pt.PasserelleId,
          pt.DerniereValeur, pt.DerniereLecture, pt.DerniereQualite
        FROM ConnectLiaisons l JOIN ConnectPoints pt ON pt.Id = l.PointId
       WHERE l.Actif = 1 AND l.ProchaineExecution IS NOT NULL AND l.ProchaineExecution <= :n`, { n: fmt(now) });
    for (const l of liaisons) {
      let echeance = depuisTexte(l.ProchaineExecution);
      for (let i = 0; i < maxParLiaison && sec(echeance) <= sec(now); i++) {
        const r = this.traiterEcheance(l, echeance, now);
        if (r.attendre) break;
        const suivante = prochaine(l, echeance);
        this.db.execute('UPDATE ConnectLiaisons SET ProchaineExecution = ?, DerniereExecution = ? WHERE Id = ?', [suivante ? fmt(suivante) : null, fmt(now), entier(l.Id)]);
        if (!suivante) break;
        echeance = suivante;
      }
    }
    return this.stats;
  }
  traiterEcheance(l, T, now) {
    const prevue = fmt(T);
    if (this.db.fetchOne('SELECT Id FROM ConnectExecutions WHERE LiaisonId = :l AND Prevue = :p', { l: entier(l.Id), p: prevue })) return { statut: 'deja' };
    const tol = Math.max(1, entier(l.ToleranceMinutes));
    let m = this.depot.mesureProche(entier(l.PointId), prevue, tol);
    if (!m && l.DerniereLecture && l.DerniereValeur !== null && (l.DerniereQualite ?? '') !== 'mauvaise' && Math.abs((ts(l.DerniereLecture) ?? 0) - sec(T)) <= tol * 60) {
      m = { Horodatage: l.DerniereLecture, Valeur: l.DerniereValeur };
    }
    const finFenetre = sec(T) + tol * 60;
    if (!m && sec(now) <= finFenetre) return { attendre: true };
    this.stats.echeances++;
    if (!m) {
      this.noter(l, prevue, 'manquant', null, null, null, null, null, `Aucune mesure de « ${l.PointNom} » entre ${hm(sec(T) - tol * 60)} et ${hm(finFenetre)}.`);
      this.stats.manquants++;
      this.alarmes.ouvrir({ origine: 'liaison', passerelle: entier(l.PasserelleId), point: entier(l.PointId), code: 'liaison:' + l.Id, gravite: 'mineure',
        message: `Relevé manquant : « ${l.PointNom} » vers « ${this.nomCible(l) ?? '?'} » (${jma(sec(T))} ${hm(sec(T))})`, demande: false, notifier: false });
      return { statut: 'manquant' };
    }
    const a = this.alarmes.alarmeActive('liaison', entier(l.PasserelleId), entier(l.PointId), null, 'liaison:' + l.Id);
    if (a) this.alarmes.fermer(entier(a.Id));
    const valeur = arrondiA(flottant(m.Valeur) * (flottant(l.Coefficient) || 1), 6);
    const aTemps = (sec(now) - sec(T)) <= (tol + 2) * 60;
    const statut = aTemps ? 'automatique' : 'rattrape';
    if (l.Destination === 'releve_energie') return this.versReleve(l, T, valeur, String(m.Horodatage), statut);
    return { statut: 'ignore' };
  }
  /** Liaisons « à chaque relevé » : une mesure vient d'arriver (PC releveur). */
  surReleve(pointId, horodatage, valeur) {
    const liaisons = this.db.fetchAll(`SELECT l.*, pt.Nom AS PointNom, pt.Unite AS PointUnite, pt.Decimales AS PointDecimales, pt.PasserelleId
        FROM ConnectLiaisons l JOIN ConnectPoints pt ON pt.Id = l.PointId WHERE l.Actif = 1 AND l.Frequence = 'releve' AND l.PointId = :p`, { p: pointId });
    let n = 0;
    for (const l of liaisons) {
      if (this.db.fetchOne('SELECT Id FROM ConnectExecutions WHERE LiaisonId = :l AND Prevue = :p', { l: entier(l.Id), p: horodatage })) continue;
      const T = depuisTexte(horodatage);
      this.stats.echeances++;
      const index = arrondiA(valeur * (flottant(l.Coefficient) || 1), 6);
      if (l.Destination === 'releve_energie') this.versReleve(l, T, index, horodatage, 'automatique');
      this.db.execute('UPDATE ConnectLiaisons SET DerniereExecution = ? WHERE Id = ?', [maintenant(), entier(l.Id)]);
      n++;
    }
    return n;
  }
  nomCible(l) { if (l.Destination !== 'releve_energie') return null; return this.db.fetchOne('SELECT Nom FROM CompteurEnergie WHERE Id = :id', { id: entier(l.CibleId) })?.Nom ?? null; }
  precedent(compteurId) {
    const r = this.db.fetchOne('SELECT IndexFin, Date FROM ReleverEnergie WHERE CompteurId = :c AND IndexFin IS NOT NULL ORDER BY Date DESC, Id DESC LIMIT 1', { c: compteurId });
    return r ? [flottant(r.IndexFin), String(r.Date)] : [null, null];
  }
  consoJournaliereHabituelle(compteurId, T = null) {
    const rows = this.db.fetchAll(`SELECT IndexDebut, IndexFin, Date, PeriodeDebut, PeriodeFin FROM ReleverEnergie
        WHERE CompteurId = :c AND IndexDebut IS NOT NULL AND IndexFin IS NOT NULL ORDER BY Date DESC, Id DESC LIMIT 60`, { c: compteurId });
    const taux = [], saison = [], mois = T ? T.getMonth() + 1 : null;
    rows.forEach((r, i) => {
      const conso = flottant(r.IndexFin) - flottant(r.IndexDebut);
      const d1 = ts(r.PeriodeDebut || '') || null, d2 = ts(r.PeriodeFin || r.Date) || null;
      const jours = d1 && d2 ? Math.max(1, Math.round((d2 - d1) / 86400)) : null;
      if (conso <= 0 || !jours) return;
      if (i < 12) taux.push(conso / jours);
      if (mois !== null) { const m = new Date(Math.trunc((d1 + d2) / 2) * 1000).getMonth() + 1; const e = Math.min(Math.abs(m - mois), 12 - Math.abs(m - mois)); if (e <= 1) saison.push(conso / jours); }
    });
    const mediane = (t) => { if (t.length < 3) return null; t = [...t].sort((x, y) => x - y); const n = t.length; return n % 2 ? t[Math.floor(n / 2)] : (t[n / 2 - 1] + t[n / 2]) / 2; };
    const hab = mediane(taux), sais = mediane(saison);
    if (hab === null) return sais;
    return sais !== null ? Math.max(hab, sais) : hab;
  }
  versReleve(l, T, index, horoMesure, statut) {
    const prevue = fmt(T);
    const cpt = this.db.fetchOne('SELECT * FROM CompteurEnergie WHERE Id = :id', { id: entier(l.CibleId) });
    if (!cpt) { this.noter(l, prevue, 'erreur', index, null, null, horoMesure, null, 'Compteur Énergie introuvable (supprimé ?).'); return { statut: 'erreur' }; }
    const [prec, datePrec] = this.precedent(entier(cpt.Id));
    const conso = prec === null ? null : arrondiA(index - prec, 6);
    let anomalie = null;
    if (prec !== null && index < prec) {
      anomalie = `L'index baisse (${nombreFr(prec)} → ${nombreFr(index)}) : compteur remplacé, tour de compteur ou erreur de lecture. Rien n'a été écrit.`;
    } else if (conso !== null && flottant(l.FacteurAnomalie) > 0 && datePrec) {
      const hab = this.consoJournaliereHabituelle(entier(cpt.Id), T);
      const jours = Math.max(1 / 24, (sec(T) - (ts(datePrec + ' 00:00:00') ?? 0)) / 86400);
      if (hab !== null && hab > 0 && (conso / jours) > flottant(l.FacteurAnomalie) * hab) {
        anomalie = `Consommation de ${nombreFr(conso)} ${cpt.Unite ?? ''}, soit ${nombreFr((conso / jours) / hab, 1)} fois la consommation journalière habituelle. Rien n'a été écrit.`;
      }
    }
    if (anomalie !== null) { this.noter(l, prevue, 'anomalie', index, prec, conso, horoMesure, null, anomalie); this.stats.anomalies++; return { statut: 'anomalie' }; }
    if (!vide(l.ValidationManuelle)) { this.noter(l, prevue, 'a_valider', index, prec, conso, horoMesure, null, 'En attente de validation (liaison en validation manuelle).'); return { statut: 'a_valider' }; }
    const releve = this.ecrireReleve(l, cpt, ymd(T), index, prec, datePrec, horoMesure, statut, null);
    this.noter(l, prevue, statut, index, prec, conso, horoMesure, releve, statut === 'rattrape' ? "Échéance rattrapée depuis l'historique." : null);
    this.stats.releves++;
    return { statut };
  }
  /** Import manuel depuis la supervision (valeurs validées par l'utilisateur). */
  importer(v, login) {
    return this.ecrireReleve({ PointNom: String(v.point.Nom) }, v.compteur, v.date, flottant(v.indexFin), v.indexDebut === null ? null : flottant(v.indexDebut),
      v.periodeDebut, v.date + ' 00:00:00', 'import', login, v.note || null);
  }
  facteurCarbone(type, annee) {
    for (const [w, o] of [['Annee = ?', ''], ['Annee < ?', 'ORDER BY Annee DESC'], ['Annee > ?', 'ORDER BY Annee ASC']]) {
      const r = this.db.fetchOne(`SELECT * FROM FacteurCarboneOfficiel WHERE Type = ? AND ${w} ${o} LIMIT 1`, [type, annee]);
      if (r) return r;
    }
    return null;
  }
  /** Écrit le relevé dans le module Énergie ; rend son Id. Idempotent (même date, même index). */
  ecrireReleve(l, cpt, date, index, prec, datePrec, horoMesure, statut, valideur, note = null) {
    const existe = this.db.fetchOne('SELECT Id FROM ReleverEnergie WHERE CompteurId = :c AND Date = :d AND IndexFin = :i', { c: entier(cpt.Id), d: date, i: index });
    if (existe) return entier(existe.Id);
    const conso = prec === null ? null : arrondiA(index - prec, 6);
    let carbone = null, montant = null;
    if (conso !== null && conso > 0) {
      const type = String(cpt.Type);
      if (['Electricite', 'Gaz', 'Chauffage'].includes(type)) {
        try {
          const f = this.facteurCarbone(type, entier(date.slice(0, 4)));
          const fac = f && f.FacteurCO2 !== undefined && f.FacteurCO2 !== null ? flottant(f.FacteurCO2) : 0;
          if (fac > 0) carbone = arrondiA(type === 'Chauffage' ? conso * fac * 1000 : conso * fac, 2);
        } catch (_) { /* facteur indisponible */ }
      }
      const pu = flottant(cpt.PrixUnitaireTTC ?? 0) || flottant(cpt.PrixTTC ?? 0);
      if (pu > 0) montant = arrondiA(conso * pu, 2);
    }
    const libStatut = { automatique: 'relevé automatique', rattrape: "relevé rattrapé depuis l'historique", valide: 'relevé validé par ' + valideur,
      import: 'relevé importé depuis la supervision par ' + valideur }[statut] ?? statut;
    const commentaire = `Larka Connect — ${libStatut} : point « ${l.PointNom} »`
      + (statut === 'import' ? ', période du ' + (datePrec ? jma(ts(datePrec)) : '?') + ' au ' + jma(ts(date)) : ', mesure du ' + jourHeure(ts(horoMesure) ?? 0))
      + (montant !== null ? ' ; montant estimé au prix unitaire du compteur' : '')
      + (note !== null && note !== '' ? ' — ' + note : '');
    this.db.execute(`INSERT INTO ReleverEnergie (CompteurId, Type, Date, IndexDebut, IndexFin, Consommation, Montant, PeriodeDebut, PeriodeFin, Commentaire, SaisieParLogin, Carbone, DateSaisie)
                     VALUES (?, 'Releve', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [entier(cpt.Id), date, prec, index, conso, montant, datePrec, date, commentaire, valideur ?? LOGIN_TECHNIQUE, carbone, maintenant()]);
    return this.db.lastId();
  }
  noter(l, prevue, statut, valeur, prec, conso, horoMesure, releve, message) {
    this.db.execute(`INSERT INTO ConnectExecutions (LiaisonId, Prevue, Executee, Statut, Valeur, ValeurPrecedente, Consommation, MesureHorodatage, ReleveId, Message)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [entier(l.Id), prevue, maintenant(), statut, valeur, prec, conso, horoMesure, releve, message === null ? null : couper(message, 500)]);
  }

  // ── Validation des échéances en attente ─────────────────────────────────
  valider(executionId, valeur, login) {
    const e = this.db.fetchOne('SELECT * FROM ConnectExecutions WHERE Id = :id', { id: executionId });
    if (!e) return { ok: false, message: 'Échéance introuvable.' };
    if (!['anomalie', 'a_valider'].includes(e.Statut)) return { ok: false, message: "Cette échéance n'attend pas de validation." };
    const l = this.db.fetchOne('SELECT l.*, pt.Nom AS PointNom FROM ConnectLiaisons l JOIN ConnectPoints pt ON pt.Id = l.PointId WHERE l.Id = :id', { id: entier(e.LiaisonId) });
    const cpt = l ? this.db.fetchOne('SELECT * FROM CompteurEnergie WHERE Id = :id', { id: entier(l.CibleId) }) : null;
    if (!l || !cpt) return { ok: false, message: 'Liaison ou compteur introuvable.' };
    const index = valeur ?? (e.Valeur === null ? null : flottant(e.Valeur));
    if (index === null) return { ok: false, message: 'Aucune valeur à écrire.' };
    let [prec, datePrec] = this.precedent(entier(cpt.Id));
    if (prec !== null && index < prec) { prec = null; datePrec = null; }
    const date = String(e.Prevue).slice(0, 10);
    const releve = this.ecrireReleve(l, cpt, date, index, prec, datePrec, String(e.MesureHorodatage || e.Prevue), 'valide', login);
    this.db.execute('UPDATE ConnectExecutions SET Statut = \'valide\', ValidePar = :v, DateValidation = :d, ReleveId = :r, Valeur = :val, Message = :m WHERE Id = :id',
      { v: login, d: maintenant(), r: releve, val: index, id: executionId,
        m: couper('Validé' + (valeur !== null && e.Valeur !== null && Math.abs(valeur - flottant(e.Valeur)) > 1e-9 ? ` avec correction (${nombreFr(flottant(e.Valeur))} → ${nombreFr(valeur)})` : '') + '. ' + String(e.Message ?? ''), 500) });
    const avant = this.db.modifications();
    this.db.execute("UPDATE ConnectExecutions SET Statut = 'rejete', ValidePar = ?, DateValidation = ?, Message = ? WHERE LiaisonId = ? AND Statut IN ('anomalie', 'a_valider') AND Prevue < ? AND Id <> ?",
      [login, maintenant(), `Non écrit : le relevé plus récent du ${jourHeure(ts(e.Prevue) ?? 0)} a été validé.`, entier(e.LiaisonId), String(e.Prevue), executionId]);
    const closes = this.db.modifications() - avant;
    return { ok: true, releve, closes, message: 'Relevé écrit dans le module Énergie.' + (closes ? ` ${closes} échéance(s) plus ancienne(s) close(s) sans écriture.` : '') };
  }
  validerTout(liaisonId, login) {
    const attente = this.db.fetchAll("SELECT Id, Statut FROM ConnectExecutions WHERE LiaisonId = :l AND Statut IN ('anomalie', 'a_valider') ORDER BY Prevue ASC", { l: liaisonId });
    let n = 0;
    for (const x of attente) {
      if (x.Statut === 'anomalie') return { ok: n > 0, valides: n, message: `${n} relevé(s) écrit(s). Arrêt sur une anomalie, à examiner seule.` };
      const r = this.valider(entier(x.Id), null, login);
      if (!r.ok) return { ok: n > 0, valides: n, message: `${n} relevé(s) écrit(s). ` + r.message };
      n++;
    }
    return { ok: true, valides: n, message: `${n} relevé(s) écrit(s) dans le module Énergie.` };
  }
  rejeter(executionId, login, motif = '') {
    const e = this.db.fetchOne('SELECT Statut, Message FROM ConnectExecutions WHERE Id = :id', { id: executionId });
    if (!e || !['anomalie', 'a_valider'].includes(e.Statut)) return { ok: false, message: "Cette échéance n'attend pas de validation." };
    this.db.execute("UPDATE ConnectExecutions SET Statut = 'rejete', ValidePar = :v, DateValidation = :d, Message = :m WHERE Id = :id",
      { v: login, d: maintenant(), m: couper('Rejeté' + (motif !== '' ? ` : ${motif}` : '') + '. ' + String(e.Message ?? ''), 500), id: executionId });
    return { ok: true, message: 'Échéance rejetée : aucun relevé écrit.' };
  }
  /** Aperçu pour l'assistant de création. */
  apercu(v) {
    const pt = this.db.fetchOne('SELECT Nom, DerniereValeur, Unite, DerniereLecture FROM ConnectPoints WHERE Id = :id', { id: entier(v.PointId) });
    const echeances = [];
    let t = new Date();
    for (let i = 0; i < 3; i++) { t = prochaine(v, t); if (!t) break; echeances.push(fmt(t)); }
    const actuelle = pt && pt.DerniereValeur !== null ? arrondiA(flottant(pt.DerniereValeur) * (flottant(v.Coefficient) || 1), 6) : null;
    const [prec, datePrec] = v.Destination === 'releve_energie' && !vide(v.CibleId) ? this.precedent(entier(v.CibleId)) : [null, null];
    let alerte = null;
    if (actuelle !== null && prec !== null && actuelle < prec) {
      alerte = `La valeur actuelle (${nombreFr(actuelle)}) est inférieure au dernier index du compteur (${nombreFr(prec)} le ${jma(ts(datePrec) ?? 0)}) : le premier relevé sera `
        + 'mis en anomalie. Vérifiez le compteur choisi et le coefficient.';
    }
    if (v.Frequence === 'releve' && alerte === null) {
      const pa = this.db.fetchOne('SELECT p.* FROM ConnectPasserelles p JOIN ConnectPoints pt ON pt.PasserelleId = p.Id WHERE pt.Id = :id', { id: entier(v.PointId) });
      if (pa && !enHotspot(pa)) alerte = 'Ce point est lu par le serveur, pas par un PC releveur : ce relevé ne se déclencherait jamais. Choisissez « Chaque jour » (ou une autre fréquence).';
    }
    return { libelle: libelle(v), echeances, sans_echeance: v.Frequence === 'releve', valeur_actuelle: actuelle, lecture: pt?.DerniereLecture ?? null,
      dernier_index: prec, date_dernier_index: datePrec, alerte };
  }
}

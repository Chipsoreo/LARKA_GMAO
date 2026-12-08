// Porte api/connect/Consommations.php : consommations mensuelles des compteurs (points de
// nature « compteur »), type d'énergie d'un point, import dans le module Énergie.
import { maintenantTs, dateHeure, ts, couper, nombre, arrondiA } from './connect.js';

const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const flottant = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const z = (n) => String(n).padStart(2, '0');
export const TYPES = ['Electricite', 'Gaz', 'Eau', 'Chauffage', 'Ambiance', 'Autre'];

/** Type d'énergie d'un point : celui du compteur lié, sinon deviné (unité, nom). */
export function typeEnergie(p, typeCompteur = null) {
  if (typeCompteur && ['Electricite', 'Gaz', 'Eau', 'Chauffage'].includes(typeCompteur)) return typeCompteur;
  let u = String(p.Unite ?? '').trim().toLowerCase();
  const txt = `${p.Nom ?? ''} ${p.Code ?? ''} ${p.PasserelleNom ?? ''}`.toLowerCase();
  u = u.replace(/³/g, '3').replace(/ /g, '');
  // \b de PCRE en mode u : frontière entre caractère de mot (lettre, chiffre, _) et le reste.
  if (/(?<![\p{L}\p{N}_])(gaz|gas|gn|grdf)(?![\p{L}\p{N}_])/u.test(txt)) return 'Gaz';
  if (/chauf|chaleur|calori|thermi|cvc|frigori|froid|ecs|eau chaude|réseau de chaleur|reseau de chaleur/u.test(txt) && !/^(°c|°f|k|%.*)$/u.test(u)) return 'Chauffage';
  if (/^(k|m|g)?wh$|^(k|m)?w$|^(k)?va(r|rh)?$|^v$|^a$|^ma$|^hz$/u.test(u)) return 'Electricite';
  if (/^(m3|m3\/h|l|litres?|l\/h|l\/min|hl)$/u.test(u)) return 'Eau';
  if (/^(°c|°f|%|%hr|ppm|lux|pa|hpa|bar)$/u.test(u) || /temp|humid|co2|ambian|confort/u.test(txt)) return 'Ambiance';
  if (/eau|water/u.test(txt)) return 'Eau';
  if (/élec|elec|énergie active|energie active/u.test(txt)) return 'Electricite';
  return 'Autre';
}
/** Bornes d'un mois « AAAA-MM » : [début, fin (exclue, ou maintenant), en cours ?]. */
export function bornes(mois, maintenant = null) {
  const now = maintenant ?? maintenantTs();
  const m = /^(\d{1,4})-(\d{1,2})$/.exec(mois);
  const d = m ? new Date(+m[1], +m[2] - 1, 1) : (() => { const x = new Date(); return new Date(x.getFullYear(), x.getMonth(), 1); })();
  const f = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  const tf = Math.floor(f.getTime() / 1000);
  return [dateHeure(Math.floor(d.getTime() / 1000)), dateHeure(Math.min(tf, now)), tf > now];
}
export function moisPrecedent(mois, n = 1) {
  const m = /^(\d{1,4})-(\d{1,2})$/.exec(mois);
  const x = new Date();
  const d = m ? new Date(+m[1], +m[2] - 1 - n, 1) : new Date(x.getFullYear(), x.getMonth() - n, 1);
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}`;
}

export class Consommations {
  constructor(depot) { this.depot = depot; this.db = depot.db; }
  typesLies() {
    const out = {};
    try {
      for (const r of this.db.fetchAll("SELECT l.PointId, c.Type FROM ConnectLiaisons l JOIN CompteurEnergie c ON c.Id = l.CibleId WHERE l.Destination = 'releve_energie' ORDER BY l.Actif DESC, l.Id")) {
        const k = entier(r.PointId);
        if (out[k] === undefined || out[k] === null) out[k] = String(r.Type);
      }
    } catch (_) { /* pas de table Énergie */ }
    return out;
  }
  typesPoints(points) { const lies = this.typesLies(), out = {}; for (const p of points) out[entier(p.Id)] = typeEnergie(p, lies[entier(p.Id)] ?? null); return out; }
  indexAvant(pointId, instant) {
    const r = this.db.fetchOne(`SELECT Valeur, Horodatage FROM ConnectMesures WHERE PointId = :p AND Horodatage <= :t AND Valeur IS NOT NULL AND (Qualite IS NULL OR Qualite <> 'mauvaise')
      ORDER BY Horodatage DESC LIMIT 1`, { p: pointId, t: instant });
    return r ? [flottant(r.Valeur), String(r.Horodatage)] : null;
  }
  indexApres(pointId, debut, fin) {
    const r = this.db.fetchOne(`SELECT Valeur, Horodatage FROM ConnectMesures WHERE PointId = :p AND Horodatage >= :d AND Horodatage <= :f AND Valeur IS NOT NULL AND (Qualite IS NULL OR Qualite <> 'mauvaise')
      ORDER BY Horodatage ASC LIMIT 1`, { p: pointId, d: debut, f: fin });
    return r ? [flottant(r.Valeur), String(r.Horodatage)] : null;
  }
  consoMois(p, mois) {
    const [debut, fin, enCours] = bornes(mois);
    const id = entier(p.Id);
    const out = { mois, debut: null, debut_date: null, fin: null, fin_date: null, conso: null, partiel: false, en_cours: enCours, anomalie: null };
    if (ts(debut) > maintenantTs()) return out;
    let a = this.indexAvant(id, debut);
    if (!a) { a = this.indexApres(id, debut, fin); if (a) out.partiel = true; }
    let b = this.indexAvant(id, fin);
    if (enCours && p.DerniereValeur !== null && p.DerniereValeur !== undefined && p.DerniereLecture && (p.DerniereQualite ?? '') !== 'mauvaise'
      && (!b || String(p.DerniereLecture) > b[1]) && String(p.DerniereLecture) >= debut) b = [flottant(p.DerniereValeur), String(p.DerniereLecture)];
    if (!a || !b || b[1] < debut) return out;
    out.debut = a[0]; out.debut_date = a[1]; out.fin = b[0]; out.fin_date = b[1];
    const c = arrondiA(b[0] - a[0], 6);
    if (c < 0) out.anomalie = 'Index en baisse (compteur remplacé, tour de compteur ou erreur de lecture)'; else out.conso = c;
    return out;
  }
  tableau(mois, historique = 0) {
    const points = this.depot.points().filter(p => (p.Nature ?? '') === 'compteur');
    const types = this.typesPoints(points);
    const liaisons = {};
    for (const l of this.depot.liaisons()) if (l.Destination === 'releve_energie') (liaisons[entier(l.PointId)] ??= []).push(l);
    const [debutMois, finMois] = bornes(mois);
    const lignes = [];
    for (const p0 of points) {
      const p = { ...p0 }; delete p.Adresse;
      const id = entier(p.Id);
      const c = this.consoMois(p, mois), prec = this.consoMois(p, moisPrecedent(mois));
      const serie = [];
      for (let i = historique - 1; i >= 0; i--) { const m = moisPrecedent(mois, i); const x = i === 0 ? c : this.consoMois(p, m); serie.push({ mois: m, conso: x.conso, partiel: x.partiel }); }
      const ls = liaisons[id] ?? [];
      let auto = null;
      for (const l of ls) if (entier(l.Actif)) { auto = { id: entier(l.Id), cible: entier(l.CibleId), cible_nom: l.CibleNom, description: l.Description, coefficient: flottant(l.Coefficient), validation: entier(l.ValidationManuelle) }; break; }
      const cible = auto?.cible ?? (ls[0] ? entier(ls[0].CibleId) : null);
      lignes.push({
        point: { Id: id, Nom: p.Nom, Code: p.Code, Unite: p.Unite, Decimales: p.Decimales, PasserelleId: entier(p.PasserelleId), PasserelleNom: p.PasserelleNom, BatimentNom: p.BatimentNom,
          Actif: entier(p.Actif), DerniereValeur: p.DerniereValeur, DerniereLecture: p.DerniereLecture },
        type: types[id] ?? 'Autre', conso: c, precedent: { mois: prec.mois, conso: prec.conso, partiel: prec.partiel }, serie, automatique: auto, cible,
        coefficient: auto?.coefficient ?? (ls[0] ? flottant(ls[0].Coefficient) : null),
        importe: cible ? this.releveDuMois(cible, debutMois, finMois, String(p.Nom)) : null,
      });
    }
    return { mois, lignes };
  }
  releveDuMois(compteurId, debut, fin, nomPoint) {
    let rows;
    try {
      rows = this.db.fetchAll(`SELECT Id, Date, IndexFin, Consommation, Commentaire, SaisieParLogin FROM ReleverEnergie
          WHERE CompteurId = :c AND Date >= :d AND Date < :f AND (Type IS NULL OR Type = 'Releve') ORDER BY Date DESC, Id DESC`,
        { c: compteurId, d: debut.slice(0, 10), f: dateHeure(ts(fin) + 1).slice(0, 10) });
    } catch (_) { return null; }
    if (!rows.length) return null;
    const r = rows.find(x => String(x.Commentaire ?? '').includes(`« ${nomPoint} »`)) ?? rows[0];
    return { id: entier(r.Id), date: r.Date, index: r.IndexFin === null ? null : flottant(r.IndexFin), conso: r.Consommation === null ? null : flottant(r.Consommation),
      par: r.SaisieParLogin, connect: String(r.Commentaire ?? '').startsWith('Larka Connect') };
  }
  dernierIndexCompteur(compteurId, avant = null) {
    let r;
    try { r = this.db.fetchOne('SELECT IndexFin, Date FROM ReleverEnergie WHERE CompteurId = :c AND IndexFin IS NOT NULL' + (avant ? ' AND Date <= :a' : '') + ' ORDER BY Date DESC, Id DESC LIMIT 1', avant ? { c: compteurId, a: avant } : { c: compteurId }); }
    catch (_) { return [null, null]; }
    return r ? [flottant(r.IndexFin), String(r.Date)] : [null, null];
  }
  releveSuivant(compteurId, apres) {
    let r;
    try { r = this.db.fetchOne('SELECT IndexFin, Date FROM ReleverEnergie WHERE CompteurId = :c AND IndexFin IS NOT NULL AND Date > :a ORDER BY Date ASC, Id ASC LIMIT 1', { c: compteurId, a: apres }); }
    catch (_) { return [null, null]; }
    return r ? [flottant(r.IndexFin), String(r.Date)] : [null, null];
  }
  normaliserImport(d) {
    const pid = entier(d.pointId ?? 0);
    const p = pid ? this.depot.point(pid) : null;
    if (!p) return [null, 'Point introuvable.'];
    const cid = entier(d.compteurId ?? 0);
    const cpt = cid ? this.db.fetchOne('SELECT * FROM CompteurEnergie WHERE Id = :id', { id: cid }) : null;
    if (!cpt) return [null, `« ${p.Nom} » : choisissez le compteur Énergie qui reçoit le relevé.`];
    const nb = (v) => (v === null || v === undefined || v === '' ? null : nombre(v));
    const fin = nb(d.indexFin ?? null), deb = nb(d.indexDebut ?? null);
    if (fin === null) return [null, `« ${p.Nom} » : index de fin manquant.`];
    if (deb !== null && fin < deb) return [null, `« ${p.Nom} » : l'index de fin est inférieur à l'index de début.`];
    const date = String(d.date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !valide(date)) return [null, `« ${p.Nom} » : date du relevé invalide.`];
    const pdeb = String(d.periodeDebut ?? '');
    if (pdeb !== '' && (!/^\d{4}-\d{2}-\d{2}$/.test(pdeb) || pdeb > date)) return [null, `« ${p.Nom} » : début de période invalide.`];
    return [{ point: p, compteur: cpt, indexFin: fin, indexDebut: deb, date, periodeDebut: pdeb !== '' ? pdeb : null, note: couper(String(d.commentaire ?? '').trim(), 300) }, null];
  }
}
/** strtotime() d'une date AAAA-MM-JJ : vrai si lisible (mois 01-12, jour 01-31 ; le 31/02 déborde mais passe). */
function valide(d) { const [a, m, j] = d.split('-').map(Number); return a >= 0 && m >= 1 && m <= 12 && j >= 1 && j <= 31; }

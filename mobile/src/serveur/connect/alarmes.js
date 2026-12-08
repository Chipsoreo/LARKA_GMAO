// Porte api/connect/Alarmes.php : règles → alarmes → demandes d'intervention.
// Temporisation, hystérésis, paliers (maintenance conditionnelle), absence de valeur,
// alarmes d'équipement et de connexion, anti-rafale des demandes.
// Dans l'app : pas de journal serveur ni de notification push (le serveur les envoie).
import { maintenant, ts, dateHeure, maintenantTs, couper, nombre, nombreFr, compteTechnique } from './connect.js';
import { hacher, aujourdhui } from '../noyau.js';

export const GRAVITES = ['info', 'mineure', 'majeure', 'critique'];
const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const flottant = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const vide = (v) => v === undefined || v === null || v === '' || v === 0 || v === '0' || v === false;
const z = (n) => String(n).padStart(2, '0');
/** date('d/m/Y à H:i', t) */
export const jourHeure = (t) => { const d = new Date(t * 1000); return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()} à ${z(d.getHours())}:${z(d.getMinutes())}`; };

export class Alarmes {
  constructor(depot, organisation = 'default') {
    this.depot = depot; this.db = depot.db; this.organisation = organisation;
    this.ouvertes = []; this.fermees = [];
  }
  static avecUnite(v, point) { const u = String(point.Unite ?? '').trim(); return nombreFr(v, entier(point.Decimales ?? 2)) + (u !== '' ? ' ' + u : ''); }

  // ── Règles d'un point ──────────────────────────────────────────────────
  evaluerPoint(point, lecture) {
    const regles = this.db.fetchAll("SELECT * FROM ConnectRegles WHERE PointId = :p AND Actif = 1 AND Operateur != 'absence'", { p: entier(point.Id) });
    if (!regles.length) return;
    const v = lecture.valeur !== undefined && lecture.valeur !== null ? flottant(lecture.valeur) : null;
    const txt = lecture.texte !== undefined && lecture.texte !== null ? String(lecture.texte) : null;
    const qualite = String(lecture.qualite ?? 'bonne');
    const n = maintenant();
    for (const r of regles) {
      const op = String(r.Operateur);
      const s1 = r.Seuil === null ? null : flottant(r.Seuil), s2 = r.Seuil2 === null ? null : flottant(r.Seuil2);
      if (op === 'palier') { this.palier(point, r, v); continue; }
      if (op !== 'qualite' && v === null && txt === null) continue;
      const active = this.alarmeActive('regle', entier(point.PasserelleId), entier(point.Id), entier(r.Id), null);
      let cond = false;
      if (op === 'sup') cond = v !== null && s1 !== null && (active && s2 !== null && s2 < s1 ? v > s2 : v > s1);
      else if (op === 'inf') cond = v !== null && s1 !== null && (active && s2 !== null && s2 > s1 ? v < s2 : v < s1);
      else if (op === 'hors_plage') cond = v !== null && s1 !== null && s2 !== null && (v < s1 || v > s2);
      else if (op === 'egal' || op === 'different') {
        const attendu = String(r.ValeurTexte ?? '').trim();
        const na = nombre(attendu);
        const egal = attendu !== ''
          ? (String(txt ?? nombreFr(v, 6)).trim().toLowerCase() === attendu.toLowerCase() || (v !== null && na !== null && Math.abs(v - na) < 1e-9))
          : (v !== null && s1 !== null && Math.abs(v - s1) < 1e-9);
        cond = op === 'egal' ? egal : !egal;
      } else if (op === 'qualite') cond = qualite === 'mauvaise';
      this.appliquer(point, r, cond, active, v, txt, n);
    }
  }
  appliquer(point, r, cond, active, v, txt, n) {
    if (!cond) {
      if (r.EnCoursDepuis !== null) this.db.execute('UPDATE ConnectRegles SET EnCoursDepuis = NULL WHERE Id = ?', [entier(r.Id)]);
      if (active) this.fermer(entier(active.Id));
      return;
    }
    if (active) return;
    let depuis = r.EnCoursDepuis;
    if (depuis === null) { depuis = n; this.db.execute('UPDATE ConnectRegles SET EnCoursDepuis = ? WHERE Id = ?', [depuis, entier(r.Id)]); }
    if (maintenantTs() - (ts(depuis) ?? 0) < entier(r.DelaiMinutes ?? 0) * 60) return;
    this.ouvrir({ origine: 'regle', passerelle: entier(point.PasserelleId), point: entier(point.Id), regle: entier(r.Id), gravite: String(r.Gravite), valeur: v,
      message: this.messageRegle(point, r, v, txt), demande: !vide(r.CreerDemande), notifier: !vide(r.Notifier), detail: 'Règle : ' + this.texteRegle(point, r) });
  }
  /** « supérieur à 27 °C (fin sous 25 °C) », ou en anglais pour l'écran. */
  texteRegle(point, r, en = false) {
    const u = (x) => Alarmes.avecUnite(x === null || x === undefined ? null : flottant(x), point);
    const op = String(r.Operateur), txt = String(r.ValeurTexte ?? '').trim(), d = entier(r.DelaiMinutes ?? 0);
    let t;
    if (en) {
      t = { sup: () => 'above ' + u(r.Seuil) + (r.Seuil2 !== null ? ' (ends below ' + u(r.Seuil2) + ')' : ''),
        inf: () => 'below ' + u(r.Seuil) + (r.Seuil2 !== null ? ' (ends above ' + u(r.Seuil2) + ')' : ''),
        hors_plage: () => 'outside the range ' + u(r.Seuil) + ' – ' + u(r.Seuil2),
        egal: () => 'equal to ' + (txt !== '' ? `“${txt}”` : u(r.Seuil)), different: () => 'different from ' + (txt !== '' ? `“${txt}”` : u(r.Seuil)),
        qualite: () => 'faulty value (sensor or device)', absence: () => `no value received for ${d} min`, palier: () => 'every ' + u(r.Seuil) }[op]?.() ?? op;
      if (d > 0 && !['absence', 'palier'].includes(op)) t += ` for ${d} min`;
      return t;
    }
    t = { sup: () => 'supérieur à ' + u(r.Seuil) + (r.Seuil2 !== null ? ' (fin sous ' + u(r.Seuil2) + ')' : ''),
      inf: () => 'inférieur à ' + u(r.Seuil) + (r.Seuil2 !== null ? ' (fin au-dessus de ' + u(r.Seuil2) + ')' : ''),
      hors_plage: () => 'hors de la plage ' + u(r.Seuil) + ' – ' + u(r.Seuil2),
      egal: () => 'égal à ' + (txt !== '' ? `« ${r.ValeurTexte} »` : u(r.Seuil)), different: () => 'différent de ' + (txt !== '' ? `« ${r.ValeurTexte} »` : u(r.Seuil)),
      qualite: () => 'valeur en défaut (capteur ou équipement)', absence: () => `aucune valeur reçue depuis ${d} min`, palier: () => 'tous les ' + u(r.Seuil) }[op]?.() ?? op;
    if (d > 0 && !['absence', 'palier'].includes(op)) t += ` pendant ${d} min`;
    return t;
  }
  messageRegle(point, r, v, txt) {
    const valeur = txt !== null && txt !== '' && v === null ? `« ${txt} »` : Alarmes.avecUnite(v, point);
    const nom = String(r.Nom ?? '').trim();
    const base = nom !== '' ? nom : `« ${point.Nom} » ` + this.texteRegle(point, r);
    return base + (r.Operateur === 'qualite' ? '' : ` — valeur : ${valeur}`);
  }
  palier(point, r, v) {
    const pas = flottant(r.Seuil ?? 0);
    if (v === null || pas <= 0) return;
    const atteint = Math.floor(v / pas) * pas;
    if (r.DernierPalier === null) { this.db.execute('UPDATE ConnectRegles SET DernierPalier = ? WHERE Id = ?', [atteint, entier(r.Id)]); return; }
    const precedent = flottant(r.DernierPalier);
    if (atteint < precedent) { this.db.execute('UPDATE ConnectRegles SET DernierPalier = ? WHERE Id = ?', [atteint, entier(r.Id)]); return; }
    if (atteint < precedent + pas) return;
    this.db.execute('UPDATE ConnectRegles SET DernierPalier = ? WHERE Id = ?', [atteint, entier(r.Id)]);
    const nom = String(r.Nom ?? '').trim() || 'Maintenance conditionnelle';
    const id = this.ouvrir({ origine: 'regle', passerelle: entier(point.PasserelleId), point: entier(point.Id), regle: entier(r.Id), gravite: String(r.Gravite), valeur: v,
      message: `${nom} : « ${point.Nom} » a atteint ` + Alarmes.avecUnite(atteint, point), demande: !vide(r.CreerDemande), notifier: !vide(r.Notifier),
      detail: 'Règle : ' + this.texteRegle(point, r) + ' — valeur lue : ' + Alarmes.avecUnite(v, point), ponctuelle: true });
    if (id) this.fermer(id);
  }
  /** Règles « absence de valeur » : à chaque passage, même sans lecture. */
  evaluerAbsences() {
    const regles = this.db.fetchAll(`SELECT r.*, pt.Nom AS PointNom, pt.PasserelleId, pt.DerniereLecture, pt.Unite, pt.Decimales, pt.Nom AS Nom_point
        FROM ConnectRegles r JOIN ConnectPoints pt ON pt.Id = r.PointId JOIN ConnectPasserelles pa ON pa.Id = pt.PasserelleId
       WHERE r.Actif = 1 AND r.Operateur = 'absence' AND pt.Actif = 1 AND pa.Actif = 1`);
    for (const r of regles) {
      const point = { Id: entier(r.PointId), Nom: String(r.PointNom), PasserelleId: entier(r.PasserelleId), Unite: r.Unite, Decimales: r.Decimales };
      const derniere = r.DerniereLecture ? (ts(r.DerniereLecture) ?? 0) : 0;
      const cond = (maintenantTs() - derniere) >= entier(r.DelaiMinutes) * 60;
      const active = this.alarmeActive('regle', point.PasserelleId, point.Id, entier(r.Id), null);
      if (!cond) { if (active) this.fermer(entier(active.Id)); continue; }
      if (active) continue;
      const nom = String(r.Nom ?? '').trim();
      this.ouvrir({ origine: 'regle', passerelle: point.PasserelleId, point: point.Id, regle: entier(r.Id), gravite: String(r.Gravite), valeur: null,
        message: (nom !== '' ? `${nom} : ` : '') + `aucune valeur de « ${point.Nom} » depuis ` + (derniere ? jourHeure(derniere) : 'sa création'),
        demande: !vide(r.CreerDemande), notifier: !vide(r.Notifier), detail: 'Règle : ' + this.texteRegle(point, r) });
    }
  }

  // ── Connexion et équipement ────────────────────────────────────────────
  connexion(passerelle, enDefaut, message, echecs) {
    const active = this.alarmeActive('connexion', entier(passerelle.Id), null, null, 'connexion');
    if (!enDefaut) { if (active) this.fermer(entier(active.Id)); return; }
    if (active || echecs < 3) return;
    this.ouvrir({ origine: 'connexion', passerelle: entier(passerelle.Id), code: 'connexion', gravite: 'majeure',
      message: `Connexion « ${passerelle.Nom} » injoignable : ${message}`, demande: false, notifier: true, detail: `${echecs} collectes de suite en échec.` });
  }
  synchroniserEquipement(passerelle, liste, versDemande) {
    const vues = new Set();
    for (const a of liste) {
      const code = couper(((a.equipement ?? '') + ':' + (a.code ?? '')).trim(), 120);
      vues.add(code);
      if (this.alarmeActive('equipement', entier(passerelle.Id), null, null, code)) continue;
      let g = String(a.gravite ?? 'mineure').toLowerCase();
      g = GRAVITES.includes(g) ? g : (['major', 'high', 'haute'].includes(g) ? 'majeure' : (['critical', 'urgent', 'urgente'].includes(g) ? 'critique' : 'mineure'));
      this.ouvrir({ origine: 'equipement', passerelle: entier(passerelle.Id), code, gravite: g,
        message: ((a.equipement ?? '') !== '' ? a.equipement + ' — ' : '').trim() + (a.message ?? 'Alarme'),
        demande: versDemande && ['majeure', 'critique'].includes(g), notifier: true, detail: `Alarme signalée par l'équipement (connexion « ${passerelle.Nom} »).` });
    }
    for (const a of this.db.fetchAll("SELECT Id, Code FROM ConnectAlarmes WHERE Origine = 'equipement' AND PasserelleId = :p AND Etat = 'active'", { p: entier(passerelle.Id) })) {
      if (!vues.has(String(a.Code))) this.fermer(entier(a.Id));
    }
  }

  // ── Ouverture, fermeture ───────────────────────────────────────────────
  alarmeActive(origine, passerelle, point, regle, code) {
    const w = ['Origine = :o', 'PasserelleId = :pa', "Etat = 'active'"], p = { o: origine, pa: passerelle };
    if (point !== null) { w.push('PointId = :pt'); p.pt = point; }
    if (regle !== null) { w.push('RegleId = :r'); p.r = regle; }
    if (code !== null) { w.push('Code = :c'); p.c = code; }
    return this.db.fetchOne('SELECT * FROM ConnectAlarmes WHERE ' + w.join(' AND '), p);
  }
  ouvrir(a) {
    const n = maintenant();
    this.db.execute(`INSERT INTO ConnectAlarmes (PointId, RegleId, PasserelleId, Origine, Code, Gravite, Message, ValeurDeclenchement, Debut, Etat, Acquittee)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0)`,
      [a.point ?? null, a.regle ?? null, a.passerelle ?? null, a.origine, a.code ?? null, a.gravite ?? 'majeure', couper(String(a.message), 500), a.valeur ?? null, n]);
    const id = this.db.lastId();
    this.ouvertes.push(id);
    let demandeId = null;
    if (!vide(a.demande)) {
      try { demandeId = this.demande(a); } catch (_) { /* demande automatique impossible : l'alarme reste */ }
      if (demandeId) this.db.execute('UPDATE ConnectAlarmes SET DemandeId = ? WHERE Id = ?', [demandeId, id]);
    }
    return id;
  }
  fermer(id) {
    this.db.execute("UPDATE ConnectAlarmes SET Etat = 'terminee', Fin = ? WHERE Id = ? AND Etat = 'active'", [maintenant(), id]);
    this.fermees.push(id);
  }
  /** Demande d'intervention, rattachée à la précédente encore ouverte (anti-rafale). */
  demande(a) {
    let w = "a.Origine = :o AND a.PasserelleId = :pa AND a.DemandeId IS NOT NULL AND d.Statut NOT IN ('Traité', 'Refusé')";
    const p = { o: a.origine, pa: entier(a.passerelle ?? 0) };
    if (!vide(a.regle)) { w += ' AND a.RegleId = :r'; p.r = entier(a.regle); } else if (!vide(a.code)) { w += ' AND a.Code = :c'; p.c = String(a.code); }
    if (vide(a.ponctuelle)) {
      const prec = this.db.fetchOne(`SELECT a.DemandeId FROM ConnectAlarmes a JOIN DemandesIntervention d ON d.Id = a.DemandeId WHERE ${w} ORDER BY a.Id DESC LIMIT 1`, p);
      if (prec) return entier(prec.DemandeId);
    }
    const pa = !vide(a.passerelle) ? this.db.fetchOne('SELECT pa.Nom, b.Nom AS BatimentNom FROM ConnectPasserelles pa LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId WHERE pa.Id = :id', { id: entier(a.passerelle) }) : null;
    const pt = !vide(a.point) ? this.db.fetchOne(`SELECT pt.Nom, pt.EquipementId, e.Numero AS EquipementNumero, e.Batiment, e.Etage, e.NumeroBureau
        FROM ConnectPoints pt LEFT JOIN Equipements e ON e.Id = pt.EquipementId WHERE pt.Id = :id`, { id: entier(a.point) }) : null;
    const batiment = String(pt?.Batiment ?? '') || String(pa?.BatimentNom ?? '');
    const urgence = { critique: 'Urgente', majeure: 'Haute', mineure: 'Normale', info: 'Basse' }[a.gravite ?? 'majeure'] ?? 'Normale';
    const lignes = [`Alarme détectée par Larka Connect le ${jourHeure(maintenantTs())}.`, '', String(a.message)];
    if (!vide(a.detail)) lignes.push(String(a.detail));
    if (pt) lignes.push('Point : ' + pt.Nom + (!vide(pt.EquipementNumero) ? ' — équipement ' + pt.EquipementNumero : ''));
    if (pa) lignes.push('Connexion : ' + pa.Nom);
    lignes.push('Gravité : ' + (a.gravite ?? 'majeure'));
    const u = compteTechnique(this.db, hacher, aujourdhui);
    this.db.execute(`INSERT INTO DemandesIntervention (Titre,Description,Batiment,Bureau,Urgence,Statut,UtilisateurId,NomDeclarant,DateCreation,EmailDemandeur,TelDemandeur,PourAutrui,NomAutrui,EmailAutrui,TelAutrui,TypeLocalisation,ArchiveData)
                     VALUES (:titre,:description,:batiment,:bureau,:urgence,'Nouveau',:uid,:nom,:date,'','',0,'','','','Standard',NULL)`,
      { titre: couper('Alarme technique : ' + a.message, 150), description: lignes.join('\n'), batiment, bureau: (String(pt?.Etage ?? '') + ' ' + String(pt?.NumeroBureau ?? '')).trim(),
        urgence, uid: u.Id, nom: `${u.Prenom} ${u.Nom}`, date: maintenant() });
    return this.db.lastId();
  }
}
export { dateHeure };

// Porte api/routes/maintenance.php : interventions, devis, factures, contrats.
// (Les plans de maintenance — préventif, contrôles — sont dans plans-maintenance.js.)
import { ErreurApi, NON_TRAITE, entier, decimal, vide, ouNull, entierOuNull, decimalOuNull, texte, aujourdhui, maintenant, sqlInsertion, sqlMiseAJour, noterSuppression } from '../noyau.js';

const GEST = ['Admin', 'Gestionnaire'];
const LECT = ['Admin', 'Gestionnaire', 'Visionneur'];
const z = (n) => String(n).padStart(2, '0');
/** date('d/m/Y H:i') */
const dateHeureFr = (d = new Date()) => `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}`;
/** strtotime() d'une date « AAAA-MM-JJ[ HH:MM[:SS]] », heure locale ; 0 si illisible. */
function horodatage(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(v ?? ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime() : 0;
}

// Database::sqlFamilleLabel
const libelleFamille = (a) => `CASE
                  WHEN COALESCE(${a}.Famille,'') <> '' AND COALESCE(${a}.SousFamille,'') <> '' THEN COALESCE(${a}.Famille,'') || ' / ' || COALESCE(${a}.SousFamille,'')
                  WHEN COALESCE(${a}.Famille,'')  <> '' THEN COALESCE(${a}.Famille,'')
                  WHEN COALESCE(${a}.SousFamille,'') <> '' THEN COALESCE(${a}.SousFamille,'')
                  ELSE COALESCE(${a}.InfoProduit,'')
                END`;
const COLS_BIEN_LIE = `b.Numero AS BienNumero, ${libelleFamille('b')} AS BienLabel, b.Batiment AS BienBatiment,
             b.Famille AS BienFamille, b.SousFamille AS BienSousFamille, b.InfoProduit AS BienInfoProduit,
             c.Societe AS ContratSociete, pmx.Lieu AS PlanLieu`;

const COLS_INTERV = [['Numero', 'numero'], ['Type', 'type'], ['Priorite', 'priorite'], ['TypeLiaison', 'typeLiaison'], ['BienId', 'bienId'], ['EquipementsIds', 'equipementsIds'],
  ['ContratId', 'contratId'], ['DemandeId', 'demandeId'], ['SocieteManuelle', 'societeManuelle'], ['Description', 'description'], ['DateRealisation', 'dateRealisation'],
  ['DureeHeures', 'dureeHeures'], ['Montant', 'montant'], ['MontantMainOeuvre', 'montantMainOeuvre'], ['EstRecurrente', 'estRecurrente'], ['Recurrence', 'recurrence'],
  ['DateProchaine', 'dateProchaine'], ['Statut', 'statut'], ['Commentaire', 'commentaire'], ['AgentNom', 'agentNom'], ['AgentPrenom', 'agentPrenom'], ['AgentTel', 'agentTel'],
  ['AgentEmail', 'agentEmail'], ['DateDemande', 'dateDemande'], ['DateIntervention', 'dateIntervention'], ['RelanceChamp', 'relanceChamp'], ['RelanceDate', 'relanceDate'],
  ['TypeBudget', 'typeBudget'], ['DateEnvoiMail', 'dateEnvoiMail'], ['CodeNumeroDemande', 'codeNumeroDemande'], ['MontantHT', 'montantHT'], ['NotesJSON', 'notesJSON'],
  ['DelaiAffichageDashboard', 'delaiAffichageDashboard'], ['HistoriqueModifDates', 'historiqueModifDates'], ['SansSuiviAdmin', 'sansSuiviAdmin']];
export const mapIntervention = (i) => ({ numero: i.numero ?? '', type: i.type ?? 'Préventive', priorite: i.priorite ?? '', typeLiaison: i.typeLiaison ?? 'Bien',
  bienId: entierOuNull(i.bienId), equipementsIds: i.equipementsIds ?? '', contratId: entierOuNull(i.contratId), demandeId: entierOuNull(i.demandeId),
  societeManuelle: i.societeManuelle ?? '', description: i.description ?? '', dateRealisation: ouNull(i.dateRealisation), dureeHeures: decimal(i.dureeHeures ?? 0),
  montant: decimal(i.montant ?? 0), montantMainOeuvre: decimal(i.montantMainOeuvre ?? 0), estRecurrente: vide(i.estRecurrente) ? 0 : 1, recurrence: i.recurrence ?? '',
  dateProchaine: ouNull(i.dateProchaine), statut: i.statut ?? 'Planifiée', commentaire: i.commentaire ?? '', agentNom: i.agentNom ?? '', agentPrenom: i.agentPrenom ?? '',
  agentTel: i.agentTel ?? '', agentEmail: i.agentEmail ?? '', dateDemande: ouNull(i.dateDemande), dateIntervention: ouNull(i.dateIntervention), relanceChamp: i.relanceChamp ?? '',
  relanceDate: ouNull(i.relanceDate), typeBudget: i.typeBudget ?? '', dateEnvoiMail: ouNull(i.dateEnvoiMail), codeNumeroDemande: i.codeNumeroDemande ?? '',
  montantHT: decimal(i.montantHT ?? 0), notesJSON: i.notesJSON ?? '[]', delaiAffichageDashboard: entier(i.delaiAffichageDashboard ?? 0),
  historiqueModifDates: i.historiqueModifDates ?? '[]', sansSuiviAdmin: vide(i.sansSuiviAdmin) ? 0 : 1 });
const SUIVI = [['CreatedAt', 'createdAt'], ['CreatedBy', 'createdBy'], ['UpdatedAt', 'updatedAt'], ['UpdatedBy', 'updatedBy']];
const SUIVI_MAJ = [['UpdatedAt', 'updatedAt'], ['UpdatedBy', 'updatedBy']];

// Contrats : [Colonne, paramètre, nature] — t : texte ('' par défaut), n : texte ou null, f : décimal ou null.
const CONTRAT = [['Numero', 'numero', 't'], ['Societe', 'societe', 't'], ['Type', 'type', 'Maintenance'], ['Description', 'description', 't'], ['Perimetre', 'perimetre', 't'],
  ['EquipementsIds', 'equipementsIds', 't'], ['DateDebut', 'dateDebut', 'd'], ['DateFin', 'dateFin', 'd'], ['AlerteJoursAvant', 'alerteJoursAvant', 'i30'],
  ['MontantAnnuel', 'montantAnnuel', 'f0'], ['Frequence', 'frequence', 'Annuelle'], ['ContactNom', 'contactNom', 't'], ['ContactTel', 'contactTel', 't'],
  ['ContactEmail', 'contactEmail', 't'], ['ContactsJSON', 'contactsJSON', 'n'], ['Statut', 'statut', 'Actif'], ['Commentaire', 'commentaire', 't'],
  ['OptionTarifaire', 'optionTarifaire', 'n'], ['PuissanceSouscrite', 'puissanceSouscrite', 'f'], ['PrixBaseHT', 'prixBaseHT', 'f'], ['PrixHPHT', 'prixHPHT', 'f'],
  ['PrixHCHT', 'prixHCHT', 'f'], ['AbonnementHT', 'abonnementHT', 'f'], ['FournisseurEnergie', 'fournisseurEnergie', 'n'], ['Fluide', 'fluide', 'n'], ['HCDebut', 'hcDebut', 'n'],
  ['HCFin', 'hcFin', 'n'], ['AbonnementTTC', 'abonnementTTC', 'f'], ['PrixBaseTTC', 'prixBaseTTC', 'f'], ['TVARate', 'tvaRate', 'f'], ['TVAKwh', 'tvaKwh', 'f'], ['TVAAbo', 'tvaAbo', 'f'],
  ['PrixHPTTC', 'prixHPTTC', 'f'], ['PrixHCTTC', 'prixHCTTC', 'f'], ['HtaHPHS', 'htaHPHS', 'f'], ['HtaHPHSTTC', 'htaHPHSTTC', 'f'], ['HtaHCHS', 'htaHCHS', 'f'], ['HtaHCHSTTC', 'htaHCHSTTC', 'f'],
  ['HtaHPBS', 'htaHPBS', 'f'], ['HtaHPBSTTC', 'htaHPBSTTC', 'f'], ['HtaHCBS', 'htaHCBS', 'f'], ['HtaHCBSTTC', 'htaHCBSTTC', 'f'], ['HtaCEE', 'htaCEE', 'f'], ['HtaCEETTC', 'htaCEETTC', 'f'],
  ['HtaCapa', 'htaCapa', 'f'], ['HtaCapaTTC', 'htaCapaTTC', 'f'], ['HtaTVALignes', 'htaTVALignes', 'n'], ['ReferentClient', 'referentClient', 'n'], ['ReferenceContrat', 'referenceContrat', 'n'],
  ['TypeCompteur', 'typeCompteur', 'n'], ['ChauffageR1', 'chauffageR1', 'f'], ['ChauffageR2', 'chauffageR2', 'f'], ['EauAbonnementHT', 'eauAbonnementHT', 'f'], ['EauAbonnementTTC', 'eauAbonnementTTC', 'f'],
  ['EauTVAAbo', 'eauTVAAbo', 'f'], ['EauPrixM3HT', 'eauPrixM3HT', 'f'], ['EauPrixM3TTC', 'eauPrixM3TTC', 'f'], ['EauTVAM3', 'eauTVAM3', 'f'], ['GazAbonnementHT', 'gazAbonnementHT', 'f'],
  ['GazAbonnementTTC', 'gazAbonnementTTC', 'f'], ['GazTVAAbo', 'gazTVAAbo', 'f'], ['GazPrixM3HT', 'gazPrixM3HT', 'f'], ['GazPrixM3TTC', 'gazPrixM3TTC', 'f'], ['GazTVAM3', 'gazTVAM3', 'f']];
function mapContrat(c) {
  const p = {};
  for (const [, k, nature] of CONTRAT) {
    const v = c[k];
    p[k] = nature === 't' ? (v ?? '') : nature === 'n' ? (v ?? null) : nature === 'f' ? decimalOuNull(v) : nature === 'd' ? ouNull(v)
      : nature === 'f0' ? decimal(v ?? 0) : nature === 'i30' ? entier(v ?? 30) : (v ?? nature);
  }
  return p;
}

import { champsPerso } from '../champs-perso.js';

export default function (s) {
  const db = s.db;
  const intervention = (id) => db.fetchOne('SELECT * FROM Interventions WHERE Id = :id', { id });

  // ── Numérotation (Database::numeroSuivant, dedoublonnerNumero) ────────────
  function numeroSuivant(table, prefixe, famille = null, plancher = 0) {
    const motif = famille === null ? new RegExp('^' + prefixe.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&') + '(\\d+)$')
      : new RegExp('^' + famille.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&') + '\\d{6}-(\\d+)$');
    let max = 0;
    for (const l of db.fetchAll(`SELECT Numero FROM ${table} WHERE Numero LIKE :p`, { p: (famille ?? prefixe) + '%' })) {
      const m = motif.exec(String(l.Numero)); if (m) max = Math.max(max, entier(m[1]));
    }
    return prefixe + String(Math.max(max, plancher) + 1).padStart(4, '0');
  }
  const moisCourant = () => { const d = new Date(); return `${d.getFullYear()}${z(d.getMonth() + 1)}`; };
  const numeroIntervention = () => numeroSuivant('Interventions', `INT-${moisCourant()}-`);
  const numeroFacture = () => numeroSuivant('Factures', `FAC-${moisCourant()}-`, 'FAC-', entier(db.valeur('SELECT COUNT(*) FROM Factures')));
  function dedoublonner(table, id, numero, motif, generer) {
    if (id <= 0 || !motif.test(numero)) return;
    for (let essai = 0; essai < 5; essai++) {
      if (entier(db.valeur(`SELECT COUNT(*) FROM ${table} WHERE Numero = :n AND Id < :id`, { n: numero, id })) === 0) return;
      numero = generer();
      db.execute(`UPDATE ${table} SET Numero = :n WHERE Id = :id`, { n: numero, id });
    }
  }
  s.numeroIntervention = numeroIntervention;
  s.numeroSuivant = numeroSuivant;

  s.route('interv_autonumero', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireRole(s.requireAuth(), GEST);
    return { numero: numeroIntervention() };
  });

  // ── Interventions prévues ─────────────────────────────────────────────────
  s.interventionsPrevues = () => {
    const toutes = db.fetchAll(`SELECT i.*, ${COLS_BIEN_LIE}
             FROM Interventions i
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             WHERE i.Statut = 'Planifiée'
             ORDER BY i.DateIntervention ASC, i.Id DESC`);
    const d = new Date(); const minuit = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    return toutes.filter(i => {
      const type = i.Type ?? '';
      if (vide(i.PlanId) && (type === 'Préventive' || type === 'Contrôle réglementaire')) return true;
      if (vide(i.DateIntervention)) return false;
      const t = horodatage(i.DateIntervention);
      if (!t) return false;
      const limite = new Date(minuit); limite.setDate(limite.getDate() + entier(i.DelaiAffichageDashboard ?? 0));
      return t <= limite.getTime();
    });
  };
  s.interventionsEnCours = () => db.fetchAll(`SELECT i.*, ${COLS_BIEN_LIE}
             FROM Interventions i
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             WHERE i.Statut = 'En cours'
             ORDER BY i.UpdatedAt DESC, i.Id DESC
             LIMIT 20`);
  s.route('interventions_prevues', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireLecture(s.requireAuth(), LECT, 'interventions');
    return s.interventionsPrevues();
  });
  s.route('modifier_date_prevue', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    s.requireRole(s.requireAuth(), GEST);
    const b = c.body(), inv = intervention(c.id);
    if (!inv) return 'OK';
    let hist; try { hist = JSON.parse(inv.HistoriqueModifDates ?? '[]'); } catch (_) { hist = []; }
    if (!Array.isArray(hist)) hist = [];
    const nouvelle = b.nouvelleDate ?? '';
    hist.push({ ancienneDate: inv.DateIntervention ?? '', nouvelleDate: nouvelle, qui: b.qui ?? '', raison: b.raison ?? '', dateModif: maintenant() });
    db.execute('UPDATE Interventions SET DateIntervention=:date, DateProchaine=:dateP, HistoriqueModifDates=:hist, UpdatedAt=:now WHERE Id=:id',
      { date: nouvelle, dateP: nouvelle, hist: JSON.stringify(hist), now: maintenant(), id: c.id });
    return 'OK';
  });
  s.route('realiser_prevue', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const t = maintenant();
    db.execute("UPDATE Interventions SET Statut='Archivée', DateRealisation=:dr, DateValidation=:dv, DateArchivage=:da, UpdatedAt=:now, UpdatedBy=:login WHERE Id=:id",
      { dr: aujourdhui(), dv: t, da: t, now: t, login: user.Login, id: c.id });
    return 'OK';
  });

  // ── Clôture, prise en charge, délégation, archivage ───────────────────────
  s.route('valider_intervention', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const b = c.body(), commentaire = texte(b.commentaire), cloturerDemande = !vide(b.cloturer_demande);
    const interv = intervention(c.id);
    if (!interv) throw new ErreurApi('Intervention introuvable.', 404);
    const typeBudget = texte(interv.TypeBudget), dateRea = texte(interv.DateRealisation), dateEnvoi = texte(interv.DateEnvoiMail);
    if (vide(interv.SansSuiviAdmin)) {
      const manquants = [];
      if (typeBudget === '') manquants.push('CBDC / CHMA');
      if (dateRea === '') manquants.push('Date de réalisation');
      if (dateEnvoi === '') manquants.push('Date envoi mail');
      if (manquants.length) throw new ErreurApi(`Clôture impossible : champs manquants sur l'intervention — ${manquants.join(', ')}. Éditez l'intervention pour les renseigner, ou cochez « Pas de suivi administratif » si elle n'en nécessite pas.`);
    }
    db.execute("UPDATE Interventions SET Statut='Validée', DateValidation=:d WHERE Id=:id", { d: maintenant(), id: c.id });
    if (commentaire !== '') {
      const existant = texte(interv.Commentaire);
      const ligne = `[Clôture ${dateHeureFr()} — ${user.Login ?? '?'}] ${commentaire}`;
      db.execute('UPDATE Interventions SET Commentaire=:c, UpdatedAt=:dt, UpdatedBy=:by WHERE Id=:id',
        { c: existant === '' ? ligne : existant + '\n\n' + ligne, dt: maintenant(), by: user.Login, id: c.id });
    }
    let demandeCloturee = false;
    const demandeId = entier(interv.DemandeId ?? 0);
    if (cloturerDemande && demandeId > 0) {
      const l = db.fetchOne('SELECT Statut, CommentaireAdmin FROM DemandesIntervention WHERE Id=:id', { id: demandeId });
      if (l && !['Traité', 'Refusé'].includes(l.Statut ?? '')) {
        const existant = texte(l.CommentaireAdmin);
        const refBon = typeBudget !== '' ? typeBudget + (dateEnvoi !== '' ? ` (envoyé le ${dateEnvoi})` : '') : '';
        const ligne = `[Clôture ${dateHeureFr()} — ${user.Login ?? '?'}${refBon !== '' ? ' — ' + refBon : ''}] ${commentaire !== '' ? commentaire : 'Intervention terminée.'}`;
        db.execute("UPDATE DemandesIntervention SET Statut='Traité', CommentaireAdmin=:c, DateTraitement=:dt WHERE Id=:id",
          { c: existant === '' ? ligne : existant + '\n\n' + ligne, dt: maintenant(), id: demandeId });
        demandeCloturee = true;
      }
    }
    return { demandeCloturee };
  });
  s.route('prise_en_charge_intervention', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const interv = intervention(c.id);
    if (!interv) throw new ErreurApi('Intervention introuvable.', 404);
    db.execute('UPDATE Interventions SET AgentNom = :nom, AgentPrenom = :prenom, AgentTel = :tel, AgentEmail = :email, UpdatedAt = :dt, UpdatedBy = :by WHERE Id = :id',
      { nom: texte(user.Nom), prenom: texte(user.Prenom), tel: texte(user.TelMobile ?? user.TelPro ?? user.Tel ?? ''), email: texte(user.Email), dt: maintenant(), by: user.Login, id: c.id });
    if (!vide(interv.DemandeId)) db.execute("UPDATE DemandesIntervention SET Statut='En cours' WHERE Id=:id AND Statut='Nouveau'", { id: entier(interv.DemandeId) });
    return 'OK';
  });
  s.route('deleguer_intervention', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const interv = intervention(c.id);
    if (!interv) throw new ErreurApi('Intervention introuvable.', 404);
    const b = c.body();
    const nom = texte(b.agentNom), prenom = texte(b.agentPrenom), motif = texte(b.motif);
    if (!nom) throw new ErreurApi('Le nom du nouvel agent est obligatoire.');
    const ancien = `${interv.AgentPrenom ?? ''} ${interv.AgentNom ?? ''}`.trim(), nouveau = `${prenom} ${nom}`.trim();
    const parQui = `${user.Prenom ?? ''} ${user.Nom ?? ''}`.trim();
    const entree = `[Délégation ${dateHeureFr()}] ${ancien} → ${nouveau} par ${parQui}` + (motif ? ` — Motif : ${motif}` : '');
    db.execute('UPDATE Interventions SET AgentNom=:nom, AgentPrenom=:prenom, AgentTel=:tel, AgentEmail=:email, Commentaire=:com, UpdatedAt=:dt, UpdatedBy=:by WHERE Id=:id',
      { nom, prenom, tel: texte(b.agentTel), email: texte(b.agentEmail), com: ((interv.Commentaire ?? '') + '\n' + entree).trim(), dt: maintenant(), by: user.Login, id: c.id });
    return { message: `Intervention déléguée à ${nouveau}.` };
  });
  s.route('delaisser_intervention', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const interv = intervention(c.id);
    if (!interv) throw new ErreurApi('Intervention introuvable.', 404);
    const ancien = `${interv.AgentPrenom ?? ''} ${interv.AgentNom ?? ''}`.trim(), parQui = `${user.Prenom ?? ''} ${user.Nom ?? ''}`.trim();
    db.execute("UPDATE Interventions SET AgentNom='', AgentPrenom='', AgentTel='', AgentEmail='', Commentaire=:com, UpdatedAt=:dt, UpdatedBy=:by WHERE Id=:id",
      { com: ((interv.Commentaire ?? '') + '\n' + `[Délaissée ${dateHeureFr()}] ${ancien} a été retiré par ${parQui}`).trim(), dt: maintenant(), by: user.Login, id: c.id });
    return 'OK';
  });
  s.route('archiver_intervention', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    s.requireRole(s.requireAuth(), GEST);
    db.execute("UPDATE Interventions SET Statut='Archivée', DateArchivage=:d WHERE Id=:id", { d: maintenant(), id: c.id });
    return 'OK';
  });
  s.route('interventions_archivees', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireLecture(s.requireAuth(), LECT, 'interventions');
    return db.fetchAll(`SELECT i.*, d.Titre AS DemandeTitre, b.Numero AS BienNumero,
                    pm.Numero AS PlanNumero, pm.Titre AS PlanTitre
             FROM Interventions i
             LEFT JOIN DemandesIntervention d ON i.DemandeId=d.Id
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN PlansMaintenance pm ON i.PlanId=pm.Id
             WHERE i.Statut = 'Archivée'
             ORDER BY i.DateArchivage DESC, i.Id DESC`);
  });

  // ── Interventions ─────────────────────────────────────────────────────────
  // Database::lieuPropre / poserLieuIntervention : le lieu n'est écrit que s'il est envoyé.
  const lieuPropre = (v) => { const t = String(v ?? '').replace(/\s+/gu, ' ').trim(); return t === '' ? null : [...t].slice(0, 120).join(''); };
  const poserLieu = (id, lieu) => db.execute('UPDATE Interventions SET Lieu = :l WHERE Id = :id', { l: lieuPropre(lieu), id });
  s.lieuPropre = lieuPropre;
  const casesInterv = champsPerso(s);
  s.ajouterIntervention = (i, login) => {
    i = { ...i };
    if (vide(i.numero)) i.numero = numeroIntervention();
    const t = maintenant();
    db.execute(sqlInsertion('Interventions', [...COLS_INTERV, ...SUIVI]), { ...mapIntervention(i), createdAt: t, createdBy: login, updatedAt: t, updatedBy: login });
    const id = db.lastId();
    if ('lieu' in i) poserLieu(id, i.lieu);
    dedoublonner('Interventions', id, String(i.numero), /^INT-\d{6}-\d+$/, numeroIntervention);
    if (!vide(i.demandeId)) db.execute("UPDATE DemandesIntervention SET Statut='En cours' WHERE Id=:id AND Statut='Nouveau'", { id: entier(i.demandeId) });
    return id;
  };
  s.supprimerIntervention = (id, login) => {
    const i = intervention(id);
    if (!i) return;
    for (const l of db.fetchAll('SELECT StockId, Quantite FROM IntervStockLignes WHERE InterventionId = :id', { id })) s.restituerStock(entier(l.StockId), entier(l.Quantite));
    db.execute('DELETE FROM IntervStockLignes WHERE InterventionId = :id', { id });
    db.execute('DELETE FROM IntervDevisLignes WHERE InterventionId = :id', { id });
    db.execute("DELETE FROM Documents WHERE EntiteType = 'Intervention' AND EntiteId = :id", { id });
    db.execute('DELETE FROM FactureInterventions WHERE InterventionId = :id', { id });
    noterSuppression(db, 'Interventions', id, i.Numero, i.Description, login);
    db.execute('DELETE FROM Interventions WHERE Id = :id', { id });
  };
  s.route('interventions', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, 'interventions');
    if (c.methode === 'GET') {
      if (!vide(c.q.paginated)) {
        const limit = Math.max(1, Math.min(1000, c.q.limit !== undefined ? entier(c.q.limit) : 100));
        const offset = Math.max(0, c.q.offset !== undefined ? entier(c.q.offset) : 0);
        const ou = ["i.Statut != 'Archivée'"], p = {};
        if (!vide(c.q.statut)) { ou.push('i.Statut = :statut'); p.statut = c.q.statut; }
        if (!vide(c.q.assignee) && entier(c.q.assignee)) {
          const u = db.fetchOne('SELECT Nom, Prenom FROM Utilisateurs WHERE Id = :id', { id: entier(c.q.assignee) });
          if (u) { ou.push("(LOWER(COALESCE(i.AgentNom,'')) = LOWER(:agNom) AND LOWER(COALESCE(i.AgentPrenom,'')) = LOWER(:agPrenom))"); p.agNom = texte(u.Nom); p.agPrenom = texte(u.Prenom); }
          else ou.push('1 = 0');
        }
        if (!vide(c.q.bien_id) && entier(c.q.bien_id)) { ou.push('i.BienId = :bien_id'); p.bien_id = entier(c.q.bien_id); }
        const where = 'WHERE ' + ou.join(' AND ');
        return { items: db.fetchAll(`SELECT i.*, d.Titre AS DemandeTitre, ${COLS_BIEN_LIE}
             FROM Interventions i
             LEFT JOIN DemandesIntervention d ON i.DemandeId=d.Id
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             ${where}
             ORDER BY i.Id DESC
             LIMIT ${limit} OFFSET ${offset}`, p),
          total: entier(db.valeur(`SELECT COUNT(*) AS n FROM Interventions i ${where}`, p)), limit, offset };
      }
      return db.fetchAll(`SELECT i.*, d.Titre AS DemandeTitre, ${COLS_BIEN_LIE},
             (SELECT COALESCE(SUM(fi.MontantLigne),0) FROM FactureInterventions fi WHERE fi.InterventionId = i.Id) AS TotalFacture,
             (SELECT COUNT(*) FROM FactureInterventions fi WHERE fi.InterventionId = i.Id) AS NbFactures,
             (SELECT GROUP_CONCAT(f.TypeBudget, ', ') FROM FactureInterventions fi JOIN Factures f ON f.Id = fi.FactureId WHERE fi.InterventionId = i.Id AND COALESCE(f.TypeBudget,'') <> '') AS CbdcFactures,
             (SELECT COUNT(DISTINCT fi2.InterventionId) FROM FactureInterventions fi2 WHERE fi2.FactureId IN (SELECT fx.FactureId FROM FactureInterventions fx WHERE fx.InterventionId = i.Id) AND fi2.InterventionId <> i.Id) AS NbInterventionsLiees
             FROM Interventions i
             LEFT JOIN DemandesIntervention d ON i.DemandeId=d.Id
             LEFT JOIN Biens b ON i.BienId=b.Id
             LEFT JOIN Contrats c ON i.ContratId=c.Id
             LEFT JOIN PlansMaintenance pmx ON i.PlanId=pmx.Id
             WHERE i.Statut != 'Archivée'
             ORDER BY i.Id DESC`);
    }
    s.requireRole(user, GEST);
    if (c.methode === 'POST') {
      const b = c.body();
      const id = s.ajouterIntervention(b, user.Login);
      if (b.champsPerso && typeof b.champsPerso === 'object') casesInterv.valeurs('interventions', id, b.champsPerso);
      return { id };
    }
    if (c.methode === 'PUT') {
      const b = c.body();
      const avant = db.fetchOne('SELECT TypeBudget, MontantHT, OrigineSuiviAdmin FROM Interventions WHERE Id = :id', { id: c.id });
      const p = mapIntervention(b);
      db.execute(sqlMiseAJour('Interventions', [...COLS_INTERV, ...SUIVI_MAJ]), { ...p, updatedAt: maintenant(), updatedBy: user.Login, id: c.id });
      if ('lieu' in b) poserLieu(c.id, b.lieu);
      // Un champ du suivi administratif modifié à la main perd son origine Chorus.
      if (avant) {
        let orig; try { orig = JSON.parse(String(avant.OrigineSuiviAdmin ?? '')) || {}; } catch (_) { orig = {}; }
        if (typeof orig !== 'object' || Array.isArray(orig)) orig = {};
        let change = false;
        for (const [col, cle] of [['TypeBudget', 'typeBudget'], ['MontantHT', 'montantHT']]) {
          if (!(col in orig) || !(cle in p)) continue;
          const a = avant[col] ?? '', n = p[cle] ?? '';
          const egal = col === 'MontantHT' ? Math.abs(Number(a) - Number(n)) < 0.005 && ((a === null || a === '') === (n === null || n === '')) : String(a).trim() === String(n).trim();
          if (!egal) { delete orig[col]; change = true; }
        }
        if (change) db.execute('UPDATE Interventions SET OrigineSuiviAdmin = :o WHERE Id = :id', { o: Object.keys(orig).length ? JSON.stringify(orig) : '', id: c.id });
      }
      if (b.champsPerso && typeof b.champsPerso === 'object') casesInterv.valeurs('interventions', c.id, b.champsPerso);
      if (p.demandeId) {
        const statutDemande = (p.statut === 'Validée' || p.statut === 'Archivée') ? 'Traité' : p.statut === 'En cours' ? 'En cours' : null;
        if (statutDemande) db.execute('UPDATE DemandesIntervention SET Statut=:s WHERE Id=:id', { s: statutDemande, id: p.demandeId });
      }
      return 'OK';
    }
    if (c.methode === 'DELETE') { s.supprimerIntervention(c.id, user.Login); return 'OK'; }
    return NON_TRAITE;
  });

  // ── Devis ─────────────────────────────────────────────────────────────────
  const mapDevis = (d) => ({ numero: d.numeroDevis ?? '', ht: decimal(d.montantHT ?? 0), ttc: decimal(d.montantTTC ?? 0), accepte: d.accepte ?? '', raison: d.raison ?? '',
    reception: (d.dateReception ?? '') !== '' ? d.dateReception : null });
  s.route('interv_devis', (c) => {
    s.requireRole(s.requireAuth(), GEST);
    const intervId = entier(c.q.interv_id ?? 0);
    if (c.methode === 'GET') return db.fetchAll('SELECT * FROM IntervDevisLignes WHERE InterventionId=:id ORDER BY Id', { id: intervId });
    if (c.methode === 'POST') {
      db.execute('INSERT INTO IntervDevisLignes (InterventionId,NumeroDevis,MontantHT,MontantTTC,Accepte,Raison,DateReception) VALUES (:intervId,:numero,:ht,:ttc,:accepte,:raison,:reception)', { intervId, ...mapDevis(c.body()) });
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') { db.execute('UPDATE IntervDevisLignes SET NumeroDevis=:numero,MontantHT=:ht,MontantTTC=:ttc,Accepte=:accepte,Raison=:raison,DateReception=:reception WHERE Id=:id', { id: c.id, ...mapDevis(c.body()) }); return 'OK'; }
    if (c.methode === 'DELETE') { db.execute('DELETE FROM IntervDevisLignes WHERE Id=:id', { id: c.id }); return 'OK'; }
    return NON_TRAITE;
  });

  // ── Factures ──────────────────────────────────────────────────────────────
  const mapFacture = (f) => ({ numero: f.numero ?? '', typeBudget: f.typeBudget ?? '', numeroEJ: f.numeroEJ ?? '', dateEJ: (f.dateEJ ?? '') !== '' ? f.dateEJ : null,
    ht: decimal(f.montantHT ?? 0), ttc: decimal(f.montantTTC ?? 0), fournisseur: f.fournisseur ?? '', dateFacture: (f.dateFacture ?? '') !== '' ? f.dateFacture : null, commentaire: f.commentaire ?? '' });
  // ── Ventilation des factures : portage d'api/FacturesVentilation.php et de Montant::centimes ──
  // Une facture importée de Chorus Pro fait foi : son numéro, ses montants, son fournisseur et
  // sa date ne se modifient pas, et la somme des parts ne dépasse pas son TTC. Ces règles
  // n'existaient que sur le serveur : l'app acceptait une part de 5 000 € sur une facture
  // Chorus de 96 €, ou la modification de ses montants.
  const MAX_CENTIMES = 1_000_000_000_000;
  /** Montant::centimes : montant au centime près (12,345 € refusé plutôt qu'arrondi), null si illisible. */
  function centimes(v) {
    if (typeof v === 'number' && Number.isInteger(v)) return Math.abs(v) > MAX_CENTIMES / 100 ? null : v * 100;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return null;
      v = v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    }
    if (typeof v !== 'string') return null;
    let t = v.trim().replace(/[\u00A0\u202F ']/g, '');
    if (t === '') return null;
    if (/^[+-]?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '');      // 1.234,56
    t = t.replace(/,/g, '.');
    const m = /^([+-]?)(\d{1,13})(?:\.(\d+))?$/.exec(t);
    if (!m) return null;
    const dec = (m[3] ?? '').replace(/0+$/, '');
    if (dec.length > 2) return null;
    const c = parseInt(m[2], 10) * 100 + parseInt(dec.padEnd(2, '0'), 10);
    if (c > MAX_CENTIMES) return null;
    return m[1] === '-' ? -c : c;
  }
  const euros = (c) => c / 100;
  /** Montant::centimes(round((float)$x, 2)) d'une colonne REAL : demi-centime loin de zéro, comme round(). */
  function centimesStockes(x) {
    const v = Number(x) || 0, c = Math.round(Math.abs(v) * 100 + 1e-7);
    return c > MAX_CENTIMES ? null : (v < 0 ? -c : c);
  }
  /** number_format($euros, 2, ',', ' ') */
  const eurosFr = (c) => { const n = Math.abs(c); return (c < 0 ? '-' : '') + String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + String(n % 100).padStart(2, '0'); };
  const CHAMPS_CHORUS = { numero: 'Numero', montantHT: 'MontantHT', montantTTC: 'MontantTTC', fournisseur: 'Fournisseur', dateFacture: 'DateFacture' };
  const estChorus = (f) => !!f && String(f.ChorusId ?? '').trim() !== '';
  function totalLignes(factureId, ligneExclue) {
    let total = 0;
    for (const r of db.fetchAll('SELECT Id, MontantLigne FROM FactureInterventions WHERE FactureId = :f', { f: factureId })) {
      if (ligneExclue !== null && entier(r.Id) === ligneExclue) continue;
      total += centimesStockes(r.MontantLigne) ?? 0;
    }
    return total;
  }
  /** FacturesVentilation::controlerPart → [part en centimes, raison du refus] */
  function controlerPart(f, montant, ligneExclue = null) {
    const c = centimes(montant ?? 0);
    if (c === null) return [null, 'Montant invalide : un nombre avec 2 décimales au plus est attendu.'];
    if (!estChorus(f)) return [c, null];
    const ttc = centimesStockes(f.MontantTTC) ?? 0;
    if (ttc >= 0 && c < 0) return [null, "Montant négatif refusé : cette facture Chorus Pro n'est pas un avoir."];
    if (ttc < 0 && c > 0) return [null, 'Cette facture Chorus Pro est un avoir : les parts sont négatives ou nulles.'];
    const total = totalLignes(entier(f.Id), ligneExclue) + c;
    if (Math.abs(total) > Math.abs(ttc)) return [null, `Répartition refusée : ${eurosFr(total)} € ventilés pour une facture de ${eurosFr(ttc)} € TTC (montant relu sur Chorus Pro).`];
    return [c, null];
  }
  /** FacturesVentilation::corpsModification → [corps, erreur, champs Chorus ignorés ?] */
  function corpsModification(f, corps) {
    corps = { ...corps };
    if (estChorus(f)) {
      let ignores = false;
      for (const [cle, col] of Object.entries(CHAMPS_CHORUS)) {
        const actuel = f[col] ?? null;
        if (cle in corps) {
          const change = cle === 'montantHT' || cle === 'montantTTC'
            ? centimes(corps[cle]) !== centimesStockes(actuel)
            : String(corps[cle] ?? '').trim() !== String(actuel ?? '').trim();
          if (change) ignores = true;
        }
        corps[cle] = actuel;
      }
      return [corps, null, ignores];
    }
    for (const cle of ['montantHT', 'montantTTC']) {
      if (!(cle in corps) || corps[cle] === '' || corps[cle] === null) continue;
      const c = centimes(corps[cle]);
      if (c === null) return [corps, `Montant ${cle === 'montantHT' ? 'HT' : 'TTC'} invalide.`, false];
      corps[cle] = euros(c);
    }
    return [corps, null, false];
  }
  /** _facture_ventilation_controlee : contrôle la part d'une ligne avant écriture. */
  function ventilationControlee(corps, ligneId, intervId = null) {
    const fid = entier(corps.factureId ?? 0);
    if (fid <= 0) {
      // Facture créée à la volée : ses montants doivent être lisibles.
      const [c2, err] = corpsModification({}, corps);
      if (err !== null) throw new ErreurApi(err, 400);
      const part = centimes(c2.montantLigne ?? 0);
      if (part === null) throw new ErreurApi('Montant pour cette intervention invalide.', 400);
      return { ...c2, montantLigne: euros(part) };
    }
    const f = db.fetchOne('SELECT * FROM Factures WHERE Id = :id', { id: fid });
    if (!f) throw new ErreurApi('Facture introuvable.', 404);
    // Rattacher une intervention déjà liée revient à modifier SA ligne : sa part actuelle ne compte pas.
    if (ligneId === null && intervId !== null) {
      const ex = db.fetchOne('SELECT Id FROM FactureInterventions WHERE FactureId = :f AND InterventionId = :i', { f: fid, i: intervId });
      if (ex) ligneId = entier(ex.Id);
    }
    const [part, err] = controlerPart(f, corps.montantLigne ?? 0, ligneId);
    if (err !== null) throw new ErreurApi(err, 422);
    return { ...corps, montantLigne: euros(part) };
  }
  function ajouterFacture(f, login) {
    f = { ...f };
    if (vide(f.numero)) f.numero = numeroFacture();
    const t = maintenant();
    db.execute('INSERT INTO Factures (Numero,TypeBudget,NumeroEJ,DateEJ,MontantHT,MontantTTC,Fournisseur,DateFacture,Commentaire,CreatedAt,CreatedBy,UpdatedAt,UpdatedBy) VALUES (:numero,:typeBudget,:numeroEJ,:dateEJ,:ht,:ttc,:fournisseur,:dateFacture,:commentaire,:createdAt,:createdBy,:updatedAt,:updatedBy)',
      { ...mapFacture(f), createdAt: t, createdBy: login, updatedAt: t, updatedBy: login });
    const id = db.lastId();
    dedoublonner('Factures', id, String(f.numero), /^FAC-\d{6}-\d+$/, numeroFacture);
    return id;
  }
  function rattacherFacture(intervId, d, login) {
    if (intervId <= 0) throw new Error('Intervention invalide.');
    let factureId = entier(d.factureId ?? 0);
    if (factureId <= 0) factureId = ajouterFacture(d, login);
    else if (!db.fetchOne('SELECT Id FROM Factures WHERE Id = :id', { id: factureId })) throw new Error('Facture introuvable.');
    const m = decimal(d.montantLigne ?? 0), l = String(d.libelle ?? '');
    const existant = db.fetchOne('SELECT Id FROM FactureInterventions WHERE FactureId = :f AND InterventionId = :i', { f: factureId, i: intervId });
    if (existant) { db.execute('UPDATE FactureInterventions SET MontantLigne = :m, Libelle = :l WHERE Id = :id', { m, l, id: entier(existant.Id) }); return entier(existant.Id); }
    db.execute('INSERT INTO FactureInterventions (FactureId,InterventionId,MontantLigne,Libelle) VALUES (:f,:i,:m,:l)', { f: factureId, i: intervId, m, l });
    return db.lastId();
  }
  s.route('facture_autonumero', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireRole(s.requireAuth(), GEST);
    return { numero: numeroFacture() };
  });
  s.route('factures', (c) => {
    const user = s.requireAuth(); s.requireRole(user, LECT);
    if (c.methode === 'GET') {
      return db.fetchAll(`SELECT f.*,
                    (SELECT COUNT(*)               FROM FactureInterventions fi WHERE fi.FactureId = f.Id) AS NbInterventions,
                    (SELECT COALESCE(SUM(fi.MontantLigne),0) FROM FactureInterventions fi WHERE fi.FactureId = f.Id) AS TotalVentile
             FROM Factures f
             ORDER BY f.Id DESC`);
    }
    s.requireRole(user, GEST);
    if (c.methode === 'POST') return { id: ajouterFacture(c.body(), user.Login) };
    if (c.methode === 'PUT') {
      const actuel = db.fetchOne('SELECT * FROM Factures WHERE Id = :id', { id: c.id });
      if (!actuel) throw new ErreurApi('Facture introuvable.', 404);
      // Facture Chorus Pro : numéro, montants, fournisseur et date font foi (conservés) ;
      // autre facture : montants lisibles au centime, sinon refus.
      const [corps, errF, ignores] = corpsModification(actuel, c.body());
      if (errF !== null) throw new ErreurApi(errF, 400);
      // Champ absent du corps : valeur actuelle (la fiche d'intervention n'envoie pas le commentaire).
      for (const [k, col] of Object.entries({ numero: 'Numero', typeBudget: 'TypeBudget', numeroEJ: 'NumeroEJ', dateEJ: 'DateEJ',
        montantHT: 'MontantHT', montantTTC: 'MontantTTC', fournisseur: 'Fournisseur', dateFacture: 'DateFacture', commentaire: 'Commentaire' })) {
        if (!(k in corps)) corps[k] = actuel[col] ?? null;
      }
      db.execute('UPDATE Factures SET Numero=:numero,TypeBudget=:typeBudget,NumeroEJ=:numeroEJ,DateEJ=:dateEJ,MontantHT=:ht,MontantTTC=:ttc,Fournisseur=:fournisseur,DateFacture=:dateFacture,Commentaire=:commentaire,UpdatedAt=:updatedAt,UpdatedBy=:updatedBy WHERE Id=:id',
        { ...mapFacture(corps), updatedAt: maintenant(), updatedBy: user.Login, id: c.id });
      return ignores ? { message: "Les montants, le numéro, le fournisseur et la date d'une facture Chorus Pro ne se modifient pas : ils ont été conservés." } : 'OK';
    }
    if (c.methode === 'DELETE') {
      const f = db.fetchOne('SELECT * FROM Factures WHERE Id = :id', { id: c.id });
      if (f) {
        db.execute('DELETE FROM FactureInterventions WHERE FactureId = :id', { id: c.id });
        noterSuppression(db, 'Factures', c.id, f.Numero ?? '', f.Commentaire ?? '', user.Login);
        db.execute('DELETE FROM Factures WHERE Id = :id', { id: c.id });
      }
      return 'OK';
    }
    return NON_TRAITE;
  });
  s.route('facture_interventions', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireRole(s.requireAuth(), LECT);
    return db.fetchAll(`SELECT fi.Id AS LiaisonId, fi.MontantLigne, fi.Libelle,
                    i.Id, i.Numero, i.Description, i.Statut, i.DateRealisation
             FROM FactureInterventions fi
             JOIN Interventions i ON i.Id = fi.InterventionId
             WHERE fi.FactureId = :id
             ORDER BY i.Id`, { id: entier(c.q.facture_id ?? 0) });
  });
  s.route('interv_factures', (c) => {
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const intervId = entier(c.q.interv_id ?? 0);
    if (c.methode === 'GET') {
      return db.fetchAll(`SELECT fi.Id AS LiaisonId, fi.MontantLigne, fi.Libelle, f.*,
                    (SELECT COUNT(*) FROM FactureInterventions fx WHERE fx.FactureId = f.Id) AS NbInterv,
                    (SELECT COUNT(*) FROM FactureInterventions fy JOIN Interventions iy ON iy.Id = fy.InterventionId
                      WHERE fy.FactureId = f.Id AND iy.Statut IN ('Réalisée','Validée','Archivée')) AS NbTerminees,
                    (SELECT GROUP_CONCAT(i2.Numero, ', ') FROM FactureInterventions fi3 JOIN Interventions i2 ON i2.Id = fi3.InterventionId WHERE fi3.FactureId = f.Id AND fi3.InterventionId <> fi.InterventionId) AS AutresInterventions
             FROM FactureInterventions fi
             JOIN Factures f ON f.Id = fi.FactureId
             WHERE fi.InterventionId = :id
             ORDER BY fi.Id`, { id: intervId });
    }
    if (c.methode === 'POST') {
      const d = c.body();
      if (!db.fetchOne('SELECT Id FROM Interventions WHERE Id = :id', { id: intervId })) throw new ErreurApi('Intervention introuvable.', 404);
      return { id: rattacherFacture(intervId, ventilationControlee(d, null, intervId), user.Login ?? '') };
    }
    if (c.methode === 'PUT') {
      if (c.id === null) throw new ErreurApi('Identifiant de liaison manquant.');
      const lien = db.fetchOne('SELECT FactureId, InterventionId, Libelle FROM FactureInterventions WHERE Id = :id', { id: c.id });
      // La ligne doit appartenir à l'intervention de l'adresse (?interv_id=), comme sur le serveur :
      // pas de modification d'une ligne quelconque par son seul identifiant.
      if (!lien || entier(lien.InterventionId) !== intervId) throw new ErreurApi('Liaison introuvable.', 404);
      const d = { ...c.body() };
      // Libellé absent du corps (la fiche d'intervention n'envoie que le montant) : conservé.
      if (!('libelle' in d)) d.libelle = String(lien.Libelle ?? '');
      d.factureId = entier(lien.FactureId);
      const v = ventilationControlee(d, entier(c.id));
      db.execute('UPDATE FactureInterventions SET MontantLigne = :m, Libelle = :l WHERE Id = :id', { m: decimal(v.montantLigne ?? 0), l: String(v.libelle ?? ''), id: c.id });
      return 'OK';
    }
    if (c.methode === 'DELETE') {
      if (c.id === null) throw new ErreurApi('Identifiant de liaison manquant.');
      const lien = db.fetchOne('SELECT InterventionId FROM FactureInterventions WHERE Id = :id', { id: c.id });
      if (!lien || entier(lien.InterventionId) !== intervId) throw new ErreurApi('Liaison introuvable.', 404);
      db.execute('DELETE FROM FactureInterventions WHERE Id = :id', { id: c.id });
      return 'OK';
    }
    return NON_TRAITE;
  });
  s.route('facture_link', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth(); s.requireRole(user, GEST);
    const b = c.body(), cible = entier(b.interventionId ?? 0);
    if (cible <= 0) throw new ErreurApi('Intervention cible manquante.');
    if (!db.fetchOne('SELECT Id FROM Interventions WHERE Id = :id', { id: cible })) throw new ErreurApi('Intervention introuvable.', 404);
    return { id: rattacherFacture(cible, ventilationControlee(b, null, cible), user.Login ?? '') };
  });

  // ── Contrats ──────────────────────────────────────────────────────────────
  const COLS_CONTRAT = CONTRAT.map(([col, k]) => [col, k]);
  s.route('contrats', (c) => {
    const user = s.requireAuth(); s.requireLecture(user, LECT, 'contrats');
    if (c.methode === 'GET') return db.fetchAll('SELECT * FROM Contrats ORDER BY DateFin DESC, Id DESC');
    s.requireRole(user, GEST);
    const t = maintenant();
    if (c.methode === 'POST') {
      db.execute(sqlInsertion('Contrats', [...COLS_CONTRAT, ...SUIVI]), { ...mapContrat(c.body()), createdAt: t, createdBy: user.Login, updatedAt: t, updatedBy: user.Login });
      return { id: db.lastId() };
    }
    if (c.methode === 'PUT') { db.execute(sqlMiseAJour('Contrats', [...COLS_CONTRAT, ...SUIVI_MAJ]), { ...mapContrat(c.body()), updatedAt: t, updatedBy: user.Login, id: c.id }); return 'OK'; }
    if (c.methode === 'DELETE') {
      db.execute('UPDATE Interventions SET ContratId = NULL WHERE ContratId = :id', { id: c.id });
      try { db.execute('UPDATE CompteurEnergie SET ContratId = NULL WHERE ContratId = :id', { id: c.id }); } catch (_) { /* table d'énergie absente */ }
      db.execute('UPDATE Stock SET ContratId = NULL WHERE ContratId = :id', { id: c.id });
      db.execute('DELETE FROM Contrats WHERE Id = :id', { id: c.id });
      return 'OK';
    }
    return NON_TRAITE;
  });
}

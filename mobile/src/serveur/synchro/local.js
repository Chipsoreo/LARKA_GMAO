// Côté téléphone : ce que la synchronisation garde dans la base de l'app.
//
//   synchro_etat     une ligne : capture active (1/0), dernier numéro de modification reçu du serveur
//   synchro_modifs   une ligne par fiche modifiée depuis le dernier envoi : opération (I/U/D), état
//                    « avant » (tel qu'il venait du serveur), version (incrémentée à chaque retouche),
//                    conflit (0 : à envoyer, 1 : conflit à trancher, 2 : refusé par le serveur)
//   synchro_conflits détail des conflits et refus rendus par le serveur
//   synchro_blocs    plages d'identifiants réservées par le serveur pour les fiches créées ici
//   synchro_remap    identifiant provisoire → identifiant définitif, le temps de la requête
//   synchro_fichiers_modifs / synchro_fichiers_serveur : fichiers (plans, médias, modules…)
//
// La capture se fait par des déclencheurs SQLite posés sur chaque table : toute écriture, d'où
// qu'elle vienne, est notée. Les lignes reçues du serveur s'écrivent capture coupée.
// Une fiche créée ici prend aussitôt un identifiant d'une plage réservée : elle garde le même
// sur le serveur, et rien n'est à renuméroter. Sans plage disponible, elle garde un identifiant
// provisoire (au-delà de 2^40) que le serveur remplace à l'envoi.

export const PROVISOIRE = 1099511627776;   // 2^40
/** Tables propres à l'appareil : jamais synchronisées. */
const EXCLUES = /^(journal|sessions|pushsubscriptions|synchro_.*|sqlite_.*)$/i;
const q = (n) => '"' + String(n).replace(/"/g, '""') + '"';
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/**
 * Colonnes qui désignent une fiche d'une autre table (renumérotation d'un identifiant
 * provisoire). Les autres liens passent par les plages réservées et n'ont jamais à changer.
 */
export const REFERENCES = {
  Utilisateurs: [['Biens', 'AffecteUserId'], ['DemandesIntervention', 'UtilisateurId'], ['MobiliteCarbone', 'UtilisateurId'], ['PlanElements', 'RefUtilisateurId']],
  Biens: [['DeclarationsInventaire', 'BienId'], ['Interventions', 'BienId'], ['PlansMaintenance', 'BienId']],
  ArchivesBoite: [['ArchivesBordereau', 'BoiteId'], ['ArchivesDossier', 'BoiteId']],
  CompteurEnergie: [['ReleverEnergie', 'CompteurId']],
  Contrats: [['CompteurEnergie', 'ContratId'], ['Interventions', 'ContratId'], ['PlansMaintenance', 'ContratId'], ['Stock', 'ContratId']],
  DemandesIntervention: [['ConnectAlarmes', 'DemandeId'], ['Interventions', 'DemandeId']],
  PlanElements: [['PlanLiens', 'ElementId'], ['ConnectPoints', 'ElementPlanId']],
  PlanEtages: [['PlanElements', 'EtageId']],
  PlanBatiments: [['PlanEtages', 'BatimentId']],
  Factures: [['FactureInterventions', 'FactureId']],
  Interventions: [['FactureInterventions', 'InterventionId'], ['IntervDevisLignes', 'InterventionId'], ['IntervStockLignes', 'InterventionId'], ['Interventions', 'InterventionParentId']],
  PlansMaintenance: [['Interventions', 'PlanId']],
  Stock: [['IntervStockLignes', 'StockId']],
  Equipements: [['ConnectPoints', 'EquipementId']],
  ConnectPasserelles: [['ConnectAlarmes', 'PasserelleId'], ['ConnectCommandes', 'PasserelleId'], ['ConnectFichiers', 'PasserelleId'], ['ConnectPoints', 'PasserelleId'], ['ConnectSessionsVE', 'PasserelleId']],
  ConnectPoints: [['ConnectAlarmes', 'PointId'], ['ConnectCommandes', 'PointId'], ['ConnectLiaisons', 'PointId'], ['ConnectMesures', 'PointId'], ['ConnectRegles', 'PointId']],
  ConnectRegles: [['ConnectAlarmes', 'RegleId']],
  ConnectLiaisons: [['ConnectExecutions', 'LiaisonId']],
};
/** Liens « type + identifiant » : [table, colonne type, colonne id, { valeur du type → table }]. */
export const REFERENCES_TYPEES = [
  ['GestionMateriel', 'AssetType', 'AssetId', { Bien: 'Biens', Equipement: 'Equipements' }],
  ['PlanLiens', 'AssetType', 'AssetId', { Bien: 'Biens', Equipement: 'Equipements' }],
  ['Documents', 'EntiteType', 'EntiteId', { Intervention: 'Interventions', Interventions: 'Interventions', Demande: 'DemandesIntervention', DemandesIntervention: 'DemandesIntervention',
    Bien: 'Biens', Biens: 'Biens', Equipement: 'Equipements', Equipements: 'Equipements', Contrat: 'Contrats', Contrats: 'Contrats', Facture: 'Factures' }],
];

export class SynchroLocale {
  /** @param db Base (src/serveur/base.js) */
  constructor(db) { this.db = db; }

  existe() { return this.db.tableExiste('synchro_etat'); }

  /** Tables suivies : nom → { cle, colonnes, entiere (clé entière) }. */
  tables() {
    const out = {};
    for (const { name } of this.db.fetchAll("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")) {
      if (EXCLUES.test(name)) continue;
      const cols = this.db.fetchAll(`PRAGMA table_info(${q(name)})`);
      const pk = cols.filter(c => c.pk > 0);
      if (pk.length !== 1) continue;
      out[name] = { cle: pk[0].name, colonnes: cols.map(c => c.name), entiere: /INT/i.test(pk[0].type || '') };
    }
    return out;
  }

  /** Crée les tables de suivi et pose les déclencheurs (idempotent : rejoué à chaque passage). */
  installer() {
    const db = this.db;
    db.script(`
      CREATE TABLE IF NOT EXISTS synchro_etat (Id INTEGER PRIMARY KEY CHECK (Id = 1), Capture INTEGER NOT NULL DEFAULT 0, Seq INTEGER NOT NULL DEFAULT 0,
        DernierPassage TEXT, DerniereErreur TEXT);
      INSERT OR IGNORE INTO synchro_etat (Id, Capture, Seq) VALUES (1, 0, 0);
      CREATE TABLE IF NOT EXISTS synchro_modifs (Tab TEXT NOT NULL, Cle TEXT NOT NULL, Op TEXT NOT NULL, Avant TEXT, Version INTEGER NOT NULL DEFAULT 1,
        Conflit INTEGER NOT NULL DEFAULT 0, Quand TEXT, PRIMARY KEY (Tab, Cle));
      CREATE TABLE IF NOT EXISTS synchro_conflits (Tab TEXT NOT NULL, Cle TEXT NOT NULL, Type TEXT, Champs TEXT, LigneServeur TEXT, Raison TEXT, Quand TEXT,
        PRIMARY KEY (Tab, Cle));
      CREATE TABLE IF NOT EXISTS synchro_blocs (Tab TEXT NOT NULL, Debut INTEGER NOT NULL, Fin INTEGER NOT NULL, Prochain INTEGER NOT NULL, PRIMARY KEY (Tab, Debut));
      CREATE TABLE IF NOT EXISTS synchro_remap (Tab TEXT NOT NULL, Ancien INTEGER NOT NULL, Nouveau INTEGER NOT NULL, PRIMARY KEY (Tab, Ancien));
      CREATE TABLE IF NOT EXISTS synchro_fichiers_modifs (Chemin TEXT PRIMARY KEY, Op TEXT NOT NULL, Quand TEXT);
      CREATE TABLE IF NOT EXISTS synchro_fichiers_serveur (Chemin TEXT PRIMARY KEY, Taille INTEGER, Date INTEGER);
    `);
    const capture = '(SELECT Capture FROM synchro_etat WHERE Id = 1) = 1';
    const existants = new Set(db.fetchAll("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'synchro\\_%' ESCAPE '\\'").map(r => r.name));
    const voulus = new Set();
    for (const [t, d] of Object.entries(this.tables())) {
      const P = q(d.cle), T = lit(t);
      // Objet JSON par concaténation : json_object() est borné à 127 arguments (« Contrats » a 70 colonnes).
      const json = (x) => "'{' || " + d.colonnes.map((c, i) => `${lit((i ? ',' : '') + JSON.stringify(c) + ':')} || json_quote(${x}.${q(c)})`).join(' || ') + " || '}'";
      const nom = (s) => `synchro_${t}_${s}`;
      // Empreinte des colonnes dans le nom : une table modifiée reçoit des déclencheurs neufs.
      const sig = d.colonnes.join(',').length.toString(36) + d.colonnes.length.toString(36);
      const noms = { i: nom('i' + sig), u: nom('u' + sig), k: nom('k' + sig), d: nom('d' + sig) };
      Object.values(noms).forEach(n => voulus.add(n));
      if (Object.values(noms).every(n => existants.has(n))) continue;
      for (const n of Object.values(noms)) db.script(`DROP TRIGGER IF EXISTS ${q(n)}`);
      const cleTexte = (x) => `CAST(${x}.${P} AS TEXT)`;
      const remap = d.entiere ? `
          INSERT INTO synchro_remap (Tab, Ancien, Nouveau) SELECT ${T}, NEW.${P}, b.Prochain FROM synchro_blocs b
            WHERE b.Tab = ${T} AND b.Prochain <= b.Fin ORDER BY b.Debut LIMIT 1;
          UPDATE synchro_blocs SET Prochain = Prochain + 1 WHERE Tab = ${T}
            AND Debut = (SELECT Debut FROM synchro_blocs WHERE Tab = ${T} AND Prochain <= Fin ORDER BY Debut LIMIT 1)
            AND EXISTS (SELECT 1 FROM synchro_remap WHERE Tab = ${T} AND Ancien = NEW.${P});
          UPDATE ${q(t)} SET ${P} = (SELECT Nouveau FROM synchro_remap WHERE Tab = ${T} AND Ancien = NEW.${P})
            WHERE ${P} = NEW.${P} AND EXISTS (SELECT 1 FROM synchro_remap WHERE Tab = ${T} AND Ancien = NEW.${P});` : '';
      const cleFinale = d.entiere ? `CAST(COALESCE((SELECT Nouveau FROM synchro_remap WHERE Tab = ${T} AND Ancien = NEW.${P}), NEW.${P}) AS TEXT)` : cleTexte('NEW');
      db.script(`
        CREATE TRIGGER ${q(noms.i)} AFTER INSERT ON ${q(t)} WHEN ${capture} BEGIN ${remap}
          INSERT INTO synchro_modifs (Tab, Cle, Op, Avant, Quand) VALUES (${T}, ${cleFinale}, 'I', NULL, datetime('now'))
            ON CONFLICT (Tab, Cle) DO UPDATE SET Op = CASE WHEN Op = 'D' THEN 'U' ELSE Op END, Version = Version + 1;
        END;
        CREATE TRIGGER ${q(noms.u)} AFTER UPDATE ON ${q(t)} WHEN ${capture} AND OLD.${P} IS NEW.${P} BEGIN
          INSERT INTO synchro_modifs (Tab, Cle, Op, Avant, Quand) VALUES (${T}, ${cleTexte('NEW')}, 'U', ${json('OLD')}, datetime('now'))
            ON CONFLICT (Tab, Cle) DO UPDATE SET Version = Version + 1;
        END;
        CREATE TRIGGER ${q(noms.k)} AFTER UPDATE ON ${q(t)} WHEN ${capture} AND OLD.${P} IS NOT NEW.${P}
          AND NOT EXISTS (SELECT 1 FROM synchro_remap WHERE Tab = ${T} AND Ancien = OLD.${P} AND Nouveau = NEW.${P}) BEGIN
          INSERT INTO synchro_modifs (Tab, Cle, Op, Avant, Quand) SELECT ${T}, ${cleTexte('OLD')}, 'D', ${json('OLD')}, datetime('now')
            WHERE NOT EXISTS (SELECT 1 FROM synchro_modifs WHERE Tab = ${T} AND Cle = ${cleTexte('OLD')});
          UPDATE synchro_modifs SET Op = 'D', Version = Version + 1 WHERE Tab = ${T} AND Cle = ${cleTexte('OLD')} AND Op = 'U';
          DELETE FROM synchro_modifs WHERE Tab = ${T} AND Cle = ${cleTexte('OLD')} AND Op = 'I';
          INSERT INTO synchro_modifs (Tab, Cle, Op, Avant, Quand) VALUES (${T}, ${cleTexte('NEW')}, 'I', NULL, datetime('now'))
            ON CONFLICT (Tab, Cle) DO UPDATE SET Op = CASE WHEN Op = 'D' THEN 'U' ELSE Op END, Version = Version + 1;
        END;
        CREATE TRIGGER ${q(noms.d)} AFTER DELETE ON ${q(t)} WHEN ${capture} BEGIN
          INSERT INTO synchro_modifs (Tab, Cle, Op, Avant, Quand) SELECT ${T}, ${cleTexte('OLD')}, 'D', ${json('OLD')}, datetime('now')
            WHERE NOT EXISTS (SELECT 1 FROM synchro_modifs WHERE Tab = ${T} AND Cle = ${cleTexte('OLD')});
          UPDATE synchro_modifs SET Op = 'D', Version = Version + 1 WHERE Tab = ${T} AND Cle = ${cleTexte('OLD')} AND Op = 'U';
          DELETE FROM synchro_modifs WHERE Tab = ${T} AND Cle = ${cleTexte('OLD')} AND Op = 'I';
        END;`);
      // Identifiants locaux au-delà de 2^40 : jamais confondus avec ceux du serveur.
      if (d.entiere) {
        try {
          db.brut('INSERT INTO sqlite_sequence (name, seq) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ?)', [t, PROVISOIRE, t]);
          db.brut('UPDATE sqlite_sequence SET seq = ? WHERE name = ? AND seq < ?', [PROVISOIRE, t, PROVISOIRE]);
        } catch (_) { /* table sans AUTOINCREMENT */ }
      }
    }
    for (const n of existants) if (!voulus.has(n)) db.script(`DROP TRIGGER IF EXISTS ${q(n)}`);
    // Dernier identifiant inséré : celui de la plage réservée, pas l'identifiant local provisoire.
    db.ajusterId = (sql, id) => {
      const m = /^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(sql);
      if (!m || id < PROVISOIRE) return id;
      const r = db.fetchOne('SELECT Nouveau FROM synchro_remap WHERE Tab = ? AND Ancien = ?', [m[1], id]);
      return r ? Number(r.Nouveau) : id;
    };
  }

  /** Retire tout : déclencheurs, tables de suivi, numérotation locale remise à la normale. */
  desinstaller() {
    const db = this.db;
    db.ajusterId = null;
    for (const { name } of db.fetchAll("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'synchro\\_%' ESCAPE '\\'")) db.script(`DROP TRIGGER IF EXISTS ${q(name)}`);
    for (const t of ['synchro_etat', 'synchro_modifs', 'synchro_conflits', 'synchro_blocs', 'synchro_remap', 'synchro_fichiers_modifs', 'synchro_fichiers_serveur']) db.script(`DROP TABLE IF EXISTS ${t}`);
    try {
      for (const r of db.fetchAll('SELECT name FROM sqlite_sequence WHERE seq >= ?', [PROVISOIRE])) {
        const max = db.fetchOne(`SELECT MAX(rowid) AS m FROM ${q(r.name)} WHERE rowid < ?`, [PROVISOIRE])?.m ?? 0;
        db.brut('UPDATE sqlite_sequence SET seq = ? WHERE name = ?', [max, r.name]);
      }
    } catch (_) { /* pas de séquence */ }
  }

  etat() { return this.db.fetchOne('SELECT * FROM synchro_etat WHERE Id = 1') || { Capture: 0, Seq: 0 }; }
  capture(actif) { this.db.brut('UPDATE synchro_etat SET Capture = ? WHERE Id = 1', [actif ? 1 : 0]); }
  /** Exécute fn capture coupée (lignes venues du serveur). */
  sansCapture(fn) {
    const avant = Number(this.etat().Capture);
    this.capture(false);
    try { return fn(); } finally { this.capture(avant === 1); }
  }
  noterSeq(seq) { this.db.brut('UPDATE synchro_etat SET Seq = ? WHERE Id = 1', [seq]); }

  /** Modifications à envoyer (hors conflits). */
  aEnvoyer(limite = 500) {
    return this.db.fetchAll('SELECT * FROM synchro_modifs WHERE Conflit = 0 ORDER BY Quand, rowid LIMIT ?', [limite]);
  }
  enAttente() { return Number(this.db.valeur('SELECT COUNT(*) FROM synchro_modifs WHERE Conflit = 0') || 0); }
  /** Une fiche a-t-elle une modification locale en attente (ou en conflit) ? */
  modifiee(table, cle) { return !!this.db.fetchOne('SELECT 1 AS x FROM synchro_modifs WHERE Tab = ? AND Cle = ?', [table, String(cle)]); }

  /** Ligne locale actuelle. */
  ligne(table, colCle, cle) { return this.db.fetchOne(`SELECT * FROM ${q(table)} WHERE ${q(colCle)} = ?`, [cle]) || null; }

  /**
   * Écrit des lignes du serveur (capture coupée), sauf celles modifiées ici.
   * lignes : [{ cle, ligne|null }] ; rend le nombre de lignes écrites.
   */
  appliquer(table, colCle, colonnesLocales, lignes, { forcer = false } = {}) {
    const locales = new Set(colonnesLocales);
    let n = 0;
    this.sansCapture(() => this.db.transaction(() => {
      for (const { cle, ligne } of lignes) {
        if (!forcer && this.modifiee(table, cle)) continue;
        if (ligne === null) {
          this.db.brut(`DELETE FROM ${q(table)} WHERE ${q(colCle)} = ?`, [cle]);
          n++; continue;
        }
        const cols = Object.keys(ligne).filter(c => locales.has(c));
        if (!cols.includes(colCle)) continue;
        const maj = cols.filter(c => c !== colCle);
        this.db.brut(`INSERT INTO ${q(table)} (${cols.map(q).join(',')}) VALUES (${cols.map(() => '?').join(',')})
          ON CONFLICT (${q(colCle)}) DO ${maj.length ? 'UPDATE SET ' + maj.map(c => `${q(c)} = excluded.${q(c)}`).join(', ') : 'NOTHING'}`,
        cols.map(c => valeurSqlite(ligne[c])));
        n++;
      }
    }));
    return n;
  }

  /** Fin d'envoi d'une modification : retirée si personne n'y a retouché depuis, sinon gardée avec un nouvel « avant ». */
  envoyee(table, cle, version, nouvelAvant) {
    this.db.brut('DELETE FROM synchro_modifs WHERE Tab = ? AND Cle = ? AND Version = ?', [table, String(cle), version]);
    if (nouvelAvant !== undefined) {
      this.db.brut("UPDATE synchro_modifs SET Avant = ?, Op = CASE WHEN Op = 'I' THEN 'U' ELSE Op END WHERE Tab = ? AND Cle = ?",
        [nouvelAvant === null ? null : JSON.stringify(nouvelAvant), table, String(cle)]);
    }
    this.db.brut('DELETE FROM synchro_conflits WHERE Tab = ? AND Cle = ?', [table, String(cle)]);
  }

  /** Conflit ou refus rendu par le serveur : la modification attend la décision de l'utilisateur. */
  noterConflit(c, refus = false) {
    this.db.brut('UPDATE synchro_modifs SET Conflit = ? WHERE Tab = ? AND Cle = ?', [refus ? 2 : 1, c.table, String(c.cle)]);
    this.db.brut(`INSERT INTO synchro_conflits (Tab, Cle, Type, Champs, LigneServeur, Raison, Quand) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT (Tab, Cle) DO UPDATE SET Type = excluded.Type, Champs = excluded.Champs, LigneServeur = excluded.LigneServeur, Raison = excluded.Raison, Quand = excluded.Quand`,
    [c.table, String(c.cle), refus ? 'refus' : c.type, JSON.stringify(c.champs || []), c.ligne_serveur ? JSON.stringify(c.ligne_serveur) : null, c.raison || null]);
  }
  conflits() {
    return this.db.fetchAll('SELECT c.*, m.Op FROM synchro_conflits c LEFT JOIN synchro_modifs m ON m.Tab = c.Tab AND m.Cle = c.Cle ORDER BY c.Quand').map(c => ({
      table: c.Tab, cle: c.Cle, type: c.Type, op: c.Op, champs: JSON.parse(c.Champs || '[]'), ligne_serveur: c.LigneServeur ? JSON.parse(c.LigneServeur) : null, raison: c.Raison, quand: c.Quand,
    }));
  }

  /** Identifiant provisoire remplacé par celui du serveur, partout où une fiche le désigne. */
  renumeroter(table, colCle, ancien, nouveau) {
    this.sansCapture(() => this.db.transaction(() => {
      this.db.brut(`UPDATE ${q(table)} SET ${q(colCle)} = ? WHERE ${q(colCle)} = ?`, [nouveau, ancien]);
      for (const [t, c] of REFERENCES[table] || []) { try { this.db.brut(`UPDATE ${q(t)} SET ${q(c)} = ? WHERE ${q(c)} = ?`, [nouveau, ancien]); } catch (_) { /* table absente */ } }
      for (const [t, ct, ci, types] of REFERENCES_TYPEES) {
        const valeurs = Object.entries(types).filter(([, cible]) => cible === table).map(([v]) => v);
        if (!valeurs.length) continue;
        try { this.db.brut(`UPDATE ${q(t)} SET ${q(ci)} = ? WHERE ${q(ci)} = ? AND ${q(ct)} IN (${valeurs.map(() => '?').join(',')})`, [nouveau, ancien, ...valeurs]); } catch (_) { /* table absente */ }
      }
      // Les modifications en attente qui désignaient l'ancien identifiant suivent.
      this.db.brut('UPDATE synchro_modifs SET Cle = ? WHERE Tab = ? AND Cle = ?', [String(nouveau), table, String(ancien)]);
    }));
  }

  // ── Plages d'identifiants ──
  reste(table) { return Number(this.db.valeur('SELECT COALESCE(SUM(Fin - Prochain + 1), 0) FROM synchro_blocs WHERE Tab = ? AND Prochain <= Fin', [table]) || 0); }
  ajouterPlage(table, debut, fin) {
    this.db.brut('INSERT OR IGNORE INTO synchro_blocs (Tab, Debut, Fin, Prochain) VALUES (?, ?, ?, ?)', [table, debut, fin, debut]);
    this.db.brut('DELETE FROM synchro_blocs WHERE Tab = ? AND Prochain > Fin', [table]);
  }
}

/** Valeur prête pour SQLite (objet : JSON, booléen : 0/1). */
export function valeurSqlite(v) {
  if (v === undefined) return null;
  if (v === true) return 1;
  if (v === false) return 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}

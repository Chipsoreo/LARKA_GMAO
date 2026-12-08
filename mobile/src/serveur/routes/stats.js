// Porte api/routes/stats.php : tableau de bord et statistiques.
import { NON_TRAITE, entier, decimal, aujourdhui } from '../noyau.js';

const LECT = ['Admin', 'Gestionnaire', 'Visionneur'];
const EN_PARC = "(Etat IS NULL OR Etat NOT IN ('Jete/Recycle','Don/Vendu'))";
const MOIS_FR = { '01': 'Janv', '02': 'Févr', '03': 'Mars', '04': 'Avr', '05': 'Mai', '06': 'Juin', '07': 'Juil', '08': 'Août', '09': 'Sept', '10': 'Oct', '11': 'Nov', '12': 'Déc' };
const z = (n) => String(n).padStart(2, '0');

export default function (s) {
  const db = s.db;

  s.route('dashboard', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireLecture(s.requireAuth(), LECT, 'dashboard');
    return {
      stats: {
        totalBiens: entier(db.valeur(`SELECT COUNT(*) FROM Biens WHERE DateSuppression IS NULL AND ${EN_PARC}`)),
        totalEquipements: entier(db.valeur(`SELECT COUNT(*) FROM Equipements WHERE DateSuppression IS NULL AND ${EN_PARC}`)),
        interventionsActives: entier(db.valeur("SELECT COUNT(*) FROM Interventions WHERE Statut IN ('Planifiée','En cours')")),
        interventionsEnCours: entier(db.valeur("SELECT COUNT(*) FROM Interventions WHERE Statut = 'En cours'")),
        interventionsPlanifiees: entier(db.valeur("SELECT COUNT(*) FROM Interventions WHERE Statut = 'Planifiée'")),
        interventionsEnRetard: entier(db.valeur("SELECT COUNT(*) AS n FROM Interventions WHERE Statut = 'Planifiée' AND DateIntervention IS NOT NULL AND DateIntervention <> '' AND SUBSTR(DateIntervention,1,10) < :j", { j: aujourdhui() })),
        stockEnAlerte: entier(db.valeur('SELECT COUNT(*) FROM Stock WHERE Quantite <= SeuilAlerte')),
        contratsExpires: entier(db.valeur("SELECT COUNT(*) FROM Contrats WHERE Statut IN ('Expire','Expiré')")),
        montantInterventions: decimal(db.valeur('SELECT COALESCE(SUM(Montant+MontantPieces+MontantMainOeuvre+MontantHT),0) FROM Interventions')),
        demandesNouveaux: entier(db.valeur("SELECT COUNT(*) FROM DemandesIntervention WHERE Statut='Nouveau'")),
      },
      interventionsPrevues: s.interventionsPrevues(),
      interventionsEnCours: s.interventionsEnCours(),
      stockAlerte: db.fetchAll('SELECT * FROM Stock WHERE Quantite <= SeuilAlerte ORDER BY Designation'),
      contratsAlerte: db.fetchAll("SELECT * FROM Contrats WHERE Statut='Actif' AND DateFin IS NOT NULL AND DATE(DateFin) <= DATE('now', '+' || AlerteJoursAvant || ' days') ORDER BY DateFin, Id"),
    };
  });

  s.route('interventions_mensuelles', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireLecture(s.requireAuth(), LECT, 'statsAvancees');
    const mois = (v) => { const m = /^(\d{4})-(\d{2})/.exec(String(v ?? '')); return m ? [+m[1], +m[2] - 1] : null; };   // [année, mois 0-11]
    let debut = mois(c.q.debut), fin = mois(c.q.fin);
    const rang = (a) => a[0] * 12 + a[1];
    if (debut && fin) { if (rang(debut) > rang(fin)) [debut, fin] = [fin, debut]; }
    else {
      const n = Math.max(1, Math.min(60, 'mois' in c.q ? entier(c.q.mois) : 6));
      const d = new Date(); fin = [d.getFullYear(), d.getMonth()];
      const r = rang(fin) - (n - 1); debut = [Math.floor(r / 12), r % 12];
    }
    const cases = new Map();
    for (let r = rang(debut), garde = 0; r <= rang(fin) && garde < 120; r++, garde++) cases.set(`${Math.floor(r / 12)}-${z(r % 12 + 1)}`, 0);
    const coupe = `${debut[0]}-${z(debut[1] + 1)}-01`;
    const typeI = c.q.type !== undefined ? String(c.q.type).trim() : '';   // un seul type (tableau de bord)
    for (const l of db.fetchAll(`SELECT DateRealisation, DateIntervention, CreatedAt
             FROM Interventions
             WHERE (COALESCE(DateRealisation,'') >= :c1
                OR COALESCE(DateIntervention,'') >= :c2
                OR COALESCE(CreatedAt,'')        >= :c3)${typeI !== '' ? ' AND Type = :t' : ''}`, { c1: coupe, c2: coupe, c3: coupe, ...(typeI !== '' ? { t: [...typeI].slice(0, 60).join('') } : {}) })) {
      const date = l.DateRealisation || l.DateIntervention || l.CreatedAt || '';
      if (!date) continue;
      const k = String(date).slice(0, 7);
      if (cases.has(k)) cases.set(k, cases.get(k) + 1);
    }
    return [...cases].map(([k, count]) => ({ mois: k, annee: entier(k.slice(0, 4)), label: MOIS_FR[k.slice(5, 7)] ?? k.slice(5, 7), count }));
  });

  s.route('stats', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireRole(s.requireAuth(), ['Admin', 'Gestionnaire']);
    return {
      biensParFamille: db.fetchAll(`SELECT Famille,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND ${EN_PARC} GROUP BY Famille ORDER BY Famille`),
      equipsParFamille: db.fetchAll(`SELECT Famille,COUNT(*) as Total FROM Equipements WHERE DateSuppression IS NULL AND ${EN_PARC} GROUP BY Famille ORDER BY Famille`),
      intervParStatut: db.fetchAll('SELECT Statut,COUNT(*) as Total FROM Interventions GROUP BY Statut ORDER BY Statut'),
      coutParSociete: db.fetchAll("SELECT SocieteManuelle,SUM(Montant+MontantPieces+MontantMainOeuvre+MontantHT) as Total FROM Interventions WHERE SocieteManuelle!='' GROUP BY SocieteManuelle ORDER BY Total DESC LIMIT 10"),
      stockValeur: db.fetchAll('SELECT Categorie,SUM(Quantite*PrixUnitaire) as ValeurTotale FROM Stock GROUP BY Categorie ORDER BY Categorie'),
      contratsParStatut: db.fetchAll('SELECT Statut,COUNT(*) as Total,SUM(MontantAnnuel) as MontantTotal FROM Contrats GROUP BY Statut ORDER BY Statut'),
      utilisateursParRole: db.fetchAll('SELECT Role,COUNT(*) as Total FROM Utilisateurs WHERE Actif=1 GROUP BY Role ORDER BY Role'),
      demandesParStatut: db.fetchAll('SELECT Statut,COUNT(*) as Total FROM DemandesIntervention GROUP BY Statut ORDER BY Statut'),
    };
  });

  s.route('stats_completes', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    s.requireLecture(s.requireAuth(), LECT, 'statsAvancees');
    let ou = ''; const p = {};
    if (c.q.dateDebut) { ou += ' AND DateRealisation >= :dd'; p.dd = c.q.dateDebut; }
    if (c.q.dateFin) { ou += ' AND DateRealisation <= :df'; p.df = c.q.dateFin; }
    if (c.q.typeInterv) { ou += ' AND Type = :ti'; p.ti = c.q.typeInterv; }
    if (c.q.statutInterv) { ou += ' AND Statut = :si'; p.si = c.q.statutInterv; }
    const NR = "COALESCE(NULLIF(TypeBudget,''),'Non renseigné')", NF = "COALESCE(NULLIF(Fournisseur,''),'Non renseigné')", MT = 'COALESCE(SUM(COALESCE(NULLIF(MontantTTC,0),MontantHT,0)),0)';
    return {
      biensParFamille: db.fetchAll(`SELECT Famille,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND ${EN_PARC} GROUP BY Famille ORDER BY Total DESC`),
      biensParBatiment: db.fetchAll(`SELECT Batiment,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND Batiment!='' AND ${EN_PARC} GROUP BY Batiment ORDER BY Total DESC`),
      biensParStatut: db.fetchAll(`SELECT Statut,COUNT(*) as Total FROM Biens WHERE DateSuppression IS NULL AND ${EN_PARC} GROUP BY Statut ORDER BY Statut`),
      equipsParFamille: db.fetchAll(`SELECT Famille,COUNT(*) as Total FROM Equipements WHERE DateSuppression IS NULL AND ${EN_PARC} GROUP BY Famille ORDER BY Total DESC`),
      equipsParStatut: db.fetchAll(`SELECT Statut,COUNT(*) as Total FROM Equipements WHERE DateSuppression IS NULL AND ${EN_PARC} GROUP BY Statut ORDER BY Statut`),
      intervParStatut: db.fetchAll(`SELECT Statut,COUNT(*) as Total FROM Interventions WHERE 1=1${ou} GROUP BY Statut ORDER BY Statut`, p),
      intervParType: db.fetchAll(`SELECT Type,COUNT(*) as Total FROM Interventions WHERE 1=1${ou} GROUP BY Type ORDER BY Type`, p),
      intervParMois: db.fetchAll(`SELECT strftime('%Y-%m', DateRealisation) as Mois,COUNT(*) as Total,SUM(MontantPieces+MontantMainOeuvre+Montant+MontantHT) as Cout FROM Interventions WHERE DateRealisation IS NOT NULL${ou} GROUP BY Mois ORDER BY Mois DESC LIMIT 12`, p),
      coutParSociete: db.fetchAll(`SELECT SocieteManuelle as Societe,COUNT(*) as Nb,SUM(Montant+MontantPieces+MontantMainOeuvre+MontantHT) as Total FROM Interventions WHERE SocieteManuelle!=''${ou} GROUP BY SocieteManuelle ORDER BY Total DESC LIMIT 10`, p),
      stockValeurParCat: db.fetchAll('SELECT Categorie,COUNT(*) as Articles,SUM(Quantite) as QteTotal,SUM(Quantite*PrixUnitaire) as Valeur FROM Stock GROUP BY Categorie ORDER BY Valeur DESC'),
      stockEnAlerte: db.fetchAll('SELECT COUNT(*) as Total FROM Stock WHERE Quantite<=SeuilAlerte'),
      contratsParStatut: db.fetchAll('SELECT Statut,COUNT(*) as Total,COALESCE(SUM(MontantAnnuel),0) as MontantTotal FROM Contrats GROUP BY Statut ORDER BY Statut'),
      facturesParBudget: db.fetchAll(`SELECT ${NR} as TypeBudget,COUNT(*) as Nb,${MT} as MontantTotal FROM Factures GROUP BY ${NR} ORDER BY MontantTotal DESC`),
      facturesParFournisseur: db.fetchAll(`SELECT ${NF} as Societe,COUNT(*) as Nb,${MT} as Total FROM Factures GROUP BY ${NF} ORDER BY Total DESC LIMIT 10`),
      facturesParMois: db.fetchAll(`SELECT SUBSTR(DateFacture,1,7) as Mois,COUNT(*) as Nb,${MT} as MontantTotal FROM Factures WHERE DateFacture IS NOT NULL AND DateFacture <> '' GROUP BY SUBSTR(DateFacture,1,7) ORDER BY Mois DESC LIMIT 12`),
      coutStockParInterv: db.fetchAll('SELECT i.Numero,SUM(l.Quantite*l.PrixUnitaire) as CoutPieces FROM IntervStockLignes l JOIN Interventions i ON l.InterventionId=i.Id GROUP BY i.Id ORDER BY CoutPieces DESC LIMIT 10'),
      demandesParStatut: db.fetchAll('SELECT Statut,COUNT(*) as Total FROM DemandesIntervention GROUP BY Statut ORDER BY Statut'),
      demandesParUrgence: db.fetchAll('SELECT Urgence,COUNT(*) as Total FROM DemandesIntervention GROUP BY Urgence ORDER BY Urgence'),
      utilisateursParRole: db.fetchAll('SELECT Role,COUNT(*) as Total FROM Utilisateurs WHERE Actif=1 GROUP BY Role ORDER BY Role'),
    };
  });
}

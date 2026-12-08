// Larka mobile — schéma de la base.
//
// gabarit.sql (généré depuis le PHP) décrit la base complète. Une base neuve en
// est une copie ; une base venue d'ailleurs (sauvegarde d'un serveur, version
// plus ancienne de l'app) est mise à niveau à l'ouverture : tables, colonnes et
// index manquants sont ajoutés, rien n'est retiré ni modifié — comme le fait
// ensureFullSchema() côté PHP.
import { Base } from './base.js';
import GABARIT from './gabarit.sql';

const COUPE = GABARIT.indexOf('-- Données de départ');
const STRUCTURE = COUPE < 0 ? GABARIT : GABARIT.slice(0, COUPE);

/** Base neuve : structure et données de départ (listes, réglages). */
export function creerSchema(base) { base.script(GABARIT); }

const q = (nom) => '"' + String(nom).replace(/"/g, '""') + '"';

/** Ajoute à une base existante ce qui lui manque. Rend le nombre d'ajouts. */
export async function mettreANiveau(base) {
  const modele = await Base.ouvrir(null);
  let ajouts = 0;
  try {
    modele.script(STRUCTURE);
    const presents = new Map(base.fetchAll("SELECT name, type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").map(o => [o.name.toLowerCase(), o.type]));
    const objets = modele.fetchAll("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name");
    for (const o of objets.filter(x => x.type === 'table')) {
      if (!presents.has(o.name.toLowerCase())) { base.script(o.sql); ajouts++; continue; }
      const la = new Set(base.fetchAll(`PRAGMA table_info(${q(o.name)})`).map(c => c.name.toLowerCase()));
      for (const c of modele.fetchAll(`PRAGMA table_info(${q(o.name)})`)) {
        if (la.has(c.name.toLowerCase()) || c.pk) continue;
        // SQLite refuse d'ajouter une colonne NOT NULL sans valeur par défaut.
        let def = q(c.name) + (c.type ? ' ' + c.type : '');
        if (c.dflt_value !== null) def += (c.notnull ? ' NOT NULL' : '') + ' DEFAULT ' + c.dflt_value;
        try { base.script(`ALTER TABLE ${q(o.name)} ADD COLUMN ${def}`); ajouts++; } catch (e) { console.warn('[Larka mobile] colonne', o.name + '.' + c.name, String(e && e.message || e)); }
      }
    }
    for (const o of objets.filter(x => x.type !== 'table')) {
      if (presents.has(o.name.toLowerCase())) continue;
      // Un index unique peut être refusé par des données existantes : sans gravité.
      try { base.script(o.sql); ajouts++; } catch (e) { console.warn('[Larka mobile] index', o.name, String(e && e.message || e)); }
    }
  } finally { modele.fermer(); }
  return ajouts;
}

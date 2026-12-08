// Larka mobile — serveur JavaScript : assemble le noyau et les routes.
import { Serveur } from './noyau.js';
import auth from './routes/auth.js';
import gestion from './routes/gestion.js';
import inventaire from './routes/inventaire.js';
import maintenance from './routes/maintenance.js';
import plansMaintenance from './routes/plans-maintenance.js';
import stats from './routes/stats.js';
import inventaireAgent from './routes/inventaire-agent.js';
import documents from './routes/documents.js';
import energie from './routes/energie.js';
import archives from './routes/archives.js';
import thematiques from './routes/thematiques.js';
import extensions from './routes/extensions.js';
import systeme from './routes/systeme.js';
import connect from './routes/connect.js';
import urgences from './routes/urgences.js';
import plans from './routes/plans.js';
import annuaire from './routes/annuaire.js';
import carbone from './routes/carbone.js';
import reseauxChaleur from './routes/reseaux-chaleur.js';
import journal from './routes/journal.js';
import aide from './routes/aide.js';
import fonds from './routes/fonds.js';
import sansServeur from './routes/sans-serveur.js';

export function creerServeur(options) {
  const s = new Serveur(options);
  for (const brancher of [auth, gestion, inventaire, inventaireAgent, maintenance, plansMaintenance, stats, documents, energie, archives, urgences, plans, annuaire, carbone, reseauxChaleur, journal, aide, fonds, thematiques, extensions, connect, systeme, sansServeur]) brancher(s);
  return s;
}
export { Serveur };

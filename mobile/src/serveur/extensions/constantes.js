// Constantes du schéma déclaratif (types de champ, cibles de lien…), reprises
// telles quelles du PHP par outils/extraire-modules.php.
import LIVRES from './livres.json' with { type: 'json' };
export { LIVRES };
export const CONSTANTES = LIVRES.constantes;

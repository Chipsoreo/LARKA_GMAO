// Codes d'erreur de Larka (api/CodesErreur.php) : même « code » que le serveur PHP sur
// chaque réponse d'erreur (l'écran affiche le code et « Comment y remédier »).
// codes-erreur.json est généré par mobile/outils/extraire-codes.php.
import CODES from './codes-erreur.json' with { type: 'json' };

const MOTIFS = CODES.motifs.map(([code, source, drapeaux]) => [code, new RegExp(source, drapeaux + 'u')]);
const CX = MOTIFS.filter(([c]) => c.startsWith('CX'));
const AUTRES = MOTIFS.filter(([c]) => !c.startsWith('CX'));

/** Comme CodesErreur::reconnaitre(message, 'api', 'warning', http) : code d'une réponse d'erreur. */
export function reconnaitreCode(message, http = null, canal = 'api') {
  const texte = String(message ?? '').trim();
  if (texte !== '') for (const [code, motif] of canal === 'connect' ? [...CX, ...AUTRES] : [...AUTRES, ...CX]) if (motif.test(texte)) return code;
  if (http !== null && http >= 400) {
    if (http === 401) return 'SEC-003';
    if (http === 403) return 'SEC-004';
    if (http === 404) return 'API-404';
    if (http === 409) return 'API-409';
    if (http === 413) return 'API-413';
    if (http === 428) return 'SEC-005';
    if (http === 429) return 'SEC-007';
    if (http >= 500) return 'API-500';
    return 'API-400';
  }
  return null;
}

export function ficheCode(code) {
  return CODES.catalogue.find((f) => f.code === code) || null;
}
export const catalogueCodes = () => ({ domaines: CODES.domaines, codes: CODES.catalogue });

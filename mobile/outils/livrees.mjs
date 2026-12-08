// Ce qui est livré avec Larka et que l'app propose sans dépôt : packs de langue,
// thèmes, modules (extensions/). Rend { catalogue, thematiques, modules }.
import fs from 'node:fs';
import path from 'node:path';

export function livrees(larka) {
  const lire = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
  const dossier = (sd) => {
    const d = path.join(larka, 'extensions', sd);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).sort().map(n => lire(path.join(d, n, 'extension.json'))).filter(j => j && typeof j === 'object');
  };
  const cat = lire(path.join(larka, 'lang/traductions.json'));
  return {
    catalogue: Object.keys((cat && cat.libelles) || {}).length,
    thematiques: [...dossier('langues'), ...dossier('themes')],
    modules: dossier('modules'),
  };
}

/** Fiches de l'écran Aide (api/AideFiches.php : un bloc JSON) : { categories, fiches }. */
export function aideFiches(larka) {
  try {
    const s = fs.readFileSync(path.join(larka, 'api', 'AideFiches.php'), 'utf8');
    const debut = s.indexOf("<<<'JSON'\n"), fin = s.lastIndexOf('\nJSON,');
    if (debut < 0 || fin < 0) throw new Error('format inattendu');
    return JSON.parse(s.slice(debut + 10, fin));
  } catch (_) { return { categories: {}, fiches: [] }; }
}

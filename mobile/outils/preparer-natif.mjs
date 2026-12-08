// Réglages des projets natifs que Capacitor ne pose pas tout seul :
//   - autorisation de l'appareil photo (scanner, photos jointes aux fiches) ;
//   - aucune donnée de l'app dans les sauvegardes d'Android ni dans le transfert vers un
//     nouveau téléphone (base de l'établissement, jeton de synchronisation) ;
//   - partage de fichiers limité aux photos de l'app et à ses exports (le modèle de
//     Capacitor ouvrait toute la mémoire partagée du téléphone).
// Le greffon réseau de Larka Connect (natif/larka-reseau) apporte lui-même ses autorisations.
// À relancer après « npx cap add android » ; sans effet si déjà fait.
import fs from 'node:fs';
import path from 'node:path';
const ici = path.dirname(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname)));
const res = path.join(ici, 'android/app/src/main/res/xml');

const manifeste = path.join(ici, 'android/app/src/main/AndroidManifest.xml');
if (fs.existsSync(manifeste)) {
  let x = fs.readFileSync(manifeste, 'utf8');
  const avant = x;
  if (!x.includes('android.permission.CAMERA')) {
    x = x.replace('<uses-permission android:name="android.permission.INTERNET" />',
      `<uses-permission android:name="android.permission.INTERNET" />
    <!-- Scanner de codes et photos jointes aux fiches. -->
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />`);
    console.log('Android : autorisation appareil photo ajoutée');
  }
  x = x.replace('android:allowBackup="true"', 'android:allowBackup="false"');
  if (!x.includes('android:dataExtractionRules')) {
    x = x.replace('android:allowBackup="false"', 'android:allowBackup="false"\n        android:dataExtractionRules="@xml/data_extraction_rules"');
  }
  if (x !== avant) fs.writeFileSync(manifeste, x);
  if (!/android:allowBackup="false"/.test(x) || !x.includes('android:dataExtractionRules="@xml/data_extraction_rules"')) {
    console.error('✗ AndroidManifest.xml : impossible de fermer les sauvegardes d\'Android (allowBackup, dataExtractionRules).');
    process.exit(1);
  }
}

if (fs.existsSync(path.dirname(res))) {
  fs.mkdirSync(res, { recursive: true });
  const domaines = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref'];
  const exclure = domaines.map((d) => `        <exclude domain="${d}" path="." />`).join('\n');
  const regles = `<?xml version="1.0" encoding="utf-8"?>
<!--
  Larka : aucune donnée de l'app ne quitte le téléphone par les sauvegardes d'Android
  (Google Drive) ni par le transfert vers un nouveau téléphone. Elles contiennent la base
  de l'établissement et, si l'appareil est relié, son jeton de synchronisation : restauré
  ailleurs, il ferait passer un autre téléphone pour celui-ci.
  Changer de téléphone : relier le nouveau au serveur, ou « Enregistrer une sauvegarde »
  (menu → Données et serveur central) puis la restaurer.
-->
<data-extraction-rules>
    <cloud-backup>
${exclure}
    </cloud-backup>
    <device-transfer>
${exclure}
    </device-transfer>
</data-extraction-rules>
`;
  const chemins = `<?xml version="1.0" encoding="utf-8"?>
<!--
  Fichiers que l'app peut confier à une autre app, et rien d'autre :
  - photos prises pour une fiche (Capacitor les écrit dans Android/data/app.larka.gmao/files/Pictures) ;
  - exports et sauvegardes proposés au partage (cache de l'app, dossier larka/).
  Le modèle de Capacitor ouvrait toute la mémoire partagée du téléphone (external-path « . »).
-->
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-files-path name="my_images" path="Pictures/" />
    <cache-path name="my_cache_images" path="larka/" />
</paths>
`;
  for (const [nom, texte] of [['data_extraction_rules.xml', regles], ['file_paths.xml', chemins]]) {
    const f = path.join(res, nom);
    if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== texte) { fs.writeFileSync(f, texte); console.log(`Android : res/xml/${nom} posé`); }
  }
}

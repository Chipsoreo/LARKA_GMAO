// Larka mobile — écran Aide (api/routes/aide.php) et politique de protection des données
// (api/routes/rgpd.php, api/Rgpd.php).
// Aide : les fiches de Larka (api/AideFiches.php, livrées dans moteur/aide.json) filtrées par rôle ;
// pour l'exploitant, des fiches propres à l'app à la place de celles du serveur (démarrer,
// diagnostiquer, cron…), qui n'ont pas de sens sur un téléphone.
// RGPD : le modèle de Larka (src/serveur/rgpd-modele.json, extrait de api/Rgpd.php pour le
// contexte de l'app), variables remplies, sans personnalisation Super Admin.
import MODELE_RGPD from '../rgpd-modele.json' with { type: 'json' };

function groupes(role) {
  switch (role) {
    case 'Demandeur': return ['demandeur'];
    case 'Visionneur': case 'Technicien': return ['visionneur'];
    case 'Admin': case 'Gestionnaire': return ['gestionnaire', 'exploitant'];
  }
  return [];
}
const NOMS_ROLES = {
  fr: { Demandeur: 'Demandeur', Visionneur: 'Visionneur', Technicien: 'Technicien', Gestionnaire: 'Gestionnaire', Admin: 'Administrateur' },
  en: { Demandeur: 'Requester', Visionneur: 'Viewer', Technicien: 'Technician', Gestionnaire: 'Manager', Admin: 'Administrator' },
};

/** Fiches de l'exploitant, propres à l'app (aide_fiches_serveur sur un serveur). */
function fichesApp(en, s) {
  const L = (fr, anglais) => (en ? anglais : fr);
  let fuseau = 'UTC';
  try { fuseau = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { /* défaut */ }
  const systeme = typeof navigator !== 'undefined' && /Android\s*([\d.]+)?/.exec(navigator.userAgent || '');
  const f = [
    { id: 'srv-installation', titre: L('Caractéristiques de cette installation', 'This installation at a glance'),
      mots: L('installation système version base appareil téléphone tablette fuseau horaire caractéristiques app mobile', 'installation system version database device phone tablet time zone app mobile'),
      texte: L('Ce que Larka voit de lui-même :', 'What Larka sees of itself:'),
      tableau: [
        [L('Système', 'System'), systeme ? 'Android' + (systeme[1] ? ' ' + systeme[1] : '') : L('Navigateur', 'Browser')],
        [L('Fonctionnement', 'Running mode'), L('App mobile — Larka fonctionne sur cet appareil, sans serveur', 'Mobile app — Larka runs on this device, without a server')],
        [L('Version', 'Version'), s.version || '—'],
        [L('Base de données', 'Database'), L('SQLite, sur cet appareil', 'SQLite, on this device')],
        [L('Organisations', 'Organisations'), L('Installation simple', 'Single installation')],
        [L('Fuseau horaire', 'Time zone'), fuseau],
      ] },
    { id: 'srv-sauvegardes', titre: L('Sauvegardes : où, quand, comment', 'Backups: where, when, how'),
      mots: L('sauvegarde sauvegardes backup restaurer copie téléphone perdu fichier larkasauvegarde', 'backup backups restore copy lost phone file larkasauvegarde'),
      texte: L("Les données vivent sur cet appareil uniquement : un téléphone perdu sans sauvegarde, ce sont des données perdues. Rien n'est sauvegardé automatiquement.",
        'The data lives on this device only: a lost phone without a backup means lost data. Nothing is backed up automatically.'),
      etapes: [
        L("Écran de connexion → **Données de cet appareil** → **Enregistrer une sauvegarde** : un fichier `.larkasauvegarde` (base, documents, réglages), remis au partage du téléphone (Fichiers, Drive, courriel…).",
          'Sign-in screen → **Data on this device** → **Save a backup**: a `.larkasauvegarde` file (database, documents, settings), handed to the phone\'s share sheet (Files, Drive, email…).'),
        L('**Restaurer** remplace tout par le contenu d\'une sauvegarde.', '**Restore** replaces everything with the contents of a backup.'),
      ],
      note: L('Faites-le régulièrement, et gardez la copie ailleurs que sur le téléphone.', 'Do it regularly, and keep the copy somewhere other than the phone.') },
    { id: 'srv-connect', titre: L('Larka Connect : collecte sur le téléphone', 'Larka Connect: collection on the phone'),
      mots: L('larka connect gtb gtc collecte équipements wi-fi modbus bacnet mqtt api csv relevés', 'larka connect bms collection devices wi-fi modbus bacnet mqtt api csv readings'),
      texte: L("Le téléphone interroge lui-même les équipements, chaque minute, tant que l'app est ouverte au premier plan, et seulement sur le réseau où il se trouve (Wi-Fi de l'entreprise, ou hotspot d'un appareil pour le relever sur place).",
        'The phone polls the devices itself, every minute, while the app is open in the foreground, and only on the network it is on (the company Wi-Fi, or a device\'s hotspot to read it on site).'),
      note: L("Les bornes de recharge OCPP appellent un serveur : elles ne peuvent pas être relevées depuis le téléphone.", 'OCPP chargers call a server: they cannot be read from the phone.') },
  ];
  return f.map(x => ({ ...x, cat: 'serveur' }));
}

export default function aide(s) {
  s.route('aide', async (c) => {
    const user = s.requireAuth();
    const role = String(user.Role ?? '');
    const en = String(c.q.langue ?? 'fr') === 'en', langue = en ? 'en' : 'fr';
    const g = groupes(role);
    const contenu = await s.aide();
    let fiches = [];
    for (const f of contenu.fiches || []) {
      if (!Array.isArray(f.pour) || !f.pour.some(x => g.includes(x))) continue;
      const si = String(f.si ?? '');
      if (si === 'multi') continue;
      const t = f[langue] ?? f.fr;
      const e = { id: f.id, cat: f.cat };
      if (f.page !== undefined && f.page !== null) e.page = f.page;
      if (f.action !== undefined && f.action !== null) e.action = f.action;
      if (si === 'assistant' || si === 'consultation') e.si = si;
      for (const [k, v] of Object.entries(t || {})) if (!(k in e)) e[k] = v;
      fiches.push(e);
    }
    if (g.includes('exploitant')) fiches = fiches.concat(fichesApp(en, s));
    const utilisees = new Set(fiches.map(f => f.cat));
    const categories = Object.entries(contenu.categories || {}).filter(([id]) => utilisees.has(id))
      .map(([id, cat]) => ({ id, icone: cat.icone, titre: cat[langue] ?? cat.fr }));
    const doc = en ? 'The README and the technical architecture file (Documentations/DAT-Larka.docx) shipped with Larka cover installation and operation in detail.'
      : "Le README et le dossier d'architecture technique (Documentations/DAT-Larka.docx) livrés avec Larka détaillent l'installation et l'exploitation.";
    return {
      langue, role: NOMS_ROLES[langue][role] ?? role, version: s.version || '', categories, fiches, feedback: false,
      pied: g.includes('gestionnaire') ? doc : (en ? "Contact your organisation's Larka manager." : 'Rapprochez-vous du gestionnaire Larka de votre organisation.'),
    };
  });

  s.route('rgpd', (c) => politique(String(c.q.langue ?? 'fr') === 'en' ? 'en' : 'fr', {
    journaux: Math.max(1, s.joursJournal()), session: Math.max(1, parseInt(s.configLocale().securite?.session_duree_heures ?? 720, 10) || 720) }));
}

/** LarkaRgpd::politique('default', $langue, null), sans personnalisation. */
export function politique(langue, duree = { journaux: 14, session: 720 }) {
  const en = langue === 'en';
  const modele = MODELE_RGPD[langue];
  const organisation = en ? 'your organisation' : 'votre organisation';
  const contact = en ? "your organisation's Larka administrator" : "l'administrateur de Larka de votre organisation";
  const vars = { '{organisation}': organisation, '{contact}': contact, '{dpo}': '', '{journaux_jours}': String(duree.journaux), '{session_heures}': String(duree.session), '{fournisseur_ia}': '', '{fournisseurs_sso}': '' };
  const majuscule = (v) => { const a = [...v]; return a.length ? a[0].toUpperCase() + a.slice(1).join('') : v; };
  const remplir = (t) => {
    t = t.replace(/(^|[.!?]\s+|\n\s*)\{(organisation|contact)\}/gu, (_, avant, nom) => avant + majuscule(vars['{' + nom + '}']));
    return t.replace(/\{(organisation|contact|dpo|journaux_jours|session_heures|fournisseur_ia|fournisseurs_sso)\}/g, (m) => vars[m]);
  };
  const sections = [];
  for (const [sid, sec0] of Object.entries(modele)) {
    const sec = { ...sec0 };
    if (sid === 'dpo') sec.texte = en ? 'If {organisation} has appointed a data protection officer (DPO), you can reach them through {contact}.'
      : "Si {organisation} a désigné un délégué à la protection des données (DPO), vous pouvez le joindre par l'intermédiaire de {contact}.";
    sections.push({ id: sid, titre: remplir(sec.titre), texte: remplir(sec.texte), personnalisee: false });
  }
  return {
    titre: en ? 'Personal data protection' : 'Protection des données personnelles', organisation, mise_a_jour: String(MODELE_RGPD.date).slice(0, 10),
    personnalisee: false, personnalisee_le: null,
    mention: en ? "Larka's common policy, not customised by the organisation." : "Politique commune de Larka, non personnalisée par l'organisation.",
    sections,
  };
}

// Porte api/routes/auth.php : connexion, session, mot de passe, profil.
// Non repris ici (sans objet sans serveur) : connexion Microsoft / Google,
// mot de passe oublié par courriel.
import { ErreurApi, NON_TRAITE, hacher, verifier, texte } from '../noyau.js';

const sansSecrets = (u) => { const c = { ...u }; delete c.MotDePasse; delete c.ResetToken; delete c.ResetTokenExpiry; return c; };

export default function (s) {
  const db = s.db;

  s.route('login', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const b = c.body();
    const login = texte(b.login), motDePasse = String(b.password ?? '');
    if (!login || !motDePasse) throw new ErreurApi('Identifiant et mot de passe requis.');
    s.limiter('login_' + login.toLowerCase(), 10, 300);
    const u = db.fetchOne('SELECT * FROM Utilisateurs WHERE LOWER(Login) = LOWER(:login) AND Actif = 1', { login });
    // Appareil relié à un serveur : le compte relié peut avoir un code de déverrouillage propre à cet
    // appareil (indispensable pour un compte Microsoft / Google, dont le mot de passe n'est pas ici).
    let parCode = false;
    if (u && !verifier(motDePasse, u.MotDePasse)) {
      const code = codeAppareil(s, u.Id);
      if (!code || !verifier(motDePasse, code)) throw new ErreurApi('Identifiant ou mot de passe incorrect.', 401);
      parCode = true;
    }
    if (!u) throw new ErreurApi('Identifiant ou mot de passe incorrect.', 401);
    s.limites.delete('login_' + login.toLowerCase());
    const user = sansSecrets(u);
    if (parCode) user.MustChangePassword = 0;
    s.session.parCode = parCode;
    s.session.user = user;
    s.session.authentifieLe = Math.floor(Date.now() / 1000);
    return { ...user, _tenant: 'default' };
  });

  /** Empreinte du code de déverrouillage de cet appareil pour ce compte (data/synchro/codes.json), ou null. */
  function codeAppareil(s, id) {
    try {
      const o = s.fichiers.lire('data/synchro/codes.json');
      const c = o ? JSON.parse(new TextDecoder().decode(o)) : null;
      return c && c[String(id)] ? c[String(id)].empreinte : null;
    } catch (_) { return null; }
  }

  s.route('logout', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    for (const k of Object.keys(s.session)) delete s.session[k];
    return 'Déconnecté';
  });

  s.route('me', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    return { ...s.requireAuth(), _tenant: 'default' };
  });

  s.route('auth_config', (c) => {
    if (c.methode !== 'GET') return NON_TRAITE;
    return { microsoft: false, google: false, version: s.version, demo: null };
  });

  s.route('server_url', (c) => (c.methode === 'GET' ? { url: '' } : NON_TRAITE));

  s.route('change_password', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    s.limiter('chgpwd_' + user.Id, 5, 600);
    const b = c.body();
    const ancien = String(b.oldPassword ?? ''), nouveau = String(b.newPassword ?? '');
    if (!ancien || !nouveau) throw new ErreurApi('Ancien et nouveau mot de passe requis.');
    if (nouveau.length < 8) throw new ErreurApi('Le nouveau mot de passe doit contenir au moins 8 caractères.');
    if (nouveau === ancien) throw new ErreurApi("Le nouveau mot de passe doit être différent de l'ancien.");
    const fiche = db.fetchOne('SELECT MotDePasse FROM Utilisateurs WHERE Id = :id', { id: user.Id });
    if (!fiche || !verifier(ancien, fiche.MotDePasse)) throw new ErreurApi('Ancien mot de passe incorrect.');
    db.execute('UPDATE Utilisateurs SET MotDePasse = :pwd, MustChangePassword = 0 WHERE Id = :id', { pwd: hacher(nouveau), id: user.Id });
    s.session.user.MustChangePassword = 0;
    if (String(user.Login || '').toLowerCase() === 'admin' && s.fichiers) s.fichiers.supprimer('data/security/admin-initial.txt');
    return 'Mot de passe modifié avec succès.';
  });

  s.route('update_profile', (c) => {
    if (c.methode !== 'POST') return NON_TRAITE;
    const user = s.requireAuth();
    s.limiter('updprof_' + user.Id, 20, 600);
    const b = c.body();
    const fournisseur = String(user.Provider || 'local').toLowerCase();
    const local = fournisseur === 'local' || fournisseur === '';
    const TEL = /^[\d\s+\-.()]*$/;
    const champs = {
      Tel: [30, TEL, false], TelMobile: [30, TEL, false], TelPro: [30, TEL, false],
      Nom: [80, null, true], Prenom: [80, null, true], Service: [100, null, true], Poste: [100, null, true],
      Email: [150, /^$|^[^\s@]+@[^\s@]+\.[^\s@]+$/, true],
    };
    const modifs = [], params = { id: user.Id }, ignores = [];
    for (const [col, [max, motif, localSeulement]] of Object.entries(champs)) {
      if (!(col in b)) continue;
      const v = texte(b[col]);
      if (localSeulement && !local) { ignores.push(col); continue; }
      if ([...v].length > max) throw new ErreurApi(`Le champ '${col}' dépasse la longueur maximale (${max}).`);
      if (motif && !motif.test(v)) throw new ErreurApi(`Le champ '${col}' contient des caractères invalides.`);
      modifs.push(`"${col}" = :${col}`); params[col] = v;
    }
    if (!modifs.length) return { message: 'Aucun champ à mettre à jour.', ignored: ignores };
    db.execute(`UPDATE Utilisateurs SET ${modifs.join(', ')} WHERE Id = :id`, params);
    const frais = db.fetchOne('SELECT * FROM Utilisateurs WHERE Id = :id', { id: user.Id });
    const u = frais ? sansSecrets(frais) : null;
    if (u) s.session.user = u;
    return { message: 'Profil mis à jour.', user: u, ignored: ignores };
  });
}

// Larka mobile — pont entre l'interface et le moteur embarqué.
//
// L'interface de Larka est celle du serveur, inchangée : elle appelle
// « api/index.php?action=… ». Dans l'app il n'y a pas de serveur ; ce script,
// chargé avant tous les autres, détourne ces appels vers le moteur
// (moteur/moteur.js, un worker) :
//   • fetch() et XMLHttpRequest vers api/ ;
//   • images, vidéos et cadres dont la source est une adresse api/ ;
//   • liens et téléchargements (ouverts par le partage du téléphone dans l'app).
(function () {
  'use strict';
  if (window.LarkaMobile) return;

  const BASE = new URL('.', document.baseURI);
  const estNatif = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const greffon = (nom) => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[nom]) || null;

  // ── Moteur ────────────────────────────────────────────────────────────────
  const moteur = new Worker(new URL('moteur/moteur.js', BASE), { type: 'module' });
  let numero = 0;
  const attentes = new Map();
  moteur.onmessage = (e) => {
    const d = e.data || {};
    if (d.id && attentes.has(d.id)) {
      const [ok, ko] = attentes.get(d.id); attentes.delete(d.id);
      d.ok ? ok(d.resultat) : ko(new Error(d.erreur));
    } else if (d.type === 'reseau') {
      reseau(d);
    } else if (d.type === 'synchro') {
      messageSynchro(d);
    } else if (d.type === 'alerte') {
      console.warn('[Larka mobile]', d.message);
      if (typeof window.toast === 'function') window.toast(d.message, 'error');
    }
  };
  moteur.onerror = (e) => { echecDemarrage(e.message || 'Le moteur n\'a pas pu démarrer.'); };
  // ── Réseau des équipements (Larka Connect) ────────────────────────────────
  // Le serveur (worker) demande un socket TCP/UDP ; le greffon natif LarkaReseau le tient.
  // Dans un navigateur (essai sur PC), pas de socket : Connect le dit à chaque test.
  let ecoute = false;
  function reseau(d) {
    const g = greffon('LarkaReseau');
    const repondre = (m) => moteur.postMessage(Object.assign({ type: 'reseau-rep', n: d.n }, m));
    if (!g || !estNatif()) {
      repondre({ ok: false, code: 'indisponible', message: 'pas d\'accès direct au réseau des équipements dans un navigateur : utilisez l\'app installée sur le téléphone' });
      return;
    }
    if (!ecoute) {
      ecoute = true;
      for (const canal of ['tcp', 'udp']) g.addListener(canal, (donnees) => moteur.postMessage({ type: 'reseau-evt', canal, donnees }));
    }
    Promise.resolve().then(() => g[d.methode](d.args || {}))
      .then((valeur) => repondre({ ok: true, valeur: valeur || {} }))
      .catch((e) => repondre({ ok: false, code: (e && (e.code || (e.data && e.data.code))) || 'erreur', message: (e && e.message) || String(e) }));
  }

  function appel(action, args, transfert) {
    return new Promise((ok, ko) => { const id = ++numero; attentes.set(id, [ok, ko]); moteur.postMessage({ id, action, args }, transfert || []); });
  }

  let fuseau = '';
  try { fuseau = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { /* UTC */ }
  const t0 = performance.now();
  // Adresse que Larka croit être la sienne : la vraie en http(s), sinon (autre schéma) une adresse locale.
  const ORIGINE = /^https?:$/.test(BASE.protocol) ? BASE.protocol + '//' + BASE.host : 'https://localhost';
  const pret = appel('demarrer', { fuseau, origine: ORIGINE , sansOpfs: /[?&]sans-opfs\b/.test(location.search) })
    .then((infos) => { infos.total = Math.round(performance.now() - t0); premierLancement(infos); return infos; });
  pret.catch((e) => echecDemarrage(e.message));

  function echecDemarrage(message) {
    const afficher = () => {
      const d = document.createElement('div');
      d.setAttribute('role', 'alert');
      d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0a1628;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;font:16px system-ui';
      d.textContent = 'Larka n\'a pas pu démarrer sur cet appareil. ' + message;
      document.body.appendChild(d);
    };
    document.body ? afficher() : document.addEventListener('DOMContentLoaded', afficher);
  }

  // ── Adresses de l'API ─────────────────────────────────────────────────────
  function adresseApi(u) {
    if (u == null || u === '') return null;
    let url;
    try { url = new URL(String(u), document.baseURI); } catch (_) { return null; }
    if (url.protocol !== BASE.protocol || url.host !== BASE.host) return null;   // (« origin » vaut « null » pour capacitor://)
    const i = url.pathname.indexOf('/api/');
    if (i < 0 || !url.pathname.startsWith(BASE.pathname)) return null;
    return url.pathname.slice(i) + url.search;         // « /api/index.php?action=… »
  }

  async function requete(methode, chemin, entetes, corps) {
    await pret;
    const h = {};
    for (const [k, v] of Object.entries(entetes || {})) {
      const n = k.toLowerCase();
      if (n === 'accept-encoding' || n === 'cookie' || n === 'host' || n === 'content-length') continue;
      h[n] = v;
    }
    const r = await appel('requete', { methode, url: chemin, entetes: h, corps: corps || null }, corps ? [corps] : []);
    apresRequete(methode, chemin, r);
    return r;
  }
  function typeDe(r) { return (r.entetes['content-type'] || 'application/octet-stream'); }
  function nomDe(r, defaut) {
    const cd = r.entetes['content-disposition'] || '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
    if (m) { try { return decodeURIComponent(m[1]); } catch (_) { return m[1]; } }
    return defaut || 'fichier';
  }

  // ── fetch ─────────────────────────────────────────────────────────────────
  const fetchNatif = window.fetch.bind(window);
  window.fetch = async function (entree, init) {
    const cible = adresseApi(entree instanceof Request ? entree.url : entree);
    if (!cible) return fetchNatif(entree, init);
    const req = new Request(entree instanceof Request ? entree : new URL(String(entree), document.baseURI).href, init);
    if (req.signal && req.signal.aborted) throw new DOMException('Requête annulée', 'AbortError');
    const entetes = {}; req.headers.forEach((v, k) => { entetes[k] = v; });
    const corps = (req.method === 'GET' || req.method === 'HEAD') ? null : await req.arrayBuffer();
    const travail = requete(req.method, cible, entetes, corps && corps.byteLength ? corps : null);
    const r = await (req.signal ? Promise.race([travail, new Promise((_, ko) => req.signal.addEventListener('abort', () => ko(new DOMException('Requête annulée', 'AbortError')), { once: true }))]) : travail);
    const h = new Headers();
    for (const [k, v] of Object.entries(r.entetes)) {
      if (/^(content-encoding|content-length|set-cookie|transfer-encoding)$/i.test(k)) continue;
      try { h.set(k, v); } catch (_) { /* en-tête refusé par le navigateur */ }
    }
    const sansCorps = r.statut === 204 || r.statut === 304 || req.method === 'HEAD';
    return new Response(sansCorps ? null : r.corps, { status: r.statut, headers: h });
  };

  // ── XMLHttpRequest (envoi de médias avec progression) ─────────────────────
  const XhrNatif = window.XMLHttpRequest;
  class XhrPont extends XhrNatif {
    open(methode, url, ...reste) {
      this._lk = adresseApi(url) ? { methode: String(methode).toUpperCase(), chemin: adresseApi(url), entetes: {} } : null;
      if (!this._lk) return super.open(methode, url, ...reste);
      for (const p of ['readyState', 'status', 'statusText', 'responseText', 'response', 'responseURL']) {
        Object.defineProperty(this, p, { configurable: true, get: () => this._lk[p] !== undefined ? this._lk[p] : (p === 'readyState' ? 1 : p === 'status' ? 0 : '') });
      }
    }
    setRequestHeader(k, v) { if (!this._lk) return super.setRequestHeader(k, v); this._lk.entetes[k] = v; }
    getResponseHeader(k) { if (!this._lk) return super.getResponseHeader(k); return (this._lk.rep && this._lk.rep.entetes[String(k).toLowerCase()]) || null; }
    getAllResponseHeaders() { if (!this._lk) return super.getAllResponseHeaders(); return Object.entries((this._lk.rep && this._lk.rep.entetes) || {}).map(([k, v]) => k + ': ' + v).join('\r\n'); }
    abort() { if (!this._lk) return super.abort(); this._lk.annule = true; }
    send(corps) {
      if (!this._lk) return super.send(corps);
      const lk = this._lk;
      const emettre = (type, cible) => {
        const ev = new ProgressEvent(type, { lengthComputable: true, loaded: lk.taille || 0, total: lk.taille || 0 });
        (cible || this).dispatchEvent(ev);
      };
      (async () => {
        try {
          const req = new Request(new URL(lk.chemin, BASE).href, { method: lk.methode, headers: lk.entetes, body: lk.methode === 'GET' ? undefined : corps });
          const entetes = {}; req.headers.forEach((v, k) => { entetes[k] = v; });
          const octets = lk.methode === 'GET' ? null : await req.arrayBuffer();
          lk.taille = octets ? octets.byteLength : 0;
          emettre('progress', this.upload); emettre('load', this.upload);
          const r = await requete(lk.methode, lk.chemin, entetes, octets && octets.byteLength ? octets : null);
          if (lk.annule) return;
          lk.rep = r; lk.status = r.statut; lk.statusText = String(r.statut); lk.readyState = 4;
          lk.responseURL = new URL(lk.chemin, BASE).href;
          const texte = new TextDecoder().decode(r.corps);
          lk.responseText = texte;
          lk.response = this.responseType === 'json' ? (() => { try { return JSON.parse(texte); } catch (_) { return null; } })()
            : this.responseType === 'arraybuffer' ? r.corps
            : this.responseType === 'blob' ? new Blob([r.corps], { type: typeDe(r) }) : texte;
          this.dispatchEvent(new Event('readystatechange')); emettre('load'); emettre('loadend');
        } catch (_) {
          if (lk.annule) return;
          lk.readyState = 4; this.dispatchEvent(new Event('readystatechange')); emettre('error'); emettre('loadend');
        }
      })();
    }
  }
  window.XMLHttpRequest = XhrPont;

  // ── Images, vidéos, cadres servis par l'API ───────────────────────────────
  const blobs = new Map();                    // chemin API → Promise<adresse blob:>
  function versBlob(chemin) {
    if (!blobs.has(chemin)) {
      const p = requete('GET', chemin, {}, null).then((r) => {
        if (r.statut >= 400) throw new Error('HTTP ' + r.statut);
        return URL.createObjectURL(new Blob([r.corps], { type: typeDe(r) }));
      });
      p.catch(() => blobs.delete(chemin));
      blobs.set(chemin, p);
      if (blobs.size > 300) {                 // les plus anciennes adresses sont libérées
        const [vieux, promesse] = blobs.entries().next().value;
        blobs.delete(vieux); promesse.then((u) => URL.revokeObjectURL(u), () => {});
      }
    }
    return blobs.get(chemin);
  }
  // Une écriture peut changer ce qu'une adresse renvoie (photo remplacée…).
  function oublierBlobs() { blobs.forEach((p) => p.then((u) => setTimeout(() => URL.revokeObjectURL(u), 30000), () => {})); blobs.clear(); }

  const SOURCES = 'img,video,audio,source,iframe,embed';
  function brancher(el) {
    if (!el || el.nodeType !== 1) return;
    if (el.matches(SOURCES)) {
      const brut = el.getAttribute('src');
      const chemin = brut && !brut.startsWith('blob:') && !brut.startsWith('data:') ? adresseApi(brut) : null;
      if (chemin && el.dataset.lkSrc !== brut) {
        el.dataset.lkSrc = brut;
        versBlob(chemin).then((u) => { if (el.dataset.lkSrc === brut) el.setAttribute('src', u); },
          () => { if (el.dataset.lkSrc === brut) { el.dataset.lkEchec = '1'; el.dispatchEvent(new Event('error')); } });
      }
    } else if (el.tagName === 'OBJECT') {
      const chemin = adresseApi(el.getAttribute('data'));
      if (chemin) versBlob(chemin).then((u) => el.setAttribute('data', u), () => {});
    }
    const style = el.getAttribute('style');
    if (style && style.includes('api/index.php')) {
      const m = /url\((["']?)([^"')]*api\/index\.php[^"')]*)\1\)/.exec(style);
      const chemin = m && adresseApi(m[2].replace(/&amp;/g, '&'));
      if (chemin) versBlob(chemin).then((u) => { el.setAttribute('style', el.getAttribute('style').replace(m[0], 'url("' + u + '")')); }, () => {});
    }
  }
  function brancherArbre(racine) {
    if (!racine || racine.nodeType !== 1) return;
    brancher(racine);
    if (racine.firstElementChild) racine.querySelectorAll(SOURCES + ',object,[style*="api/index.php"]').forEach(brancher);
  }
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes') brancher(m.target);
      else m.addedNodes.forEach(brancherArbre);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'style', 'data'] });
  // Le navigateur a tenté l'adresse d'origine (introuvable sans serveur) avant
  // la substitution : cette erreur-là ne doit pas atteindre l'interface.
  document.addEventListener('error', (e) => {
    const el = e.target;
    if (el && el.dataset && el.dataset.lkSrc && !el.dataset.lkEchec && !(el.getAttribute('src') || '').startsWith('blob:')) e.stopImmediatePropagation();
    else if (el && el.matches && el.matches(SOURCES) && adresseApi(el.getAttribute('src')) && !el.dataset.lkEchec) { e.stopImmediatePropagation(); brancher(el); }
  }, true);

  // ── Téléchargements et liens ──────────────────────────────────────────────
  function base64(octets) {
    let s = ''; const o = new Uint8Array(octets);
    for (let i = 0; i < o.length; i += 0x8000) s += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function remettre(blob, nom) {
    nom = String(nom || 'fichier').replace(/[\\/:*?"<>|]+/g, '_');
    const fs = greffon('Filesystem'), partage = greffon('Share');
    if (estNatif() && fs && partage) {
      // Dans l'app : le fichier est écrit dans le cache puis proposé au partage
      // du téléphone (Enregistrer dans Fichiers, ouvrir avec…, envoyer).
      const ecrit = await fs.writeFile({ path: 'larka/' + nom, data: base64(await blob.arrayBuffer()), directory: 'CACHE', recursive: true });
      try { await partage.share({ title: nom, url: ecrit.uri }); } catch (_) { /* partage refermé */ }
      return;
    }
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = u; a.download = nom; a.dataset.lkDirect = '1';
    document.body.appendChild(a); clicNatif.call(a); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  }
  async function ouvrirLien(a) {
    const href = a.getAttribute('href') || '';
    const chemin = adresseApi(href);
    try {
      if (chemin) {
        const r = await requete('GET', chemin, {}, null);
        if (r.statut >= 400) { let m = 'Fichier indisponible.'; try { m = JSON.parse(new TextDecoder().decode(r.corps)).error || m; } catch (_) { /* message par défaut */ } throw new Error(m); }
        await remettre(new Blob([r.corps], { type: typeDe(r) }), a.getAttribute('download') || nomDe(r));
      } else {
        await remettre(await (await fetchNatif(href)).blob(), a.getAttribute('download'));
      }
    } catch (e) {
      if (typeof window.toast === 'function') window.toast(e.message || 'Téléchargement impossible.', 'error');
    }
  }
  // Un lien est pris en charge s'il vise l'API, ou — dans l'app, où le
  // navigateur intégré ne sait pas télécharger — s'il porte « download ».
  function aPrendre(a) {
    if (!a || a.dataset.lkDirect) return false;
    const href = a.getAttribute('href') || '';
    if (adresseApi(href)) return true;
    return estNatif() && a.hasAttribute('download') && /^(blob:|data:)/.test(href);
  }
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!aPrendre(a)) return;
    e.preventDefault(); e.stopPropagation();
    ouvrirLien(a);
  }, true);
  const clicNatif = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.isConnected && aPrendre(this)) { ouvrirLien(this); return; }   // lien créé à la volée, hors page
    return clicNatif.call(this);
  };
  const ouvrirNatif = window.open;
  window.open = function (url, ...reste) {
    if (adresseApi(url)) { const a = document.createElement('a'); a.setAttribute('href', url); ouvrirLien(a); return null; }
    return ouvrirNatif.call(window, url, ...reste);
  };

  // ── Après chaque requête ──────────────────────────────────────────────────
  const manques = new Set();          // actions que le moteur ne connaît pas encore (diagnostic)
  function apresRequete(methode, chemin, r) {
    if (r.statut === 501) { const a = /[?&]action=([\w-]+)/.exec(chemin); if (a) manques.add(methode + ' ' + a[1]); }
    if (methode !== 'GET' && methode !== 'HEAD') oublierBlobs();
    // Mot de passe initial changé : le fichier qui le contenait est supprimé.
    if (/[?&]action=change_password\b/.test(chemin) && r.statut === 200) {
      appel('supprimerFichier', { chemin: 'data/security/admin-initial.txt' }).catch(() => {});
      const b = document.getElementById('lkm-premier'); if (b) b.remove();
    }
  }
  // L'app passe en arrière-plan (elle peut être fermée sans préavis) : on
  // termine la sauvegarde locale tout de suite.
  const vider = () => { appel('vider').catch(() => {}); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') vider(); });
  window.addEventListener('pagehide', vider);

  // ── Premier lancement : compte initial ────────────────────────────────────
  async function premierLancement() {
    // Le compte « admin » et son mot de passe initial sont créés par Larka à la
    // première lecture de la base ; on les présente sur l'écran de connexion.
    await requete('GET', '/api/index.php?action=me', {}, null).catch(() => {});
    const octets = await appel('lireFichier', { chemin: 'data/security/admin-initial.txt' }).catch(() => null);
    if (!octets) return;
    const m = /Mot de passe : (\S+)/.exec(new TextDecoder().decode(octets));
    if (!m) return;
    const poser = () => {
      const login = document.getElementById('loginInput'), mdp = document.getElementById('passwordInput');
      if (!login || !mdp || document.getElementById('lkm-premier')) return;
      if (!login.value) { login.value = 'admin'; mdp.value = m[1]; }
      const note = document.createElement('div');
      note.id = 'lkm-premier';
      note.className = 'lkm-note';
      note.textContent = 'Premier lancement : votre compte « admin » est prêt, son mot de passe provisoire est déjà saisi. Touchez « Se connecter », puis choisissez votre mot de passe.';
      (login.closest('.login-card') || login.parentElement).prepend(note);
    };
    document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', poser) : poser();
  }

  // ── Sauvegarde et restauration ────────────────────────────────────────────
  async function exporter() {
    const archive = await appel('exporter');
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    await remettre(new Blob([archive], { type: 'application/gzip' }), `larka-mobile-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.larkasauvegarde`);
  }
  function importer(debut) {
    return new Promise((ok, ko) => {
      const champ = document.createElement('input');
      champ.type = 'file'; champ.accept = '.larkasauvegarde,application/gzip,application/octet-stream';
      champ.addEventListener('cancel', () => ok(null));
      champ.onchange = async () => {
        const f = champ.files && champ.files[0];
        if (!f) return ok(null);
        try {
          if (debut) debut();
          const archive = await f.arrayBuffer();
          const r = await appel('importer', { archive }, [archive]);
          ok(r); location.reload();
        } catch (e) { ko(e); }
      };
      champ.click();
    });
  }

  // Larka Connect, fichiers CSV : une GTB qui exporte des fichiers les dépose sur un partage
  // réseau ; sur le téléphone, on les choisit ici (courriel, téléchargement, clé USB…). Ils vont
  // dans le dossier « data/connect/imports/telephone », à indiquer dans la connexion CSV.
  const DOSSIER_CSV = 'data/connect/imports/telephone';
  function deposerCsv() {
    return new Promise((ok, ko) => {
      const champ = document.createElement('input');
      champ.type = 'file'; champ.multiple = true; champ.accept = '.csv,.txt,text/csv,text/plain';
      champ.addEventListener('cancel', () => ok(0));
      champ.onchange = async () => {
        try {
          let n = 0;
          for (const f of Array.from(champ.files || [])) {
            const octets = await f.arrayBuffer();
            await appel('deposerCsv', { dossier: DOSSIER_CSV, nom: f.name, octets }, [octets]);
            n++;
          }
          ok(n);
        } catch (e) { ko(e); }
      };
      champ.click();
    });
  }

  // Panneau « Données de cet appareil » : ouvert depuis l'écran de connexion
  // et depuis le menu de l'app (entrée ajoutée par entreeMenu()).
  function panneau() {
    document.getElementById('lkm-panneau')?.remove();
    const fond = document.createElement('div');
    fond.id = 'lkm-panneau'; fond.className = 'lkm-fond';
    fond.innerHTML = `<div class="lkm-feuille" role="dialog" aria-modal="true" aria-label="Données de cet appareil">
        <h2>Données de cet appareil</h2>
        <p>Larka fonctionne ici sans serveur ni réseau : vos données sont enregistrées sur cet appareil. Gardez-en une copie ailleurs, régulièrement.</p>
        <section class="lkm-synchro" aria-live="polite"></section>
        <h3>Sauvegarde</h3>
        <button type="button" class="lkm-bouton" data-action="exporter">Enregistrer une sauvegarde</button>
        <button type="button" class="lkm-bouton" data-action="importer">Restaurer une sauvegarde…</button>
        <p class="lkm-petit">Restaurer remplace toutes les données de cet appareil par celles de la sauvegarde (et rompt le lien avec un serveur central).</p>
        <p class="lkm-etat" aria-live="polite"></p>
        <button type="button" class="lkm-bouton lkm-discret" data-action="fermer">Fermer</button>
      </div>`;
    const etat = fond.querySelector('.lkm-etat');
    fond.addEventListener('click', async (e) => {
      const cible = e.target.closest ? e.target.closest('[data-action]') : e.target;
      const action = e.target === fond ? 'fermer' : cible && cible.dataset && cible.dataset.action;
      if (!action) return;
      if (action === 'fermer') return fond.remove();
      try {
        if (action === 'exporter') { etat.textContent = 'Préparation de la sauvegarde…'; await exporter(); etat.textContent = 'Sauvegarde prête.'; }
        if (action === 'csv') {
          const n = await deposerCsv();
          if (n) etat.textContent = `${n} fichier(s) déposé(s) dans « ${DOSSIER_CSV} » : c'est le dossier à indiquer dans la connexion « Fichiers CSV » de Larka Connect.`;
        }
        if (action === 'importer') {
          if (!window.confirm('Remplacer toutes les données de cet appareil par celles de la sauvegarde ?')) return;
          etat.textContent = 'Choisissez le fichier de sauvegarde…';
          const r = await importer(() => { etat.textContent = 'Restauration en cours…'; });
          if (!r) etat.textContent = '';
        }
      } catch (err) { etat.textContent = err.message || 'Opération impossible.'; }
    });
    document.body.appendChild(fond);
    synchroUI(fond.querySelector('.lkm-synchro'));
  }

  // ── Serveur central ───────────────────────────────────────────────────────
  // L'app est faite pour travailler hors ligne. Si l'établissement a un serveur Larka,
  // l'appareil peut y être relié : il se synchronise alors dès que le réseau le permet
  // (le moteur s'en charge : chaque minute, après chaque modification, et à la demande).
  const echapper = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const valeurCourte = (v) => (v === null || v === undefined || v === '' ? '(vide)' : String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 80));
  let vueSynchro = null;              // conteneur affiché (panneau ouvert) ou null
  // Version de cette app (posée par « npm run apk ») : comparée à celle que propose le serveur central.
  let versionApp = null;
  const lireVersionApp = () => versionApp ? Promise.resolve(versionApp)
    : fetch('app-version.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ versionCode: 0 })).then((v) => (versionApp = v));
  let majSignalee = false;
  async function miseAJour(e) {
    const a = e && e.appServeur, v = await lireVersionApp();
    return a && a.versionCode && v.versionCode && a.versionCode > v.versionCode ? { ...a, actuelle: v.versionName } : null;
  }
  function blocMiseAJour(m) {
    return m ? `<div class="lkm-maj"><b>Mise à jour de l'app disponible : ${echapper(m.versionName)}</b>
        <small>Version installée : ${echapper(m.actuelle || '?')}. Vos données sont gardées ; Android demande de confirmer l'installation.</small>
        <button type="button" class="lkm-bouton lkm-principal" data-s="maj" data-url="${echapper(m.url)}">Télécharger et installer (${(m.taille / 1048576).toFixed(0)} Mo)</button></div>` : '';
  }
  async function installerMiseAJour(url) {
    const g = greffon('LarkaReseau');
    try { await appel('vider'); } catch (_) { /* données enregistrées avant de quitter l'app : au mieux */ }
    if (g && g.ouvrirLien) return g.ouvrirLien({ url });
    window.open(url, '_blank');
  }
  let dernierConflits = 0;
  function quand(iso) {
    if (!iso) return 'jamais';
    const d = new Date(iso); if (isNaN(d)) return iso;
    const s = Math.round((Date.now() - d.getTime()) / 1000);
    if (s < 60) return 'à l\'instant';
    if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
    return d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  }
  function nomAppareil() {
    const m = /Android [\d.]+; ([^;)]+)/.exec(navigator.userAgent || '');
    return (m ? m[1].replace(/ Build\/.*$/, '').trim() : 'Téléphone') || 'Téléphone';
  }
  // Adresse en http:// : le moteur (verifierTransport) la refuse si elle n'est pas sur le réseau local.
  // ── Sans serveur central : écrans masqués ─────────────────────────────────
  // html.larka-autonome tant que l'appareil n'est relié à aucun serveur. Les écrans
  // qui supposent plusieurs utilisateurs ou un service en ligne sont masqués (menu :
  // le moteur les ajoute aux modules fermés ; le reste : mobile.css). Rien n'est
  // supprimé : relier l'appareil les fait réapparaître, menus reconstruits.
  let autonome = null;
  // « App » est une constante globale des scripts de Larka (portée lexicale partagée, pas window.App).
  // eslint-disable-next-line no-undef
  const appli = () => { try { return typeof App !== 'undefined' ? App : window.App; } catch (_) { return null; } };
  function appliquerLien(relie) {
    const seul = !relie;
    if (seul === autonome) return;
    const avant = autonome;
    autonome = seul;
    document.documentElement.classList.toggle('larka-autonome', seul);
    if (avant === null) return;            // premier état : les menus ne sont pas encore construits
    const a = appli();
    if (a && a.currentUser && typeof window.buildSidebarWithVisibility === 'function') {
      Promise.resolve(window.buildSidebarWithVisibility(a.currentUser)).catch(() => {})
        .then(() => { if (typeof window.buildBottomNav === 'function') window.buildBottomNav(); });
    }
  }
  document.documentElement.classList.add('larka-autonome');   // jusqu'à preuve du contraire
  pret.then(() => appel('synchroEtat')).then((e) => appliquerLien(!!(e && e.relie))).catch(() => appliquerLien(false));
  // Rôles sans objet sur un appareil seul : Demandeur (personne ne dépose de demande),
  // Super Admin. Retirés des listes de rôles (sauf le rôle actuel de la fiche ouverte).
  function rolesSansServeur(racine) {
    if (!autonome) return;
    for (const sel of racine.querySelectorAll ? racine.querySelectorAll('#f_role') : []) {
      for (const o of sel.options) if (/^(Demandeur|SuperAdmin|Super Admin)$/.test(o.value || o.text) && !o.selected) o.hidden = o.disabled = true;
    }
  }
  new MutationObserver((liste) => { if (autonome) for (const m of liste) for (const n of m.addedNodes) if (n.nodeType === 1) rolesSansServeur(n.parentNode || n); })
    .observe(document.documentElement, { childList: true, subtree: true });

  function messageSynchro(d) {
    if (d.etat && !d.etat.preparation) appliquerLien(!!d.etat.relie);
    if (vueSynchro && d.avancement) { const a = vueSynchro.querySelector('.lkm-avancement'); if (a) a.textContent = d.avancement; }
    if (d.etat) {
      if (vueSynchro && vueSynchro.dataset.vue === 'etat') afficherEtat(vueSynchro, d.etat, d.erreur || null);
      if (!majSignalee) miseAJour(d.etat).then((m) => {
        if (m && !majSignalee && typeof window.toast === 'function') { majSignalee = true; window.toast(`Mise à jour de l'app disponible (${m.versionName}) : menu → Données et serveur central.`, 'info'); }
      });
      // Nouveau conflit trouvé par un passage automatique : on le signale une fois.
      if (d.etat.conflits > dernierConflits && !vueSynchro && typeof window.toast === 'function') {
        window.toast(`${d.etat.conflits} modification(s) en conflit avec le serveur : à régler dans « Données et serveur central ».`, 'warning');
      }
      dernierConflits = d.etat.conflits || 0;
    }
  }
  async function synchroUI(c) {
    vueSynchro = c;
    // Le panneau fermé, plus de mise à jour de l'écran.
    new MutationObserver((_, obs) => { if (!document.body.contains(c)) { if (vueSynchro === c) vueSynchro = null; arreterCamera(); obs.disconnect(); } }).observe(document.body, { childList: true });
    c.innerHTML = '<h3>Serveur central</h3><p class="lkm-petit">Lecture…</p>';
    try { afficherEtat(c, await appel('synchroEtat')); }
    catch (e) { c.innerHTML = `<h3>Serveur central</h3><p class="lkm-erreur">${echapper(e.message)}</p>`; }
  }
  function afficherEtat(c, e, erreurPassage = null) {
    c.dataset.vue = 'etat';
    if (e.preparation) return afficherResume(c, e.preparation);
    appliquerLien(!!e.relie);
    if (!e.relie) {
      c.innerHTML = `<h3>Serveur central</h3>
        ${e.perdu ? `<p class="lkm-erreur">Le lien avec ${echapper(e.url || 'le serveur')} est rompu : ${echapper(e.perdu)}. Reliez de nouveau l'appareil ; la comparaison montrera ce qui n'a pas été envoyé.</p>`
          : '<p class="lkm-petit">Aucun serveur : tout reste sur cet appareil. Si votre établissement a un serveur Larka, reliez-y l\'appareil : vos données se synchroniseront dès que le réseau le permet, et vous continuerez à travailler sans réseau.</p>'}
        <button type="button" class="lkm-bouton lkm-principal" data-s="formulaire">Relier à un serveur Larka…</button>`;
      brancherSynchro(c, { url: e.url || '' });
      return;
    }
    const enAttente = (e.enAttente || 0) + (e.fichiersEnAttente || 0);
    miseAJour(e).then((m) => { const z = c.querySelector('.lkm-zone-maj'); if (z && c.dataset.vue === 'etat') z.innerHTML = blocMiseAJour(m); });
    c.innerHTML = `<h3>Serveur central</h3>
      <div class="lkm-zone-maj"></div>
      <dl class="lkm-liste">
        <dt>Serveur</dt><dd>${echapper(e.url)}${e.organisation && e.organisation !== 'default' ? ' · ' + echapper(e.organisation) : ''}</dd>
        <dt>Compte</dt><dd>${echapper(e.utilisateur || '—')}</dd>
        <dt>Dernière synchronisation</dt><dd>${echapper(quand(e.dernierPassage))}${e.enLigne ? '' : ' · hors ligne'}</dd>
        <dt>En attente d'envoi</dt><dd>${enAttente ? enAttente + ' modification(s)' : 'rien'}</dd>
        <dt>Code de l'appareil</dt><dd>${e.code ? 'défini' : 'aucun'}${e.fournisseur && e.fournisseur !== 'local' ? ` (compte ${echapper(e.fournisseur.charAt(0).toUpperCase() + e.fournisseur.slice(1))})` : ''}</dd>
      </dl>
      ${e.erreur || erreurPassage ? `<p class="lkm-erreur">Dernière tentative : ${echapper(erreurPassage || e.erreur)}</p>` : ''}
      <p class="lkm-avancement lkm-petit">${echapper(e.enCours ? (e.avancement || 'Synchronisation…') : '')}</p>
      <button type="button" class="lkm-bouton lkm-principal" data-s="maintenant" ${e.enCours ? 'disabled' : ''}>Synchroniser maintenant</button>
      ${e.conflits ? `<button type="button" class="lkm-bouton lkm-alerte" data-s="conflits">${e.conflits} conflit(s) à régler…</button>` : ''}
      <button type="button" class="lkm-bouton" data-s="code-appareil">${e.code ? 'Changer le code de l\'appareil…' : 'Choisir un code pour cet appareil…'}</button>
      <button type="button" class="lkm-bouton lkm-discret" data-s="delier">Délier cet appareil du serveur</button>`;
    brancherSynchro(c, {});
  }
  // Relier : QR code (recommandé), code saisi, ou identifiant et mot de passe.
  function afficherFormulaire(c, url) {
    c.dataset.vue = 'formulaire';
    arreterCamera();
    c.innerHTML = `<h3>Relier à un serveur Larka</h3>
      <p class="lkm-petit">Sur le serveur, un gestionnaire ouvre <b>Utilisateurs → Appareils mobiles → Relier un appareil</b> : un QR code s'affiche.</p>
      <button type="button" class="lkm-bouton lkm-principal" data-s="scanner">Scanner le QR code du serveur</button>
      <button type="button" class="lkm-bouton" data-s="saisir-code">Saisir l'adresse et le code</button>
      <button type="button" class="lkm-bouton" data-s="motdepasse">Avec un identifiant et un mot de passe</button>
      <button type="button" class="lkm-bouton lkm-discret" data-s="retour">Annuler</button>`;
    brancherSynchro(c, { url });
  }
  function afficherCode(c, url, code = '') {
    c.dataset.vue = 'code';
    arreterCamera();
    c.innerHTML = `<h3>Relier avec un code</h3>
      <form class="lkm-formulaire">
        <label>Adresse du serveur<input name="url" type="url" inputmode="url" placeholder="http://192.168.1.20:8000" required value="${echapper(url)}"></label>
        <label>Code affiché sur le serveur<input name="code" required autocapitalize="characters" autocomplete="off" placeholder="K7QD-4MZP" maxlength="9" value="${echapper(code)}"></label>
        <label>Nom de cet appareil<input name="nom" maxlength="60" value="${echapper(nomAppareil())}"></label>
        <p class="lkm-avancement lkm-petit"></p>
        <button type="submit" class="lkm-bouton lkm-principal">Continuer</button>
        <button type="button" class="lkm-bouton lkm-discret" data-s="formulaire">Retour</button>
      </form>`;
    const f = c.querySelector('form');
    f.addEventListener('submit', (ev) => { ev.preventDefault(); const d = Object.fromEntries(new FormData(f).entries()); presenterCode(c, d, f.querySelector('[type=submit]')); });
    brancherSynchro(c, { url });
  }
  async function presenterCode(c, d, bouton) {
    if (bouton) bouton.disabled = true;
    try { afficherVerif(c, await appel('synchroAppairer', { url: d.url, code: d.code, nom: d.nom || nomAppareil() })); }
    catch (e) {
      if (bouton) bouton.disabled = false;
      const a = c.querySelector('.lkm-avancement'); if (a) a.innerHTML = `<span class="lkm-erreur">${echapper(e.message)}</span>`;
      else afficherCode(c, d.url, d.code), setTimeout(() => { const x = c.querySelector('.lkm-avancement'); if (x) x.innerHTML = `<span class="lkm-erreur">${echapper(e.message)}</span>`; });
    }
  }
  // Caméra : lecture du QR code (ZXing, déjà livré avec Larka pour le scanner des biens).
  let camera = null;
  function arreterCamera() { if (camera) { try { camera.stop(); } catch (_) { /* déjà arrêtée */ } camera = null; } }
  function chargerZxing() {
    if (window.ZXingBrowser) return Promise.resolve();
    return new Promise((ok, ko) => { const sc = document.createElement('script'); sc.src = 'js/zxing-browser.min.js'; sc.onload = ok; sc.onerror = () => ko(new Error('Lecteur de QR code indisponible.')); document.head.appendChild(sc); });
  }
  async function afficherScanner(c) {
    c.dataset.vue = 'scanner';
    c.innerHTML = `<h3>Scanner le QR code</h3>
      <div class="lkm-camera"><video playsinline muted></video></div>
      <p class="lkm-avancement lkm-petit">Ouverture de la caméra…</p>
      <button type="button" class="lkm-bouton" data-s="saisir-code">Saisir le code à la place</button>
      <button type="button" class="lkm-bouton lkm-discret" data-s="formulaire">Retour</button>`;
    brancherSynchro(c, {});
    const note = (t) => { const a = c.querySelector('.lkm-avancement'); if (a) a.textContent = t; };
    try {
      await chargerZxing();
      const lecteur = new window.ZXingBrowser.BrowserQRCodeReader();
      camera = await lecteur.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, c.querySelector('video'), (res) => {
        if (!res || !camera) return;
        const qr = /^LARKA-SYNC\|([^|]+)\|([A-Za-z0-9-]{8,9})$/.exec(res.getText().trim());
        if (!qr) { note('Ce QR code n\'est pas un code d\'appairage Larka.'); return; }
        arreterCamera();
        note('Code lu : connexion au serveur…');
        presenterCode(c, { url: qr[1], code: qr[2], nom: nomAppareil() }, null);
      });
      note('Visez le QR code affiché sur l\'écran du serveur.');
    } catch (e) {
      note((e && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')) ? 'Accès à la caméra refusé : autorisez-le dans les réglages, ou saisissez le code.' : 'Caméra indisponible : saisissez le code.');
    }
  }
  // Les deux écrans affichent le même code de vérification : chacun confirme de son côté.
  function afficherVerif(c, r) {
    c.dataset.vue = 'verif';
    c.innerHTML = `<h3>Code de vérification</h3>
      <p class="lkm-verif">${echapper(r.verif)}</p>
      <p>Vérifiez que <b>le même code</b> s'affiche sur l'écran du serveur (${echapper(r.url)}).</p>
      <p class="lkm-avancement lkm-petit"></p>
      <button type="button" class="lkm-bouton lkm-principal" data-s="verif-ok">Le code est identique</button>
      <button type="button" class="lkm-bouton lkm-discret" data-s="verif-non">Il est différent : annuler</button>`;
    brancherSynchro(c, { appairage: r });
  }
  async function attendreValidation(c) {
    c.dataset.vue = 'attente';
    c.innerHTML = `<h3>En attente du serveur</h3>
      <p>Code confirmé ici. Le gestionnaire doit maintenant choisir le compte et accepter sur l'écran du serveur.</p>
      <p class="lkm-avancement lkm-petit">En attente…</p>
      <button type="button" class="lkm-bouton lkm-discret" data-s="verif-non">Annuler</button>`;
    brancherSynchro(c, {});
    while (vueSynchro === c && c.dataset.vue === 'attente') {
      let r;
      try { r = await appel('synchroAppairageAttendre'); }
      catch (e) { const a = c.querySelector('.lkm-avancement'); if (a) a.innerHTML = `<span class="lkm-erreur">${echapper(e.message)}</span> — nouvel essai…`; await new Promise((ok) => setTimeout(ok, 4000)); continue; }
      if (r.etat === 'acceptee') return afficherResume(c, r.resume);
      if (r.etat !== 'attente') {
        const motif = { refusee: 'Le serveur a refusé la demande.', retiree: 'L\'invitation a été retirée sur le serveur.', expiree: 'Le code a expiré : demandez-en un nouveau.' }[r.etat] || r.etat;
        c.dataset.vue = 'fin';
        c.innerHTML = `<h3>Appairage interrompu</h3><p class="lkm-erreur">${echapper(r.raison || motif)}</p><button type="button" class="lkm-bouton lkm-principal" data-s="formulaire">Recommencer</button>`;
        brancherSynchro(c, {});
        return;
      }
      await new Promise((ok) => setTimeout(ok, 2000));
    }
  }
  function afficherMotDePasse(c, url) {
    c.dataset.vue = 'motdepasse';
    c.innerHTML = `<h3>Relier avec un identifiant</h3>
      <form class="lkm-formulaire">
        <label>Adresse du serveur<input name="url" type="url" inputmode="url" autocomplete="url" placeholder="https://larka.mon-etablissement.fr" required value="${echapper(url)}"></label>
        <label>Identifiant<input name="login" autocomplete="username" required autocapitalize="off"></label>
        <label>Mot de passe<input name="password" type="password" autocomplete="current-password" required></label>
        <label>Nom de cet appareil<input name="nom" maxlength="60" value="${echapper(nomAppareil())}"></label>
        <p class="lkm-petit">Votre compte sur le serveur décide de ce que l'appareil peut y modifier.</p>
        <p class="lkm-avancement lkm-petit"></p>
        <button type="submit" class="lkm-bouton lkm-principal">Se connecter et comparer</button>
        <button type="button" class="lkm-bouton lkm-discret" data-s="formulaire">Retour</button>
      </form>`;
    const f = c.querySelector('form');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const d = Object.fromEntries(new FormData(f).entries());
      const bouton = f.querySelector('[type=submit]'); bouton.disabled = true;
      try { afficherResume(c, await appel('synchroPreparer', d)); }
      catch (e) { bouton.disabled = false; f.querySelector('.lkm-avancement').innerHTML = `<span class="lkm-erreur">${echapper(e.message)}</span>`; }
    });
    brancherSynchro(c, { url });
  }
  const NOMBRES = (n) => [n.telephone && `${n.telephone} seulement ici${n.depart ? ` (dont ${n.depart} donnée(s) de départ de l'app)` : ''}`, n.serveur && `${n.serveur} seulement sur le serveur`, n.differents && `${n.differents} différente(s)`].filter(Boolean).join(', ');
  function afficherResume(c, r) {
    c.dataset.vue = 'resume';
    const t = r.total || {}, f = r.fichiers || {};
    const ligne = (n, texte) => n ? `<li><b>${n}</b> ${texte}</li>` : '';
    c.innerHTML = `<h3>Comparaison avec ${echapper(r.organisation && r.organisation !== 'default' ? r.organisation : r.serveur)}</h3>
      <p class="lkm-petit">Compte du serveur : ${echapper(r.utilisateur)} (${echapper(r.role || '')}).</p>
      ${r.identiques ? '<p>Les données de cet appareil et celles du serveur sont identiques.</p>' : `
      <p>Ce qui diffère :</p>
      <ul class="lkm-bilan">
        ${ligne(t.telephone - (t.depart || 0), 'fiche(s) seulement sur cet appareil')}
        ${ligne(t.depart, 'donnée(s) de départ de l\'app (listes par défaut…) jamais modifiée(s), absente(s) du serveur : retirée(s) de l\'appareil')}
        ${ligne(t.serveur, 'fiche(s) seulement sur le serveur')}
        ${ligne(t.differents, 'fiche(s) présentes des deux côtés mais différentes')}
        ${ligne(f.telephone, 'fichier(s) seulement ici')}${ligne(f.serveur, 'fichier(s) seulement sur le serveur')}${ligne(f.differents, 'fichier(s) différent(s)')}
      </ul>
      <button type="button" class="lkm-bouton" data-s="sauvegarde">Enregistrer d'abord une sauvegarde de l'appareil</button>
      <button type="button" class="lkm-bouton lkm-principal" data-s="fusion">Voir le détail et fusionner…</button>
      <p class="lkm-petit">Fusionner : ce qui n'est que d'un côté est copié de l'autre ; pour les fiches différentes, vous choisissez (serveur, cet appareil, ou garder les deux).</p>
      <details class="lkm-details"><summary>Autres choix</summary>
        <button type="button" class="lkm-bouton" data-s="mode" data-mode="serveur">Tout prendre du serveur</button>
        <p class="lkm-petit">L'appareil devient la copie du serveur ; ce qui n'existe que sur l'appareil est retiré.</p>
        <button type="button" class="lkm-bouton" data-s="mode" data-mode="telephone">Tout prendre de cet appareil</button>
        <p class="lkm-petit">Le serveur prend les données de l'appareil, pour tous ses utilisateurs ; ce qui n'existe que sur le serveur y est supprimé (sauf les comptes, jamais supprimés).</p>
      </details>`}
      <p class="lkm-avancement lkm-petit"></p>
      ${r.identiques ? '<button type="button" class="lkm-bouton lkm-principal" data-s="mode" data-mode="fusion">Terminer la liaison</button>' : ''}
      <button type="button" class="lkm-bouton lkm-discret" data-s="annuler">Annuler la liaison</button>`;
    brancherSynchro(c, { resume: r });
  }
  // Fusion : tout le détail, table par table et fiche par fiche, avec la décision de chaque fiche.
  function afficherFusion(c, r) {
    c.dataset.vue = 'fusion';
    const tables = Object.entries(r.tables || {});
    const f = r.fichiers || {}, fd = r.fichiersDetail || {};
    const choixTable = (t) => `<select data-choix="t:${echapper(t)}"><option value="fusion">Fusionner</option><option value="serveur">Tout comme le serveur</option><option value="telephone">Tout comme cet appareil</option></select>`;
    const nomFichier = (x) => x === 'data/extensions/etat.json' ? 'Modules : activations et autorisations'
      : x.replace(/^data\/plans\//, 'Plan : ').replace(/^data\/urgences\//, 'Procédure d\'urgence : ').replace(/^data\/thematiques\//, 'Thème : ').replace(/^data\/extensions\//, 'Module : ');
    const liste = (titre, l) => l && l.length ? `<details class="lkm-details"><summary>${echapper(titre)} (${l.length})</summary><ul>${l.map((x) => `<li>${echapper(nomFichier(x))}</li>`).join('')}</ul></details>` : '';
    c.innerHTML = `<h3>Fusionner</h3>
      <p class="lkm-petit">Par défaut : <b>seulement ici</b> → envoyé au serveur (sauf les données de départ de l'app jamais modifiées, retirées) ; <b>seulement sur le serveur</b> → copié ici ; <b>différente</b> → version du serveur, sauf si vous choisissez autre chose.</p>
      <div class="lkm-choix">${tables.map(([t, n]) => `<div class="lkm-table" data-table="${echapper(t)}">
          <div class="lkm-ligne"><span><b>${echapper(t)}</b><br><small>${echapper(NOMBRES(n))}</small></span>${choixTable(t)}</div>
          <button type="button" class="lkm-mini" data-s="fiches" data-table="${echapper(t)}">Voir les fiches</button><div class="lkm-fiches"></div></div>`).join('')}
        ${f.telephone || f.serveur || f.differents ? `<div class="lkm-table"><div class="lkm-ligne"><span><b>Fichiers</b> (plans, photos, thèmes…)<br><small>${echapper(NOMBRES(f))}</small></span>
          <select data-choix="fichiers"><option value="fusion">Fusionner</option><option value="serveur">Comme le serveur</option><option value="telephone">Comme cet appareil</option></select></div>
          ${liste('Seulement ici', fd.telephone)}${liste('Seulement sur le serveur', fd.serveur)}${liste('Différents (version du serveur par défaut)', fd.differents)}</div>` : ''}
      </div>
      <p class="lkm-avancement lkm-petit"></p>
      <button type="button" class="lkm-bouton lkm-principal" data-s="appliquer-choix">Appliquer</button>
      <button type="button" class="lkm-bouton lkm-discret" data-s="resume">Retour</button>`;
    brancherSynchro(c, { resume: r });
    // Les tables où il y a des fiches différentes s'ouvrent d'elles-mêmes (c'est là qu'il faut décider).
    for (const [t, n] of tables) if (n.differents && n.differents <= 40) {
      const b = c.querySelector(`.lkm-table[data-table="${CSS.escape(t)}"] [data-s=fiches]`);
      if (b) afficherFiches(c, t, b.parentElement.querySelector('.lkm-fiches'));
    }
  }
  async function afficherFiches(c, table, zone) {
    if (zone.dataset.charge) { zone.hidden = !zone.hidden; return; }
    zone.textContent = 'Lecture…';
    const liste = await appel('synchroDifferences', { table, debut: 0, nombre: 300 });
    zone.dataset.charge = '1';
    const champs = (l) => (l || []).map((x) => `<small class="lkm-champ">${echapper(x.champ)} : « ${echapper(valeurCourte(x.valeur))} »</small>`).join('');
    const options = (e) => {
      if (e.protege) return `<small class="lkm-protege">${echapper(e.protege)}</small>`;
      const o = e.type === 'telephone' ? (e.depart ? [['', 'Retirer de cet appareil'], ['telephone', 'Envoyer au serveur']] : [['', 'Envoyer au serveur'], ['serveur', 'Retirer de cet appareil']])
        : e.type === 'serveur' ? [['', 'Copier ici'], ['telephone', 'Supprimer du serveur']]
        : [['', 'Version du serveur'], ['telephone', 'Version de cet appareil'], ...(e.deux ? [['deux', 'Garder les deux']] : [])];
      return `<select data-fiche="${echapper(e.table + '\u0000' + e.cle)}">${o.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`;
    };
    const type = { telephone: 'seulement ici', serveur: 'seulement sur le serveur', different: 'différente' };
    zone.innerHTML = liste.map((e) => `<div class="lkm-fiche lkm-${e.type}"><div class="lkm-ligne"><span>${echapper(e.libelle)}${e.libelleServeur && e.libelleServeur !== e.libelle ? ' / serveur : ' + echapper(e.libelleServeur) : ''} <small>(n° ${echapper(e.cle)}, ${e.depart ? 'donnée de départ de l\'app, jamais modifiée' : type[e.type] || e.type})</small></span>${options(e)}</div>
        ${e.type === 'different' ? (e.champs || []).map((ch) => `<small class="lkm-champ"><b>${echapper(ch.champ)}</b> — ici : « ${echapper(valeurCourte(ch.telephone))} » · serveur : « ${echapper(valeurCourte(ch.serveur))} »</small>`).join('')
          + (e.nbChamps > 12 ? `<small class="lkm-champ">… et ${e.nbChamps - 12} autre(s) champ(s)</small>` : '') : champs(e.apercu)}</div>`).join('')
      + (liste.length >= 300 ? '<p class="lkm-petit">Les 300 premières fiches seulement : les autres suivent le choix de la table.</p>' : '');
    // Changer le choix de la table remet les fiches à « défaut ».
  }
  async function afficherConflits(c) {
    c.dataset.vue = 'conflits';
    c.innerHTML = '<h3>Conflits</h3><p class="lkm-petit">Lecture…</p>';
    const liste = await appel('synchroConflits');
    const type = { champs: 'modifiée ici et sur le serveur', modifie_serveur: 'supprimée ici, modifiée sur le serveur', supprime_serveur: 'modifiée ici, supprimée sur le serveur', existe: 'déjà présente sur le serveur', refus: 'refusée par le serveur', doublon: 'doublon probable : créée ici et sur le serveur' };
    const bouton = (x, choix, texte) => `<button type="button" class="lkm-mini" data-s="resoudre" data-choix="${choix}" data-table="${echapper(x.table)}" data-cle="${echapper(x.cle)}">${texte}</button>`;
    c.innerHTML = `<h3>Conflits (${liste.length})</h3>
      <p class="lkm-petit">Une fiche a changé ici et sur le serveur, ou a été créée des deux côtés. Choisissez ; en attendant, elle n'est ni envoyée ni remplacée.</p>
      ${liste.map((x) => `<div class="lkm-fiche"><b>${echapper(x.table)}</b> · ${echapper(x.libelle)}<br><small>${echapper(type[x.type] || x.type)}${x.raison ? ' : ' + echapper(x.raison) : ''}</small>
        ${(x.valeurs || []).map((v) => `<small class="lkm-champ">${echapper(v.champ)} : ici « ${echapper(valeurCourte(v.telephone))} », serveur « ${echapper(valeurCourte(v.serveur))} »</small>`).join('')}
        ${x.type === 'doublon'
          ? `<div class="lkm-paire lkm-colonne">${bouton(x, 'serveur', 'Même fiche : garder celle du serveur')}${bouton(x, 'telephone', 'Même fiche : garder la mienne')}${bouton(x, 'deux', 'Deux fiches différentes : garder les deux')}</div>
             <small class="lkm-champ">« Même fiche » : ce qui est rattaché à la vôtre ici (équipements, interventions…) passe sur celle du serveur.</small>`
          : `<div class="lkm-paire">${x.type === 'refus' ? '' : bouton(x, 'telephone', 'Garder la mienne')}${bouton(x, 'serveur', 'Garder celle du serveur')}</div>`}</div>`).join('')}
      <p class="lkm-avancement lkm-petit"></p>
      <button type="button" class="lkm-bouton lkm-discret" data-s="etat">Retour</button>`;
    brancherSynchro(c, {});
  }
  // Code de déverrouillage : pour le compte relié, sur cet appareil seulement (jamais envoyé au serveur).
  // Indispensable pour un compte Microsoft / Google, dont le mot de passe n'existe pas ici.
  function blocCode(e, apresLiaison) {
    const externe = e.fournisseur && e.fournisseur !== 'local';
    const nomF = externe ? e.fournisseur.charAt(0).toUpperCase() + e.fournisseur.slice(1) : '';
    return `<div class="lkm-code">
        <h3>Code de déverrouillage de cet appareil</h3>
        <p class="lkm-petit">${externe
          ? `Votre compte « ${echapper(e.utilisateur)} » se connecte avec ${echapper(nomF)}, qui n'est pas joignable hors ligne. Choisissez un code : sur cet appareil, vous vous connecterez avec l'identifiant « ${echapper(e.utilisateur)} » et ce code.`
          : `${apresLiaison ? 'Facultatif : ' : ''}un code pour vous connecter sur cet appareil à la place de votre mot de passe (identifiant « ${echapper(e.utilisateur)} » et ce code).`}
          Il ne sert que sur cet appareil, n'est jamais envoyé au serveur, et s'efface si l'appareil est délié.</p>
        <form class="lkm-formulaire lkm-form-code">
          <label>Code (6 caractères au moins)<input name="code" type="password" inputmode="numeric" autocomplete="new-password" required minlength="6" maxlength="64"></label>
          <label>Le même code, pour confirmer<input name="code2" type="password" inputmode="numeric" autocomplete="new-password" required minlength="6" maxlength="64"></label>
          <p class="lkm-petit lkm-retour-code"></p>
          <button type="submit" class="lkm-bouton">Enregistrer le code</button>
        </form>
      </div>`;
  }
  function brancherCode(c, e, apres) {
    const f = c.querySelector('.lkm-form-code');
    if (!f) return;
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const retour = f.querySelector('.lkm-retour-code');
      if (f.code.value !== f.code2.value) { retour.innerHTML = '<span class="lkm-erreur">Les deux codes sont différents.</span>'; return; }
      try {
        await appel('synchroDefinirCode', { code: f.code.value });
        f.outerHTML = `<p>✓ Code enregistré. Sur cet appareil : identifiant « ${echapper(e.utilisateur)} » et ce code.</p>`;
        const suite = c.querySelector('[data-s=recharger]'); if (suite) suite.disabled = false;
        const t = c.querySelector('.lkm-suite'); if (t) t.textContent = `Connectez-vous ensuite avec l'identifiant « ${e.utilisateur} » et votre code.`;
        if (apres) apres();
      } catch (err) { retour.innerHTML = `<span class="lkm-erreur">${echapper(err.message)}</span>`; }
    });
  }
  async function afficherCodeAppareil(c) {
    const e = await appel('synchroEtat');
    c.dataset.vue = 'code-appareil';
    c.innerHTML = blocCode(e, false) + '<button type="button" class="lkm-bouton lkm-discret" data-s="etat">Retour</button>';
    brancherSynchro(c, {});
    brancherCode(c, e);
  }
  function brancherSynchro(c, ctx) {
    if (c._branche) { c._ctx = ctx; return; }
    c._branche = true; c._ctx = ctx;
    c.addEventListener('change', (ev) => {
      // Le choix d'une table s'applique à ses fiches restées à « défaut » : on vide leurs choix explicites.
      const sel = ev.target.closest && ev.target.closest('select[data-choix^="t:"]');
      if (sel) sel.closest('.lkm-table').querySelectorAll('select[data-fiche]').forEach((x) => { x.value = ''; });
    });
    c.addEventListener('click', async (ev) => {
      const b = ev.target.closest && ev.target.closest('[data-s]');
      if (!b || !c.contains(b)) return;
      ev.stopPropagation();
      const s = b.dataset.s, x = c._ctx || {};
      const note = (t, erreur) => { const a = c.querySelector('.lkm-avancement'); if (a) a.innerHTML = erreur ? `<span class="lkm-erreur">${echapper(t)}</span>` : echapper(t); };
      try {
        if (s === 'formulaire') return afficherFormulaire(c, x.url || '');
        if (s === 'scanner') return afficherScanner(c);
        if (s === 'saisir-code') return afficherCode(c, x.url || '');
        if (s === 'motdepasse') return afficherMotDePasse(c, x.url || '');
        if (s === 'verif-ok') { b.disabled = true; await appel('synchroAppairageConfirmer'); return attendreValidation(c); }
        if (s === 'verif-non') { c.dataset.vue = 'annule'; await appel('synchroAppairageAnnuler'); return afficherFormulaire(c, ''); }
        if (s === 'retour' || s === 'etat') { arreterCamera(); return afficherEtat(c, await appel('synchroEtat')); }
        if (s === 'maintenant') {
          b.disabled = true; note('Synchronisation…');
          const bilan = await appel('synchroMaintenant');
          afficherEtat(c, await appel('synchroEtat'));
          if (bilan) note(`Terminé : ${bilan.envoyees} envoyée(s), ${bilan.recues} reçue(s)${bilan.fichiers ? ', ' + bilan.fichiers + ' fichier(s)' : ''}${bilan.conflits ? ', ' + bilan.conflits + ' conflit(s)' : ''}.`);
          return;
        }
        if (s === 'conflits') return afficherConflits(c);
        if (s === 'code-appareil') return afficherCodeAppareil(c);
        if (s === 'maj') { note('Ouverture du téléchargement…'); await installerMiseAJour(b.dataset.url); return; }
        if (s === 'resoudre') {
          b.disabled = true;
          await appel('synchroResoudre', { table: b.dataset.table, cle: b.dataset.cle, choix: b.dataset.choix });
          return afficherConflits(c);
        }
        if (s === 'delier') {
          if (!window.confirm('Délier cet appareil du serveur ? Ses données restent ici, mais ne seront plus synchronisées ; les modifications pas encore envoyées ne partiront pas.')) return;
          await appel('synchroDelier');
          return afficherEtat(c, await appel('synchroEtat'));
        }
        if (s === 'annuler') { await appel('synchroAnnuler'); return afficherEtat(c, await appel('synchroEtat')); }
        if (s === 'sauvegarde') { note('Préparation de la sauvegarde…'); await exporter(); note('Sauvegarde prête.'); return; }
        if (s === 'resume') return afficherResume(c, x.resume);
        if (s === 'fusion') return afficherFusion(c, x.resume);
        if (s === 'fiches') return afficherFiches(c, b.dataset.table, b.parentElement.querySelector('.lkm-fiches'));
        if (s === 'mode' || s === 'appliquer-choix') {
          const mode = s === 'mode' ? b.dataset.mode : 'choix';
          let choix = {};
          if (mode === 'choix') {
            choix = { parTable: {}, fiches: {} };
            c.querySelectorAll('select[data-choix]').forEach((el) => { const k = el.dataset.choix; if (k === 'fichiers') choix.fichiers = el.value; else choix.parTable[k.slice(2)] = el.value; });
            c.querySelectorAll('select[data-fiche]').forEach((el) => { if (el.value) choix.fiches[el.dataset.fiche] = el.value; });
          }
          const versServeur = mode === 'telephone' || (mode === 'choix' && (Object.values(choix.parTable).includes('telephone') || Object.values(choix.fiches).includes('telephone') || choix.fichiers === 'telephone'));
          if (versServeur && !window.confirm('Des données du serveur vont être remplacées ou supprimées par celles de cet appareil, pour tous ses utilisateurs. Continuer ?')) return;
          c.querySelectorAll('button, select').forEach((el) => { el.disabled = true; });
          note('Application…');
          const r = await appel('synchroAppliquer', { mode, choix });
          const e = await appel('synchroEtat');
          const externe = e.fournisseur && e.fournisseur !== 'local';
          c.dataset.vue = 'fin';
          c.innerHTML = `<h3>Appareil relié</h3>
            <p>${r.envoyees} fiche(s) envoyée(s) au serveur, ${r.recues} mise(s) à jour ici${r.gardees ? `, ${r.gardees} gardée(s) des deux côtés (nouveau numéro pour celle de l'appareil)` : ''}.</p>
            ${r.refus && r.refus.length ? `<details class="lkm-details" open><summary>${r.refus.length} refusée(s) par le serveur</summary><ul>${r.refus.slice(0, 50).map((z) => `<li>${echapper(z.table)} n° ${echapper(z.cle)} : ${echapper(z.raison || '')}</li>`).join('')}</ul></details>` : ''}
            <p>Désormais, l'appareil se synchronise tout seul dès que le réseau le permet.</p>
            ${blocCode(e, true)}
            <p class="lkm-petit lkm-suite">${externe ? 'Choisissez d\'abord votre code : sans lui, vous ne pourriez pas vous connecter sur cet appareil.' : `Connectez-vous ensuite avec votre compte du serveur (« ${echapper(e.utilisateur)} »).`}</p>
            <button type="button" class="lkm-bouton lkm-principal" data-s="recharger" ${externe ? 'disabled' : ''}>Continuer</button>`;
          brancherCode(c, e);
          return;
        }
        if (s === 'recharger') {
          // Les comptes viennent maintenant du serveur : la session locale est fermée.
          try { await requete('POST', '/api/index.php?action=logout', { 'content-type': 'application/json' }, null); } catch (_) { /* déjà fermée */ }
          try { sessionStorage.removeItem('gmao_current_page'); } catch (_) { /* rien */ }
          location.href = location.pathname + '?t=' + Date.now();
        }
      } catch (e) {
        c.querySelectorAll('button, select').forEach((el) => { el.disabled = false; });
        note(e.message || 'Opération impossible.', true);
      }
    });
  }
  // Entrée « Données et serveur central » dans les menus de l'app (barre latérale, menu mobile).
  function entreeMenu() {
    const sombre = document.getElementById('btnDarkMode');
    if (sombre && !document.getElementById('lkm-menu')) {
      const d = document.createElement('div');
      d.className = 'nav-item'; d.id = 'lkm-menu'; d.title = 'Sauvegarde, restauration, synchronisation avec un serveur Larka';
      d.innerHTML = '<span class="icon"><i class="lk lk-refresh-cw" aria-hidden="true"></i></span><span class="nav-label">Données et serveur central</span>';
      d.addEventListener('click', panneau);
      sombre.parentElement.insertBefore(d, sombre);
    }
    const menu = document.getElementById('mobileMenuOverlay');
    if (menu && !menu.querySelector('.lkm-menu-mobile')) {
      const ref = [...menu.querySelectorAll('.mobile-menu-item')].find((el) => /toggleDarkMode/.test((el.getAttribute('data-lk-click') || '') + (el.getAttribute('onclick') || '')));
      if (ref) {
        const d = document.createElement('div');
        d.className = 'mobile-menu-item lkm-menu-mobile';
        d.innerHTML = '<span class="icon"><i class="lk lk-refresh-cw" aria-hidden="true"></i></span>Données et serveur central';
        d.addEventListener('click', () => { if (typeof window.closeMobileMenu === 'function') window.closeMobileMenu(); panneau(); });
        ref.parentElement.insertBefore(d, ref);
      }
    }
  }
  // ── Ce que le Super Admin règle sur le serveur, le gestionnaire le règle ici ─
  // Sur un appareil seul, personne n'est Super Admin. De ses écrans, deux servent :
  // la personnalisation de l'écran de connexion (logo, couleurs) et le journal
  // d'activité. Ils rejoignent la section Administration des gestionnaires.
  // (Multi-établissements, registre des comptes, supervision du serveur, réglages
  // du serveur, API d'organisation : sans objet sans serveur — non proposés.)
  // Sidebar : « Extensions » y est déjà ; menu mobile : il manquait.
  // Les entrées ajoutées ne portent PAS data-page : l'interface lit la barre pour composer le
  // menu mobile et le panneau Interface (_navItemsDeLaBarre) — elles y apparaissaient en double.
  const ENTREES_ADMIN = [{ page: 'superadmin_branding', icone: 'palette', libelle: 'Personnalisation' }];
  const ENTREES_ADMIN_MOBILE = [{ page: 'extensions', icone: 'puzzle', libelle: 'Extensions' }, ...ENTREES_ADMIN];
  const gestionnaire = () => { const a = appli(); const r = a && a.currentUser && a.currentUser.Role; return r === 'Admin' || r === 'Gestionnaire'; };
  const aller = (page) => { if (typeof window.navigate === 'function') window.navigate(page); };
  const icone = (n) => `<span class="icon"><i class="lk lk-${n}" aria-hidden="true"></i></span>`;
  function entreesAdmin() {
    if (!gestionnaire()) return;
    const nav = document.getElementById('sidebarNav');
    const ext = nav && nav.querySelector('.nav-item[data-page="extensions"]');
    if (ext && !nav.querySelector('.lkm-admin')) {
      let apres = ext;
      for (const e of ENTREES_ADMIN) {
        const d = document.createElement('div');
        d.className = 'nav-item lkm-admin'; d.dataset.lkmPage = e.page;
        d.innerHTML = `${icone(e.icone)}<span class="nav-label">${e.libelle}</span>`;
        d.addEventListener('click', () => aller(e.page));
        apres.after(d); apres = d;
      }
    }
    const a = appli();
    if (nav) for (const d of nav.querySelectorAll('.lkm-admin')) d.classList.toggle('active', !!a && a.currentPage === d.dataset.lkmPage);
    const menu = document.getElementById('mobileMenuOverlay');
    const cfg = menu && [...menu.querySelectorAll('.mobile-menu-item')].find((el) => /mobileMenuNavigate\(["']configuration["']\)/.test(el.getAttribute('data-lk-click') || ''));
    if (cfg && !menu.querySelector('.lkm-admin-mobile')) {
      let apres = cfg;
      for (const e of ENTREES_ADMIN_MOBILE) {
        if ([...menu.querySelectorAll('.mobile-menu-item')].some((el) => (el.getAttribute('data-lk-click') || '').includes(`("${e.page}")`))) continue;
        const d = document.createElement('div');
        d.className = 'mobile-menu-item lkm-admin-mobile' + (a && a.currentPage === e.page ? ' active' : '');
        d.innerHTML = `${icone(e.icone)}${e.libelle}`;
        d.addEventListener('click', () => { if (typeof window.closeMobileMenu === 'function') window.closeMobileMenu(); aller(e.page); });
        apres.after(d); apres = d;
      }
    }
  }

  // ── Personnalisation : deux onglets ─────────────────────────────────────────
  // « Écran de connexion » (titre, logo, couleurs : l'écran du Super Admin) et « Interface »
  // (navigation, taille, icônes, entrées du menu : le panneau Interface de Larka, posé dans la
  // page au lieu de flotter). L'onglet choisi reste celui de la prochaine visite.
  let ongletPerso = 'connexion';
  function ongletsPerso() {
    const a = appli(), main = document.getElementById('mainContent');
    if (!a || a.currentPage !== 'superadmin_branding' || !main) return;
    if (!main.querySelector('#lkm-onglets-perso')) {
      // Le formulaire de connexion vient d'être dessiné (ou rien encore) : barre d'onglets en tête.
      const barre = document.createElement('div');
      barre.id = 'lkm-onglets-perso'; barre.className = 'lkm-onglets'; barre.setAttribute('role', 'tablist');
      barre.innerHTML = `<button type="button" role="tab" data-o="connexion">${icone('door-open')}Écran de connexion</button>`
        + `<button type="button" role="tab" data-o="interface">${icone('smartphone')}Interface</button>`;
      barre.addEventListener('click', (e) => {
        const b = e.target.closest('[data-o]'); if (!b) return;
        ongletPerso = b.dataset.o;
        if (ongletPerso === 'connexion') { document.getElementById('uiPrefsPanel')?.remove(); if (typeof window.renderSuperAdminBranding === 'function') window.renderSuperAdminBranding(); }
        else afficherInterface();
      });
      main.prepend(barre);
      if (ongletPerso === 'interface') afficherInterface();
    }
    for (const b of main.querySelectorAll('#lkm-onglets-perso [data-o]')) b.setAttribute('aria-selected', String(b.dataset.o === ongletPerso));
  }
  function afficherInterface() {
    const main = document.getElementById('mainContent'), barre = document.getElementById('lkm-onglets-perso');
    if (!main || !barre) return;
    for (const n of [...main.children]) if (n !== barre) n.remove();
    if (typeof window.clearPageActionBar === 'function') { try { window.clearPageActionBar(); } catch (_) { /* barre absente */ } }
    const pt = document.getElementById('pageTitle'); if (pt) pt.textContent = 'Personnalisation';
    const hote = document.createElement('div'); hote.id = 'lkm-hote-interface';
    main.appendChild(hote);
    document.getElementById('uiPrefsPanel')?.remove();
    if (typeof window.openUiPrefsPanel === 'function') window.openUiPrefsPanel();
    placerPanneauInterface();
    for (const b of barre.querySelectorAll('[data-o]')) b.setAttribute('aria-selected', String(b.dataset.o === 'interface'));
  }
  /** Le panneau Interface se dessine flottant (et se redessine après « Réinitialiser ») : on le pose dans la page. */
  function placerPanneauInterface() {
    const hote = document.getElementById('lkm-hote-interface'), p = document.getElementById('uiPrefsPanel');
    if (!hote || !p || p.parentElement === hote) return;
    p.classList.add('lkm-panneau-integre');
    hote.appendChild(p);
  }

  // ── Listes en cartes sur téléphone ────────────────────────────────────────
  // Les écrans de Larka présentent leurs listes en tableaux larges. Sur un écran étroit,
  // mobile.css dessine chaque ligne en carte : il lui faut, sur chaque cellule, le nom de sa
  // colonne (data-lkm-label) et le rôle des cellules particulières (case de sélection,
  // titre, boutons). Posés ici, à chaque fois qu'un tableau est (re)dessiné.
  const texteEntete = (th) => (th.textContent || '').replace(/\s+/g, ' ').replace(/[▲▼↑↓⇅]/g, '').trim();
  function texteHorsBoutons(el) {
    let t = '';
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!n.parentElement.closest('button, a.btn, .btn, select, option')) t += n.nodeValue;
    return t.replace(/\s/g, '');
  }
  function etiqueterTableau(t) {
    const ths = [...t.querySelectorAll(':scope > thead > tr:last-child > th')];
    if (ths.length < 3) return;
    t.classList.add('lkm-cartes');
    const noms = []; for (const th of ths) { const n = Number(th.getAttribute('colspan') || 1); noms.push(texteEntete(th)); for (let k = 1; k < n; k++) noms.push(''); }
    for (const tr of t.querySelectorAll(':scope > tbody > tr')) {
      if (tr.dataset.lkmFait === '1' && tr.children.length === Number(tr.dataset.lkmN)) continue;
      let col = 0, titre = false;
      for (const td of tr.children) {
        const span = Number(td.getAttribute('colspan') || 1);
        td.classList.remove('lkm-sel', 'lkm-titre', 'lkm-actions', 'lkm-large', 'lkm-vide');
        if (span > 1) td.classList.add('lkm-large');
        const seule = td.children.length === 1 ? td.children[0] : null;
        const caseSel = seule && seule.tagName === 'INPUT' && seule.type === 'checkbox' && !(td.textContent || '').trim();
        // Cellule de boutons : tout son texte est dans des boutons (« Modifier », « Supprimer »…).
        const boutons = !caseSel && td.querySelector('button, a.btn, .actions-col') && !texteHorsBoutons(td);
        if (caseSel) td.classList.add('lkm-sel');
        else if (boutons || td.querySelector(':scope > .actions-col')) td.classList.add('lkm-actions');
        else if (!titre && span === 1 && (td.textContent || '').trim()) { td.classList.add('lkm-titre'); titre = true; }
        const nom = noms[col] || '';
        const simple = !caseSel && !td.classList.contains('lkm-titre') && !td.classList.contains('lkm-actions') && span === 1;
        if (nom && simple) td.dataset.lkmLabel = nom; else delete td.dataset.lkmLabel;
        // Valeur absente (« — ») : rien à lire, la case disparaît de la carte.
        if (simple && /^[—–-]?$/.test((td.textContent || '').trim()) && !td.querySelector('input, select, button, img')) td.classList.add('lkm-vide');
        col += span;
      }
      tr.dataset.lkmFait = '1'; tr.dataset.lkmN = String(tr.children.length);
    }
  }
  let etiquetage = 0;
  function etiqueterListes() {
    if (etiquetage) return;
    etiquetage = requestAnimationFrame(() => {
      etiquetage = 0;
      const main = document.getElementById('mainContent');
      if (!main) return;
      for (const t of main.querySelectorAll('table')) if (t.tHead) etiqueterTableau(t);
      // Le bouton de création d'une liste (« + Nouveau… ») devient un bouton flottant au-dessus
      // de la barre du bas : une ligne de boutons en moins, et toujours sous le pouce.
      for (const b of main.querySelectorAll('.search-bar .btn-primary')) b.classList.remove('lkm-fab');
      const fab = [...main.querySelectorAll('.search-bar .btn-primary')].find((b) => /^\s*(\+|＋)/.test(b.textContent || ''));
      if (fab) fab.classList.add('lkm-fab');
      // Tableau de bord : tuiles chiffrées deux par deux ; celle qui a un détail (interventions)
      // prend la ligne entière, et une tuile restée seule en bas aussi.
      const grille = main.querySelector('.stats-grid');
      if (grille) {
        const tuiles = [...grille.querySelectorAll('.stat-card')].filter((t) => t.offsetParent !== null);
        let n = 0;
        for (const t of tuiles) {
          const large = !!t.querySelector('.stat-detail');
          t.classList.toggle('lkm-tuile-large', large);
          if (!large) n++;
        }
        const seules = tuiles.filter((t) => !t.classList.contains('lkm-tuile-large'));
        if (n % 2 === 1 && seules.length) seules[seules.length - 1].classList.add('lkm-tuile-large');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    const main = document.getElementById('mainContent');
    if (main) new MutationObserver(() => { ongletsPerso(); entreesAdmin(); }).observe(main, { childList: true });
    if (main) new MutationObserver(etiqueterListes).observe(main, { childList: true, subtree: true });
    new MutationObserver(() => { if (ongletPerso === 'interface') placerPanneauInterface(); }).observe(document.body, { childList: true });
  });

  document.addEventListener('DOMContentLoaded', () => {
    entreeMenu();
    entreesAdmin();
    const nav = document.getElementById('sidebarNav');
    if (nav) new MutationObserver(entreesAdmin).observe(nav, { childList: true });
    const menu = document.getElementById('mobileMenuOverlay');
    if (menu) new MutationObserver(() => { entreeMenu(); entreesAdmin(); }).observe(menu, { childList: true });
  });
  // Réseau retrouvé, app revenue au premier plan : on tente un passage tout de suite.
  const relancer = () => { pret.then(() => appel('synchroMaintenant')).catch(() => {}); };
  window.addEventListener('online', relancer);

  function lienConnexion() {
    const carte = document.querySelector('#loginScreen .login-card');
    if (!carte || document.getElementById('lkm-lien')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'lkm-lien'; b.className = 'lkm-lien';
    b.textContent = 'Données de cet appareil (sauvegarde, serveur central)';
    b.addEventListener('click', panneau);
    carte.appendChild(b);
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', lienConnexion) : lienConnexion();

  // Pas de service worker dans l'app : rien à mettre en cache, pas de push web.
  if (navigator.serviceWorker) {
    try { navigator.serviceWorker.register = () => Promise.reject(new Error('Service worker inutilisé dans l\'app.')); } catch (_) { /* propriété figée */ }
  }

  // Bouton « retour » d'Android : ferme ce qui est ouvert, sinon revient en
  // arrière, sinon met l'app en arrière-plan (jamais de fermeture brutale).
  function retour() {
    const panneauOuvert = document.getElementById('lkm-panneau');
    if (panneauOuvert) return panneauOuvert.remove();
    const modale = document.getElementById('modalOverlay');
    if (modale && modale.classList.contains('open') && typeof window.closeModal === 'function') return window.closeModal();
    // « App » est une constante globale de Larka (pas une propriété de window).
    /* global App */
    const page = (typeof App !== 'undefined' && App && App.currentUser) ? App.currentPage : null;
    if (page && page !== 'dashboard' && typeof window.navigate === 'function') return window.navigate('dashboard');
    const app = greffon('App'); if (app && app.minimizeApp) app.minimizeApp();
  }
  document.addEventListener('DOMContentLoaded', () => {
    const app = greffon('App');
    if (estNatif() && app && app.addListener) {
      app.addListener('backButton', retour);
      // Retour au premier plan après une longue pause : rien à recharger, le moteur est resté en mémoire.
      app.addListener('pause', vider);
      app.addListener('resume', relancer);
    }
  });

  // Larka Connect : plus de collecte depuis l'app (écrans masqués, supervision tenue par le serveur).

  window.LarkaMobile = { pret, estNatif, exporter, importer, panneau, vider: () => appel('vider'), requete, diagnostic: async () => ({ ...(await appel('diagnostic')), manques: [...manques].sort() }) };
  document.documentElement.classList.add('larka-mobile');
})();

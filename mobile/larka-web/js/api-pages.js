/*
 * SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
 * SPDX-License-Identifier: LicenseRef-Larka-Proprietary
 *
 * This file is part of Larka, proprietary software by Mickaël Larcin.
 * All rights reserved. Use is subject to the license terms; copying,
 * distribution, modification or reverse-engineering without the author's
 * prior written permission is prohibited. See the LICENSE file for details.
 */

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Larka — Pages d'API (menu « API »)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Une page par API ajoutée dans Configuration → API, pour les seuls comptes
 * autorisés par le Super Admin (le serveur renvoie une liste vide aux autres,
 * et refuse l'exécution). La page est décrite en JSON (format « api-page/1 »,
 * api/ApiPage.php) : variables saisies, requêtes, blocs. Larka dessine ; toute
 * donnée venue de l'API est posée en texte (textContent), jamais en HTML.
 *
 * Même mécanique de menu que les modules d'extension (js/extensions.js) : routes
 * enregistrées dans PAGES, entrées replacées après chaque reconstruction du menu.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

const LarkaApiPages = (function () {
  let _pages = [];
  const _saisies = {};   // valeurs saisies, par page (gardées pendant la session)

  async function appel(action, corps) {
    const opts = { credentials: 'include' };
    if (corps) { opts.method = 'POST'; opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(corps); }
    const i = action.indexOf('&');
    const r = await fetch('api/index.php?action=' + encodeURIComponent(i < 0 ? action : action.slice(0, i)) + (i < 0 ? '' : action.slice(i)), opts);
    const j = await r.json().catch(() => ({ success: false, error: 'Réponse illisible du serveur.' }));
    if (!j.success) throw new Error(j.error || 'Erreur');
    return j.data;
  }

  const cleRoute = id => 'api_' + String(id).replace(/[^a-z0-9]/gi, '');
  const ic = n => (typeof lk === 'function' ? lk(n) : '');
  const el = (tag, props, enfants) => {
    const e = document.createElement(tag);
    if (props) Object.entries(props).forEach(([k, v]) => {
      if (k === 'style') e.style.cssText = v; else if (k === 'texte') e.textContent = v; else if (k === 'html') e.innerHTML = v; else e.setAttribute(k, v);
    });
    (enfants || []).forEach(c => c && e.appendChild(c));
    return e;
  };

  async function initialiser() {
    try { _pages = (await appel('org_api_pages')).pages || []; } catch (_) { _pages = []; }
    enregistrer();
    injecterMenu();
  }

  async function recharger() { await initialiser(); }

  function enregistrer() {
    if (typeof PAGES === 'undefined') return;
    Object.keys(PAGES).forEach(k => { if (PAGES[k] && PAGES[k].apiPage) delete PAGES[k]; });
    _pages.forEach(pg => {
      const cle = cleRoute(pg.id);
      const fn = '__apiPageRender_' + cle;
      PAGES[cle] = { title: pg.titre, renderFn: fn, icone: pg.icone, apiPage: pg.id };
      window[fn] = () => rendre(pg.id);
    });
  }

  function injecterMenu() {
    const nav = document.getElementById('sidebarNav');
    if (!nav) return;
    document.querySelectorAll('[data-api-nav]').forEach(e => e.remove());
    if (!_pages.length) return;
    const titre = el('div', { class: 'nav-section-title', 'data-api-nav': '1', 'data-section': 'API', style: 'margin-top:8px', texte: 'API' });
    nav.appendChild(titre);
    _pages.forEach(pg => {
      const cle = cleRoute(pg.id);
      const item = el('div', { class: 'nav-item', 'data-page': cle, 'data-api-nav': '1', title: pg.titre + (pg.demo ? ' (démo)' : '') });
      item.appendChild(el('span', { class: 'icon', html: ic(pg.icone || 'plug') }));
      item.appendChild(el('span', { class: 'nav-label', texte: pg.titre }));
      item.addEventListener('click', () => navigate(cle));
      if (typeof App !== 'undefined' && App.currentPage === cle) item.classList.add('active');
      nav.appendChild(item);
    });
  }

  function ouvrir(id) {
    const cle = cleRoute(id);
    if (!PAGES[cle]) { initialiser().then(() => { if (PAGES[cle]) navigate(cle); }); return; }
    navigate(cle);
  }

  // ── Rendu ───────────────────────────────────────────────────────────────────
  /** Valeur au bout d'un chemin pointé (« data.items.0.nom ») ; '' = la valeur elle-même. */
  function lire(obj, chemin) {
    if (!chemin) return obj;
    let o = obj;
    for (const p of String(chemin).split('.')) {
      if (o === null || o === undefined) return undefined;
      const k = p.replace(/^\[(\d+)\]$/, '$1');
      o = Array.isArray(o) && /^\d+$/.test(k) ? o[Number(k)] : (typeof o === 'object' ? o[k] : undefined);
    }
    return o;
  }

  /** Instant d'une valeur : date ISO, secondes ou ms Unix, ou « AAAAMMJJTHHMMSS » (Navitia, heure locale). */
  function enDate(v) {
    const n = typeof v === 'string' && /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(v);
    if (n) return new Date(+n[1], +n[2] - 1, +n[3], +n[4], +n[5], +n[6]);
    const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v);
    return isNaN(d) ? null : d;
  }

  function formater(v, format, unite) {
    if (v === undefined || v === null || v === '') return '—';
    let t;
    if (format === 'heure') {
      const d = enDate(v);
      return d ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : String(v);
    }
    if (format === 'duree') {
      const sec = Number(v);
      if (!isFinite(sec)) return String(v);
      const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
      return (h ? h + ' h ' + String(m).padStart(2, '0') : m + ' min') + (unite ? ' ' + unite : '');
    }
    if (format === 'delai') {
      const d = enDate(v);
      if (!d) return String(v);
      const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      const min = Math.round((d.getTime() - Date.now()) / 60000);
      return min <= 0 ? 'À quai / imminent' : (min < 60 ? min + ' min' : hm);
    }
    if (format === 'nombre' && !isNaN(Number(v))) t = Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 6 });
    else if (format === 'date') {
      // « AAAA-MM-JJ » seul : une date, sans heure ni décalage de fuseau.
      const jour = typeof v === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      if (jour) t = new Date(+jour[1], +jour[2] - 1, +jour[3]).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      else { const d = enDate(v); t = d ? d.toLocaleString('fr-FR') : String(v); }
    }
    else if (format === 'oui_non') t = (v === true || v === 1 || v === '1' || v === 'true') ? 'Oui' : 'Non';
    else if (typeof v === 'object') t = JSON.stringify(v);
    // Balises HTML envoyées par certains services (messages d'info trafic…) : retirées, le texte reste du texte.
    else t = String(v).replace(/<\/?[a-zA-Z][^<>]{0,200}>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s{2,}/g, ' ').trim();
    return unite ? t + ' ' + unite : t;
  }

  async function rendre(id) {
    const hote = document.getElementById('mainContent');
    if (!hote) return;
    hote.innerHTML = '';
    const cadre = el('div', { style: 'padding:20px 24px;max-width:1200px' });
    hote.appendChild(cadre);
    cadre.appendChild(el('div', { style: 'color:var(--gray-text)', texte: 'Chargement…' }));
    let def;
    try { def = await appel('org_api_page&id=' + encodeURIComponent(id)); }
    catch (e) { cadre.innerHTML = ''; cadre.appendChild(el('div', { style: 'color:var(--red)', texte: e.message })); return; }
    const page = def.page;
    cadre.innerHTML = '';

    // En-tête (dans une carte : lisible en thème clair comme sombre)
    const entete = carte('');
    entete.style.marginBottom = '14px';
    const tete = el('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' });
    tete.appendChild(el('span', { html: ic(page.icone || 'plug') }));
    tete.appendChild(el('h2', { style: 'margin:0;font-size:20px;color:var(--navy)', texte: page.titre }));
    tete.appendChild(el('span', { class: 'badge ' + (def.demo ? 'badge-orange' : 'badge-green'), texte: def.demo ? 'Démo' : 'Réel' }));
    tete.appendChild(el('span', { style: 'font-size:12px;color:var(--gray-text)', texte: def.nom + ' — ' + def.base_hote }));
    entete.appendChild(tete);
    if (page.description) entete.appendChild(el('p', { style: 'font-size:13px;color:var(--text-mid);white-space:pre-wrap;margin:8px 0 0', texte: page.description }));
    cadre.appendChild(entete);

    rendreCorps(cadre, page, id, variables => appel('org_api_page_executer', { id, variables }));
  }

  /**
   * Saisies, bouton Actualiser et blocs d'une page (api-page/1) — commun aux pages d'API
   * de Configuration → API et aux pages « api » des modules déclaratifs.
   * executer(variables) → { requetes, erreurs } ; cleSaisies garde les valeurs saisies.
   */
  function rendreCorps(cadre, page, cleSaisies, executer) {
    const id = cleSaisies;
    cadre.setAttribute('data-export-propre', '1');   // pas de bouton « Exporter » global : chaque graphique a « Voir les données »
    // Variables
    // Valeurs choisies gardées d'une visite à l'autre (dans ce navigateur), sinon le temps de la session.
    const cleLocale = 'larka.api.saisies.' + id;
    if (!_saisies[id]) { try { _saisies[id] = JSON.parse(localStorage.getItem(cleLocale) || '{}') || {}; } catch (_) { _saisies[id] = {}; } }
    const saisies = _saisies[id];
    const form = el('form', { style: 'display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin-bottom:16px;padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--card-bg)' });
    (page.variables || []).forEach(v => {
      if (v.masquee) {
        // Choisie ailleurs (clic sur la carte) : champ caché.
        const h = el('input', { type: 'hidden', name: v.cle });
        h.value = saisies[v.cle] !== undefined ? saisies[v.cle] : (v.defaut ?? '');
        form.appendChild(h);
        return;
      }
      const lab = el('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:12.5px;font-weight:600;color:var(--text)', texte: v.libelle + (v.obligatoire ? ' *' : '') });
      let champ;
      if (v.type === 'choix') {
        champ = el('select', { class: 'form-control', name: v.cle });
        if (!v.obligatoire) champ.appendChild(el('option', { value: '', texte: '—' }));
        (v.valeurs || []).forEach(x => champ.appendChild(el('option', { value: x, texte: x })));
      } else {
        champ = el('input', { class: 'form-control', name: v.cle, type: v.type === 'nombre' ? 'number' : (v.type === 'date' ? 'date' : 'text'), step: 'any' });
      }
      const garde = saisies[v.cle];
      champ.value = garde !== undefined && (v.type !== 'choix' || (v.valeurs || []).includes(garde) || (!v.obligatoire && garde === '')) ? garde : (v.defaut ?? '');
      if (v.exemple) champ.setAttribute('placeholder', v.exemple);
      champ.style.minWidth = '160px';
      lab.appendChild(champ);
      form.appendChild(lab);
    });
    const bouton = el('button', { type: 'submit', class: 'btn btn-primary btn-sm', html: ic('refresh-cw') + ' Actualiser' });
    form.appendChild(bouton);
    cadre.appendChild(form);
    const zone = el('div', { style: 'display:grid;gap:14px' });
    cadre.appendChild(zone);

    let derniereRecherche = null;
    let choixCarte = false;   // relance venue d'un clic sur la carte : les choix masqués sont gardés
    const lancer = async () => {
      (page.variables || []).forEach(v => { saisies[v.cle] = form.elements[v.cle].value; });
      // Nouvelle recherche (un champ visible a changé) : les choix faits sur la carte repartent de la nouvelle réponse.
      const recherche = JSON.stringify((page.variables || []).filter(v => !v.masquee).map(v => saisies[v.cle]));
      if (derniereRecherche !== null && recherche !== derniereRecherche && !choixCarte) {
        // Seuls les choix qui dépendent d'un champ modifié repartent de zéro (ex. changer l'arrivée garde le départ choisi).
        const avant = JSON.parse(derniereRecherche);
        const visibles = (page.variables || []).filter(v => !v.masquee);
        const changes = new Set(visibles.filter((v, i) => String(avant[i] ?? '') !== String(saisies[v.cle] ?? '')).map(v => v.cle));
        (page.variables || []).filter(v => v.masquee && v.defaut_depuis).forEach(v => {
          const rq = (page.requetes || []).find(r => r.cle === v.defaut_depuis.split('.')[0]);
          const texte = rq ? JSON.stringify([rq.chemin, rq.parametres || {}, rq.corps || null]) : '';
          const cites = new Set([...texte.matchAll(/\{\{\s*([a-z][a-z0-9_]*)/g)].map(m => m[1]));
          if (!rq || [...cites].some(c => changes.has(c))) { saisies[v.cle] = ''; form.elements[v.cle].value = ''; }
        });
      }
      derniereRecherche = recherche;
      choixCarte = false;
      try { localStorage.setItem(cleLocale, JSON.stringify(saisies)); } catch (_) { /* stockage indisponible */ }
      bouton.disabled = true;
      zone.innerHTML = '';
      zone.appendChild(el('div', { style: 'color:var(--gray-text);font-size:13px', texte: 'Appel de l\'API…' }));
      let res;
      try { res = await executer(saisies); }
      catch (e) { zone.innerHTML = ''; zone.appendChild(el('div', { style: 'color:var(--red)', texte: e.message })); bouton.disabled = false; return; }
      bouton.disabled = false;
      zone.innerHTML = '';
      if (res.erreurs && res.erreurs.length) { zone.appendChild(el('div', { style: 'color:var(--red);font-size:13px', texte: res.erreurs.join(' · ') })); return; }
      // Variables reprises d'une réponse (ex. premier arrêt trouvé) : gardées pour l'appel suivant.
      Object.entries(res.variables || {}).forEach(([k, val]) => { if (form.elements[k]) { form.elements[k].value = val; saisies[k] = val; } });
      // Clic sur un point d'une carte : la variable prend sa valeur, la page se recalcule.
      const choisir = (cle, val, textes) => {
        if (!form.elements[cle]) return;
        form.elements[cle].value = val;
        Object.entries(textes || {}).forEach(([k, t]) => { if (form.elements[k]) form.elements[k].value = t; });
        choixCarte = true;
        lancer();
      };
      // Blocs d'une requête non faite (condition « si » non remplie) : masqués.
      (page.blocs || []).filter(b => visible(b.si, saisies) && !(b.requete && ((res.requetes || {})[b.requete] || {}).ignoree))
        .forEach(b => zone.appendChild(bloc(b, res.requetes || {}, Object.assign({}, saisies), choisir)));
    };
    form.addEventListener('submit', ev => { ev.preventDefault(); lancer(); });
    lancer();
  }

  function carte(titre) {
    const c = el('div', { style: 'border:1px solid var(--gray-border);border-radius:10px;background:var(--card-bg);padding:14px 16px;overflow:auto' });
    if (titre) c.appendChild(el('div', { style: 'font-weight:700;font-size:14px;color:var(--navy);margin-bottom:8px', texte: titre }));
    return c;
  }

  // ── Graphiques : réponse de l'API et mesures Larka Connect ──────────────────

  /** Instant (ms) d'une valeur d'axe : secondes ou ms Unix, date ISO ; sans fuseau, locale ou UTC selon le bloc. */
  function instant(v, fuseau) {
    if (v === null || v === undefined || v === '') return NaN;
    if (typeof v === 'number' || /^\d{9,13}$/.test(String(v))) { const n = Number(v); return n < 1e12 ? n * 1000 : n; }
    let t = String(v).trim().replace(' ', 'T');
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) t += 'T00:00';
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) return NaN;
    if (fuseau === 'utc' && !/(Z|[+-]\d{2}:?\d{2})$/.test(t)) t += 'Z';
    return Date.parse(t);
  }

  function etiquette(ms, fmt) {
    const d = new Date(ms);
    return fmt === 'heure' ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      : fmt === 'jour' ? d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' })
      : fmt === 'date' ? d.toLocaleDateString('fr-FR')
      : d.toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  const deuxCh = n => String(n).padStart(2, '0');
  const dateServeur = ms => { const d = new Date(ms); return d.getFullYear() + '-' + deuxCh(d.getMonth() + 1) + '-' + deuxCh(d.getDate()) + ' ' + deuxCh(d.getHours()) + ':' + deuxCh(d.getMinutes()) + ':' + deuxCh(d.getSeconds()); };

  /** Mesures d'un point Larka Connect entre deux instants : [[ms, valeur]…] (droits et supervision vérifiés par connect_mesures). */
  const _mesures = new Map();
  async function mesuresPoint(id, debut, fin) {
    const cle = id + '|' + Math.floor(debut / 60000) + '|' + Math.floor(fin / 60000);
    if (!_mesures.has(cle)) {
      _mesures.set(cle, appel('connect_mesures&point_id=' + encodeURIComponent(id) + '&debut=' + encodeURIComponent(dateServeur(debut))
        + '&fin=' + encodeURIComponent(dateServeur(fin)) + '&max=1500').then(d => ({
          point: d.point || {},
          mesures: (d.mesures || []).filter(m => m.Valeur !== null && m.Valeur !== undefined && m.Qualite !== 'mauvaise')
            .map(m => [instant(m.Horodatage, 'local'), Number(m.Valeur)]).filter(m => Number.isFinite(m[0]) && Number.isFinite(m[1])) }))
        .catch(e => ({ erreur: e.message, mesures: [] })));
      if (_mesures.size > 100) _mesures.delete(_mesures.keys().next().value);
    }
    return _mesures.get(cle);
  }

  /** Valeur d'un point à chaque instant de l'axe : moyenne autour de l'instant, sinon la mesure la plus proche. */
  function aligner(mesures, instants) {
    const ecarts = instants.slice(1).map((t, k) => t - instants[k]).filter(x => x > 0).sort((a, b) => a - b);
    const pas = ecarts.length ? ecarts[Math.floor(ecarts.length / 2)] : 3600000;
    return instants.map(t => {
      if (!Number.isFinite(t)) return null;
      let s = 0, n = 0, proche = null, ep = Infinity;
      for (const [tm, v] of mesures) {
        const e = Math.abs(tm - t);
        if (tm >= t - pas / 2 && tm < t + pas / 2) { s += v; n++; }
        if (e < ep) { ep = e; proche = v; }
      }
      return n ? s / n : (ep <= pas ? proche : null);
    });
  }

  /** Axe régulier pour des séries qui ne viennent que de Larka Connect. */
  function axeRegulier(debut, fin) {
    const minutes = [1, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];
    const pas = (minutes.find(m => (fin - debut) / (m * 60000) <= 120) || 1440) * 60000;
    const out = [];
    for (let t = Math.ceil(debut / pas) * pas; t <= fin; t += pas) out.push(t);
    return out;
  }

  /** Liste d'éléments d'une réponse (un objet de valeurs devient sa liste de valeurs). */
  function listeDe(donnees, chemin) {
    return enListe(lire(donnees, chemin));
  }

  /**
   * Un objet { clé: valeur } se lit comme une liste : chaque entrée garde sa clé dans « _cle »
   * (et sa valeur dans « _valeur » quand ce n'est pas un objet) — ex. jours fériés { "2026-01-01": "1er janvier" }.
   */
  function enListe(x) {
    if (Array.isArray(x)) return x;
    if (!x || typeof x !== 'object') return [];
    return Object.entries(x).map(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({}, v, { _cle: k }) : { _cle: k, _valeur: v });
  }

  /**
   * Axe et valeurs d'une source : liste d'éléments (x et chemin relatifs à chaque élément)
   * ou tableaux parallèles (x et chemin désignent des tableaux).
   */
  function lireSource(donnees, src, chemins, max) {
    if (src.liste) {
      const liste = listeDe(donnees, src.liste).slice(0, max);
      return { xs: liste.map(x => lire(x, src.x)),
               valeurs: chemins.map(c => liste.map(x => { const v = Number(lire(x, c)); return Number.isFinite(v) ? v : null; })) };
    }
    let xs = lire(donnees, src.x) || [];
    xs = Array.isArray(xs) ? xs.slice(0, max) : [];
    return { xs, valeurs: chemins.map(c => { const a = lire(donnees, c);
      return xs.map((_, k) => { const v = Number(Array.isArray(a) ? a[k] : NaN); return Number.isFinite(v) ? v : null; }); }) };
  }

  async function dessinerGraphique(b, donnees, zoneG, requetes, saisies) {
    requetes = requetes || {};
    if (b.regrouper && b.type === 'graphique') {
      // Regroupement par valeur de « x » : nombre d'éléments (série sans chemin) ou somme d'un chemin ; plus grands d'abord.
      const groupes = new Map();
      listeDe(donnees, b.liste).forEach(x => {
        let k = lire(x, b.x);
        k = k === undefined || k === null || k === '' ? '(vide)' : (typeof k === 'object' ? JSON.stringify(k) : String(k));
        const g = groupes.get(k) || { _cle: k };
        (b.series || []).forEach((sr, i) => { const v = sr.chemin ? Number(lire(x, sr.chemin)) : 1; g['_s' + i] = (g['_s' + i] || 0) + (isFinite(v) ? v : 0); });
        groupes.set(k, g);
      });
      const l = [...groupes.values()].sort((a, c) => (c._s0 || 0) - (a._s0 || 0)).slice(0, b.max || 50);
      b = Object.assign({}, b, { regrouper: false, liste: '_groupes', x: '_cle', format_x: 'texte', series: (b.series || []).map((sr, i) => Object.assign({}, sr, { chemin: '_s' + i })) });
      donnees = { _groupes: l };
    }
    const maintenant = Date.now();
    const notes = [];
    const reponse = rq => {
      const r = requetes[rq];
      if (!r) { notes.push('« ' + rq + ' » : pas de réponse.'); return undefined; }
      if (!r.ok) notes.push('« ' + rq + ' » : ' + (r.erreur || 'HTTP ' + r.code));
      return r.donnees;
    };

    if (b.type === 'statistiques') {
      const debut = maintenant - (b.historique || 24) * 3600000;
      const ind = await Promise.all((b.indicateurs || []).map(async i => {
        let vals, n;
        if (i.connect) {
          const m = await mesuresPoint(i.connect, debut, maintenant);
          if (m.erreur) notes.push(i.libelle + ' : ' + m.erreur);
          vals = m.mesures.map(x => x[1]); n = vals.length;
        } else {
          const liste = i.requete ? listeDe(reponse(i.requete), i.liste) : (b.requete ? listeDe(donnees, b.liste) : []);
          vals = liste.map(x => Number(lire(x, i.chemin))).filter(v => Number.isFinite(v));
          n = i.chemin ? vals.length : liste.length;
        }
        const v = { nombre: n, somme: vals.reduce((a, x) => a + x, 0),
                    moyenne: vals.length ? vals.reduce((a, x) => a + x, 0) / vals.length : null,
                    min: vals.length ? Math.min(...vals) : null, max: vals.length ? Math.max(...vals) : null,
                    premier: vals.length ? vals[0] : null, dernier: vals.length ? vals[vals.length - 1] : null }[i.agregat];
        return { libelle: i.libelle, valeur: v, format: i.format, unite: i.unite, decimales: i.decimales, couleur: i.couleur };
      }));
      zoneG.innerHTML = LarkaGraphiques.indicateurs(ind) + notesHtml(notes.filter((x, k, t) => t.indexOf(x) === k));
      return;
    }

    const toutes = b.series || [];
    const max = b.max || 200;
    // Axe de référence : la requête du bloc, sinon la première série qui porte sa requête,
    // sinon (points Larka Connect seuls) une grille de temps régulière.
    const ref = b.requete ? { requete: b.requete, liste: b.liste, x: b.x, fuseau_x: b.fuseau_x }
      : (toutes.find(sr => sr.requete) || null);
    const valeurs = new Map();
    let xs = [], instants = null, fuseau = b.fuseau_x;
    if (ref) {
      fuseau = ref.fuseau_x || b.fuseau_x;
      const dRef = ref.requete === b.requete ? donnees : reponse(ref.requete);
      const propres = toutes.filter(sr => !sr.connect && !sr.ecart && (!sr.requete || sr === ref));
      const lu = lireSource(dRef, ref, propres.map(sr => sr.chemin), max);
      xs = lu.xs;
      propres.forEach((sr, k) => valeurs.set(sr, lu.valeurs[k]));
      let ts = xs.map(v => instant(v, fuseau));
      // Dates du plus récent au plus ancien (beaucoup d'API répondent ainsi) : remises dans l'ordre du temps.
      const fin = ts.filter(Number.isFinite);
      if (fin.length > 1 && fin[0] > fin[fin.length - 1]) {
        xs = xs.slice().reverse(); ts = ts.slice().reverse();
        propres.forEach(sr => valeurs.set(sr, valeurs.get(sr).slice().reverse()));
      }
      if (ts.some(Number.isFinite)) instants = ts;
    } else {
      instants = axeRegulier(maintenant - (b.historique || 24) * 3600000, maintenant);
      xs = instants;
    }

    // Séries venues d'une AUTRE réponse : posées sur l'axe de référence (par la date, sinon par l'étiquette).
    toutes.filter(sr => sr.requete && sr !== ref && !(b.requete && sr.requete === b.requete && sr.x === b.x && (sr.liste || '') === (b.liste || ''))).forEach(sr => {
      const lu = lireSource(reponse(sr.requete), sr, [sr.chemin], 2000);
      if (instants) {
        const paires = lu.xs.map((x, k) => [instant(x, sr.fuseau_x || fuseau), lu.valeurs[0][k]]).filter(p => Number.isFinite(p[0]) && p[1] !== null);
        if (lu.xs.length && !paires.length) notes.push(sr.libelle + ' : dates illisibles (« x » de la série).');
        valeurs.set(sr, aligner(paires, instants));
      } else {
        const parEtiquette = new Map(lu.xs.map((x, k) => [String(x), lu.valeurs[0][k]]));
        valeurs.set(sr, xs.map(x => parEtiquette.has(String(x)) ? parEtiquette.get(String(x)) : null));
      }
    });
    // Séries de la requête du bloc déclarées avec leur propre source identique : lues comme les autres.
    toutes.filter(sr => !sr.connect && !sr.ecart && !valeurs.has(sr)).forEach(sr => {
      valeurs.set(sr, lireSource(donnees, { liste: b.liste, x: b.x }, [sr.chemin], max).valeurs[0]);
    });

    const sCx = toutes.filter(sr => sr.connect);
    if (sCx.length) {
      if (!instants) notes.push('Les mesures Larka Connect ont besoin d\'un axe de dates : « x » doit désigner des dates ou des heures.');
      else {
        const fini = instants.filter(Number.isFinite);
        const pas = fini.length > 1 ? (fini[fini.length - 1] - fini[0]) / (fini.length - 1) : 3600000;
        const debut = Math.min(...fini) - pas, fin = Math.min(Math.max(...fini) + pas, maintenant);
        await Promise.all(sCx.map(async sr => {
          if (fin <= debut) { valeurs.set(sr, instants.map(() => null)); return; }
          const m = await mesuresPoint(sr.connect, debut, fin);
          if (m.erreur) notes.push(sr.libelle + ' : ' + m.erreur);
          valeurs.set(sr, aligner(m.mesures, instants));
        }));
        if (fin <= debut) notes.push('Période entièrement à venir : pas encore de mesure Larka Connect à montrer.');
        else if (sCx.every(sr => !(valeurs.get(sr) || []).some(v => v !== null)) && !notes.length) notes.push('Aucune mesure Larka Connect sur cette période.');
      }
    }
    // Séries calculées (moyenne, écart, somme, min, max), là où toutes les séries citées ont une valeur.
    toutes.filter(sr => sr.calcul || sr.ecart).forEach(sr => {
      const calc = sr.calcul || 'ecart', de = sr.de || sr.ecart;
      const cols = de.map(k => valeurs.get(toutes[k]) || []);
      valeurs.set(sr, xs.map((_, k) => {
        const v = cols.map(c => c[k]);
        if (v.some(x => x === null || x === undefined)) return null;
        const r = calc === 'ecart' ? v[0] - v[1] : calc === 'somme' ? v.reduce((a, x) => a + x, 0)
          : calc === 'min' ? Math.min(...v) : calc === 'max' ? Math.max(...v) : v.reduce((a, x) => a + x, 0) / v.length;
        return Math.round(r * 1000) / 1000;
      }));
    });

    // La couleur suit la série (son rang parmi les séries tracées possibles), pas sa place à l'écran.
    const tracables = toutes.filter(sr => !sr.masquer);
    const series = tracables.filter(sr => visible(sr.si, saisies))
      .map(sr => ({ nom: sr.libelle, couleur: sr.couleur, rang: tracables.indexOf(sr), valeurs: valeurs.get(sr) || xs.map(() => null) }));
    const fmt = ref ? b.format_x : ((b.historique || 24) <= 24 ? 'heure' : 'date_heure');
    const etiq = xs.map((v, k) => {
      if (fmt === 'texte' || v === null || v === undefined) return String(v ?? '');
      const t = instants ? instants[k] : instant(v, fuseau);
      return Number.isFinite(t) ? etiquette(t, fmt) : String(v);
    });
    zoneG.innerHTML = LarkaGraphiques.graphique({ titre: '', forme: b.forme, etiquettes: etiq, series, format: b.format, unite: b.unite, decimales: b.decimales,
      legende: series.length < tracables.length })   // une seule courbe restante parmi plusieurs : on dit laquelle
      + notesHtml(notes.filter((x, k, t) => t.indexOf(x) === k));
    LarkaGraphiques.activer(zoneG);
  }

  function notesHtml(notes) {
    const esc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    return notes.length ? '<p class="lkg-note">' + notes.map(esc).join('<br>') + '</p>' : '';
  }

  /** Bloc ou série montré selon la valeur choisie d'une variable ({variable, valeurs}). */
  function visible(si, saisies) {
    if (!si) return true;
    if (si.tous) return si.tous.every(c => visible(c, saisies));
    const v = String((saisies || {})[si.variable] ?? '').trim();
    if (si.rempli !== undefined) return (v !== '') === !!si.rempli;
    return (si.valeurs || []).includes(v);
  }

  let _leaflet = null;
  function leaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (_leaflet) return _leaflet;
    _leaflet = new Promise((ok, ko) => {
      if (!document.querySelector('link[href*="leaflet.css"]')) { const lk = document.createElement('link'); lk.rel = 'stylesheet'; lk.href = 'js/vendor/leaflet/leaflet.css'; document.head.appendChild(lk); }
      const sc = document.createElement('script'); sc.src = 'js/vendor/leaflet/leaflet.js';
      sc.onload = () => ok(window.L); sc.onerror = () => { _leaflet = null; ko(new Error('Carte indisponible (Leaflet).')); };
      document.head.appendChild(sc);
    });
    return _leaflet;
  }

  /** Bloc « carte » : points d'une liste sur le Plan IGN (tuiles servies par Larka) ; clic = choix d'une variable. */
  function dessinerCarte(b, donnees, zoneC, saisies, choisir) {
    let liste = lire(donnees, b.liste);
    liste = liste && typeof liste === 'object' ? enListe(liste) : liste;
    const ok = (la, lo) => isFinite(la) && isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 && !(la === 0 && lo === 0);
    const elements = Array.isArray(liste) ? liste.slice(0, 500) : [];
    const points = b.lat ? elements.map(x => ({ x, lat: Number(lire(x, b.lat)), lon: Number(lire(x, b.lon)) })).filter(p => ok(p.lat, p.lon)) : [];
    // Tracés : coordonnées GeoJSON [lon, lat] de chaque élément (ex. sections d'un trajet), à sa couleur.
    const traces = b.trace ? elements.map(x => {
      let c = lire(x, b.trace);
      if (c && !Array.isArray(c) && Array.isArray(c.coordinates)) c = c.coordinates;
      const pts = (Array.isArray(c) ? c : []).slice(0, 5000).map(q => Array.isArray(q) ? [Number(q[1]), Number(q[0])] : null).filter(q => q && ok(q[0], q[1]));
      const coul = b.couleur ? String(lire(x, b.couleur) ?? '').replace(/^#/, '') : '';
      return { x, pts, coul: /^[0-9a-fA-F]{6}$/.test(coul) ? '#' + coul : '#64748b' };
    }).filter(t => t.pts.length > 1) : [];
    // Points choisis sur la carte (« lon;lat ») : repères.
    const reperes = (b.pointer || []).map(pt => {
      const m = /^(-?\d+(?:\.\d+)?);(-?\d+(?:\.\d+)?)$/.exec(String(saisies[pt.variable] ?? ''));
      return m && ok(Number(m[2]), Number(m[1])) ? { pt, lat: Number(m[2]), lon: Number(m[1]) } : null;
    }).filter(Boolean);
    if (!points.length && !traces.length && !reperes.length && !b.pointer) { zoneC.textContent = 'Aucun point à afficher.'; return Promise.resolve(); }
    return leaflet().then(L => {
      // Pointer : un clic sur la carte place le point choisi (départ, arrivée, étape…).
      let mode = b.pointer ? b.pointer[0] : null;
      if (b.pointer) {
        const barre = el('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px;font-size:12.5px' });
        barre.appendChild(el('span', { style: 'color:var(--gray-text)', texte: 'Un clic sur la carte place :' }));
        b.pointer.forEach(pt => {
          const bt = el('button', { type: 'button', class: 'btn btn-sm' + (pt === mode ? ' btn-primary' : ''), texte: pt.libelle });
          bt.addEventListener('click', () => { mode = pt; barre.querySelectorAll('button').forEach(x => x.classList.remove('btn-primary')); bt.classList.add('btn-primary'); });
          barre.appendChild(bt);
        });
        zoneC.appendChild(barre);
      }
      const div = el('div', { style: 'height:' + (b.hauteur || 380) + 'px;border-radius:8px;overflow:hidden' + (b.pointer ? ';cursor:crosshair' : '') });
      zoneC.appendChild(div);
      const carteL = L.map(div, { scrollWheelZoom: false });
      L.tileLayer('api/index.php?action=carte_tuile&z={z}&x={x}&y={y}', { maxZoom: 19, attribution: '© IGN — Plan IGN' }).addTo(carteL);
      const choisi = b.action ? String(saisies[b.action.variable] ?? '') : '';
      const groupe = [];
      traces.forEach(t => {
        const ligne = L.polyline(t.pts, { color: t.coul, weight: 5, opacity: 0.9 }).addTo(carteL);
        if (b.libelle) { const lib = lire(t.x, b.libelle); if (lib !== undefined && lib !== null && lib !== '') ligne.bindTooltip(el('div', { texte: formater(lib, 'texte', '') }), { sticky: true }); }
        t.pts.forEach(q => groupe.push(q));
        L.circleMarker(t.pts[0], { radius: 4, color: t.coul, fillColor: '#fff', fillOpacity: 1, weight: 2 }).addTo(carteL);
      });
      points.forEach(p => {
        const val = b.action ? String(lire(p.x, b.action.chemin) ?? '') : '';
        const actif = b.action && val !== '' && val === choisi;
        const m = L.circleMarker([p.lat, p.lon], { radius: actif ? 9 : 6, weight: 2, color: actif ? '#b45309' : '#1d4ed8', fillColor: actif ? '#f59e0b' : '#3b82f6', fillOpacity: 0.85 }).addTo(carteL);
        // Infobulle construite en texte (jamais de HTML venu de l'API).
        const t = el('div');
        t.appendChild(el('strong', { texte: formater(lire(p.x, b.libelle), 'texte', '') }));
        const info = b.info ? lire(p.x, b.info) : '';
        if (info !== undefined && info !== null && info !== '') t.appendChild(el('div', { style: 'font-size:11.5px', texte: formater(info, 'texte', '') }));
        if (b.action) t.appendChild(el('div', { style: 'font-size:11px;color:#555', texte: actif ? 'Sélectionné' : 'Cliquer pour choisir' }));
        m.bindTooltip(t, { direction: 'top' });
        if (b.action && val !== '') m.on('click', () => choisir(b.action.variable, val));
        groupe.push([p.lat, p.lon]);
      });
      const couleursRep = ['#16a34a', '#dc2626', '#7c3aed', '#0891b2'];
      reperes.forEach(r => {
        const i = (b.pointer || []).indexOf(r.pt);
        L.circleMarker([r.lat, r.lon], { radius: 9, weight: 3, color: '#fff', fillColor: couleursRep[i % 4], fillOpacity: 1 }).addTo(carteL)
          .bindTooltip(el('div', { texte: r.pt.libelle }), { permanent: true, direction: 'right', offset: [8, 0] });
        groupe.push([r.lat, r.lon]);
      });
      if (b.pointer) {
        carteL.on('click', ev => {
          if (!mode) return;
          const lat = ev.latlng.lat.toFixed(5), lon = ev.latlng.lng.toFixed(5);
          const textes = mode.texte ? { [mode.texte]: 'Point sur la carte (' + lat + ', ' + lon + ')' } : {};
          choisir(mode.variable, lon + ';' + lat, textes);
        });
      }
      if (!groupe.length) carteL.setView(b.centre || [48.8566, 2.3522], b.zoom || 12);
      else if (groupe.length === 1) carteL.setView(groupe[0], b.zoom || 14);
      else carteL.fitBounds(groupe, { padding: [24, 24], maxZoom: b.zoom || 16 });
      setTimeout(() => carteL.invalidateSize(), 50);
    });
  }

  function bloc(b, requetes, saisies, choisir) {
    const c = carte(b.titre);
    if (b.type === 'texte') { c.appendChild(el('div', { style: 'font-size:13px;white-space:pre-wrap;color:var(--text)', texte: b.contenu || '' })); return c; }
    if (!b.requete && (b.type === 'graphique' || b.type === 'statistiques')) {
      const zoneG = el('div');
      zoneG.classList.add('lkg-panneau');
      c.appendChild(zoneG);
      dessinerGraphique(b, undefined, zoneG, requetes, saisies).catch(e => { zoneG.textContent = e.message; });
      return c;
    }
    const r = requetes[b.requete];
    if (!r) { c.appendChild(el('div', { style: 'color:var(--gray-text)', texte: 'Pas de réponse.' })); return c; }
    const etat = el('div', { style: 'font-size:11.5px;color:' + (r.ok ? 'var(--gray-text)' : 'var(--red)') + ';margin-bottom:6px',
      texte: (r.ok ? '' : 'Échec — ') + (r.erreur ? r.erreur : 'HTTP ' + r.code) + (r.ms ? ' · ' + r.ms + ' ms' : '') + (r.tronque ? ' · réponse tronquée' : '') });
    c.appendChild(etat);
    if (!r.ok && r.adresse) c.appendChild(el('div', { style: 'font-size:11px;color:var(--gray-text);margin:-2px 0 6px;word-break:break-all', texte: 'Adresse appelée : ' + r.adresse }));
    const donnees = r.donnees !== undefined ? r.donnees : r.texte;
    if (b.type === 'brut') {
      c.appendChild(el('pre', { style: 'font-size:11.5px;max-height:480px;overflow:auto;background:var(--gray-bg);padding:10px;border-radius:8px;margin:0;white-space:pre-wrap;word-break:break-word',
        texte: typeof donnees === 'string' ? donnees : JSON.stringify(donnees, null, 2) }));
      return c;
    }
    if (b.type === 'valeurs') {
      const base = lire(donnees, b.base);
      const g = el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px' });
      (b.champs || []).forEach(ch => {
        const t = el('div', { style: 'border:1px solid var(--gray-border);border-radius:8px;padding:10px 12px' });
        t.appendChild(el('div', { style: 'font-size:11.5px;color:var(--gray-text)', texte: ch.libelle }));
        t.appendChild(el('div', { style: 'font-size:18px;font-weight:700;color:var(--text)', texte: formater(lire(base, ch.chemin), ch.format, ch.unite) }));
        g.appendChild(t);
      });
      c.appendChild(g);
      return c;
    }
    if (b.type === 'carte') {
      const zoneC = el('div');
      c.appendChild(zoneC);
      dessinerCarte(b, donnees, zoneC, saisies || {}, choisir || (() => {})).catch(e => { zoneC.textContent = e.message; });
      return c;
    }
    if ((b.type === 'graphique' || b.type === 'statistiques') && typeof LarkaGraphiques !== 'undefined') {
      const zoneG = el('div');
      zoneG.classList.add('lkg-panneau');
      c.appendChild(zoneG);
      dessinerGraphique(b, donnees, zoneG, requetes, saisies).catch(e => { zoneG.textContent = e.message; });
      return c;
    }
    // tableau
    let liste = lire(donnees, b.liste);
    liste = liste && typeof liste === 'object' ? enListe(liste) : liste;
    if (!Array.isArray(liste)) { c.appendChild(el('div', { style: 'color:var(--gray-text);font-size:13px', texte: 'Aucune liste à « ' + (b.liste || '(réponse)') + ' ».' })); return c; }
    const table = el('table', { class: 'table', style: 'width:100%;font-size:13px' });
    const tr = el('tr');
    (b.colonnes || []).forEach(col => tr.appendChild(el('th', { texte: col.libelle + (col.unite ? ' (' + col.unite + ')' : '') })));
    table.appendChild(el('thead', null, [tr]));
    const tb = el('tbody');
    liste.slice(0, b.max || 100).forEach(ligne => {
      const l = el('tr');
      (b.colonnes || []).forEach(col => {
        const td = el('td', { texte: formater(lire(ligne, col.chemin), col.format, '') });
        const coul = col.couleur ? String(lire(ligne, col.couleur) ?? '').replace(/^#/, '') : '';
        if (/^[0-9a-fA-F]{6}$/.test(coul)) {
          // Pastille aux couleurs de la ligne (texte blanc ou noir selon la clarté du fond).
          const r = parseInt(coul.slice(0, 2), 16), g = parseInt(coul.slice(2, 4), 16), bl = parseInt(coul.slice(4, 6), 16);
          td.innerHTML = '';
          td.appendChild(el('span', { style: 'display:inline-block;min-width:28px;text-align:center;padding:2px 8px;border-radius:6px;font-weight:700;background:#' + coul + ';color:' + ((r * 299 + g * 587 + bl * 114) / 1000 > 150 ? '#111' : '#fff'),
            texte: formater(lire(ligne, col.chemin), col.format, '') }));
        }
        l.appendChild(td);
      });
      tb.appendChild(l);
    });
    table.appendChild(tb);
    c.appendChild(table);
    if (liste.length > (b.max || 100)) c.appendChild(el('div', { style: 'font-size:11.5px;color:var(--gray-text);margin-top:6px', texte: liste.length + ' lignes, ' + (b.max || 100) + ' affichées.' }));
    return c;
  }

  return { initialiser, injecterMenu, recharger, ouvrir, rendreCorps, _lire: lire };
})();
window.LarkaApiPages = LarkaApiPages;

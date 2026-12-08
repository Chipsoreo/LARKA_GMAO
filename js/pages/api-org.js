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
 * Larka — Configuration → API (API de l'organisation)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Onglet réservé aux comptes autorisés par le Super Admin (Super Admin → API &
 * intégrations → Accès) ; le serveur revérifie l'accès à chaque requête
 * (api/routes/api-org.php). Trois volets :
 *   - API ajoutées à la main : adresse, authentification (clé, jeton, Basic,
 *     OAuth 2), essai par le serveur ;
 *   - Chorus Pro : configuration propre à l'organisation ;
 *   - Légifrance : configuration propre à l'organisation.
 * Les secrets ne reviennent jamais du serveur : « (enregistré) », champ vide = inchangé.
 *
 * Écrit sans gestionnaire d'évènement dans le HTML : écouteurs délégués sur la
 * zone (data-ao), valeurs saisies posées par propriété (jamais en HTML).
 *
 * POINT D'ENTRÉE : renderApiOrg(zone)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

const _ao = { etat: null, volet: 'perso', edition: null, pageEd: null, tests: {}, catalogue: null, voirCatalogue: false, source: 'catalogue', annuaire: null };

function _aoEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}
function _aoIc(n) { return typeof lk === 'function' ? lk(n) : ''; }
function _aoToast(m, t) { if (typeof toast === 'function') toast(m, t || 'info'); }

async function _aoAppel(action, corps) {
  const opts = { credentials: 'include' };
  if (corps) { opts.method = 'POST'; opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(corps); }
  const i = action.indexOf('&');   // « action&param=valeur » : la suite est déjà encodée
  const url = 'api/index.php?action=' + encodeURIComponent(i < 0 ? action : action.slice(0, i)) + (i < 0 ? '' : action.slice(i));
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({ success: false, error: 'Réponse illisible du serveur.' }));
  if (!j.success) throw new Error(j.error || 'Erreur');
  return j.data;
}

/** L'onglet est-il ouvert à ce compte ? (affichage seulement : le serveur décide) */
async function apiOrgAccesAutorise() {
  try { return !!(await _aoAppel('org_api_acces')).autorise; } catch (_) { return false; }
}

async function renderApiOrg(zone) {
  if (!zone) return;
  zone.innerHTML = '<div style="padding:30px;text-align:center;color:var(--gray-text)">Chargement…</div>';
  try {
    _ao.etat = await _aoAppel('org_api');
  } catch (e) {
    zone.innerHTML = '<div style="padding:30px;text-align:center;color:var(--red)" data-ao-err></div>';
    zone.querySelector('[data-ao-err]').textContent = e.message;
    return;
  }
  if (!zone._aoEcoute) {
    zone.addEventListener('click', _aoClic);
    zone.addEventListener('change', _aoChangement);
    zone._aoEcoute = true;
  }
  _aoDessiner(zone);
}

function _aoZone() { return document.getElementById('cfg-api-slot'); }

function _aoDessiner(zone) {
  zone = zone || _aoZone();
  if (!zone || !_ao.etat) return;
  const d = _ao.etat;
  const volet = (id, ic, lib, n) => `<button type="button" class="btn btn-sm${_ao.volet === id ? ' btn-primary' : ''}" data-ao="volet" data-volet="${id}">${_aoIc(ic)} ${lib}${n !== undefined ? ' <span class="badge badge-gray" style="font-size:10.5px">' + Number(n) + '</span>' : ''}</button>`;
  zone.innerHTML = `
    <div style="max-width:1100px;display:grid;gap:14px;background:var(--card-bg);border:1px solid var(--gray-border);border-radius:14px;padding:18px 20px;color:var(--text)">
      <div style="padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--gray-bg);font-size:12.5px;line-height:1.55;color:var(--text-mid)">
        ${_aoIc('key-round')} <strong>API de ${_aoEsc(d.nom)}</strong> — onglet ouvert par le Super Admin à quelques comptes.
        Les secrets (clés, mots de passe, secrets client) sont chiffrés sur le serveur et ne sont jamais réaffichés : laissez le champ vide pour les conserver.
        Le serveur n'appelle que des API <strong>en HTTPS</strong>, sur un domaine du <strong>catalogue vérifié</strong> ou de la liste blanche du Super Admin ;
        les risques de chaque API sont expliqués et doivent être acceptés ; les réponses ne sont lues qu'en JSON et jamais exécutées.
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${volet('perso', 'plug', 'API ajoutées', (d.perso || []).length)}
        ${volet('chorus', 'landmark', 'Chorus Pro')}
        ${volet('legifrance', 'scale', 'Légifrance')}
      </div>
      <div data-ao-volet></div>
    </div>`;
  const z = zone.querySelector('[data-ao-volet]');
  if (_ao.volet === 'perso') _aoPerso(z);
  else _aoPiste(z, _ao.volet);
}

// ── API ajoutées à la main ───────────────────────────────────────────────────
function _aoPerso(z) {
  const d = _ao.etat;
  const liste = d.perso || [];
  const ligne = a => {
    const t = _ao.tests[a.id] || (a.dernier_test ? { ok: a.dernier_test.ok, message: a.dernier_test.message, le: a.dernier_test.le } : null);
    const etat = t ? `<span style="color:${t.ok ? 'var(--chip-ok-fg)' : 'var(--red)'}">${_aoIc(t.ok ? 'circle-check' : 'circle-x')} ${t.ok ? 'réussi' : 'échec'}</span>${t.le ? ` <span style="color:var(--gray-text);font-size:11px">${_aoEsc(t.le)}</span>` : ''}<div style="font-size:11px;color:var(--gray-text)" data-ao-msg="${_aoEsc(a.id)}"></div>` : '<span style="color:var(--gray-text)">jamais essayée</span>';
    return `<tr>
      <td><strong>${_aoEsc(a.nom)}</strong>${a.actif ? '' : ' <span class="badge badge-gray" style="font-size:10.5px">désactivée</span>'}
        ${a.catalogue ? `<span class="badge badge-green" style="font-size:10.5px" title="Domaine du catalogue vérifié">${_aoIc('shield-check')} Catalogue</span>` : `<span class="badge badge-orange" style="font-size:10.5px" title="Domaine de la liste blanche du Super Admin">${_aoIc('shield-exclamation-point')} Hors catalogue</span>`}
        ${a.blocage ? `<div style="font-size:11px;color:var(--red)" data-ao-bloc="${_aoEsc(a.id)}"></div>` : ''}
        <div style="font-size:11px;color:var(--gray-text)">${a.page_active !== false ? 'Page : ' + _aoEsc(a.page_titre || a.nom) : 'Pas de page dans le menu'}</div>
        ${_aoModulesHtml(a, d)}</td>
      <td><code style="font-size:11.5px;word-break:break-all">${_aoEsc(a.mode !== 'reel' && a.url_demo ? a.url_demo : a.url)}</code>
        <div style="font-size:11px">${a.mode !== 'reel' && a.url_demo ? '<span class="badge badge-orange" style="font-size:10.5px">Démo</span>' : (a.url_demo ? '<span class="badge badge-green" style="font-size:10.5px">Réel</span>' : '')}</div></td>
      <td>${_aoEsc(d.auths[a.auth] || a.auth)}${a.secret_defini ? '' : (a.auth !== 'aucune' ? ' <span style="color:var(--orange,#b45309);font-size:11px">— secret manquant</span>' : '')}</td>
      <td>${etat}</td>
      <td style="white-space:nowrap;text-align:right">
        <button type="button" class="btn btn-ghost btn-sm" data-ao="perso-tester" data-id="${_aoEsc(a.id)}" title="Essayer depuis le serveur">${_aoIc('play')} Essayer</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ao="page-editer" data-id="${_aoEsc(a.id)}" title="Page de l'API (description JSON)">${_aoIc('file-text')} Page</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ao="perso-modifier" data-id="${_aoEsc(a.id)}" title="Modifier">${_aoIc('pencil')}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ao="perso-supprimer" data-id="${_aoEsc(a.id)}" title="Supprimer" style="color:var(--red)">${_aoIc('trash')}</button>
      </td></tr>`;
  };
  z.innerHTML = `
    <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
        <h3 style="margin:0;font-size:15px;color:var(--navy)">${_aoIc('plug')} API ajoutées à la main</h3>
        <div style="flex:1"></div>
        <button type="button" class="btn btn-primary btn-sm" data-ao="perso-catalogue"${liste.length >= d.max_perso ? ' disabled' : ''}>${_aoIc('shield-check')} Ajouter depuis le catalogue</button>
        <button type="button" class="btn btn-sm" data-ao="perso-nouvelle"${liste.length >= d.max_perso ? ' disabled' : ''} title="Domaine de la liste blanche du Super Admin, risques à accepter">${_aoIc('plus')} Autre API</button>
      </div>
      <div data-ao-catalogue></div>
      ${liste.length
        ? `<table class="table" style="width:100%;font-size:13px"><thead><tr><th>Nom</th><th>Adresse</th><th>Authentification</th><th>Dernier essai</th><th></th></tr></thead><tbody>${liste.map(ligne).join('')}</tbody></table>`
        : '<div style="font-size:13px;color:var(--gray-text);padding:8px 0">Aucune API pour l\'instant. « Ajouter une API » : son adresse, et la façon de s\'y identifier (clé, jeton, identifiant client et secret…).</div>'}
      <div data-ao-form></div>
      <div data-ao-page-ed></div>
    </div>`;
  // Messages des essais et blocages : posés en texte (ils peuvent citer la réponse d'un service).
  liste.forEach(a => {
    const bl = z.querySelector(`[data-ao-bloc="${CSS.escape(a.id)}"]`);
    if (bl) bl.textContent = a.blocage;
    const t = _ao.tests[a.id] || (a.dernier_test ? { message: a.dernier_test.message } : null);
    const el = z.querySelector(`[data-ao-msg="${CSS.escape(a.id)}"]`);
    if (el && t) el.textContent = t.detail || t.message || '';
  });
  if (_ao.voirCatalogue) _aoCatalogue(z.querySelector('[data-ao-catalogue]'));
  if (_ao.edition) _aoPersoForm(z.querySelector('[data-ao-form]'));
  if (_ao.pageEd) _aoPageEditeur(z.querySelector('[data-ao-page-ed]'));
}

// ── Page d'une API : description JSON (moteur déclaratif « api-page/1 ») ─────
const _AO_AIDE_PAGE = `Format « api-page/1 » — Larka exécute les requêtes et dessine la page ; aucun code.
• variables : champs saisis en haut de la page — {cle, libelle, type: texte|nombre|date|choix, defaut, valeurs (choix), obligatoire}
• requetes : {cle, methode: GET|POST, chemin: "/v1/mesures/{{station}}", parametres: {"jour": "{{date}}"}, entetes, corps (POST)}
  {{variable}} est remplacée par la valeur saisie ; un paramètre vide est omis. L'authentification est ajoutée par Larka.
  {{requete.chemin}} reprend une valeur de la réponse d'une requête précédente (ex. {{actuel.coord.lat}}).
  api: "Open-Meteo" (nom ou id) : la requête part vers une AUTRE API de l'organisation, avec son adresse et son authentification.
  variables : exemple: "Toulouse, FR" (texte grisé du champ).
• blocs (dans l'ordre d'affichage) :
  {type: "texte", contenu}
  {type: "valeurs", requete, base: "data.0", champs: [{chemin, libelle, unite, format: texte|nombre|date|oui_non}]}
  {type: "tableau", requete, liste: "data.items", colonnes: [{chemin, libelle, format}], max: 100}
  {type: "graphique", requete, forme: courbe|aire|barres|barres_horizontales|secteurs|anneau,
     liste: "list", x: "dt_txt", series: [{chemin: "main.temp", libelle: "Température"}], format_x: heure|jour|date|date_heure|texte, unite: "°C", max: 200}
     ← liste d'éléments ; sans « liste », x et series désignent des tableaux parallèles (ex. x: "hourly.time", series: [{chemin: "hourly.temperature_2m"}])
  {type: "statistiques", requete, liste: "list", indicateurs: [{libelle, agregat: nombre|somme|moyenne|min|max|premier|dernier, chemin, unite, format: nombre|entier|monnaie|pourcentage|duree}]}
  Mesures Larka Connect dans un graphique : une série {connect: 12, libelle: "Intérieur"} (n° du point, liste ci-dessous),
     alignée sur les dates de l'axe x (moyenne autour de chaque date). Dates de l'API sans fuseau : fuseau_x: "utc" si l'API
     les donne en UTC (OpenWeatherMap dt_txt), "local" sinon. Sans requete, que des points Connect : historique: 24 (heures).
     Indicateurs : {connect: 12, agregat: dernier|min|max|moyenne…} sur les « historique » dernières heures.
  Fusion : une série peut avoir sa propre source {requete, liste, x, chemin} (bloc sans requete) — posée sur l'axe de la
     première par la date. {calcul: moyenne|ecart|somme|min|max, de: [0, 1], libelle} ; masquer: true = série de calcul non tracée.
  Options : un choix peut valoir {libelle, valeur} (la requête reçoit la valeur) ou {libelle, valeurs: {owm: …, om: …}} ({{variable.owm}}).
  si: {variable, valeurs: [...]} sur un bloc ou une série : affiché seulement pour ces choix.
  {type: "brut", requete}   ← réponse complète, pour repérer les chemins
Chemins pointés : "data.items", "resultats.0.nom" (vide = la réponse elle-même).
Adresse : celle de démo tant que l'API est en mode démo, sinon l'adresse réelle.`;

/** JSON lisible : objets vides en {} (PHP les renvoie en []). */
function _aoPageTexte(p) {
  return JSON.stringify(p, (k, v) => ((k === 'parametres' || k === 'entetes') && Array.isArray(v) && !v.length) ? {} : v, 2);
}

async function _aoPageEditeur(zone) {
  const a = (_ao.etat.perso || []).find(x => x.id === _ao.pageEd.id);
  if (!a) { _ao.pageEd = null; return; }
  if (!_ao.pageEd.texte) {
    try {
      const r = await _aoAppel('org_api_page&id=' + encodeURIComponent(a.id));
      _ao.pageEd.texte = _aoPageTexte(r.page);
    } catch (e) { _ao.pageEd.texte = ''; _aoToast(e.message, 'error'); }
  }
  zone.innerHTML = `
    <div style="margin-top:14px;padding:14px;border:1px dashed var(--gray-border);border-radius:10px;display:grid;gap:10px">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <h4 style="margin:0;font-size:14px">${_aoIc('file-text')} Page de l'API « ${_aoEsc(a.nom)} »</h4>
        <span style="font-size:12px;color:var(--gray-text)">Visible dans le menu des comptes autorisés${a.page_active === false ? ' — <strong>désactivée</strong> (case « Page dans le menu »)' : ''}.</span>
      </div>
      <details><summary style="cursor:pointer;font-size:12.5px">Aide-mémoire du format</summary><pre data-ao-aide style="white-space:pre-wrap;font-size:11.5px;background:var(--gray-bg);padding:10px;border-radius:8px;margin:6px 0 0"></pre></details>
      <textarea data-ao-page-json spellcheck="false" rows="22" style="width:100%;box-sizing:border-box;font-family:'DM Mono',monospace;font-size:12px;border:1.5px solid var(--gray-border);border-radius:8px;padding:10px;background:var(--white,#fff);color:var(--text)"></textarea>
      <div data-ao-page-err style="font-size:12px;color:var(--red);white-space:pre-wrap"></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button type="button" class="btn btn-primary btn-sm" data-ao="page-enregistrer">${_aoIc('save')} Enregistrer la page</button>
        <button type="button" class="btn btn-sm" data-ao="page-ouvrir">${_aoIc('play')} Ouvrir la page</button>
        <button type="button" class="btn btn-sm" data-ao="page-regenerer">↺ Repartir de la page générée</button>
        <button type="button" class="btn btn-sm" data-ao="page-fermer">Fermer</button>
      </div>
    </div>`;
  zone.querySelector('[data-ao-aide]').textContent = _AO_AIDE_PAGE;
  // Points Larka Connect de l'organisation, avec leur n° (séries « connect »).
  _aoAppel('org_api_points_connect').then(r => {
    if (!r.actif || !(r.points || []).length) return;
    const aide = zone.querySelector('[data-ao-aide]');
    if (!aide) return;
    aide.textContent += '\n\nPoints Larka Connect (n° — nom) :\n' + r.points.map(p => '  ' + p.id + ' — ' + p.passerelle + ' › ' + p.nom + (p.unite ? ' (' + p.unite + ')' : '')).join('\n');
  }).catch(() => {});
  const ta = zone.querySelector('[data-ao-page-json]');
  ta.value = _ao.pageEd.texte;
  ta.addEventListener('input', () => { _ao.pageEd.texte = ta.value; });
}

async function _aoPageEnregistrer(regenerer) {
  const id = _ao.pageEd.id;
  const errEl = document.querySelector('[data-ao-page-err]');
  let page = null;
  if (!regenerer) {
    try { page = JSON.parse(_ao.pageEd.texte); }
    catch (e) { if (errEl) errEl.textContent = 'JSON invalide : ' + e.message; return false; }
  } else if (!window.confirm('Remplacer la page par la page générée (requête d\'essai et réponse brute) ?')) return false;
  try {
    const r = await _aoAppel('org_api', regenerer ? { famille: 'page', id, regenerer: true } : { famille: 'page', id, page });
    _aoToast(r.message, 'success');
    _ao.etat = r;
    _ao.pageEd = { id, texte: _aoPageTexte(r.page) };
    _aoDessiner();
    if (typeof LarkaApiPages !== 'undefined') LarkaApiPages.recharger();
    return true;
  } catch (e) {
    const el = document.querySelector('[data-ao-page-err]');
    if (el) el.textContent = e.message.replace(/ · /g, '\n');
    return false;
  }
}

/** Catalogue d'API vérifiées : HTTPS, éditeur connu, JSON, authentification connue. */
async function _aoCatalogue(z) {
  if (!z) return;
  if (!_ao.catalogue) {
    z.innerHTML = '<div style="padding:10px;color:var(--gray-text);font-size:13px">Chargement du catalogue…</div>';
    try { _ao.catalogue = await _aoAppel('org_api_catalogue'); }
    catch (e) { z.textContent = e.message; return; }
  }
  const c = _ao.catalogue;
  const parCat = {};
  (c.catalogue || []).forEach(x => { (parCat[x.categorie] = parCat[x.categorie] || []).push(x); });
  const deja = new Set((_ao.etat.perso || []).map(a => { try { return new URL(a.url).hostname; } catch (_) { return ''; } }));
  const sources = [['catalogue', 'Catalogue vérifié Larka']].concat(Object.entries(c.annuaires || {}).map(([k, v]) => [k, v.nom]));
  const entete = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
        <strong style="font-size:13.5px">${_aoIc('shield-check')} Trouver une API</strong>
        <select class="form-control" data-ao-source style="width:auto;min-width:240px">${sources.map(([k, n]) => `<option value="${_aoEsc(k)}"${_ao.source === k ? ' selected' : ''}>${_aoEsc(n)}</option>`).join('')}</select>
        <div style="flex:1"></div>
        <button type="button" class="btn btn-ghost btn-sm" data-ao="catalogue-fermer">${_aoIc('x')} Fermer</button>
      </div>`;
  if (_ao.source !== 'catalogue' && (c.annuaires || {})[_ao.source]) { _aoAnnuaire(z, entete, c.annuaires[_ao.source]); return; }
  z.innerHTML = `
    <div style="margin:4px 0 12px;padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--gray-bg)">
      ${entete}
      <ul style="margin:0 0 10px;padding-left:18px;font-size:12px;color:var(--text-mid);line-height:1.5">${(c.regles || []).map(r => `<li>${_aoEsc(r)}</li>`).join('')}</ul>
      ${Object.entries(parCat).map(([cat, l]) => `
        <div style="font-size:12px;font-weight:700;color:var(--navy);margin:8px 0 4px">${_aoEsc(cat)}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px">
          ${l.map(x => `<div style="border:1px solid var(--gray-border);border-radius:8px;padding:9px 11px;background:var(--card-bg);display:grid;gap:4px">
            <div style="display:flex;gap:6px;align-items:center"><strong style="font-size:13px">${_aoEsc(x.nom)}</strong><span style="font-size:11px;color:var(--gray-text)">${_aoEsc(x.editeur)}</span></div>
            <div style="font-size:12px;color:var(--text-mid)">${_aoEsc(x.description)}</div>
            <div style="font-size:11px;color:var(--gray-text)">${_aoIc(x.auth === 'aucune' ? 'lock-open' : 'key-round')} ${_aoEsc(x.cle)}${x.note ? ' ' + _aoEsc(x.note) : ''}</div>
            <code style="font-size:10.5px;word-break:break-all;color:var(--gray-text)">${_aoEsc(x.url)}</code>
            <div style="display:flex;gap:6px;align-items:center;margin-top:2px">
              <button type="button" class="btn btn-primary btn-sm" data-ao="catalogue-ajouter" data-id="${_aoEsc(x.id)}">${_aoIc('plus')} Ajouter</button>
              ${deja.has(x.hote) ? `<span style="font-size:11px;color:var(--chip-ok-fg)">${_aoIc('circle-check')} déjà ajoutée</span>` : ''}
              <a href="${_aoEsc(x.doc)}" target="_blank" rel="noopener noreferrer" style="font-size:11.5px;margin-left:auto">Documentation</a>
            </div></div>`).join('')}
        </div>`).join('')}
      ${(c.domaines || []).length ? `<div style="font-size:11.5px;color:var(--gray-text);margin-top:10px">Autres domaines permis par le Super Admin (« Autre API ») : ${(c.domaines || []).map(_aoEsc).join(', ')}</div>`
        : `<div style="font-size:11.5px;color:var(--gray-text);margin-top:10px">Aucun autre domaine n'est permis : une API hors catalogue demande d'abord au Super Admin de l'ajouter à sa liste blanche.</div>`}
    </div>`;
}

/** Source d'API (annuaire) : liste à parcourir par catégorie et par page ; des suggestions, pas des API de confiance. */
function _aoAnnuaire(z, entete, src) {
  let a = _ao.annuaire;
  if (!a || a.source !== _ao.source) {
    a = _ao.annuaire = { source: _ao.source, page: 1, categorie: '', q: '', r: null, erreur: '', charge: true };
    setTimeout(() => _aoAnnuaireCharger(), 0);
  }
  const r = a.r;
  z.innerHTML = `
    <div style="margin:4px 0 12px;padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--gray-bg)">
      ${entete}
      <div style="font-size:12px;color:var(--text-mid);margin-bottom:8px"><span data-ao-an-aide></span>
        <span style="color:var(--gray-text)">${_aoIc('shield-exclamation-point')} Liste <strong>non vérifiée par Larka</strong> : elle sert à trouver une API ; la fiche préremplit le formulaire, puis les règles habituelles s'appliquent.</span></div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
        ${r && r.categories && r.categories.length ? `<select class="form-control" data-ao-an-cat style="width:auto;min-width:220px"><option value="">Toutes les catégories</option></select>` : ''}
        <input class="form-control" data-ao-an-q placeholder="Filtrer (facultatif)" style="width:220px">
        <span style="font-size:12px;color:var(--gray-text)" data-ao-an-total></span>
      </div>
      <div data-ao-an-res></div>
      <div data-ao-an-pages style="display:flex;gap:8px;align-items:center;justify-content:center;margin-top:10px"></div>
    </div>`;
  z.querySelector('[data-ao-an-aide]').textContent = src.aide + ' ';
  const sel = z.querySelector('[data-ao-an-cat]');
  if (sel) {
    r.categories.forEach(c => { const o = document.createElement('option'); o.value = c.nom; o.textContent = c.nom + ' (' + c.n + ')'; sel.appendChild(o); });
    sel.value = a.categorie;
    sel.addEventListener('change', () => { a.categorie = sel.value; a.page = 1; _aoAnnuaireCharger(); });
  }
  const champ = z.querySelector('[data-ao-an-q]');
  champ.value = a.q;
  let minuteur = null;
  const filtrer = () => { clearTimeout(minuteur); if (champ.value.trim() === a.q) return; a.q = champ.value.trim(); a.page = 1; _aoAnnuaireCharger(true); };
  champ.addEventListener('input', () => { clearTimeout(minuteur); minuteur = setTimeout(filtrer, 450); });
  champ.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); filtrer(); } });
  if (a.focus) { champ.focus(); champ.setSelectionRange(champ.value.length, champ.value.length); a.focus = false; }
  const res = z.querySelector('[data-ao-an-res]');
  if (a.charge && !r) { res.textContent = 'Chargement de la liste…'; return; }
  if (a.erreur) { res.style.color = 'var(--red)'; res.textContent = a.erreur; return; }
  if (!r) return;
  z.querySelector('[data-ao-an-total]').textContent = (a.charge ? 'Chargement… ' : '') + r.total + ' API' + (a.categorie || a.q ? ' trouvée' + (r.total > 1 ? 's' : '') : '');
  if (!r.resultats.length) { res.textContent = 'Aucune API' + (a.q ? ' pour « ' + a.q + ' »' : '') + '.'; return; }
  res.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:8px' + (a.charge ? ';opacity:.55' : '');
  const auths = { cle_entete: 'Clé (en-tête)', cle_parametre: 'Clé (adresse)', bearer: 'Jeton', basic: 'Identifiant + mot de passe', oauth2: 'OAuth 2' };
  r.resultats.forEach((x, i) => {
    const d = document.createElement('div');
    d.style.cssText = 'border:1px solid var(--gray-border);border-radius:8px;padding:9px 11px;background:var(--card-bg);display:grid;gap:4px;align-content:start';
    d.innerHTML = `<div><strong style="font-size:13px" data-t="nom"></strong> <span style="font-size:11px;color:var(--gray-text)" data-t="editeur"></span></div>
      <div style="font-size:12px;color:var(--text-mid);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden" data-t="description"></div>
      <div style="font-size:11px;color:var(--gray-text)" data-t="acces"></div>
      <code style="font-size:10.5px;word-break:break-all;color:var(--gray-text)" data-t="url"></code>
      <div style="font-size:11px" data-t="etat"></div>
      <div style="display:flex;gap:6px;align-items:center;margin-top:2px">
        <button type="button" class="btn btn-sm" data-ao="annuaire-preparer" data-i="${i}">${_aoIc('arrow-right')} Préparer</button>
        ${x.doc ? '<a target="_blank" rel="noopener noreferrer" style="font-size:11.5px;margin-left:auto" data-t="doc">Documentation</a>' : ''}</div>`;
    const txt = { nom: x.nom, editeur: x.editeur, description: x.description,
                  acces: [x.categories && x.categories.length ? x.categories.join(', ') : '', x.acces, x.auth_connue ? auths[x.auth_connue] : ''].filter(Boolean).join(' · '),
                  url: x.url || (x.spec ? 'adresse lue dans la description OpenAPI' : 'adresse à compléter') };
    Object.entries(txt).forEach(([k, v]) => { d.querySelector(`[data-t="${k}"]`).textContent = v || ''; });
    const et = d.querySelector('[data-t="etat"]');
    et.style.color = x.autorise ? 'var(--chip-ok-fg)' : 'var(--orange,#b45309)';
    et.textContent = x.catalogue ? '✓ Domaine du catalogue vérifié' : (x.autorise ? '✓ Domaine autorisé par le Super Admin' : (x.refus ? 'Domaine non autorisé : à demander au Super Admin' : ''));
    if (x.refus) et.title = x.refus;
    const lien = d.querySelector('[data-t="doc"]');
    if (lien) lien.href = x.doc;
    res.appendChild(d);
  });
  const pg = z.querySelector('[data-ao-an-pages]');
  if (r.pages > 1) {
    pg.innerHTML = `<button type="button" class="btn btn-sm" data-ao="annuaire-page" data-p="${r.page - 1}"${r.page <= 1 ? ' disabled' : ''}>${_aoIc('chevron-left')} Précédente</button>
      <span style="font-size:12.5px;color:var(--text-mid)">Page <strong>${r.page}</strong> / ${r.pages}</span>
      <button type="button" class="btn btn-sm" data-ao="annuaire-page" data-p="${r.page + 1}"${r.page >= r.pages ? ' disabled' : ''}>Suivante ${_aoIc('chevron-right')}</button>`;
  }
}

let _aoAnnuaireJeton = 0;
async function _aoAnnuaireCharger(garderFocus) {
  const a = _ao.annuaire;
  if (!a) return;
  const jeton = ++_aoAnnuaireJeton;
  a.charge = true; a.erreur = ''; a.focus = !!garderFocus;
  if (_ao.voirCatalogue && a.r && !garderFocus) _aoDessiner();
  try {
    const r = await _aoAppel('org_api_annuaire&source=' + encodeURIComponent(a.source) + '&page=' + a.page
      + '&categorie=' + encodeURIComponent(a.categorie) + '&q=' + encodeURIComponent(a.q));
    if (jeton !== _aoAnnuaireJeton) return;
    a.r = r; a.page = r.page;
  } catch (e) { if (jeton !== _aoAnnuaireJeton) return; a.erreur = e.message; a.r = null; }
  a.charge = false; a.focus = !!garderFocus;
  if (_ao.voirCatalogue) _aoDessiner();
}

async function _aoAnnuairePreparer(i) {
  const a = _ao.annuaire;
  let x = a && a.r && a.r.resultats[i];
  if (!x) return;
  const src = ((_ao.catalogue || {}).annuaires || {})[x.source] || {};
  if (src.format !== 'udata') {
    try { x = (await _aoAppel('org_api_annuaire_detail&source=' + encodeURIComponent(x.source) + '&id=' + encodeURIComponent(x.id))).api; }
    catch (e) { _aoToast(e.message, 'error'); return; }
  }
  _ao.edition = { id: '', annuaire: x };
  _ao.voirCatalogue = false;
  _aoDessiner();
}

/** Demande au Super Admin d'autoriser le domaine de l'API saisie. */
async function _aoDemanderDomaine(b) {
  const form = b.closest('form');
  if (!form) return;
  const v = n => form.elements[n] ? form.elements[n].value : '';
  const motif = (form.querySelector('[data-ao-motif]') || {}).value || '';
  b.disabled = true;
  try {
    const r = await _aoAppel('org_api_demande_domaine', { url: v('url'), nom: v('nom'), motif });
    _aoToast(r.message, 'success');
  } catch (e) { _aoToast(e.message, 'error'); }
  b.disabled = false;
  _aoRisques(form);
}

/** Risques de la configuration saisie : demandés au serveur, affichés sous le formulaire. */
let _aoRisquesMinuteur = null;
function _aoRisquesPlus(form) {
  clearTimeout(_aoRisquesMinuteur);
  _aoRisquesMinuteur = setTimeout(() => _aoRisques(form), 350);
}
async function _aoRisques(form) {
  const zone = form && form.querySelector('[data-ao-risques]');
  if (!zone) return;
  const v = n => form.elements[n] ? form.elements[n].value : '';
  if (!v('url').trim()) { zone.innerHTML = ''; form._aoRequis = false; return; }
  let r;
  try { r = await _aoAppel('org_api_risques', { donnees: { id: _ao.edition && _ao.edition.id || '', url: v('url'), url_demo: v('url_demo'), token_url: v('token_url'), auth: v('auth'), nom_cle: v('nom_cle') } }); }
  catch (e) { zone.textContent = e.message; return; }
  const coul = { eleve: 'var(--red)', moyen: 'var(--orange,#b45309)', faible: 'var(--gray-text)' };
  const lib = { eleve: 'Risque élevé', moyen: 'Risque moyen', faible: 'À savoir' };
  form._aoRequis = !!r.requis && !r.deja_acceptes;
  zone.innerHTML = `
    <div style="padding:12px 14px;border:1px solid ${r.refus.length ? 'var(--red)' : (r.requis ? 'var(--orange,#b45309)' : 'var(--gray-border)')};border-radius:10px;display:grid;gap:8px">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <strong style="font-size:13px">${_aoIc('shield')} Sécurité de cette API</strong>
        ${r.catalogue ? `<span class="badge badge-green" style="font-size:10.5px">${_aoIc('shield-check')} Catalogue vérifié</span> <span style="font-size:11.5px;color:var(--gray-text)" data-ao-r-cat></span>`
                      : `<span class="badge badge-orange" style="font-size:10.5px">${_aoIc('shield-exclamation-point')} Hors catalogue</span>`}
      </div>
      <div data-ao-r-refus style="font-size:12.5px;color:var(--red)"></div>
      <ul data-ao-r-liste style="margin:0;padding-left:0;list-style:none;display:grid;gap:6px"></ul>
      ${r.requis && !r.refus.length ? (r.deja_acceptes
        ? `<div style="font-size:12px;color:var(--chip-ok-fg)">${_aoIc('circle-check')} Risques déjà acceptés pour cette configuration.</div>`
        : `<label style="font-size:12.5px;display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:8px;background:var(--gray-bg)">
            <input type="checkbox" name="accepter_risques" style="margin-top:2px">
            <span><strong>J'ai pris connaissance de ces risques et je les accepte</strong> pour cette API. L'acceptation est enregistrée à mon nom ;
            changer d'adresse ou d'authentification la redemandera.</span></label>`) : ''}
      ${r.a_demander ? `<div data-ao-r-demande style="font-size:12.5px;padding:10px 12px;border-radius:8px;background:var(--gray-bg);display:grid;gap:8px"></div>` : ''}
    </div>`;
  zone.querySelector('[data-ao-r-refus]').textContent = (r.refus || []).join(' ');
  const dem = zone.querySelector('[data-ao-r-demande]');
  if (dem) {
    if (r.demande) {
      dem.innerHTML = `<div>${_aoIc('clock')} <strong>Demande envoyée</strong> <span data-t></span> — en attente du Super Admin. Une fois le domaine autorisé, rouvrez ce formulaire : la case pour accepter les risques apparaîtra.</div>`;
      dem.querySelector('[data-t]').textContent = 'le ' + r.demande.le + ' par ' + r.demande.par;
    } else {
      dem.innerHTML = `<div>${_aoIc('lock')} <strong>Pas encore de case à cocher</strong> : « <span data-t></span> » doit d'abord être autorisé par le Super Admin, seul à pouvoir ouvrir un nouveau domaine. Vous pouvez le lui demander.</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap"><input class="form-control" data-ao-motif maxlength="300" placeholder="Pourquoi cette API ? (facultatif)" style="flex:1;min-width:220px">
        <button type="button" class="btn btn-sm btn-primary" data-ao="demander-domaine">${_aoIc('mail')} Demander l'autorisation</button></div>`;
      dem.querySelector('[data-t]').textContent = r.a_demander;
    }
  }
  if (r.catalogue) zone.querySelector('[data-ao-r-cat]').textContent = r.catalogue.nom;
  const ul = zone.querySelector('[data-ao-r-liste]');
  (r.risques || []).forEach(x => {
    const li = document.createElement('li');
    li.style.cssText = 'font-size:12px;line-height:1.45;padding-left:10px;border-left:3px solid ' + coul[x.niveau];
    const t = document.createElement('strong'); t.textContent = lib[x.niveau] + ' — ' + x.titre;
    const d = document.createElement('div'); d.style.color = 'var(--text-mid)'; d.textContent = x.detail;
    li.append(t, d); ul.appendChild(li);
  });
}

function _aoPersoForm(f) {
  const d = _ao.etat;
  const cat = _ao.edition.catalogue || null;
  const ann = _ao.edition.annuaire || null;
  const a = _ao.edition.id ? (d.perso || []).find(x => x.id === _ao.edition.id) || {}
    : (cat ? { nom: cat.nom, url: cat.url, chemin_test: cat.chemin_test, auth: cat.auth, nom_cle: cat.nom_cle || '', actif: true, mode: 'reel' }
      : (ann ? { nom: (ann.nom || '').slice(0, 80), url: ann.url || '', chemin_test: ann.chemin_test || '', auth: ann.auth || 'aucune', nom_cle: ann.nom_cle || '', token_url: ann.token_url || '', actif: true, mode: 'reel' }
        : { auth: 'aucune', actif: true }));
  const opts = Object.entries(d.auths).map(([k, v]) => `<option value="${_aoEsc(k)}"${(a.auth || 'aucune') === k ? ' selected' : ''}>${_aoEsc(v)}</option>`).join('');
  const champ = (nom, lib, aide, attrs) => `<label class="form-label" data-ao-champ="${nom}">${lib}
      <input class="form-control" style="display:block;width:100%;box-sizing:border-box;margin-top:4px" name="${nom}" ${attrs || ''}>
      ${aide ? `<span style="display:block;font-size:11px;color:var(--gray-text);font-weight:400;margin-top:2px">${aide}</span>` : ''}</label>`;
  f.innerHTML = `
    <form data-ao-perso style="margin-top:14px;padding:14px;border:1px dashed var(--gray-border);border-radius:10px;display:grid;gap:10px" autocomplete="off">
      <h4 style="margin:0;font-size:14px">${a.id ? 'Modifier l\'API' : 'Nouvelle API'}</h4>
      ${ann ? `<div style="font-size:12px;padding:8px 10px;border-radius:8px;background:var(--gray-bg)" data-ao-ann-note></div>` : ''}
      ${cat && cat.page_modele ? `<div style="font-size:12px;color:var(--chip-ok-fg)">${_aoIc('file-text')} Une page prête à l'emploi sera créée avec l'API : <span data-ao-cat-page></span></div>` : ''}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px">
        ${champ('nom', 'Nom *', '', 'maxlength="80" required')}
        ${champ('url', 'Adresse de l\'API (site) *', 'https://api.exemple.fr/v1', 'maxlength="500" required')}
        ${champ('url_demo', 'Adresse de démo', 'Facultative : l\'adresse de test (sandbox) de l\'API. Utilisée tant que l\'API est en mode démo.', 'maxlength="500"')}
        <label class="form-label">Mode
          <select class="form-control" style="display:block;width:100%;box-sizing:border-box;margin-top:4px" name="mode">
            <option value="demo"${(a.mode || 'demo') !== 'reel' ? ' selected' : ''}>Démo (adresse de démo si renseignée)</option>
            <option value="reel"${a.mode === 'reel' ? ' selected' : ''}>Réel (adresse de l'API)</option>
          </select></label>
        ${champ('chemin_test', 'Chemin d\'essai', 'Facultatif : appelé par « Essayer » (ex. /status). Vide : l\'adresse elle-même.', 'maxlength="300"')}
        <label class="form-label">Authentification
          <select class="form-control" style="display:block;width:100%;box-sizing:border-box;margin-top:4px" name="auth" data-ao="perso-auth">${opts}</select></label>
        ${champ('nom_cle', 'Nom de la clé', 'En-tête (X-API-Key…) ou paramètre de l\'adresse (api_key…).', 'maxlength="60"')}
        ${champ('client_id', 'Identifiant client', 'OAuth 2 : client_id. Basic : identifiant.', 'maxlength="300"')}
        <label class="form-label" data-ao-champ="secret"><span data-ao-lib-secret>Clé / secret</span> ${a.secret_defini ? '<span style="color:var(--chip-ok-fg)">(enregistré)</span>' : ''}
          <input class="form-control" style="display:block;width:100%;box-sizing:border-box;margin-top:4px" type="password" name="secret" autocomplete="new-password" placeholder="${a.secret_defini ? 'inchangé si vide' : ''}"></label>
        ${champ('token_url', 'Adresse du jeton OAuth *', 'https://auth.exemple.fr/oauth/token', 'maxlength="500"')}
        ${champ('scope', 'Portée (scope)', 'Facultative.', 'maxlength="200"')}
      </div>
      <label class="form-label">Notes
        <textarea class="form-control" name="notes" rows="2" maxlength="1000" style="display:block;width:100%;box-sizing:border-box;margin-top:4px"></textarea></label>
      <div style="display:flex;gap:18px;flex-wrap:wrap;font-size:13px">
        <label><input type="checkbox" name="actif"${a.actif !== false ? ' checked' : ''}> Active</label>
        <label><input type="checkbox" name="page_active"${a.page_active !== false ? ' checked' : ''}> Page dans le menu</label>
        <span style="color:var(--gray-text)" title="Les adresses http:// sont refusées ; le certificat est toujours vérifié">${_aoIc('lock-keyhole')} HTTPS et certificat vérifiés (toujours)</span>
        ${a.secret_defini ? '<label><input type="checkbox" name="secret_effacer"> Effacer le secret enregistré</label>' : ''}
      </div>
      <div data-ao-risques></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button type="button" class="btn btn-primary btn-sm" data-ao="perso-enregistrer">${_aoIc('save')} Enregistrer</button>
        <button type="button" class="btn btn-sm" data-ao="perso-annuler">Annuler</button>
      </div>
    </form>`;
  const form = f.querySelector('[data-ao-perso]');
  ['nom', 'url', 'url_demo', 'chemin_test', 'nom_cle', 'client_id', 'token_url', 'scope', 'notes'].forEach(k => { form.elements[k].value = a[k] || ''; });
  const note = form.querySelector('[data-ao-ann-note]');
  if (note) note.textContent = 'Préremplie depuis la source « ' + (((_ao.catalogue || {}).annuaires || {})[ann.source] || {}).nom + ' » : vérifiez l\'adresse et l\'authentification dans la documentation du service. '
    + (ann.acces ? 'Accès : ' + ann.acces + '. ' : '') + (ann.url ? '' : 'Adresse non fournie par l\'annuaire : à compléter.')
    + (ann.page ? ' Une page « ' + ann.page.titre + ' » (tableau, chiffres clés' + (ann.page.blocs.some(x => x.type === 'graphique') ? ', graphique' : '') + ') a été préparée à partir des champs du jeu de données : elle sera installée à l\'enregistrement.' : '');
  const cp = form.querySelector('[data-ao-cat-page]');
  if (cp) cp.textContent = '« ' + cat.page_modele + ' ».';
  _aoPersoChamps(form);
  form.addEventListener('input', ev => { if (['url', 'url_demo', 'token_url', 'nom_cle'].includes(ev.target.name)) _aoRisquesPlus(form); });
  form.addEventListener('change', ev => { if (ev.target.name === 'auth') _aoRisquesPlus(form); });
  _aoRisques(form);
  form.elements.nom.focus();
}

/** Champs utiles selon l'authentification choisie. */
function _aoPersoChamps(form) {
  const auth = form.elements.auth.value;
  const voir = (n, oui) => { const l = form.querySelector(`[data-ao-champ="${n}"]`); if (l) l.style.display = oui ? '' : 'none'; };
  voir('nom_cle', auth === 'cle_entete' || auth === 'cle_parametre');
  voir('client_id', auth === 'basic' || auth === 'oauth2');
  voir('secret', auth !== 'aucune');
  voir('token_url', auth === 'oauth2');
  voir('scope', auth === 'oauth2');
  const lib = form.querySelector('[data-ao-lib-secret]');
  if (lib) lib.textContent = { cle_entete: 'Clé', cle_parametre: 'Clé', bearer: 'Jeton', basic: 'Mot de passe', oauth2: 'Secret client' }[auth] || 'Clé / secret';
  if (!form.elements.nom_cle.value && (auth === 'cle_entete' || auth === 'cle_parametre')) form.elements.nom_cle.placeholder = auth === 'cle_entete' ? 'X-API-Key' : 'api_key';
}

async function _aoPersoEnregistrer() {
  const form = document.querySelector('[data-ao-perso]');
  if (!form) return;
  const v = n => form.elements[n] ? form.elements[n].value : '';
  const c = n => !!(form.elements[n] && form.elements[n].checked);
  const donnees = {
    id: _ao.edition.id || '', nom: v('nom'), url: v('url'), url_demo: v('url_demo'), mode: v('mode'), page_active: c('page_active'),
    chemin_test: v('chemin_test'), auth: v('auth'),
    nom_cle: v('nom_cle'), client_id: v('client_id'), secret: v('secret'), token_url: v('token_url'), scope: v('scope'),
    notes: v('notes'), actif: c('actif'), secret_effacer: c('secret_effacer'), accepter_risques: c('accepter_risques'),
    catalogue: (_ao.edition && _ao.edition.catalogue && _ao.edition.catalogue.id) || '',
  };
  if (form._aoRequis && !donnees.accepter_risques) { _aoToast('Lisez les risques sous le formulaire et cochez « J\'ai pris connaissance de ces risques ».', 'error'); return; }
  try {
    const avant = new Set((_ao.etat.perso || []).map(x => x.id));
    const pageGeneree = !(_ao.edition && _ao.edition.id) && _ao.edition && _ao.edition.annuaire && _ao.edition.annuaire.page;
    let r = await _aoAppel('org_api', { famille: 'perso', donnees });
    _aoToast(r.message, 'success');
    if (pageGeneree) {
      // Page générée depuis les champs du jeu de données : installée sur la nouvelle API.
      const nouvelle = (r.perso || []).find(x => !avant.has(x.id));
      if (nouvelle) {
        try { r = await _aoAppel('org_api', { famille: 'page', id: nouvelle.id, page: pageGeneree }); _aoToast('Page « ' + pageGeneree.titre + ' » installée : elle est dans le menu.', 'success'); }
        catch (e) { _aoToast('API enregistrée, mais la page n\'a pas pu être installée : ' + e.message, 'error'); }
      }
    }
    _ao.etat = r;
    if (_ao.edition && _ao.edition.id) delete _ao.tests[_ao.edition.id];
    _ao.edition = null;
    _aoDessiner();
    if (typeof LarkaApiPages !== 'undefined') LarkaApiPages.recharger();
  } catch (e) { _aoToast(e.message, 'error'); }
}

// ── Modules qui veulent appeler une API (autorisation donnée un par un) ─────
function _aoModulesHtml(a, d) {
  const mods = ((d.modules || {})[a.id]) || [];
  const orphelins = Object.keys(a.modules_autorises || {}).filter(m => !mods.some(x => x.module === m));
  if (!mods.length && !orphelins.length) return '';
  const roles = x => [...new Set((x.pages || []).flatMap(p => p.roles || []))];
  const bouton = (q, x, texte, cls) => `<button type="button" class="btn btn-sm ${cls}" style="padding:1px 8px;font-size:11px" data-ao="${q}" data-id="${_aoEsc(a.id)}" data-module="${_aoEsc(x)}">${texte}</button>`;
  return `<div style="margin-top:6px;font-size:11.5px;display:grid;gap:3px">
    ${mods.map(x => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
      ${_aoIc('puzzle')} <strong>${_aoEsc(x.nom)}</strong>
      <span style="color:var(--gray-text)">${_aoEsc((x.methodes || []).join('/'))} · ${_aoEsc(roles(x).join(', '))}</span>
      ${x.etat === 'autorise'
        ? `<span style="color:var(--chip-ok-fg)">${_aoIc('circle-check')} autorisé</span>${bouton('module-retirer', x.module, 'Retirer', 'btn-ghost')}`
        : `<span style="color:var(--orange,#b45309)">${x.etat === 'a_renouveler' ? 'a changé depuis son autorisation' : 'veut l\'utiliser'}</span>${bouton('module-autoriser', x.module, 'Autoriser…', 'btn-primary')}`}
    </div>`).join('')}
    ${orphelins.map(m => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:var(--gray-text)">
      ${_aoIc('puzzle')} ${_aoEsc(m)} — autorisé, module absent ou inactif ${bouton('module-retirer', m, 'Retirer', 'btn-ghost')}</div>`).join('')}
  </div>`;
}

async function _aoModule(id, module, accorder) {
  const a = (_ao.etat.perso || []).find(x => x.id === id);
  const x = (((_ao.etat.modules || {})[id]) || []).find(y => y.module === module);
  if (accorder) {
    const pages = x ? (x.pages || []).map(p => `${p.titre} (${(p.roles || []).join(', ')})`).join(' ; ') : '';
    const ecrit = x && (x.methodes || []).includes('POST');
    if (!window.confirm(`Autoriser le module « ${x ? x.nom : module} » à appeler « ${a ? a.nom : id} » avec la clé de l'API ?\n\n`
      + `Requêtes : ${x ? x.methodes.join(', ') : '?'}${ecrit ? ' — POST : le module ENVOIE des données à ce service' : ' (lecture)'}\n`
      + `Pages : ${pages}\n\nLes comptes de ces rôles pourront s'en servir (sans voir la clé). Si une mise à jour du module change `
      + `ses requêtes, ses variables ou ses rôles, il faudra l'autoriser de nouveau.`)) return;
  } else if (!window.confirm(`Retirer au module « ${x ? x.nom : module} » l'accès à « ${a ? a.nom : id} » ?`)) return;
  try {
    const r = await _aoAppel('org_api', { famille: 'module', id, module, accorder });
    _aoToast(r.message, 'success');
    _ao.etat = r;
    _aoDessiner();
  } catch (e) { _aoToast(e.message, 'error'); }
}

async function _aoPersoSupprimer(id) {
  const a = (_ao.etat.perso || []).find(x => x.id === id);
  if (!a || !window.confirm(`Supprimer l'API « ${a.nom} » et ses identifiants ?`)) return;
  try {
    const r = await _aoAppel('org_api', { famille: 'perso', supprimer: id });
    _aoToast(r.message, 'success');
    _ao.etat = r;
    _ao.edition = null;
    _ao.pageEd = null;
    _aoDessiner();
    if (typeof LarkaApiPages !== 'undefined') LarkaApiPages.recharger();
  } catch (e) { _aoToast(e.message, 'error'); }
}

async function _aoTester(famille, id, bouton) {
  if (bouton) { bouton.disabled = true; bouton.dataset.texte = bouton.innerHTML; bouton.innerHTML = 'Essai…'; }
  let r;
  try {
    r = await _aoAppel('org_api_tester', { famille, id });
  } catch (e) {
    r = { ok: false, etapes: [{ etape: 'Essai', ok: false, message: e.message }] };
  }
  const detail = (r.etapes || []).map(x => `${x.etape} : ${x.message}${x.ms ? ' (' + x.ms + ' ms)' : ''}`).join(' · ');
  if (famille === 'perso') {
    _ao.tests[id] = { ok: r.ok, detail, le: 'à l\'instant' };
    _aoDessiner();
  } else {
    const out = document.querySelector('[data-ao-test]');
    if (out) {
      out.innerHTML = `<span style="color:${r.ok ? 'var(--chip-ok-fg)' : 'var(--red)'}">${_aoIc(r.ok ? 'circle-check' : 'circle-x')} ${r.ok ? 'Réussi' : 'Échec'}</span> — <span data-ao-test-detail></span>`;
      out.querySelector('[data-ao-test-detail]').textContent = detail;
    }
    if (bouton) { bouton.disabled = false; bouton.innerHTML = bouton.dataset.texte; }
  }
}

// ── Chorus Pro et Légifrance (PISTE) ─────────────────────────────────────────
// Mêmes sections, mêmes champs et mêmes explications que dans l'ancienne
// Configuration → Serveur ; elles s'appliquent désormais à l'organisation.
// TLS et bundle CA : modifiables par l'exploitant du serveur seulement.
function _aoChamp(n, label, val, desc, exemple, opts = {}) {
  const secret = !!opts.secret;
  return `<div class="srv-field">
      <div class="srv-label">${label}${secret && opts.defini ? ' <span class="srv-envbadge srv-envbadge-ok">' + _aoIc('lock-keyhole') + ' Enregistré (chiffré)</span>' : ''}</div>
      ${desc ? `<div class="srv-desc">${desc}</div>` : ''}
      ${exemple ? `<code class="srv-ex">ex : ${_aoEsc(exemple)}</code>` : ''}
      <input class="form-control" name="${n}" type="${secret ? 'password' : 'text'}" ${secret ? 'autocomplete="new-password"' : ''} style="font-family:monospace"
        placeholder="${_aoEsc(secret ? (opts.defini ? '•••••••• (laisser vide pour conserver)' : '') : (opts.placeholder || ''))}" data-ao-val="${_aoEsc(secret ? '' : String(val ?? ''))}">
    </div>`;
}
function _aoInter(n, label, val, desc) {
  return `<div class="srv-field">
      <div class="srv-label">${label}</div>
      ${desc ? `<div class="srv-desc">${desc}</div>` : ''}
      <div class="srv-toggle"><input type="checkbox" id="ao_${n}" name="${n}"${val ? ' checked' : ''}>
        <label for="ao_${n}" data-ao-inter>${val ? _aoIc('circle-check') + ' Activé' : _aoIc('square') + ' Désactivé'}</label></div>
    </div>`;
}
function _aoListe(n, label, val, options, desc) {
  return `<div class="srv-field">
      <div class="srv-label">${label}</div>
      ${desc ? `<div class="srv-desc">${desc}</div>` : ''}
      <select class="form-control" name="${n}" style="font-family:monospace">${options.map(o => `<option value="${o}"${val === o ? ' selected' : ''}>${o}</option>`).join('')}</select>
    </div>`;
}

function _aoPiste(z, famille) {
  const d = _ao.etat[famille];
  const c = d.config, s = d.serveur;
  const expl = !!_ao.etat.exploitant;
  const estChorus = famille === 'chorus';
  const nom = estChorus ? 'Chorus Pro' : 'Légifrance';
  const etatServeur = s.s_applique
    ? `Configuration du serveur (config.json) : ${s.configure ? (s.actif ? 'active' : 'inactive') + ', ' + _aoEsc(s.environnement) : 'non renseignée'}.`
    : 'La configuration du serveur n\'est pas rattachée à cette organisation.';
  const peutReprendre = !c.utiliser && s.s_applique && s.configure;
  const tlsVal = c.tls_verify === null || c.tls_verify === undefined ? true : c.tls_verify;
  const tls = expl
    ? `<div class="srv-grid" style="margin-top:14px">
        ${_aoInter('tls_verify', 'Vérification TLS', tlsVal, estChorus ? 'À laisser activée. Ne la désactivez qu’en test derrière un proxy à certificat privé.' : 'Recommandé : laisse activé en production. Désactive seulement pour tester un proxy ou certificat auto-signé.')}
        ${_aoChamp('ca_bundle_path', estChorus ? 'Chemin bundle CA' : 'Chemin bundle CA / certificat racine', c.ca_bundle_path, estChorus ? 'Optionnel. Fichier .pem si la chaîne TLS est interceptée ou privée.' : 'Optionnel. Chemin vers un fichier .pem approuvé par ton serveur PHP/cURL si la chaîne TLS est interceptée ou privée.', '/etc/ssl/certs/ca-certificates.crt')}
      </div>`
    : `<div class="srv-alert srv-alert-info" style="margin-top:14px">${_aoIc('info')} <span>Vérification TLS et bundle CA : réglages du serveur, tenus par son exploitant.</span></div>`;

  const corps = estChorus ? `
      <div class="srv-section-title">${_aoIc('file-text')} Chorus Pro (factures publiques)</div>
      <div class="srv-alert srv-alert-info" style="margin-bottom:12px">${_aoIc('flask-conical')} <span><strong>Préversion.</strong> L’écran Chorus Pro suit la documentation publique de l’API mais n’a pas encore été validé sur le vrai Chorus Pro. Faites vos essais en <strong>sandbox</strong>.</span></div>
      <div class="srv-grid">
        ${_aoInter('actif', 'Service activé', c.actif, 'Active le proxy backend vers l’API Chorus Pro (via PISTE). Réservé aux administrateurs et gestionnaires.')}
        ${_aoListe('environnement', 'Environnement', c.environnement || 'sandbox', ['sandbox', 'production'], '<strong>sandbox</strong> : qualification PISTE. <strong>production</strong> : Chorus Pro réel. Les URLs sont déduites de ce choix.')}
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoChamp('client_id', 'Client ID PISTE', c.client_id, 'Identifiant de l’application PISTE abonnée à l’API Chorus Pro.', '060a8171-xxxx-xxxx-xxxx-xxxxxxxxxxxx')}
        ${_aoChamp('client_secret', 'Client Secret PISTE', '', 'Secret de l’application PISTE. Chiffré sur le serveur, jamais renvoyé à l’écran.', '', { secret: true, defini: c.client_secret_defini })}
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoChamp('technical_login', 'Login du compte technique', c.technical_login, 'Compte technique créé dans Chorus Pro (Espace « Raccordement EDI et API »), rattaché à la structure.', 'TECH_1_xxxx@exemple.fr')}
        ${_aoChamp('technical_password', 'Mot de passe du compte technique', '', 'Envoyé dans l’en-tête cpro-account. Chiffré sur le serveur, jamais renvoyé à l’écran.', '', { secret: true, defini: c.technical_password_defini })}
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoChamp('oauth_url', 'URL OAuth (optionnel)', c.oauth_url, 'Laisser vide : déduite de l’environnement.', 'https://sandbox-oauth.piste.gouv.fr/api/oauth/token')}
        ${_aoChamp('api_base_url', 'URL API de base (optionnel)', c.api_base_url, 'Laisser vide : déduite de l’environnement.', 'https://sandbox-api.piste.gouv.fr')}
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoChamp('allowed_domains', 'Domaines email autorisés', (c.allowed_domains || []).join(', '), 'Optionnel. Séparés par des virgules. Vide : tous les administrateurs et gestionnaires.', 'ville.fr, agglo.fr')}
        ${_aoInter('require_microsoft', 'Exiger une connexion Microsoft', c.require_microsoft, 'Restreint l’accès aux comptes connectés via Microsoft Entra ID.')}
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoChamp('id_utilisateur_courant', 'Identifiant utilisateur Chorus (optionnel)', c.id_utilisateur_courant || '', 'idUtilisateurCourant du compte technique. À renseigner seulement si Chorus Pro le réclame (téléchargement des PDF notamment).', '50467405')}
        ${_aoChamp('id_structure', 'Identifiant de la structure destinataire (optionnel)', c.id_structure || '', 'idDestinataire : limite les factures reçues à cette structure quand le compte technique en voit plusieurs.', '26073617')}
      </div>
      <div class="srv-alert srv-alert-warn" style="margin-top:14px">
        ${_aoIc('lock')} <span><strong>Larka ne fait que lire dans Chorus Pro.</strong> Le compte technique a les droits du gestionnaire principal de la structure (et de ses autres structures) : Larka refuse donc toute opération qui modifierait Chorus. Le traitement des factures (mise à disposition, rejet…) se fait dans Chorus Pro.</span>
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoInter('console_technique', 'Console technique', c.console_technique, 'Écran d’appel brut de l’API, pour le diagnostic. Désactivée par défaut. Lecture seule elle aussi : aucune opération ne peut modifier Chorus.')}
        ${_aoInter('ventilation_complete', 'Ventilation complète exigée', c.ventilation_complete, 'La somme des parts ventilées sur les interventions doit égaler le TTC de la facture.')}
      </div>
      ${tls}
      ${expl ? `<div class="srv-alert srv-alert-info" style="margin-top:14px">${_aoIc('info')} <span>Pour essayer sans compte PISTE : lancez <code>php api/outils/chorus-simulateur.php</code> sur le serveur, puis indiquez <code>http://127.0.0.1:8180/api/oauth/token</code> et <code>http://127.0.0.1:8180</code> comme URL (environnement sandbox), avec des identifiants quelconques.</span></div>` : ''}`
    : `
      <div class="srv-section-title">${_aoIc('scale')} Légifrance / France</div>
      <div class="srv-grid">
        ${_aoInter('actif', 'Service activé', c.actif, 'Active l’intégration backend vers l’API PISTE Légifrance.')}
        ${_aoListe('environnement', 'Environnement', c.environnement || 'sandbox', ['sandbox', 'production'], '<strong>sandbox</strong> : environnement de test PISTE. <strong>production</strong> : environnement réel.')}
        ${_aoChamp('scope', 'Scope OAuth', c.scope || 'openid', 'Scope transmis lors de la récupération du token OAuth2.', 'openid')}
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoChamp('client_id', 'Client ID', c.client_id, 'Identifiant d’application fourni par PISTE pour Légifrance.', '060a8171-xxxx-xxxx-xxxx-xxxxxxxxxxxx')}
        ${_aoChamp('client_secret', 'Client Secret', '', 'Secret d’application PISTE. Il reste côté serveur, chiffré, et n’est jamais réaffiché.', '', { secret: true, defini: c.client_secret_defini })}
      </div>
      <div class="srv-grid" style="margin-top:14px">
        ${_aoChamp('oauth_url', 'URL OAuth', c.oauth_url, 'Endpoint OAuth2 client credentials. Vide : déduite de l’environnement.', 'https://sandbox-oauth.piste.gouv.fr/api/oauth/token')}
        ${_aoChamp('api_base_url', 'URL API de base', c.api_base_url, 'Base URL de l’API Légifrance utilisée par le proxy backend. Vide : déduite de l’environnement.', 'https://sandbox-api.piste.gouv.fr/dila/legifrance/lf-engine-app')}
      </div>
      ${tls}
      <div class="srv-alert srv-alert-info" style="margin-top:14px">${_aoIc('info')} <span>Les URLs OAuth et API suivent automatiquement l’environnement sélectionné. Tu peux toujours les surcharger ensuite si besoin (adresses PISTE uniquement).</span></div>`;

  z.innerHTML = `
    <form data-ao-piste="${famille}" autocomplete="off">
      <div class="srv-section">
        ${corps}
      </div>
      <div class="srv-section" style="padding-top:14px">
        <div style="font-size:12.5px;color:var(--text-mid);line-height:1.6">
          <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" name="utiliser"${c.utiliser ? ' checked' : ''}> Utiliser cette configuration pour l'organisation</label>
          <div style="color:var(--gray-text);font-size:12px;margin-top:4px">${c.utiliser ? 'Configuration de l\'organisation' + (c.mise_a_jour ? ' — enregistrée le ' + _aoEsc(c.mise_a_jour) + (c.par ? ' par ' + _aoEsc(c.par) : '') : '') + '. ' : ''}${etatServeur}${c.utiliser ? '' : ' Elle s\'applique tant que la case n\'est pas cochée.'}</div>
          ${peutReprendre ? `<div style="margin-top:8px"><button type="button" class="btn btn-sm" data-ao="piste-reprendre" data-famille="${famille}">${_aoIc('download')} Reprendre ici la configuration du serveur</button> <span style="color:var(--gray-text);font-size:12px">(identifiants compris)</span></div>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:12px">
          <button type="button" class="btn btn-primary btn-sm" data-ao="piste-enregistrer" data-famille="${famille}">${_aoIc('save')} Enregistrer</button>
          <button type="button" class="btn btn-sm" data-ao="piste-tester" data-famille="${famille}">${_aoIc('play')} Tester la connexion (jeton PISTE)</button>
          ${c.utiliser || c.mise_a_jour ? `<button type="button" class="btn btn-sm" data-ao="piste-retirer" data-famille="${famille}">↺ Revenir à la configuration du serveur</button>` : ''}
          ${c.client_secret_defini ? '<label style="font-size:12px"><input type="checkbox" name="client_secret_effacer"> Effacer le secret client</label>' : ''}
          ${c.technical_password_defini ? '<label style="font-size:12px"><input type="checkbox" name="technical_password_effacer"> Effacer le mot de passe technique</label>' : ''}
        </div>
        <div data-ao-test style="font-size:12.5px;margin-top:8px"></div>
      </div>
    </form>`;
  // Valeurs posées par propriété (jamais dans le HTML).
  z.querySelectorAll('input[data-ao-val]').forEach(i => { i.value = i.dataset.aoVal; i.removeAttribute('data-ao-val'); });
}

async function _aoPisteEnregistrer(famille, corpsSpecial) {
  let corps = corpsSpecial;
  if (!corps) {
    const f = document.querySelector(`[data-ao-piste="${famille}"]`);
    const v = n => f.elements[n] ? f.elements[n].value : '';
    const c = n => !!(f.elements[n] && f.elements[n].checked);
    const donnees = { utiliser: c('utiliser'), actif: c('actif'), environnement: v('environnement'),
      client_id: v('client_id'), client_secret: v('client_secret'), client_secret_effacer: c('client_secret_effacer'),
      oauth_url: v('oauth_url'), api_base_url: v('api_base_url') };
    if (f.elements.tls_verify) { donnees.tls_verify = c('tls_verify'); donnees.ca_bundle_path = v('ca_bundle_path'); }
    if (famille === 'chorus') Object.assign(donnees, {
      technical_login: v('technical_login'), technical_password: v('technical_password'), technical_password_effacer: c('technical_password_effacer'),
      id_structure: v('id_structure'), id_utilisateur_courant: v('id_utilisateur_courant'), allowed_domains: v('allowed_domains'),
      require_microsoft: c('require_microsoft'), console_technique: c('console_technique'), ventilation_complete: c('ventilation_complete') });
    else donnees.scope = v('scope');
    corps = { famille, donnees };
  }
  try {
    const r = await _aoAppel('org_api', corps);
    _aoToast(r.message, 'success');
    _ao.etat = r;
    _aoDessiner();
  } catch (e) { _aoToast(e.message, 'error'); }
}

// ── Évènements (délégués) ────────────────────────────────────────────────────
function _aoClic(ev) {
  const b = ev.target.closest('[data-ao]');
  if (!b || b.tagName === 'SELECT') return;
  const q = b.dataset.ao;
  if (q === 'volet') { _ao.volet = b.dataset.volet; _ao.edition = null; _aoDessiner(); }
  else if (q === 'perso-nouvelle') { _ao.edition = { id: '' }; _ao.pageEd = null; _ao.voirCatalogue = false; _aoDessiner(); }
  else if (q === 'perso-catalogue') { _ao.voirCatalogue = true; _ao.edition = null; _ao.pageEd = null; _aoDessiner(); }
  else if (q === 'catalogue-fermer') { _ao.voirCatalogue = false; _aoDessiner(); }
  else if (q === 'demander-domaine') _aoDemanderDomaine(b);
  else if (q === 'annuaire-page') { if (_ao.annuaire) { _ao.annuaire.page = Math.max(1, Number(b.dataset.p) || 1); _aoAnnuaireCharger(); const z = document.querySelector('[data-ao-catalogue]'); if (z) z.scrollIntoView({ block: 'start', behavior: 'smooth' }); } }
  else if (q === 'annuaire-preparer') _aoAnnuairePreparer(Number(b.dataset.i));
  else if (q === 'catalogue-ajouter') {
    const x = ((_ao.catalogue || {}).catalogue || []).find(y => y.id === b.dataset.id);
    if (x) { _ao.edition = { id: '', catalogue: x }; _ao.voirCatalogue = false; _ao.pageEd = null; _aoDessiner(); }
  }
  else if (q === 'perso-modifier') { _ao.edition = { id: b.dataset.id }; _aoDessiner(); }
  else if (q === 'perso-annuler') { _ao.edition = null; _aoDessiner(); }
  else if (q === 'perso-enregistrer') _aoPersoEnregistrer();
  else if (q === 'perso-supprimer') _aoPersoSupprimer(b.dataset.id);
  else if (q === 'module-autoriser' || q === 'module-retirer') _aoModule(b.dataset.id, b.dataset.module, q === 'module-autoriser');
  else if (q === 'perso-tester') _aoTester('perso', b.dataset.id, b);
  else if (q === 'page-editer') { _ao.pageEd = { id: b.dataset.id }; _ao.edition = null; _aoDessiner(); }
  else if (q === 'page-fermer') { _ao.pageEd = null; _aoDessiner(); }
  else if (q === 'page-enregistrer') _aoPageEnregistrer(false);
  else if (q === 'page-regenerer') _aoPageEnregistrer(true);
  else if (q === 'page-ouvrir') {
    const id = _ao.pageEd.id;
    _aoPageEnregistrer(false).then(ok => { if (ok && typeof LarkaApiPages !== 'undefined') LarkaApiPages.ouvrir(id); });
  }
  else if (q === 'piste-enregistrer') _aoPisteEnregistrer(b.dataset.famille);
  else if (q === 'piste-tester') _aoTester(b.dataset.famille, undefined, b);
  else if (q === 'piste-retirer') {
    if (window.confirm('Retirer la configuration propre à cette organisation ? Ses identifiants seront effacés.')) _aoPisteEnregistrer(b.dataset.famille, { famille: b.dataset.famille, reinitialiser: true });
  }
  else if (q === 'piste-reprendre') _aoPisteEnregistrer(b.dataset.famille, { famille: b.dataset.famille, reprendre_serveur: true });
}
function _aoChangement(ev) {
  if (ev.target.matches('[data-ao="perso-auth"]')) _aoPersoChamps(ev.target.form);
  if (ev.target.matches('[data-ao-source]')) { _ao.source = ev.target.value; _aoDessiner(); return; }
  if (ev.target.matches('.srv-toggle input[type=checkbox]')) {
    const l = ev.target.parentElement.querySelector('[data-ao-inter]');
    if (l) l.innerHTML = ev.target.checked ? _aoIc('circle-check') + ' Activé' : _aoIc('square') + ' Désactivé';
  }
}

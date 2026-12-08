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
 * Larka — Page : Super Admin → API & intégrations
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Ce que le Super Admin garde sur les API, organisation par organisation :
 *   - Larka Connect (réseau) : liste blanche des destinations que le SERVEUR peut
 *     joindre pour cette organisation (anti-SSRF), boucle locale, détection ;
 *     audit des connexions existantes ; testeur de destination ;
 *   - Accès : les comptes de l'organisation qui ont l'onglet Configuration → API,
 *     où se règlent Chorus Pro, Légifrance et les API ajoutées à la main
 *     (js/pages/api-org.js).
 *
 * Écrite sans gestionnaire d'évènement « inline » (onclick=…) : tout passe par
 * addEventListener et des attributs data-sa-api. C'est la forme attendue de tout
 * nouvel écran, pour pouvoir retirer à terme 'unsafe-inline' de la CSP.
 *
 * POINT D'ENTRÉE : renderSuperAdminApi()
 * ═══════════════════════════════════════════════════════════════════════════════
 */

const _saApi = { vue: null, onglet: 'reseau', cle: null, detail: null, sources: null, detection: null };

function _saApiEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}
function _saApiIcone(n) { return typeof lk === 'function' ? lk(n) : ''; }
function _saApiToast(m, t) { if (typeof toast === 'function') toast(m, t || 'info'); }

async function _saApiAppel(action, params, corps) {
  const url = 'api/index.php?action=' + encodeURIComponent(action) + (params ? '&' + params : '');
  const opts = { credentials: 'include' };
  if (corps) {
    opts.method = 'POST';
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(corps);
  }
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({ success: false, error: 'Réponse illisible du serveur.' }));
  if (!j.success) throw new Error(j.error || 'Erreur');
  return j.data;
}

async function renderSuperAdminApi() {
  const main = document.getElementById('mainContent');
  document.querySelectorAll('#sidebarNav .nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === 'superadmin_api'));
  if (typeof App !== 'undefined') App.currentPage = 'superadmin_api';
  const titre = document.getElementById('pageTitle');
  if (titre) titre.textContent = 'API & intégrations';
  main.innerHTML = '<div style="padding:40px;text-align:center;color:var(--gray-text)">Chargement…</div>';
  try {
    _saApi.vue = await _saApiAppel('superadmin_api');
  } catch (e) {
    main.innerHTML = '<div style="padding:40px;text-align:center;color:var(--red)" data-sa-api-err></div>';
    main.querySelector('[data-sa-api-err]').textContent = 'API & intégrations indisponible : ' + e.message;
    return;
  }
  const orgs = _saApi.vue.organisations || [];
  if (!_saApi.cle || !orgs.some(o => o.cle === _saApi.cle)) _saApi.cle = orgs.length ? orgs[0].cle : null;
  _saApiCadre();
  if (!main._saApiEcoute) {            // une seule fois : #mainContent survit aux changements de page
    main.addEventListener('click', _saApiClic);
    main.addEventListener('change', _saApiChangement);
    main._saApiEcoute = true;
  }
  await _saApiChargerOnglet();
}

function _saApiCadre() {
  const d = _saApi.vue;
  const main = document.getElementById('mainContent');
  const orgs = d.organisations || [];
  const onglet = (id, ic, lib) => `<button type="button" class="btn btn-sm${_saApi.onglet === id ? ' btn-primary' : ''}" data-sa-api="onglet" data-onglet="${id}">${_saApiIcone(ic)} ${lib}</button>`;
  const options = orgs.map(o => `<option value="${_saApiEsc(o.cle)}"${o.cle === _saApi.cle ? ' selected' : ''}>${_saApiEsc(o.nom)}${d.multi ? ' (' + _saApiEsc(o.cle) + ')' : ''}${o.actif ? '' : ' — inactive'}</option>`).join('');
  const resume = orgs.map(o => {
    const r = o.reseau;
    return `<tr>
      <td><strong>${_saApiEsc(o.nom)}</strong>${d.multi ? ` <code style="font-size:11px">${_saApiEsc(o.cle)}</code>` : ''}</td>
      <td>${r.propre ? 'Propre' : '<span style="color:var(--gray-text)">Par défaut</span>'} · ${r.mode === 'liste_blanche' ? 'liste blanche stricte' : 'public + liste blanche'} · ${Number(r.entrees)} entrée(s)${r.boucle_locale ? ' · boucle locale' : ''}${r.detection ? ' · détection' : ''}</td>
      <td>${Number(o.acces || 0)} compte(s)</td>
      <td>${Number(o.perso || 0)}</td>
    </tr>`;
  }).join('');
  main.innerHTML = `
    <div style="max-width:1100px;background:var(--card-bg);border:1px solid var(--gray-border);border-radius:14px;padding:18px 20px">
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px">
        <h2 style="margin:0;font-size:20px;color:var(--navy)">${_saApiIcone('plug')} API &amp; intégrations</h2>
        <div style="flex:1"></div>
        <label style="font-size:13px;color:var(--gray-text)">${d.multi ? 'Organisation' : 'Installation'}
          <select class="form-control" style="display:inline-block;width:auto;min-width:240px;margin-left:6px" data-sa-api="org">${options}</select>
        </label>
      </div>
      <p style="font-size:13px;color:var(--text-mid);line-height:1.55;margin:0 0 12px">
        La politique réseau fixe ce que le serveur peut joindre <strong>pour le compte de chaque organisation</strong> ; elle reste au Super Admin.
        Chorus Pro, Légifrance et les API ajoutées à la main se règlent <strong>dans chaque organisation</strong> (Configuration → API),
        par les seuls comptes autorisés ici.
      </p>
      ${!d.serveur.connect_actif ? `<div style="padding:8px 12px;border-radius:8px;background:var(--gray-bg);font-size:12px;color:var(--gray-text);margin-bottom:10px">${_saApiIcone('info')} Larka Connect est désactivé sur ce serveur (config.json : connect.actif) : la politique réseau s'appliquera dès son activation.</div>` : ''}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px">
        ${onglet('reseau', 'router', 'Larka Connect — réseau')}
        ${onglet('acces', 'key-round', 'Accès à l\'onglet API')}
        ${onglet('sources', 'book-open', 'Sources d\'API')}
        ${onglet('domaines', 'shield-check', 'Domaines autorisés')}
        ${onglet('resume', 'list-checks', 'Vue d\'ensemble')}
      </div>
      <div data-sa-api-zone></div>
      <template data-sa-api-resume>
        <h4 style="margin:0 0 6px;font-size:14px">${_saApiIcone('shield')} Configuration de production</h4>
        ${(d.production || []).length
          ? '<ul style="font-size:12.5px;margin:0 0 14px;padding-left:18px">' + d.production.map(x => `<li style="color:${x.niveau === 'erreur' ? 'var(--red)' : 'var(--orange,#b45309)'}">${_saApiEsc(x.message)}</li>`).join('') + '</ul>'
          : `<div style="font-size:12.5px;color:var(--chip-ok-fg);margin-bottom:14px">${_saApiIcone('circle-check')} Aucun point à corriger (mode debug, clé secrète, CORS, droits des fichiers sensibles).</div>`}
        <table class="table" style="width:100%;font-size:13px">
          <thead><tr><th>Organisation</th><th>Larka Connect — réseau</th><th>Onglet API</th><th>API ajoutées</th></tr></thead>
          <tbody>${resume}</tbody>
        </table>
      </template>
    </div>`;
}

async function _saApiChargerOnglet() {
  const zone = document.querySelector('[data-sa-api-zone]');
  if (!zone) return;
  if (_saApi.onglet === 'resume') {
    zone.innerHTML = document.querySelector('[data-sa-api-resume]').innerHTML;
    return;
  }
  if (!_saApi.cle) { zone.innerHTML = '<div style="color:var(--gray-text)">Aucune organisation.</div>'; return; }
  zone.innerHTML = '<div style="padding:20px;color:var(--gray-text)">Chargement…</div>';
  try {
    if (_saApi.onglet === 'sources') {
      [_saApi.sources, _saApi.detail] = await Promise.all([_saApiAppel('superadmin_api', 'famille=sources'), _saApiAppel('superadmin_api', 'famille=catalogue')]);
    } else {
      _saApi.detail = await _saApiAppel('superadmin_api', 'famille=' + _saApi.onglet + (_saApi.onglet === 'domaines' ? '' : '&cle=' + encodeURIComponent(_saApi.cle)));
    }
  } catch (e) {
    zone.innerHTML = '<div style="color:var(--red)" data-sa-api-err></div>';
    zone.querySelector('[data-sa-api-err]').textContent = e.message;
    return;
  }
  if (_saApi.onglet === 'reseau') _saApiReseau(zone);
  else if (_saApi.onglet === 'domaines') _saApiDomaines(zone);
  else if (_saApi.onglet === 'sources') _saApiSources(zone);
  else _saApiAcces(zone);
}

// ── Onglet : Domaines autorisés (liste blanche commune) ────────────────────────
function _saApiDomaines(zone) {
  const d = _saApi.detail;
  const usages = d.usages || [];
  zone.innerHTML = `
    <div style="display:grid;gap:14px">
      <div style="padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--gray-bg);font-size:12.5px;line-height:1.55;color:var(--text-mid)">
        ${_saApiIcone('shield-check')} <strong>Les serveurs que Larka a le droit d'appeler.</strong> Les API ajoutées par les organisations (Configuration → API) et les pages « api » des modules ne joignent que
        <strong>des domaines du catalogue vérifié</strong> de Larka, ou <strong>ceux listés ici</strong> — toujours en HTTPS, certificat vérifié, réponses lues en JSON strict.
        Cette liste vaut pour <strong>toutes les organisations</strong>. La politique réseau (anti-SSRF) s'applique en plus.
      </div>
      ${(d.demandes || []).length ? `<div style="padding:14px;border:2px solid var(--orange,#b45309);border-radius:10px">
        <h4 style="margin:0 0 4px;font-size:14px">${_saApiIcone('bell')} Demandes des organisations (${d.demandes.length})</h4>
        <div style="font-size:12px;color:var(--text-mid);margin-bottom:8px">« Ajouter à la liste » place le domaine dans la liste ci-dessous : cochez les risques puis enregistrez. L'organisation verra alors la case pour accepter les risques de son API.</div>
        <table class="table" style="width:100%;font-size:12px"><thead><tr><th>Organisation</th><th>Domaine</th><th>API</th><th>Motif</th><th>Demandé</th><th></th></tr></thead><tbody data-sa-dom-demandes></tbody></table>
      </div>` : ''}
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <h4 style="margin:0 0 6px;font-size:14px">Catalogue vérifié (toujours permis)</h4>
        <div style="font-size:12px;color:var(--text-mid);line-height:1.6" data-sa-dom-cat></div>
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <h4 style="margin:0;font-size:14px">${_saApiIcone('list-checks')} Autres domaines permis</h4>
          <span style="font-size:12px;color:var(--gray-text)" data-sa-dom-maj></span>
        </div>
        <textarea id="saDomTexte" class="form-control" rows="6" spellcheck="false" style="display:block;width:100%;box-sizing:border-box;font-family:monospace;font-size:12.5px"
          placeholder="api.mon-fournisseur.fr&#10;*.services-gtb.fr"></textarea>
        <div style="font-size:11.5px;color:var(--gray-text);margin-top:4px">Une entrée par ligne : <code>api.exemple.fr</code> (exact), <code>*.exemple.fr</code> (ses sous-domaines), ou une adresse IP (déconseillé). <code>#</code> pour un commentaire.</div>
        <div style="margin-top:10px;padding:10px 12px;border-left:3px solid var(--orange,#b45309);background:var(--gray-bg);font-size:12.5px;line-height:1.55">
          <strong>Risques d'un domaine hors catalogue</strong> : Larka ne l'a pas vérifié. Les organisations pourront lui envoyer leurs clés d'API et ce que
          leurs utilisateurs saisissent ; il pourra répondre des données fausses (affichées comme du texte, jamais exécutées). Chaque organisation devra
          en plus accepter les risques de chaque API qu'elle y ajoute.
          <label style="display:flex;gap:8px;align-items:flex-start;margin-top:8px"><input type="checkbox" id="saDomAccepter" style="margin-top:2px">
          <span><strong>J'ai pris connaissance de ces risques</strong> pour les domaines que j'ajoute (enregistré à mon nom).</span></label>
        </div>
        <div style="margin-top:10px"><button type="button" class="btn btn-primary btn-sm" data-sa-api="domaines-enregistrer">${_saApiIcone('save')} Enregistrer</button></div>
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <h4 style="margin:0 0 8px;font-size:14px">API des organisations</h4>
        ${usages.length ? `<table class="table" style="width:100%;font-size:12px"><thead><tr><th>Organisation</th><th>API</th><th>Domaine</th><th>État</th></tr></thead><tbody data-sa-dom-usages></tbody></table>`
          : '<div style="font-size:12px;color:var(--gray-text)">Aucune API ajoutée dans les organisations.</div>'}
      </div>
    </div>`;
  zone.querySelector('#saDomTexte').value = d.texte || '';
  zone.querySelector('[data-sa-dom-maj]').textContent = d.mise_a_jour ? 'Modifiée le ' + d.mise_a_jour + (d.par ? ' par ' + d.par : '') : '';
  const cat = zone.querySelector('[data-sa-dom-cat]');
  (d.catalogue || []).forEach((x, i) => {
    const s = document.createElement('span');
    s.textContent = (i ? ' · ' : '') + x.nom + ' (' + x.hote + ')';
    cat.appendChild(s);
  });
  const tbd = zone.querySelector('[data-sa-dom-demandes]');
  (d.demandes || []).forEach(x => {
    const tr = document.createElement('tr');
    [x.org_nom, x.hote, x.api, x.motif, x.le + ' — ' + x.par].forEach(t => { const td = document.createElement('td'); td.textContent = t || '—'; tr.appendChild(td); });
    const td = document.createElement('td'); td.style.whiteSpace = 'nowrap';
    td.innerHTML = `<button type="button" class="btn btn-sm btn-primary" data-sa-api="dem-ajouter">${_saApiIcone('plus')} Ajouter à la liste</button>
      <button type="button" class="btn btn-sm btn-ghost" data-sa-api="dem-refuser" style="color:var(--red)">Refuser</button>`;
    td.querySelectorAll('button').forEach(bt => { bt.dataset.hote = x.hote; bt.dataset.org = x.org; });
    tr.appendChild(td); tbd.appendChild(tr);
  });
  const tb = zone.querySelector('[data-sa-dom-usages]');
  usages.forEach(u => {
    const tr = document.createElement('tr');
    [u.org, u.api, u.hote, u.blocage ? u.blocage : (u.catalogue ? 'Catalogue — autorisée' : 'Liste blanche — autorisée')].forEach((t, k) => {
      const td = document.createElement('td'); td.textContent = t;
      if (k === 3) td.style.color = u.blocage ? 'var(--red)' : 'var(--chip-ok-fg)';
      tr.appendChild(td);
    });
    tb.appendChild(tr);
  });
}

// ── Onglet : Sources d'API (listes à parcourir) + catalogue vérifié ──────────
function _saApiSources(zone) {
  const s = _saApi.sources;
  const det = _saApi.detection;
  zone.innerHTML = `
    <div style="display:grid;gap:14px">
      <div style="padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--gray-bg);font-size:12.5px;line-height:1.6;color:var(--text-mid)">
        <div style="font-weight:700;color:var(--navy);margin-bottom:4px">${_saApiIcone('info')} Trois choses différentes</div>
        <div>${_saApiIcone('book-open')} <strong>Sources d'API</strong> (ici) : des sites où les organisations <strong>parcourent</strong> des listes d'API, par catégorie et par page. Larka lit ces listes, <strong>il ne vérifie pas les API qu'elles contiennent</strong> : une source sert à trouver, pas à faire confiance.</div>
        <div>${_saApiIcone('shield-check')} <strong>Catalogue vérifié</strong> (plus bas) : des API prêtes à l'emploi (adresse, clé, page), <strong>autorisées d'office</strong>, livrées avec Larka.</div>
        <div>${_saApiIcone('list-checks')} <strong>Domaines autorisés</strong> (onglet suivant) : les autres serveurs que Larka a le droit d'appeler. Une API trouvée dans une source mais hors catalogue doit y figurer.</div>
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px;display:grid;gap:10px">
        <h4 style="margin:0;font-size:14px">${_saApiIcone('globe')} Ajouter un site</h4>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input class="form-control" id="saSrcUrl" placeholder="https://site-qui-liste-des-api.fr" style="flex:1;min-width:260px;font-family:monospace">
          <button type="button" class="btn btn-primary btn-sm" data-sa-api="src-detecter">${_saApiIcone('search')} Analyser</button>
        </div>
        <div style="font-size:11.5px;color:var(--gray-text);line-height:1.5">Larka lit la liste publiée par le site : ${Object.values(s.formats || {}).map(_saApiEsc).join(' · ')}.
          Pour une page web, il cherche la liste à <code>/.well-known/api-catalog</code>, <code>/openapi.json</code>, <code>/swagger.json</code> et <code>/api/1/dataservices/</code>.
          Lire un site ne l'autorise pas pour autant à être appelé par les API des organisations.</div>
        <div data-sa-src-det></div>
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <h4 style="margin:0 0 8px;font-size:14px">${_saApiIcone('list-checks')} Sources proposées aux organisations</h4>
        <table class="table" style="width:100%;font-size:12px"><thead><tr><th>Source</th><th>Format</th><th>Adresse</th><th>Proposée</th><th></th></tr></thead><tbody data-sa-src-liste></tbody></table>
      </div>
      <div data-sa-cat-zone></div>
    </div>`;
  const tb = zone.querySelector('[data-sa-src-liste]');
  (s.sources || []).forEach(x => {
    const tr = document.createElement('tr');
    const td = t => { const c = document.createElement('td'); if (t !== undefined) c.textContent = t; tr.appendChild(c); return c; };
    const n = td(x.nom);
    if (x.integree) { const b = document.createElement('span'); b.textContent = ' fournie avec Larka'; b.style.cssText = 'font-size:10.5px;color:var(--gray-text)'; n.appendChild(b); }
    td((s.formats || {})[x.format] || x.format);
    const a = td(x.url); a.style.cssText = 'font-family:monospace;font-size:11px;word-break:break-all';
    const c = td();
    c.innerHTML = `<label style="display:flex;gap:6px;align-items:center;margin:0"><input type="checkbox" data-sa-api="src-activer" data-id="${_saApiEsc(x.id)}"${x.active ? ' checked' : ''}> ${x.active ? 'oui' : 'non'}</label>`;
    const o = td();
    o.style.whiteSpace = 'nowrap';
    o.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" data-sa-api="src-actualiser" data-id="${_saApiEsc(x.id)}" title="Relire la liste">${_saApiIcone('refresh-cw')}</button>`
      + (x.integree ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-sa-api="src-retirer" data-id="${_saApiEsc(x.id)}" style="color:var(--red)" title="Retirer">${_saApiIcone('trash')}</button>`);
    tb.appendChild(tr);
  });
  const dz = zone.querySelector('[data-sa-src-det]');
  if (det) {
    zone.querySelector('#saSrcUrl').value = det.saisie || '';
    if (det.erreur) { dz.style.cssText = 'color:var(--red);font-size:12.5px;line-height:1.5'; dz.textContent = det.erreur; }
    else if (det.r) {
      const r = det.r;
      dz.innerHTML = `<div style="padding:10px 12px;border:1px solid var(--gray-border);border-radius:8px;display:grid;gap:6px;font-size:12.5px;background:var(--gray-bg)">
        <div>${_saApiIcone('list-checks')} <strong data-t="format"></strong> — <span data-t="total"></span></div>
        <div style="font-size:12px;color:var(--orange,#b45309)">${_saApiIcone('shield-exclamation-point')} Larka a lu la liste, <strong>il n'a pas vérifié les API qu'elle contient</strong> : chacune passera par les règles habituelles (domaine autorisé, risques à accepter).</div>
        <div style="font-size:11.5px;color:var(--gray-text)" data-t="url"></div>
        <div style="font-size:12px" data-t="ex"></div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><label style="margin:0;font-size:12px">Nom affiché <input class="form-control" id="saSrcNom" style="display:inline-block;width:260px;margin-left:4px"></label>
          <button type="button" class="btn btn-primary btn-sm" data-sa-api="src-ajouter">${_saApiIcone('plus')} Ajouter cette source</button></div></div>`;
      if (r.equivalent) {
        const ligne = dz.querySelector('[data-t="format"]').parentNode;
        ligne.innerHTML = _saApiIcone('list-checks') + ' <strong></strong>';
        ligne.querySelector('strong').textContent = 'Liste que Larka sait lire : ' + r.nom;
        dz.querySelector('[data-t="ex"]').textContent = r.explication;
        dz.querySelector('#saSrcNom').closest('label').remove();
        dz.querySelector('[data-sa-api="src-ajouter"]').innerHTML = _saApiIcone('check') + ' Activer « ' + _saApiEsc(r.nom) + ' »';
        dz.querySelector('[data-t="url"]').textContent = 'Fournie avec Larka : ' + r.url;
      } else {
        dz.querySelector('[data-t="format"]').textContent = 'Liste lisible : ' + r.format_nom;
        dz.querySelector('[data-t="total"]').textContent = r.total !== null ? r.total + ' API' + (r.categories ? ', ' + r.categories + ' catégories' : '') : 'liste paginée par le site';
        dz.querySelector('[data-t="url"]').textContent = 'Lue à : ' + r.url;
        dz.querySelector('[data-t="ex"]').textContent = (r.explication ? r.explication + ' ' : '') + (r.exemples.length ? 'Par exemple : ' + r.exemples.join(' · ') : '');
        dz.querySelector('#saSrcNom').value = r.nom || '';
      }
    }
  }
  zone.querySelector('#saSrcUrl').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); zone.querySelector('[data-sa-api="src-detecter"]').click(); } });
  _saApiCatalogue(zone.querySelector('[data-sa-cat-zone]'));
}

async function _saApiSrcOp(op, donnees) {
  try {
    const r = await _saApiAppel('superadmin_api', '', { famille: 'sources', portee: 'defaut', op, donnees });
    if (op === 'detecter') { _saApi.detection = { saisie: donnees.url, r: r.detection }; _saApiSources(document.querySelector('[data-sa-api-zone]')); return; }
    _saApiToast(r.message, 'success');
    if (op === 'ajouter') _saApi.detection = null;
    _saApiChargerOnglet();
  } catch (e) {
    if (op === 'detecter' || op === 'ajouter') { _saApi.detection = { saisie: donnees.url, erreur: e.message }; _saApiSources(document.querySelector('[data-sa-api-zone]')); }
    else { _saApiToast(e.message, 'error'); _saApiChargerOnglet(); }
  }
}

// ── Catalogue vérifié (livré avec Larka), sous les sources ───────────────────
function _saApiCatalogue(zone) {
  const d = _saApi.detail;
  zone.innerHTML = `
    <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        <h4 style="margin:0;font-size:14px">${_saApiIcone('shield-check')} Catalogue vérifié</h4>
        <span style="font-size:12px;color:var(--gray-text)" data-sa-cat-versions></span>
      </div>
      <div style="font-size:12px;color:var(--text-mid);margin-bottom:8px">API prêtes à l'emploi (adresse, clé, page modèle), autorisées d'office. Livré avec Larka, enrichi par ses mises à jour.</div>
      <table class="table" style="width:100%;font-size:12px"><thead><tr><th>API</th><th>Catégorie</th><th>Domaine</th><th>Page modèle</th></tr></thead><tbody data-sa-cat-liste></tbody></table>
    </div>`;
  zone.querySelector('[data-sa-cat-versions]').textContent = 'version ' + d.integre.version + ' · ' + d.integre.entrees + ' API';
  const tb = zone.querySelector('[data-sa-cat-liste]');
  (d.effectif || []).forEach(x => {
    const tr = document.createElement('tr');
    [x.nom, x.categorie, x.hote, x.page ? 'oui' : '—'].forEach(t => { const td = document.createElement('td'); td.textContent = t; tr.appendChild(td); });
    tb.appendChild(tr);
  });
}

async function _saApiDomainesEnregistrer() {
  const texte = (document.getElementById('saDomTexte') || {}).value || '';
  const accepter = !!(document.getElementById('saDomAccepter') || {}).checked;
  try {
    const r = await _saApiAppel('superadmin_api', '', { famille: 'domaines', portee: 'defaut', donnees: { texte, accepter_risques: accepter } });
    _saApiToast(r.message, 'success');
    _saApiChargerOnglet();
  } catch (e) { _saApiToast(e.message, 'error'); }
}

// ── Onglet : Larka Connect — réseau ──────────────────────────────────────────
function _saApiReseau(zone) {
  const d = _saApi.detail, v = _saApi.vue;
  const p = d.politique;
  const multi = v.multi;
  const ligneAudit = c => {
    const etat = c.autorise === null ? '<span style="color:var(--gray-text)">—</span>'
      : (c.autorise ? `<span style="color:var(--chip-ok-fg)">${_saApiIcone('circle-check')} autorisée</span>`
                    : `<span style="color:var(--red)">${_saApiIcone('ban')} refusée</span>`);
    return `<tr><td>${_saApiEsc(c.nom)}</td><td>${_saApiEsc(c.protocole)}</td><td><code>${_saApiEsc(c.destination || '')}</code>${c.ip && c.ip !== (c.destination || '').split(':')[0] ? ` <span style="color:var(--gray-text);font-size:11px">→ ${_saApiEsc(c.ip)}</span>` : ''}</td>
      <td>${etat}${c.raison && c.autorise === false ? `<div style="font-size:11px;color:var(--gray-text)">${_saApiEsc(c.raison)}</div>` : ''}</td></tr>`;
  };
  const audit = d.erreur_audit
    ? `<div style="font-size:12px;color:var(--gray-text)">${_saApiEsc(d.erreur_audit)}</div>`
    : ((d.connexions || []).length
      ? `<table class="table" style="width:100%;font-size:12px"><thead><tr><th>Connexion</th><th>Protocole</th><th>Destination</th><th>Avec cette politique</th></tr></thead><tbody>${d.connexions.map(ligneAudit).join('')}</tbody></table>`
      : '<div style="font-size:12px;color:var(--gray-text)">Aucune connexion Larka Connect dans cette organisation.</div>');
  const refusees = (d.connexions || []).filter(c => c.autorise === false).length;

  zone.innerHTML = `
    <div style="display:grid;gap:14px">
      <div style="padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--gray-bg);font-size:12.5px;line-height:1.55;color:var(--text-mid)">
        ${_saApiIcone('shield')} Les connexions Larka Connect (REST, Modbus, MQTT, BACnet) et la détection réseau sont ouvertes <strong>par le serveur</strong>.
        Toujours refusés : métadonnées d'hébergeur (169.254.169.254…), lien local, multidiffusion, plages réservées.
        <strong>Plages privées</strong> (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7) : seulement celles listées ci-dessous, par adresse ou plage
        (un nom d'hôte n'ouvre jamais une adresse privée). Tout est vérifié après résolution DNS, à chaque redirection, et l'adresse vérifiée est épinglée.
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <h3 style="margin:0;font-size:15px;color:var(--navy)">${_saApiEsc(d.nom)}</h3>
          <span style="font-size:12px;color:var(--gray-text)">${d.propre ? 'Politique propre' + (d.mise_a_jour ? ' — ' + _saApiEsc(d.mise_a_jour) + (d.par ? ' par ' + _saApiEsc(d.par) : '') : '') : (multi ? 'Hérite de la politique par défaut' : 'Aucune politique enregistrée (défaut fermé)')}</span>
        </div>
        <div style="display:flex;gap:18px;flex-wrap:wrap;font-size:13px;margin-bottom:10px">
          <label><input type="radio" name="saApiMode" value="public_et_liste_blanche"${p.mode !== 'liste_blanche' ? ' checked' : ''}> Internet public + liste blanche</label>
          <label><input type="radio" name="saApiMode" value="liste_blanche"${p.mode === 'liste_blanche' ? ' checked' : ''}> Liste blanche seulement (strict)</label>
        </div>
        <label class="form-label" for="saApiTexte" style="display:block;margin-bottom:4px">Liste blanche — une entrée par ligne : <code>cible [ports] [# note]</code></label>
        <textarea id="saApiTexte" class="form-control" rows="8" spellcheck="false" style="display:block;width:100%;box-sizing:border-box;font-family:monospace;font-size:12.5px"
          placeholder="10.0.12.0/24 502,47808   # GTB bâtiment A&#10;192.168.40.15 443          # superviseur&#10;api.exemple-gtb.fr 443     # API publique (mode strict)&#10;*.exemple-gtb.fr"></textarea>
        <div style="font-size:11.5px;color:var(--gray-text);margin-top:4px">Cible : adresse IP, plage CIDR (/8 au plus large en IPv4, /16 en IPv6), nom d'hôte ou <code>*.domaine</code>. Ports facultatifs (tous si absents).</div>
        <div style="display:flex;gap:18px;flex-wrap:wrap;font-size:13px;margin:10px 0">
          <label title="${v.serveur.boucle_locale_serveur ? '' : 'Aussi requis : connect.autoriser_boucle_locale dans config.json'}"><input type="checkbox" id="saApiBoucle"${p.boucle_locale ? ' checked' : ''}> Boucle locale du serveur (simulateurs)${v.serveur.boucle_locale_serveur ? '' : ' <span style="color:var(--gray-text)">— fermée au niveau serveur</span>'}</label>
          <label><input type="checkbox" id="saApiDetection"${p.detection ? ' checked' : ''}> Détection réseau (sur les plages listées sans port)</label>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm" data-sa-api="reseau-enregistrer">${_saApiIcone('save')} Enregistrer</button>
          ${d.propre && multi ? `<button type="button" class="btn btn-sm" data-sa-api="reseau-heriter">↺ Hériter du défaut</button>` : ''}
        </div>
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <h4 style="margin:0 0 8px;font-size:14px">${_saApiIcone('search')} Tester une destination</h4>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input id="saApiTest" class="form-control" style="flex:1;min-width:240px" placeholder="http://10.0.12.5:8080/api  ·  10.0.12.5:502  ·  gtb.exemple.fr:443">
          <button type="button" class="btn btn-sm" data-sa-api="tester">Tester</button>
        </div>
        <div data-sa-api-test style="margin-top:8px;font-size:12.5px"></div>
        <div style="font-size:11px;color:var(--gray-text);margin-top:4px">Résolution DNS seulement : aucune connexion n'est ouverte. Teste la politique enregistrée.</div>
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <h4 style="margin:0 0 8px;font-size:14px">${_saApiIcone('list-checks')} Connexions de l'organisation${refusees ? ` <span style="color:var(--red);font-size:12px">— ${refusees} refusée(s)</span>` : ''}</h4>
        ${audit}
      </div>
      ${multi ? `
      <div style="padding:14px;border:1px dashed var(--gray-border);border-radius:10px">
        <h4 style="margin:0 0 6px;font-size:14px">Politique par défaut</h4>
        <div style="font-size:12px;color:var(--gray-text);margin-bottom:8px">Appliquée aux organisations sans politique propre. Ne listez ici que des destinations communes à tous : chaque organisation qui hérite pourra les joindre.</div>
        <div style="display:flex;gap:18px;flex-wrap:wrap;font-size:13px;margin-bottom:8px">
          <label><input type="radio" name="saApiModeDef" value="public_et_liste_blanche"${v.defaut.reseau.mode !== 'liste_blanche' ? ' checked' : ''}> Internet public + liste blanche</label>
          <label><input type="radio" name="saApiModeDef" value="liste_blanche"${v.defaut.reseau.mode === 'liste_blanche' ? ' checked' : ''}> Liste blanche seulement</label>
        </div>
        <textarea id="saApiTexteDef" class="form-control" rows="4" spellcheck="false" style="display:block;width:100%;box-sizing:border-box;font-family:monospace;font-size:12.5px"></textarea>
        <div style="margin-top:8px"><button type="button" class="btn btn-sm" data-sa-api="reseau-defaut">${_saApiIcone('save')} Enregistrer le défaut</button></div>
      </div>` : ''}
    </div>`;
  // Valeurs posées par la propriété (jamais interprétées comme HTML).
  zone.querySelector('#saApiTexte').value = d.texte || '';
  const def = zone.querySelector('#saApiTexteDef');
  if (def) def.value = v.defaut.reseau_texte || '';
}

async function _saApiReseauEnregistrer(defaut) {
  const zone = document.querySelector('[data-sa-api-zone]');
  const corps = defaut
    ? { famille: 'reseau', portee: 'defaut', donnees: {
        mode: (zone.querySelector('input[name="saApiModeDef"]:checked') || {}).value,
        texte: zone.querySelector('#saApiTexteDef').value, boucle_locale: false, detection: false } }
    : { famille: 'reseau', portee: 'org', cle: _saApi.cle, donnees: {
        mode: (zone.querySelector('input[name="saApiMode"]:checked') || {}).value,
        texte: zone.querySelector('#saApiTexte').value,
        boucle_locale: zone.querySelector('#saApiBoucle').checked,
        detection: zone.querySelector('#saApiDetection').checked } };
  try {
    const r = await _saApiAppel('superadmin_api', '', corps);
    _saApiToast(r.message, 'success');
    _saApi.vue = await _saApiAppel('superadmin_api');
    _saApiCadre();
    await _saApiChargerOnglet();
  } catch (e) {
    _saApiToast(e.message, 'error');
  }
}

async function _saApiTester() {
  const zone = document.querySelector('[data-sa-api-zone]');
  const out = zone.querySelector('[data-sa-api-test]');
  const cible = zone.querySelector('#saApiTest').value.trim();
  if (!cible) return;
  out.textContent = 'Vérification…';
  try {
    const r = await _saApiAppel('superadmin_api_tester', '', { cle: _saApi.cle, cible });
    const adr = (r.categories || []).map(a => `${_saApiEsc(a.ip)} (${_saApiEsc(a.categorie)})`).join(', ') || (r.adresses || []).map(_saApiEsc).join(', ');
    out.innerHTML = r.autorise
      ? `<span style="color:var(--chip-ok-fg)">${_saApiIcone('circle-check')} Autorisée</span>${r.ip ? ' — connexion vers ' + _saApiEsc(r.ip) : ''}${adr ? `<div style="color:var(--gray-text)">Adresses : ${adr}</div>` : ''}`
      : `<span style="color:var(--red)">${_saApiIcone('ban')} Refusée</span> — <span data-raison></span>${adr ? `<div style="color:var(--gray-text)">Adresses : ${adr}</div>` : ''}`;
    const rr = out.querySelector('[data-raison]');
    if (rr) rr.textContent = r.raison || '';
  } catch (e) {
    out.textContent = e.message;
  }
}

// ── Onglet : accès à Configuration → API ─────────────────────────────────────
function _saApiAcces(zone) {
  const d = _saApi.detail;
  const lignes = (d.comptes || []).map(c => `<tr>
      <td><label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input type="checkbox" data-sa-api-compte value="${Number(c.id)}"${c.autorise ? ' checked' : ''}${c.actif ? '' : ' disabled'}>
        <strong>${_saApiEsc(c.nom || c.login)}</strong></label></td>
      <td><code>${_saApiEsc(c.login)}</code></td>
      <td>${_saApiEsc(c.role)}</td>
      <td>${c.actif ? '' : '<span style="color:var(--gray-text)">désactivé</span>'}</td>
    </tr>`).join('');
  zone.innerHTML = `
    <div style="display:grid;gap:14px">
      <div style="padding:12px 14px;border:1px solid var(--gray-border);border-radius:10px;background:var(--gray-bg);font-size:12.5px;line-height:1.55;color:var(--text-mid)">
        ${_saApiIcone('info')} L'onglet <strong>Configuration → API</strong> de l'organisation règle Chorus Pro, Légifrance et les API ajoutées à la main
        (adresse, identifiant client, clé…). Il n'apparaît qu'aux comptes cochés ici — des gestionnaires de l'organisation — et le serveur le revérifie à chaque requête.
        Les secrets saisis sont chiffrés et ne sont jamais réaffichés. Les API ajoutées ne sont jointes qu'à travers la politique réseau de l'onglet précédent.
      </div>
      <div style="padding:14px;border:1px solid var(--gray-border);border-radius:10px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <h3 style="margin:0;font-size:15px;color:var(--navy)">${_saApiEsc(d.nom)}</h3>
          <span style="font-size:12px;color:var(--gray-text)">${d.mise_a_jour ? 'Modifié le ' + _saApiEsc(d.mise_a_jour) + (d.par ? ' par ' + _saApiEsc(d.par) : '') : 'Aucun compte autorisé pour l\'instant'}</span>
        </div>
        ${d.erreur ? `<div style="color:var(--red);font-size:12.5px">${_saApiEsc(d.erreur)}</div>` : ''}
        ${d.orphelins ? `<div style="font-size:12px;color:var(--orange,#b45309);margin-bottom:8px">${_saApiIcone('triangle-exclamation-point')} ${Number(d.orphelins)} autorisation(s) visent un compte supprimé, renommé ou qui n'est plus gestionnaire : elles sont sans effet et disparaîtront au prochain enregistrement.</div>` : ''}
        ${(d.comptes || []).length
          ? `<table class="table" style="width:100%;font-size:13px"><thead><tr><th>Compte</th><th>Identifiant</th><th>Rôle</th><th></th></tr></thead><tbody>${lignes}</tbody></table>`
          : '<div style="font-size:12.5px;color:var(--gray-text)">Aucun gestionnaire dans cette organisation.</div>'}
        <div style="margin-top:10px"><button type="button" class="btn btn-primary btn-sm" data-sa-api="acces-enregistrer">${_saApiIcone('save')} Enregistrer</button></div>
      </div>
    </div>`;
}

async function _saApiAccesEnregistrer() {
  const ids = [...document.querySelectorAll('[data-sa-api-compte]:checked')].map(c => Number(c.value));
  try {
    const r = await _saApiAppel('superadmin_api', '', { famille: 'acces', portee: 'org', cle: _saApi.cle, donnees: { ids } });
    _saApiToast(r.message, 'success');
    _saApi.vue = await _saApiAppel('superadmin_api');
    await _saApiChargerOnglet();
  } catch (e) {
    _saApiToast(e.message, 'error');
  }
}

async function _saApiRetirer(famille) {
  const msg = 'Retirer la politique propre de cette organisation ? Elle héritera de la politique par défaut.';
  if (!window.confirm(msg)) return;
  try {
    const r = await _saApiAppel('superadmin_api', '', { famille, portee: 'org', cle: _saApi.cle, reinitialiser: true });
    _saApiToast(r.message, 'success');
    _saApi.vue = await _saApiAppel('superadmin_api');
    _saApiCadre();
    await _saApiChargerOnglet();
  } catch (e) {
    _saApiToast(e.message, 'error');
  }
}

// ── Évènements (délégués, sans gestionnaire inline) ─────────────────────────
function _saApiClic(ev) {
  if (typeof App !== 'undefined' && App.currentPage !== 'superadmin_api') return;
  const b = ev.target.closest('[data-sa-api]');
  if (!b || b.tagName === 'SELECT') return;
  const quoi = b.dataset.saApi;
  if (quoi === 'onglet') { _saApi.onglet = b.dataset.onglet; _saApiCadre(); _saApiChargerOnglet(); }
  else if (quoi === 'reseau-enregistrer') _saApiReseauEnregistrer(false);
  else if (quoi === 'reseau-defaut') _saApiReseauEnregistrer(true);
  else if (quoi === 'reseau-heriter') _saApiRetirer('reseau');
  else if (quoi === 'tester') _saApiTester();
  else if (quoi === 'acces-enregistrer') _saApiAccesEnregistrer();
  else if (quoi === 'domaines-enregistrer') _saApiDomainesEnregistrer();
  else if (quoi === 'dem-ajouter') {
    const t = document.getElementById('saDomTexte');
    if (t && !t.value.split(/\n/).map(l => l.trim()).includes(b.dataset.hote)) t.value = (t.value.replace(/\s+$/, '') + '\n' + b.dataset.hote).replace(/^\n/, '');
    const c = document.getElementById('saDomAccepter');
    if (c) { c.closest('div').scrollIntoView({ block: 'center', behavior: 'smooth' }); c.closest('div').style.outline = '2px solid var(--orange,#b45309)'; }
    _saApiToast('« ' + b.dataset.hote + ' » ajouté à la liste : cochez les risques puis enregistrez.', 'info');
  }
  else if (quoi === 'dem-refuser') {
    if (window.confirm('Refuser la demande pour « ' + b.dataset.hote + ' » ?')) {
      _saApiAppel('superadmin_api', '', { famille: 'domaines', portee: 'defaut', op: 'refuser_demande', donnees: { hote: b.dataset.hote, org: b.dataset.org } })
        .then(r => { _saApiToast(r.message, 'success'); _saApiChargerOnglet(); }).catch(e => _saApiToast(e.message, 'error'));
    }
  }
  else if (quoi === 'src-detecter') {
    const url = ((document.getElementById('saSrcUrl') || {}).value || '').trim();
    if (!url) { _saApiToast('Collez l\'adresse du site.', 'error'); return; }
    _saApi.detection = { saisie: url, erreur: '' };
    const dz = document.querySelector('[data-sa-src-det]'); if (dz) { dz.style.cssText = 'font-size:12.5px;color:var(--gray-text)'; dz.textContent = 'Analyse du site…'; }
    _saApiSrcOp('detecter', { url });
  }
  else if (quoi === 'src-ajouter') _saApiSrcOp('ajouter', { url: (_saApi.detection || {}).saisie || '', nom: (document.getElementById('saSrcNom') || {}).value || '' });
  else if (quoi === 'src-actualiser') _saApiSrcOp('actualiser', { id: b.dataset.id });
  else if (quoi === 'src-retirer') { if (window.confirm('Retirer cette source ? Les organisations ne la verront plus.')) _saApiSrcOp('retirer', { id: b.dataset.id }); }
}
function _saApiChangement(ev) {
  if (typeof App !== 'undefined' && App.currentPage !== 'superadmin_api') return;
  if (ev.target.matches('[data-sa-api="src-activer"]')) { _saApiSrcOp('activer', { id: ev.target.dataset.id, active: ev.target.checked }); return; }
  const s = ev.target.closest('[data-sa-api="org"]');
  if (!s) return;
  _saApi.cle = s.value;
  _saApiChargerOnglet();
}

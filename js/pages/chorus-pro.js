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
 * Larka — Page : Chorus Pro
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Factures reçues via Chorus Pro (facturation publique) et console technique.
 *
 * FONCTIONNALITÉS :
 *   - Factures reçues : recherche (période de dépôt, n° facture, n° EJ,
 *     marché), statut Chorus, PDF, détail, import dans la facturation de
 *     Larka avec rattachement à une ou plusieurs interventions
 *   - Console technique : statut, test OAuth2, appel brut d'un service /cpro/
 *
 * DÉPENDANCES :
 *   - api.js          → apiRequest() pour communiquer avec le backend
 *   - ui.js           → toast(), showLoading()
 *   - Backend         → api/routes/chorus.php (proxy Chorus via PISTE)
 *   - Configuration   → Configuration → Serveur → Chorus Pro (config.json > chorus_pro, secrets dans .env)
 *   - Test sans compte → php api/outils/chorus-simulateur.php
 *
 * POINT D'ENTRÉE :
 *   - renderChorus()  → appelé par nav.js quand on clique sur "Chorus Pro"
 * ═══════════════════════════════════════════════════════════════════════════════
 */

// ══════════════════════════════════════════════════════════════════════════════
//  CHORUS PRO
// ══════════════════════════════════════════════════════════════════════════════


function _chEsc(v){
  return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function _chYesNo(v){ return v ? 'Oui' : 'Non'; }
function _chStatusBadge(ok, label){
  // ok : true (vert), false (rouge), 'info' (orange : réglage de test, pas une erreur)
  const bg = ok === 'info' ? 'rgba(245,158,11,.15)' : ok ? 'rgba(22,163,74,.12)' : 'rgba(239,68,68,.12)';
  const fg = ok === 'info' ? '#92400e' : ok ? '#166534' : '#991b1b';
  return `<span style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${bg};color:${fg}">${ok && ok !== 'info' ? '●' : '○'} ${_chEsc(label)}</span>`;
}
function _chSimulateur(status){ return ['127.0.0.1','localhost','::1','[::1]'].includes(String(status.api_host || '').toLowerCase()); }
function _chPretty(obj){
  try { return JSON.stringify(obj, null, 2); } catch(_) { return String(obj ?? ''); }
}
function _chOuvrirConfig(){
  navigate('configuration');
  setTimeout(function(){
    if (typeof switchConfigTab === 'function') switchConfigTab('serveur');
    setTimeout(function(){ document.getElementById('srv-chorus-section')?.scrollIntoView({behavior:'smooth',block:'start'}); }, 400);
  }, 150);
}
function _chDefaultPayload(){
  return '{\n  "paramRecherche": { "pageResultatDemandee": 1, "nbResultatsParPage": 10, "triColonne": "DateDepot", "triSens": "Descendant" }\n}';
}

function _renderChorusBlocked(info){
  return `
  <div style="display:grid;gap:20px">
    <div class="card" style="padding:24px;background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);color:#fff">
      <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;opacity:.78;margin-bottom:8px">Chorus Pro</div>
      <div style="font-size:28px;font-weight:800;line-height:1.15">Onglet masqué pour cette session</div>
      <div style="margin-top:10px;font-size:14px;opacity:.9;max-width:780px">
        ${_chEsc(info.reason || 'Accès Chorus non autorisé.')}
      </div>
    </div>

    <div class="card" style="padding:22px">
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px">
        <div>
          <div style="font-size:12px;color:var(--gray-text);text-transform:uppercase;letter-spacing:.08em">Compte connecté</div>
          <div style="font-size:16px;font-weight:800;margin-top:8px;word-break:break-word">${_chEsc(info.current_email || '—')}</div>
        </div>
        <div>
          <div style="font-size:12px;color:var(--gray-text);text-transform:uppercase;letter-spacing:.08em">Fournisseur</div>
          <div style="font-size:16px;font-weight:800;margin-top:8px">${_chEsc(info.current_provider || '—')}</div>
        </div>
        <div>
          <div style="font-size:12px;color:var(--gray-text);text-transform:uppercase;letter-spacing:.08em">Domaine</div>
          <div style="font-size:16px;font-weight:800;margin-top:8px">${_chEsc(info.current_domain || '—')}</div>
        </div>
      </div>
      <div style="margin-top:18px;font-size:13px;color:var(--gray-text)">
        Vérifie <strong>Configuration → Serveur → Chorus Pro</strong> : proxy activé, domaine autorisé et règle Microsoft.
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
        <button class="btn" data-lk-click="${_lkN}navigate('dashboard')">← Retour au tableau de bord</button>
        <button class="btn btn-primary" data-lk-click="${_lkN}_chOuvrirConfig()">${lk('settings')} Ouvrir la config serveur</button>
      </div>
    </div>
  </div>`;
}

async function renderChorus(){
  const c = document.getElementById('mainContent');
  c.innerHTML = `<div class="card" style="padding:28px">Chargement Chorus Pro…</div>`;
  try {
    const visibility = await ChorusApi.visibility();
    if ((typeof App !== 'undefined' && App)) App.chorusVisibility = visibility;
    if (!visibility.allowed) {
      c.innerHTML = _renderChorusBlocked(visibility);
      return;
    }
    const status = await ChorusApi.status();
    _chState.status = status;
    const pret = status.service_active && status.client_configured && status.technical_account_configured && !status.adresse_refusee;
    const console_ = !!status.console_technique;
    c.innerHTML = `
      <div style="display:flex;gap:6px;margin-bottom:16px;flex-wrap:wrap;align-items:center">
        <button class="btn btn-primary" id="chTab_recues" data-lk-click="${_lkN}_chOnglet('recues')">${lk('receipt')} Factures reçues</button>
        ${console_ ? `<button class="btn" id="chTab_console" data-lk-click="${_lkN}_chOnglet('console')">${lk('settings')} Console technique</button>` : ''}
        <span style="flex:1"></span>
        <span class="badge badge-teal" title="Larka ne modifie rien dans Chorus Pro : le traitement des factures (rejet, suspension, mise en paiement…) se fait sur le portail.">${lk('lock')} Lecture seule</span>
      </div>
      <div id="chOnglet_recues"></div>
      ${console_ ? `<div id="chOnglet_console" style="display:none">${_renderChorusPage(status)}</div>` : ''}`;
    if (console_) _bindChorusPage(status);
    if (pret) _chRenderRecues();
    else document.getElementById('chOnglet_recues').innerHTML = _chNonPret(status);
  } catch(e) {
    c.innerHTML = errorHtml(e.message || 'Erreur Chorus Pro');
  }
}

function _renderChorusPage(status){
  const hints = [
    status.service_active ? 'Proxy activé' : 'Proxy désactivé',
    status.client_configured ? 'Client OAuth configuré' : 'Client OAuth incomplet',
    status.technical_account_configured ? 'Compte technique configuré' : 'Compte technique manquant',
    status.official_mode ? 'Hôtes officiels' : (_chSimulateur(status) ? 'Simulateur local (test)' : 'Hôtes personnalisés'),
  ];
  return `
  <div style="display:grid;gap:20px">
    <div class="card" style="padding:24px;background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);color:#fff">
      <div style="display:flex;justify-content:space-between;gap:16px;align-items:flex-start;flex-wrap:wrap">
        <div>
          <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;opacity:.78;margin-bottom:8px">Chorus Pro</div>
          <div style="font-size:28px;font-weight:800;line-height:1.15">Intégration backend prête à configurer</div>
          <div style="margin-top:10px;font-size:14px;opacity:.88;max-width:820px">
            Le proxy serveur gère OAuth2 PISTE et l’en-tête <code style="background:rgba(255,255,255,.12);padding:2px 6px;border-radius:6px">cpro-account</code>.
            Renseigne simplement l’environnement, le client PISTE et le compte technique dans <strong>Configuration → Serveur → Chorus Pro</strong>, puis teste un chemin API.
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
          ${hints.map((h,i)=>_chStatusBadge(i!==1? (i===0?status.service_active:i===2?status.technical_account_configured:(status.official_mode || (_chSimulateur(status) ? 'info' : false))) : status.client_configured,h)).join('')}
        </div>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px">
      <div class="card" style="padding:18px">
        <div style="font-size:12px;color:var(--gray-text);text-transform:uppercase;letter-spacing:.08em">Environnement</div>
        <div style="font-size:22px;font-weight:800;margin-top:8px">${_chEsc(status.environment || 'sandbox')}</div>
        <div style="font-size:12px;color:var(--gray-text);margin-top:8px">URLs PISTE officielles déduites automatiquement</div>
      </div>
      <div class="card" style="padding:18px">
        <div style="font-size:12px;color:var(--gray-text);text-transform:uppercase;letter-spacing:.08em">Hôte API</div>
        <div style="font-size:16px;font-weight:700;margin-top:8px;word-break:break-word">${_chEsc(status.api_host || '—')}</div>
        <div style="font-size:12px;color:var(--gray-text);margin-top:8px">OAuth : ${_chEsc(status.oauth_host || '—')}</div>
      </div>
      <div class="card" style="padding:18px">
        <div style="font-size:12px;color:var(--gray-text);text-transform:uppercase;letter-spacing:.08em">TLS</div>
        <div style="font-size:22px;font-weight:800;margin-top:8px">${status.tls_verify ? 'Vérifié' : 'Libre'}</div>
        <div style="font-size:12px;color:var(--gray-text);margin-top:8px">Bundle CA : ${_chYesNo(status.ca_bundle_configured)}</div>
      </div>
      <div class="card" style="padding:18px">
        <div style="font-size:12px;color:var(--gray-text);text-transform:uppercase;letter-spacing:.08em">Compte technique</div>
        <div style="font-size:22px;font-weight:800;margin-top:8px">${status.technical_account_configured ? 'OK' : 'À renseigner'}</div>
        <div style="font-size:12px;color:var(--gray-text);margin-top:8px">Indispensable pour l’en-tête cpro-account.</div>
      </div>
    </div>

    <div class="card" style="padding:22px">
      <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap">
        <div>
          <div style="font-size:20px;font-weight:800">Test rapide</div>
          <div style="font-size:13px;color:var(--gray-text);margin-top:4px">Vérifie d’abord OAuth, puis teste un chemin Chorus en POST.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" data-lk-click="${_lkN}_chLoadExample('factures')">Exemple : factures reçues</button>
          <button class="btn" data-lk-click="${_lkN}_chLoadExample('structures')">Exemple : mes structures</button>
          <button class="btn btn-primary" data-lk-click="${_lkN}_chTestToken()">Tester OAuth2</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr;gap:14px;margin-top:18px">
        <div>
          <label style="display:block;font-size:12px;font-weight:700;color:var(--gray-text);margin-bottom:6px">Chemin API Chorus</label>
          <input id="ch_path" class="form-control" type="text" value="/cpro/factures/v1/rechercher/recipiendaire" placeholder="/cpro/factures/v1/...">
          <div style="font-size:12px;color:var(--gray-text);margin-top:6px">Chemin complet d’un service, par exemple <code>/cpro/factures/v1/rechercher/recipiendaire</code> ou <code>/cpro/utilisateurs/v1/monCompte/recuperer/rattachements</code>.</div>
        </div>
        <div>
          <label style="display:block;font-size:12px;font-weight:700;color:var(--gray-text);margin-bottom:6px">Payload JSON</label>
          <textarea id="ch_payload" class="form-control" rows="12" style="font-family:monospace">${_chEsc(_chDefaultPayload())}</textarea>
        </div>
      </div>

      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px">
        <button class="btn btn-primary" data-lk-click="${_lkN}_chRunCall()">▶ Lancer le test</button>
        <button class="btn" data-lk-click="${_lkN}_chClearOutput()">Effacer la réponse</button>
        <button class="btn" data-lk-click="${_lkN}_chOuvrirConfig()">${lk('settings')} Ouvrir la config serveur</button>
        <span id="ch_status_msg" style="font-size:12px;color:var(--gray-text)"></span>
      </div>

      <div style="margin-top:18px">
        <label style="display:block;font-size:12px;font-weight:700;color:var(--gray-text);margin-bottom:6px">Réponse backend</label>
        <pre id="ch_output" style="margin:0;background:#0f172a;color:#e2e8f0;padding:16px;border-radius:14px;min-height:220px;overflow:auto;font-size:12px;line-height:1.5">En attente d’un test…</pre>
      </div>
    </div>
  </div>`;
}

function _bindChorusPage(status){
  const msg = document.getElementById('ch_status_msg');
  if (msg) {
    if (!status.service_active) msg.textContent = 'Le proxy Chorus est actuellement désactivé dans la configuration serveur.';
    else if (!status.client_configured) msg.textContent = 'Renseigne le Client ID et le Client Secret avant le premier test.';
    else if (!status.technical_account_configured) msg.textContent = 'Le compte technique Chorus est requis pour les appels API.';
    else msg.textContent = 'Configuration détectée. Tu peux lancer un test.';
  }
}

function _chLoadExample(kind){
  const pathEl = document.getElementById('ch_path');
  const payloadEl = document.getElementById('ch_payload');
  if (!pathEl || !payloadEl) return;
  if (kind === 'structures') {
    pathEl.value = '/cpro/utilisateurs/v1/monCompte/recuperer/rattachements';
    payloadEl.value = '{\n  "parametresRecherche": { "nbResultatsParPage": 50, "pageResultatDemandee": 1 }\n}';
    return;
  }
  pathEl.value = '/cpro/factures/v1/rechercher/recipiendaire';
  payloadEl.value = _chDefaultPayload();
}

async function _chTestToken(){
  const out = document.getElementById('ch_output');
  const msg = document.getElementById('ch_status_msg');
  if (out) out.textContent = 'Test OAuth2 en cours…';
  if (msg) msg.textContent = 'Récupération du token OAuth2…';
  try {
    const data = await ChorusApi.tokenTest();
    if (out) out.textContent = _chPretty(data);
    if (msg) msg.textContent = 'OAuth2 OK.';
  } catch(e) {
    if (out) out.textContent = e.message || 'Erreur OAuth2';
    if (msg) msg.textContent = 'Échec OAuth2.';
  }
}

async function _chRunCall(){
  const pathEl = document.getElementById('ch_path');
  const payloadEl = document.getElementById('ch_payload');
  const out = document.getElementById('ch_output');
  const msg = document.getElementById('ch_status_msg');
  if (!pathEl || !payloadEl || !out) return;

  let payload;
  try {
    payload = JSON.parse(payloadEl.value || '{}');
  } catch(e) {
    out.textContent = 'Payload JSON invalide : ' + e.message;
    if (msg) msg.textContent = 'Corrige le JSON avant de relancer.';
    return;
  }

  out.textContent = 'Appel Chorus en cours…';
  if (msg) msg.textContent = 'Envoi du POST via le proxy backend…';
  try {
    const data = await ChorusApi.call(pathEl.value.trim(), payload);
    out.textContent = _chPretty(data);
    if (msg) msg.textContent = 'Réponse reçue.';
  } catch(e) {
    out.textContent = e.message || 'Erreur Chorus Pro';
    if (msg) msg.textContent = 'Le test a échoué. Vérifie le chemin, le payload et la configuration.';
  }
}

function _chClearOutput(){
  const out = document.getElementById('ch_output');
  const msg = document.getElementById('ch_status_msg');
  if (out) out.textContent = 'En attente d’un test…';
  if (msg) msg.textContent = '';
}


// ══════════════════════════════════════════════════════════════════════════════
//  FACTURES REÇUES
// ══════════════════════════════════════════════════════════════════════════════

const _chState = { status: null, factures: {}, page: 1, pages: 1, total: 0, interventions: null };

const _CH_STATUTS = {
  DEPOSEE: 'Déposée', EN_COURS_ACHEMINEMENT: 'En cours d’acheminement',
  MISE_A_DISPOSITION: 'Mise à dispo.', MISE_A_DISPOSITION_COMPTABLE: 'Mise à dispo. compta.',
  A_RECYCLER: 'À recycler', REJETEE: 'Rejetée', SUSPENDUE: 'Suspendue', COMPLETEE: 'Complétée',
  SERVICE_FAIT: 'Service fait', MANDATEE: 'Mandatée', MISE_EN_PAIEMENT: 'Mise en paiement',
  COMPTABILISEE: 'Comptabilisée', A_VALIDER_1: 'À valider', VALIDEE_1: 'Validée',
};
function _chStatut(code){
  const c = String(code || '');
  const lib = _CH_STATUTS[c] || (c ? c.charAt(0) + c.slice(1).toLowerCase().replace(/_/g,' ') : '—');
  const coul = /REJET|SUSPEN|RECYCL/.test(c) ? 'red' : /PAIEMENT|MANDAT|COMPTABILIS/.test(c) ? 'teal' : /SERVICE_FAIT|COMPLET|VALIDE/.test(c) ? 'blue' : 'gray';
  return `<span class="badge badge-${coul}" title="${escHtml(c)}">${escHtml(lib)}</span>`;
}
function _chMon(v, devise){
  const n = Number(v || 0);
  try { return n.toLocaleString('fr-FR', { style: 'currency', currency: devise || 'EUR' }); }
  catch(_) { return n.toFixed(2) + ' ' + (devise || '€'); }
}
function _chDateFr(d){ return d ? String(d).split('-').reverse().join('/') : '—'; }
function _chIso(dt){
  const z = n => String(n).padStart(2, '0');
  return dt.getFullYear() + '-' + z(dt.getMonth() + 1) + '-' + z(dt.getDate());
}

function _chOnglet(nom){
  ['recues','console'].forEach(n => {
    const p = document.getElementById('chOnglet_' + n), b = document.getElementById('chTab_' + n);
    if (p) p.style.display = n === nom ? 'block' : 'none';
    if (b) b.classList.toggle('btn-primary', n === nom);
  });
}

function _chNonPret(status){
  if (status.adresse_refusee) {
    return `<div class="card" style="padding:22px"><div style="font-size:18px;font-weight:800;margin-bottom:8px">Adresse Chorus Pro refusée</div>
      <div style="font-size:13px;color:var(--gray-text)">${escHtml(status.adresse_refusee)}. Larka n'envoie les identifiants qu'aux serveurs de PISTE et de Chorus Pro (ou au simulateur local, en sandbox).</div>
      <button class="btn btn-primary" style="margin-top:14px" data-lk-click="${_lkN}_chOuvrirConfig()">${lk('settings')} Ouvrir la config serveur</button></div>`;
  }
  const manque = [];
  if (!status.service_active) manque.push('activer le service');
  if (!status.client_configured) manque.push('renseigner le Client ID et le Client Secret PISTE');
  if (!status.technical_account_configured) manque.push('renseigner le compte technique Chorus Pro');
  return `<div class="card" style="padding:22px">
    <div style="font-size:18px;font-weight:800;margin-bottom:8px">Chorus Pro n’est pas encore prêt</div>
    <div style="font-size:13px;color:var(--gray-text)">Dans Configuration → Serveur → Chorus Pro, il reste à : ${escHtml(manque.join(', '))}.</div>
    <div style="font-size:13px;color:var(--gray-text);margin-top:8px">Pour essayer sans compte : lancez <code>php api/outils/chorus-simulateur.php</code> sur le serveur, puis renseignez ses deux URL et des identifiants quelconques.</div>
    <button class="btn btn-primary" style="margin-top:14px" data-lk-click="${_lkN}_chOuvrirConfig()">${lk('settings')} Ouvrir la config serveur</button>
  </div>`;
}

function _chRenderRecues(){
  const zone = document.getElementById('chOnglet_recues');
  if (!zone) return;
  const st = _chState.status || {};
  const au = new Date(), du = new Date(); du.setDate(du.getDate() - 90);
  zone.innerHTML = `
    <div class="card" style="padding:18px">
      <div style="margin-bottom:12px">
        <div style="font-size:18px;font-weight:800">Factures reçues <span class="badge badge-orange" style="font-size:11px;vertical-align:middle" title="Fonction en préversion : à valider sur Chorus Pro (qualification) avant de s'y fier">Préversion</span></div>
        <div style="font-size:12px;color:var(--gray-text)">Factures déposées sur Chorus Pro pour votre structure — ${escHtml(st.environment || 'sandbox')}${st.official_mode ? '' : ' · simulateur local'}</div>
        ${st.structure_filtree ? '' : `<div style="font-size:12px;color:var(--orange,#b45309);margin-top:4px">${lk('triangle-exclamation-point','warn')} Aucune structure désignée : le compte technique montre les factures de toutes les structures de son gestionnaire principal. Renseignez l’identifiant de la structure dans la configuration.</div>`}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;align-items:end">
        <div class="form-group" style="margin:0"><label class="form-label">Déposée du</label><input type="date" class="form-control" id="chF_du" value="${_chIso(du)}"></div>
        <div class="form-group" style="margin:0"><label class="form-label">au</label><input type="date" class="form-control" id="chF_au" value="${_chIso(au)}"></div>
        <div class="form-group" style="margin:0"><label class="form-label">N° facture</label><input class="form-control" id="chF_num" placeholder="F-2026-…"></div>
        <div class="form-group" style="margin:0"><label class="form-label">N° EJ / bon de commande</label><input class="form-control" id="chF_ej"></div>
        <div class="form-group" style="margin:0"><label class="form-label">N° marché</label><input class="form-control" id="chF_marche"></div>
        <div class="form-group" style="margin:0"><label class="form-label">Service fait (Larka)</label><select class="form-control" id="chF_sf" data-lk-change="${_lkN}_chFiltrerSf()">
          <option value="">Tous</option><option value="pret">Prêt à constater</option><option value="en_cours">Interventions en cours</option>
          <option value="constate">Constaté</option><option value="non_importee">Pas encore dans Larka</option></select></div>
        <button class="btn btn-primary" data-lk-click="${_lkN}_chChercher(1)">${lk('search')} Rechercher</button>
      </div>
      <div id="chRecuesRes" style="margin-top:16px"></div>
    </div>`;
  ['chF_num','chF_ej','chF_marche'].forEach(id => document.getElementById(id)?.addEventListener('keydown', e => { if (e.key === 'Enter') _chChercher(1); }));
  _chChercher(1);
}

async function _chChercher(page){
  const res = document.getElementById('chRecuesRes');
  if (!res) return;
  res.innerHTML = `<div style="padding:18px;color:var(--gray-text)">Interrogation de Chorus Pro…</div>`;
  const v = id => (document.getElementById(id)?.value || '').trim();
  try {
    const r = await ChorusApi.recues({ page, du: v('chF_du'), au: v('chF_au'), numero: v('chF_num'), ej: v('chF_ej'), marche: v('chF_marche') });
    _chState.page = r.page || page; _chState.pages = r.pages || 1; _chState.total = r.total || 0;
    _chState.factures = {};
    (r.factures || []).forEach(f => { _chState.factures[f.idFacture] = f; });
    res.innerHTML = _chTableRecues(r.factures || []);
    _chFiltrerSf();
  } catch(e) {
    res.innerHTML = `<div style="padding:12px;border-radius:8px;background:var(--red-light,#fee2e2);color:var(--red,#b91c1c);font-size:13px">${lk('triangle-exclamation-point','warn')} ${escHtml(e.message || 'Erreur Chorus Pro')}</div>`;
  }
}

function _chTableRecues(liste){
  if (!liste.length) return `<div style="padding:18px;color:var(--gray-text)">Aucune facture reçue sur cette période.</div>`;
  const lignes = liste.map(f => `
    <tr data-sf="${escHtml(f.larka ? ((f.larka.sf || {}).etat || '') : 'non_importee')}">
      <td>${escHtml(_chDateFr(f.dateDepot))}</td>
      <td style="white-space:nowrap"><strong>${escHtml(f.numeroFacture || '—')}</strong>${f.typeFacture && f.typeFacture !== 'FACTURE' ? ` <span class="badge badge-orange">${escHtml(f.typeFacture)}</span>` : ''}<div style="font-size:11px;color:var(--gray-text)">du ${escHtml(_chDateFr(f.dateFacture))}${f.numeroBonCommande ? ' · EJ ' + escHtml(f.numeroBonCommande) : ''}</div></td>
      <td style="min-width:130px">${escHtml(f.fournisseur || '—')}<div style="font-size:11px;color:var(--gray-text)">${escHtml(f.codeFournisseur || '')}</div></td>
      <td style="text-align:right;white-space:nowrap">${escHtml(_chMon(f.montantHT, f.devise))}</td>
      <td style="text-align:right;white-space:nowrap;font-weight:600">${escHtml(_chMon(f.montantTTC, f.devise))}</td>
      <td>${_chStatut(f.statut)}</td>
      <td>${f.larka ? `<div style="font-size:11px;color:var(--gray-text);margin-bottom:3px" title="Facture dans Larka">${escHtml(f.larka.numero || ('#' + f.larka.id))}</div>${_chSfBadge(f)}` : '<span style="color:var(--gray-text)">—</span>'}</td>
      <td><div style="display:flex;gap:4px;justify-content:flex-end;align-items:center;white-space:nowrap">
        <button class="icon-btn" title="Ouvrir le PDF" data-lk-click="${_lkN}_chPdf(${jsArg(f.idFacture)})">${lk('file-text')}</button>
        <button class="icon-btn" title="Détail Chorus" data-lk-click="${_lkN}_chDetail(${jsArg(f.idFacture)})">${lk('eye')}</button>
        <button class="btn btn-sm ${f.larka ? 'btn-secondary' : 'btn-primary'}" data-lk-click="${_lkN}_chImporter(${jsArg(f.idFacture)})">${f.larka ? 'Rattacher' : 'Importer'}</button>
      </div></td>
    </tr>`).join('');
  const nav = _chState.pages > 1 ? `
    <div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:10px;font-size:13px">
      <button class="btn btn-sm" ${_chState.page <= 1 ? 'disabled' : ''} data-lk-click="${_lkN}_chChercher(${_chState.page - 1})">‹ Précédente</button>
      <span>Page ${_chState.page} / ${_chState.pages}</span>
      <button class="btn btn-sm" ${_chState.page >= _chState.pages ? 'disabled' : ''} data-lk-click="${_lkN}_chChercher(${_chState.page + 1})">Suivante ›</button>
    </div>` : '';
  return `
    <div style="font-size:12px;color:var(--gray-text);margin-bottom:6px">${Number(_chState.total)} facture(s)</div>
    <div class="table-wrap" style="overflow-x:auto">
      <table class="data-table" style="width:100%;font-size:13px">
        <thead><tr><th>Dépôt</th><th>N° facture</th><th>Fournisseur</th><th style="text-align:right">HT</th><th style="text-align:right">TTC</th><th>Statut Chorus</th><th title="Facture dans Larka et service fait">Larka · SF</th><th></th></tr></thead>
        <tbody>${lignes}</tbody>
      </table>
    </div>${nav}`;
}

function _chPdf(idFacture){
  window.open('api/index.php?action=chorus_recue_pdf&inline=1&idFacture=' + encodeURIComponent(idFacture), '_blank', 'noopener');
}

async function _chDetail(idFacture){
  const f = _chState.factures[idFacture] || {};
  openModal('Facture ' + (f.numeroFacture || idFacture), `<div style="color:var(--gray-text)">Chargement depuis Chorus Pro…</div>`, null, null, 'Fermer');
  try {
    const r = await ChorusApi.recueDetail(idFacture);
    const lig = (k, v) => `<div style="display:flex;gap:10px;padding:5px 0;border-bottom:1px solid var(--gray-border);font-size:13px"><span style="width:180px;flex-shrink:0;color:var(--gray-text)">${escHtml(k)}</span><span style="flex:1">${v}</span></div>`;
    document.getElementById('modalBody').innerHTML = `
      ${lig('Fournisseur', escHtml(f.fournisseur || '—') + (f.codeFournisseur ? ` <span style="color:var(--gray-text)">(${escHtml(f.codeFournisseur)})</span>` : ''))}
      ${lig('Service exécutant', escHtml(f.serviceExecutant || '—'))}
      ${lig('Date facture / dépôt', escHtml(_chDateFr(f.dateFacture)) + ' / ' + escHtml(_chDateFr(f.dateDepot)))}
      ${lig('Engagement juridique', escHtml(f.numeroBonCommande || '—'))}
      ${lig('Marché', escHtml(f.numeroMarche || '—'))}
      ${lig('Montants', `HT ${escHtml(_chMon(f.montantHT, f.devise))} · TTC <strong>${escHtml(_chMon(f.montantTTC, f.devise))}</strong> · à payer ${escHtml(_chMon(f.montantAPayer, f.devise))}`)}
      ${lig('Statut Chorus', _chStatut(f.statut))}
      ${lig('Dans Larka', r.larka ? escHtml(r.larka.numero) : 'Non importée')}
      <details style="margin-top:12px"><summary style="cursor:pointer;font-size:12px;color:var(--gray-text)">Réponse complète de Chorus Pro</summary>
        <pre style="margin-top:8px;max-height:320px;overflow:auto;background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;font-size:11px">${escHtml(_chPretty(r.facture))}</pre>
      </details>`;
  } catch(e) {
    document.getElementById('modalBody').innerHTML = `<div style="color:var(--red,#b91c1c)">${escHtml(e.message || 'Erreur')}</div>`;
  }
}

/* ── Import dans la facturation de Larka ─────────────────────────────────── */

let _chImport = { f: null, lignes: [] };

async function _chImporter(idFacture){
  const f = _chState.factures[idFacture];
  if (!f) return;
  _chImport = { f, lignes: [] };
  if (!_chState.interventions) {
    try { _chState.interventions = await InterventionsApi.getAll(); }
    catch(_) { _chState.interventions = []; }
  }
  openModal((f.larka ? 'Rattacher ' : 'Importer ') + (f.numeroFacture || idFacture), `
    <div style="font-size:13px;margin-bottom:12px;padding:10px;background:var(--gray-bg);border-radius:8px">
      <strong>${escHtml(f.fournisseur || '—')}</strong> · TTC <strong>${escHtml(_chMon(f.montantTTC, f.devise))}</strong> · HT ${escHtml(_chMon(f.montantHT, f.devise))}
      ${f.numeroBonCommande ? ` · EJ ${escHtml(f.numeroBonCommande)}` : ''}
      ${f.larka ? `<div style="margin-top:6px;color:var(--teal)">${lk('check')} Déjà importée (${escHtml(f.larka.numero)}) : seules les interventions ajoutées ici seront rattachées.</div>` : ''}
    </div>
    ${f.larka ? '' : `<div class="form-grid">
      <div class="form-group"><label class="form-label">CBDC / CHMA</label><input class="form-control" id="chI_budget" placeholder="CBDC, CHMA…"></div>
      <div class="form-group" style="display:flex;align-items:flex-end"><label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" id="chI_pdf" checked> Conserver le PDF dans Larka</label></div>
    </div>`}
    <div class="form-group" style="margin-top:6px">
      <label class="form-label">Interventions couvertes par cette facture</label>
      <input class="form-control" id="chI_cherche" placeholder="Rechercher par n°, description, lieu, société…" data-lk-input="${_lkN}_chImportSuggestions()">
      <div id="chI_sugg" style="max-height:180px;overflow:auto;margin-top:6px"></div>
    </div>
    <div id="chI_lignes" style="margin-top:8px"></div>`, _chImportValider, f.larka ? 'Rattacher' : 'Importer');
  _chImportSuggestions();
  _chImportLignes();
}

function _chTxt(i){ return [i.Numero, i.Description, i.Lieu, i.ContratSociete, i.SocieteManuelle, i.BienLabel].filter(Boolean).join(' ').toLowerCase(); }

function _chImportSuggestions(){
  const zone = document.getElementById('chI_sugg');
  if (!zone) return;
  const q = (document.getElementById('chI_cherche')?.value || '').trim().toLowerCase();
  const pris = new Set(_chImport.lignes.map(l => l.id));
  const vides = ['sarl','sas','sasu','société','societe','services','service','générale','generale','maintenance'];
  const four = String(_chImport.f?.fournisseur || '').toLowerCase().split(/[\s&,.'-]+/).filter(m => m.length > 3 && !vides.includes(m));
  let liste = (_chState.interventions || []).filter(i => !pris.has(Number(i.Id)));
  let suggeres = false;
  if (q) liste = liste.filter(i => _chTxt(i).includes(q));
  else { liste = four.length ? liste.filter(i => four.some(m => _chTxt(i).includes(m))) : []; suggeres = true; }
  liste = liste.slice(0, 30);
  if (!liste.length) { zone.innerHTML = `<div style="font-size:12px;color:var(--gray-text);padding:4px 0">${q ? 'Aucune intervention trouvée.' : 'Tapez pour rechercher une intervention.'}</div>`; return; }
  zone.innerHTML = (suggeres ? `<div style="font-size:11px;color:var(--gray-text);margin-bottom:4px">Suggestions (société proche du fournisseur)</div>` : '') + liste.map(i => `
    <div style="display:flex;gap:8px;align-items:center;padding:5px 6px;border-bottom:1px solid var(--gray-border);font-size:12px;cursor:pointer" data-lk-click="${_lkN}_chImportAjouter(${Number(i.Id)})">
      <strong style="min-width:90px">${escHtml(i.Numero || ('#' + i.Id))}</strong>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(i.Description || '')}</span>
      <span style="color:var(--gray-text)">${escHtml(i.ContratSociete || i.SocieteManuelle || '')}</span>
      <span style="color:var(--blue)">${lk('plus')}</span>
    </div>`).join('');
}

function _chImportAjouter(id){
  const i = (_chState.interventions || []).find(x => Number(x.Id) === Number(id));
  if (!i) return;
  const reste = Number(_chImport.f.montantTTC || 0) - _chImport.lignes.reduce((t, l) => t + Number(l.montant || 0), 0);
  _chImport.lignes.push({ id: Number(i.Id), numero: i.Numero || ('#' + i.Id), desc: i.Description || '', montant: Math.max(0, Math.round(reste * 100) / 100) });
  _chImportSuggestions(); _chImportLignes();
}
function _chImportRetirer(id){ _chImport.lignes = _chImport.lignes.filter(l => l.id !== id); _chImportSuggestions(); _chImportLignes(); }
function _chImportMontant(id, v){ const l = _chImport.lignes.find(x => x.id === id); if (l) l.montant = parseFloat(v) || 0; _chImportTotal(); }

function _chImportLignes(){
  const zone = document.getElementById('chI_lignes');
  if (!zone) return;
  if (!_chImport.lignes.length) { zone.innerHTML = `<div style="font-size:12px;color:var(--gray-text)">Aucune intervention rattachée : la facture peut être importée seule et rattachée plus tard.</div>`; return; }
  zone.innerHTML = _chImport.lignes.map(l => `
    <div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--gray-border);font-size:13px">
      <strong style="min-width:90px">${escHtml(l.numero)}</strong>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gray-text)">${escHtml(l.desc)}</span>
      <input type="number" step="0.01" class="form-control" style="width:120px" value="${escHtml(String(l.montant))}" data-lk-input="${_lkN}_chImportMontant(${l.id}, this.value)" title="Part de la facture imputée à cette intervention (€)">
      <button class="icon-btn delete" title="Retirer" data-lk-click="${_lkN}_chImportRetirer(${l.id})">${lk('x')}</button>
    </div>`).join('') + `<div id="chI_total" style="font-size:12px;margin-top:6px"></div>`;
  _chImportTotal();
}
function _chImportTotal(){
  const el = document.getElementById('chI_total');
  if (!el) return;
  const t = _chImport.lignes.reduce((s, l) => s + Number(l.montant || 0), 0);
  const ttc = Number(_chImport.f.montantTTC || 0);
  const ecart = Math.round((ttc - t) * 100) / 100;
  el.innerHTML = `Réparti : <strong>${escHtml(_chMon(t))}</strong> sur ${escHtml(_chMon(ttc))}` + (ecart ? ` · <span style="color:var(--orange,#b45309)">écart ${escHtml(_chMon(ecart))}</span>` : ` · <span style="color:var(--teal)">${lk('check')} complet</span>`);
}

async function _chImportValider(){
  const f = _chImport.f;
  const r = await ChorusApi.recueImporter({
    facture: f,
    typeBudget: document.getElementById('chI_budget')?.value?.trim() || '',
    joindre_pdf: !!document.getElementById('chI_pdf')?.checked,
    interventions: _chImport.lignes.map(l => ({ id: l.id, montant: l.montant })),
  });
  closeModal();
  const n = _chImport.lignes.length;
  toast((r.deja_importee ? 'Facture rattachée' : 'Facture importée') + (n ? ` à ${n} intervention(s)` : '') + (r.pdf ? ' · PDF conservé' : ''), 'success');
  (r.avertissements || []).forEach(a => toast(a, 'warning'));
  const nbRemplis = Object.keys(r.suivi_admin || {}).length;
  if (nbRemplis) toast(`Suivi administratif complété depuis Chorus Pro pour ${nbRemplis} intervention(s) (champs vides seulement).`, 'info');
  _chState.interventions = null;
  _chChercher(_chState.page);
}


/* ── Service fait (déduit des interventions, constaté dans Larka) ─────────── */

const _CH_SF_CHORUS = /SERVICE_FAIT|MANDAT|PAIEMENT|COMPTABILIS/;

function _chSfBadge(f){
  if (!f.larka) return '<span style="color:var(--gray-text);font-size:12px">—</span>';
  const sf = f.larka.sf || {};
  const ouvrir = `data-lk-click="${_lkN}_chServiceFait(${jsArg(f.idFacture)})" style="cursor:pointer;border:none"`;
  // Chorus a avancé sans constatation dans Larka : on le signale, sans rien bloquer.
  const ecart = sf.etat !== 'constate' && _CH_SF_CHORUS.test(String(f.statut || ''))
    ? `<div style="font-size:10px;color:var(--orange,#b45309);margin-top:2px" title="Chorus Pro indique un traitement avancé alors que le service fait n'est pas constaté dans Larka.">Chorus plus avancé</div>` : '';
  if (sf.etat === 'constate') return `<button class="badge badge-teal" ${ouvrir} title="Constaté par ${escHtml(sf.par || '?')}">${lk('check')} ${escHtml(_chDateFr(sf.date))}</button>`;
  if (sf.etat === 'pret') return `<button class="badge badge-blue" ${ouvrir} title="Toutes les interventions sont terminées">À constater</button>${ecart}`;
  if (sf.etat === 'en_cours') return `<button class="badge badge-orange" ${ouvrir} title="Interventions terminées / rattachées">Interv. ${Number(sf.terminees)}/${Number(sf.nb)}</button>${ecart}`;
  return `<button class="badge badge-gray" ${ouvrir} title="Aucune intervention rattachée">Sans interv.</button>${ecart}`;
}

function _chFiltrerSf(){
  const v = document.getElementById('chF_sf')?.value || '';
  document.querySelectorAll('#chRecuesRes tbody tr').forEach(tr => {
    tr.style.display = !v || tr.dataset.sf === v ? '' : 'none';
  });
}

async function _chServiceFait(idFacture){
  const f = _chState.factures[idFacture];
  if (!f || !f.larka) return;
  openModal('Service fait — ' + (f.numeroFacture || idFacture), `<div style="color:var(--gray-text)">Chargement…</div>`, null, null, 'Fermer');
  let e;
  try { e = await apiRequest('facture_service_fait&facture_id=' + Number(f.larka.id)); }
  catch (err) { document.getElementById('modalBody').innerHTML = `<div style="color:var(--red)">${escHtml(err.message)}</div>`; return; }
  const admin = true; // l'écran est déjà réservé aux gestionnaires
  const lignes = (e.interventions || []).map(i => `
    <div style="display:flex;gap:8px;align-items:center;padding:5px 0;border-bottom:1px solid var(--gray-border);font-size:13px">
      ${Number(i.Terminee) ? lk('circle-check','ok') : lk('hourglass')}
      <strong style="min-width:110px">${escHtml(i.Numero || ('#' + i.Id))}</strong>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--gray-text)">${escHtml(i.Description || '')}</span>
      <span class="badge badge-${Number(i.Terminee) ? 'teal' : 'orange'}">${escHtml(i.Statut || '—')}</span>
    </div>`).join('') || `<div style="font-size:12px;color:var(--gray-text)">Aucune intervention rattachée : utilisez « Rattacher » dans la liste.</div>`;
  const note = `<div style="font-size:11px;color:var(--gray-text);margin-top:12px">${lk('lock')} Constaté dans Larka uniquement : rien n'est envoyé à Chorus Pro, où le traitement de la facture reste libre.</div>`;
  if (e.etat === 'constate') {
    document.getElementById('modalBody').innerHTML = `
      <div style="padding:10px 12px;background:#f0fdf4;border-radius:8px;font-size:13px;margin-bottom:10px">${lk('circle-check','ok')} Service fait constaté le <strong>${escHtml(_chDateFr(e.date))}</strong> par <strong>${escHtml(e.par)}</strong>${e.motif ? `<div style="margin-top:4px;color:var(--gray-text)">Motif : ${escHtml(e.motif)}</div>` : ''}</div>
      ${lignes}
      ${admin ? `<div style="margin-top:14px"><label class="form-label">Annuler la constatation — motif (tracé)</label>
        <div style="display:flex;gap:6px"><input class="form-control" id="chSf_annul" placeholder="Motif de l'annulation"><button class="btn btn-danger btn-sm" data-lk-click="${_lkN}_chSfAnnuler(${jsArg(idFacture)})">Annuler</button></div></div>` : ''}
      ${note}`;
    return;
  }
  const pret = e.etat === 'pret';
  const corps = `
    <div style="font-size:13px;margin-bottom:8px">${pret
      ? `${lk('circle-check','ok')} Toutes les interventions rattachées (${Number(e.nb)}) sont terminées.`
      : `${lk('triangle-exclamation-point','warn')} ${e.nb ? (Number(e.nb) - Number(e.terminees)) + ' intervention(s) sur ' + Number(e.nb) + ' ne sont pas terminées.' : 'Aucune intervention rattachée.'} Vous pouvez constater quand même, en indiquant pourquoi.`}</div>
    ${lignes}
    <div class="form-grid" style="margin-top:12px">
      <div class="form-group"><label class="form-label">Date du service fait</label><input type="date" class="form-control" id="chSf_date" value="${_chIso(new Date())}" max="${_chIso(new Date())}"></div>
      <div class="form-group"><label class="form-label">Motif ${pret ? '(facultatif)' : '(obligatoire)'}</label><input class="form-control" id="chSf_motif" placeholder="${pret ? '' : 'Ex. : prestation réalisée, intervention non clôturée dans Larka'}"></div>
    </div>${note}`;
  openModal('Service fait — ' + (f.numeroFacture || idFacture), corps, async () => {
    const r = await apiRequest('facture_service_fait&facture_id=' + Number(f.larka.id), 'POST', {
      date: document.getElementById('chSf_date').value, motif: document.getElementById('chSf_motif').value.trim(),
    });
    f.larka.sf = { etat: r.etat, date: r.date, par: r.par, nb: r.nb, terminees: r.terminees };
    closeModal(); toast('Service fait constaté', 'success');
    _chRafraichirLigne(idFacture);
  }, 'Constater le service fait', 'Annuler');
}

async function _chSfAnnuler(idFacture){
  const f = _chState.factures[idFacture];
  const motif = (document.getElementById('chSf_annul')?.value || '').trim();
  if (!motif) { toast('Indiquez le motif de l’annulation.', 'error'); return; }
  try {
    const r = await apiRequest('facture_service_fait&facture_id=' + Number(f.larka.id) + '&motif=' + encodeURIComponent(motif), 'DELETE');
    f.larka.sf = { etat: r.etat, date: r.date, par: r.par, nb: r.nb, terminees: r.terminees };
    closeModal(); toast('Constatation annulée', 'success'); _chRafraichirLigne(idFacture);
  } catch (e) { toast(e.message, 'error'); }
}

function _chRafraichirLigne(idFacture){
  const res = document.getElementById('chRecuesRes');
  if (res) { res.innerHTML = _chTableRecues(Object.values(_chState.factures)); _chFiltrerSf(); }
}

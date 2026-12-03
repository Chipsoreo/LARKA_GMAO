/*
 * SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
 * SPDX-License-Identifier: LicenseRef-Larka-Proprietary
 *
 * This file is part of Larka, proprietary software by Mickaël Larcin.
 * All rights reserved. Use is subject to the license terms; copying,
 * distribution, modification or reverse-engineering without the author's
 * prior written permission is prohibited. See the LICENSE file for details.
 *
 * Extrait d'index.html (script « inline » devenu externe) : la CSP n'autorise
 * plus aucun élément <script> inline (script-src-elem 'self'). Chargé SANS
 * defer, à la même place : il s'exécute au même moment qu'avant.
 */
(function () {
  var modal = document.getElementById('termsModal');
  var body  = document.getElementById('termsBody');
  if (!modal || !body) return;
  function open(e) {
    if (e) e.preventDefault();
    modal.classList.add('open');
    if (!body.dataset.full) {
      fetch('LICENSE', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.text() : Promise.reject(); })
        .then(function (t) { if (t && t.length > 200) { body.textContent = t; body.dataset.full = '1'; } })
        .catch(function () { /* on garde le résumé intégré */ });
    }
  }
  function close() { modal.classList.remove('open'); }
  var lt = document.getElementById('loginTerms'); if (lt) lt.addEventListener('click', open);
  var tc = document.getElementById('termsClose'); if (tc) tc.addEventListener('click', close);
  modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
})();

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
let _animateLoginRunning = false;
function animateLogin(callback) {
  if (_animateLoginRunning) { callback(); return; }
  _animateLoginRunning = true;
  const cx = window.innerWidth  / 2;
  const cy = window.innerHeight / 2;

  const tc = document.createElement('canvas');
  tc.style.cssText = 'position:fixed;inset:0;z-index:9999;pointer-events:none';
  tc.width  = window.innerWidth;
  tc.height = window.innerHeight;
  document.body.appendChild(tc);
  const tctx = tc.getContext('2d');

  const maxR  = Math.hypot(window.innerWidth, window.innerHeight);
  const start = performance.now();
  const dur   = 1500;

  function frame(now) {
    // L'horodatage d'une image (requestAnimationFrame) peut PRÉCÉDER le
    // performance.now() pris juste avant : p était alors négatif, le rayon aussi,
    // createRadialGradient levait une exception… et la connexion restait bloquée
    // sur la roue d'attente (callback jamais appelé). On borne p à [0, 1].
    const p = Math.max(0, Math.min((now - start) / dur, 1));
    const e = p < 0.5 ? 4*p*p*p : 1 - Math.pow(-2*p+2,3)/2;

    tctx.clearRect(0, 0, tc.width, tc.height);
    const r = e * maxR * 1.1;
    const grad = tctx.createRadialGradient(cx, cy, 0, cx, cy, r);
grad.addColorStop(0,    `rgba(100,180,255,${0.80 * e})`);
    grad.addColorStop(0.3,  `rgba(60,140,230,${0.70 * e})`);
    grad.addColorStop(0.6,  `rgba(43,123,230,${0.60 * e})`);
    grad.addColorStop(0.85, `rgba(26,179,148,${0.35 * e})`);
    grad.addColorStop(1,    `rgba(0,0,0,0)`);
    tctx.beginPath();
    tctx.arc(cx, cy, r, 0, Math.PI * 2);
    tctx.fillStyle = grad;
    tctx.fill();

    if (p < 1) {
      requestAnimationFrame(frame);
    } else {
      callback();
      let fo = 1;
      function fadeOut() {
        fo -= 0.05;
        tctx.clearRect(0, 0, tc.width, tc.height);
        if (fo > 0) {
          tctx.globalAlpha = fo;
          tctx.fillStyle = 'rgba(255,255,255,0.95)';
          tctx.fillRect(0, 0, tc.width, tc.height);
          tctx.globalAlpha = 1;
          requestAnimationFrame(fadeOut);
        } else {
          document.body.removeChild(tc);
        }
      }
      setTimeout(fadeOut, 50);
    }
  }
  requestAnimationFrame(frame);
}

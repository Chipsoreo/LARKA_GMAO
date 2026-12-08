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
(function() {
  const canvas = document.getElementById('riverCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cssWidth = 0;
  let cssHeight = 0;
  let rafId = null;
  let running = false;
  let time = 0;

  function resize() {
    cssWidth = window.innerWidth;
    cssHeight = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    canvas.style.width = cssWidth + 'px';
    canvas.style.height = cssHeight + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize, { passive: true });

  const blobs = [
    { x: 0.2,  y: 0.3,  r: 0.52, color: [43,123,230],  speed: { x: 0.00008, y: 0.00006 }, t: 0   },
    { x: 0.7,  y: 0.5,  r: 0.48, color: [80,60,200],   speed: { x: 0.00007, y: 0.00009 }, t: 2   },
    { x: 0.4,  y: 0.1,  r: 0.42, color: [26,179,148],  speed: { x: 0.00010, y: 0.00005 }, t: 4   },
    { x: 0.15, y: 0.8,  r: 0.45, color: [100,80,220],  speed: { x: 0.00006, y: 0.00008 }, t: 1.5 },
    { x: 0.85, y: 0.3,  r: 0.40, color: [43,123,230],  speed: { x: 0.00009, y: 0.00007 }, t: 3   },
    { x: 0.55, y: 0.75, r: 0.44, color: [60,40,180],   speed: { x: 0.00007, y: 0.00006 }, t: 5   },
    { x: 0.35, y: 0.5,  r: 0.38, color: [26,179,148],  speed: { x: 0.00008, y: 0.00005 }, t: 7   },
  ];

  const lights = [];
  window.addEventListener('pointerdown', (e) => {
    if (prefersReducedMotion) return;
    lights.push({ x: e.clientX, y: e.clientY, r: 0, maxR: 160, alpha: 0, phase: 'in', life: 0 });
    if (!running && !document.hidden) startLoop();
  }, { passive: true });

  function drawAll() {
    if (!running) return;
    // App affichée → canvas masqué par CSS (body.app-mode) : inutile d'animer.
    if (document.body.classList.contains('app-mode')) { stopLoop(); return; }

    ctx.clearRect(0, 0, cssWidth, cssHeight);

    blobs.forEach(b => {
      const effectiveTime = prefersReducedMotion ? 0 : time;
      const cx = (b.x + Math.sin(effectiveTime * b.speed.x * 60 + b.t) * 0.25
                     + Math.sin(effectiveTime * b.speed.x * 37 + b.t + 1) * 0.12) * cssWidth;
      const cy = (b.y + Math.cos(effectiveTime * b.speed.y * 60 + b.t + 0.5) * 0.22
                     + Math.cos(effectiveTime * b.speed.y * 43 + b.t + 2) * 0.10) * cssHeight;
      const r  = b.r * Math.min(cssWidth, cssHeight);
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0,   `rgba(${b.color[0]},${b.color[1]},${b.color[2]},0.45)`);
      grad.addColorStop(0.4, `rgba(${b.color[0]},${b.color[1]},${b.color[2]},0.22)`);
      grad.addColorStop(0.7, `rgba(${b.color[0]},${b.color[1]},${b.color[2]},0.08)`);
      grad.addColorStop(1,   `rgba(${b.color[0]},${b.color[1]},${b.color[2]},0)`);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
    });

    if (!prefersReducedMotion) {
      lights.forEach(l => {
        if (l.phase === 'in') {
          l.r     = Math.min(l.r + 4, l.maxR);
          l.alpha = Math.min(l.alpha + 0.03, 0.55);
          if (l.r >= l.maxR) l.phase = 'hold';
        } else if (l.phase === 'hold') {
          l.life++;
          if (l.life > 60) l.phase = 'out';
        } else {
          l.alpha = Math.max(l.alpha - 0.012, 0);
          l.r     = Math.min(l.r + 1, l.maxR * 1.3);
        }
        if (l.alpha <= 0.01) return;
        const grad = ctx.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r);
        grad.addColorStop(0,   `rgba(140,200,255,${l.alpha})`);
        grad.addColorStop(0.3, `rgba(80,160,240,${l.alpha * 0.6})`);
        grad.addColorStop(0.7, `rgba(43,123,230,${l.alpha * 0.2})`);
        grad.addColorStop(1,   `rgba(43,123,230,0)`);
        ctx.beginPath();
        ctx.arc(l.x, l.y, l.r, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
      });
      for (let i = lights.length - 1; i >= 0; i--) {
        if (lights[i].alpha <= 0.01 && lights[i].phase === 'out') lights.splice(i, 1);
      }
    }

    time += 1;

    if (prefersReducedMotion && lights.length === 0) {
      stopLoop();
      return;
    }

    rafId = requestAnimationFrame(drawAll);
  }

  function startLoop() {
    if (running) return;
    running = true;
    rafId = requestAnimationFrame(drawAll);
  }

  function stopLoop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else if (!document.body.classList.contains('app-mode')) startLoop();
  });

  // L'animation ne sert que sur l'écran de login. Une fois connecté, le canvas
  // est masqué (body.app-mode) mais la boucle rAF continuait de recalculer
  // 7 dégradés radiaux à 60 fps → CPU/batterie gaspillés pendant toute la
  // session. On stoppe à l'entrée dans l'app, on relance au logout.
  new MutationObserver(() => {
    if (document.body.classList.contains('app-mode')) stopLoop();
    else if (!document.hidden) startLoop();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // Hooks « branding » : recolorer et activer/désactiver le fond animé selon le
  // thème choisi par le Super Admin (appelés depuis applyLoginBranding).
  function _hexToRgb(h){ h=String(h||'').replace('#',''); if(h.length===3)h=h.split('').map(c=>c+c).join(''); const n=parseInt(h,16)||0; return [(n>>16)&255,(n>>8)&255,n&255]; }
  function _mix(a,b,t){ return [Math.round(a[0]+(b[0]-a[0])*t),Math.round(a[1]+(b[1]-a[1])*t),Math.round(a[2]+(b[2]-a[2])*t)]; }
  window.gmaoSetRiver = function(opts){
    opts = opts || {};
    if (opts.accent) {
      const base=_hexToRgb(opts.accent), white=[255,255,255], dark=[10,16,34];
      const palette=[ base, _mix(base,white,0.28), _mix(base,dark,0.35), _mix(base,white,0.12), _mix(base,dark,0.22) ];
      blobs.forEach((b,i)=>{ b.color = palette[i % palette.length]; });
    }
    if (opts.enabled === false) { canvas.style.display='none'; stopLoop(); }
    else { canvas.style.display=''; if (!document.body.classList.contains('app-mode') && !document.hidden) startLoop(); }
  };

  if (!document.body.classList.contains('app-mode')) startLoop();
})();

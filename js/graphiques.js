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
 * Larka — graphiques et statistiques (SVG), pour les modules déclaratifs et les pages d'API.
 *
 * Aucune bibliothèque : du SVG écrit ici, tout texte échappé, aucune couleur venue d'une
 * déclaration sans contrôle (#rrggbb seulement). Les couleurs des séries suivent un ordre
 * fixe (palette catégorielle validée pour le daltonisme, version claire et sombre dans
 * css/graphiques.css) ; une neuvième série n'invente pas de teinte, elle reprend la grise.
 *
 *   LarkaGraphiques.panneau({indicateurs, graphiques, tableaux}) → HTML
 *   LarkaGraphiques.graphique(g) / .indicateurs(liste) / .tableau(t) → HTML
 *   LarkaGraphiques.activer(conteneur) : infobulles au survol (écouteurs posés ici, pas d'attribut)
 *
 * Forme d'un graphique : {titre, forme: barres|barres_horizontales|courbe|aire|secteurs|anneau,
 *   etiquettes: [...], series: [{nom, couleur?, couleurs?: [...], rang?, valeurs: [...]}], format, unite, decimales}
 *   rang : place de la série dans la palette — sa couleur reste la même quand d'autres sont masquées.
 */
const LarkaGraphiques = (() => {
  'use strict';
  const NB_TEINTES = 8;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const couleurSure = (c) => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)) ? c : null;
  const teinte = (i) => i < NB_TEINTES ? `var(--lkg-${i + 1})` : 'var(--lkg-autre)';

  /** Valeur lisible : nombre, entier, monnaie, pourcentage, durée (minutes). */
  function format(v, f = 'nombre', unite = '', dec = 1) {
    if (v === null || v === undefined || v === '' || Number.isNaN(+v)) return '—';
    const n = +v;
    const nf = (d) => n.toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: d });
    let t;
    switch (f) {
      case 'entier': t = Math.round(n).toLocaleString('fr-FR'); break;
      case 'monnaie': t = n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Math.max(0, Math.min(dec, 2)) }); break;
      case 'pourcentage': t = nf(dec) + ' %'; break;
      case 'duree': { const m = Math.round(n); t = m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; break; }
      default: t = nf(Math.abs(n) >= 1000 ? 0 : dec);
    }
    return unite && f !== 'monnaie' && f !== 'pourcentage' && f !== 'duree' ? `${t} ${unite}` : t;
  }

  /** Graduations « rondes » de 0 (ou du minimum négatif) au maximum. */
  function graduations(min, max, n = 4) {
    if (min === max) { max = max === 0 ? 1 : max * 1.2; }
    const brut = (max - min) / n;
    const p = Math.pow(10, Math.floor(Math.log10(brut)));
    const pas = [1, 2, 2.5, 5, 10].map(k => k * p).find(k => k >= brut) || brut;
    const debut = Math.floor(min / pas) * pas, fin = Math.ceil(max / pas) * pas;
    const out = [];
    for (let v = debut; v <= fin + pas / 2; v += pas) out.push(+v.toFixed(10));
    return out;
  }

  /** Indicateurs : la valeur d'abord, en grand ; le libellé dessous. */
  function indicateurs(liste) {
    if (!liste || !liste.length) return '';
    return `<div class="lkg-indicateurs">${liste.map(i => {
      const c = couleurSure(i.couleur);
      return `<div class="lkg-indicateur"${c ? ` style="border-top-color:${c}"` : ''}>
        <div class="lkg-ind-valeur">${esc(format(i.valeur, i.format, i.unite, i.decimales))}</div>
        <div class="lkg-ind-libelle">${esc(i.libelle)}</div></div>`;
    }).join('')}</div>`;
  }

  function legende(series, forcer) {
    if (series.length < 2 && !forcer) return '';
    return `<div class="lkg-legende">${series.map((s, i) => `<span class="lkg-leg"><i style="background:${couleurSure(s.couleur) || teinte(s.rang ?? i)}"></i>${esc(s.nom || '—')}</span>`).join('')}</div>`;
  }

  /** Tableau des données d'un graphique (lecture sans couleur, copie, lecteurs d'écran). */
  function donnees(g) {
    const s = g.series || [];
    return `<details class="lkg-donnees"><summary>Voir les données</summary><table class="lkg-table"><thead><tr><th></th>${s.map(x => `<th>${esc(x.nom || g.titre || 'Valeur')}</th>`).join('')}</tr></thead>
      <tbody>${(g.etiquettes || []).map((e, k) => `<tr><td>${esc(e)}</td>${s.map(x => `<td>${esc(format(x.valeurs[k], g.format, g.unite, g.decimales))}</td>`).join('')}</tr>`).join('')}</tbody></table></details>`;
  }

  function info(etiquette, lignes) {
    return esc(JSON.stringify({ t: etiquette, l: lignes }));
  }

  // ── Barres (verticales ou horizontales, empilées quand il y a des séries) ──
  function barres(g, horizontal, W0) {
    const et = g.etiquettes || [], s = g.series || [];
    const n = et.length;
    if (!n) return '<p class="lkg-vide">Aucune donnée.</p>';
    const totaux = et.map((_, k) => s.reduce((a, x) => a + Math.max(0, +x.valeurs[k] || 0), 0));
    const negs = et.map((_, k) => s.reduce((a, x) => a + Math.min(0, +x.valeurs[k] || 0), 0));
    const ticks = graduations(Math.min(0, ...negs), Math.max(0, ...totaux));
    const vmin = ticks[0], vmax = ticks[ticks.length - 1];
    const fmt = (v) => format(v, g.format, '', g.decimales);
    const unSeul = s.length === 1;
    const coul = (i, k) => (unSeul && s[0].couleurs && couleurSure(s[0].couleurs[k])) || couleurSure(s[i].couleur) || (unSeul ? (couleurSure(g.couleur) || teinte(s[0].rang ?? 0)) : teinte(s[i].rang ?? i));
    if (horizontal) {
      const hb = 22, gap = 8, gauche = Math.min(150, Math.round((W0 || 640) * 0.3)), W = W0 || 640, droite = 60;
      const H = n * (hb + gap) + 26;
      const x = (v) => gauche + (v - vmin) / (vmax - vmin) * (W - gauche - droite);
      let svg = ticks.map(t => `<line class="lkg-grille" x1="${x(t)}" x2="${x(t)}" y1="0" y2="${H - 22}"/><text class="lkg-axe" x="${x(t)}" y="${H - 6}" text-anchor="middle">${esc(fmt(t))}</text>`).join('');
      et.forEach((e, k) => {
        const y = k * (hb + gap) + 4;
        let pos = 0, neg = 0;
        svg += `<text class="lkg-axe" x="${gauche - 8}" y="${y + hb / 2 + 4}" text-anchor="end">${esc(e.length > 24 ? e.slice(0, 23) + '…' : e)}</text>`;
        s.forEach((ser, i) => {
          const v = +ser.valeurs[k] || 0; if (!v) return;
          const a = v >= 0 ? pos : neg + v, b = v >= 0 ? pos + v : neg;
          if (v >= 0) pos += v; else neg += v;
          svg += `<rect class="lkg-marque" x="${x(a) + 1}" y="${y}" width="${Math.max(1, x(b) - x(a) - 2)}" height="${hb}" rx="4" style="fill:${coul(i, k)}" data-lkg="${info(e, s.map(z => [z.nom || g.titre || '', fmt(z.valeurs[k])]))}"/>`;
        });
        if (unSeul) svg += `<text class="lkg-etiq" x="${x(Math.max(0, totaux[k])) + 6}" y="${y + hb / 2 + 4}">${esc(fmt(s[0].valeurs[k]))}</text>`;
      });
      return `<svg class="lkg-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(g.titre || 'Graphique')}">${svg}</svg>`;
    }
    const W = W0 || 640, H = 260, gauche = 52, bas = 46, haut = 10;
    const y = (v) => haut + (vmax - v) / (vmax - vmin) * (H - haut - bas);
    const larg = (W - gauche - 8) / n, lb = Math.max(2, Math.min(48, larg * 0.62));
    let svg = ticks.map(t => `<line class="lkg-grille" x1="${gauche}" x2="${W - 4}" y1="${y(t)}" y2="${y(t)}"/><text class="lkg-axe" x="${gauche - 6}" y="${y(t) + 4}" text-anchor="end">${esc(fmt(t))}</text>`).join('');
    const pasEt = pasEtiquettes(et, n, W - gauche, 54);
    et.forEach((e, k) => {
      const cx = gauche + larg * k + larg / 2;
      let pos = 0, neg = 0;
      s.forEach((ser, i) => {
        const v = +ser.valeurs[k] || 0; if (!v) return;
        const a = v >= 0 ? pos : neg + v, b = v >= 0 ? pos + v : neg;
        if (v >= 0) pos += v; else neg += v;
        svg += `<rect class="lkg-marque" x="${cx - lb / 2}" y="${y(b) + (i ? 1 : 0)}" width="${lb}" height="${Math.max(1, y(a) - y(b) - (i ? 1 : 0))}" rx="${lb > 10 ? 4 : 1}" style="fill:${coul(i, k)}" data-lkg="${info(e, s.map(z => [z.nom || g.titre || '', fmt(z.valeurs[k])]))}"/>`;
      });
      if (k % pasEt === 0) svg += `<text class="lkg-axe" x="${cx}" y="${H - bas + 16}" text-anchor="middle">${esc(e.length > 16 ? e.slice(0, 15) + '…' : e)}</text>`;
    });
    if (vmin < 0) svg += `<line class="lkg-zero" x1="${gauche}" x2="${W - 4}" y1="${y(0)}" y2="${y(0)}"/>`;
    return `<svg class="lkg-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(g.titre || 'Graphique')}">${svg}</svg>`;
  }

  // ── Courbes et aires : une ligne par série, croix de lecture au survol ──
  function courbe(g, aire, W0) {
    const et = g.etiquettes || [], s = g.series || [];
    const n = et.length;
    if (!n) return '<p class="lkg-vide">Aucune donnée.</p>';
    const tout = s.flatMap(x => x.valeurs).filter(v => v !== null && v !== undefined).map(Number);
    if (!tout.length) return '<p class="lkg-vide">Aucune donnée.</p>';
    const ticks = graduations(Math.min(0, ...tout), Math.max(...tout));
    const vmin = ticks[0], vmax = ticks[ticks.length - 1];
    const W = W0 || 640, H = 260, gauche = 52, bas = 46, haut = 10;
    const x = (k) => gauche + (n === 1 ? (W - gauche) / 2 : k * (W - gauche - 10) / (n - 1));
    const y = (v) => haut + (vmax - v) / (vmax - vmin) * (H - haut - bas);
    const fmt = (v) => format(v, g.format, '', g.decimales);
    let svg = ticks.map(t => `<line class="lkg-grille" x1="${gauche}" x2="${W - 4}" y1="${y(t)}" y2="${y(t)}"/><text class="lkg-axe" x="${gauche - 6}" y="${y(t) + 4}" text-anchor="end">${esc(fmt(t))}</text>`).join('');
    const pasEt = pasEtiquettes(et, n, W - gauche, 60);
    et.forEach((e, k) => { if (k % pasEt === 0) svg += `<text class="lkg-axe" x="${x(k)}" y="${H - bas + 16}" text-anchor="middle">${esc(e.length > 16 ? e.slice(0, 15) + '…' : e)}</text>`; });
    s.forEach((ser, i) => {
      const c = couleurSure(ser.couleur) || (s.length === 1 ? (couleurSure(g.couleur) || teinte(ser.rang ?? 0)) : teinte(ser.rang ?? i));
      // Une valeur absente coupe la ligne : on ne relie pas deux points à travers un trou.
      const morceaux = []; let cour = [];
      ser.valeurs.forEach((v, k) => { if (v === null || v === undefined) { if (cour.length) morceaux.push(cour); cour = []; } else cour.push([x(k), y(+v)]); });
      if (cour.length) morceaux.push(cour);
      for (const m of morceaux) {
        const d = m.map((p, j) => (j ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
        if (aire && m.length > 1) svg += `<path class="lkg-aire" d="${d} L${m[m.length - 1][0].toFixed(1)} ${y(Math.max(vmin, 0)).toFixed(1)} L${m[0][0].toFixed(1)} ${y(Math.max(vmin, 0)).toFixed(1)} Z" style="fill:${c}"/>`;
        svg += m.length > 1 ? `<path class="lkg-ligne" d="${d}" style="stroke:${c}"/>` : `<circle cx="${m[0][0]}" cy="${m[0][1]}" r="4" style="fill:${c}"/>`;
      }
    });
    // Bandes de survol, une par étiquette (cible plus large que le point).
    const lb = n === 1 ? W - gauche : (W - gauche - 10) / (n - 1);
    et.forEach((e, k) => {
      svg += `<rect class="lkg-zone" x="${x(k) - lb / 2}" y="${haut}" width="${lb}" height="${H - haut - bas}" data-x="${x(k)}" data-lkg="${info(e, s.map(z => [z.nom || g.titre || '', fmt(z.valeurs[k])]))}"/>`;
    });
    svg += `<line class="lkg-croix" x1="0" x2="0" y1="${haut}" y2="${H - bas}" style="display:none"/>`;
    return `<svg class="lkg-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(g.titre || 'Graphique')}">${svg}</svg>`;
  }

  // ── Secteurs et anneau : parts d'un tout, avec la légende chiffrée ──
  function secteurs(g, anneau) {
    const et = g.etiquettes || [], ser = (g.series || [])[0];
    if (!ser || !et.length) return '<p class="lkg-vide">Aucune donnée.</p>';
    const vals = ser.valeurs.map(v => Math.max(0, +v || 0));
    const total = vals.reduce((a, b) => a + b, 0);
    if (!total) return '<p class="lkg-vide">Aucune donnée.</p>';
    const R = 90, r = anneau ? 54 : 0, C = 100;
    let a0 = -Math.PI / 2, svg = '';
    const fmt = (v) => format(v, g.format, g.unite, g.decimales);
    vals.forEach((v, k) => {
      if (!v) return;
      const a1 = a0 + v / total * 2 * Math.PI;
      const coul = (ser.couleurs && couleurSure(ser.couleurs[k])) || teinte(k);
      const pt = (a, rr) => [C + rr * Math.cos(a), C + rr * Math.sin(a)];
      const grand = a1 - a0 > Math.PI ? 1 : 0;
      let d;
      if (v === total) d = anneau ? `M${C} ${C - R} A${R} ${R} 0 1 1 ${C - 0.01} ${C - R} L${C - 0.01} ${C - r} A${r} ${r} 0 1 0 ${C} ${C - r} Z` : `M${C} ${C - R} A${R} ${R} 0 1 1 ${C - 0.01} ${C - R} Z`;
      else {
        const [x1, y1] = pt(a0, R), [x2, y2] = pt(a1, R);
        d = anneau ? (() => { const [x3, y3] = pt(a1, r), [x4, y4] = pt(a0, r); return `M${x1} ${y1} A${R} ${R} 0 ${grand} 1 ${x2} ${y2} L${x3} ${y3} A${r} ${r} 0 ${grand} 0 ${x4} ${y4} Z`; })()
          : `M${C} ${C} L${x1} ${y1} A${R} ${R} 0 ${grand} 1 ${x2} ${y2} Z`;
      }
      svg += `<path class="lkg-marque lkg-part" d="${d}" style="fill:${coul}" data-lkg="${info(et[k], [[g.titre || '', fmt(v) + ' — ' + (v / total * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %']])}"/>`;
      a0 = a1;
    });
    if (anneau) svg += `<text class="lkg-centre" x="${C}" y="${C + 6}" text-anchor="middle">${esc(format(total, g.format, '', g.decimales))}</text>`;
    const leg = et.map((e, k) => vals[k] ? `<li><i style="background:${(ser.couleurs && couleurSure(ser.couleurs[k])) || teinte(k)}"></i><span>${esc(e)}</span><b>${esc(fmt(vals[k]))}</b><em>${(vals[k] / total * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %</em></li>` : '').join('');
    return `<div class="lkg-secteurs"><svg class="lkg-svg lkg-rond" viewBox="0 0 200 200" role="img" aria-label="${esc(g.titre || 'Graphique')}">${svg}</svg><ul class="lkg-leg-parts">${leg}</ul></div>`;
  }

  /** Une étiquette d'axe sur combien : assez d'espace pour la plus longue (11 px de texte, ≈ 6,2 px par caractère). */
  function pasEtiquettes(et, n, largeur, mini) {
    const plusLongue = Math.min(16, Math.max(1, ...et.slice(0, n).map(e => String(e ?? '').length)));
    const place = Math.max(mini, plusLongue * 6.2 + 16);
    return Math.max(1, Math.ceil(n * place / Math.max(1, largeur)));
  }

  /** Corps du graphique à une largeur donnée (en pixels réels : le texte garde sa taille). */
  function corps(g, W) {
    switch (g.forme) {
      case 'barres_horizontales': return barres(g, true, W);
      case 'courbe': return courbe(g, false, W);
      case 'aire': return courbe(g, true, W);
      case 'secteurs': return secteurs(g, false);
      case 'anneau': return secteurs(g, true);
      default: return barres(g, false, W);
    }
  }

  // Graphiques dessinés, redessinés à la largeur réelle de leur carte (activer()).
  const _specs = new Map();
  let _num = 0;

  function graphique(g) {
    const rond = g.forme === 'secteurs' || g.forme === 'anneau';
    const id = 'lkg' + (++_num);
    _specs.set(id, g);
    if (_specs.size > 400) _specs.delete(_specs.keys().next().value);
    return `<figure class="lkg-carte" data-lkg-id="${id}">${g.titre ? `<figcaption class="lkg-titre">${esc(g.titre)}${g.unite && !rond ? ` <span class="lkg-unite">(${esc(g.unite)})</span>` : ''}</figcaption>` : ''}
      ${rond ? '' : legende(g.series || [], g.legende)}<div class="lkg-corps">${corps(g, 640)}</div>${g.tronque ? '<p class="lkg-note">Trop de valeurs : seules les premières sont montrées.</p>' : ''}${donnees(g)}</figure>`;
  }

  function tableau(t) {
    const cols = t.colonnes || [];
    return `<figure class="lkg-carte lkg-large">${t.titre ? `<figcaption class="lkg-titre">${esc(t.titre)}</figcaption>` : ''}
      <div class="lkg-defile"><table class="lkg-table"><thead><tr><th>${esc(t.entete || '')}</th>${cols.map(c => `<th>${esc(c.libelle)}</th>`).join('')}</tr></thead>
      <tbody>${(t.lignes || []).map(l => `<tr><td>${esc(l.libelle)}</td>${cols.map((c, j) => `<td>${esc(format(l.valeurs[j], c.format, c.unite, c.decimales))}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length + 1}">Aucune donnée.</td></tr>`}</tbody></table></div>
      ${t.tronque ? '<p class="lkg-note">Trop de valeurs : seules les premières sont montrées.</p>' : ''}</figure>`;
  }

  function panneau(st) {
    if (!st) return '';
    return `<div class="lkg-panneau">${indicateurs(st.indicateurs)}
      ${(st.graphiques || []).length || (st.tableaux || []).length ? `<div class="lkg-grille-cartes">${(st.graphiques || []).map(graphique).join('')}${(st.tableaux || []).map(tableau).join('')}</div>` : ''}</div>`;
  }

  /** Redessine chaque graphique du conteneur à la largeur de sa carte. */
  function ajuster(conteneur) {
    conteneur.querySelectorAll('figure[data-lkg-id]').forEach(f => {
      const g = _specs.get(f.dataset.lkgId);
      const zone = f.querySelector('.lkg-corps');
      if (!g || !zone || g.forme === 'secteurs' || g.forme === 'anneau') return;
      const W = Math.max(280, Math.round(zone.clientWidth));
      if (+zone.dataset.largeur === W) return;
      zone.dataset.largeur = W;
      zone.innerHTML = corps(g, W);
    });
  }

  /** Infobulle au survol (et au doigt), posée par délégation sur le conteneur ; largeur suivie. */
  function activer(conteneur) {
    if (!conteneur) return;
    ajuster(conteneur);
    if (typeof ResizeObserver !== 'undefined' && !conteneur._lkgObs) {
      let t = null;
      conteneur._lkgObs = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => ajuster(conteneur), 120); });
      conteneur._lkgObs.observe(conteneur);
    }
    if (conteneur._lkgActif) return;
    conteneur._lkgActif = true;
    let bulle = null;
    const cacher = () => { if (bulle) bulle.style.display = 'none'; conteneur.querySelectorAll('.lkg-croix').forEach(l => { l.style.display = 'none'; }); };
    const montrer = (ev) => {
      const cible = ev.target.closest && ev.target.closest('[data-lkg]');
      if (!cible || !conteneur.contains(cible)) { cacher(); return; }
      let d; try { d = JSON.parse(cible.getAttribute('data-lkg')); } catch { return; }
      if (!bulle) { bulle = document.createElement('div'); bulle.className = 'lkg-bulle'; document.body.appendChild(bulle); }
      bulle.textContent = '';
      const t = document.createElement('div'); t.className = 'lkg-bulle-titre'; t.textContent = d.t; bulle.appendChild(t);
      for (const [nom, val] of d.l || []) {
        const l = document.createElement('div');
        const n = document.createElement('span'); n.textContent = nom ? nom + ' : ' : '';
        const v = document.createElement('b'); v.textContent = val;
        l.append(n, v); bulle.appendChild(l);
      }
      bulle.style.display = 'block';
      const x = (ev.touches ? ev.touches[0].clientX : ev.clientX), y = (ev.touches ? ev.touches[0].clientY : ev.clientY);
      const r = bulle.getBoundingClientRect();
      bulle.style.left = Math.min(window.innerWidth - r.width - 8, x + 14) + 'px';
      bulle.style.top = Math.max(8, y - r.height - 10) + 'px';
      const svg = cible.ownerSVGElement;
      if (cible.classList.contains('lkg-zone') && svg) {
        const croix = svg.querySelector('.lkg-croix');
        if (croix) { croix.setAttribute('x1', cible.dataset.x); croix.setAttribute('x2', cible.dataset.x); croix.style.display = ''; }
      }
    };
    conteneur.addEventListener('mousemove', montrer);
    conteneur.addEventListener('touchstart', montrer, { passive: true });
    conteneur.addEventListener('mouseleave', cacher);
  }

  return { panneau, graphique, indicateurs, tableau, activer, format };
})();
window.LarkaGraphiques = LarkaGraphiques;

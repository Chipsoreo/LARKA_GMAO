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
/**
 * Un THÈME est-il appliqué ?
 *
 * « _perso » désigne de simples retouches personnelles — une couleur, un fond
 * d'écran — qui cohabitent très bien avec le mode sombre. Un vrai thème, non :
 * il pose une palette complète.
 */
function larkaThemeActif() {
  const t = document.body.getAttribute('data-theme');
  return !!t && t !== '_perso';
}

/**
 * Le thème en place sait-il se mettre en sombre ?
 *
 * Un thème qui déclare « valeurs_sombre » porte ses deux palettes : le bouton
 * garde alors tout son sens, et bascule de l'une à l'autre. Sans variante, le
 * bouton reste refusé — activer dark-mode.css par-dessus un thème donnerait un
 * affichage incohérent.
 */
function larkaThemeAVariante() {
  return document.body.hasAttribute('data-variante');
}

/** Remet le libellé du bouton d'accord avec l'état réel de la page. */
function larkaMajBoutonSombre() {
  const btn = document.getElementById('btnDarkMode');
  if (!btn) return;
  if (larkaThemeActif() && larkaThemeAVariante()) {
    const on = document.body.getAttribute('data-variante') === 'sombre';
    btn.innerHTML = `<span class="icon">${on ? lk('sun') : lk('moon')}</span> ${on ? 'Mode clair' : 'Mode sombre'}`;
    btn.title = ''; btn.style.opacity = '';
    return;
  }
  if (larkaThemeActif()) {
    btn.innerHTML = '<span class="icon">' + lk('palette') + '</span> Couleurs du thème';
    btn.title = 'Un thème est appliqué : il définit ses propres couleurs. '
              + 'Retirez-le depuis Apparence pour revenir au mode clair/sombre.';
    btn.style.opacity = '.55';
    return;
  }
  const on = document.body.classList.contains('dark-mode');
  btn.innerHTML = `<span class="icon">${on ? lk('sun') : lk('moon')}</span> ${on ? 'Mode clair' : 'Mode sombre'}`;
  btn.title = '';
  btn.style.opacity = '';
}

/**
 * ⚠️ LE MODE SOMBRE ET LES THÈMES SE BATTAIENT.
 *
 * dark-mode.css écrit ses couleurs en dur, avec plus de cent « !important ».
 * Quand un thème est appliqué, la couche extensions retire donc « dark-mode ».
 * Mais la préférence restait à « 1 » dans le stockage local, et rien
 * n'empêchait de la réactiver : un clic remettait la classe, les deux couches
 * se superposaient, et le thème rendait n'importe quoi.
 *
 * Le bouton refuse maintenant tant qu'un thème est là, et dit pourquoi — plutôt
 * que de produire un affichage cassé sans explication.
 */
function toggleDarkMode() {
  // Le thème gère lui-même le sombre : on bascule sa variante, pas la feuille.
  if (larkaThemeActif() && larkaThemeAVariante()) {
    const on = document.body.getAttribute('data-variante') === 'sombre';
    localStorage.setItem('darkMode', on ? '0' : '1');
    if (typeof LarkaExtensions !== 'undefined') LarkaExtensions.appliquerHabillage();
    larkaMajBoutonSombre();
    return;
  }
  if (larkaThemeActif()) {
    if (typeof toast === 'function') {
      toast('Un thème est appliqué : il définit ses propres couleurs. '
          + 'Retirez-le depuis Apparence pour utiliser le mode sombre.', 'info');
    }
    return;
  }
  document.body.classList.toggle('dark-mode');
  localStorage.setItem('darkMode',
    document.body.classList.contains('dark-mode') ? '1' : '0');
  larkaMajBoutonSombre();
}

// Restaure la préférence. Si un thème prend la main ensuite, la couche
// extensions retirera la classe et rafraîchira le bouton.
if (localStorage.getItem('darkMode') === '1') {
  document.body.classList.add('dark-mode');
}

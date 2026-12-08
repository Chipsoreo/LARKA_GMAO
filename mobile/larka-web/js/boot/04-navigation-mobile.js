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
// ── Navigation mobile ────────────────────────────────────────────────────────

function _isMobileView() {
  return window.innerWidth <= 600;
}

function _getBottomNavPages() {
  const role = App.currentUser?.Role || '';
  if (role === 'Demandeur') {
    const pages = [
      { page: 'demandes',   icon: lk('file-pen-line'), label: 'Demandes'   },
      { page: 'historique', icon: lk('folder'), label: 'Historique'  },
    ];
    if (App._inventaireAgentActif) {
      pages.push({ page: 'inventaire_agent', icon: lk('package'), label: 'Mes biens' });
    }
    if (App._urgencesActif) {
      pages.push({ page: 'urgences', icon: lk('siren'), label: 'Urgences' });
    }
    return pages;
  }
  return [
    { page: 'dashboard',     icon: lk('chart-column'), label: 'Accueil'       },
    { page: 'interventions', icon: lk('wrench'), label: 'Interventions' },
    { page: 'demandes',      icon: lk('file-pen-line'), label: 'Demandes'      },
    { page: 'scan',          icon: lk('camera'), label: 'Scanner'       },
  ];
}

function buildBottomNav() {
  const nav = document.getElementById('bottomNav');
  if (!nav) return;
  const pages = _getBottomNavPages();
  const isDemandeur = App.currentUser?.Role === 'Demandeur';

  nav.innerHTML = pages.map(item => `
    <button class="bottom-nav-item ${App.currentPage === item.page ? 'active' : ''}"
      data-lk-click="${_lkN}navigate(${jsArg(item.page)}); updateBottomNav()">
      <span class="bottom-nav-icon">${item.icon}</span>
      <span class="bottom-nav-label">${item.label}</span>
    </button>
  `).join('') + `
    <button class="bottom-nav-item" data-lk-click="${_lkN}openMobileMenu()">
      <span class="bottom-nav-icon">${isDemandeur ? lk('user') : lk('menu')}</span>
      <span class="bottom-nav-label">${isDemandeur ? 'Profil' : 'Menu'}</span>
    </button>
  `;
}

function updateBottomNav() {
  const pages = _getBottomNavPages();
  document.querySelectorAll('#bottomNav .bottom-nav-item').forEach((btn, i) => {
    if (i < pages.length) {
      btn.classList.toggle('active', pages[i].page === App.currentPage);
    }
  });
}

// ── Menu plein écran mobile ──────────────────────────────────────────────────

function openMobileMenu() {
  const overlay = document.getElementById('mobileMenuOverlay');
  if (!overlay) return;

  const user = App.currentUser || {};
  const initiales = ((user.Prenom?.[0]||'') + (user.Nom?.[0]||'')).toUpperCase() || '?';
  const role = user.Role || '';
  const isAdmin = role === 'Admin';
  const isGestionnaire = role === 'Gestionnaire';
  const isDemandeur = role === 'Demandeur';

  // Construire les items du menu selon le rôle
  let items = '';

  function menuItem(page, icon, label) {
    const active = App.currentPage === page ? 'active' : '';
    return `<div class="mobile-menu-item ${active}" data-lk-click="${_lkN}mobileMenuNavigate(${jsArg(page)})">
      <span class="icon">${icon}</span>${label}</div>`;
  }

  // ── Vérifie la visibilité d'un onglet (mêmes règles que la sidebar) ──
  function _mobileShowNav(page) {
    // Modules désactivés au niveau tenant
    const disabled = App._disabledModules || [];
    if (disabled.includes(page)) return false;
    // Urgences : Admin/Gestionnaire voient toujours, autres seulement si activé
    if (page === 'urgences') {
      const isManager = (role === 'Admin' || role === 'Gestionnaire');
      if (!isManager && !App._urgencesActif) return false;
    }
    // Préférences utilisateur de visibilité
    const prefs = (typeof uiPrefsGet === 'function') ? uiPrefsGet() : {};
    const visibility = prefs.navVisibility || {};
    if (visibility[page] === false) return false;
    return true;
  }

  if (isDemandeur) {
    items += '<div class="mobile-menu-section-title">Mes demandes</div>';
    items += menuItem('demandes', lk('file-pen-line'), 'Nouvelle demande');
    items += menuItem('historique', lk('folder'), 'Mes demandes passées');
    items += '<div class="mobile-menu-section-title">Mon empreinte</div>';
    items += menuItem('mobilite_carbone', lk('car'), 'Mobilité carbone');
    // Inventaire agent : vérifier si activé (le flag est mis par buildSidebar)
    if (App._inventaireAgentActif) {
      items += '<div class="mobile-menu-section-title">Inventaire</div>';
      items += menuItem('inventaire_agent', lk('package'), 'Mes biens');
    }
    // Urgences pour Demandeur (si activé)
    if (_mobileShowNav('urgences')) {
      items += '<div class="mobile-menu-section-title">Sécurité</div>';
      items += menuItem('urgences', lk('siren'), 'Procédures d\'urgence');
    }
  } else {
    // ── Menu dynamique basé sur UI_NAV_ITEMS (mêmes items que la sidebar) ──
    const orderedItems = (typeof getOrderedNavItems === 'function')
      ? getOrderedNavItems()
      : (typeof UI_NAV_ITEMS !== 'undefined' ? UI_NAV_ITEMS.slice() : []);

    let lastSection = null;
    orderedItems.forEach(function(n) {
      if (!_mobileShowNav(n.page)) return;
      // Section header
      const sectionLabel = (typeof getSectionLabel === 'function') ? getSectionLabel(n.section) : n.section;
      if (n.section !== lastSection) {
        items += '<div class="mobile-menu-section-title">' + sectionLabel + '</div>';
        lastSection = n.section;
      }
      items += menuItem(n.page, n.icon, n.label);
    });

    // Scanner (pas dans UI_NAV_ITEMS mais utile sur mobile)
    items += '<div class="mobile-menu-section-title">Outils</div>';
    items += menuItem('scan', lk('camera'), 'Scanner');

    // Administration (Admin et Gestionnaire)
    if (isAdmin || isGestionnaire) {
      items += '<div class="mobile-menu-section-title" style="color:rgba(245,166,35,.5)">Administration</div>';
      if (isAdmin) {
        items += menuItem('utilisateurs', lk('users'), 'Gestion des comptes');
      }
      items += menuItem('configuration', lk('settings'), 'Configuration');
    }
  }

  // Actions en bas
  items += '<div style="margin-top:auto;padding-top:20px;border-top:1px solid rgba(255,255,255,.08)">';
  if ((user.Provider || 'local') === 'local') {
    items += `<div class="mobile-menu-item" data-lk-click="${_lkN}closeMobileMenu();showChangePassword()">
      <span class="icon">${lk('key-round')}</span>Changer mon mot de passe</div>`;
  }
  items += `<div class="mobile-menu-item" data-lk-click="${_lkN}closeMobileMenu();navigate('aide')">
    <span class="icon">${lk('circle-question-mark')}</span>Aide</div>`;
  items += `<div class="mobile-menu-item" data-lk-click="${_lkN}closeMobileMenu();LarkaRgpd.afficher()">
    <span class="icon">${lk('shield')}</span>Protection des données</div>`;
  items += `<div class="mobile-menu-item" data-lk-click="${_lkN}closeMobileMenu();toggleDarkMode()">
    <span class="icon">${lk('moon')}</span>Mode sombre</div>`;
  items += `<div class="mobile-menu-item danger" data-lk-click="${_lkN}closeMobileMenu();doLogout()">
    <span class="icon">${lk('door-open')}</span>Déconnexion</div>`;
  items += '</div>';

  overlay.innerHTML = `
    <div class="mobile-menu-header">
      <div class="mobile-menu-user">
        <div class="user-avatar">${user.PhotoUrl ? `<img src="${escHtml(user.PhotoUrl)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover">` : initiales}</div>
        <div>
          <div class="mobile-menu-user-name">${escHtml(user.Prenom || '')} ${escHtml(user.Nom || '')}</div>
          <div class="mobile-menu-user-role">${role}</div>
        </div>
      </div>
      <button class="mobile-menu-close" data-lk-click="${_lkN}closeMobileMenu()">✕</button>
    </div>
    ${items}
  `;

  overlay.classList.add('active');
  document.body.classList.add('sidebar-locked');
}

function closeMobileMenu() {
  const overlay = document.getElementById('mobileMenuOverlay');
  if (overlay) overlay.classList.remove('active');
  document.body.classList.remove('sidebar-locked');
}

function mobileMenuNavigate(page) {
  closeMobileMenu();
  navigate(page);
  updateBottomNav();
}

// ── Sidebar tablette (inchangée) ─────────────────────────────────────────────

function toggleSidebar() {
  // Sur mobile, ouvrir le menu plein écran à la place
  if (_isMobileView()) {
    openMobileMenu();
    return;
  }
  const sidebar = document.querySelector('.sidebar');
  const overlay = document.getElementById('sidebarOverlay');
  const isOpen  = sidebar.classList.contains('sidebar-open');
  sidebar.classList.toggle('sidebar-open', !isOpen);
  overlay.classList.toggle('active', !isOpen);
  document.body.classList.toggle('sidebar-locked', !isOpen);
}

function closeSidebar() {
  document.querySelector('.sidebar')?.classList.remove('sidebar-open');
  document.getElementById('sidebarOverlay')?.classList.remove('active');
  document.body.classList.remove('sidebar-locked');
}

// Fermer sidebar après navigation sur tablette
document.addEventListener('click', e => {
  const navItem = e.target.closest('.nav-item');
  if (navItem && window.innerWidth <= 900 && window.innerWidth > 600) closeSidebar();
});

// Patch navigate pour mettre à jour la bottom nav
document.addEventListener('DOMContentLoaded', () => {
  const origNav = window.navigate;
  if (typeof origNav === 'function') {
    window.navigate = function(page) {
      if (App.currentPage === 'scan' && page !== 'scan' && typeof stopScan === 'function') {
        stopScan();
      }
      origNav(page);
      buildBottomNav();
    };
  }
});
// ════════════════════════════════════════════════════════════════════════════
//  PERSONNALISATION DE L'ÉCRAN DE CONNEXION (logo, texte, couleurs, fond animé,
//  CSS décoratif filtré, mention légale). Stale-while-revalidate (anti-flash).
//  Aucune injection de HTML brut. Le CSS perso (mode « css ») est filtré côté
//  serveur et appliqué à la couche décorative #loginFx (derrière la carte).
// ════════════════════════════════════════════════════════════════════════════
async function applyLoginBranding() {
  const el = document.getElementById('loginBranding');
  if (!el) return;
  const defaultLogoHTML = el.innerHTML; // « Larka / GMAO » d'origine (à restaurer)
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const isHex = v => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v||''));
  const ensureStyle = id => { let s=document.getElementById(id); if(!s){s=document.createElement('style');s.id=id;document.head.appendChild(s);} return s; };


  const applyTheme = b => {
    const st = ensureStyle('loginThemeVars');
    const accent  = b && isHex(b.theme_accent) ? b.theme_accent : null;
    const gradient = !!(b && b.bg_mode === 'gradient');
    const bg1 = b && isHex(b.theme_bg1) ? b.theme_bg1 : null;
    const bg2 = b && isHex(b.theme_bg2) ? b.theme_bg2 : null;
    const vars = [];
    if (accent) vars.push(`--login-accent:${accent}`);
    if (gradient && (bg1 || bg2)) { vars.push(`--login-bg-1:${bg1||bg2}`); vars.push(`--login-bg-2:${bg2||bg1}`); }
    st.textContent = vars.length ? `#loginScreen{${vars.join(';')}}` : '';
    // Fond animé : conservé sauf en mode « dégradé », et recoloré selon l'accent.
    if (typeof window.gmaoSetRiver === 'function') {
      window.gmaoSetRiver({ enabled: !gradient, accent: accent || undefined });
    }
  };

  const applyCustomCss = b => {
    const st = ensureStyle('loginCustomCss');
    const css = (b && typeof b.custom_css === 'string') ? b.custom_css.trim() : '';
    // Injecté tel quel : filtré côté serveur (pas de url()/@import/fixed/…).
    // Cible la couche décorative #loginFx (pointer-events:none, derrière la carte).
    st.textContent = css;
  };

  const applyLogo = b => {
    const mode = (b && b.mode) || 'default';
    if (mode === 'image' && b && b.logo_image) {
      const title = b.title || 'Larka';
      const sub   = b.subtitle || '';
      el.innerHTML =
        `<div class="login-brand-logo"><img src="${esc(b.logo_image)}" alt="${esc(title)}" ` +
        `style="max-width:240px;max-height:96px;object-fit:contain"></div>` +
        `<h1>${esc(title)}</h1>` + (sub ? `<p>${esc(sub)}</p>` : '');
      return;
    }
    el.innerHTML = defaultLogoHTML; // texte seul (Larka / GMAO)
    if (b) {
      const h1 = el.querySelector('h1'), p = el.querySelector('p');
      if (h1 && b.title)    h1.textContent = b.title;
      if (p  && b.subtitle) p.textContent  = b.subtitle;
    }
  };

  const apply = b => {
    // « css » : le CSS perso est prioritaire (les couleurs sont ignorées).
    // « classic » (défaut) : couleurs / fond / animation river.
    const cssMode = !!(b && b.custom_mode === 'css');
    if (cssMode) { applyTheme(null); applyCustomCss(b); }
    else         { applyCustomCss(null); applyTheme(b); }
    applyLogo(b);
    const sup = document.getElementById('loginSupport');
    if (sup) sup.style.display = (b && b.kofi_enabled === false) ? 'none' : '';
    // App Android masquée par le Super Admin : le bloc de l'écran de connexion disparaît.
    window._larkaAppConnexion = !(b && b.app_android === false);
    const app = document.getElementById('loginAppAndroid');
    if (app && !window._larkaAppConnexion) { app.hidden = true; app.innerHTML = ''; }
  };

  // 1) Application immédiate depuis le cache local (avant le 1er paint réseau).
  let hadCache = false;
  try {
    const c = JSON.parse(localStorage.getItem('gmao_login_branding') || 'null');
    if (c && typeof c === 'object') { hadCache = true; apply(c); }
  } catch (_) {}

  // 2) Rafraîchissement réseau puis mise à jour du cache.
  try {
    const res  = await fetch('api/index.php?action=superadmin_branding_public', { credentials: 'include' });
    const json = await res.json();
    const b = (json && json.success && json.data) ? json.data : null;
    if (b) {
      try { localStorage.setItem('gmao_login_branding', JSON.stringify(b)); } catch (_) {}
      apply(b);
    }
  } catch (_) { /* hors-ligne : on garde le cache / les valeurs par défaut */ }
}
document.addEventListener('DOMContentLoaded', applyLoginBranding);

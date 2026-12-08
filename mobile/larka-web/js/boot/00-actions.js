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
 * Larka — Gestionnaires d'évènement déclaratifs (sans JavaScript inline)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * POURQUOI. Un attribut onclick="…" est du JavaScript inline : pour l'exécuter,
 * la CSP doit admettre 'unsafe-inline' (script-src-attr), ce qui rend exécutable
 * tout attribut on…="…" injecté. Ici, l'attribut devient data-lk-click="…" :
 * le MÊME texte, mais lu comme une donnée par ce module, qui n'en exécute qu'une
 * grammaire fermée — jamais par eval :
 *
 *   instruction ; instruction ; …
 *   instruction := appel | affectation | event.stopPropagation() | event.preventDefault()
 *                | return false | return appel | if (event.key === 'X') instruction
 *   appel       := chemin ( valeur, valeur, … )       chemin := Racine(.nom)*
 *   affectation := chemin = valeur | this.style.prop = valeur | this.dataset.cle = valeur
 *   valeur      := nombre | 'texte' | "texte" | true | false | null | undefined
 *                | this(.nom)* | event(.nom)* | -nombre
 *                | [valeur, …] | { nom: valeur, … } | !valeur
 *
 * Les racines (App, FiltresEngine, navigate…) sont celles du REGISTRE
 * (00-actions-registre.js, généré par outils/csp/migrer-gestionnaires.js) : une
 * injection HTML ne peut donc appeler qu'une fonction déjà branchée sur un bouton
 * de l'interface, avec des valeurs littérales — jamais du code arbitraire, ni
 * fetch, eval, location… (fonctions natives refusées).
 *
 * JETON DE PAGE. Chaque valeur commence par _lkN, un jeton tiré au hasard à
 * chaque chargement de la page : data-lk-click="${_lkN}maFonction(…)". Un attribut
 * sans ce jeton n'est jamais exécuté. Un contenu HTML injecté (donnée mal
 * échappée, mail, fichier importé…) ne connaît pas le jeton : il ne peut donc
 * appeler AUCUNE fonction de l'application, même une fonction du registre. Le
 * jeton n'est lisible que par du JavaScript de la page (la CSP interdit le
 * JavaScript injecté, et img-src empêche de l'exfiltrer par une feuille de style).
 * Les éléments statiques d'index.html le reçoivent à la fin de l'analyse du
 * document, avant tout script différé, donc avant toute donnée.
 *
 * Écrire un nouvel écran : préférer addEventListener ; à défaut,
 * data-lk-click="${_lkN}maFonction(${jsArg(x)})" (dans une chaîne entre
 * apostrophes : 'data-lk-click="' + _lkN + 'maFonction()"') et relancer le
 * script du registre (il vérifie aussi la présence du jeton).
 *
 * Sémantique conservée :
 *   - this et event.currentTarget : l'élément qui porte l'attribut ;
 *   - ordre : de l'élément visé vers ses parents, comme la remontée native ;
 *   - event.stopPropagation() arrête la remontée (et les écouteurs des parents) ;
 *   - « return false » et « return f() » valant false empêchent l'action par défaut ;
 *   - focus, blur, mouseenter, mouseleave, load, error, toggle : l'élément visé seul.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

(function (racineGlobale) {
  'use strict';

  const SANS_REMONTEE = new Set(['focus', 'blur', 'mouseenter', 'mouseleave', 'load', 'error', 'toggle']);
  const TYPES = ['click', 'dblclick', 'change', 'input', 'submit', 'keydown', 'keyup', 'keypress',
    'focus', 'blur', 'mouseenter', 'mouseleave', 'mouseover', 'mouseout', 'mousedown', 'mouseup',
    'dragstart', 'dragover', 'dragleave', 'dragend', 'drop', 'contextmenu', 'paste', 'load', 'error',
    'reset', 'search', 'toggle'];
  // (Pas de touchstart / wheel / scroll : écouteurs « bloquants » sur document, et aucun usage.)
  const INTERDITS = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__']);

  // ── Jeton de page ───────────────────────────────────────────────────────────
  const JETON = (function () {
    let h = '';
    try {
      const o = new Uint8Array(12);
      (racineGlobale.crypto || globalThis.crypto).getRandomValues(o);
      o.forEach(b => { h += (b < 16 ? '0' : '') + b.toString(16); });
    } catch (_) {
      // Sans générateur sûr (environnement de test) : aucun attribut ne passe.
      return null;
    }
    return 'lk' + h + ':';
  })();
  if (JETON && typeof document !== 'undefined') {
    try { Object.defineProperty(racineGlobale, '_lkN', { value: JETON, writable: false, configurable: false, enumerable: false }); }
    catch (_) { /* déjà défini : jamais remplacé */ }
  }
  const NOM_ATTR = /^data-lk-[a-z]+$/;
  /** Marque les gestionnaires des éléments statiques (index.html). */
  function marquerStatiques() {
    if (!JETON) return;
    document.querySelectorAll('*').forEach(el => {
      for (const a of Array.from(el.attributes)) {
        if (NOM_ATTR.test(a.name) && !a.value.startsWith(JETON)) el.setAttribute(a.name, JETON + a.value);
      }
    });
  }
  let refusSignales = 0;
  /** Texte du gestionnaire si la valeur porte le jeton de cette page, sinon null. */
  function sourceAutorisee(brut) {
    return JETON && typeof brut === 'string' && brut.startsWith(JETON) ? brut.slice(JETON.length) : null;
  }

  // ── Analyse : texte → liste d'instructions (mise en cache) ──────────────────
  function lexer(src) {
    const t = []; let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === "'" || c === '"') {
        let j = i + 1, v = '';
        while (j < n && src[j] !== c) {
          if (src[j] === '\\' && j + 1 < n) {
            const e = src[j + 1];
            v += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
            if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(src.substr(j + 2, 4))) { v = v.slice(0, -1) + String.fromCharCode(parseInt(src.substr(j + 2, 4), 16)); j += 4; }
            j += 2;
          } else { v += src[j++]; }
        }
        if (j >= n) throw new Error('texte non fermé');
        t.push({ k: 'str', v }); i = j + 1; continue;
      }
      const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (num) { t.push({ k: 'num', v: Number(num[0]) }); i += num[0].length; continue; }
      const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
      if (id) { t.push({ k: 'id', v: id[0] }); i += id[0].length; continue; }
      if (src.startsWith('===', i) || src.startsWith('!==', i)) { t.push({ k: 'op', v: src.substr(i, 3) }); i += 3; continue; }
      if ('().,;=-{}[]:!'.includes(c)) { t.push({ k: 'op', v: c }); i++; continue; }
      throw new Error('caractère « ' + c + ' » non pris en charge');
    }
    return t;
  }

  function analyser(src) {
    const t = lexer(src); let p = 0;
    const voir = (k, v) => p < t.length && t[p].k === k && (v === undefined || t[p].v === v);
    const prendre = (k, v) => { if (!voir(k, v)) throw new Error('attendu ' + (v || k) + ' en position ' + p); return t[p++]; };
    const chemin = () => {
      const segs = [prendre('id').v];
      while (voir('op', '.')) { p++; segs.push(prendre('id').v); }
      segs.forEach(s => { if (INTERDITS.has(s)) throw new Error('nom interdit : ' + s); });
      return segs;
    };
    const valeur = () => {
      if (voir('op', '[')) {
        p++; const liste = [];
        if (!voir('op', ']')) { liste.push(valeur()); while (voir('op', ',')) { p++; if (voir('op', ']')) break; liste.push(valeur()); } }
        prendre('op', ']');
        return { liste };
      }
      if (voir('op', '{')) {
        p++; const obj = [];
        while (!voir('op', '}')) {
          const k = voir('str') ? t[p++].v : prendre('id').v;
          if (INTERDITS.has(k)) throw new Error('clé interdite : ' + k);
          prendre('op', ':');
          obj.push([k, valeur()]);
          if (voir('op', ',')) p++; else break;
        }
        prendre('op', '}');
        return { obj };
      }
      if (voir('op', '-')) { p++; return { lit: -prendre('num').v }; }
      if (voir('op', '!')) { p++; return { non: valeur() }; }
      if (voir('num')) return { lit: t[p++].v };
      if (voir('str')) return { lit: t[p++].v };
      if (voir('id')) {
        const s = chemin();
        if (s.length === 1 && ['true', 'false', 'null', 'undefined'].includes(s[0])) {
          return { lit: { true: true, false: false, null: null, undefined: undefined }[s[0]] };
        }
        if (s[0] === 'this' || s[0] === 'event') return { lire: s };
        throw new Error('valeur non littérale : ' + s.join('.'));
      }
      throw new Error('valeur attendue');
    };
    const appelOuAffectation = () => {
      const s = chemin();
      if (voir('op', '(')) {
        p++;
        const args = [];
        if (!voir('op', ')')) {
          args.push(valeur());
          while (voir('op', ',')) { p++; args.push(valeur()); }
        }
        prendre('op', ')');
        if (s[0] === 'event' && s.length === 2 && (s[1] === 'stopPropagation' || s[1] === 'preventDefault') && !args.length) return { evt: s[1] };
        if (s[0] === 'this' || s[0] === 'event') throw new Error('appel sur this/event non pris en charge');
        return { appel: s, args };
      }
      if (voir('op', '=')) {
        p++;
        const v = valeur();
        if (s[0] === 'event') throw new Error('affectation à event');
        if (s[0] === 'this' && !(s.length === 3 && (s[1] === 'style' || s[1] === 'dataset'))) throw new Error('seuls this.style.x et this.dataset.x = … sont pris en charge');
        return { affecter: s, v };
      }
      throw new Error('appel ou affectation attendu');
    };
    const instruction = () => {
      if (voir('id', 'return')) {
        p++;
        if (voir('id', 'false')) { p++; return { retour: false }; }
        if (voir('id', 'true')) { p++; return { retour: true }; }
        return { retourAppel: appelOuAffectation() };
      }
      if (voir('id', 'if')) {
        p++; prendre('op', '(');
        const g = chemin();
        if (g.join('.') !== 'event.key') throw new Error('seul if (event.key === …) est pris en charge');
        const op = prendre('op').v;
        if (op !== '===' && op !== '!==') throw new Error('=== ou !== attendu');
        const cle = prendre('str').v;
        prendre('op', ')');
        let corps;
        if (voir('op', '{')) {
          p++; corps = [];
          while (!voir('op', '}')) { corps.push(instruction()); if (voir('op', ';')) p++; }
          p++;
        } else {
          corps = [instruction()];
        }
        return { si: { cle, egal: op === '===' }, corps };
      }
      return appelOuAffectation();
    };
    const out = [];
    while (p < t.length) {
      if (voir('op', ';')) { p++; continue; }
      out.push(instruction());
      if (p < t.length && !voir('op', ';') && !voir('op', '}')) throw new Error('« ; » attendu');
    }
    return out;
  }

  // ── Exécution ───────────────────────────────────────────────────────────────
  const cache = new Map();
  function programme(src) {
    let r = cache.get(src);
    if (r === undefined) {
      try { r = { prog: analyser(src) }; } catch (e) { r = { erreur: e.message }; }
      if (cache.size > 5000) cache.clear();
      cache.set(src, r);
    }
    return r;
  }

  function registre() { return racineGlobale.LarkaActionsRegistre || {}; }

  /**
   * Racine d'un chemin : celle du registre, sinon une FONCTION déclarée par
   * l'application au niveau global (function maFonction…, visible sur window) —
   * pour les gabarits qui choisissent la fonction à l'exécution (${editFn}(…)).
   * Jamais un objet global quelconque, jamais une fonction native.
   */
  function racine(nom) {
    const r = registre()[nom];
    if (r) return r;
    const f = Object.prototype.hasOwnProperty.call(racineGlobale, nom) ? racineGlobale[nom] : undefined;
    if (typeof f === 'function' && !estNative(f)) return { get: () => f };
    throw new Error('« ' + nom + ' » n\'est pas au registre des actions (js/boot/00-actions-registre.js)');
  }

  function lire(segs, el, ev) {
    let o = segs[0] === 'this' ? el : ev;
    for (let i = 1; i < segs.length && o != null; i++) o = o[segs[i]];
    return o;
  }
  function val(v, el, ev) {
    if ('lit' in v) return v.lit;
    if (v.liste) return v.liste.map(x => val(x, el, ev));
    if (v.obj) { const o = {}; v.obj.forEach(([k, x]) => { o[k] = val(x, el, ev); }); return o; }
    if (v.non) return !val(v.non, el, ev);
    return lire(v.lire, el, ev);
  }

  function estNative(f) {
    try { return /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(f)); } catch (_) { return true; }
  }

  function appeler(ins, el, ev) {
    const segs = ins.appel;
    let recv = racine(segs[0]).get();
    let fn = recv;
    if (segs.length === 1) recv = undefined;
    else {
      for (let i = 1; i < segs.length - 1; i++) recv = recv == null ? recv : recv[segs[i]];
      fn = recv == null ? undefined : recv[segs[segs.length - 1]];
    }
    if (typeof fn !== 'function') throw new Error(segs.join('.') + ' n\'est pas une fonction');
    if (estNative(fn)) throw new Error(segs.join('.') + ' : fonction native refusée');
    return fn.apply(recv, ins.args.map(a => val(a, el, ev)));
  }

  function executer(prog, el, ev) {
    for (const ins of prog) {
      if (ins.evt) { ev[ins.evt](); continue; }
      if ('retour' in ins) { if (ins.retour === false) ev.preventDefault(); return; }
      if (ins.retourAppel) {
        const r = ins.retourAppel.appel ? appeler(ins.retourAppel, el, ev) : undefined;
        if (r === false) ev.preventDefault();
        return;
      }
      if (ins.si) {
        if ((ev.key === ins.si.cle) === ins.si.egal) executer(ins.corps, el, ev);
        continue;
      }
      if (ins.appel) { appeler(ins, el, ev); continue; }
      if (ins.affecter) {
        const s = ins.affecter, v = val(ins.v, el, ev);
        if (s[0] === 'this') { el[s[1]][s[2]] = v; continue; }
        const r = racine(s[0]);
        if (s.length === 1) {
          if (!r.set) throw new Error('« ' + s[0] + ' » n\'est pas modifiable');
          r.set(v); continue;
        }
        let o = r.get();
        for (let i = 1; i < s.length - 1; i++) o = o[s[i]];
        o[s[s.length - 1]] = v;
      }
    }
  }

  function executerAttribut(el, ev) {
    const attr = 'data-lk-' + ev.type;
    const brut = el.getAttribute(attr);
    if (brut === null) return;
    const src = sourceAutorisee(brut);
    if (src === null) {
      // Attribut sans le jeton de cette page : contenu injecté, ou HTML d'un
      // ancien chargement. Jamais exécuté.
      if (refusSignales++ < 20) console.warn('[Larka] ' + attr + ' sans jeton de page : ignoré', el);
      return;
    }
    const r = programme(src);
    if (r.erreur) { console.error('[Larka] gestionnaire ' + attr + ' illisible (' + r.erreur + ') :', src, el); return; }
    // event.currentTarget : l'élément porteur, comme pour un gestionnaire inline
    // (l'écouteur réel est sur document). Masqué le temps du gestionnaire seulement.
    let masque = false;
    try { Object.defineProperty(ev, 'currentTarget', { configurable: true, get: () => el }); masque = true; } catch (_) { /* navigateur ancien */ }
    try { executer(r.prog, el, ev); }
    catch (e) { console.error('[Larka] ' + attr + ' : ' + e.message, src, el); }
    finally { if (masque) delete ev.currentTarget; }
  }

  /**
   * Remonte de el vers ses parents en exécutant les data-lk-<type>. Un parent qui
   * porte encore un gestionnaire INLINE (pas encore migré) doit passer avant ceux
   * qui sont au-dessus de lui : on s'arrête, et on reprend juste après lui, dans
   * la phase de remontée (écouteur ajouté après le sien, donc exécuté après).
   * S'il arrête la propagation, la reprise n'a pas lieu — comme avant.
   */
  function parcourir(ev, el) {
    const inline = 'on' + ev.type;
    while (el && el !== document && el.nodeType === 1) {
      if (el.hasAttribute(inline)) {
        const ici = el;
        const suite = e => {
          ici.removeEventListener(e.type, suite);
          if (!e.cancelBubble) parcourir(e, ici.parentElement);
        };
        ici.addEventListener(ev.type, suite);
        return;
      }
      executerAttribut(el, ev);
      if (ev.cancelBubble) return;
      el = el.parentElement;
    }
  }

  function traiter(ev) {
    let el = ev.target && ev.target.nodeType === 1 ? ev.target : (ev.target && ev.target.parentElement);
    if (!el) return;
    if (SANS_REMONTEE.has(ev.type)) { executerAttribut(el, ev); return; }
    parcourir(ev, el);
  }

  // Phase de capture sur document : avant les écouteurs des parents (comme un
  // gestionnaire inline posé sur l'élément), et stopPropagation() les arrête.
  if (typeof document !== 'undefined') {
    TYPES.forEach(t => document.addEventListener(t, traiter, true));
    // Fin de l'analyse d'index.html : avant les scripts différés (donc avant
    // toute donnée affichée), les éléments statiques reçoivent le jeton.
    if (document.readyState === 'loading') {
      document.addEventListener('readystatechange', function marquer() {
        document.removeEventListener('readystatechange', marquer);
        marquerStatiques();
      });
    }
  }

  /**
   * Petits gestes d'interface sans code inline (Lk.…) — ce que les anciens
   * gestionnaires faisaient en JavaScript libre (getElementById(…).click(), …).
   */
  const $id = id => document.getElementById(String(id));
  const Lk = Object.freeze({
    /** Clic sur un élément (champ fichier caché…) : par id, ou par sélecteur s'il commence par . # [ */
    cliquer(cible) { const e = /^[.#[]/.test(String(cible)) ? document.querySelector(String(cible)) : $id(cible); if (e) e.click(); },
    /** Retire un élément par id. */
    retirer(id) { const e = $id(id); if (e) e.remove(); },
    /** Retire l'ancêtre de el qui correspond au sélecteur (ou son parent direct). */
    retirerProche(el, sel) { const e = sel ? el.closest(String(sel)) : el.parentElement; if (e) e.remove(); },
    /** Vide un conteneur. */
    vider(id) { const e = $id(id); if (e) e.innerHTML = ''; },
    /** Affiche / masque (style.display) ; sans 2e argument : bascule. */
    afficher(id, oui) { const e = $id(id); if (!e) return; if (oui === undefined) oui = e.style.display === 'none'; e.style.display = oui ? '' : 'none'; },
    /** Bascule l'élément suivant de el (accordéon). */
    basculerSuivant(el) { const e = el.nextElementSibling; if (e) e.style.display = e.style.display === 'none' ? '' : 'none'; },
    /** hidden = oui */
    masquer(id, oui) { const e = $id(id); if (e) e.hidden = !!oui; },
    desactiver(id, oui) { const e = $id(id); if (e) e.disabled = !!oui; },
    valeur(id, v) { const e = $id(id); if (e) e.value = v; },
    /** Coche / décoche toutes les cases du sélecteur (sauf désactivées ou dans un bloc masqué). */
    cocher(sel, oui) { document.querySelectorAll(String(sel)).forEach(c => { if (!c.disabled && !c.closest('[hidden]')) c.checked = !!oui; }); },
    selectionner(el) { if (el && el.select) el.select(); },
    /** Copie un texte dans le presse-papiers. */
    copier(texte, message) {
      if (!navigator.clipboard) return;
      navigator.clipboard.writeText(String(texte)).then(() => { if (typeof toast === 'function') toast(message || 'Copié', 'success'); });
    },
    /** Marque l'option choisie d'un groupe (classe « actif » sur le libellé qui contient el). */
    choixActif(el, groupe, choix) {
      const g = el.closest(String(groupe)); if (!g) return;
      g.querySelectorAll(String(choix)).forEach(l => l.classList.toggle('actif', l.contains(el)));
    },
    /** Appelle une fonction de l'application (par son nom) après un délai. */
    apres(ms, nom, ...args) {
      setTimeout(() => {
        try { const f = racine(String(nom)).get(); if (typeof f === 'function' && !estNative(f)) f(...args); }
        catch (e) { console.error('[Larka] Lk.apres : ' + e.message); }
      }, Math.max(0, +ms || 0));
    },
    /** Demande confirmation, puis appelle la fonction (par son nom). */
    siConfirme(message, nom, ...args) {
      if (!window.confirm(String(message))) return;
      const f = racine(String(nom)).get();
      if (typeof f === 'function' && !estNative(f)) f(...args);
    },
    /** Ouvre une adresse de l'application ou http(s) dans un nouvel onglet. */
    ouvrir(url) {
      const u = String(url);
      if (!/^(https?:\/\/|\/|api\/|[\w-]+\.html)/i.test(u)) return;
      window.open(u, '_blank', 'noopener');
    },
    /** Recharge la page. */
    recharger() { location.reload(); },
  });

  racineGlobale.LarkaActions = { analyser, programme, TYPES };
  racineGlobale.Lk = Lk;
  if (typeof module !== 'undefined' && module.exports) module.exports = { analyser, sourceAutorisee, jeton: JETON };
})(typeof window !== 'undefined' ? window : globalThis);

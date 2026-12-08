// Porte la part de api/connect/Releveur.php dont l'écran a besoin. Les PC releveurs relèvent
// les appareils hors réseau pour un SERVEUR Larka : dans l'app, la liste se gère comme sur le
// serveur, mais le paquet du collecteur et la réception de ses relevés n'existent pas.
import { enHotspot } from './depot.js';
import { comparerVersions } from '../extensions/validation/manifeste.js';

export const VERSION_COLLECTEUR = '1.4.2';          // R_VERSION de api/connect/releveur/releveur.php
export const VERSION_DETECTION = '1.4';
const entier = (v) => { if (v === true) return 1; const n = parseFloat(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
export const versionCollecteur = () => VERSION_COLLECTEUR;
export const versionAuMoins = (v, min) => v !== null && v !== undefined && v !== '' && comparerVersions(v, min) >= 0;
/** Connexions hors réseau confiées à ce PC (toutes, si sa liste est vide). */
export function connexions(db, releveur) {
  const ids = String(releveur.Connexions ?? '').split(',').map(entier).filter(Boolean);
  const out = {};
  for (const pa of db.fetchAll('SELECT * FROM ConnectPasserelles WHERE Actif = 1 ORDER BY Nom')) {
    if (!enHotspot(pa)) continue;
    if (ids.length && !ids.includes(entier(pa.Id))) continue;
    out[entier(pa.Id)] = pa;
  }
  return out;
}
export function releveursDe(db, passerelleId) {
  const out = [];
  for (const r of db.fetchAll('SELECT * FROM ConnectReleveurs WHERE Actif = 1 ORDER BY Nom')) {
    if (!connexions(db, r)[passerelleId]) continue;
    const v = r.Version ?? null;
    out.push({ Id: entier(r.Id), Nom: r.Nom, Version: v, DernierContact: r.DernierContact, Detection: versionAuMoins(v, VERSION_DETECTION) });
  }
  return out;
}

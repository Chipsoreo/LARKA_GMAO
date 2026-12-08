// Porte api/connect/Planif.php : calendrier des relevés automatiques (prochaine
// échéance, expressions cron, libellé lisible). Heure locale, comme PHP.
const JOURS = { 1: 'lundi', 2: 'mardi', 3: 'mercredi', 4: 'jeudi', 5: 'vendredi', 6: 'samedi', 7: 'dimanche' };
const MOIS = { 1: 'janvier', 2: 'février', 3: 'mars', 4: 'avril', 5: 'mai', 6: 'juin', 7: 'juillet', 8: 'août', 9: 'septembre', 10: 'octobre', 11: 'novembre', 12: 'décembre' };
const JOURS_EN = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday', 7: 'Sunday' };
const MOIS_EN = { 1: 'January', 2: 'February', 3: 'March', 4: 'April', 5: 'May', 6: 'June', 7: 'July', 8: 'August', 9: 'September', 10: 'October', 11: 'November', 12: 'December' };
const entier = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
function liste(v) { if (v === null || v === undefined || String(v).trim() === '') return []; return String(v).split(',').map(entier).filter(Boolean); }
const finDuMois = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
const isoJour = (d) => (d.getDay() + 6) % 7 + 1;           // format('N') : 1 = lundi … 7 = dimanche
const minuit = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const lendemain = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
const a = (d, h, m) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);

/** Prochaine échéance (Date) strictement après `apres`, ou null. */
export function prochaine(l, apres) {
  const freq = String(l.Frequence ?? 'quotidien');
  if (freq === 'releve') return null;
  if (freq === 'personnalise') return prochaineCron(String(l.ExpressionCron ?? ''), apres);
  const [h, m] = [...String(l.Heure ?? '23:55').split(':').map(entier), 0, 0];
  const jours = liste(l.JoursSemaine ?? null), mois = liste(l.MoisActifs ?? null), jm = entier(l.JourMois ?? 1);
  let jour = minuit(apres);
  for (let i = 0; i < 800; i++, jour = lendemain(jour)) {
    if (mois.length && !mois.includes(jour.getMonth() + 1)) continue;
    const dow = isoJour(jour);
    if (freq === 'hebdomadaire' && !(jours.length ? jours : [1]).includes(dow)) continue;
    if (freq === 'quotidien' && jours.length && !jours.includes(dow)) continue;
    if (freq === 'mensuel') { const cible = jm === -1 ? finDuMois(jour) : Math.min(jm, finDuMois(jour)); if (jour.getDate() !== cible) continue; }
    const c = a(jour, h, m);
    if (Math.floor(c.getTime() / 1000) > Math.floor(apres.getTime() / 1000)) return c;
  }
  return null;
}
function champ(c, min, max) {
  const vals = new Set();
  for (const partie of c.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(partie);
    if (!m) return null;
    const pas = m[2] !== undefined ? entier(m[2]) : 1;
    if (pas < 1) return null;
    let x, y;
    if (m[1] === '*') { x = min; y = max; } else if (m[1].includes('-')) [x, y] = m[1].split('-').map(entier); else { x = entier(m[1]); y = m[2] !== undefined ? max : x; }
    if (x < min || y > max || x > y) return null;
    for (let v = x; v <= y; v += pas) vals.add(v);
  }
  return [...vals].sort((p, q) => p - q);
}
function analyserCron(expr) {
  const f = String(expr).trim().split(/\s+/);
  if (f.length !== 5 || f[0] === '') return null;
  const mi = champ(f[0], 0, 59), he = champ(f[1], 0, 23), jo = champ(f[2], 1, 31), mo = champ(f[3], 1, 12), js = champ(f[4].replace(/7/g, '0'), 0, 6);
  if ([mi, he, jo, mo, js].includes(null)) return null;
  return [mi, he, jo, mo, js, f[2] !== '*', f[4] !== '*'];
}
export const cronValide = (expr) => analyserCron(expr) !== null;
function prochaineCron(expr, apres) {
  const c = analyserCron(expr);
  if (c === null) return null;
  const [mi, he, jo, mo, js, jourRestreint, semRestreint] = c;
  let jour = minuit(apres);
  for (let i = 0; i < 800; i++, jour = lendemain(jour)) {
    if (!mo.includes(jour.getMonth() + 1)) continue;
    const okJour = jo.includes(jour.getDate()), okSem = js.includes(jour.getDay());
    if (!((jourRestreint && semRestreint) ? (okJour || okSem) : (okJour && okSem))) continue;
    for (const h of he) for (const m of mi) { const cand = a(jour, h, m); if (Math.floor(cand.getTime() / 1000) > Math.floor(apres.getTime() / 1000)) return cand; }
  }
  return null;
}
function suite(vals, cycle = 0) {
  vals = [...vals].sort((x, y) => x - y);
  const dernier = vals[vals.length - 1];
  if (vals.length > 2 && vals.every((v, i) => v === vals[0] + i)) return ['plage', [vals[0], dernier]];
  if (cycle > 0 && vals.length > 2) {
    for (let i = 1; i < vals.length; i++) {
      if (vals[i] - vals[i - 1] > 1) {
        const tourne = [...vals.slice(i), ...vals.slice(0, i)];
        let ok = true;
        for (let k = 1; k < tourne.length; k++) if ((tourne[k - 1] % cycle) + 1 !== tourne[k]) { ok = false; break; }
        if (ok) return ['plage', [tourne[0], tourne[tourne.length - 1]]];
        break;
      }
    }
  }
  return ['liste', vals];
}
function enumeration(vals, noms, et) { const txt = vals.map(v => noms[v] ?? String(v)); const dernier = txt.pop(); return txt.length ? `${txt.join(', ')} ${et} ${dernier}` : String(dernier); }

/** Phrase décrivant le calendrier d'un relevé automatique. */
export function libelle(l, en = false) {
  const freq = String(l.Frequence ?? 'quotidien'), hm = String(l.Heure ?? '23:55');
  if (freq === 'releve') return en ? 'At every reading of the reader PC (off-network device), with the time of the reading' : "À chaque relevé du PC releveur (appareil hors réseau), à l'heure du relevé";
  if (freq === 'personnalise') { const e = String(l.ExpressionCron ?? ''); return en ? `According to the expression “${e}”` : `Selon l'expression « ${e} »`; }
  const heure = en ? hm : hm.replace(/:/g, ' h '), aa = en ? 'at' : 'à';
  let jours = liste(l.JoursSemaine ?? null);
  const mois = liste(l.MoisActifs ?? null), J = en ? JOURS_EN : JOURS;
  let t;
  if (freq === 'hebdomadaire') {
    if (!jours.length) jours = [1];
    if (jours.length === 1) t = (en ? 'Every ' : 'Chaque ') + J[jours[0]];
    else { const [forme, v] = suite(jours); t = (en ? 'Every week, ' : 'Chaque semaine, ') + (forme === 'plage' ? (en ? `from ${J[v[0]]} to ${J[v[1]]}` : `du ${J[v[0]]} au ${J[v[1]]}`) : enumeration(v, J, en ? 'and' : 'et')); }
  } else if (freq === 'mensuel') {
    const jm = entier(l.JourMois ?? 1);
    if (en) { const suf = (jm % 100 >= 11 && jm % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[jm % 10] ?? 'th'); t = jm === -1 ? 'The last day of the month' : `The ${jm}${suf} of every month`; }
    else t = jm === -1 ? 'Le dernier jour du mois' : `Le ${jm === 1 ? '1er' : jm} de chaque mois`;
  } else if (jours.length && jours.length < 7) {
    const [forme, v] = suite(jours);
    t = forme === 'plage' ? (en ? `From ${J[v[0]]} to ${J[v[1]]}` : `Du ${J[v[0]]} au ${J[v[1]]}`) : (en ? 'Every ' : 'Chaque ') + enumeration(v, J, en ? 'and' : 'et');
  } else t = en ? 'Every day' : 'Tous les jours';
  t += ` ${aa} ${heure}`;
  if (mois.length && mois.length < 12) {
    const M = en ? MOIS_EN : MOIS, [forme, v] = suite(mois, 12);
    if (forme === 'plage') { const de = M[v[0]]; t += en ? `, from ${de} to ${M[v[1]]}` : `, ${/^[aeiouyéèêâî]/u.test(de) ? "d'" : 'de '}${de} à ${M[v[1]]}`; }
    else t += (en ? ', in ' : ', en ') + enumeration(v, M, en ? 'and' : 'et');
  }
  return t;
}

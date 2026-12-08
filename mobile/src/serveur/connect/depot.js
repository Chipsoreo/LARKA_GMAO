// Porte api/connect/Depot.php : tout ce que Connect lit et écrit en base.
import { maintenant, texte, reel, json, decoder, booleen, entier, couper, arrondi, ts, dateHeure, maintenantTs, hoteValide, estIp, ipPrivee, chiffrer, dechiffrer, reglage } from './connect.js';
import { description as descriptionPilote } from './pilotes/index.js';
import { libelle as libellePlanif, prochaine as prochainePlanif, cronValide } from './planif.js';
import { dossierAutorise as csvDossierAutorise } from './pilotes/csv.js';

export const NATURES = ['mesure', 'compteur', 'etat', 'alarme', 'consigne'];
export const OPERATEURS = ['sup', 'inf', 'hors_plage', 'egal', 'different', 'qualite', 'absence', 'palier'];
export const GRAVITES = ['info', 'mineure', 'majeure', 'critique'];
export const FREQUENCES = ['quotidien', 'hebdomadaire', 'mensuel', 'personnalise', 'releve'];
export const DESTINATIONS = ['releve_energie'];
export const PROTOCOLES_HOTSPOT = ['modbus', 'bacnet', 'mqtt', 'rest', 'auto'];
const a = (o, k) => o !== null && o !== undefined && Object.prototype.hasOwnProperty.call(o, k);
const objet = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const lettres = (s) => [...String(s)].length;

function filtrerChamps(declares, saisie, existants = {}) {
  const out = {};
  for (const ch of declares) {
    const cle = String(ch.cle), type = String(ch.type ?? 'texte');
    const v = a(saisie, cle) ? saisie[cle] : (existants[cle] ?? (ch.defaut ?? null));
    switch (type) {
      case 'nombre': { const n = reel(v); out[cle] = n === null ? null : n; break; }
      case 'booleen': out[cle] = booleen(v); break;
      case 'choix': { const valides = (ch.options ?? []).map(o => String(o[0])), t = v === true ? '1' : v === false || v === null || v === undefined ? '' : String(v); out[cle] = valides.includes(t) ? t : String(ch.defaut ?? (valides[0] ?? '')); break; }
      case 'secret': break;
      case 'texte_long': out[cle] = texte(v, 4000); break;
      default: out[cle] = texte(v, 500);
    }
  }
  return out;
}
export function accesHorsReseau(pa) {
  let p = pa.Parametres ?? null;
  if (!objet(p)) p = decoder(typeof p === 'string' ? p : null);
  const acc = String(p.acces ?? '');
  return ['hotspot', 'direct'].includes(acc) ? acc : '';
}
export const enHotspot = (pa) => accesHorsReseau(pa) !== '';
/** IP privée, de lien local ou de bouclage (essais, simulateur) : jamais un nom ni une adresse publique. */
export function adresseHotspot(ip) {
  const v = estIp(ip);
  if (v === 4) { const [x, y] = ip.split('.').map(Number); return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || x === 127 || (x === 169 && y === 254); }
  return v === 6 && /^(f[cd]|::1$|fe[89ab][0-9a-f]:)/i.test(ip);
}

export class Depot {
  constructor(db, fichiers) { this.db = db; this.f = fichiers; }
  reglage(cle, defaut) { return reglage(this.f, cle, defaut); }

  // ── Connexions (passerelles) ─────────────────────────────────────────────
  async passerelles() {
    const rows = this.db.fetchAll(`SELECT p.*, b.Nom AS BatimentNom,
        (SELECT COUNT(*) FROM ConnectPoints pt WHERE pt.PasserelleId = p.Id) AS NbPoints,
        (SELECT COUNT(*) FROM ConnectAlarmes a WHERE a.PasserelleId = p.Id AND a.Etat = 'active') AS NbAlarmes
      FROM ConnectPasserelles p LEFT JOIN PlanBatiments b ON b.Id = p.BatimentId ORDER BY p.Nom`);
    return Promise.all(rows.map(r => this.pourEcran(r)));
  }
  async passerelle(id) { const r = this.db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id }); return r ? this.pourEcran(r) : null; }
  async pourEcran(r) {
    r.Parametres = decoder(r.Parametres ?? null);
    const secrets = await dechiffrer(this.f, r.Secret ?? null);
    r.SecretsDefinis = Object.keys(secrets).filter(k => k !== '_illisible');
    r.SecretsIllisibles = !!secrets._illisible;
    r.ReconEtat = r.ReconDemandee ? 'attente' : (r.Reconnaissance ? 'pret' : '');
    delete r.Secret; delete r.Reconnaissance;
    return r;
  }
  async pourPilote(id, organisation = 'default') { const r = this.db.fetchOne('SELECT * FROM ConnectPasserelles WHERE Id = :id', { id }); return r ? this.connexionPilote(r, organisation) : null; }
  async connexionPilote(r, organisation = 'default') {
    return { Id: entier(r.Id), Nom: String(r.Nom), Protocole: String(r.Protocole), Hote: String(r.Hote ?? ''), Port: entier(r.Port ?? 0),
      Identifiant: String(r.Identifiant ?? ''), params: decoder(r.Parametres ?? null), secret: await dechiffrer(this.f, r.Secret ?? null), _tenant: organisation };
  }
  async normaliserPasserelle(d, existante = null) {
    const erreurs = [];
    const protocole = String(existante?.Protocole ?? (d.protocole ?? ''));
    const desc = descriptionPilote(protocole);
    if (!desc) return [null, ['Protocole inconnu.']];
    const nom = texte(d.nom ?? (existante?.Nom ?? ''), 120);
    if (nom === '') erreurs.push('Le nom est obligatoire.');
    let hote = texte(d.hote ?? (existante?.Hote ?? ''), 253);
    if (desc.hote !== null) {
      if (hote === '' && desc.hote.requis) erreurs.push("L'adresse de l'équipement est obligatoire.");
      else if (hote !== '' && !hoteValide(hote)) erreurs.push(`Adresse invalide : « ${hote} » (une IP ou un nom, sans http:// ni port).`);
    } else hote = '';
    let port = a(d, 'port') ? entier(d.port) : entier(existante?.Port ?? 0);
    if (port <= 0 || port > 65535) port = entier(desc.port_defaut ?? 0);
    const ident = texte(d.identifiant ?? (existante?.Identifiant ?? ''), 120);
    if (desc.identifiant !== null && desc.identifiant.requis && ident === '') erreurs.push(desc.identifiant.libelle + ' : obligatoire.');
    if (protocole === 'ocpp' && ident !== '' && !/^[A-Za-z0-9._-]{1,48}$/.test(ident)) erreurs.push('Identifiant de borne : lettres, chiffres, point, tiret et souligné seulement (48 au plus).');
    const params = filtrerChamps(desc.champs, objet(d.parametres) ? d.parametres : {}, existante?.Parametres ?? {});
    if (protocole === 'csv') { const [dossier, raison] = csvDossierAutorise(String(params.dossier ?? ''), this.f); if (dossier === null) erreurs.push(raison); }
    if (protocole === 'rest' && !/^https?:\/\/[^\s/?#]+/i.test(String(params.url_base ?? ''))) erreurs.push("Adresse de l'API : elle doit commencer par http:// ou https://.");
    let anciens = {};
    if (existante) { const row = this.db.fetchOne('SELECT Secret FROM ConnectPasserelles WHERE Id = :id', { id: entier(existante.Id) }); anciens = await dechiffrer(this.f, row?.Secret ?? null); }
    delete anciens._illisible;
    const saisis = objet(d.secrets) ? d.secrets : {};
    const secrets = {};
    for (const s of desc.secrets) {
      const cle = String(s.cle), v = saisis[cle] ?? '';
      if (v === '__effacer__') continue;
      secrets[cle] = (typeof v === 'string' && v !== '') ? couper(v, 500) : (anciens[cle] ?? '');
    }
    if (PROTOCOLES_HOTSPOT.includes(protocole)) {
      const avant = objet(existante?.Parametres) ? existante.Parametres : {};
      const acces = String(d.acces ?? (avant.acces ?? 'reseau'));
      if (['hotspot', 'direct'].includes(acces)) {
        let cible = hote;
        if (protocole === 'rest') { const m = /^[a-z]+:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(String(params.url_base ?? '')); cible = m ? m[1].replace(/^\[|\]$/g, '') : ''; }
        if (cible !== '' && estIp(cible) && !adresseHotspot(cible)) erreurs.push(acces === 'hotspot'
          ? `Sur un hotspot, l'appareil a une adresse IP privée (souvent 192.168.4.1, 10.0.0.1…, voir sa notice) : « ${cible} » ne convient pas.`
          : `Branché en direct, l'appareil a une adresse IP privée (souvent 192.168.1.10, 192.168.0.100…, voir sa notice) : « ${cible} » ne convient pas.`);
        params.acces = acces;
      }
      if (protocole === 'auto' && !['hotspot', 'direct'].includes(acces)) erreurs.push('La détection par le PC releveur concerne un appareil hors réseau (hotspot ou câble direct). Sur le réseau, utilisez la détection automatique de Connexions.');
      if (acces === 'hotspot') {
        const wifi = objet(d.wifi) ? d.wifi : {};
        const ssid = String(wifi.ssid ?? (avant.wifi_ssid ?? '')).trim();
        let secu = String(wifi.securite ?? (avant.wifi_securite ?? 'wpa2'));
        if (!['wpa2', 'ouvert'].includes(secu)) secu = 'wpa2';
        const octets = (t) => new TextEncoder().encode(t).length;
        if (ssid === '' || octets(ssid) > 32 || /[\x00-\x1f"<>&]/.test(ssid)) erreurs.push('Nom du réseau Wi-Fi (SSID) : obligatoire, 32 caractères au plus, sans guillemet ni < > &.');
        const v = saisis.wifi_cle ?? '';
        const cleWifi = v === '__effacer__' ? '' : ((typeof v === 'string' && v !== '') ? v : (anciens.wifi_cle ?? ''));
        if (secu === 'wpa2' && (octets(cleWifi) < 8 || octets(cleWifi) > 63)) erreurs.push('Clé du Wi-Fi : de 8 à 63 caractères (WPA2), ou choisissez « réseau ouvert ».');
        if (/[<>&"]/.test(cleWifi)) erreurs.push('Clé du Wi-Fi : sans guillemet ni < > &.');
        params.wifi_ssid = ssid; params.wifi_securite = secu;
        if (secu === 'wpa2' && cleWifi !== '') secrets.wifi_cle = couper(cleWifi, 63);
      }
    }
    let intervalle = entier(d.intervalle ?? (existante?.IntervalleSecondes ?? (desc.intervalle_defaut ?? 60)));
    intervalle = protocole === 'ocpp' ? 0 : Math.max(10, Math.min(86400, intervalle));
    let bat = d.batimentId ?? (existante?.BatimentId ?? null);
    bat = (bat === null || bat === '' || entier(bat) <= 0) ? null : entier(bat);
    if (bat !== null && !this.db.fetchOne('SELECT Id FROM PlanBatiments WHERE Id = :id', { id: bat })) bat = null;
    return [{ Nom: nom, Protocole: protocole, Hote: hote, Port: port || null, Identifiant: ident, Parametres: json(Object.keys(params).length ? params : []),
      Secret: await chiffrer(this.f, secrets), IntervalleSecondes: intervalle,
      Actif: a(d, 'actif') ? (booleen(d.actif) ? 1 : 0) : entier(existante?.Actif ?? 1), BatimentId: bat,
      Description: texte(d.description ?? (existante?.Description ?? ''), 1000) }, erreurs];
  }
  creerPasserelle(v, login) {
    const n = maintenant();
    this.db.execute(`INSERT INTO ConnectPasserelles (Nom, Protocole, Hote, Port, Identifiant, Parametres, Secret, IntervalleSecondes,
        Actif, BatimentId, Description, Etat, ProchaineCollecte, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy)
      VALUES (:nom, :pr, :h, :po, :id, :pa, :se, :iv, :ac, :ba, :de, 'inconnu', :pc, :ca, :cb, :ua, :ub)`,
      { nom: v.Nom, pr: v.Protocole, h: v.Hote, po: v.Port, id: v.Identifiant, pa: v.Parametres, se: v.Secret, iv: v.IntervalleSecondes, ac: v.Actif,
        ba: v.BatimentId, de: v.Description, pc: n, ca: n, cb: login, ua: n, ub: login });
    return entier(this.db.lastId());
  }
  modifierPasserelle(id, v, login) {
    this.db.execute(`UPDATE ConnectPasserelles SET Nom = :nom, Hote = :h, Port = :po, Identifiant = :ident, Parametres = :pa, Secret = :se,
        IntervalleSecondes = :iv, Actif = :ac, BatimentId = :ba, Description = :de, ProchaineCollecte = :pc, UpdatedAt = :ua, UpdatedBy = :ub WHERE Id = :id`,
      { nom: v.Nom, h: v.Hote, po: v.Port, ident: v.Identifiant, pa: v.Parametres, se: v.Secret, iv: v.IntervalleSecondes, ac: v.Actif, ba: v.BatimentId,
        de: v.Description, pc: maintenant(), ua: maintenant(), ub: login, id });
  }
  rangerPasserelle(id, batimentId, login) {
    this.db.execute('UPDATE ConnectPasserelles SET BatimentId = :b, UpdatedAt = :u, UpdatedBy = :l WHERE Id = :id AND (BatimentId IS NULL OR BatimentId = 0)', { b: batimentId, u: maintenant(), l: login, id });
  }
  exclusions() { return this.db.fetchAll("SELECT Id, Type, Valeur, Nom, CreatedAt, CreatedBy FROM ConnectExclusions WHERE Type IN ('appareil', 'machine') ORDER BY Id DESC"); }
  plagesExclues() { const r = this.db.fetchOne("SELECT Valeur FROM ConnectExclusions WHERE Type = 'plages'"); return String(r?.Valeur ?? ''); }
  enregistrerPlagesExclues(t, login) {
    this.db.execute("DELETE FROM ConnectExclusions WHERE Type = 'plages'");
    if (String(t).trim() === '') return;
    this.db.execute("INSERT INTO ConnectExclusions (Type, Valeur, Nom, CreatedAt, CreatedBy) VALUES ('plages', :v, '', :c, :l)", { v: t, c: maintenant(), l: login });
  }
  ignorer(type, valeur, nom, login) {
    if (!['appareil', 'machine'].includes(type) || valeur === '') return null;
    const deja = this.db.fetchOne('SELECT Id FROM ConnectExclusions WHERE Type = :t AND Valeur = :v', { t: type, v: valeur });
    if (deja) return entier(deja.Id);
    this.db.execute('INSERT INTO ConnectExclusions (Type, Valeur, Nom, CreatedAt, CreatedBy) VALUES (:t, :v, :n, :c, :l)', { t: type, v: couper(valeur, 300), n: couper(nom, 150), c: maintenant(), l: login });
    return entier(this.db.lastId());
  }
  retirerExclusion(id) { this.db.execute("DELETE FROM ConnectExclusions WHERE Id = :id AND Type IN ('appareil', 'machine')", { id }); }

  // ── PC releveurs ─────────────────────────────────────────────────────────
  releveurs() { return this.db.fetchAll('SELECT * FROM ConnectReleveurs ORDER BY Nom').map(r => { delete r.JetonHash; r.Journal = decoder(r.Journal ?? null); return r; }); }
  releveur(id) { return this.db.fetchOne('SELECT * FROM ConnectReleveurs WHERE Id = :id', { id }); }
  creerReleveur(nom, connexions, login) {
    const n = maintenant();
    this.db.execute(`INSERT INTO ConnectReleveurs (Nom, JetonHash, Connexions, Actif, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy) VALUES (:n, NULL, :c, 1, :ca, :cb, :ua, :ub)`,
      { n: couper(nom, 100), c: connexions.map(entier).join(','), ca: n, cb: login, ua: n, ub: login });
    return entier(this.db.lastId());
  }
  modifierReleveur(id, nom, connexions, actif, login) {
    this.db.execute('UPDATE ConnectReleveurs SET Nom = :n, Connexions = :c, Actif = :a, UpdatedAt = :u, UpdatedBy = :l WHERE Id = :id',
      { n: couper(nom, 100), c: connexions.map(entier).join(','), a: actif ? 1 : 0, u: maintenant(), l: login, id });
  }
  async poserJetonReleveur(id, jeton) {
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jeton)))].map(x => x.toString(16).padStart(2, '0')).join('');
    this.db.execute('UPDATE ConnectReleveurs SET JetonHash = :h, UpdatedAt = :u WHERE Id = :id', { h, u: maintenant(), id });
  }
  noterContactReleveur(id, erreur, journal) {
    this.db.execute('UPDATE ConnectReleveurs SET DernierContact = :d, DerniereErreur = :e, Journal = :j WHERE Id = :id',
      { d: maintenant(), e: erreur !== null ? couper(erreur, 500) : null, j: JSON.stringify(journal.slice(-40)), id });
  }
  supprimerReleveur(id) { this.db.execute('DELETE FROM ConnectReleveurs WHERE Id = :id', { id }); }
  chargesEnCours() {
    const out = {};
    for (const r of this.db.fetchAll("SELECT PasserelleId, COUNT(*) FROM ConnectSessionsVE WHERE Statut = 'en_cours' GROUP BY PasserelleId")) { const [pid, n] = Object.values(r); out[entier(pid)] = entier(n); }
    return out;
  }

  // ── Reconnaissance d'un appareil ─────────────────────────────────────────
  reconDemander(id) { this.db.execute('UPDATE ConnectPasserelles SET ReconDemandee = :n WHERE Id = :id', { n: maintenant(), id }); }
  reconEnregistrer(id, rapport) { this.db.execute('UPDATE ConnectPasserelles SET Reconnaissance = :r, ReconDate = :n, ReconDemandee = NULL WHERE Id = :id', { r: JSON.stringify(rapport), n: maintenant(), id }); }
  reconLire(id) {
    const r = this.db.fetchOne('SELECT Reconnaissance, ReconDate, ReconDemandee FROM ConnectPasserelles WHERE Id = :id', { id });
    if (!r) return [null, null, null];
    let j = null; try { j = JSON.parse(String(r.Reconnaissance ?? '')); } catch (_) { j = null; }
    return [j !== null && typeof j === 'object' ? j : null, r.ReconDate ?? null, r.ReconDemandee ?? null];
  }
  async reconAppliquer(id, suggestion, supprimerPoints, login) {
    const ex = await this.passerelle(id);
    if (!ex) return [false, ['Connexion introuvable.']];
    const proto = String(suggestion.protocole ?? '');
    if (!['rest', 'modbus', 'bacnet'].includes(proto)) return [false, ['Réglages proposés illisibles.']];
    const nbPoints = entier(this.db.fetchOne('SELECT COUNT(*) AS n FROM ConnectPoints WHERE PasserelleId = :id', { id })?.n ?? 0);
    if (proto !== ex.Protocole && nbPoints > 0 && !supprimerPoints) return [false, [`Passer en « ${proto} » rend les adresses des ${nbPoints} point(s) existant(s) sans objet : confirmez leur suppression.`]];
    const prm = objet(ex.Parametres) ? ex.Parametres : {};
    const d = { nom: ex.Nom, hote: String(suggestion.hote ?? ''), port: entier(suggestion.port ?? 0),
      identifiant: String(suggestion.identifiant ?? (proto === ex.Protocole ? (ex.Identifiant ?? '') : '')),
      parametres: { ...prm, ...(objet(suggestion.parametres) ? suggestion.parametres : {}) }, acces: prm.acces ?? 'hotspot',
      wifi: { ssid: prm.wifi_ssid ?? '', securite: prm.wifi_securite ?? 'wpa2' } };
    const [v, err] = await this.normaliserPasserelle(d, { ...ex, Protocole: proto });
    if (err.length) return [false, err];
    if (proto !== ex.Protocole && nbPoints > 0) for (const p of this.db.fetchAll('SELECT Id FROM ConnectPoints WHERE PasserelleId = :id', { id })) this.supprimerPoint(entier(p.Id));
    this.modifierPasserelle(id, v, login);
    this.db.execute('UPDATE ConnectPasserelles SET Protocole = :p WHERE Id = :id', { p: proto, id });
    return [true, []];
  }
  supprimerPasserelle(id) {
    for (const p of this.db.fetchAll('SELECT Id FROM ConnectPoints WHERE PasserelleId = :id', { id })) this.supprimerPoint(entier(p.Id));
    for (const t of ['ConnectAlarmes', 'ConnectCommandes', 'ConnectSessionsVE', 'ConnectFichiers']) this.db.execute(`DELETE FROM ${t} WHERE PasserelleId = :id`, { id });
    this.db.execute('DELETE FROM ConnectPasserelles WHERE Id = :id', { id });
  }
  noterEtatPasserelle(id, etat, erreur, echecs, prochaine, contact) {
    const n = maintenant();
    const p = { e: etat, er: erreur === null ? null : couper(erreur, 500), ec: echecs, pc: prochaine, dc: n, id };
    if (contact) p.dc2 = n;
    this.db.execute(`UPDATE ConnectPasserelles SET Etat = :e, DerniereErreur = :er, EchecsConsecutifs = :ec, ProchaineCollecte = :pc, DerniereCollecte = :dc${contact ? ', DernierContact = :dc2' : ''} WHERE Id = :id`, p);
  }

  // ── Points ───────────────────────────────────────────────────────────────
  points(passerelleId = null, actifsSeulement = false) {
    const w = [], p = {};
    if (passerelleId !== null) { w.push('pt.PasserelleId = :pid'); p.pid = passerelleId; }
    if (actifsSeulement) w.push('pt.Actif = 1');
    return this.db.fetchAll(`SELECT pt.*, pa.Nom AS PasserelleNom, pa.Protocole AS PasserelleProtocole, pa.Etat AS PasserelleEtat,
        pa.BatimentId, b.Nom AS BatimentNom, e.Numero AS EquipementNumero,
        (SELECT COUNT(*) FROM ConnectRegles r WHERE r.PointId = pt.Id) AS NbRegles,
        (SELECT COUNT(*) FROM ConnectLiaisons l WHERE l.PointId = pt.Id) AS NbLiaisons,
        (SELECT COUNT(*) FROM ConnectAlarmes a WHERE a.PointId = pt.Id AND a.Etat = 'active') AS NbAlarmes
      FROM ConnectPoints pt JOIN ConnectPasserelles pa ON pa.Id = pt.PasserelleId
      LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId LEFT JOIN Equipements e ON e.Id = pt.EquipementId`
      + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY pa.Nom, pt.Ordre, pt.Nom', p).map(r => { r.Adresse = decoder(r.Adresse ?? null); return r; });
  }
  point(id) {
    const r = this.db.fetchOne(`SELECT pt.*, pa.Nom AS PasserelleNom, pa.Protocole AS PasserelleProtocole, pa.BatimentId, b.Nom AS BatimentNom
      FROM ConnectPoints pt JOIN ConnectPasserelles pa ON pa.Id = pt.PasserelleId LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId WHERE pt.Id = :id`, { id });
    if (!r) return null;
    r.Adresse = decoder(r.Adresse ?? null);
    return r;
  }
  normaliserPoint(d, existant = null) {
    const erreurs = [];
    const pid = entier(existant?.PasserelleId ?? (d.passerelleId ?? 0));
    const pa = pid ? this.db.fetchOne('SELECT Id, Protocole FROM ConnectPasserelles WHERE Id = :id', { id: pid }) : null;
    if (!pa) return [null, ['Connexion introuvable.']];
    const desc = descriptionPilote(String(pa.Protocole));
    const nom = texte(d.nom ?? (existant?.Nom ?? ''), 150);
    if (nom === '') erreurs.push('Le nom du point est obligatoire.');
    let nature = String(d.nature ?? (existant?.Nature ?? 'mesure'));
    if (!NATURES.includes(nature)) nature = 'mesure';
    const adresse = filtrerChamps(desc.adresse ?? [], objet(d.adresse) ? d.adresse : {}, objet(existant?.Adresse) ? existant.Adresse : {});
    for (const ch of desc.adresse ?? []) { const val = adresse[ch.cle] ?? null; if (ch.requis && (val === null || val === '')) erreurs.push(`Adresse : « ${ch.libelle} » est obligatoire.`); }
    let coef = reel(d.coefficient ?? (existant?.Coefficient ?? 1)) ?? 1;
    if (coef === 0) { erreurs.push('Le coefficient ne peut pas être nul.'); coef = 1; }
    const ecr = booleen(d.ecritureAutorisee ?? (existant?.EcritureAutorisee ?? false)) && !!desc.ecriture;
    const min = reel(d.minEcriture ?? (existant?.MinEcriture ?? null)), max = reel(d.maxEcriture ?? (existant?.MaxEcriture ?? null));
    if (ecr && (min === null || max === null)) erreurs.push('Écriture autorisée : indiquez la plage permise (minimum et maximum).');
    if (min !== null && max !== null && min > max) erreurs.push("Plage d'écriture : le minimum dépasse le maximum.");
    let eq = d.equipementId ?? (existant?.EquipementId ?? null);
    eq = (eq === null || eq === '' || entier(eq) <= 0) ? null : entier(eq);
    if (eq !== null && !this.db.fetchOne('SELECT Id FROM Equipements WHERE Id = :id', { id: eq })) eq = null;
    return [{ PasserelleId: pid, Nom: nom, Code: texte(d.code ?? (existant?.Code ?? ''), 120), Nature: nature, Unite: texte(d.unite ?? (existant?.Unite ?? ''), 20),
      Adresse: json(Object.keys(adresse).length ? adresse : []), Coefficient: coef, Decalage: reel(d.decalage ?? (existant?.Decalage ?? 0)) ?? 0,
      Decimales: Math.max(0, Math.min(6, entier(d.decimales ?? (existant?.Decimales ?? 2)))), BandeMorte: Math.max(0, reel(d.bandeMorte ?? (existant?.BandeMorte ?? 0)) ?? 0),
      EcritureAutorisee: ecr ? 1 : 0, MinEcriture: min, MaxEcriture: max, EquipementId: eq,
      Actif: a(d, 'actif') ? (booleen(d.actif) ? 1 : 0) : entier(existant?.Actif ?? 1), Ordre: entier(d.ordre ?? (existant?.Ordre ?? 0)) }, erreurs];
  }
  creerPoint(v, login) {
    const n = maintenant();
    this.db.execute(`INSERT INTO ConnectPoints (PasserelleId, Nom, Code, Nature, Unite, Adresse, Coefficient, Decalage, Decimales, BandeMorte, EcritureAutorisee,
        MinEcriture, MaxEcriture, EquipementId, Actif, Ordre, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy)
      VALUES (:pa, :nom, :code, :nat, :un, :ad, :co, :de, :dc, :bm, :ec, :mi, :ma, :eq, :ac, :or, :ca, :cb, :ua, :ub)`,
      { pa: v.PasserelleId, nom: v.Nom, code: v.Code, nat: v.Nature, un: v.Unite, ad: v.Adresse, co: v.Coefficient, de: v.Decalage, dc: v.Decimales, bm: v.BandeMorte,
        ec: v.EcritureAutorisee, mi: v.MinEcriture, ma: v.MaxEcriture, eq: v.EquipementId, ac: v.Actif, or: v.Ordre, ca: n, cb: login, ua: n, ub: login });
    return entier(this.db.lastId());
  }
  modifierPoint(id, v, login) {
    this.db.execute(`UPDATE ConnectPoints SET Nom = :nom, Code = :code, Nature = :nat, Unite = :un, Adresse = :ad, Coefficient = :co, Decalage = :de, Decimales = :dc,
        BandeMorte = :bm, EcritureAutorisee = :ec, MinEcriture = :mi, MaxEcriture = :ma, EquipementId = :eq, Actif = :ac, Ordre = :or, UpdatedAt = :ua, UpdatedBy = :ub WHERE Id = :id`,
      { nom: v.Nom, code: v.Code, nat: v.Nature, un: v.Unite, ad: v.Adresse, co: v.Coefficient, de: v.Decalage, dc: v.Decimales, bm: v.BandeMorte, ec: v.EcritureAutorisee,
        mi: v.MinEcriture, ma: v.MaxEcriture, eq: v.EquipementId, ac: v.Actif, or: v.Ordre, ua: maintenant(), ub: login, id });
  }
  supprimerPoint(id) {
    for (const l of this.db.fetchAll('SELECT Id FROM ConnectLiaisons WHERE PointId = :id', { id })) this.db.execute('DELETE FROM ConnectExecutions WHERE LiaisonId = :id', { id: entier(l.Id) });
    for (const t of ['ConnectMesures', 'ConnectRegles', 'ConnectLiaisons', 'ConnectAlarmes']) this.db.execute(`DELETE FROM ${t} WHERE PointId = :id`, { id });
    this.db.execute('DELETE FROM ConnectPoints WHERE Id = :id', { id });
  }
  pointParCode(passerelleId, code) { return this.db.fetchOne('SELECT * FROM ConnectPoints WHERE PasserelleId = :p AND Code = :c', { p: passerelleId, c: code }); }

  // ── Mesures ──────────────────────────────────────────────────────────────
  /** Enregistre des lectures ({ idPoint: { valeur, texte, qualite, horodatage, serie, erreur } }). */
  enregistrerLectures(points, lectures) {
    const n = maintenant();
    const periode = Math.max(1, entier(this.reglage('valeur_periodique_minutes', 15))) * 60;
    const stats = { lus: 0, en_defaut: 0, historisees: 0, valeurs: {} };
    const ins = (p) => this.db.execute('INSERT INTO ConnectMesures (PointId, Horodatage, Valeur, ValeurTexte, Qualite) VALUES (?, ?, ?, ?, ?)', p);
    this.db.transaction(() => {
      for (const [id, r] of Object.entries(lectures)) {
        const p = points[id];
        if (!p) continue;
        const coef = Number(p.Coefficient ?? 1) || 1, dec = Number(p.Decalage ?? 0);
        const mettre = (v) => (v === null || v === undefined ? null : arrondi(Number(v) * coef + dec));
        let dernierHisto = String(p.DernierEnregistrement ?? '');
        for (const s of Object.values(r.serie ?? {})) {
          const h = String(s.horodatage ?? '');
          if (h === '' || (dernierHisto !== '' && h <= dernierHisto)) continue;
          ins([entier(id), h, mettre(s.valeur ?? null), s.texte ?? null, s.qualite ?? 'bonne']);
          stats.historisees++; dernierHisto = h;
        }
        const v = mettre(r.valeur ?? null);
        const txt = r.texte !== undefined && r.texte !== null ? couper(String(r.texte), 200) : null;
        const qualite = String(r.qualite ?? 'bonne');
        if (v === null && txt === null) {
          stats.en_defaut++;
          this.db.execute("UPDATE ConnectPoints SET DerniereQualite = 'mauvaise', DerniereErreur = ? WHERE Id = ?", [couper(String(r.erreur ?? 'illisible'), 300), entier(id)]);
          p.DerniereQualite = 'mauvaise';
          stats.valeurs[id] = { valeur: null, texte: null, qualite: 'mauvaise', horodatage: n, erreur: r.erreur ?? null };
          continue;
        }
        stats.lus++;
        let horo = String(r.horodatage ?? '') || n;
        if (dernierHisto !== '' && horo < dernierHisto) horo = n;
        const ancienne = p.DerniereValeur === null || p.DerniereValeur === undefined ? null : Number(p.DerniereValeur);
        const bande = Number(p.BandeMorte ?? 0);
        const bouge = ancienne === null || (bande > 0 ? Math.abs(Number(v) - ancienne) >= bande : Number(v) !== ancienne)
          || String(txt ?? '') !== String(p.DerniereValeurTexte ?? '') || qualite !== String(p.DerniereQualite ?? '');
        const vieille = dernierHisto === '' || (ts(horo) - ts(dernierHisto)) >= periode;
        let histo = null;
        if ((bouge || vieille) && horo !== dernierHisto) { ins([entier(id), horo, v, txt, qualite]); stats.historisees++; histo = horo; }
        else if (bouge && horo === dernierHisto) { this.db.execute('UPDATE ConnectMesures SET Valeur = ?, ValeurTexte = ?, Qualite = ? WHERE PointId = ? AND Horodatage = ?', [v, txt, qualite, entier(id), horo]); histo = horo; }
        this.db.execute(`UPDATE ConnectPoints SET DerniereValeur = ?, DerniereValeurTexte = ?, DerniereQualite = ?, DerniereLecture = ?,
            DernierEnregistrement = COALESCE(?, DernierEnregistrement), DerniereErreur = ? WHERE Id = ?`,
          [v, txt, qualite, horo, histo, qualite === 'mauvaise' ? couper(String(r.erreur ?? ''), 300) : null, entier(id)]);
        stats.valeurs[id] = { valeur: v, texte: txt, qualite, horodatage: horo, ancienne, erreur: r.erreur ?? null };
      }
    });
    return stats;
  }
  historiserAnterieures(points, lectures) {
    let n = 0;
    for (const [id, r] of Object.entries(lectures)) {
      const p = points[id], h = String(r.horodatage ?? '');
      if (!p || h === '') continue;
      const coef = Number(p.Coefficient ?? 1) || 1;
      const v = r.valeur !== undefined && r.valeur !== null ? arrondi(Number(r.valeur) * coef + Number(p.Decalage ?? 0)) : null;
      const txt = r.texte !== undefined && r.texte !== null ? couper(String(r.texte), 200) : null;
      if (v === null && txt === null) continue;
      if (entier(this.db.valeur('SELECT COUNT(*) FROM ConnectMesures WHERE PointId = ? AND Horodatage = ?', [entier(id), h])) > 0) continue;
      this.db.execute('INSERT INTO ConnectMesures (PointId, Horodatage, Valeur, ValeurTexte, Qualite) VALUES (?, ?, ?, ?, ?)', [entier(id), h, v, txt, String(r.qualite ?? 'bonne')]);
      n++;
    }
    return n;
  }
  mesures(pointId, debut, fin, max = 600) {
    const rows = this.db.fetchAll('SELECT Horodatage, Valeur, ValeurTexte, Qualite FROM ConnectMesures WHERE PointId = :p AND Horodatage >= :d AND Horodatage <= :f ORDER BY Horodatage', { p: pointId, d: debut, f: fin });
    if (rows.length <= max) return rows;
    const t0 = ts(debut), t1 = Math.max(t0 + 1, ts(fin)), pas = (t1 - t0) / max;
    const tranches = new Map();
    for (const r of rows) {
      if (r.Valeur === null) continue;
      const k = Math.floor((ts(String(r.Horodatage)) - t0) / pas);
      if (!tranches.has(k)) tranches.set(k, []);
      tranches.get(k).push(Number(r.Valeur));
    }
    return [...tranches.keys()].sort((x, y) => x - y).map(k => { const vals = tranches.get(k); return { Horodatage: dateHeure(Math.trunc(t0 + (k + 0.5) * pas)), Valeur: vals.reduce((x, y) => x + y, 0) / vals.length, ValeurMin: Math.min(...vals), ValeurMax: Math.max(...vals), Qualite: 'bonne' }; });
  }
  mesureProche(pointId, instant, tolerance) {
    const t = ts(instant);
    const rows = this.db.fetchAll('SELECT Horodatage, Valeur, Qualite FROM ConnectMesures WHERE PointId = :p AND Horodatage >= :d AND Horodatage <= :f AND Valeur IS NOT NULL',
      { p: pointId, d: dateHeure(t - tolerance * 60), f: dateHeure(t + tolerance * 60) });
    let meilleure = null, ecart = Infinity;
    for (const r of rows) { if ((r.Qualite ?? 'bonne') === 'mauvaise') continue; const e = Math.abs(ts(String(r.Horodatage)) - t); if (e < ecart) { ecart = e; meilleure = r; } }
    return meilleure;
  }
  purgerMesures(jours) {
    const avant = this.db.modifications();
    this.db.execute('DELETE FROM ConnectMesures WHERE Horodatage < :l', { l: dateHeure(maintenantTs() - Math.max(30, jours) * 86400) });
    return this.db.modifications() - avant;
  }

  // ── Règles d'alarme ──────────────────────────────────────────────────────
  regles(pointId = null) { return pointId === null ? this.db.fetchAll('SELECT * FROM ConnectRegles ORDER BY PointId, Id') : this.db.fetchAll('SELECT * FROM ConnectRegles WHERE PointId = :p ORDER BY Id', { p: pointId }); }
  normaliserRegle(d, existante = null) {
    const erreurs = [];
    const pid = entier(existante?.PointId ?? (d.pointId ?? 0));
    if (!pid || !this.db.fetchOne('SELECT Id FROM ConnectPoints WHERE Id = :id', { id: pid })) return [null, ['Point introuvable.']];
    const op = String(d.operateur ?? (existante?.Operateur ?? ''));
    if (!OPERATEURS.includes(op)) return [null, ['Condition inconnue.']];
    const seuil = reel(d.seuil ?? (existante?.Seuil ?? null)), seuil2 = reel(d.seuil2 ?? (existante?.Seuil2 ?? null));
    const txt = texte(d.valeurTexte ?? (existante?.ValeurTexte ?? ''), 100);
    if (['sup', 'inf'].includes(op) && seuil === null) erreurs.push('Indiquez le seuil.');
    if (op === 'hors_plage' && (seuil === null || seuil2 === null || seuil > seuil2)) erreurs.push('Indiquez une plage valide (minimum puis maximum).');
    if (['egal', 'different'].includes(op) && seuil === null && txt === '') erreurs.push("Indiquez la valeur ou l'état attendu.");
    if (op === 'palier' && (seuil === null || seuil <= 0)) erreurs.push('Indiquez le pas du palier (ex. 2000 heures).');
    const delai = Math.max(0, Math.min(10080, entier(d.delaiMinutes ?? (existante?.DelaiMinutes ?? 0))));
    if (op === 'absence' && delai < 1) erreurs.push("Indiquez au bout de combien de minutes sans valeur l'alarme se déclenche.");
    let grav = String(d.gravite ?? (existante?.Gravite ?? 'majeure'));
    if (!GRAVITES.includes(grav)) grav = 'majeure';
    const b = (k, col, def) => (a(d, k) ? (booleen(d[k]) ? 1 : 0) : entier(existante?.[col] ?? def));
    return [{ PointId: pid, Nom: texte(d.nom ?? (existante?.Nom ?? ''), 150), Operateur: op, Seuil: seuil, Seuil2: seuil2, ValeurTexte: txt, DelaiMinutes: delai, Gravite: grav,
      CreerDemande: b('creerDemande', 'CreerDemande', 1), Notifier: b('notifier', 'Notifier', 1), Actif: b('actif', 'Actif', 1) }, erreurs];
  }
  enregistrerRegle(id, v, login) {
    const n = maintenant();
    const p = { nom: v.Nom, op: v.Operateur, s: v.Seuil, s2: v.Seuil2, vt: v.ValeurTexte, dm: v.DelaiMinutes, g: v.Gravite, cd: v.CreerDemande, no: v.Notifier, ac: v.Actif, ua: n, ub: login };
    if (id) {
      this.db.execute(`UPDATE ConnectRegles SET Nom = :nom, Operateur = :op, Seuil = :s, Seuil2 = :s2, ValeurTexte = :vt, DelaiMinutes = :dm, Gravite = :g,
          CreerDemande = :cd, Notifier = :no, Actif = :ac, EnCoursDepuis = NULL, UpdatedAt = :ua, UpdatedBy = :ub WHERE Id = :id`, { ...p, id });
      return id;
    }
    this.db.execute(`INSERT INTO ConnectRegles (PointId, Nom, Operateur, Seuil, Seuil2, ValeurTexte, DelaiMinutes, Gravite, CreerDemande, Notifier, Actif, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy)
      VALUES (:p, :nom, :op, :s, :s2, :vt, :dm, :g, :cd, :no, :ac, :ca, :cb, :ua, :ub)`, { ...p, p: v.PointId, ca: n, cb: login });
    return entier(this.db.lastId());
  }
  supprimerRegle(id) { this.db.execute('DELETE FROM ConnectRegles WHERE Id = :id', { id }); }

  // ── Alarmes ──────────────────────────────────────────────────────────────
  alarmes(etat = 'active', limite = 300) {
    const w = etat === 'toutes' ? '' : (etat === 'terminee' ? "WHERE a.Etat = 'terminee'" : "WHERE a.Etat = 'active'");
    limite = Math.max(1, Math.min(2000, limite));
    return this.db.fetchAll(`SELECT a.*, pt.Nom AS PointNom, pt.Unite AS PointUnite, pa.Nom AS PasserelleNom, pa.Protocole AS PasserelleProtocole, b.Nom AS BatimentNom, d.Statut AS DemandeStatut
      FROM ConnectAlarmes a LEFT JOIN ConnectPoints pt ON pt.Id = a.PointId LEFT JOIN ConnectPasserelles pa ON pa.Id = a.PasserelleId
      LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId LEFT JOIN DemandesIntervention d ON d.Id = a.DemandeId ${w} ORDER BY a.Debut DESC LIMIT ${limite}`);
  }
  acquitterAlarme(id, login, commentaire = '') {
    if (!this.db.fetchOne('SELECT Id FROM ConnectAlarmes WHERE Id = :id', { id })) return false;
    this.db.execute('UPDATE ConnectAlarmes SET Acquittee = 1, AcquitteePar = :l, DateAcquittement = :d, Commentaire = :c WHERE Id = :id', { l: login, d: maintenant(), c: texte(commentaire, 500) || null, id });
    return true;
  }
  compterAlarmesActives() { return entier(this.db.fetchOne("SELECT COUNT(*) AS Nb FROM ConnectAlarmes WHERE Etat = 'active' AND Acquittee = 0")?.Nb ?? 0); }

  // ── Liaisons vers le module Énergie ──────────────────────────────────────
  liaisons(pointId = null) {
    return this.db.fetchAll(`SELECT l.*, pt.Nom AS PointNom, pt.Unite AS PointUnite, pa.Nom AS PasserelleNom, c.Nom AS CibleNom, b.Nom AS BatimentNom
      FROM ConnectLiaisons l JOIN ConnectPoints pt ON pt.Id = l.PointId JOIN ConnectPasserelles pa ON pa.Id = pt.PasserelleId
      LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId LEFT JOIN CompteurEnergie c ON c.Id = l.CibleId`
      + (pointId !== null ? ' WHERE l.PointId = :p' : '') + ' ORDER BY l.Id', pointId !== null ? { p: pointId } : {}).map(r => { r.Description = libellePlanif(r); return r; });
  }
  liaison(id) { return this.db.fetchOne('SELECT * FROM ConnectLiaisons WHERE Id = :id', { id }); }
  normaliserLiaison(d, existante = null) {
    const erreurs = [];
    const pid = entier(existante?.PointId ?? (d.pointId ?? 0));
    if (!pid || !this.db.fetchOne('SELECT Id FROM ConnectPoints WHERE Id = :id', { id: pid })) return [null, ['Point introuvable.']];
    const dest = String(d.destination ?? (existante?.Destination ?? 'releve_energie'));
    if (!DESTINATIONS.includes(dest)) return [null, ['Destination inconnue.']];
    const cible = entier(d.cibleId ?? (existante?.CibleId ?? 0));
    if (dest === 'releve_energie' && !this.db.fetchOne('SELECT Id FROM CompteurEnergie WHERE Id = :id', { id: cible })) erreurs.push('Choisissez le compteur du module Énergie qui recevra les relevés.');
    let freq = String(d.frequence ?? (existante?.Frequence ?? 'quotidien'));
    if (!FREQUENCES.includes(freq)) freq = 'quotidien';
    let heure = String(d.heure ?? (existante?.Heure ?? '23:55'));
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(heure)) { erreurs.push('Heure invalide (HH:MM).'); heure = '23:55'; }
    const liste = (v, min, max) => { const vals = Array.isArray(v) ? v : (v !== null && typeof v === 'object' ? Object.values(v) : String(v ?? '').split(/[\s,;]+/)); return [...new Set(vals.map(entier).filter(n => n >= min && n <= max))].sort((x, y) => x - y).join(','); };
    const jours = liste(d.joursSemaine ?? (existante?.JoursSemaine ?? ''), 1, 7), mois = liste(d.moisActifs ?? (existante?.MoisActifs ?? ''), 1, 12);
    let jm = entier(d.jourMois ?? (existante?.JourMois ?? 1));
    if (jm !== -1) jm = Math.max(1, Math.min(28, jm));
    const cron = texte(d.expressionCron ?? (existante?.ExpressionCron ?? ''), 100);
    if (freq === 'hebdomadaire' && jours === '') erreurs.push('Choisissez au moins un jour de la semaine.');
    if (freq === 'personnalise' && !cronValide(cron)) erreurs.push('Expression cron invalide (5 champs : minute heure jour mois jour-de-semaine).');
    let coef = reel(d.coefficient ?? (existante?.Coefficient ?? 1)) ?? 1;
    if (coef === 0) { erreurs.push('Le coefficient ne peut pas être nul.'); coef = 1; }
    const fa = reel(d.facteurAnomalie ?? (existante?.FacteurAnomalie ?? 5)) ?? 5;
    const b = (k, col, def) => (a(d, k) ? (booleen(d[k]) ? 1 : 0) : entier(existante?.[col] ?? def));
    return [{ Nom: texte(d.nom ?? (existante?.Nom ?? ''), 150), PointId: pid, Destination: dest, CibleId: cible || null, Coefficient: coef, Frequence: freq, Heure: heure,
      JoursSemaine: jours || null, JourMois: jm, MoisActifs: mois || null, ExpressionCron: cron || null,
      ToleranceMinutes: Math.max(1, Math.min(720, entier(d.toleranceMinutes ?? (existante?.ToleranceMinutes ?? 15)))), FacteurAnomalie: fa > 0 ? Math.max(1.5, fa) : 0,
      ValidationManuelle: b('validationManuelle', 'ValidationManuelle', 0), Actif: b('actif', 'Actif', 1) }, erreurs];
  }
  enregistrerLiaison(id, v, login) {
    const n = maintenant();
    const pr = prochainePlanif(v, new Date());
    const p = { nom: v.Nom, pt: v.PointId, de: v.Destination, ci: v.CibleId, co: v.Coefficient, fr: v.Frequence, he: v.Heure, js: v.JoursSemaine, jm: v.JourMois, ma: v.MoisActifs,
      cr: v.ExpressionCron, to: v.ToleranceMinutes, fa: v.FacteurAnomalie, vm: v.ValidationManuelle, ac: v.Actif, pe: pr ? maintenant(pr) : null, ua: n, ub: login };
    if (id) {
      this.db.execute(`UPDATE ConnectLiaisons SET Nom = :nom, PointId = :pt, Destination = :de, CibleId = :ci, Coefficient = :co, Frequence = :fr, Heure = :he, JoursSemaine = :js,
          JourMois = :jm, MoisActifs = :ma, ExpressionCron = :cr, ToleranceMinutes = :to, FacteurAnomalie = :fa, ValidationManuelle = :vm, Actif = :ac,
          ProchaineExecution = :pe, UpdatedAt = :ua, UpdatedBy = :ub WHERE Id = :id`, { ...p, id });
      return id;
    }
    this.db.execute(`INSERT INTO ConnectLiaisons (Nom, PointId, Destination, CibleId, Coefficient, Frequence, Heure, JoursSemaine, JourMois, MoisActifs, ExpressionCron,
        ToleranceMinutes, FacteurAnomalie, ValidationManuelle, Actif, ProchaineExecution, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy)
      VALUES (:nom, :pt, :de, :ci, :co, :fr, :he, :js, :jm, :ma, :cr, :to, :fa, :vm, :ac, :pe, :ca, :cb, :ua, :ub)`, { ...p, ca: n, cb: login });
    return entier(this.db.lastId());
  }
  supprimerLiaison(id) { this.db.execute('DELETE FROM ConnectExecutions WHERE LiaisonId = :id', { id }); this.db.execute('DELETE FROM ConnectLiaisons WHERE Id = :id', { id }); }
  executions(liaisonId = null, limite = 200, statut = null) {
    const w = [], p = {};
    if (liaisonId !== null) { w.push('e.LiaisonId = :l'); p.l = liaisonId; }
    if (statut !== null) { w.push('e.Statut = :s'); p.s = statut; }
    limite = Math.max(1, Math.min(2000, limite));
    return this.db.fetchAll(`SELECT e.*, l.Nom AS LiaisonNom, pt.Nom AS PointNom, pt.Unite AS PointUnite, c.Nom AS CibleNom, b.Nom AS BatimentNom
      FROM ConnectExecutions e JOIN ConnectLiaisons l ON l.Id = e.LiaisonId JOIN ConnectPoints pt ON pt.Id = l.PointId LEFT JOIN CompteurEnergie c ON c.Id = l.CibleId
      LEFT JOIN ConnectPasserelles pa ON pa.Id = pt.PasserelleId LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId`
      + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ` ORDER BY e.Prevue DESC LIMIT ${limite}`, p);
  }
  executionsEnAttente() {
    const rows = this.db.fetchAll(`SELECT e.*, l.Nom AS LiaisonNom, pt.Nom AS PointNom, pt.Unite AS PointUnite, c.Nom AS CibleNom, b.Nom AS BatimentNom
      FROM ConnectExecutions e JOIN ConnectLiaisons l ON l.Id = e.LiaisonId JOIN ConnectPoints pt ON pt.Id = l.PointId LEFT JOIN CompteurEnergie c ON c.Id = l.CibleId
      LEFT JOIN ConnectPasserelles pa ON pa.Id = pt.PasserelleId LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId
      WHERE e.Statut IN ('anomalie', 'a_valider') ORDER BY e.LiaisonId, e.Prevue DESC`);
    const out = new Map();
    for (const r of rows) {
      const k = entier(r.LiaisonId);
      if (!out.has(k)) { r.PlusAnciennes = 0; r.PlusAnciennesAnomalies = 0; out.set(k, r); }
      else { out.get(k).PlusAnciennes++; if (r.Statut === 'anomalie') out.get(k).PlusAnciennesAnomalies++; }
    }
    return [...out.values()].sort((x, y) => (String(y.Prevue) < String(x.Prevue) ? -1 : String(y.Prevue) > String(x.Prevue) ? 1 : 0));
  }
  compterLiaisonsEnAttente() { return entier(this.db.fetchOne("SELECT COUNT(DISTINCT LiaisonId) AS Nb FROM ConnectExecutions WHERE Statut IN ('anomalie', 'a_valider')")?.Nb ?? 0); }

  // ── Fichiers CSV, recharges, commandes ───────────────────────────────────
  fichiersTraites(passerelleId) { const out = {}; for (const r of this.db.fetchAll('SELECT Empreinte, NomFichier FROM ConnectFichiers WHERE PasserelleId = :p', { p: passerelleId })) out[String(r.Empreinte)] = String(r.NomFichier); return out; }
  noterFichiers(passerelleId, fichiers) {
    for (const f of fichiers) this.db.execute(`INSERT INTO ConnectFichiers (PasserelleId, NomFichier, Taille, Empreinte, DateFichier, DateTraitement, Statut, NbValeurs, Message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [passerelleId, couper(String(f.nom), 250), entier(f.taille), String(f.empreinte), dateHeure(entier(f.mtime)), maintenant(), String(f.statut), entier(f.nb), couper(String(f.message ?? ''), 500)]);
  }
  fichiers(passerelleId, limite = 100) { return this.db.fetchAll(`SELECT * FROM ConnectFichiers WHERE PasserelleId = :p ORDER BY Id DESC LIMIT ${Math.max(1, Math.min(1000, limite))}`, { p: passerelleId }); }
  sessionsVE(passerelleId = null, limite = 200) {
    return this.db.fetchAll(`SELECT s.*, pa.Nom AS PasserelleNom, pa.Identifiant, b.Nom AS BatimentNom FROM ConnectSessionsVE s
      JOIN ConnectPasserelles pa ON pa.Id = s.PasserelleId LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId`
      + (passerelleId !== null ? ' WHERE s.PasserelleId = :p' : '') + ` ORDER BY s.Debut DESC LIMIT ${Math.max(1, Math.min(2000, limite))}`, passerelleId !== null ? { p: passerelleId } : {});
  }
  commandes(limite = 100) {
    return this.db.fetchAll(`SELECT c.*, pa.Nom AS PasserelleNom, pt.Nom AS PointNom, b.Nom AS BatimentNom FROM ConnectCommandes c
      JOIN ConnectPasserelles pa ON pa.Id = c.PasserelleId LEFT JOIN ConnectPoints pt ON pt.Id = c.PointId LEFT JOIN PlanBatiments b ON b.Id = pa.BatimentId
      ORDER BY c.Id DESC LIMIT ${Math.max(1, Math.min(1000, limite))}`);
  }
}

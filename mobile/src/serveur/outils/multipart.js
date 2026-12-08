// Formulaires « multipart/form-data » (envoi de fichiers) : équivalent de $_POST et $_FILES.
function cherche(o, motif, depuis) {
  boucle: for (let i = depuis; i <= o.length - motif.length; i++) {
    for (let j = 0; j < motif.length; j++) if (o[i + j] !== motif[j]) continue boucle;
    return i;
  }
  return -1;
}
/** Rend { champs: {nom: texte}, fichiers: {nom: { nom, type, octets }} }. */
export function lireFormulaire(typeContenu, corps) {
  const sortie = { champs: {}, fichiers: {} };
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(typeContenu || ''));
  if (!m || !corps) return sortie;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const limite = enc.encode('--' + (m[1] || m[2]).trim());
  const sep = enc.encode('\r\n\r\n');
  let p = cherche(corps, limite, 0);
  while (p >= 0) {
    const debut = p + limite.length;
    if (corps[debut] === 45 && corps[debut + 1] === 45) break;          // « -- » : fin
    const suivant = cherche(corps, limite, debut);
    if (suivant < 0) break;
    const finEntetes = cherche(corps, sep, debut);
    if (finEntetes >= 0 && finEntetes < suivant) {
      const entetes = dec.decode(corps.subarray(debut + 2, finEntetes));
      const contenu = corps.subarray(finEntetes + 4, suivant - 2);       // sans le retour à la ligne final
      const nom = /name="([^"]*)"/i.exec(entetes), fichier = /filename="([^"]*)"/i.exec(entetes);
      const type = /content-type:\s*([^\r\n]+)/i.exec(entetes);
      if (nom && fichier) sortie.fichiers[nom[1]] = { nom: fichier[1], type: type ? type[1].trim() : 'application/octet-stream', octets: contenu.slice() };
      else if (nom) sortie.champs[nom[1]] = dec.decode(contenu);
    }
    p = suivant;
  }
  return sortie;
}

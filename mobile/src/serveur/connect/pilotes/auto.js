// Porte api/connect/pilotes/Auto.php : appareil hors réseau au protocole encore inconnu.
import { PiloteBase, etape } from './base.js';

export class PiloteAuto extends PiloteBase {
  static description() {
    return {
      protocole: 'auto', libelle: 'À détecter',
      resume: "Vous ne savez pas ? Le PC releveur regarde ce que l'appareil expose (page web, API JSON, Modbus, BACnet) et propose les réglages et les points.",
      collecte: 'interrogation', port_defaut: null, intervalle_defaut: 3600,
      hote: { libelle: "Adresse de l'appareil (facultatif)", requis: false, aide: "Vide : sur son hotspot, l'appareil est la passerelle du Wi-Fi, le PC le trouve seul." },
      identifiant: null, champs: [], secrets: [], adresse: [], ecriture: false, decouverte: false, hors_reseau_seulement: true,
    };
  }
  async tester() { return [etape('protocole', false, "Protocole encore à détecter : le PC releveur s'en charge à son prochain passage.", null)]; }
  async lire() { throw new Error("Protocole encore à détecter : le PC releveur s'en charge à son prochain passage."); }
}

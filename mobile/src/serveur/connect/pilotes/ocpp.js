// Porte api/connect/pilotes/Ocpp.php : bornes de recharge OCPP 1.6J.
// En OCPP, c'est la BORNE qui appelle le superviseur (WebSocket permanent) : il faut le
// service OCPP du serveur Larka. Un téléphone ne peut pas tenir ce rôle ; la connexion se
// déclare quand même (même fiche que sur le serveur) et le test le dit.
import { PiloteBase, etape } from './base.js';

export const COMMANDES = {
  RemoteStopTransaction: 'Arrêter la charge en cours', RemoteStartTransaction: 'Démarrer une charge (badge)',
  'ChangeAvailability:Inoperative': 'Mettre hors service', 'ChangeAvailability:Operative': 'Remettre en service',
  'Reset:Soft': 'Redémarrer (logiciel)', 'Reset:Hard': 'Redémarrer (complet)', UnlockConnector: 'Déverrouiller le câble',
  'TriggerMessage:StatusNotification': "Demander l'état", 'TriggerMessage:MeterValues': 'Demander un relevé',
};
export class PiloteOcpp extends PiloteBase {
  static description() {
    return {
      protocole: 'ocpp', libelle: 'OCPP 1.6J (borne de recharge)',
      resume: 'Bornes de recharge de véhicules électriques : états, sessions, énergie, commandes à distance.',
      collecte: 'entrant', port_defaut: null, intervalle_defaut: 0, hote: null,
      identifiant: { libelle: 'Identifiant de la borne (ChargeBoxId)', requis: true, aide: "Tel que configuré dans la borne, ex. BORNE-01. Il termine l'adresse que la borne appelle." },
      champs: [
        { cle: 'badges', libelle: 'Badges acceptés', type: 'choix', defaut: 'tous', options: [['tous', 'Tous les badges'], ['liste', 'Seulement la liste ci-dessous']] },
        { cle: 'liste_badges', libelle: 'Liste des badges (un par ligne)', type: 'texte_long', defaut: '', aide: 'Identifiants RFID (idTag), ex. 04A2B3C4. Un libellé peut suivre après « ; ».' },
        { cle: 'intervalle_battement', libelle: 'Intervalle de battement de cœur (s)', type: 'nombre', defaut: 60 },
        { cle: 'defaut_vers_demande', libelle: "Un défaut de la borne crée une demande d'intervention", type: 'booleen', defaut: true },
      ],
      secrets: [{ cle: 'mot_de_passe', libelle: 'Mot de passe de la borne (OCPP profil 1)', type: 'secret', aide: "Facultatif mais recommandé : la borne s'authentifie en Basic avec son identifiant et ce mot de passe." }],
      adresse: [], ecriture: false, commandes: COMMANDES, decouverte: false,
      aide_decouverte: "Les points d'une borne (état, énergie, puissance, défaut) se créent d'eux-mêmes à sa première connexion.",
    };
  }
  /** Pas de service OCPP dans l'app. */
  static etatService() { return { en_marche: false }; }
  async lire() { return {}; }
  async tester() {
    const id = String(this.c.Identifiant ?? '').trim();
    if (id === '') return [etape('reseau', false, 'Identifiant de la borne non renseigné.')];
    return [etape('reseau', false, 'Le service OCPP est désactivé sur ce serveur (Configuration → Serveur → Larka Connect).')];
  }
}

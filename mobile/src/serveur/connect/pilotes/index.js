// Porte ConnectPilotes (api/connect/Pilote.php) : catalogue et fabrique des pilotes.
import { PiloteSimulation } from './simulation.js';
import { PiloteModbus } from './modbus.js';
import { PiloteBacnet } from './bacnet.js';
import { PiloteMqtt } from './mqtt.js';
import { PiloteRest } from './rest.js';
import { PiloteCsv } from './csv.js';
import { PiloteOcpp } from './ocpp.js';
import { PiloteAuto } from './auto.js';

export const CLASSES = { modbus: PiloteModbus, bacnet: PiloteBacnet, mqtt: PiloteMqtt, rest: PiloteRest, csv: PiloteCsv, ocpp: PiloteOcpp, simulation: PiloteSimulation, auto: PiloteAuto };
export const existe = (p) => Object.prototype.hasOwnProperty.call(CLASSES, p);
export const catalogue = () => Object.values(CLASSES).map(c => c.description());
export const description = (p) => (existe(p) ? CLASSES[p].description() : null);
/** Crée le pilote d'une connexion ; env : { fichiers, reseau }. */
export function creer(connexion, env) {
  const p = String(connexion.Protocole ?? '');
  if (!existe(p)) throw new Error(`Protocole inconnu : ${p}`);
  return new CLASSES[p](connexion, env);
}

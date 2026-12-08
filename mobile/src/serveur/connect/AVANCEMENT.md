# Larka Connect dans l'app — conversion

Source PHP : `api/connect/` (+ `pilotes/`), `api/routes/connect.php`. État : **converti et vérifié au
niveau de Larka 2.1.1**.

**Écart avec Larka 4.0.0** (banc : 147 étapes identiques, 21 en écart) — pas encore repris : LoRaWAN
(serveur réseau, catalogue de 11 protocoles au lieu de 8), modèles d'équipements (`Parametres.modele`,
`format`, `lecture_*`), colonne `CodeErreur` des points et connexions, politique de détection réseau par
organisation, version 1.6 du collecteur des PC releveurs. Connect est masqué dans l'app tant qu'elle
n'est reliée à aucun serveur central ; relié, il fonctionne avec les protocoles de la 2.1.1.

| Partie | Fichier JS | Vérification |
|---|---|---|
| Réglages, secrets chiffrés (AES-256-GCM « enc:v1: », clé de l'appareil), outils | `connect.js` | banc des routes |
| Accès aux tables Connect* | `depot.js` | banc des routes |
| Pilotes : Modbus TCP, BACnet/IP, MQTT 3.1.1, API REST, CSV, Simulation, À détecter, OCPP | `pilotes/*.js` | `essais/connect/pilotes.mjs` : 79 scénarios sur de vrais échanges avec `simulateur-*.mjs`, catalogue identique ; `simulation.mjs` : 4 356 valeurs |
| Calendriers (jours, mois, cron, heure légale) | `planif.js` | `essais/connect/planif.mjs` : 400 calendriers tirés au hasard, changements d'heure compris |
| Collecte, alarmes et demandes, liaisons vers Énergie, consommations, bâtiments, détection, reconnaissance | `collecte.js`, `alarmes.js`, `liaisons.js`, `consommations.js`, `batiments.js`, `detection.js`, `reconnaissance.js`, `releveur.js` | banc des routes |
| Routes (45 actions + `connect_passage`, propre à l'app) | `../routes/connect.js` | `essais/scenario-connect.mjs` : 168 étapes identiques au serveur PHP |
| Réseau | `reseau.js` (interface, client HTTP/1.1 sur TCP), `reseau-node.js` (banc), `reseau-pont.js` (app : worker → page → greffon) | HTTP sur TCP : 26 scénarios REST identiques (`HTTP=tcp`) |
| Greffon natif LarkaReseau | `mobile/natif/larka-reseau/` (Java, Android) | compilé et exécuté sur la JVM contre les simulateurs (TCP, TLS, UDP connecté et libre, diffusion, erreurs) |

## Ce qui change dans l'app

- **C'est le téléphone qui interroge les équipements**, sur le réseau où il se trouve. La collecte passe
  chaque minute tant que l'app est ouverte au premier plan (`pont.js` → `connect_passage`).
- **Appareil en hotspot** (ou en câble direct) : sur un serveur, un « PC releveur » s'y connecte. Dans
  l'app, le téléphone rejoint le Wi-Fi de l'appareil, puis « Tester » / « Relever maintenant » le lisent
  directement (`connectHotspotDirect`). La collecte de fond, elle, les laisse de côté.
- Fichiers CSV : le dossier est un dossier des fichiers de l'app, sous `data/connect/imports` ; on y
  dépose les exports depuis « Données de cet appareil » → « Déposer des exports CSV » (`…/telephone`).
- Pas de service OCPP (une borne appelle un serveur, pas un téléphone) ni de collecteur de PC releveur
  à télécharger : la route l'explique.
- Pas de journal serveur ni de notification push ; les alarmes et les demandes d'intervention, si.
- Identifiant client MQTT propre au téléphone : il ne vole pas la session persistante du serveur.

## Défauts du serveur PHP trouvés par le banc, corrigés (voir Documentations/NOTES-2.1.1.md)

- MQTT : découverte en erreur sur un message en liste JSON ; test sans sujet qui ne s'abonnait à rien.
- REST : « Défaut », « Démarrage » accentués non reconnus à la découverte.
- CSV : repère numérique sans libellé ni unité à la découverte.

## Reste à faire

- Essayer le greffon sur de vrais téléphones Android (APK).

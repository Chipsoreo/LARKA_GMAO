# Larka mobile — Android, sans serveur

L'app embarque **l'interface de Larka telle quelle** et un **serveur de Larka réécrit en JavaScript**
(`src/serveur/`), qui tourne dans le téléphone sur une base **SQLite locale**. Aucun PC, aucun
hébergement, aucun réseau. Le serveur PHP de Larka reste la version « serveur » ; s'il en existe un,
l'app peut s'y relier et **se synchronise dès que le réseau le permet** (voir « Serveur central »).

```
interface de Larka (index.html, js/, css/)        inchangée
        │  appels « api/index.php?action=… »
        ▼
src/pont.js      détourne fetch, XMLHttpRequest, images, liens, téléchargements
        ▼
src/moteur.js    worker : serveur JavaScript (src/serveur/) + SQLite (WebAssembly)
        ▼
OPFS             la base SQLite, écrite page par page par SQLite à chaque transaction
IndexedDB        les autres fichiers (documents, réglages, session), par blocs de 256 Ko
```

Stockage : la base vit dans le stockage privé du navigateur de l'app (OPFS). Mesuré sur la base de
démonstration (27 Mo) : sauvegarde après une écriture 2 ms en moyenne au lieu de 61 ms (138 ms au pire,
pendant lesquels le moteur ne répondait plus) ; démarrage 0,54 s au lieu de 0,72 s ; plus de copie de
27 Mo gardée en mémoire. Une base de l'ancienne version (dans IndexedDB) y est versée seule au premier
lancement. Si le WebView n'a pas OPFS, l'app reprend l'ancien mode sans rien perdre ; `?sans-opfs` à la
fin de l'adresse de l'essai navigateur le force, pour comparer.

L'app ne vise qu'Android (le projet iOS a été retiré).

**Version : Larka 4.0.0** (interface, schéma de la base, règles métier et moteur de modules alignés sur
le serveur 4.0.0 ; le numéro de l'APK est tiré de `version.json`).

## Sans serveur central : écrans masqués, pas supprimés

**Larka Connect** (supervision, alarmes techniques, connexions) est masqué **en permanence** dans
l'app, relié ou non : l'app sert quand le réseau manque, la supervision continue est tenue par le
serveur, et le téléphone ne collecte plus rien (les relevés manuels passent par Énergie).

Tant que l'appareil n'est relié à **aucun serveur central**, ce qui suppose plusieurs utilisateurs ou un
service en ligne est masqué. Rien n'est retiré : les écrans restent dans l'app et fonctionnent ; dès que
l'appareil est relié (« Données et serveur central »), tout réapparaît, menus reconstruits sans
redémarrer — et disparaît de nouveau si on le délie. **Le scanner n'est pas concerné.**

| Masqué | Où |
|---|---|
| Nombre de personnes connectées | tableau de bord |
| Cloche des notifications | barre du haut |
| Demandes d'intervention | menu, barre du bas, tuile « Nouvelles demandes », carte « Dernières demandes » |
| Ma mobilité | menu « Fluides » |
| Légifrance, Chorus Pro (rubrique « République ») | menu |
| Comptes, Notes info, Notifications, Inventaire (déclarations des agents), Plans (accès des demandeurs) | onglets de Configuration ; « Gestion des comptes » du menu mobile |
| Listes « Demandes » (catégories des demandes) | Configuration → Listes |
| Rôles Demandeur et Super Admin | listes de rôles d'une fiche de compte |

Mécanique : `pont.js` pose `html.larka-autonome` d'après l'état du lien ; le moteur ajoute les écrans du
menu aux modules fermés que lit l'interface (`moteur.js`, `PAGES_SANS_SERVEUR`, via `config_check`) ; le
reste est dans `mobile.css` (bloc « Sans serveur central »). Le banc d'essai n'est pas concerné (il
compare le serveur JavaScript nu au PHP).

## Extensions

« Extensions » est dans la section Administration du menu mobile (gestionnaires). On y **ajoute** un
module (paquet fourni avec l'application, ou `.larka` déposé), on le **désactive**, on le **retire**
(bouton « Retirer » : ses écrans disparaissent, ses données restent — le réinstaller les retrouve). Les
modules qui interrogent des API de l'organisation (météo, transports IDF) ne sont pas proposés : seul le
serveur les appelle.

## Sur téléphone : écrans adaptés (≤ 640 px)

Les écrans de Larka sont pensés pour un poste de travail ; l'app les garde, mais `mobile.css` (dernier
bloc) et `pont.js` (« Listes en cartes ») les retaillent pour un téléphone :
- **listes en cartes** : chaque ligne d'un tableau devient une carte (titre, valeurs avec le nom de leur
  colonne, case de sélection en haut à droite, boutons en pied ; valeurs vides omises) — pour tous les
  écrans, modules compris, sans toucher à leur code ;
- bouton de création (« + Nouveau… ») **flottant** au-dessus de la barre du bas ;
- barres d'outils resserrées, grilles en une colonne (tuiles chiffrées : deux), rangées qui passent à
  la ligne au lieu de déborder, cibles tactiles d'au moins 40 px.
- **tableau de bord** : tuiles compactes deux par deux (celle des interventions sur toute la ligne),
  sélecteur Prévues / En retard / En cours pleine largeur, types sur une ligne qui défile,
  interventions en cartes courtes (date et retard, description, société ; « Date » et « Réalisé » à droite).
Tablette et paysage large : affichage d'origine.

## Ce que le Super Admin règle sur le serveur, le gestionnaire le règle ici

Un appareil seul n'a pas de Super Admin. De ses écrans, ceux qui servent rejoignent la section
**Administration** des gestionnaires (menu latéral et menu mobile) :

| Écran du Super Admin | Dans l'app |
|---|---|
| Personnalisation de l'écran de connexion (titre, logo, couleurs, CSS décoratif) | **repris**, page « Personnalisation » à deux onglets : *Écran de connexion* (rangé dans la Configuration de l'appareil, `mobile_branding`, mêmes contrôles que le serveur ; lien de soutien masqué) et *Interface* (le panneau Interface de Larka : icônes, entrées et ordre du menu) |
| Journal d'audit | non proposé dans le menu (l'écran reste joignable : `navigate('journal')`) |
| Conformité RGPD | consultation de la politique (pied de l'écran de connexion, menu) ; personnalisation : sur le serveur |
| API & intégrations, catalogue d'API, domaines | sans objet : les API de l'organisation sont appelées par le serveur |
| Multi-établissements, registre des comptes, supervision du serveur, config serveur, mot de passe SA | sans objet sur un appareil |

Plus aucun composant sous GPL : le moteur PHP WebAssembly (`@php-wasm`) a été retiré. Restent SQLite
(domaine public, paquet `@sqlite.org/sqlite-wasm` sous Apache-2.0), `bcryptjs` (BSD-3-Clause, mots de
passe compatibles avec ceux du serveur PHP) et Capacitor (MIT). Le moteur pèse 1,2 Mo.

La base de l'app a **le même schéma que celle du serveur PHP en SQLite** (`src/serveur/gabarit.sql`,
généré depuis le PHP) : une sauvegarde passe de l'un à l'autre dans les deux sens. Une base plus
ancienne, ou venue d'un serveur, est complétée à l'ouverture (tables et colonnes manquantes).

## Avancement de la conversion

Chaque action de l'API est réécrite puis **comparée au serveur PHP** par le banc d'essai (`essais/`) :
mêmes requêtes, même base de départ, réponses comparées champ par champ. État contre le serveur
**4.0.0** : **958 étapes identiques** ; restent 1 écart voulu (synchronisation ADEME : pas d'appel en
ligne depuis l'app) et 21 écarts Larka Connect (voir plus bas). Synchronisation : 73 vérifications sur
73 contre un serveur 4.0.0. Validation des 8 modules livrés : identique au PHP.

| Domaine | État |
|---|---|
| Connexion, session, mot de passe, profil, comptes, accès en lecture | converti |
| Biens, équipements, stock, cases personnalisées, suppression par lot | converti |
| Demandes, interventions, pièces, devis, factures, contrats, archivage | converti |
| Préventif et contrôles réglementaires (plans de maintenance) | converti |
| Gestion matériel, historique, listes, notes, configuration | converti |
| Tableau de bord, statistiques, statistiques avancées | converti |
| Documents joints (photos, PDF) : dépôt, aperçu, téléchargement | converti |
| Inventaire par les agents, déclarations | converti |
| Énergie : compteurs, relevés, facteurs carbone, recalcul | converti (facteurs ADEME : valeurs de référence, sans appel en ligne) |
| Archives : boîtes, dossiers, recherche, bordereaux | converti |
| Procédures d'urgence : textes, photos et vidéos (dépôt, lecture avec déplacement dans la vidéo, catégories « Gestionnaires uniquement ») | converti |
| Import de biens (Excel / CSV), réseaux de chaleur (recherche, import ; fiche ADEME en ligne si le réseau le permet) | converti |
| Bilan carbone, mobilité | converti (facteurs ADEME : valeurs de référence) |
| Plans : bâtiments, étages, fonds, éléments, calques, imports CSV / DXF / GeoJSON / SVG / KML / KMZ / GPX / Shapefile ; annuaire sur plan | converti (présence et agenda Microsoft : sans objet) |
| Langues (anglais livré, espagnol à déposer) et thèmes : dépôt d'un `.larka_thematique`, activation, fusion, retrait | converti (un thème s'applique une fois le module « moteur d'apparence » installé) |
| Extensions : modules livrés avec Larka et paquets tiers `.larka` (examen, permissions, installation, données, écrans), validation identique au serveur ; API des modules 1.6 : mesures, statistiques (indicateurs, graphiques, tableaux), import d'un tableur, alarmes reçues, icônes | converti (détail : `src/serveur/extensions/AVANCEMENT.md`) ; modules à pages « API de l'organisation » (météo, transports IDF) : refusés à l'installation, ils ne servent que sur le serveur |
| Cases complémentaires sur les interventions et le stock, historique des cases retirées, ressemblances (doublons probables), lieu des interventions et des plans | converti |
| Personnalisation de l'écran de connexion, icônes Lucide choisies | converti |
| Journal (consultation, statistiques, export CSV, purge), aide, politique RGPD, fonds d'écran personnels | converti (aide : fiches propres à l'app à la place de celles du serveur) |
| Administration avancée des paquets tiers (fichiers, catalogue, construction de paquet, journal de sécurité), sauvegardes planifiées du serveur, mot de passe oublié par courriel, retours, import de biens par l'assistant | non repris (inutile pour les modules livrés et la démonstration) |
| Larka Connect : Modbus TCP, BACnet/IP, MQTT, API REST, fichiers CSV, simulation ; supervision, mesures, règles et alarmes (demandes d'intervention), relevés automatiques vers Énergie, consommations, export, bâtiments et réseaux, détection sur le réseau, écriture de consignes | converti au niveau 2.1.1 ; **le téléphone interroge lui-même les équipements** sur le Wi-Fi où il se trouve (greffon natif `natif/larka-reseau`) — détail : `src/serveur/connect/AVANCEMENT.md`. **Pas encore repris de la 4.0.0** : LoRaWAN, modèles d'équipements (paramètres de lecture), codes d'erreur par point et par connexion, version 1.6 du collecteur. Connect est masqué tant que l'appareil n'est pas relié |
| Larka Connect : bornes OCPP (la borne appelle un serveur), collecteur des PC releveurs | sans objet sur un téléphone (la fiche d'une borne se déclare ; le test explique pourquoi) |
| Multi-établissements, mises à jour en ligne, courriels, Microsoft / Google, SharePoint, assistant, notifications push, Légifrance et Chorus Pro (services de l'État), API de l'organisation | sans objet dans l'app (chaque action répond « absent » dans la forme attendue : `routes/sans-serveur.js`) |

Une action pas encore convertie répond « Cette fonction n'est pas encore disponible dans l'app »
(code 501) ; `LarkaMobile.diagnostic()` dans la console liste celles que l'interface a demandées,
ainsi que les actions qui ont pris le plus de temps au moteur depuis l'ouverture (`actions_lentes` :
action, nombre d'appels, temps total et pire temps en ms).
Depuis la 4.0.0, l'interface déclare ses gestionnaires d'événements dans `data-lk-click` (plus
d'attribut `onclick`) : les sélecteurs de `src/mobile.css` et de `pont.js` s'appuient sur cet attribut.

### Banc d'essai

```
# serveur PHP de référence, en SQLite, sur une copie de la base de départ
essais/lancer.sh <base.sqlite> <dossier de l'installation PHP> http://127.0.0.1:8110 <identifiant> <mot de passe>
```

Scénarios : `essais/scenario*.mjs` (lectures, écritures, pièces jointes, énergie, archives, thématiques, extensions, paquets tiers, statistiques et import des modules, icônes, urgences, plans, carbone, import de biens, réseaux de chaleur, journal et aide, Larka Connect). Le serveur de référence 4.0.0 refuse par défaut les équipements sur la boucle locale : pour le scénario Connect, son `config.json` porte `"connect": {"actif": true, "autoriser_boucle_locale": true}` ; pour relier l'essai navigateur (`http://127.0.0.1:8200`), `"cors": {"origines_mobile": ["http://127.0.0.1:8200"]}`. Synchronisation avec le serveur central : `node essais/synchro.mjs <base> http://127.0.0.1:8110 <dossier PHP>` (73 vérifications, sept téléphones simulés : liaison, conflits, stock, droits, appairage par QR code, fusion, « garder les deux », comptes protégés, compte Microsoft avec code de l'appareil, doublons). Pour Connect, le serveur PHP de référence a `"connect": {"actif": true}` dans son `config.json` ; le banc lance lui-même les équipements simulés (`essais/connect/simulateur-modbus|bacnet|mqtt|rest.mjs`). Pilotes seuls : `TZ=Europe/Paris node essais/connect/pilotes.mjs` (et `HTTP=tcp` pour passer l'API REST par le client HTTP de l'app) ; calendriers : `node essais/connect/planif.mjs`. `node essais/valider-modules.mjs` compare en plus, hors ligne, la validation des paquets livrés. Les modules gardent leur état dans des fichiers : voir `essais/depart/LISEZ-MOI.md`. Sécurité de l'app, sans téléphone ni serveur : `node essais/securite.mjs` (adresse du serveur central, archives piégées, CSP de la page construite, sauvegardes et partage de fichiers d'Android). Toute
nouvelle route s'accompagne d'étapes dans un scénario. Après un changement de schéma côté PHP :
`php mobile/outils/extraire-schema.php` régénère `gabarit.sql`. Après un changement dans
`extensions/modules/` ou `api/extensions/` : `php mobile/outils/extraire-modules.php`.

## État : validé dans un navigateur, pas encore sur téléphone

Vérifié dans Chrome, en vue téléphone, sans aucun serveur : premier lancement, import de la
démonstration complète (27 Mo), les écrans convertis, création de fiches, photos, relevés,
redémarrage sans perte. Synchronisation vérifiée dans Chrome contre le serveur PHP : liaison
(comparaison, choix fiche par fiche, copie du serveur), envoi automatique d'une fiche créée dans l'app
(même numéro sur le serveur), réception d'une modification du serveur, conflit affiché puis réglé, déliaison.

**Non fait ici** (l'atelier n'a pas d'Android SDK) : compiler l'APK et essayer sur de vrais appareils.
Points à contrôler au premier essai : appareil photo du scanner, partage de fichiers, rapidité sur un téléphone d'entrée de gamme.

## Essayer Larka Connect dans l'émulateur Android

Sans équipement réel, les simulateurs du banc font l'affaire. Sur le PC (dans `mobile/`) :

```
node essais/connect/simulateur-modbus.mjs 15020 &
node essais/connect/simulateur-bacnet.mjs 47900 &
node essais/connect/simulateur-mqtt.mjs 18830 &
node essais/connect/simulateur-rest.mjs 18080 &
```

Dans l'app (émulateur), Supervision → Connexions → ajouter : adresse **10.0.2.2** (le PC vu depuis
l'émulateur), port 15020 pour Modbus, 47900 pour BACnet, 18830 pour MQTT (utilisateur `larka`, mot de
passe `secret`), ou l'API `http://10.0.2.2:18080/api`. « Tester », « Découvrir » puis « Relever
maintenant » parlent alors aux simulateurs par le greffon natif. Sur un vrai téléphone, mettez-le sur le
Wi-Fi de l'entreprise et utilisez l'adresse de l'équipement. Dans un navigateur (essai sur PC), Connect
s'affiche mais n'a pas accès au réseau : seul le protocole « Simulation » fonctionne.

Fichiers CSV d'une GTB : sur le téléphone, « Données de cet appareil » → **Déposer des exports CSV**
(fichiers reçus par courriel, téléchargés…). Ils vont dans `data/connect/imports/telephone`, le dossier à
indiquer dans la connexion « Fichiers CSV » ; les fichiers déjà lus ne sont jamais relus.

## Construire

Prérequis : **Node 22+** (Capacitor 8 le refuse en dessous), le **JDK 21** et le **SDK Android** (le plus simple : Android Studio).

```
cd mobile
npm run apk          # l'app signée, prête à diffuser : dist/larka.apk   (toujours cette commande)
npm run essai        # essai dans un navigateur : http://127.0.0.1:8200  (aucun PHP requis)
npm run android      # construit, synchronise, ouvre Android Studio → Run
npm run apk-debug    # APK de débogage (signature de ce PC) : android/app/build/outputs/apk/debug/
npm run paquets      # les deux archives d'une version : dist/paquets/
```

**`npm run apk` fait tout, toujours de la même façon :**

1. installe les dépendances si besoin (`npm install`) ;
2. **clé de publication** : la crée la première fois dans `~/.larka/android/` (ou le dossier indiqué
   par `LARKA_CLES=…`), puis la réutilise à chaque fois. **Sauvegardez ce dossier** (plusieurs copies,
   hors du PC, jamais dans Git) : toutes les versions de l'app doivent être signées avec cette clé,
   sinon Android refuse la mise à jour et il faudrait désinstaller l'app — ce qui efface ses données ;
3. **numéro de version** : tiré de la version de Larka et d'un compteur gardé avec la clé
   (2.1.1 → 2.1.1-r1, code 2010101 ; puis 2.1.1-r2, 2010102…) : chaque construction est plus récente ;
4. construit et signe l'APK : `dist/larka.apk` (+ `dist/larka-2.1.1-rN.apk`, `dist/larka.json`) ;
5. si l'app est construite dans le dossier d'un serveur Larka (ce dossier `mobile/` dans le serveur,
   ou le paquet Android posé dans son dossier), la copie dans **`telechargements/`** du serveur.

**Diffusion et mises à jour.** Un serveur qui a `telechargements/larka.apk` la propose :

- dans **Mon profil → Mes appareils mobiles**, un QR code « Installer l'app » (téléchargement depuis
  le serveur, même sans Internet) à côté de celui qui relie l'appareil ;
- aux appareils déjà reliés : à chaque synchronisation, l'app voit la version du serveur ; si elle est
  plus récente, « Mise à jour de l'app disponible » s'affiche (message, puis bandeau dans « Données et
  serveur central » → « Télécharger et installer »). Android demande de confirmer ; les données sont
  gardées. Mettre à jour le serveur (avec son app) suffit donc à faire suivre les tablettes.

Hors Play Store, Play Protect peut avertir à l'installation (« Plus de détails » → « Installer quand
même »), et Android demande d'autoriser l'installation depuis le navigateur.

**Deux archives par version** (`npm run paquets`) : `LARKA_GMAO-<version>-web.zip` (le serveur, avec
l'app dans `telechargements/` si `npm run apk` l'y a mise) et `LARKA_GMAO-<version>-android.zip`
(ce dossier, plus `larka-web/` : les fichiers de l'interface dont la construction a besoin ; se
construit seul avec `npm run apk`).

**Release GitHub** : `ci/github-actions-mobile.yml` (à copier dans `.github/workflows/`) construit
l'app signée et les deux archives à chaque release publiée et les y attache (`larka.apk` sous un nom
fixe : `https://github.com/<compte>/<dépôt>/releases/latest/download/larka.apk` désigne toujours la
dernière, de quoi faire un QR code permanent). La clé y est fournie par un secret (procédure en tête
du fichier).

Après toute modification de l'interface de Larka (JS, CSS) ou du serveur de l'app : `npm run synchroniser`
(ou `npm run apk`). L'app reprend exactement le code du dossier parent — il n'y a pas de seconde version
à maintenir.

La copie de l'interface embarquée est allégée à la construction (espaces et commentaires retirés,
tous les noms gardés ; bibliothèques `*.min.js` et `vendor/` intactes) : 4,0 → 3,5 Mo lus au
démarrage. Les fichiers de Larka ne sont pas modifiés. `LARKA_SANS_REDUCTION=1 npm run synchroniser`
construit sans, pour déboguer avec des sources lisibles.

Identifiant de l'app : `app.larka.gmao` (`capacitor.config.json`, `android/app/build.gradle`) — à ne
plus changer une fois l'app diffusée (un autre identifiant = une autre app). Icône : `npm run icones`.

## Premier lancement

Larka crée le compte `admin` avec un mot de passe provisoire ; l'app le saisit sur l'écran de connexion
et Larka demande aussitôt d'en choisir un. Le fichier qui contenait le mot de passe provisoire est
supprimé à ce moment.

## Données, sauvegarde, restauration

Les données vivent **sur l'appareil** (et, s'il est relié, aussi sur le serveur central). Écran de
connexion → « Données de cet appareil », ou dans l'app, menu → « Données et serveur central » :

- **Enregistrer une sauvegarde** : un fichier `.larkasauvegarde` (base, documents, réglages, clés),
  remis au partage du téléphone (Fichiers, Drive, courriel…). À faire régulièrement : téléphone perdu
  sans sauvegarde = données perdues.
- **Restaurer** : remplace tout par le contenu d'une sauvegarde (et rompt le lien avec le serveur central).
  Une sauvegarde ne contient jamais le jeton du serveur central : restaurée sur un autre téléphone,
  elle repart non reliée.

Les **sauvegardes d'Android** (Google Drive) et le **transfert vers un nouveau téléphone** n'emportent
aucune donnée de l'app (`allowBackup="false"`, `res/xml/data_extraction_rules.xml`) : la base de
l'établissement ne part pas dans un compte Google, et le jeton du serveur central ne peut pas faire passer
un autre téléphone pour celui-ci. Pour changer de téléphone : relier le nouveau au serveur, ou enregistrer
une sauvegarde ci-dessus et la restaurer.

Depuis une installation existante en SQLite (PC) vers le téléphone :

```
node outils/sauvegarde-depuis-larka.mjs /chemin/vers/larka  mes-donnees.larkasauvegarde
```

puis « Restaurer » dans l'app.

## Serveur central (synchronisation)

L'app est faite pour travailler **hors ligne**. Si l'établissement a un serveur Larka (4.0.0 conseillé, 2.1.1 au moins ;
SQLite, MariaDB ou PostgreSQL), on relie l'appareil une fois ; ensuite il se synchronise **seul** :
chaque minute, quelques secondes après chaque modification, au retour du réseau et au retour au premier
plan, plus « Synchroniser maintenant ». Sans réseau, on continue à travailler ; tout part au passage suivant.

**Avec un serveur 4.0.0**, deux règles de sécurité du serveur s'appliquent à l'appareil, et l'app s'y
conforme : l'empreinte du mot de passe d'un **autre** compte ne quitte plus le serveur (sur un appareil
relié, seul le compte relié se connecte hors ligne — l'app s'aligne dès la liaison) ; un appareil
n'envoie au serveur que des fonds de plan et des médias d'urgence — modules et thèmes s'installent sur
le serveur et descendent vers l'appareil.

**Relier par QR code (recommandé).** Chacun relie **ses** appareils, depuis **Mon profil → Mes appareils
mobiles → Relier un de mes appareils** sur le serveur : un QR code s'affiche (adresse du serveur + code à
usage unique, valable 15 minutes). Sur l'appareil : menu → « Données et serveur central » → « Relier » →
« Scanner le QR code » (ou saisir l'adresse et le code). Les deux écrans affichent alors **le même code de
vérification** : l'appareil le confirme, puis la personne accepte sur le serveur **en redonnant son mot de
passe**. L'accès n'est remis qu'après ces deux confirmations, et l'appareil est **toujours relié au compte
connecté** : personne ne peut relier un appareil au compte d'un autre (un code n'est visible et acceptable
que par celui qui l'a créé). Aucun mot de passe n'est saisi sur l'appareil. « Mes appareils mobiles »
liste aussi ses appareils (dernière synchronisation) et permet de les délier. Les gestionnaires voient
tous les appareils de l'établissement, avec leur compte, dans **Configuration → Comptes → Appareils
mobiles**, pour délier un appareil perdu ; ils ne peuvent pas en relier un à la place de quelqu'un.
On peut aussi relier avec un identifiant et un mot de passe saisis sur l'appareil.

**Adresse du serveur : `https://`, ou `http://` sur le réseau local seulement.** En `http://`, le mot de
passe (liaison par identifiant), le jeton de l'appareil et les données circulent en clair : l'app
l'accepte vers une adresse du réseau de l'établissement (10.x, 172.16–31.x, 192.168.x, boucle locale,
100.64–127.x des VPN comme Tailscale, IPv6 locale, nom sans point ou en .local/.lan/.home.arpa…, ou nom
que le téléphone résout vers une telle adresse) et la refuse vers Internet : il faut alors l'adresse
`https://` du serveur.

**Comptes Microsoft / Google, et code de l'appareil.** Une connexion Microsoft ou Google demande le
réseau, et ces comptes n'ont pas de mot de passe Larka : sur l'appareil, ils se connectent avec un
**code de déverrouillage** choisi juste après la liaison (identifiant + code, en ligne comme hors
ligne). Un compte classique peut aussi en choisir un, facultatif, à la place de son mot de passe. Ce
code ne sert que sur cet appareil : il n'est jamais envoyé au serveur ni mis dans une sauvegarde, il
s'efface quand l'appareil est délié (y compris depuis le serveur), et il ne peut être changé qu'une
fois connecté sur l'appareil avec ce compte. L'appairage d'un compte Microsoft / Google ne redemande
pas de mot de passe sur le serveur : la connexion Microsoft / Google du PC en tient lieu.

Serveur de développement sur un PC : le démarrer ouvert au réseau (`--host 0.0.0.0`) et ouvrir le port
dans le pare-feu (Nobara/Fedora : `sudo firewall-cmd --add-port=8000/tcp`) ; la fenêtre du QR code propose
l'adresse du PC sur le réseau local quand le navigateur est sur `127.0.0.1`.

**Premier lien : comparaison et fusion.** L'appareil télécharge la copie du serveur (tout
l'établissement) et montre ce qui diffère, table par table et fiche par fiche : pour une fiche
différente, chaque champ avec sa valeur ici et sur le serveur (mots de passe masqués) ; pour une fiche
d'un seul côté, ses principaux champs ; pour les fichiers, leur liste. **Fusionner** (proposé par
défaut) : ce qui n'est que sur l'appareil part au serveur, ce qui n'est que sur le serveur arrive sur
l'appareil, et pour chaque fiche différente on choisit : version du serveur (défaut), version de
l'appareil, ou **garder les deux** (la fiche de l'appareil prend un nouveau numéro, et ses fiches
rattachées la suivent). Les données de départ d'une app neuve (listes par défaut…) jamais modifiées
ne sont pas imposées au serveur. Autres choix : tout prendre du serveur, ou tout prendre de l'appareil.
Un bouton propose d'enregistrer d'abord une sauvegarde. Après la liaison, on se reconnecte avec son
compte du serveur.

**Comptes protégés.** Un appareil ne supprime jamais un compte du serveur, et ne peut changer ni
l'identifiant, ni le rôle, ni l'activation du compte auquel il est relié (c'est ce qui coupait la
synchronisation avec « le compte relié à cet appareil est désactivé » quand les données d'une app neuve
remplaçaient celles du serveur). Si un compte relié est supprimé ou désactivé sur le serveur, l'appareil
le dit clairement et propose de se relier de nouveau.

Les modules livrés avec Larka (`data/extensions/code/larka.*`) ne sont jamais comparés : chaque côté a
ceux de sa version.

**Ensuite, à chaque passage :**

- seuls les champs modifiés sur l'appareil partent ; si le serveur a changé *d'autres* champs de la même
  fiche, les deux modifications sont gardées ;
- **le même champ modifié des deux côtés = conflit** : la fiche n'est ni envoyée ni remplacée ; le
  panneau la montre (valeur ici / valeur du serveur) avec « Garder la mienne » / « Garder celle du
  serveur ». Même chose pour une fiche modifiée d'un côté et supprimée de l'autre ;
- **doublons probables** : une fiche créée sur l'appareil qui a le même identifiant qu'une fiche créée
  sur le serveur entre-temps (biens et équipements : n° ou n° de série ; contrats : n° ; stock :
  référence ou désignation ; compteurs, bâtiments : nom ; étages : nom dans le même bâtiment), sans
  tenir compte des majuscules ni des espaces, n'est pas créée en double : le panneau demande « même
  fiche, garder celle du serveur », « même fiche, garder la mienne » ou « deux fiches différentes ».
  Pour « même fiche », ce qui était rattaché à la fiche de l'appareil passe sur celle du serveur. Une
  fiche de même identifiant que l'appareil connaissait déjà n'est pas un doublon (deux fiches voulues,
  comme sur le PC) ;
- les **quantités de stock** se cumulent (sortie de 2 sur l'appareil + sortie de 3 sur le serveur = −5) ;
- les fiches créées hors ligne gardent leur numéro : chaque appareil reçoit à l'avance des plages de
  numéros réservées par le serveur, si bien que les liens entre fiches (bâtiment → étage → éléments…)
  restent justes. Sans plage disponible, le serveur attribue le numéro à l'envoi et l'appareil
  renumérote la fiche et tout ce qui la cite ;
- les fichiers (plans, procédures d'urgence avec photos et vidéos, thèmes, modules) suivent aussi ;
- ce que le compte n'a pas le droit de modifier sur le serveur est refusé et signalé.

**Côté serveur** : `api/Synchro.php` et `api/routes/synchro.php`. Le serveur note chaque écriture dans
`SynchroJournal`, mais seulement à partir du moment où un appareil est relié (sans appareil, rien ne
change). Chaque appareil a son jeton (empreinte seule stockée sur le serveur), révoqué par « Délier ».
Routes de l'appairage : `synchro_appairer`, `synchro_appairage_confirmer`, `synchro_appairage_attendre`
(appareil, sans session) et `api/routes/appareils.php` (avec session ; écrans : `js/appareils-mobiles.js`). Les mots de passe chiffrés des autres comptes ne sont envoyés qu'aux comptes Admin / Gestionnaire ;
les jetons de réinitialisation jamais. Adresse en `http://` : acceptée (serveur sur le réseau local),
avec un avertissement si elle n'est pas locale.

**Limites** : les écritures arrivées par synchronisation ne déclenchent pas les courriels du serveur ; les
secrets de Larka Connect sont chiffrés avec la clé du serveur (à ressaisir sur l'appareil s'ils servent
hors ligne) ; le serveur a été essayé en SQLite et en PostgreSQL (16), pas encore en MariaDB ;
une restauration de sauvegarde sur l'appareil rompt le lien (à refaire : la comparaison montre ce qui
diffère).

### Bascule complète vers un serveur (sans synchronisation)

```
node outils/sauvegarde-vers-larka.mjs  sauvegarde.larkasauvegarde  /chemin/vers/larka-serveur
```

dépose la base et les documents du téléphone dans une installation Larka (SQLite) ; les comptes et mots
de passe sont ceux du téléphone. Utile pour créer le serveur à partir d'un téléphone ; ensuite, on relie
les appareils.

## Ce qui ne fonctionne pas sans serveur

- Sans serveur central : un seul appareil (pas de travail à plusieurs).
- Rien ne tourne app fermée : sauvegardes automatiques, rappels planifiés. La collecte de Larka Connect
  passe chaque minute **tant que l'app est ouverte au premier plan**, et seulement sur le réseau où se
  trouve le téléphone (Wi-Fi de l'entreprise, ou hotspot d'un appareil pour le relever sur place).
- Courriels, connexion Microsoft / Google, SharePoint, assistant, notifications push, mises à jour en ligne.
- Écrans très chargés (Historique, Archives : plusieurs Mo de données d'un coup) : lents sur téléphone.

Le lien « Soutenir le développement » (paiement externe) est masqué dans l'app : les magasins
d'applications encadrent ces liens.

## Fichiers

| Fichier | Rôle |
|---|---|
| `construire.mjs` | Fabrique `www/` : interface + moteur |
| `construire-moteur.mjs` | Assemble le worker (serveur JavaScript + SQLite) |
| `src/pont.js`, `src/moteur.js`, `src/mobile.css` | Le pont (dont le panneau « Données et serveur central »), le worker (données, sauvegarde, synchronisation), les ajouts d'interface |
| `src/serveur/synchro/` | Synchronisation côté appareil : suivi des modifications (déclencheurs SQLite), client, empreintes |
| `src/serveur/journal.js` | Journal des appels et des écritures, comme celui du serveur PHP |
| `src/serveur/noyau.js`, `base.js`, `schema.js` | Routeur et droits, accès SQLite, création / mise à niveau de la base |
| `src/serveur/routes/*.js` | Les actions de l'API, un fichier par fichier de `api/routes/` |
| `src/serveur/outils/` | Lecture d'archives ZIP, formulaires avec fichiers |
| `outils/livrees.mjs` | Packs de langue, thèmes et modules livrés avec Larka, embarqués dans `moteur/livrees.json` |
| `src/serveur/extensions/` | Moteur des modules ; `livres.json` est généré par `outils/extraire-modules.php` |
| `src/serveur/gabarit.sql` | Schéma de la base, généré par `outils/extraire-schema.php` |
| `essais/` | Banc de comparaison avec le serveur PHP (dans le dépôt, pas dans les archives publiques) |
| `outils/preparer-natif.mjs` | Autorisation appareil photo (Android) |
| `src/serveur/connect/` | Larka Connect : pilotes, collecte, alarmes, liaisons, détection… (voir son `AVANCEMENT.md`) |
| `natif/larka-reseau/` | Greffon natif « LarkaReseau » : sockets TCP (TLS) et UDP du téléphone (Java), branché par `npx cap sync` |
| `outils/icones.mjs` | Images sources de l'icône et de l'écran de lancement |
| `outils/sauvegarde-depuis-larka.mjs`, `outils/sauvegarde-vers-larka.mjs` | Passage PC ↔ téléphone |
| `android/` | Projet natif Capacitor 8 |

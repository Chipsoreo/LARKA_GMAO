# Larka V.Beta 4.0.0 — notes de version

**8 décembre 2026.** Succède à la V.Beta 3.0.2 du 30 novembre. Les versions 3
et 4 ont été travaillées presque en même temps, d'où des dates de publication
très rapprochées : ces notes ne reprennent que ce qui est **nouveau depuis la
3.0.2**. Ce qu'apportait la 3.0.2 (import du stock et des modules, réglages des
modules, réception Chorus Pro, neutralisation des exports CSV…) est décrit dans
[ses notes](NOTES-VERSION-3.0.2.md). Résumé de celles-ci :
[note de mise à jour](NOTES-MAJ-4.0.0.md).

**Recommandée à toutes les installations en 3.0.x.** Faites une sauvegarde
avant, comme toujours.

---

## Mettre à jour

Décompressez la 4.0.0 dans un dossier à part, puis, **depuis ce dossier** :

```bash
sudo ./start.sh maj        # ou : ./start.sh, première ligne du menu
```

La production est mise à jour avec ce dossier, puis redémarrée. config.json,
.env, data/, l'URL et les réglages des modules restent ceux en service. Les
fichiers remplacés et les bases sont sauvegardés avant, avec retour arrière
automatique en cas d'échec. Sous Windows : `Larka.cmd`, menu « 9 Mettre Larka
à jour ».

Depuis une 3.0.x, c'est l'outil de la 4.0.0 qui travaille : lancez bien la
commande depuis le dossier de la 4.0.0, ou passez l'archive
(`sudo ./start.sh maj LARKA_GMAO-4.0.0-web.zip --sans-signature`).

**Une fois la mise à jour faite** : `php api/outils/controle-securite.php`
signale ce que les nouvelles règles refusent (connexions Larka Connect hors
liste blanche, fichiers sensibles trop ouverts, factures sur-ventilées
d'avant les correctifs). `--corriger` règle les droits des fichiers.

**Base de données** : aucune évolution du schéma. Revenir à la 3.0.2 reste
possible.

---

## À savoir avant de mettre à jour

| Changement | Que faire |
|---|---|
| **Larka Connect : le réseau interne est fermé par défaut.** Les connexions Modbus, BACnet, MQTT, REST, SNMP vers 10.x, 172.16-31.x, 192.168.x (et 100.64/10, fc00::/7) sont refusées, ainsi que la boucle locale. | Super Admin → **API & intégrations** → Larka Connect : lister les plages ou adresses de chaque organisation. L'écran indique quelles connexions existantes seraient refusées. |
| La **détection réseau** est fermée par défaut. | Même écran : cocher « Détection réseau ». Elle ne parcourt que les plages listées sans restriction de port. |
| **Chorus Pro et Légifrance** se règlent maintenant dans chaque organisation : **Configuration → API**. | Super Admin → API & intégrations → **Accès à l'onglet API** : cocher les gestionnaires concernés. Dans l'organisation, « Reprendre ici la configuration du serveur ». Sans cela, l'organisation garde celle de `config.json`. |
| **API de l'organisation** : HTTPS seulement, domaines du catalogue vérifié ou de la liste blanche du Super Admin, risques à accepter. | Une API en `http://` ou hors liste est bloquée : la passer en HTTPS, ou faire ajouter son domaine par le Super Admin. |
| **Modules qui appellent une API de l'organisation** (Météo comparée…) : bloqués tant qu'un compte de l'onglet API ne les a pas autorisés. | Configuration → API, sous l'API : « Autoriser… » pour le module. |
| Changer l'adresse d'une API ou la façon d'envoyer sa clé demande de **ressaisir la clé**. | Ressaisir la clé en même temps. |
| **Production** : le mode debug est ignoré ; `serveur.env` absent vaut « prod ». Une clé secrète absente ou faible est remplacée par une clé aléatoire (`data/security/secret_key`). | Fixer `GMAO_SECRET_KEY` dans `.env`, ou sauvegarder ce fichier avec la configuration. |
| **CORS** : `*` est écarté. | Lister les origines dans `cors.origins`. |
| Mots de passe par défaut ou triviaux (`admin`, `12345678`, l'identifiant…) refusés. | Aucune. |
| Écrans personnalisés : un `onclick="…"` est bloqué par la politique de sécurité des contenus (CSP). | `data-lk-click`, puis `node outils/csp/migrer-gestionnaires.js --registre` (outil du dépôt). |
| Import de plans KMZ ou Shapefile : plus de 64 Mo une fois décompressé est refusé. | Découper le plan. |

---

## Nouveautés

### Application Android

- Larka **hors ligne** sur le téléphone : un serveur Larka complet dans l'app
  (même base de règles que le serveur, mêmes écrans retaillés pour le
  téléphone), synchronisé avec le serveur central de l'organisation.
- Liaison au serveur par **QR code**, conflits et fusion gérés, droits du rôle
  appliqués à la synchronisation.
- Larka Connect, l'assistant et les réglages du serveur restent sur le
  serveur central (masqués dans l'app).
- **Sa version suit celle du serveur** : l'app d'un serveur 4.0.0 porte le
  numéro `4.0.0-rN`, où N compte ses constructions pour cette version.
- **Où la trouver** : publiée sur GitHub avec chaque version, et livrée dans
  `telechargements/` : le serveur la propose sur l'écran de connexion (lien
  direct, QR code depuis un PC) et dans Mon profil → Mes appareils mobiles.
  Les appareils déjà reliés sont prévenus quand une version plus récente est
  disponible.
- Construction : `npm run apk` dans `mobile/` (Node 22 ou plus, JDK 21, SDK
  Android). Voir `mobile/LISEZ-MOI.md`.

### Écran de connexion : l'application Android peut être masquée

Super Admin → Personnalisation : une case « Proposer l'app Android sur l'écran
de connexion » (cochée par défaut) retire le lien de téléchargement et le QR
code de l'écran de connexion. Les administrateurs retrouvent toujours l'app
dans « Appareils mobiles ». Pour ne plus du tout servir le fichier, retirez
`telechargements/larka.apk`.


### API de l'organisation (Configuration → API)

- Chaque organisation règle **ses** API : Chorus Pro, Légifrance et des API
  ajoutées à la main (clé en en-tête ou dans l'adresse, jeton, Basic, OAuth 2).
  L'onglet n'est visible que des gestionnaires désignés par le Super Admin.
- **Une page par API**, décrite en JSON sans code (`api-page/1`) : variables
  saisies, requêtes enchaînées, tableaux, valeurs, **graphiques et
  statistiques**, carte (Plan IGN servi par Larka). Mode *Démo* / *Réel*.
- **Sources d'API** : à partir de l'adresse d'un site, d'un portail
  (Opendatasoft, Gravitee…) ou d'une liste publique, Larka propose les API à
  ajouter. Un gestionnaire peut demander au Super Admin l'autorisation d'un
  domaine.
- Sécurité : HTTPS seulement, liste blanche, clé jamais montrée ni envoyée
  ailleurs qu'à son serveur, réponses JSON strictes, charge bornée. Détail :
  [SECURITE-API.md](SECURITE-API.md).

### Modules : graphiques, statistiques, pages d'API

- Moteur d'extensions **1.6** : indicateurs et graphiques au-dessus d'une
  liste, pages « statistiques » calculées par la base, pages « api » qui
  appellent les API de l'organisation. Voir
  [GRAPHIQUES-STATISTIQUES.md](GRAPHIQUES-STATISTIQUES.md).
- Nouveau module : **Météo comparée** (OpenWeatherMap et Open-Meteo sur le
  même axe).
- **Modules livrés** : l'archive ne contient plus que des paquets prêts à
  installer (les dossiers sources en étaient des doublons), et quatre
  modules : Moteur d'apparence, Prestataires et habilitations, Qualité de
  l'air intérieur, Météo comparée. Deux sont fournis lisibles dans
  `Documentations/exemples/modules/`. Gestion des clés, Bornes de recharge,
  Compteurs et santé des installations et Transports en Île-de-France
  reviendront avec la V5 ; un module déjà installé n'est pas touché.

### Larka Connect

- **Équipements par leur interface web** : CTA et régulateurs (XML, page web,
  pages CGI en POST, identification Basic ou Digest), modèle **Swegon GOLD**.
- **SNMP** : onduleurs (UPS-MIB, APC, Socomec NET VISION), PDU, climatisation
  de salle informatique ; v1, v2c et **v3**. HTTPS ancien (TLS 1.0/1.1) en
  option pour les vieux équipements.
- **Explorer un appareil** : tous protocoles à la fois (pages web et leurs
  requêtes, Modbus, BACnet, SNMP), pistes classées, points cochés puis
  appliqués. **Capture du navigateur (.har)** pour les appareils qui ne
  publient leurs valeurs que pour leur propre page.
- **PC releveur** (collecteur 1.6) : Wi-Fi WPA3 des hotspots d'équipements,
  diagnostic du hotspot (réseau visible, signal, sécurité), sonde SNMP.

### Détection des équipements, SNMPv3

- **SNMP** : la détection interroge l'identité SNMP de chaque adresse (v2c puis
  v1) avec la communauté « public », puis avec celles des connexions SNMP déjà
  créées. Les onduleurs, PDU et climatisations sont reconnus et leur modèle
  est proposé. La communauté elle-même n'est jamais renvoyée à l'écran.
- **Site distant en BACnet** : sur un autre sous-réseau, les diffusions BACnet
  n'arrivent pas. On indique le **BBMD** du site (souvent son superviseur) ;
  Larka s'y inscrit comme « foreign device » et lui fait diffuser la recherche
  sur tout le site. Les automates derrière un routeur BACnet (MS/TP) sont
  signalés, sans être proposés : Larka ne lit que le BACnet/IP.
- **Diagnostic adresse par adresse** (jusqu'à 32 adresses) : « service trouvé »,
  « répond » (au moins par un refus) ou « silence » (rien, pas même un refus :
  pare-feu ou machine éteinte). L'état du BBMD est aussi indiqué : inscription
  acceptée, refusée ou sans réponse. On sait ainsi tout de suite s'il faut
  s'adresser au service informatique.
- Plus de superviseurs et d'onduleurs reconnus par leur page web : Siemens PXC,
  Climatix, Socomec Net Vision, Eaton, APC, Riello, Vertiv, Legrand.
- **SNMPv3** : les connexions SNMP acceptent la version 3, la seule qui ne fait
  pas circuler un mot de passe en clair. On choisit l'utilisateur, le niveau de
  sécurité (authentification et chiffrement, authentification seule, aucun),
  l'algorithme d'authentification (SHA, SHA-256, MD5) et le chiffrement (AES ;
  DES seulement si le serveur le permet encore). Les mots de passe sont rangés
  avec les autres secrets de la connexion. La détection repère aussi les
  appareils qui ne parlent que SNMPv3 (ils répondent à la découverte sans
  identifiants) et les propose comme « Équipement SNMPv3 ». Les erreurs sont
  dites clairement : utilisateur inconnu, mot de passe erroné, niveau de
  sécurité trop bas, horloge décalée. Pour un onduleur, préférez un utilisateur
  SNMPv3 en lecture seule avec authentification et chiffrement, s'il le propose.
- Le formulaire d'une connexion n'affiche que les champs utiles : en SNMPv3, la
  communauté disparaît ; en v1/v2c, les réglages v3 aussi.


### Assistant : le module Énergie

L'assistant répond désormais sur les relevés et les factures du module
Énergie. Avant, « dernier relevé électrique » devenait une recherche de fiches.

- **Dernier relevé ou dernière facture** : « dernier relevé électrique »,
  « index du compteur d'eau du gymnase », « facture EDF de la mairie ».
- **Consommation, coût, émissions** sur une période : « conso d'électricité en
  septembre », « combien a coûté le gaz l'an dernier ? », « émissions de CO2 du
  chauffage en 2025 », « conso du 3e trimestre », « cet hiver ».
- **Comparaisons** : chaque total est comparé aux mêmes mois un an plus tôt,
  sur les mêmes compteurs et la même source (factures ou relevés). D'autres
  questions donnent l'évolution année par année : « évolution de la conso de
  gaz », « compare 2024 et 2025 », « combien par an ».
- **Classement et prix** : « quel bâtiment consomme le plus d'électricité ? »,
  « prix moyen du kWh ».
- **Suivi des relevés** : « compteurs sans relevé depuis 2 mois », « combien de
  compteurs d'eau ? ».
- **Suites de conversation** : « et pour le gaz ? », « et en 2025 ? », « et à la
  mairie ? ». Si le site n'a pas de compteur de cette énergie, l'assistant le dit.
- **Calcul** : une consommation se lit sur les factures d'un compteur quand il
  en a sur la période, sinon sur ses relevés. Les deux ne sont jamais additionnés.
  Quand la période demandée n'a pas encore de saisie (« le mois dernier »),
  l'assistant donne le dernier mois saisi et le précise.
- Le moteur reste déterministe : la même question donne la même réponse, sans
  modèle de langage. Les droits sont ceux de l'écran Énergie.

**Avec ou sans IA, c'est affiché.** Sous le titre de l'assistant, un badge
indique « Sans IA », « Sans IA · IA en secours » ou « Avec IA · modèle ». Une
ligne sous chaque réponse dit d'où elle vient : « Sans IA — calculé par
Larka », « Question reformulée par l'IA — réponse calculée par Larka » ou
« Rédigé par l'IA (modèle) — à vérifier ». Le message d'accueil et la mention
RGPD suivent le réglage : sans IA, rien n'est envoyé à un modèle. Cela répond à
l'obligation de transparence du règlement européen sur l'IA (art. 50).

Un nom qu'aucun compteur ne porte (« dernier relevé du powerelec 6 ») est
signalé comme tel, puis cherché parmi les points de la supervision. Avant,
l'assistant répondait sur un autre compteur. Une température, une pression ou
un débit (« dernière température relevée à la CTA ») sont confiés à la
supervision, et non plus au module Énergie.

Corrigé au passage pour toutes les questions : « du mois dernier » était lu
comme le mois en cours. « La mairie » était « corrigé » en « Marie », il
désigne maintenant l'hôtel de ville (de même « la piscine », « la
bibliothèque », « le CTM »). Enfin, « quel bâtiment consomme… » ne prend plus
« consomme » pour un nom de bâtiment.


### Assistant : beaucoup plus de questions comprises

Le moteur (sans IA) a été repris sur un jeu de près de 350 questions écrites
comme on les pose, fautes et familiarités comprises. Il en comprend désormais
l'immense majorité ; les autres sont des questions sans réponse dans les
données, et l'assistant le dit.

- **Périodes** : « du 1er au 15 octobre », « entre janvier et mars »,
  « depuis le début de l'année », « depuis septembre », « les 30 derniers
  jours », « au 3e trimestre », « au 2e semestre », « de la semaine », « du
  jour », « ce matin », « ouvertes depuis plus d'un mois ».
- **Statuts** : « ouvertes », « non terminées », « pas encore clôturées », « en
  suspens » désignent tout ce qui n'est pas clos. Avant, « ouvertes » était
  « corrigé » en « couvert ».
- **Montants** : « combien ont coûté les interventions au gymnase ? », « combien
  on a dépensé en maintenance cette année ? », « interventions de plus de
  1 000 € », « l'intervention la plus chère », « le contrat le moins cher »,
  « total des factures 2025 », « factures Calorie & Fils » (total, principaux
  fournisseurs, dernières factures — pour qui voit les factures).
- **Statistiques** : délai moyen de traitement des demandes ou de réalisation
  des interventions (moyenne, médiane, 9 sur 10), durée et coût moyens, taux de
  réalisation, de refus, d'interventions en retard, part des demandes urgentes,
  répartitions par statut, type, bâtiment, mois, catégorie ou prestataire.
- **Tri et sélection** : « dernière intervention » (une seule), « dernières
  interventions » (les dix plus récentes), « les 3 plus chères », « la demande la
  plus ancienne en attente ».
- **Pour soi** : « mes demandes », « mes interventions », « interventions non
  assignées » (sans prestataire ni agent), « planning de la semaine », « résumé
  de la situation », « où en est-on ? ».
- **Prochaine et dernière fois** : « prochaine maintenance de l'ascenseur »,
  « dernier contrôle des extincteurs ». S'il n'y a rien de prévu, l'assistant
  le dit et donne la dernière intervention.
- **Personnes et prestataires** : « qui s'occupe du chauffage ? » donne les
  contrats et les prestataires concernés ; « qui est le prestataire ? » ou « qui
  s'en occupe ? » après une fiche répond pour cette fiche ; « qui a saisi
  l'intervention … ? » ; « liste des techniciens » dit quels rôles existent si
  aucun technicien n'est déclaré. L'agent d'un prestataire reste masqué.
- **Numéros** : « intervention 45 » cherche le numéro, plus tout ce qui contient
  « 45 » ; un code complet (« INT-202612-0015 ») ouvre directement sa fiche.
- **Lieux** : « au gymnase », « à la crèche », « de la médiathèque » désignent le
  bâtiment dont le nom commence par ce mot. Rien à ce lieu ? L'assistant dit où
  il y en a ailleurs. Un bâtiment inconnu (« bâtiment A ») est signalé, avec la
  liste des bâtiments du site.
- **Contrats** : ceux dont la date de fin est passée mais qui sont encore
  actifs sont listés à part (« à renouveler ou à clore »), et « contrats
  échus » ne montre que ceux-là.
- **Conversation** : « et les plus chères ? » après un comptage montre la liste ;
  « et livrée ? » après « quand a-t-elle été installée ? » répond pour le même
  équipement ; « où est-elle ? » pour une intervention donne le lieu de ses
  équipements.
- **Politesse et aide** : « merci c'est parfait », « salut ça va ? », « tu peux
  m'aider ? », « donne-moi des exemples » ; « quel temps fait-il ? » est hors
  sujet. Familiarités : « c koi », « jveux », « en cour », « combein ».
- Une recherche qui s'arrête à 200 résultats dit « plus de 200 » au lieu
  d'annoncer 200.


### Lanceurs : mettre à jour sans réinstaller

- `./start.sh maj` lancé depuis le dossier d'une nouvelle version l'applique à
  l'installation (la production si elle existe), puis la redémarre. Le menu le
  propose en première ligne quand ce dossier contient une autre version.
- **Même numéro de version** (correctifs) : la mise à jour propose de
  réappliquer les fichiers au lieu de refuser. Archive non signée : la
  question est posée en interactif au lieu d'un refus.
- `restart` redémarre le serveur de développement s'il tourne, sinon la
  production ; lancé depuis le dossier d'une nouvelle version, il propose de
  l'appliquer d'abord.
- Commandes en français : `demarrer`, `arreter`, `redemarrer`, `etat`, `aide`.
- Windows : menu « 9 Mettre Larka à jour » et « r Redémarrer », commande
  `Larka.cmd redemarrer`.
- Dans le dépôt de développement, les épreuves rapides (moins de 15 s)
  s'exécutent avant une mise en production et affichent ce qui échoue.

---

## Sécurité

Trois passes complètes sur le serveur et l'app, entre le 1er et le 7 décembre :

- **Larka Connect et API** : politique réseau par organisation (liste
  blanche, DNS épinglé, redirections jamais suivies, métadonnées d'hébergeur
  toujours refusées) pour toutes les connexions sortantes.
- **Affichage** : audit de tous les écrans (contenus saisis échappés, couleurs
  contrôlées) ; politique de sécurité des contenus **sans script en ligne**,
  jeton de page pour les gestionnaires d'événements.
- **Multi-organisation** : réglages du serveur hors de portée des
  gestionnaires d'organisation ; Chorus Pro, Légifrance et API propres à
  chaque organisation ; jetons non partagés.
- **Production** : debug interdit, clé secrète jamais connue, mots de passe
  triviaux refusés, CORS explicite, droits des sauvegardes et des fichiers
  sensibles contrôlés (diagnostic dans Super Admin → API & intégrations).
- **App Android** : sauvegardes Android (Google Drive) et transfert de
  téléphone n'emportent plus les données ; serveur central en `http://` hors
  réseau local refusé ; ni création de compte ni changement d'identifiant
  depuis l'app.
- **Imports** : plans KMZ et Shapefile plafonnés ; lecteur Excel isolé dans un
  worker sans accès réseau.

## Corrections

- Plus d'« erreur serveur » sur une requête mal formée : 400 ou 404
  explicites.
- **Factures de la fiche d'intervention** : modifier une facture ne vide plus
  ses champs absents du formulaire ; la ventilation et le libellé d'une
  liaison sont conservés ; une liaison ne se modifie plus depuis une autre
  intervention.
- **Demandes** : modifier une demande ne remet plus son urgence ni son délai
  à zéro.
- **MariaDB et PostgreSQL** : l'identifiant d'une ligne insérée est conservé
  (synchronisation de l'app).
- **Assistant** :
  - « du mois dernier » était lu comme le mois en cours ;
  - « la mairie » était corrigé en « Marie » ;
  - la date de livraison d'un équipement était masquée comme un numéro de
    téléphone (« Da**teL**ivraison » contient « tel »).
- **Redémarrage** : le rechargement du JS et du CSS se faisait dans le dossier
  d'où on lançait la commande, pas dans la production. Les navigateurs
  gardaient l'ancien code jusqu'à 7 jours.

---

## Limites connues

- **Chorus Pro** reste en préversion (voir les notes de la 3.0.2).
- **MySQL 5.7 et 8** n'ont pas été testés pour cette version. MariaDB,
  PostgreSQL et SQLite l'ont été.
- **App Android et `http://` sur le réseau local** : admis, mais le jeton et
  les données passent alors en clair. Servez Larka en `https://` avec un
  certificat reconnu par les téléphones.
- **SheetJS 0.18.5** (lecteur des imports Excel) a des avis de sécurité
  connus ; il tourne isolé, sans accès réseau. À remplacer par la version
  corrigée (voir `THIRD-PARTY-NOTICES.md`).
- La politique de sécurité des contenus admet encore les styles en ligne
  (`style-src 'unsafe-inline'`) : un style injecté ne s'exécute pas, mais
  peut altérer l'affichage.

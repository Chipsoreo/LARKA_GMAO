# Sécurité des API de l'organisation

Concerne les API ajoutées dans **Configuration → API**, leurs pages, et les pages « api » des modules déclaratifs. Toutes les règles sont appliquées par le serveur, à l'enregistrement **et** à chaque appel. Code : `api/ApiSecurite.php`.

## Les règles

| Règle | Ce que fait Larka |
|---|---|
| HTTPS seulement | Toute adresse `http://` est refusée (API, démo, jeton OAuth). Certificat et nom toujours vérifiés, TLS 1.2 au moins. L'ancien réglage « Vérifier le certificat » n'existe plus. |
| Liste blanche | Seuls sont joints les domaines du **catalogue vérifié**, et ceux que le Super Admin a listés (Super Admin → API & intégrations → **Domaines autorisés**). Un domaine retiré bloque aussitôt les API qui l'utilisent. Refusés dans la liste : un joker sur un domaine où n'importe qui obtient un sous-domaine (`*.herokuapp.com`, `*.github.io`, `*.ngrok-free.app`, `*.co.uk`… : listez l'adresse exacte du service) et tout service fait pour recevoir et montrer les requêtes d'autrui (`webhook.site`, `pipedream.net`, tunnels…). Une telle entrée enregistrée avant ces règles est ignorée. |
| Risques expliqués | Chaque API affiche ses risques (élevé, moyen, à savoir). Dès qu'un risque est moyen ou élevé, il faut cocher « J'ai pris connaissance de ces risques ». L'acceptation est enregistrée au nom de la personne et liée à la configuration : changer d'adresse ou d'authentification la redemande. Sans elle, l'API est bloquée. Le Super Admin coche aussi une case pour chaque domaine ajouté. |
| JSON strict | Une réponse n'est transmise à la page que si elle est annoncée JSON (`Content-Type`) et en est réellement : objet ou tableau, UTF-8 valide, profondeur ≤ 64, 1 Mo au plus. Le reste (HTML, texte, JSON annoncé comme texte) est ignoré, avec un message. Les descriptions de pages et de modules sont validées clé par clé : une clé inconnue est une erreur. |
| Aucune exécution | Pages et modules sont des descriptions JSON, sans code. Les réponses sont des données, affichées en texte (échappées, jamais interprétées comme du HTML ou du script). |
| Clé jamais exposée | Chiffrée au repos, jamais renvoyée au navigateur. Posée par Larka vers l'API elle-même seulement. **Masquée** (`[clé masquée]`) si un service la recopie : réponse, nom de champ, message d'erreur, adresse de redirection — telle quelle, encodée dans une adresse (majuscules ou minuscules), en JSON, en HTML ou en base64 (classique ou d'URL). Une page ne peut pas contenir de clé en clair : paramètre ou en-tête de nom sensible (`appid`, `api_key`, `token`, `X-API-Key`…) avec une valeur écrite en dur, clé d'une API de l'organisation recopiée, ou clé dans le chemin d'essai. |
| Anti-SSRF | En plus de la liste blanche : politique réseau de l'organisation (adresses internes, métadonnées d'hébergeur), DNS épinglé, redirections jamais suivies, adresse finale revérifiée (même hôte, même port, HTTPS), chemins sans `..`, `%2e`, `%2f`, `\`, `@`. |
| Clé liée à sa destination | Une clé enregistrée ne part que vers les serveurs où elle partait déjà (origines de l'adresse, de l'adresse de démo et de l'adresse du jeton OAuth) et de la même façon (authentification, nom de la clé). Changer l'un d'eux en laissant le champ « Clé » vide est refusé : il faut la ressaisir. Sans cette règle, un compte de l'onglet API pouvait, sans connaître la clé, la faire envoyer à un serveur qu'il observe. Changer seulement le chemin (même serveur) reste libre. |
| Modules autorisés un par un | Un module déclaratif n'appelle une API de l'organisation (avec sa clé) que si un compte de l'onglet API l'y a autorisé : Configuration → API → sous l'API, « Autoriser… ». Installer le module ne suffit pas (un gestionnaire sans l'onglet API pourrait sinon s'en servir, et l'ouvrir à tous les rôles des pages du module). L'autorisation est liée à ce que fait le module : alias, requêtes (méthode, chemin, paramètres, en-têtes, corps), variables et rôles de ses pages. Une mise à jour qui en change un la redemande (« a changé depuis son autorisation »). |
| Charge bornée | 2 pages d'API en cours à la fois par compte, 6 pour l'organisation (429 au-delà) ; 40 s au plus par page (les requêtes suivantes ne partent pas) ; 60 exécutions par 5 minutes et par compte. |
| Adresse d'échec sans clé | L'adresse montrée après un échec est construite sans le paramètre de la clé (pas seulement masquée) : une clé courte, sous le seuil de masquage, n'y apparaît pas. |

## Risques signalés

| Code | Niveau | Quand |
|---|---|---|
| `hors_catalogue` | élevé | Domaine de la liste blanche, non vérifié par Larka |
| `adresse_ip` | élevé | Adresse IP au lieu d'un nom de domaine |
| `port` | moyen | Port autre que 443 |
| `demo_autre_hote` | moyen | Adresse de démo sur un autre domaine que l'API |
| `jeton_autre_hote` | moyen | Jeton OAuth délivré par un autre domaine, hors catalogue |
| `cle_adresse` | moyen, ou « à savoir » si le fournisseur du catalogue l'impose | Clé dans l'adresse (paramètre) |
| `mot_de_passe` | moyen | Authentification Basic |
| `saisies` | à savoir | Les saisies des utilisateurs partent vers le service |

## Catalogue vérifié

Livré avec Larka (`api/catalogue-api.json`, format `larka-catalogue/1`) : OpenWeatherMap, Open-Meteo (prévisions, recherche de lieux, qualité de l'air), Géoplateforme (adresses, ex-API Adresse), API Géo, Jours fériés, Recherche d'entreprises, Hub'Eau, éCO2mix (RTE), Prix des carburants.

Chaque entrée fixe l'adresse, la façon de s'identifier, un chemin d'essai et une **page modèle** : variables, indicateurs, graphiques et tableaux prêts à l'emploi, installés avec l'API (Configuration → API → « Ajouter depuis le catalogue »). La page n'est installée que si l'adresse saisie est bien celle de l'entrée.

## Cartes dans les pages d'API

Le bloc `carte` place les éléments d'une liste (latitude, longitude, libellé) sur un fond de carte ; un clic peut donner une valeur à une variable (`action`), par exemple l'arrêt dont on veut les prochains départs. Le fond de carte est le Plan IGN : **les tuiles sont téléchargées par le serveur Larka** (politique réseau appliquée), gardées 30 jours dans `data/cache/tuiles` (40 000 tuiles au plus : au-delà, les plus anciennes sont purgées, sinon la tuile est servie sans être gardée), et servies au navigateur par Larka — le navigateur ne joint aucun serveur extérieur, la politique de sécurité du contenu reste `'self'`. Seules des images PNG ou JPEG sont relayées. Un autre fond (HTTPS) se règle dans `config.json` : `"carte_tuiles": "https://…/{z}/{x}/{y}.png"`. Les infobulles sont construites en texte, jamais en HTML.

Une variable `masquee` n'a pas de champ (elle est choisie sur la carte) ; avec `defaut_depuis` (« requete.chemin »), elle prend, si elle est vide, une valeur de la réponse d'une requête précédente (ex. le premier arrêt trouvé), contrôlée comme une saisie. Colonnes : formats `heure` et `delai` (« 3 min »), et `couleur` (pastille aux couleurs d'une ligne, `RRGGBB` seulement).

## Demander l'autorisation d'un domaine

Une API hors catalogue dont le domaine n'est pas autorisé ne peut pas être enregistrée, et le formulaire n'affiche pas de case pour accepter les risques : seul le Super Admin ouvre un nouveau domaine. À la place, le gestionnaire voit « Demander l'autorisation » (motif facultatif). La demande apparaît au Super Admin (Domaines autorisés → Demandes des organisations) : « Ajouter à la liste » place le domaine dans la liste, à enregistrer en cochant les risques ; « Refuser » la retire. Une fois le domaine autorisé, le formulaire du gestionnaire affiche la case pour accepter les risques de son API.

## Sources d'API (listes à parcourir)

Trois notions à ne pas confondre :

| | Rôle | Qui le règle |
|---|---|---|
| **Sources d'API** | Sites où l'on **parcourt** des listes d'API (catégories, pages) pour en trouver une | Super Admin → API & intégrations → Sources d'API |
| **Catalogue vérifié** | API prêtes à l'emploi (adresse, clé, page modèle), **autorisées d'office** | Livré avec Larka, enrichi par ses mises à jour |
| **Domaines autorisés** | Les autres serveurs que Larka a le droit d'**appeler** | Super Admin → API & intégrations → Domaines autorisés |

Sources fournies avec Larka : data.gouv.fr (API publiques), APIs.guru (OpenAPI) et public-apis (API gratuites, **désactivée par défaut**). « Fournie avec Larka » veut dire que Larka sait lire la liste, **pas que les API qu'elle contient sont vérifiées** : aucune liste ne l'est, seul le catalogue vérifié l'est. Le Super Admin les active ou les désactive, et **ajoute un site en collant son adresse** : « Analyser » montre le format reconnu, le nombre d'API et des exemples, puis « Ajouter cette source ». Un site qui affiche la liste d'une source intégrée (free-apis.github.io → public-apis) est reconnu : « Analyser » propose d'activer la source intégrée.

Formats reconnus :

| Format | Exemple |
|---|---|
| Catalogue d'API standard (RFC 9727) | `https://site/.well-known/api-catalog` |
| Portail udata | `https://www.data.gouv.fr/api/1/dataservices/` (paginé par le site) |
| Liste APIs.guru | `https://api.apis.guru/v2/list.json` |
| Description OpenAPI | `https://site/openapi.json` (une API) |
| Catalogue au format Larka | `larka-catalogue/1` (ici : simple liste de suggestions) |
| Liste JSON d'API | tableau d'objets avec un nom et une adresse (`name`/`title`/`API`, `url`/`base_url`/`Link`…), et si possible description, catégorie, accès |
| Liste Markdown | README d'un dépôt (`https://github.com/propriétaire/dépôt` suffit) : tableaux `| [Nom](lien) | Description | Auth |` et listes `- [Nom](lien) - description`, classés par titre de section |
| Portail Opendatasoft | `https://data.ratp.fr/api-console/explore/v2.1/` (ou toute page du portail) : chaque jeu de données devient une API (`…/api/explore/v2.1`). « Préparer » lit la liste de ses champs et prépare une page : nombre de lignes, tri sur un champ numérique ou une date, chiffres clés, graphique (mesure par nom, ou courbe dans le temps), tableau ; installée à l'enregistrement de l'API. 1 000 jeux de données au plus |
| Portail Gravitee | portail développeur en JavaScript (ex. `https://portail-api.insee.fr/catalog/all`) : liste lue par l'API du portail (`…/portal/environments/DEFAULT/apis`, adresse trouvée dans `assets/config.json`) ; 100 premières API |
| Page web | fiches d'API qui se répètent dans le HTML (ex. `https://piste.gouv.fr/api-catalog-sandbox`) : nom, description, lien de documentation, adresse écrite dans la fiche (`url_prod:api.exemple.fr`, `https://api…`), étiquettes, « Demander l'accès » |

Le HTML et le JavaScript d'un site sont **lus comme du texte** (analyseur sans réseau ni exécution), jamais exécutés ni affichés : seuls des noms, descriptions et adresses nettoyés en sortent. Pour une page sans fiches (application JavaScript), Larka cherche dans le texte de ses scripts et des morceaux qu'elle précharge (12 au plus) l'adresse d'où elle charge sa liste et la lit directement (pour la racine d'un service, `https://api.site.fr/`, il essaie les chemins usuels : `/api/all`, `/apis`…) ; quelques sites connus sont lus directement à l'adresse de leur liste (apivault.dev → `https://api.apivault.dev/api/all`) ; puis il essaie `/.well-known/api-catalog`, `/openapi.json`, `/swagger.json` et `/api/1/dataservices/` du même site. Sans liste lisible, le site est refusé avec la liste des essais (dont une liste d'origine qui ne répond plus). Les adresses construites par un script (`https://api.${…}/…`) ne sont pas lisibles sans l'exécuter : elles sont ignorées. Les codes d'échec courants sont expliqués (521 : site hors ligne derrière Cloudflare ; 403 avec page de contrôle : protection anti-robot). Les redirections sont suivies (3 au plus, HTTPS seulement, chacune revérifiée par la politique réseau). Une liste servie en `text/plain` (dépôt GitHub) est acceptée si c'est du JSON valide. Les listes sont gardées 24 h (bouton « Relire » pour forcer).

Dans « Ajouter une API », la liste déroulante propose le catalogue vérifié et les sources actives. Chaque source s'affiche en cartes, 24 par page, avec un choix de catégorie et un filtre facultatif. « Préparer » remplit le formulaire (adresse et clé lues dans la description OpenAPI quand la source en donne une).

Une source sert à **trouver**, jamais à faire confiance : lire un site ne l'autorise pas à être appelé, et une API trouvée suit toutes les règles (HTTPS, catalogue ou domaine autorisé, risques à accepter). Les textes venus d'une source sont nettoyés (balises retirées) et affichés comme du texte.

Dans la liste public-apis, le champ `Link` mène au site de l'API : il est pris comme documentation, l'adresse de l'API reste à compléter dans le formulaire. De même pour une page web ou une liste Markdown, qui donnent surtout des liens de documentation.

Un site sans liste publique (RapidAPI : liste réservée à son offre Entreprise) ne peut pas être ajouté comme source ; ses API s'ajoutent à la main.

## Mise à jour d'une installation existante

- Les API en `http://` sont bloquées : passez-les en `https://`.
- Les API hors catalogue sont bloquées tant que leur domaine n'est pas dans la liste blanche du Super Admin et que leurs risques n'ont pas été acceptés (modifier l'API, cocher la case, enregistrer).
- Un chemin d'essai contenant une clé (`?appid=…`) bloque l'essai : retirez la clé du chemin, elle va dans le champ « Clé ».
- Une page qui recevait du texte ou du HTML ne le reçoit plus (JSON strict).

# Graphiques et statistiques

Deux moteurs savent afficher des graphiques, avec le même rendu (thème clair et sombre, infobulle au survol, « Voir les données » sous chaque graphique) :

| Moteur | Où | Qui calcule |
|---|---|---|
| Modules déclaratifs (`declaratif/1`) | `vue.statistiques` d'une liste, ou une page `"type": "statistiques"` | la base de données (agrégats SQL), filtres de la page et périmètre de l'utilisateur appliqués |
| Pages d'API (`api-page/1`) | blocs `"graphique"` et `"statistiques"` | le navigateur, sur la réponse de la requête |

Formes : `barres`, `barres_horizontales`, `courbe`, `aire`, `secteurs`, `anneau`.
Formats de valeur : `nombre`, `entier`, `monnaie`, `pourcentage`, `duree` (+ `unite`, `decimales` 0–4).
Couleur : un nom de la palette (`bleu`, `orange`, `vert`, `rouge`…) ou `#rrggbb`. Sans couleur, les séries prennent la palette dans l'ordre ; un champ `choix` avec `couleurs` garde ses couleurs.

## 1. Modules déclaratifs

### Indicateurs au-dessus d'une liste

```json
{ "cle": "travaux", "titre": "Travaux", "vue": { "type": "liste", "source": "travaux",
  "colonnes": ["titre", "jour", "type", "cout"], "filtres": ["type"],
  "statistiques": { "indicateurs": [
    { "libelle": "Travaux", "agregat": "nombre" },
    { "libelle": "Coût total", "agregat": "somme", "champ": "cout", "format": "monnaie" },
    { "libelle": "Urgents", "agregat": "nombre", "filtre": { "urgent": true }, "couleur": "rouge" }
  ] } } }
```

Les indicateurs suivent les filtres choisis dans la page.

### Page de synthèse

```json
{ "cle": "synthese", "titre": "Synthèse", "vue": { "type": "statistiques", "source": "travaux",
  "statistiques": {
    "graphiques": [
      { "titre": "Coût par mois", "forme": "barres", "par": "jour", "periode": "mois",
        "series": "type", "valeur": { "agregat": "somme", "champ": "cout" } },
      { "titre": "Par type", "forme": "anneau", "par": "type" },
      { "titre": "Coût moyen par trimestre", "forme": "courbe", "par": "jour", "periode": "trimestre",
        "valeur": { "agregat": "moyenne", "champ": "cout" } }
    ],
    "tableaux": [
      { "titre": "Par type", "par": "type", "colonnes": [
        { "libelle": "Nombre", "agregat": "nombre" },
        { "libelle": "Coût max", "agregat": "max", "champ": "cout" } ] }
    ] } } }
```

| Clé | Valeurs | Limites |
|---|---|---|
| `indicateurs[]` | `libelle`, `agregat`, `champ`, `filtre`, `format`, `unite`, `decimales`, `couleur` | 12 |
| `graphiques[]` | `titre`, `forme`, `par`, `periode`, `series`, `valeur`, `filtre`, `limite`, `tri`, `cumul`, `format`, `couleur` | 8 |
| `tableaux[]` | `titre`, `par`, `periode`, `colonnes[]` (comme un indicateur), `filtre`, `limite` | 4 tableaux, 6 colonnes |

- `agregat` : `nombre`, `somme`, `moyenne`, `min`, `max`, `distincts`. Somme et moyenne : champs numériques seulement.
- `par` : texte, choix, booléen, lien, date, horodatage, entier, note, heure. Les champs de suivi (`cree_le`, `modifie_le`…) sont permis.
- `periode` (champ date) : `jour`, `semaine`, `mois` (par défaut), `trimestre`, `annee`. Les périodes vides sont affichées à zéro.
- `series` : un second champ pour découper (barres empilées, plusieurs courbes). Pas sur secteurs/anneau.
- `filtre` : jusqu'à 5 égalités, `{ "champ": valeur }`.
- `tri` : `valeur`, `libelle`, `chronologique` ; `limite` : au-delà, le reste est regroupé dans « Autres ».
- `cumul: true` : total courant (utile en courbe).
- Refusés : champs `formule` ou `mesure` (calculés hors base), champs secrets, `distincts` par semaine ou trimestre.

Le calcul passe par l'action sécurisée `AGREGER` : seuls des totaux sortent de la base, jamais les lignes, et au plus 5 000 groupes.

## 2. Pages d'API

Deux façons de lire la réponse.

**Liste d'éléments** (ex. OpenWeatherMap `forecast`) : `liste` désigne le tableau, `x` et `series` sont relatifs à chaque élément.

```json
{ "type": "graphique", "requete": "meteo", "titre": "Prévisions", "forme": "courbe",
  "liste": "list", "x": "dt_txt", "format_x": "date_heure",
  "series": [ { "chemin": "main.temp", "libelle": "Température" },
              { "chemin": "main.feels_like", "libelle": "Ressenti" } ],
  "unite": "°C" }
```

**Tableaux parallèles** (ex. Open-Meteo) : pas de `liste`, `x` et `series` désignent des tableaux.

```json
{ "type": "graphique", "requete": "meteo", "titre": "Pluie", "forme": "barres",
  "x": "hourly.time", "format_x": "heure",
  "series": [ { "chemin": "hourly.precipitation", "libelle": "Pluie" } ], "unite": "mm" }
```

**Indicateurs** calculés sur une liste :

```json
{ "type": "statistiques", "requete": "meteo", "liste": "list", "indicateurs": [
  { "libelle": "Maxi", "agregat": "max", "chemin": "main.temp", "unite": "°C" },
  { "libelle": "Moyenne", "agregat": "moyenne", "chemin": "main.temp", "unite": "°C", "decimales": 1 } ] }
```

- `format_x` : `texte`, `date`, `heure`, `jour`, `date_heure`.
- `agregat` : `nombre`, `somme`, `moyenne`, `min`, `max`, `premier`, `dernier`.
- 8 séries au plus ; `max` : nombre de points montrés (200 par défaut, 1 000 au plus).

## 3. Mêler une API et des mesures Larka Connect

Dans un bloc `graphique` d'une page d'API, une série peut venir d'un point Larka Connect au lieu de la réponse : `{ "connect": 12, "libelle": "Intérieur" }` (n° du point : liste dans l'aide-mémoire de l'éditeur de page). Les mesures sont lues avec les droits de la personne (lecture Larka Connect, serveur de supervision séparé compris) et posées sur l'axe des dates de l'API : moyenne des mesures autour de chaque date, sinon la plus proche. Les dates à venir (prévisions) restent vides.

Température extérieure (Open-Meteo, 1 jour passé + 1 jour de prévision) et intérieure (point de la CTA) :

```json
{ "requetes": [ { "cle": "meteo", "methode": "GET", "chemin": "/v1/forecast",
    "parametres": { "latitude": "43.6", "longitude": "1.44", "hourly": "temperature_2m",
                    "past_days": "1", "forecast_days": "1", "timezone": "Europe/Paris" } } ],
  "blocs": [ { "type": "graphique", "requete": "meteo", "titre": "Extérieur / intérieur", "forme": "courbe",
               "x": "hourly.time", "format_x": "date_heure", "unite": "°C",
               "series": [ { "chemin": "hourly.temperature_2m", "libelle": "Extérieur" },
                           { "connect": 12, "libelle": "Intérieur (CTA)" } ] } ] }
```

- `fuseau_x` : `local` (défaut) ou `utc`, pour des dates sans fuseau. OpenWeatherMap (`dt_txt`) donne de l'UTC ; Open-Meteo donne l'heure locale si `timezone` est passé. Les dates avec fuseau (`…Z`, `+01:00`) et les horodatages Unix (`dt`) sont compris tels quels.
- Sans `requete`, avec seulement des séries `connect` : axe de temps régulier sur les `historique` dernières heures (24 par défaut, 744 au plus).
- Indicateurs : `{ "connect": 12, "agregat": "dernier" }` (valeur actuelle), `min`, `max`, `moyenne`… sur les `historique` dernières heures.
- Pas de séries `connect` en secteurs ou anneau.

**API qui ne donne que la valeur du moment** (station météo, compteur, n'importe quel service JSON) : déclarez-la dans Larka Connect comme une connexion REST, avec un point par valeur (`chemin` dans la réponse). Larka la relève à intervalle régulier et garde l'historique ; le graphique compare alors deux points Larka Connect, sur la durée choisie.

## 4. Une page, plusieurs API, requêtes enchaînées

- `"api": "Open-Meteo"` dans une requête : elle part vers une autre API de l'organisation (Configuration → API), avec l'adresse et l'authentification de celle-ci. On la cite par son nom ou son id ; Larka garde l'id à l'enregistrement. La clé de l'API de la page n'est jamais envoyée à l'autre.
- `{{requete.chemin}}` reprend une valeur de la réponse d'une requête déclarée avant : `"latitude": "{{actuel.coord.lat}}"`. Si la valeur manque (ville introuvable), la requête n'est pas appelée et la page le dit.
- `"exemple"` sur une variable : texte grisé du champ de saisie.

Exemple complet : `Documentations/exemples/page-meteo.json` — recherche de ville sur OpenWeatherMap (conditions actuelles, 5 jours), puis Open-Meteo aux coordonnées trouvées (veille et 3 à 14 jours). À coller dans la page de l'API OpenWeatherMap ; l'API Open-Meteo doit s'appeler « Open-Meteo » (sinon, changer `"api"`).

## 5. Fusionner plusieurs réponses dans un graphique

Une série peut porter sa propre source : `requete`, `liste` (vide pour des tableaux parallèles), `x` et éventuellement `fuseau_x`. Le bloc n'a alors plus besoin de `requete` : l'axe est celui de la première série qui en porte une ; les autres y sont posées par la date (moyenne autour de chaque date, sinon la plus proche), ou par l'étiquette si l'axe n'est pas fait de dates.

- `{ "ecart": [0, 1], "libelle": "Écart" }` : série n° 0 moins série n° 1, là où les deux ont une valeur.
- `"masquer": true` sur une série : elle sert au calcul d'un écart sans être tracée.
- Indicateurs : `requete` et `liste` propres aussi ; `chemin` vide quand la liste est un tableau de nombres (`"liste": "hourly.temperature_2m", "chemin": ""`).

```json
{ "type": "graphique", "titre": "Température : OpenWeatherMap et Open-Meteo", "forme": "courbe", "format_x": "date_heure", "unite": "°C",
  "series": [
    { "requete": "prevision", "liste": "list", "x": "dt", "chemin": "main.temp", "libelle": "OpenWeatherMap" },
    { "requete": "om", "liste": "", "x": "hourly.time", "chemin": "hourly.temperature_2m", "libelle": "Open-Meteo" } ] }
```

## 6. Modules déclaratifs qui utilisent les API de l'organisation

Un module `declaratif/1` peut présenter les API enregistrées dans Configuration → API. Il les déclare par leur **nom** ; l'adresse et la clé restent dans la configuration de chaque organisation, le module ne les voit jamais.

```json
{ "identifiant": "larka.meteo", "format": "declaratif/1", "api_min": "1.5",
  "apis": { "owm": { "nom": "meteo open weather", "libelle": "OpenWeatherMap" },
            "om":  { "nom": "Open-Meteo" } },
  "pages": [ { "cle": "meteo", "titre": "Météo", "roles": ["Admin", "Gestionnaire", "Visionneur"],
    "vue": { "type": "api", "description": "…", "variables": [ … ],
             "requetes": [ { "cle": "actuel", "api": "owm", "chemin": "/weather", "parametres": { "q": "{{ville}}" } }, … ],
             "blocs": [ … ] } } ] }
```

- `vue.type: "api"` : mêmes `variables`, `requetes` et `blocs` qu'une page d'API ; chaque requête nomme un alias de `apis`.
- Un module peut n'avoir que des pages `api` (pas de `donnees`).
- Capacité déduite : **api.organisation** (risque élevé), affichée à l'installation avec le nom de chaque API appelée.
- Les requêtes n'envoient que la saisie de l'utilisateur et des valeurs des réponses précédentes : aucune donnée de Larka ne sort par ce chemin. Les réponses sont affichées, rien n'est enregistré.
- API absente de l'organisation (autre nom) : la page le dit, sous quel nom elle la cherche.

Module complet : `extensions/modules/larka.meteo` (paquet `larka.meteo-1.0.0.larka`) — comparaison OpenWeatherMap / Open-Meteo sur les mêmes graphiques, écart entre les deux, prévisions longues.

## 7. Options de page et séries calculées

**Options (variables « choix »).** Une valeur peut être un simple libellé, ou :
- `{ "libelle": "Météo-France (AROME / ARPEGE)", "valeur": "meteofrance_seamless" }` — l'utilisateur voit le libellé, la requête reçoit la valeur (`{{modele}}`) ;
- `{ "libelle": "°F", "valeurs": { "owm": "imperial", "om": "fahrenheit" } }` — une valeur par usage, reprise par `{{unites.owm}}`, `{{unites.om}}`.

Seuls les libellés déclarés sont acceptés ; ce qui part vers l'API est toujours la valeur déclarée, jamais la saisie. Les choix sont gardés d'une visite à l'autre dans le navigateur.

**Afficher selon une option.** `"si": { "variable": "affichage", "valeurs": ["Moyenne seule"] }` sur un bloc ou une série : montré seulement pour ces choix (rien de plus n'est demandé à l'API). Une série garde sa couleur quand les autres sont masquées.

**Séries calculées.** `{ "calcul": "moyenne", "de": [0, 1], "libelle": "Moyenne des deux" }` — `moyenne`, `somme`, `min`, `max` (2 à 8 séries) ou `ecart` (deux séries ; `{ "ecart": [0, 1] }` en raccourci). Calculées là où toutes les séries citées ont une valeur.

## 8. Cartes et choix sur la carte

Bloc `carte` : chaque élément d'une liste devient un point (`lat`, `lon`, `libelle`, `info` facultatif). Avec `action`, un clic donne à une variable la valeur lue dans l'élément, et la page se recalcule.

```json
{ "variables": [
    { "cle": "lieu",  "libelle": "Station ou arrêt", "type": "texte", "defaut": "Châtelet" },
    { "cle": "arret", "libelle": "Arrêt choisi", "type": "texte", "masquee": true, "defaut_depuis": "arrets.places.0.id" } ],
  "requetes": [
    { "cle": "arrets",  "chemin": "/v2/navitia/places", "parametres": { "q": "{{lieu}}", "type[]": "stop_area" } },
    { "cle": "departs", "chemin": "/v2/navitia/stop_areas/{{arret}}/departures" } ],
  "blocs": [
    { "type": "carte", "requete": "arrets", "liste": "places", "lat": "stop_area.coord.lat", "lon": "stop_area.coord.lon",
      "libelle": "name", "action": { "variable": "arret", "chemin": "id" }, "hauteur": 380, "zoom": 15 },
    { "type": "tableau", "requete": "departs", "liste": "departures", "colonnes": [
      { "chemin": "display_informations.code", "libelle": "Ligne", "couleur": "display_informations.color" },
      { "chemin": "stop_date_time.departure_date_time", "libelle": "Départ", "format": "delai" } ] } ] }
```

- `masquee` : pas de champ, la valeur vient de la carte.
- `defaut_depuis` : si la variable est vide, elle prend la valeur lue dans une réponse précédente (ici le premier arrêt trouvé). Changer un champ visible (nouvelle recherche) la remet à vide.
- Formats de colonne `heure` (14:53) et `delai` (« 3 min », « À quai / imminent ») : dates ISO ou « AAAAMMJJTHHMMSS ».
- `couleur` : pastille colorée (code couleur `RRGGBB` lu dans la même ligne).
- Fond de carte : Plan IGN, servi par le serveur Larka (voir SECURITE-API.md).

Exemple complet : entrée « Île-de-France Mobilités — prochains passages (PRIM) » du catalogue vérifié.

### Tracés, requêtes conditionnelles, regroupements (API d'extension 1.6)

- **Tracé** sur une carte : `"trace": "geojson"` (coordonnées GeoJSON `[lon, lat]` de chaque élément, ou un objet `{coordinates}`), `"couleur": "display_informations.color"` ; `lat`/`lon` deviennent facultatifs. Ex. les sections d'un trajet, chacune à la couleur de sa ligne.
- **Requête conditionnelle** : `"si": {"variable": "via", "rempli": true}` (ou `"valeurs": [...]` pour un choix). Non remplie, la requête n'est pas faite et les blocs qui la lisent sont masqués. Le même `si` (avec `rempli`) vaut pour les blocs.
- **Regroupement** dans un graphique : `"regrouper": true` — une barre (ou une part) par valeur de `x` ; série sans chemin = nombre d'éléments, avec chemin = somme. Ex. perturbations par gravité, entrants par réseau.
- Format `duree` (secondes → « 26 min », « 1 h 05 ») pour les colonnes et les valeurs.
- 8 requêtes par page au plus.

Exemple complet : extension `extensions/modules/larka.transports-idf` (itinéraire avec étape, prochains passages, autour d'une adresse, info trafic, statistiques).

### Placer des points sur la carte, options d'itinéraire

- `"pointer": [{"libelle": "Départ", "variable": "depart_id", "texte": "depart"}, …]` (4 au plus) : boutons au-dessus de la carte ; un clic place le point choisi — la variable reçoit `lon;lat` (format Navitia), le champ `texte` un libellé lisible — et la page se recalcule. Les points placés sont repérés sur la carte. Sans données, la carte s'ouvre sur `centre` (`[lat, lon]`, Paris par défaut).
- `si` peut réunir plusieurs conditions (toutes requises) : `"si": [{"variable": "via", "rempli": true}, {"variable": "via_id", "rempli": false}]`.
- Un paramètre est omis quand une variable qu'il cite est vide : `"datetime": "{{jour}}T{{heure}}"` n'est envoyé que si le jour et l'heure sont remplis.
- Une variable masquée reprise d'une réponse (`defaut_depuis`) n'est remise à zéro que si un champ cité par cette requête change (changer l'arrivée garde le départ placé sur la carte).
- Une requête qui n'est pas faite parce qu'une précédente a échoué le dit, avec l'erreur de celle-ci.
- 16 variables par page au plus.

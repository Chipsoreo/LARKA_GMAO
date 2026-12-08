# Moteur des modules (extensions) — état de la conversion

Source PHP : `api/extensions/` et `api/routes/extensions.php`. Tout est converti, sauf ce qui est
listé en fin de page.

| PHP | JS |
|---|---|
| securite/PolitiqueDonnees.php | politique.js |
| securite/Requete.php, Securite.php | securite.js (sans journal de sécurité ni surveillance comportementale) |
| declaratif/Moteur.php | moteur.js, moteur-saisie.js, moteur-reglages.js |
| declaratif/Expression.php | expression.js (évaluation), validation/expression-compilation.js |
| declaratif/Condition.php | validation/condition.js |
| declaratif/Schema.php | validation/schema.js, schema-base.js, schema-jeu.js, schema-page.js, schema-layout.js |
| References.php | validation/references.js |
| Manifeste.php, Capacites.php, Ancrages.php, Elements.php | validation/manifeste.js, schema-base.js |
| Paquet.php | validation/paquet.js (+ ../outils/zip.js) |
| Config.php | config.js |
| Registre.php | registre.js |
| routes/extensions.php | ../routes/extensions.js |
| declaratif/Moteur.php (API 1.5–1.6 : statistiques, import, pages « api », mesures) | moteur-stats.js |
| securite/Requete.php (action AGREGER) | securite.js |

**API des modules 1.6** (Larka 4.0.0) : champs « mesure » (validés comme sur le serveur ; à l'affichage,
l'app ne lit pas Larka Connect pour les modules : la case dit « indisponible », comme le serveur quand
Connect est fermé), vues « statistiques » (indicateurs, graphiques par période, séries, cumul, tableaux —
calculés par la base, identiques au PHP), import d'un tableur (`dp_importer`), réception des alarmes
(validée ; l'inscription des alarmes par la collecte n'est pas reprise), icônes des ancrages, périmètre
de lecture des demandeurs. Pages « api » (API de l'organisation) : gardées telles que déclarées (le
serveur les normalise et les exécute) ; un module qui en déclare est **refusé à l'installation** dans l'app.

Comme sur le serveur, un module installé est un dossier de fichiers (`data/extensions/code/<id>/`),
revalidé au démarrage. Un paquet tiers et un paquet livré avec Larka suivent le même chemin ; une
sauvegarde passe telle quelle de l'app au serveur et inversement, modules tiers compris.

## Vérifications

- `node essais/valider-modules.mjs` : pour les 7 paquets livrés, la validation JavaScript redonne
  exactement le manifeste, l'empreinte, les capacités, le risque et le rapport d'examen calculés par
  le PHP (`essais/reference-modules.json`, écrit par `php outils/extraire-modules.php`).
- Banc (`essais/lancer.sh`) : `scenario-extensions` (modules livrés), `scenario-stats` (statistiques et
  import sur un paquet tiers, `acme.stats`), `scenario-paquets-refus*`
  (26 paquets invalides, messages d'erreur identiques au PHP), `scenario-paquets` (deux paquets
  tiers, dont un découpé en parties avec mise en page : examen, installation, saisie, listes,
  ancrages, suggestions, export, désinstallation). Paquets d'essai : `essais/paquets/fabriquer.py`.

## Constantes

Toutes les constantes des classes PHP (types de champ, catalogue des capacités, emplacements…) sont
relues depuis `livres.json`, que génère `outils/extraire-modules.php` : rien n'est recopié à la main.
Le relancer après toute modification de `api/extensions/` ou de `extensions/modules/`.

## Non repris

Construction d'un paquet depuis l'app (`ext_construire_paquet`), journal de sécurité des modules,
fichiers joints à un module (`ext_fichier*`), page « politique des données », catalogue détaillé
(`ext_catalogue`), déblocage manuel.

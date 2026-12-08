# Exemples

- `page-meteo.json` : une page d'API complète (format `api-page/1`) — variables,
  requêtes enchaînées vers deux API de l'organisation, graphique. Voir
  [GRAPHIQUES-STATISTIQUES.md](../GRAPHIQUES-STATISTIQUES.md).
- `modules/` (dans l'archive publiée) : deux modules déclaratifs lisibles,
  copies des sources de deux paquets livrés dans `extensions/modules/` :
  - `larka.prestataires` : deux jeux de données, image, trois langues,
    réglages, formules, champs conditionnels, tuiles et jauge ;
  - `larka.meteo` : page « api » sur les API de l'organisation, graphique.

Pour en faire un paquet installable :

```bash
php api/extensions/outils/construire-paquet.php Documentations/exemples/modules/larka.meteo --sortie mon-module.larka
```

Changez d'abord son identifiant (`id`) : un paquet portant l'identifiant d'un
module livré le remplacerait.

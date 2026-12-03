# Larka V3.1.0 — notes de version

Version stable, le 3 décembre 2026. Elle succède à la bêta 3.0.2 : ces notes ne
reprennent que ce qui a changé depuis (voir [NOTES-VERSION-3.0.2.md](NOTES-VERSION-3.0.2.md)
pour le reste). Larka Connect et Chorus Pro fonctionnent comme en 3.0.2 ; seules
des failles et des bugs y sont corrigés.

**Recommandée à toutes les installations en 3.0.x.** Faites une sauvegarde
avant la mise à jour.

---

## Corrigé

### Sécurité
- **Scripts injectés (XSS)** : la page n'exécute plus aucun script inline. Les
  gestionnaires `onclick`… de l'interface ont été migrés, et un jeton propre à
  chaque chargement empêche un contenu injecté d'appeler une fonction de
  l'application.
- **XSS, seconde passe** : noms de compteurs, sites, unités et facteurs
  carbone ; libellés des statistiques ; articles de stock d'une intervention ;
  réseau de chaleur venu de l'API ; messages d'erreur du serveur et de Larka
  Connect ; nom et photo du menu mobile ; champs des fiches ; filtres de
  l'énergie ; couleurs des plans importées (GeoJSON/KML).
- **Larka Connect** : Modbus, MQTT et BACnet n'avaient aucun contrôle de
  destination ; ils suivent maintenant la même règle que REST. Les services de
  métadonnées d'hébergeur hors du lien local (Azure, Alibaba, Oracle, AWS en
  IPv6), les IPv6 qui cachent une IPv4 interdite et les écritures d'adresse
  détournées (`2130706433`, `0x7f.1`) sont refusés. Le réseau du bâtiment reste
  joignable, comme en 3.0.2.
- **Chorus Pro, factures** : les montants sont relus sur Chorus côté serveur
  (le navigateur pouvait les modifier) ; la ventilation ne dépasse plus le
  TTC ; un nouvel import n'écrase plus la part d'une intervention déjà
  rattachée ; l'en-tête d'une facture Chorus n'est plus modifiable ; une ligne
  de ventilation ne se modifie plus par son seul identifiant.
- **Application mobile** : un gestionnaire recevait l'empreinte du mot de passe
  de tous les comptes et pouvait écrire celle d'un autre compte pour se
  connecter à sa place. Corrigé ; plus de création de compte depuis l'appareil,
  et un jeton est refusé si son compte a été recréé.
- **Comptes** : rôle limité à la liste connue ; personne ne change son propre
  rôle ni ne désactive ou supprime son propre compte ; compte et identifiant du
  Super Admin protégés.
- **Multi-organisation** : un gestionnaire n'atteint plus le test SMTP, le test
  et la purge du cache des facteurs carbone, ni les versions de PHP et
  d'OpenSSL du serveur.
- **Intégrations du serveur** : Légifrance et facteurs carbone limités au
  service public, sans suivre les redirections (le jeton OAuth pouvait partir
  avec) ; IA, SMTP et lien de supervision protégés contre les métadonnées et le
  lien local.
- **Production** : mode debug interdit ; clé secrète jamais laissée au défaut ;
  mots de passe par défaut ou triviaux refusés partout ; CORS sans « * » ;
  sauvegardes en 0600 / 0750 ; `.htaccess` racine pour Apache.

### Bugs
- **MySQL 8** : une base neuve ne se créait pas (aucun compte, aucune
  connexion possible).
- **MariaDB / MySQL** : la première insertion de chaque connexion rendait
  l'identifiant 0 (« Facture introuvable » à l'import Chorus).
- **PostgreSQL** : avec un appareil mobile relié, l'identifiant rendu après une
  création était le mauvais (même effet sur l'import Chorus).
- **Aperçu d'un PDF avant envoi** : de nouveau affiché.

---

## À savoir avant de mettre à jour

| Changement | Action |
|---|---|
| Mode debug ignoré en production ; `serveur.env` absent vaut « prod ». | En développement : `serveur.env = "dev"` ou `GMAO_ENV=dev`. |
| Clé secrète absente ou au défaut : remplacée par une clé aléatoire (`data/security/secret_key`). | Fixez `GMAO_SECRET_KEY` dans `.env`, ou sauvegardez ce fichier. |
| CORS : `*` écarté ; synchronisation mobile limitée aux WebViews connues. | Listez les origines dans `cors.origins` (`cors.origines_mobile` pour une autre WebView). |
| Application mobile : plus de création de compte ni de changement d'identifiant. | Ces opérations se font en ligne. |
| **MySQL 8.0.13 et MariaDB 10.4.3 au minimum** (MySQL 5.7 et MariaDB 10.3 ne sont plus pris en charge, bloquant au contrôle des prérequis). | Mettez la base à jour avant Larka. |
| **Une fois après la mise à jour** : `php api/outils/controle-securite.php`. | Il signale les factures Chorus sur-ventilées d'avant les correctifs (`--prorata` pour les ramener au TTC, après accord de la comptabilité) et les fichiers sensibles trop ouverts (`--corriger`). |

## Limites connues

- **Chorus Pro** reste en préversion, désactivé par défaut, comme en 3.0.2.

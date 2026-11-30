# Larka V.Beta 3.0.2 — notes de version

Version candidate, le 27 novembre 2026. Elle corrige des failles de sécurité de
la 3.0.1, ajoute l'import du stock et des modules au niveau de celui des biens,
et ajoute la réception des factures Chorus Pro (en **préversion**).

> **Chorus Pro est intégré, mais il n'a pas encore été testé sur le vrai
> Chorus Pro.** Il a été éprouvé de bout en bout avec un simulateur fourni
> (`api/outils/chorus-simulateur.php`), pas avec PISTE ni avec un compte
> technique réel. Il est désactivé par défaut. Avant de vous y fier, faites
> un premier essai en qualification Chorus Pro.

**Recommandée à toutes les installations en 3.0.1.** Faites une sauvegarde
avant la mise à jour, comme toujours.

---

## À savoir avant de mettre à jour

Ces changements se voient à l'usage :

| Changement | Effet |
|---|---|
| Mots de passe | 8 caractères minimum à la création ou à la modification d'un compte par un gestionnaire. |
| Exports CSV | Une cellule qui commence par `=`, `+`, `-` ou `@` est neutralisée : elle ne s'exécute plus comme formule dans Excel. |
| Import dans les modules | Réservé aux gestionnaires, même sur un écran où un demandeur crée ses fiches une à une. |
| Clés VAPID (notifications) | En multi-organisation, leur régénération est réservée au Super Admin. |
| Connexions REST (Larka Connect) | Les adresses du réseau interne et de la boucle locale sont refusées, sauf autorisation explicite (`connect.autoriser_boucle_locale`). |
| Chorus Pro | Désactivé par défaut. En multi-organisation, il faut désigner l'organisation qui l'utilise. La console technique est coupée par défaut. |

Base de données : trois évolutions automatiques au premier démarrage (versions
de schéma 24 à 26), qui **ajoutent** des colonnes sans rien modifier ni
supprimer :

- `Factures.ChorusId`, `DateServiceFait`, `ServiceFaitPar`, `ServiceFaitMotif` ;
- `Interventions.OrigineSuiviAdmin`.

Revenir à la 3.0.1 reste possible : elle fonctionne sur une base passée en
3.0.2 et ignore ces colonnes.

---

## Sécurité

- **Injection de code dans les pages (XSS)** : des contenus saisis s'affichaient
  sans échappement sur une quinzaine d'écrans (tableau de bord, biens,
  équipements, historique, stock, gestion du matériel, archives, mobilité,
  filtres, Super Admin, inventaire, plans, configuration, navigation). Tous
  sont désormais échappés, y compris dans les boutons.
- **Cloisonnement des organisations** :
  - réglages des modules, fichiers des modules, imports CSV de Larka Connect,
    fichiers temporaires de synchronisation et sauvegardes sont propres à
    chaque organisation ;
  - le cache de présence du journal et les quotas de connexion sont propres à
    chaque organisation et à chaque compte.
- **Larka Connect** : une connexion REST ne peut plus viser le réseau interne
  ni la machine elle-même (SSRF), même par un nom d'hôte qui se résout vers
  une adresse interne.
- **Application mobile** : les urgences sont validées ; un demandeur ne
  synchronise que les modules de son périmètre.
- **Modules** : chaque lecture et chaque écriture est limitée au périmètre de
  l'utilisateur ; les exports CSV sont neutralisés.
- **Secrets Chorus Pro** : ils ne sont plus renvoyés en clair par l'écran de
  configuration ; ils sont rangés dans `.env` et masqués (un secret encore
  présent dans `config.json` y est déplacé à la première sauvegarde).
- **Journal** : quotas par organisation et exports neutralisés.
- **Erreurs** : une donnée manquante renvoie une erreur 400 claire au lieu
  d'une erreur serveur ; les erreurs métier sont rendues en 400 ou 404.

## Nouveautés

### Import du stock, au niveau de celui des biens

- Correspondance des colonnes et des catégories **proposée par l'IA** (si un
  assistant IA est configuré), avec les mêmes garde-fous que pour les biens :
  le modèle ne reçoit que les en-têtes et cinq valeurs d'exemple par colonne.
- **Choix des lignes** avant l'import : filtres (à créer, mises à jour,
  décochées, erreurs…), recherche, tout cocher ou décocher.

### Import de fichiers dans les modules

- Bouton **Importer** sur les écrans de module qui permettent la création.
  Accepte un CSV ou un Excel ; un fichier exporté depuis le module se réimporte
  tel quel.
- Correspondance automatique des colonnes, étape **Vérifier** sans rien
  enregistrer (lignes refusées avec leur motif), puis import par lots.
- Formats de tableur acceptés : dates jj/mm/aaaa, « oui » / « non »,
  « 1 234,50 », valeurs de liste sans tenir compte des majuscules.
- Chaque ligne passe par les mêmes contrôles qu'une création au formulaire.

### Réglages des modules

- Bouton **Réglages** sur chaque module installé et actif. Il ouvre un
  formulaire construit d'après les réglages que le module déclare (nombre,
  couleur, case à cocher, date, liste, texte).

### Chorus Pro — factures reçues (préversion)

**Intégré, pas encore testé en conditions réelles.**

- Les appels suivent la documentation publique de l'API Chorus Pro.
- Ils n'ont été exécutés que contre le simulateur. Ce simulateur reproduit
  cette même documentation, et prouve donc que l'écran et le circuit dans
  Larka fonctionnent, pas que les échanges avec le vrai Chorus sont exacts.
- Un écart avec le service réel (nom d'un champ, format d'une date, droit
  manquant au compte technique) reste possible : la console technique montre
  alors la réponse brute de Chorus pour le diagnostiquer.

Faites un premier essai en qualification avant de vous y fier. Ensuite
seulement, ouvrez la fonction aux utilisateurs.

- **Factures reçues** : recherche par période de dépôt, n° de facture, n° d'EJ
  et n° de marché ; statut Chorus ; PDF (extrait d'une archive si besoin) ;
  détail complet.
- **Import dans la facturation de Larka** :
  - montants et fournisseur relus sur Chorus ;
  - rattachement à une ou plusieurs interventions, avec la part de chacune ;
  - PDF conservé dans Larka ;
  - jamais deux fois la même facture.
- **Suivi administratif des interventions** : le CBDC / CHMA et le prix HT se
  remplissent depuis la facture, seulement s'ils sont vides. Chaque champ
  indique son origine (« Chorus Pro » ou « Saisie manuelle »).
- **Service fait** :
  - déduit des interventions rattachées (« Interv. 1/2 », « À constater ») ;
  - constaté dans Larka avec la date et l'auteur ;
  - possible même si une intervention n'est pas terminée, avec un motif ;
  - jamais envoyé à Chorus Pro, il ne bloque rien.
- **Sécurité** :
  - Larka ne fait que **lire** dans Chorus ;
  - les identifiants ne partent que vers les serveurs de PISTE et de Chorus
    Pro, en HTTPS, sans suivre de redirection ;
  - le TLS est toujours vérifié en production ;
  - quota de 120 appels par minute et par compte ;
  - chaque appel est inscrit au journal de sécurité.
- **Simulateur** (`php api/outils/chorus-simulateur.php`) pour tout essayer
  sans compte PISTE.

Guide complet : [CHORUS-PRO.md](CHORUS-PRO.md).

## Corrections

- **Interventions** : « Importer depuis une demande » remplit enfin la
  description et le lieu (le bouton ne faisait rien).
- **PostgreSQL** : la première écriture d'une transaction échouait sur une
  base où aucun appareil mobile n'avait encore été relié. La vérification de
  la synchronisation provoquait une erreur qui annulait toute la transaction.
- **Énergie** : une balise en trop déformait la mise en page.
- **Inventaire** : la recherche d'un nom se fait sur des mots entiers (« Lit »
  ne trouve plus « Literie »).
- **Profil** : la requête d'enregistrement du profil est corrigée (noms de
  colonnes).
- **Configuration** : titres de section lisibles en thème sombre.

---

## Limites connues

- **Chorus Pro** est livré en préversion : intégré, mais pas encore testé sur
  le vrai service. Il est désactivé par défaut ; faites un premier essai en
  qualification avant de vous y fier.
- **MySQL 5.7 et 8** n'ont pas été testés pour cette version. MariaDB,
  PostgreSQL et SQLite l'ont été.

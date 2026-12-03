# Larka 3.0.2 — correctifs de sécurité : rapport

> Ces correctifs sont publiés en version stable sous le numéro **3.1.0** (3 décembre 2026). Pour cette version, **Larka Connect et Chorus Pro gardent le fonctionnement de la 3.0.2** : la liste blanche réseau par organisation, la configuration Chorus Pro par organisation et l'onglet Super Admin « API & intégrations » décrits dans une première version de ce rapport ont été retirés. Seuls les correctifs de failles y sont conservés (section 1, règle de la 3.0.2 durcie ; section 2).

Ce rapport porte sur les correctifs appliqués à la 3.0.2 : première passe le 1er décembre 2026, seconde passe le 3 décembre (section 6).
Il décrit ce qui a été corrigé, ce qu'il faut faire après la mise à jour, puis
**les problèmes encore présents**.

Vérification :
- **Épreuve automatique** : `php outils/epreuves/test-securite-correctifs.php`, 215 contrôles, unitaires et de bout en bout. Le bout en bout tourne sur une copie jetable (serveur PHP intégré), avec deux organisations réelles et le simulateur Chorus Pro.
  - Elle passe sur **SQLite, MySQL 8.0, MariaDB 10.11 et PostgreSQL 16** (`LARKA_EPREUVE_BASE`, voir l'en-tête de l'épreuve).
- **Navigateur** : l'interface a été parcourue dans Chrome sous la CSP finale, sur les données de démonstration Larkaville, en SQLite puis migrées sur MariaDB.
  - Les 29 écrans, les 4 écrans Super Admin et 7 fenêtres d'édition ont été ouverts.
  - Plus de 200 clics et des événements de saisie ont été déclenchés.
  - Résultat : **aucune violation de CSP**, aucun gestionnaire inline restant dans les pages, aucune erreur du répartiteur.
  - Même parcours sous une CSP de **niveau 2** (sans `script-src-elem`, `script-src-attr` ni `worker-src`), comme l'appliquent Firefox < 108 et Safari < 15.4 : même résultat, et un gestionnaire `on…` injecté ne s'exécute pas.
- **Audit XSS par canaris** (section 6.3) : 200 000 valeurs de la base marquées, 32 écrans, onglets et fiches parcourus avec trois rôles et en affichage téléphone : **aucune donnée mal échappée** restante.

---

## À faire après la mise à jour (changements visibles)

| Changement | Action |
|---|---|
| Nouveaux écrans ou gabarits : un `onclick="…"` est bloqué par la CSP. | `addEventListener`, ou `data-lk-click="${_lkN}maFonction(${jsArg(x)})"` puis `node outils/csp/migrer-gestionnaires.js --registre`. `--verifier` (et l'épreuve) signalent un oubli. |
| Le mode debug (`securite.debug_errors`) est ignoré en production. `serveur.env` absent vaut désormais « prod ». | Rien à faire en production. En développement : `serveur.env = "dev"` ou `GMAO_ENV=dev`. |
| Une clé secrète absente, laissée au défaut ou trop courte est remplacée par une clé aléatoire (`data/security/secret_key`). | Fixez `GMAO_SECRET_KEY` dans `.env`, ou sauvegardez ce fichier. Le relais OAuth reste désactivé tant qu'aucune vraie clé n'est configurée. Les fonds d'écran déposés sous l'ancienne clé par défaut sont à redéposer. |
| CORS : `*` est écarté. La synchronisation mobile n'accepte plus que les WebViews connues. | Listez les origines dans `cors.origins`. Si l'app utilise une autre WebView, ajoutez-la à `cors.origines_mobile`. |
| Mots de passe par défaut ou triviaux refusés (`SuperAdmin2025!`, `admin`, `12345678`, l'identifiant…). | Aucune. |
| Depuis l'application mobile : plus de création de compte, plus de changement d'identifiant, et le mot de passe ne change que sur son propre compte. | Ces opérations se font en ligne. |
| **Une fois après la mise à jour** : `php api/outils/controle-securite.php`. Il signale les factures Chorus sur-ventilées d'avant les correctifs, les connexions Connect que la règle refuse (métadonnées, lien local…), et les sauvegardes ou fichiers sensibles trop ouverts. | Traiter ce qu'il signale ; `--corriger` règle les droits (0600 / 0750). |
| Factures Chorus Pro : la ventilation est contrôlée par le serveur, et les montants ne se modifient plus. | Pour exiger une ventilation complète : `chorus_pro.ventilation_complete`. |
| **Factures Chorus sur-ventilées d'avant les correctifs** (signalées par l'outil ci-dessus). | Les revoir à la main, ou `php api/outils/controle-securite.php --prorata` après accord de la comptabilité (voir section 6.4). |
| Couleurs de plans qui ne sont pas des codes `#rrggbb` (imports GeoJSON/KML d'avant les correctifs). | `controle-securite.php --corriger` les remet à la couleur par défaut. L'affichage les neutralise déjà. |
| Nouveaux gabarits : un attribut `data-lk-…` doit commencer par le jeton de page. | `data-lk-click="${_lkN}maFonction(…)"` (dans une chaîne : `'…="' + _lkN + 'maFonction()"'`). Sans jeton, l'attribut est ignoré ; `--verifier` le signale. |
| En multi-organisation, le test SMTP, le test et la purge du cache des facteurs carbone passent au Super Admin. | Rien à faire : ce sont des boutons de la configuration serveur, déjà réservée au Super Admin. |

---

## Ce qui a été corrigé

### 1. Connexions REST et autres connexions Connect (SSRF)

Nouveau fichier : `api/connect/Reseau.php` (`ConnectReseau`).

- **Vérification après résolution DNS, sur toutes les adresses du nom** (IPv4 et IPv6). Un nom qui résout à la fois vers une adresse publique et une adresse interne est refusé.
- **Toujours refusées** :
  - métadonnées cloud (169.254.169.254, fd00:ec2::254, 100.100.100.200, 168.63.129.16, 192.0.0.192, `metadata.google.internal`…) ;
  - lien local et multidiffusion ;
  - plages réservées et de documentation ;
  - Teredo et adresse non spécifiée.
- **IPv6 qui porte une IPv4** (`::ffff:`, `::a.b.c.d`, NAT64, 6to4, SIIT) : l'adresse est jugée sur l'IPv4 qu'elle contient.
- **Écritures numériques non canoniques refusées** : `2130706433`, `0x7f.1`, `127.1`, `0177.0.0.1`.
- **Réseau du bâtiment** : les plages privées (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7) restent joignables, comme en 3.0.2. La boucle locale ne l'est que si `connect.autoriser_boucle_locale` l'ouvre (config.json).
- **Une seule règle pour tous les protocoles** : REST, Modbus, MQTT et BACnet. En 3.0.2, seuls REST et la boucle locale étaient contrôlés.
- **Épinglage** : la connexion vise l'adresse vérifiée (`CURLOPT_RESOLVE`), sans seconde résolution DNS. L'adresse réellement jointe (`CURLINFO_PRIMARY_IP`) est contrôlée. Sans cURL, la connexion se fait directement à l'IP, avec l'en-tête `Host` et le SNI.
- **Redirections** : cURL ne les suit jamais. Larka les suit lui-même, en GET seulement et 3 au plus, en revérifiant chaque saut. Il refuse le passage de HTTPS à HTTP et n'envoie les identifiants qu'à l'origine exacte. Une écriture (PUT, POST, PATCH) n'est jamais rejouée ailleurs.
- **Protocoles couverts** : REST, ainsi que Modbus, MQTT (avec le certificat vérifié contre le nom saisi) et BACnet (`ouvrirTcp`, UDP). L'étape « TCP » du test REST est couverte elle aussi.
- **Détection réseau** : elle ne parcourt que le réseau interne, jamais le lien local, ni la boucle locale sans `connect.autoriser_boucle_locale`.
- **Lien de supervision** : les métadonnées, le lien local et les plages réservées sont refusés, et l'adresse est épinglée.
- **Intégrations du serveur** (`api/Sortie.php`, garde-fou commun) :
  - **Légifrance** (les deux clients) et **facteurs carbone** : service public seulement. Le réseau interne est refusé (ouvrable pour Légifrance avec `legifrance.autoriser_reseau_interne`). L'adresse est épinglée et les **redirections ne sont plus suivies** : avant, le jeton OAuth pouvait partir avec une redirection.
  - **Fournisseur d'IA** et **SMTP** : un moteur local ou un relais interne reste admis. Les métadonnées d'hébergeur, le lien local et les écritures d'adresse non canoniques sont refusés, et l'adresse est épinglée.

### 2. Chorus Pro : intégrité des factures

Nouveaux fichiers : `api/Montant.php` (calculs en centimes entiers) et `api/FacturesVentilation.php`.

- **Montants relus côté serveur** sur Chorus, lus en centimes entiers. Un montant illisible fait refuser l'import. Un HT supérieur au TTC est refusé.
- **Contrôle de chaque part de la répartition** :
  - 2 décimales au plus ;
  - le signe de la facture (négatif seulement pour un avoir) ;
  - des interventions distinctes et existantes ;
  - une **somme jamais supérieure au TTC** (en tenant compte des parts déjà ventilées) ;
  - une somme égale au TTC si `ventilation_complete` est activé, sinon un avertissement « reste X € à ventiler ».
- Un nouvel import n'**écrase plus** la part d'une intervention déjà rattachée : il répond 409.
- Le prorata HT est calculé en entiers, au centime.
- **En-tête d'une facture Chorus** (numéro, HT, TTC, fournisseur, date) : il n'est plus modifiable depuis Larka. Une tentative est conservée sans effet et inscrite au journal de sécurité.
- **Lignes de ventilation manuelles** (`interv_factures`, `facture_link`) : mêmes contrôles sur une facture Chorus. Une ligne ne se modifie ou ne se supprime que par l'intervention à laquelle elle appartient. Avant, son seul Id suffisait.

### 3. Multi-organisation et synchronisation mobile

Nouveau fichier : `api/ComptesAcl.php` (règles communes au web et au mobile).

- **Mobile, ce qu'un gestionnaire pouvait faire jusqu'ici** :
  - recevoir l'empreinte du mot de passe de **tous** les comptes, cassable hors ligne ;
  - écrire directement l'empreinte d'un autre compte, puis se connecter sous son nom ;
  - créer des comptes hors du registre des identifiants.

  **Désormais** :
  - l'empreinte d'autrui n'est jamais livrée (la sienne l'est toujours, pour la connexion hors ligne) ;
  - le mot de passe ne change que sur son propre compte, et seulement sous forme d'empreinte valide ;
  - aucun compte ne se crée depuis l'appareil ;
  - l'identifiant, le fournisseur d'identité et l'identifiant Microsoft ne changent pas ;
  - rôle et activation suivent les règles du web.
- **Jeton mobile** : il est refusé si le compte rattaché à son numéro a changé d'identifiant (compte recréé).
- **Web** :
  - rôle limité à la liste connue ;
  - personne ne change son propre rôle, ne désactive ni ne supprime son propre compte ;
  - le compte du Super Admin dans une organisation ne se modifie et ne se supprime qu'en session Super Admin ;
  - l'identifiant d'un Super Admin est réservé : une organisation ne peut pas préparer ce compte à l'avance.
- **Épreuves** : accès horizontaux (lignes de facture), élévation de privilèges (rôle inventé, auto-promotion, Technicien qui crée un Gestionnaire) et prise de compte par le mobile.

### 4. XSS et CSP : `'unsafe-inline'` supprimé pour les scripts

La CSP de la page est désormais la suivante :

```
script-src 'self' blob:; script-src-elem 'self' blob:; script-src-attr 'none'
```

Plus aucun script inline n'est admis, ni élément `<script>`, ni attribut `on…="…"`. Un `<img src=x onerror=…>` ou un `<script>` injecté ne s'exécute plus.

- **Scripts inline d'`index.html`** : les 5 scripts sont devenus des fichiers (`js/boot/`). Ils sont chargés sans `defer`, au même endroit, et s'exécutent donc au même moment qu'avant.
- **Les ~1 400 gestionnaires `onclick`/`onchange`/`oninput`… de l'interface ont été migrés.**
  - Ils sont devenus des attributs `data-lk-click="…"`, lus comme des données par `js/boot/00-actions.js`.
  - Ce répartiteur n'exécute qu'une grammaire fermée, sans `eval` :
    - des appels de fonction et des affectations ;
    - `event.stopPropagation()` et `return false` ;
    - `if (event.key === '…')` ;
    - des valeurs littérales, `this.value`, `this.checked`, des tableaux et des objets littéraux.
  - Les fonctions appelables sont celles du registre (`js/boot/00-actions-registre.js`, généré), ou des fonctions déclarées par l'application. Les fonctions natives (`fetch`, `eval`, `location`…) sont refusées.
  - La sémantique d'origine est conservée : `this` et `event.currentTarget` désignent l'élément, l'ordre de remontée est respecté, `stopPropagation` et `return false` fonctionnent.
  - Les gestes que les anciens gestionnaires écrivaient en JavaScript libre passent par des helpers `Lk.*` : clic sur un champ caché, retrait d'une ligne, copie dans le presse-papiers, confirmation…
- **Outil de migration** : `node outils/csp/migrer-gestionnaires.js`.
  - `--verifier` signale tout gestionnaire inline réintroduit, ou un registre pas à jour.
  - `--registre` régénère le registre.
  - Il fait partie de l'épreuve.
- **Pages HTML rendues par PHP** (fenêtres de connexion Microsoft et Google, confirmation d'identité) : CSP stricte **à nonce** (`LarkaCsp::poserPagePhp()`), sans ressource extérieure, sans formulaire et sans incrustation.
- **La CSP est alignée partout** : `api/Csp.php`, `router.php`, `deploy/nginx.conf` et `deploy/install.sh`.
- **Arguments des gestionnaires** :
  - Tous les arguments interpolés passent par `jsArg()` : littéral JSON, puis échappement HTML. C'est le cas de l'extension, du RGPD, du Super Admin, des filtres, des documents, de l'énergie, de Connect… Un simple échappement HTML ne protégeait pas une valeur placée dans du JavaScript (`&#039;` y redevenait `'`).
  - Les noms de fichiers en attente d'envoi sont échappés. Les initiales d'une photo absente ne sont plus injectées dans du JavaScript.
- **Nouvel écran Super Admin** : il est écrit avec `addEventListener`. C'est le modèle recommandé pour tout nouvel écran.

### 5. Configuration de production

Nouveau fichier : `api/Production.php`.

- **Mode debug** : interdit en production.
- **Clé secrète** : jamais une clé connue (voir le tableau ci-dessus).
- **Mots de passe** : défauts et mots triviaux refusés partout, que ce soit :
  - la configuration Super Admin et l'ajout d'un compte SA ;
  - le changement ou la réinitialisation d'un mot de passe ;
  - la création ou la modification d'un compte.
- **CORS** : origines explicites et bien formées seulement. La synchronisation mobile est restreinte aux WebViews connues.
- **Sauvegardes** : dossier en 0750 avec `.htaccess` et `index.html`, fichiers en 0600, archive des fichiers comprise.
- **`.htaccess` racine** pour une installation sous Apache. nginx et `router.php` appliquaient déjà ces règles.
- **Diagnostic de production** (`php api/outils/controle-securite.php`) : droits de `.env`, `config.key`, `config.json`, `data/backups` et `data/security`.

### 6. Seconde passe (3 décembre)

#### 6.1 Réglages du serveur : hors de portée d'un gestionnaire d'organisation

Admin et Gestionnaire restent équivalents dans une organisation. En revanche, en multi-organisation, **aucune route ne laisse un gestionnaire toucher au serveur**. Une garde commune (`exiger_exploitant_serveur()`, `api/index.php`) réserve à l'exploitant du serveur, c'est-à-dire au Super Admin, ou au gestionnaire d'une installation simple qui exploite lui-même son serveur :

| Réglage ou ressource commune | Garde |
|---|---|
| `config.json` et `.env` (Configuration → Serveur) | déjà réservé ; vérifié |
| Mises à jour, canal bêta | déjà réservé ; vérifié |
| Migration de base | déjà réservé ; vérifié |
| Clés VAPID (notifications) | déjà réservé ; vérifié |
| Sauvegarde immédiate, état des sauvegardes des autres organisations | déjà réservé ; vérifié |
| **Test SMTP** (relais de courrier du serveur) | **nouveau** |
| **Test de la clé et purge du cache des facteurs carbone** (cache commun) | **nouveau** |
| **Versions de PHP et d'OpenSSL** dans le diagnostic des notifications | **masquées** |
| Fiches d'aide « exploitation du serveur » (système, chemins, PHP) | déjà réservées ; vérifié |

Les extensions s'installent par organisation et ne déposent jamais de PHP (liste blanche d'extraction). Le journal est celui de la base de l'organisation. Onze contrôles de l'épreuve vérifient le refus pour un gestionnaire d'une seconde organisation.

#### 6.2 Gadgets : jeton de page

Un contenu HTML injecté ne peut plus appeler **aucune** fonction de l'application.

- `js/boot/00-actions.js` tire à chaque chargement un jeton aléatoire de 96 bits, `_lkN`, non modifiable.
- Chaque valeur `data-lk-…` commence par ce jeton (1 376 attributs des gabarits, insérés par analyse syntaxique). Les éléments statiques d'`index.html` le reçoivent à la fin de l'analyse du document, avant tout script différé, donc avant toute donnée.
- Le répartiteur n'exécute **rien** sans le jeton de la page. Un attribut injecté, un jeton deviné ou celui d'un chargement précédent sont ignorés et signalés dans la console.
- Le jeton n'est lisible que par du JavaScript de la page. La CSP interdit tout JavaScript injecté, et `img-src` empêche de l'exfiltrer par une feuille de style.
- Éprouvé dans Chrome : gadget injecté, jeton deviné, attribut glissé avant l'attribut légitime d'un élément. Aucun n'est exécuté ; le même gestionnaire avec le jeton fonctionne.

#### 6.3 Audit XSS de l'affichage

« Non refait écran par écran » voulait dire : la première passe avait corrigé tous les **gestionnaires d'évènement** (là où une donnée devenait du JavaScript), mais n'avait pas relu chaque endroit où une donnée de la base devient du **HTML** (`innerHTML` de ~200 gabarits). C'est fait, de deux façons complémentaires :

1. **Analyse des gabarits** (AST) : chaque interpolation non échappée d'un champ de données dans du HTML. 223 cas relevés, relus un par un.
2. **Canaris** (`outils/securite/canari-marquer.php` puis `canari-xss.js`) : sur une copie de la base, chaque texte libre reçoit `"'><i data-xss="Table.Colonne">`. Un robot parcourt alors l'interface ; tout élément `<i data-xss>` apparu désigne une donnée mal échappée, avec sa colonne et son écran. L'outil retrouve bien les défauts de l'ancienne version, ce qui valide la méthode.

Corrigé :
- Noms de compteurs, sites, unités, sources et noms ADEME des facteurs carbone (modifiables par saisie ou import).
- Libellés des statistiques (fournisseurs, familles…), nom des articles de stock sur une intervention, réseau de chaleur venu de l'API externe.
- Messages d'erreur du serveur affichés dans la page (ils peuvent citer une saisie), erreurs de Larka Connect (elles peuvent citer la réponse d'un équipement).
- Nom, prénom et photo dans le menu mobile ; dates et nombres réinjectés dans les champs des fiches (contrats, relevés, facteurs) ; filtres de l'énergie.
- **Couleurs des plans** : un import GeoJSON/KML pouvait y glisser du balisage, affiché dans des attributs `style`. Elles sont désormais limitées aux codes `#rgb`, `#rrggbb` ou `#rrggbbaa` à l'enregistrement (`Database::couleurSure`) **et** à l'affichage (`couleurCss()`).

Limite : le robot ouvre les écrans, leurs onglets et les fiches des trois premiers éléments de chaque liste. Une fenêtre rare (assistant d'import en cours, par exemple) n'est couverte que par l'analyse des gabarits. Les deux outils restent dans le dépôt pour les versions suivantes.

#### 6.4 Données existantes

« Données existantes » désigne les **factures Chorus Pro importées avant les correctifs** dont la somme des parts ventilées sur les interventions dépasse le TTC (l'ancienne version ne le vérifiait pas). Les nouveaux contrôles empêchent d'en créer d'autres, mais ne touchent pas à l'historique.

Les corriger automatiquement revient à décider quelle intervention porte quelle part d'une dépense : c'est une décision comptable. D'où le comportement :
- `controle-securite.php` les **signale** (numéro, Id, somme ventilée, TTC) ;
- `--prorata` les **ramène au TTC** en réduisant chaque part dans la même proportion, au centime près (la somme tombe juste). Chaque ligne est affichée avant et après, et l'opération est inscrite au journal d'audit ;
- une part **de signe contraire** à la facture n'est jamais corrigée automatiquement.

#### 6.5 Bases MariaDB / MySQL et PostgreSQL

L'épreuve complète tourne désormais aussi sur MariaDB et PostgreSQL. Elle a révélé **deux défauts anciens** (présents dans la 3.0.2 d'origine), corrigés dans `api/Synchro.php` :

- **MariaDB / MySQL** : la première insertion de chaque connexion rendait l'identifiant **0**. Une requête de la synchronisation mobile passait entre l'insertion et la lecture de l'identifiant, ce qui le remet à zéro sous MySQL. Effet visible : l'import d'une facture Chorus Pro échouait (« Facture introuvable »), et toute création suivie d'une liaison était exposée.
- **PostgreSQL, avec un appareil mobile relié** : dans une transaction, l'identifiant rendu était celui de la note de synchronisation, pas celui de la ligne créée. Même effet sur l'import Chorus.

Les données de démonstration migrées vers MariaDB par l'écran de migration de Larka ont aussi été parcourues dans le navigateur, sans erreur.

**MySQL 8.0** (ajout du 3 décembre 2026) : l'épreuve complète passe aussi sur MySQL 8.0.46 (215 / 215). Elle a d'abord révélé que le schéma **ne se créait pas du tout** sous MySQL : valeurs par défaut sur des colonnes `TEXT` (erreur 1101), colonnes `TEXT` uniques sans longueur de clé, `CREATE INDEX IF NOT EXISTS` inconnu. Ces tournures, acceptées par MariaDB, sont traduites à la volée pour un serveur MySQL seulement (`api/DialecteMysql.php`, appelé par `SynchroPdo::exec()` et par le registre du Super Admin). Le schéma obtenu compte les mêmes 53 tables que sous SQLite. MySQL 8.0.13 devient le minimum (bloquant au contrôle des prérequis) ; MySQL 5.7 n'est plus pris en charge. MariaDB 10.4.3 aussi (colonnes `TEXT` uniques), l'épreuve complète passant sur MariaDB 10.11 (215 / 215) et PostgreSQL 16 (215 / 215).

#### 6.6 Navigateurs

L'interface exige un navigateur de 2020 ou plus récent (Chrome/Edge 80, Firefox 74, Safari 13.1), à cause de la syntaxe JavaScript qu'elle utilise. Tous appliquent au moins la CSP de niveau 2 :

| Navigateur | CSP appliquée | Effet |
|---|---|---|
| Chrome/Edge ≥ 75, Firefox ≥ 108, Safari ≥ 15.4 | niveau 3 complet | protection complète |
| Firefox 74–107, Safari 13.1–15.3 | `script-src 'self' blob:` (les directives `-elem`/`-attr` sont ignorées) | **même protection** : aucun script inline, ni élément ni attribut |
| Safari < 15.5 | `child-src` à la place de `worker-src` | ajouté à la CSP : les lecteurs de fichiers (workers) fonctionnent |

Pages PHP à nonce : `'unsafe-inline'` est ajouté après le nonce pour les navigateurs CSP 1. Tout navigateur qui connaît les nonces l'ignore alors (règle de la norme).

Au passage, `frame-src 'self' blob:` rétablit l'**aperçu d'un PDF avant envoi** (cadre `blob:`), bloqué par la CSP depuis la 3.0.2.

---

## Problèmes encore présents

1. **`style-src 'unsafe-inline'` demeure**, choix assumé. L'interface est faite d'attributs `style`. Un style injecté ne s'exécute pas, mais il peut altérer l'affichage d'une page : tromper sur un bouton, masquer un avertissement. Il ne peut pas lire le jeton de page : `img-src` bloque toute requête vers l'extérieur.
2. **Chorus Pro n'est pas éprouvé sur le vrai service PISTE.** L'environnement de test n'a pas accès à Internet (seulement aux dépôts de paquets) et il faudrait un compte PISTE et une structure de qualification. Ce qui est éprouvé automatiquement, sur les trois bases : l'import depuis le simulateur fourni avec Larka, avec des montants trafiqués par le navigateur (le TTC enregistré est celui relu sur Chorus), la sur-ventilation, les parts négatives et le réimport. **À faire** avant la mise en production : un import en environnement *sandbox* PISTE avec un compte de qualification.
3. **Larka Connect en multi-organisation** (fonctionnement de la 3.0.2, conservé à dessein) : le réseau privé reste joignable par toute organisation. Sur un hébergement partagé, le gestionnaire d'un client peut donc viser le réseau interne de l'hébergeur ou d'un autre client. Les métadonnées, le lien local et la boucle locale restent refusés. À isoler par le réseau (pare-feu sortant du serveur) tant qu'aucune liste par organisation n'existe.
4. **Intégrations du serveur.** Le lien de supervision, le fournisseur d'IA et le SMTP admettent toujours le réseau interne, par nécessité (moteur local, relais SMTP interne). Seuls les métadonnées et le lien local y sont interdits. Ce sont des réglages de l'exploitant du serveur.
5. **Admin et Gestionnaire sont équivalents** dans une organisation : un gestionnaire peut réinitialiser le mot de passe d'un autre gestionnaire. C'est conforme au modèle. En multi-organisation, aucun gestionnaire n'atteint un réglage du serveur (section 6.1). En installation simple, le gestionnaire est l'exploitant : il a accès à Configuration → Serveur.
6. **Multi-organisation.** L'isolement est éprouvé de bout en bout entre deux organisations réelles : factures, jeton mobile, identifiant du Super Admin, réglages du serveur. Les autres routes reposent sur la séparation des bases, sans contrôle d'appartenance explicite.
7. **Factures Chorus historiques** : signalées, corrigées seulement sur demande (`--prorata`, section 6.4). Une part de signe contraire reste à reprendre à la main.
8. **Clé secrète générée.** Elle est propre au serveur : sur plusieurs serveurs derrière un répartiteur, fixez `GMAO_SECRET_KEY` partout.
9. **Sauvegardes.** Un dossier de sauvegarde personnalisé placé dans la racine web n'est protégé que sous Apache (`.htaccess`) ou s'il est sous `data/`.
10. **Navigateurs.** Firefox et Safari anciens ont été éprouvés par émulation de leur CSP dans Chrome, pas dans ces navigateurs eux-mêmes.

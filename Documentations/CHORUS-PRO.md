# Chorus Pro dans Larka

> **Préversion (3.0.2 bêta, 3.1.0).** Fonction désactivée par défaut. Elle suit la
> documentation publique de l'API Chorus Pro et a été éprouvée sur le
> simulateur, pas encore sur le vrai Chorus Pro : faites un premier essai en
> qualification avant de vous y fier.

Larka reçoit les factures que vos prestataires déposent sur Chorus Pro, les
affiche, en ouvre le PDF et les importe dans sa facturation en les rattachant
aux interventions concernées.

## Ce que fait l'écran « Chorus Pro »

**Onglet Factures reçues** (administrateurs et gestionnaires) :

- recherche par période de dépôt, n° de facture, n° d'engagement juridique (bon de commande) et n° de marché ;
- statut Chorus de chaque facture (mise à disposition, à recycler, service fait, mise en paiement…) ;
- PDF de la facture : bouton « document » ;
- détail complet renvoyé par Chorus Pro : bouton « œil » ;
- **Importer** : crée la facture dans Larka. Montants, fournisseur et numéros sont relus sur Chorus, pas recopiés depuis l'écran. Vous indiquez ensuite le CBDC / CHMA et les interventions couvertes, avec la part du montant de chacune ; le PDF peut être conservé dans Larka.
- **Rattacher** : une facture déjà importée peut être rattachée à d'autres interventions.

Sur la fiche d'une intervention, une facture importée porte la pastille
« Chorus Pro ». Un clic ouvre son PDF : la copie conservée, ou à défaut le PDF
demandé à Chorus.

**Suivi administratif de l'intervention** : à l'import ou au rattachement,
Larka remplit le CBDC / CHMA (celui de la facture) et le prix HT (la part
imputée à l'intervention, ramenée au HT de la facture), **seulement si ces
champs sont vides**. Une saisie existante n'est jamais écrasée. Dans la fiche
intervention, chaque champ porte une pastille « Chorus Pro · n° de facture »
ou « Saisie manuelle ». Dès qu'un champ rempli depuis Chorus est modifié à la
main, sa pastille repasse en « Saisie manuelle ».

**Service fait** — il est déduit des interventions rattachées à la facture et
constaté dans Larka :

| Pastille | Signification |
|---|---|
| « Interv. 1/3 » | une intervention sur trois est terminée (réalisée, validée ou archivée) |
| « À constater » | toutes les interventions rattachées sont terminées |
| « ✓ 27/11/2026 » | service fait constaté, avec la date et l'auteur |
| « Chorus plus avancé » | Chorus indique un traitement avancé (service fait, mandatée, mise en paiement) alors que rien n'est constaté dans Larka : simple signalement |

Le service fait se constate depuis la liste Chorus ou depuis la fiche de
l'intervention. Si une intervention n'est pas terminée, Larka demande un motif
mais **ne bloque pas**. Une constatation s'annule avec un motif ; tout est
inscrit au journal de sécurité.

**Rien n'est envoyé à Chorus Pro** : le traitement de la facture sur le
portail reste entièrement libre, Larka ne l'attend ni ne le bloque.

**Onglet Console technique** : test du jeton OAuth et appel brut d'un service
`/cpro/…`, pour le diagnostic. Il est désactivé par défaut (case « Console
technique » dans la configuration) et reste en lecture seule.

## Sécurité

Le compte technique a **les droits du gestionnaire principal** de la
structure, y compris sur ses autres structures. Larka le protège ainsi :

- **Lecture seule** : seuls les services de recherche, de consultation et de
  téléchargement passent. Traiter, rejeter, déposer ou compléter une facture
  est refusé, console comprise.
- **Destinations verrouillées** : les identifiants ne partent que vers les
  serveurs de PISTE et de Chorus Pro, en HTTPS. Le simulateur local n'est admis
  qu'en sandbox. Aucune redirection n'est suivie.
- **TLS toujours vérifié en production**, même si la case est décochée.
- **Secrets** dans `.env`, jamais renvoyés à l'écran. Le jeton OAuth en cache
  est lisible par le seul serveur et change avec le secret.
- **Accès** réservé aux gestionnaires, avec en option les domaines email
  autorisés, la connexion Microsoft obligatoire et l'organisation en
  multi-tenant.
- **Quota** de 120 appels par minute et par compte.
- **Traçabilité** : chaque appel à Chorus, chaque refus et chaque service fait
  est inscrit au journal de sécurité (Journal → canal « securite »).
- **Structure** : renseignez l'identifiant de votre structure pour ne voir
  que ses factures. Sans lui, l'écran affiche un avertissement.

## Raccordement : les étapes côté État

L'accès passe par **PISTE**, la plateforme d'API de l'État, et par un
**compte technique** Chorus Pro. Il faut deux jeux d'identifiants :

1. **PISTE** (piste.gouv.fr) : créez un compte dans l'organisation qui donne
   accès aux API Chorus Pro, puis une application abonnée à l'API Chorus Pro.
   Vous en tirez le **Client ID** et le **Client Secret**. L'application
   SANDBOX est créée d'office.
2. **Chorus Pro** : sur le portail de **qualification** pour les essais, puis
   en production. Dans l'espace « Raccordements EDI et API », créez un
   **compte technique** rattaché à votre structure et déclarez le raccordement
   API par PISTE. Vous en tirez le **login** (de la forme `TECH_1_…@…`) et le
   **mot de passe** du compte technique.

Larka envoie à chaque appel le jeton OAuth PISTE (`Authorization: Bearer …`)
et l'en-tête `cpro-account` (login et mot de passe du compte technique, en base64).

## Configuration dans Larka

Allez dans **Configuration → Serveur → Chorus Pro** :

| Champ | Valeur |
|---|---|
| Service activé | oui |
| Environnement | `sandbox` (qualification) ou `production` |
| Client ID / Client Secret PISTE | ceux de l'application PISTE |
| Login / mot de passe du compte technique | ceux du compte technique Chorus |
| URL OAuth / URL API | vides : déduites de l'environnement |
| Identifiant utilisateur Chorus | seulement si Chorus le réclame (`idUtilisateurCourant`) |
| Identifiant de la structure destinataire | seulement si le compte technique voit plusieurs structures |
| Organisation (multi-tenant) | clé de l'organisation qui utilise ce compte |

Les deux secrets sont rangés dans `.env` (`GMAO_CHORUS_CLIENT_SECRET`,
`GMAO_CHORUS_TECHNICAL_PASSWORD`) et ne sont jamais renvoyés à l'écran. Un
secret encore présent dans `config.json` y est déplacé à la première sauvegarde.

**Multi-tenant.** La configuration est commune à toute l'installation et ne
porte qu'un compte technique, donc qu'une structure. Elle n'est accessible
qu'à l'organisation désignée.

## Essayer sans compte : le simulateur

```
php api/outils/chorus-simulateur.php          # écoute sur 127.0.0.1:8180
```

Puis, dans la configuration :

- URL OAuth : `http://127.0.0.1:8180/api/oauth/token`
- URL API : `http://127.0.0.1:8180`
- identifiants : n'importe quelles valeurs non vides.

Le simulateur sert douze factures fictives. Une sur trois arrive dans une
archive ZIP. Celles dont l'identifiant finit par 7 répondent d'abord « SMA
indisponible » (code 20006) : Larka redemande alors le PDF avec les pièces
jointes. Pour revenir à PISTE, videz les deux URL.

## Ordre conseillé

1. Simulateur : prise en main de l'écran, import, rattachement.
2. Qualification Chorus Pro avec l'application SANDBOX de PISTE : environnement `sandbox`. Faites déposer une facture de test à destination de votre structure de qualification, ou utilisez le jeu de données de qualification.
3. Production : application PISTE de production, compte technique de production, environnement `production`.

## Limites actuelles

- Larka **lit** les factures reçues. Il ne les traite pas dans Chorus : pas de
  rejet, de suspension ni de mise en service fait depuis Larka. Ces actions se
  font sur le portail. Le service fait de Larka est une constatation interne,
  reliée aux interventions.
- Pas de dépôt de facture : Larka est destinataire, pas émetteur.
- Les noms des services et de leurs champs suivent la documentation publique
  de l'API Chorus Pro. Le simulateur les reproduit, mais le premier essai en
  qualification reste l'épreuve de vérité : en cas d'écart, la console
  technique montre la réponse brute.

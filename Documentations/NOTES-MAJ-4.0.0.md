# Larka V.Beta 4.0.0 — note de mise à jour

**8 décembre 2026** · depuis la V.Beta 3.0.2 (30 novembre 2026)

> **Pourquoi deux versions à huit jours d'écart ?** Les versions 3 et 4 ont été
> travaillées presque en même temps. La 3.0.x a apporté les corrections et les
> retours d'usage attendus tout de suite. La 4.0.0 réunit les chantiers menés
> en parallèle : l'application Android, les API de chaque organisation, une
> passe de sécurité complète, Larka Connect et l'assistant. Cette note ne
> reprend que ce qui est nouveau depuis la 3.0.2.

**Recommandée à toutes les installations en 3.0.x.** Faites une sauvegarde
avant, comme toujours. Détail : [notes de version](NOTES-VERSION-4.0.0.md).

---

## Mettre à jour

**Serveur Linux** : décompressez la 4.0.0 dans un dossier à part, puis, depuis
ce dossier :

```bash
sudo ./start.sh maj
```

La production est mise à jour, puis redémarrée. config.json, .env, data/,
l'URL et les réglages des modules ne changent pas. Les fichiers et les bases
sont sauvegardés avant, avec retour arrière automatique en cas d'échec. Aucune
évolution du schéma de base.

**Windows** : `Larka.cmd`, menu « 9 Mettre Larka à jour ».

Ensuite, une fois : `php api/outils/controle-securite.php` signale ce que les
nouvelles règles refusent.

## À régler après la mise à jour

- **Larka Connect** : le réseau interne (10.x, 172.16-31.x, 192.168.x) et la
  détection réseau sont fermés par défaut. Super Admin → **API &
  intégrations** → Larka Connect : listez les plages de chaque organisation
  et, si besoin, cochez « Détection réseau ».
- **Chorus Pro et Légifrance** se règlent maintenant dans chaque organisation
  (**Configuration → API**). Le Super Admin désigne les gestionnaires qui ont
  l'onglet, puis « Reprendre ici la configuration du serveur ».
- **API de l'organisation** : HTTPS seulement, domaines vérifiés ou ajoutés
  par le Super Admin. Les modules qui les utilisent doivent être autorisés
  (Configuration → API → « Autoriser… »).
- **Clé secrète** : fixez `GMAO_SECRET_KEY` dans `.env`, ou sauvegardez
  `data/security/secret_key`.

## L'application Android

- Larka hors ligne sur le téléphone, synchronisée avec le serveur central.
  Liaison par QR code.
- **Sa version suit celle du serveur** : `4.0.0-rN` pour un serveur 4.0.0.
  Utilisez l'app de la même version que votre serveur.
- L'APK est publié sur GitHub et livré dans `telechargements/` : le serveur
  le propose sur son écran de connexion (lien, ou QR code depuis un PC). Le
  Super Admin peut retirer ce lien (Personnalisation).

## Nouveautés

- **API de l'organisation** : chaque organisation ajoute ses API (clé, jeton,
  OAuth 2). Chacune a sa page, décrite en JSON sans code, avec tableaux,
  graphiques et carte. Larka propose aussi les API d'un site ou d'un portail.
- **Modules** : graphiques et statistiques, pages qui appellent les API de
  l'organisation. Nouveau module : Météo comparée. L'archive ne livre plus
  que des paquets prêts à installer et quatre modules d'exemple (Moteur
  d'apparence, Prestataires et habilitations, Qualité de l'air, Météo
  comparée), dont deux lisibles dans `Documentations/exemples/modules/`. Les
  autres reviendront avec la V5 ; un module déjà installé n'est pas touché.
- **Larka Connect** :
  - équipements lus par leur interface web (CTA, Swegon GOLD) ;
  - SNMP v1, v2c et v3 (onduleurs, PDU) ;
  - exploration d'un appareil tous protocoles confondus, capture du
    navigateur (.har) ;
  - détection SNMP, et BACnet sur un site distant (BBMD) ;
  - diagnostic adresse par adresse (service trouvé, répond, silence) ;
  - PC releveur 1.6 : Wi-Fi WPA3, diagnostic du hotspot.
- **Assistant** :
  - répond sur le module Énergie (relevés, factures, consommations, coûts,
    comparaisons) ;
  - comprend beaucoup plus de tournures (périodes, montants, statistiques,
    « mes demandes », prestataires, suites de conversation) ;
  - affiche s'il utilise une IA ou non.
- **Lanceurs** : mise à jour sans réinstaller ; `restart` qui prend bien en
  compte le nouveau code ; commandes en français ; menu de mise à jour sous
  Windows.

## Sécurité

Trois passes complètes sur le serveur et l'app :
- politique réseau par organisation pour toutes les connexions sortantes ;
- politique de sécurité des contenus (CSP) sans script en ligne, et audit de
  l'affichage de tous les écrans ;
- réglages du serveur hors de portée des organisations ;
- configuration de production durcie (debug, clé secrète, mots de passe
  triviaux, CORS) ;
- données de l'app exclues des sauvegardes Android.

## Corrections principales

- Plus d'« erreur serveur » sur une requête mal formée : 400 ou 404
  explicites.
- Factures de la fiche d'intervention : champs, ventilation et libellé
  conservés à la modification.
- Une demande modifiée ne perd plus son urgence ni son délai.
- MariaDB et PostgreSQL : identifiant des lignes insérées conservé
  (synchronisation de l'app).
- Après un redémarrage, les navigateurs reprennent bien le nouveau JS et le
  nouveau CSS.
- Assistant : « du mois dernier », « la mairie », dates de livraison.

## Limites connues

- **MySQL 5.7 et 8** n'ont pas été testés pour cette version. MariaDB,
  PostgreSQL et SQLite l'ont été.
- **App Android en `http://`** sur le réseau local : admis, mais en clair.
  Préférez `https://` avec un certificat reconnu par les téléphones.

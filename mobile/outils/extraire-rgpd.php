<?php
// Extrait le modèle de politique de protection des données (api/Rgpd.php) pour l'app :
// les sections en français et en anglais, pour le contexte de l'app (ni assistant IA,
// ni connexion Microsoft / Google, ni notifications). Les variables ({organisation},
// {contact}…) restent à remplir : c'est le serveur JavaScript qui le fait.
//   php outils/extraire-rgpd.php > src/serveur/rgpd-modele.json
// À relancer quand api/Rgpd.php change.
declare(strict_types=1);
require __DIR__ . '/../../api/Rgpd.php';
$ctx = ['ia' => false, 'ia_externe' => false, 'fournisseur_ia' => '', 'sso' => [], 'push' => false, 'journaux_jours' => 14, 'session_heures' => 720];
echo json_encode([
    '_' => 'Généré par outils/extraire-rgpd.php depuis api/Rgpd.php — ne pas modifier à la main.',
    'date' => LarkaRgpd::MODELE_DATE,
    'fr' => LarkaRgpd::modele('fr', $ctx),
    'en' => LarkaRgpd::modele('en', $ctx),
], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";

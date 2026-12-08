<?php
/**
 * Prépare les modules livrés avec Larka pour l'app mobile.
 *
 *   php mobile/outils/extraire-modules.php
 *
 * Le serveur JavaScript de l'app sait FAIRE VIVRE un module (données, écrans,
 * formules), mais il ne refait pas la validation complète d'un paquet : c'est
 * le PHP qui la fait ici, une fois, pour chaque paquet de extensions/modules/.
 * Résultat : mobile/src/serveur/extensions/livres.json — manifeste validé,
 * rapport d'examen, empreinte, images, configuration déposée, et les
 * constantes du schéma dont le moteur a besoin.
 *
 * À relancer quand un module livré change, ou quand api/extensions/ change.
 * Travaille dans un dossier temporaire : l'installation en cours n'est pas touchée.
 */
$larka = dirname(__DIR__, 2);
$tmp = sys_get_temp_dir() . '/larka-modules-' . bin2hex(random_bytes(4));
mkdir($tmp . '/data', 0700, true);
$copier = function (string $de, string $vers) {
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($de, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::SELF_FIRST);
    foreach ($it as $f) {
        $cible = $vers . '/' . $it->getSubPathName();
        if ($f->isDir()) { @mkdir($cible, 0700, true); continue; }
        if (!is_dir(dirname($cible))) mkdir(dirname($cible), 0700, true);
        copy($f->getPathname(), $cible);
    }
};
$copier($larka . '/api', $tmp . '/api');
$copier($larka . '/extensions', $tmp . '/extensions');
copy($larka . '/version.json', $tmp . '/version.json');
file_put_contents($tmp . '/config.json', json_encode([
    'base_de_donnees' => ['driver' => 'sqlite', 'path' => 'data/gmao.db'],
    'superadmin_db'   => ['driver' => 'sqlite', 'path' => 'data/superadmin.db'],
    'extensions'      => ['actif' => true],
]));
file_put_contents($tmp . '/.env', 'GMAO_SECRET_KEY=' . bin2hex(random_bytes(32)) . "\n");

chdir($tmp . '/api');
$_SERVER['REQUEST_METHOD'] = 'GET'; $_SERVER['HTTP_HOST'] = 'localhost'; $_SERVER['REMOTE_ADDR'] = '127.0.0.1';
require $tmp . '/api/config.php';
require_once $tmp . '/api/Database.php';
require_once $tmp . '/api/extensions/Registre.php';
$db = new Database();
$reg = ExtRegistre::initialiser($db, ['Login' => 'outil', 'Role' => 'Admin']);

$modules = [];
foreach (glob($tmp . '/extensions/modules/*' . ExtPaquet::EXTENSION) ?: [] as $paquet) {
    $info = ExtPaquet::verifier($paquet);
    $dossier = ExtPaquet::deplierPourExamen($paquet);
    try {
        $man = ExtManifeste::charger($dossier, $info['identifiant']);
        $images = [];
        foreach (glob($dossier . '/assets/*.{png,jpg,jpeg,webp}', GLOB_BRACE) ?: [] as $img) {
            $rel = 'assets/' . basename($img);
            if (!preg_match('#^assets/[a-zA-Z0-9_\-]{1,80}\.(png|jpg|jpeg|webp)$#', $rel)) continue;
            $images[$rel] = base64_encode(file_get_contents($img));
        }
        $modules[$info['identifiant']] = [
            'paquet'    => ['fichier' => basename($paquet)] + $info,
            'octets'    => base64_encode(file_get_contents($paquet)),   // le paquet lui-même : l'app l'installe comme un téléversé
            'manifeste' => $man->donnees,
            'empreinte' => $man->empreinte(),
            'risque'    => ExtCapacites::risqueGlobal($man->capacites()),
            'requises'  => $man->estDeclaratif() ? ExtSchemaDeclaratif::capacitesRequises($man->declaration()) : [],
            'examen'    => $reg->examinerDossier($dossier, $info['identifiant']),
            'images'    => $images,
        ];
    } finally {
        ExtPaquet::supprimerRecursif($dossier);
    }
}
ksort($modules);

// Configuration déposée avec Larka (extensions/config/) : valeurs de départ des listes et réglages.
$config = [];
foreach (glob($larka . '/extensions/config/*', GLOB_ONLYDIR) ?: [] as $d) {
    foreach (['listes.json', 'reglages.json'] as $f) {
        $j = is_file("$d/$f") ? json_decode((string)file_get_contents("$d/$f"), true) : null;
        if (is_array($j)) $config[basename($d)][$f] = $j;
    }
}
$deposee = [];
foreach (glob($larka . '/extensions/config/*.json') ?: [] as $f) {
    $j = json_decode((string)file_get_contents($f), true);
    if (is_array($j)) $deposee[basename($f, '.json')] = $j;
}

// Toutes les constantes des classes de validation : le JavaScript les relit telles quelles
// (types de champ, capacités, emplacements d'ancrage…), sans recopie à la main.
$constantes = [];
foreach (['ExtSchemaDeclaratif' => '', 'ExtExpression' => 'EXPR_', 'ExtCondition' => 'COND_', 'ExtCapacites' => 'CAP_', 'ExtManifeste' => 'MAN_',
          'ExtAncrages' => 'ANC_', 'ExtPaquet' => 'PAQ_', 'ExtHooks' => 'HOOK_', 'ExtElements' => 'ELT_', 'ExtReferences' => 'REF_', 'ExtFichiers' => 'FIC_'] as $classe => $prefixe) {
    if (!class_exists($classe)) continue;
    foreach ((new ReflectionClass($classe))->getConstants() as $nom => $valeur) $constantes[$prefixe . $nom] = $valeur;
}

$sortie = [
    '_genere'    => 'mobile/outils/extraire-modules.php — ne pas modifier à la main',
    'larka'      => json_decode(file_get_contents($larka . '/version.json'), true)['version'] ?? '?',
    'api_extensions' => ExtCapacites::VERSION_API,
    'constantes' => $constantes,
    'modules'    => $modules,
    'config'     => $config,
    'deposee'    => $deposee,
];
// Ce que l'app embarque : les paquets eux-mêmes (elle les valide comme un paquet téléversé),
// les constantes et la configuration livrée. Le résultat de la validation PHP part dans
// essais/reference-modules.json : il sert à vérifier que la validation JavaScript est identique.
$app = $sortie;
// « api_organisation » : le module présente des API de l'organisation (pages « api ») ; elles ne
// s'appellent que depuis le serveur : l'app ne le propose pas à l'installation.
foreach ($app['modules'] as $id => $m) $app['modules'][$id] = ['paquet' => $m['paquet'], 'octets' => $m['octets'],
    'api_organisation' => !empty($m['manifeste']['apis'])];
$cible = $larka . '/mobile/src/serveur/extensions/livres.json';
file_put_contents($cible, json_encode($app, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n");
foreach ($sortie['modules'] as $id => $m) unset($sortie['modules'][$id]['octets']);
file_put_contents($larka . '/mobile/essais/reference-modules.json', json_encode(['_genere' => $sortie['_genere'], 'modules' => $sortie['modules']], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT) . "\n");
ExtPaquet::supprimerRecursif($tmp);
echo count($modules) . " module(s) → $cible (" . round(filesize($cible) / 1024) . " Ko)\n";
foreach ($modules as $id => $m) echo "  $id " . $m['manifeste']['version'] . ' — ' . implode(', ', $m['manifeste']['capacites']) . "\n";

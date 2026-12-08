<?php
/**
 * Extrait le schéma SQLite de Larka (tel que le PHP le crée) vers
 * mobile/src/serveur/gabarit.sql : le serveur JavaScript de l'app part de ce
 * fichier pour créer une base neuve, strictement identique à celle du PHP.
 *
 *   php mobile/outils/extraire-schema.php
 *
 * À relancer chaque fois que le schéma change (Database.php : initTables,
 * initPlansTables, initConnectTables…). Travaille dans un dossier temporaire :
 * l'installation en cours n'est ni lue ni modifiée.
 */
$larka = dirname(__DIR__, 2);
$tmp = sys_get_temp_dir() . '/larka-gabarit-' . bin2hex(random_bytes(4));
mkdir($tmp . '/data', 0700, true);
// Copie de api/ (le code crée sa base relativement à sa propre racine).
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($larka . '/api', FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::SELF_FIRST);
foreach ($it as $f) {
    $cible = $tmp . '/api/' . $it->getSubPathName();
    $f->isDir() ? @mkdir($cible, 0700, true) : (is_dir(dirname($cible)) || mkdir(dirname($cible), 0700, true)) && copy($f->getPathname(), $cible);
}
copy($larka . '/version.json', $tmp . '/version.json');
file_put_contents($tmp . '/config.json', json_encode(['base_de_donnees' => ['driver' => 'sqlite', 'path' => 'data/gmao.db'], 'superadmin_db' => ['driver' => 'sqlite', 'path' => 'data/superadmin.db']]));
file_put_contents($tmp . '/.env', 'GMAO_SECRET_KEY=' . bin2hex(random_bytes(32)) . "\n");

chdir($tmp . '/api');
$_SERVER['REQUEST_METHOD'] = 'GET'; $_SERVER['HTTP_HOST'] = 'localhost'; $_SERVER['REMOTE_ADDR'] = '127.0.0.1';
require $tmp . '/api/config.php';
require_once $tmp . '/api/Database.php';
$db = new Database();
$db->ensureFullSchema();
foreach (['initPlansTables', 'initConnectTables'] as $m) if (method_exists($db, $m)) $db->$m();
$pdo = $db->getPdo();

$sql = "-- Schéma SQLite de Larka — GÉNÉRÉ par mobile/outils/extraire-schema.php, ne pas modifier à la main.\n";
$sql .= '-- Larka ' . (json_decode(file_get_contents($larka . '/version.json'), true)['version'] ?? '?') . "\n\n";
$objets = $pdo->query("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name")->fetchAll(PDO::FETCH_ASSOC);
$tables = 0;
foreach ($objets as $o) { $sql .= rtrim($o['sql'], "; \n") . ";\n"; if ($o['type'] === 'table') $tables++; }
// Données de départ (listes, réglages) — jamais le compte admin : l'app crée le sien.
$sql .= "\n-- Données de départ\n";
$lignes = 0;
foreach (['Configuration', 'Listes'] as $t) {
    foreach ($pdo->query("SELECT * FROM \"$t\" ORDER BY 1")->fetchAll(PDO::FETCH_ASSOC) as $l) {
        $cols = implode(', ', array_map(fn($c) => '"' . $c . '"', array_keys($l)));
        $vals = implode(', ', array_map(fn($v) => $v === null ? 'NULL' : (is_int($v) || is_float($v) ? (string)$v : $pdo->quote((string)$v)), array_values($l)));
        $sql .= "INSERT INTO \"$t\" ($cols) VALUES ($vals);\n"; $lignes++;
    }
}
file_put_contents(__DIR__ . '/../src/serveur/gabarit.sql', $sql);
echo "$tables tables, $lignes lignes de départ → mobile/src/serveur/gabarit.sql\n";

// Ménage.
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($tmp, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
foreach ($it as $f) { $f->isDir() ? @rmdir($f->getPathname()) : @unlink($f->getPathname()); }
@rmdir($tmp);

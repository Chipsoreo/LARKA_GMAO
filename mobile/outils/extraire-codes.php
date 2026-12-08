<?php
/**
 * Extrait le catalogue des codes d'erreur de Larka (api/CodesErreur.php) vers
 * mobile/src/serveur/codes-erreur.json : le serveur JavaScript de l'app pose le
 * même « code » que le PHP sur ses réponses d'erreur, et sert « journal_codes ».
 *
 *   php mobile/outils/extraire-codes.php
 *
 * À relancer quand CodesErreur.php change.
 */
$larka = dirname(__DIR__, 2);
require $larka . '/api/CodesErreur.php';
$r = new ReflectionClass('CodesErreur');
$motifs = [];
foreach ($r->getConstant('MOTIFS') as [$code, $motif]) {
    // « /…/i » PHP → source et drapeaux JavaScript (les motifs n'emploient que i).
    if (!preg_match('#^/(.*)/([a-z]*)$#s', $motif, $m)) { fwrite(STDERR, "motif illisible : $code\n"); exit(1); }
    $motifs[] = [$code, $m[1], $m[2]];
}
$sortie = ['_' => 'Généré par mobile/outils/extraire-codes.php depuis api/CodesErreur.php — ne pas modifier à la main.',
           'domaines' => CodesErreur::DOMAINES, 'catalogue' => CodesErreur::catalogue(), 'motifs' => $motifs];
file_put_contents(dirname(__DIR__) . '/src/serveur/codes-erreur.json', json_encode($sortie, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT) . "\n");
echo count($sortie['catalogue']) . ' codes, ' . count($motifs) . " motifs → mobile/src/serveur/codes-erreur.json\n";

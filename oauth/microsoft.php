<?php
// SPDX-FileCopyrightText: © 2025-2026 Mickaël Larcin (Chipsoreo)
// SPDX-License-Identifier: LicenseRef-Larka-Proprietary
//
// This file is part of Larka, proprietary software by Mickaël Larcin.
// All rights reserved. Use is subject to the license terms; copying,
// distribution, modification or reverse-engineering without the author's
// prior written permission is prohibited. See the LICENSE file for details.
require_once __DIR__ . '/../api/config.php';
require_once __DIR__ . '/../api/Database.php';
// Traces de sécurité : les connexions OAuth (réussies ou non) n'étaient pas
// journalisées, alors que la connexion locale l'est (SecurityLog JSONL).
require_once __DIR__ . '/../api/SecurityLog.php';

if (session_status() !== PHP_SESSION_ACTIVE) session_start();
// Log des erreurs OAuth dans un fichier dédié
ini_set('display_errors', '0');
error_reporting(E_ALL);
ini_set('log_errors', '1');
ini_set('error_log', __DIR__ . '/../data/logs/oauth_errors.log');

/* ── Détection mobile ────────────────────────────────────────────────────── */
function isMobileRequest(): bool {
    $ua = $_SERVER['HTTP_USER_AGENT'] ?? '';
    return (bool) preg_match('/Android|iPhone|iPad|iPod|Mobile/i', $ua);
}

/* ── Helper : page popup avec payload JS injecté ─────────────────────────── */
function popupHtml(string $jsPayloadJson): string {
    $safePayload = $jsPayloadJson;
    // CSP stricte à nonce : seul le script de cette page s'exécute (api/Csp.php).
    LarkaCsp::poserPagePhp();
    $nonce = LarkaCsp::nonce();
    return '<!DOCTYPE html>
<html lang="fr"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connexion — Larka</title>
<style>
  *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
  body{font-family:"Segoe UI",system-ui,sans-serif;background:linear-gradient(135deg,#0a1628 0%,#0d2137 50%,#0a1f33 100%);min-height:100vh;display:flex;align-items:center;justify-content:center;color:#e2eaf4;overflow:hidden}
  .bg-waves{position:fixed;inset:0;pointer-events:none;overflow:hidden}
  .bg-waves svg{position:absolute;bottom:-10px;width:100%;opacity:.12}
  .card{position:relative;z-index:10;background:rgba(15,32,56,.82);border:1px solid rgba(72,202,228,.18);backdrop-filter:blur(20px);border-radius:20px;padding:48px 44px 40px;width:360px;text-align:center;box-shadow:0 24px 64px rgba(0,0,0,.5);animation:slideUp .35s cubic-bezier(.16,1,.3,1) both}
  @keyframes slideUp{from{transform:translateY(24px);opacity:0}to{transform:translateY(0);opacity:1}}
  .logo{margin-bottom:28px}.logo svg{width:220px;height:auto;filter:drop-shadow(0 2px 12px rgba(72,202,228,.25))}
  .spinner-wrap{margin:0 auto 24px;width:52px;height:52px;position:relative}
  .spinner{width:52px;height:52px;border:3px solid rgba(72,202,228,.15);border-top-color:#48cae4;border-radius:50%;animation:spin .75s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
  .success-icon{display:none;align-items:center;justify-content:center;width:52px;height:52px;background:rgba(72,202,228,.12);border:2px solid rgba(72,202,228,.4);border-radius:50%;font-size:22px;animation:popIn .3s cubic-bezier(.16,1,.3,1)}
  @keyframes popIn{from{transform:scale(.6);opacity:0}to{transform:scale(1);opacity:1}}
  .state-success .spinner{display:none}.state-success .success-icon{display:flex!important}.state-success .status-title{color:#48cae4}
  .state-error .spinner{border-top-color:#ff6b6b;animation-duration:2s}.state-error .status-title{color:#ff8a8a}
  .status-title{font-size:16px;font-weight:700;color:#e2eaf4;margin-bottom:6px;transition:color .3s}
  .status-sub{font-size:12px;color:rgba(255,255,255,.38);letter-spacing:.3px;min-height:18px;transition:all .3s}
  .progress-bar{margin-top:28px;height:2px;background:rgba(72,202,228,.1);border-radius:2px;overflow:hidden}
  .progress-fill{height:100%;background:linear-gradient(90deg,#0096c7,#48cae4);border-radius:2px;width:0%;animation:progress 4s ease forwards}
  @keyframes progress{to{width:90%}}
</style>
</head><body>
<div class="bg-waves">
  <svg viewBox="0 0 1440 200" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M0,100C200,60 400,140 600,100C800,60 1000,140 1200,100C1320,76 1400,112 1440,100L1440,200L0,200Z" fill="#48cae4"/>
  </svg>
</div>
<div class="card" id="card">
  <div class="logo">
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 100"><text x="170" y="64" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="44" font-weight="800" fill="white" letter-spacing="0.5">Larka</text></svg>
  </div>
  <div class="spinner-wrap" id="spinnerWrap">
    <div class="spinner" id="spinner"></div>
    <div class="success-icon" id="successIcon">&#10003;</div>
  </div>
  <div class="status-title" id="msg">Connexion en cours&hellip;</div>
  <div class="status-sub" id="sub">V&eacute;rification de votre compte Microsoft</div>
  <div class="progress-bar"><div class="progress-fill" id="progressFill"></div></div>
</div>
<script nonce="' . $nonce . '">
(function(){
  var payload = ' . $safePayload . ';
  var attempts=0, maxAttempts=30;
  var card=document.getElementById("card");
  var msgEl=document.getElementById("msg");
  var subEl=document.getElementById("sub");
  function setSuccess(){
    card.classList.add("state-success");
    msgEl.textContent="Connexion r\u00e9ussie !";
    subEl.textContent="Fermeture automatique\u2026";
    var pf=document.getElementById("progressFill");
    pf.style.animation="none";pf.style.width="100%";pf.style.transition="width .3s ease";
  }
  function setError(msg){
    card.classList.add("state-error");
    msgEl.textContent="\u00c9chec de la connexion";
    subEl.textContent=msg||"Une erreur est survenue";
    document.getElementById("progressFill").style.background="#ff6b6b";
  }
  // ⚠️ FIX SÉCURITÉ : on cible explicitement l\'origine de la fenêtre parente
  // (celle de notre app) au lieu de "*". Sans ça, n\'importe quelle page
  // ouverte ensuite dans la fenêtre opener pourrait recevoir les credentials
  // si elle est encore window.opener au moment du send().
  // window.location.origin = origine de cette page popup = même origine que l\'app
  // (les deux servies par PHP sur le même domaine).
  var TARGET_ORIGIN = window.location.origin;
  function send(){
    attempts++;
    if(window.opener&&!window.opener.closed){
      try{
        window.opener.postMessage(payload, TARGET_ORIGIN);
        if(payload.type==="MICROSOFT_LOGIN_SUCCESS") setSuccess();
        else setError(payload.error);
        setTimeout(function(){window.close();},1200);
        return;
      }catch(e){}
    }
    if(attempts<maxAttempts) setTimeout(send,200);
    else{if(window.opener&&!window.opener.closed)window.opener.location.reload();window.close();}
  }
  if(document.readyState==="complete") setTimeout(send,150);
  else window.addEventListener("load",function(){setTimeout(send,150);});
})();
</script>
</body></html>';
}

/* ── Token résultat cross-window ─────────────────────────────────────────── */
function writeOAuthResult(array $user): string {
    $token = bin2hex(random_bytes(24));
    $file  = __DIR__ . '/../data/oauth_result_' . $token . '.json';
    // ⚠️ FIX « connecté avec Microsoft, mais la présence demande de l'être » :
    // ce relais ne transmettait que l'utilisateur. Quand la fenêtre principale
    // ouvre sa session par lui (cookie de la popup non partagé, ou écrasé par
    // une interrogation oauth_check en vol pendant session_regenerate_id —
    // session.use_strict_mode), elle n'avait AUCUN jeton Microsoft : présence,
    // agenda et SharePoint répondaient « reconnectez-vous via Microsoft ».
    // Les jetons voyagent donc avec l'utilisateur (fichier hors web, lisible du
    // seul propriétaire, effacé à la lecture, valable 5 minutes).
    $ms = [];
    foreach (['ms_access_token', 'ms_refresh_token', 'ms_token_expires'] as $k) {
        if (isset($_SESSION[$k])) $ms[$k] = $_SESSION[$k];
    }
    file_put_contents($file, json_encode([
        'user' => $user,
        'ts' => time(),
        'tenant_key' => $_SESSION['tenant_key'] ?? null,
        'ms' => $ms,
    ]), LOCK_EX);
    @chmod($file, 0600);
    return $token;
}

function cleanOldTokens(): void {
    foreach (glob(__DIR__ . '/../data/oauth_result_*.json') as $f) {
        $data = @json_decode(file_get_contents($f), true);
        if (!$data || (time() - ($data['ts'] ?? 0)) > 300) @unlink($f);
    }
}

function closeOk(array $user): void {
    SecurityLog::audit('login_success', [
        'login'          => (string)($user['Login'] ?? ''),
        'role'           => (string)($user['Role'] ?? ''),
        'tenant'         => (string)($_SESSION['tenant_key'] ?? 'default'),
        'oauth_provider' => 'microsoft',
    ]);
    // Nouvel identifiant de session à la connexion (fixation de session), et
    // fin d'une éventuelle bascule super admin sur un autre tenant.
    if (session_status() === PHP_SESSION_ACTIVE) session_regenerate_id(true);
    unset($_SESSION['forced_tenant']);
    $_SESSION['user'] = $user;
    $_SESSION['_authentifie_le'] = time();   // confirmation d'identité récente (Larka Connect)
    session_write_close();

    if (isMobileRequest()) {
        // Sur mobile : redirection directe vers l'appli (pas de popup)
        // On reconstruit l'URL avec l'IP réelle du serveur (pas localhost)
        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        $host   = $_SERVER['HTTP_HOST'] ?? 'localhost';
        // Si le host est localhost, utiliser l'IP réelle
        if (str_starts_with($host, 'localhost')) {
            $realIp = gethostbyname(gethostname());
            $port   = $_SERVER['SERVER_PORT'] ?? '8443';
            $host   = $realIp . ':' . $port;
        }
        $appUrl = $scheme . '://' . $host . '/';
        header('Location: ' . $appUrl);
        exit;
    }

    // Sur PC : flux popup normal
    cleanOldTokens();
    $token   = writeOAuthResult($user);
    $payload = ['type' => 'MICROSOFT_LOGIN_SUCCESS', 'user' => array_merge($user, ['oauth_token' => $token])];
    echo popupHtml(json_encode($payload, JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE));
    exit;
}

function closeError(string $msg): void {
    // Motif tronqué : il peut venir du fournisseur (error_description).
    SecurityLog::audit('login_failure', [
        'reason'         => mb_substr(preg_replace('/[\r\n]+/', ' ', $msg), 0, 160),
        'oauth_provider' => 'microsoft',
    ]);
    $payload = ['type' => 'MICROSOFT_LOGIN_ERROR', 'error' => $msg];
    echo popupHtml(json_encode($payload, JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT));
    exit;
}

/* ── Erreur MS directe ───────────────────────────────────────────────────── */
if (isset($_GET['error'])) {
    // Confirmation d'identité abandonnée (fenêtre fermée, mot de passe refusé) :
    // c'est la fenêtre de confirmation qui répond, pas celle de la connexion.
    if (str_starts_with((string)($_GET['state'] ?? ''), 'ra_')) {
        require_once __DIR__ . '/../api/IdentiteConfirmee.php';
        echo IdentiteConfirmee::page(false, 'Confirmation abandonnée chez Microsoft.');
        exit;
    }
    closeError($_GET['error_description'] ?? $_GET['error']);
}

/* ── Vérification state ──────────────────────────────────────────────────── */
$received  = $_GET['state'] ?? '';
$stateValid = false;
// 1. Vérifier via fichier per-state (pas de race condition)
if ($received) {
    $stateDir = __DIR__ . '/../data/oauth_states';
    $stateFile = $stateDir . '/' . hash('sha256', $received) . '.json';
    if (file_exists($stateFile)) {
        $stateData = json_decode(file_get_contents($stateFile), true);
        @unlink($stateFile);
        if ($stateData && ($stateData['state'] ?? '') === $received && (time() - ($stateData['ts'] ?? 0)) < 600) {
            // Le flux doit avoir été initié depuis CE navigateur (anti login-CSRF).
            $stateValid = oauth_nonce_verifier($stateData['nonce'] ?? null);
            if (!$stateValid) closeError('Sécurité : cette connexion n\'a pas été lancée depuis ce navigateur. Veuillez réessayer.');
        }
    }
    // Nettoyage des vieux fichiers state (>10 min)
    foreach (glob($stateDir . '/*.json') as $f) {
        $d = @json_decode(@file_get_contents($f), true);
        if (!$d || (time() - ($d['ts'] ?? 0)) > 600) @unlink($f);
    }
    // (L'ancien fichier global oauth_state.txt n'est plus accepté : il n'était
    //  lié à aucun navigateur.)
}
// 2. Vérifier via session OAuth normale ou SA
if (!$stateValid && $received === ($_SESSION['oauth_state'] ?? ''))    $stateValid = true;
if (!$stateValid && $received === ($_SESSION['sa_oauth_state'] ?? '')) $stateValid = true;
if (!$received || !$stateValid) {
    closeError('Sécurité : state invalide, veuillez réessayer.');
}
$isSuperAdminOAuth = str_starts_with($received, 'sa_');
oauth_nonce_effacer();
unset($_SESSION['oauth_state'], $_SESSION['sa_oauth_state']);

/* ── Confirmation d'identité (« retaper son mot de passe ») ──────────────────
 * Flux à part, lancé par une session DÉJÀ connectée (api/IdentiteConfirmee.php) :
 * on relit seulement l'adresse vérifiée du compte, sans toucher à la session
 * (ni utilisateur, ni jetons SharePoint/présence de la connexion), puis on pose
 * la confirmation. Son état n'existe que sur le disque : pas de repli session. */
if (str_starts_with($received, 'ra_')) {
    require_once __DIR__ . '/../api/IdentiteConfirmee.php';
    $raRefus = function (string $m) {
        SecurityLog::audit('connect_reauth_failure', ['login' => (string)($_SESSION['user']['Login'] ?? ''), 'oauth_provider' => 'microsoft',
                                                      'reason' => mb_substr($m, 0, 160)]);
        echo IdentiteConfirmee::page(false, $m);
        exit;
    };
    if (!is_array($stateData ?? null) || empty($stateData['reauth'])) $raRefus('Confirmation invalide : recommencez depuis Larka.');
    $code = (string)($_GET['code'] ?? '');
    if ($code === '') $raRefus('Code d\'autorisation manquant.');
    $ch = curl_init('https://login.microsoftonline.com/' . MICROSOFT_TENANT_ID . '/oauth2/v2.0/token');
    curl_setopt_array($ch, [
        CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_SSL_VERIFYPEER => true, CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => ['Content-Type: application/x-www-form-urlencoded'],
        CURLOPT_POSTFIELDS => http_build_query([
            'client_id' => MICROSOFT_CLIENT_ID, 'client_secret' => MICROSOFT_CLIENT_SECRET, 'code' => $code,
            'redirect_uri' => MICROSOFT_REDIRECT_URI, 'grant_type' => 'authorization_code', 'scope' => 'openid profile email User.Read',
        ]),
    ]);
    $raJeton = json_decode((string)curl_exec($ch), true);
    if (!is_array($raJeton) || empty($raJeton['access_token'])) $raRefus('Microsoft n\'a pas confirmé le compte.');
    $ch = curl_init('https://graph.microsoft.com/v1.0/me');
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_SSL_VERIFYPEER => true, CURLOPT_TIMEOUT => 10,
                            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $raJeton['access_token']]]);
    $raProfil = json_decode((string)curl_exec($ch), true);
    $raCourriel = ms_email_verifie($raJeton, is_array($raProfil) ? $raProfil : [], (string)$raJeton['access_token']);
    [$raOk, $raRes] = IdentiteConfirmee::conclure($stateData, 'microsoft', $raCourriel,
                                                  IdentiteConfirmee::revendications((string)($raJeton['id_token'] ?? '')));
    if (!$raOk) $raRefus((string)$raRes);
    SecurityLog::audit('connect_reauth', ['login' => (string)($_SESSION['user']['Login'] ?? ''), 'oauth_provider' => 'microsoft']);
    session_write_close();
    echo IdentiteConfirmee::page(true, 'Vous pouvez revenir à Larka.');
    exit;
}

/* ── Échange code → token ────────────────────────────────────────────────── */
$code = $_GET['code'] ?? '';
if (!$code) closeError('Code d\'autorisation manquant.');

// Utiliser la redirect_uri mobile si elle a été sauvegardée en session
$redirectUri = $_SESSION['oauth_redirect_uri_ms'] ?? MICROSOFT_REDIRECT_URI;
unset($_SESSION['oauth_redirect_uri_ms']);

$scopes = 'openid profile email offline_access User.Read User.ReadBasic.All';
if (defined('SHAREPOINT_ENABLED') && SHAREPOINT_ENABLED) $scopes .= ' Files.Read.All Sites.Read.All';
// ⚠️ Attention : les scopes présence/agenda étaient demandés à l'AUTORISATION
// (api/routes/auth.php) et au REFRESH (api/routes/sharepoint.php), mais PAS ici,
// à l'échange code → token. Or le endpoint v2.0 émet un token portant EXACTEMENT
// les scopes demandés à la rédemption : le token du login n'avait donc jamais
// Presence.Read.All, et Graph répondait 403 → « Statut indisponible », alors même
// que le consentement admin Azure était bien accordé. Cette ligne doit rester
// alignée avec celle de auth.php.
if (defined('PLANS_PRESENCE_ENABLED') && PLANS_PRESENCE_ENABLED) $scopes .= ' Presence.Read.All Calendars.Read.Shared';

$ch = curl_init('https://login.microsoftonline.com/' . MICROSOFT_TENANT_ID . '/oauth2/v2.0/token');
curl_setopt_array($ch, [
    CURLOPT_POST           => true,
    CURLOPT_POSTFIELDS     => http_build_query([
        'client_id'     => MICROSOFT_CLIENT_ID,
        'client_secret' => MICROSOFT_CLIENT_SECRET,
        'code'          => $code,
        'redirect_uri'  => $redirectUri,
        'grant_type'    => 'authorization_code',
        'scope'         => $scopes,
    ]),
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER     => ['Content-Type: application/x-www-form-urlencoded'],
    CURLOPT_SSL_VERIFYPEER => true,
    CURLOPT_TIMEOUT        => 15,
]);
$resp    = curl_exec($ch);
$curlErr = curl_error($ch);
$httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);

if ($curlErr) closeError('Erreur réseau : ' . $curlErr);
$token = json_decode($resp, true);
if ($httpCode !== 200 || empty($token['access_token'])) {
    closeError($token['error_description'] ?? $token['error'] ?? 'Erreur token HTTP ' . $httpCode);
}

/* ── Profil Microsoft Graph ──────────────────────────────────────────────── */
$accessToken = $token['access_token'];

// Stocker le token pour les appels SharePoint ultérieurs
$_SESSION['ms_access_token']  = $accessToken;
$_SESSION['ms_refresh_token'] = $token['refresh_token'] ?? '';
$_SESSION['ms_token_expires'] = time() + ($token['expires_in'] ?? 3600);

$ch = curl_init('https://graph.microsoft.com/v1.0/me');
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $accessToken],
    CURLOPT_SSL_VERIFYPEER => true,
    CURLOPT_TIMEOUT        => 10,
]);
$profile = json_decode(curl_exec($ch), true);
if (!is_array($profile)) $profile = [];

/* ── Adresse VÉRIFIÉE du compte ──────────────────────────────────────────────
 * ⚠️ FIX SÉCURITÉ (« nOAuth ») : l'adresse retenue était `mail`, sinon
 * `userPrincipalName`. Or l'application accepte par défaut les comptes de
 * N'IMPORTE QUELLE organisation Microsoft (tenant « common »), et `mail` est
 * un attribut que l'administrateur d'une organisation — la sienne, créée en
 * cinq minutes — peut renseigner librement, sans aucune preuve de propriété
 * de l'adresse. Il suffisait d'y inscrire l'adresse d'un agent (ou d'un super
 * administrateur) pour se connecter sous son identité.
 *
 * Désormais :
 *   • compte personnel (Outlook.com, Hotmail…) : seul l'identifiant de
 *     connexion compte — Microsoft en a vérifié la propriété ;
 *   • compte professionnel : `mail` n'est retenu que si son domaine fait
 *     partie des domaines VÉRIFIÉS de l'organisation du compte (Graph
 *     /organization, accessible avec User.Read) ; sinon le UPN, dont le
 *     domaine est lui-même nécessairement vérifié ; à défaut, refus.
 */
function ms_claims_id_token(string $jwt): array {
    $p = explode('.', $jwt);
    if (count($p) < 2) return [];
    $b = strtr($p[1], '-_', '+/');
    $b .= str_repeat('=', (4 - strlen($b) % 4) % 4);
    $c = json_decode((string)base64_decode($b), true);
    return is_array($c) ? $c : [];
}
function ms_email_verifie(array $token, array $profile, string $accessToken): string {
    $mail = trim((string)($profile['mail'] ?? ''));
    $upn  = trim((string)($profile['userPrincipalName'] ?? ''));
    $dom  = static fn(string $e): string => strtolower((string)substr((string)strrchr($e, '@'), 1));
    // Comptes invités (« …#EXT#@… ») : identité d'une autre organisation.
    if (stripos($upn, '#ext#') !== false) $upn = '';

    // Les jetons sont reçus directement de login.microsoftonline.com (TLS) :
    // lire les revendications de l'id_token suffit, sans revérifier la signature.
    $claims = ms_claims_id_token((string)($token['id_token'] ?? ''));
    $tid = strtolower((string)($claims['tid'] ?? ''));

    // Application restreinte à UNE organisation (tenant_id = GUID ou domaine,
    // ni « common », ni « organizations », ni « consumers ») : seuls les
    // comptes de son propre annuaire peuvent se connecter, et c'est elle qui
    // en tient l'attribut `mail` — y compris pour ses invités (#EXT#), dont
    // le UPN n'est pas une adresse. Le risque visé plus haut (un annuaire
    // étranger qui déclare l'adresse de son choix) n'existe pas : on garde le
    // comportement d'origine.
    $tenantConf = strtolower(trim((string)(defined('MICROSOFT_TENANT_ID') ? MICROSOFT_TENANT_ID : 'common')));
    if (!in_array($tenantConf, ['', 'common', 'organizations', 'consumers'], true)) {
        $estGuid = (bool)preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $tenantConf);
        if ($estGuid && $tid !== '' && $tid !== $tenantConf) return '';
        $upnBrut = trim((string)($profile['userPrincipalName'] ?? ''));
        return $mail !== '' ? $mail : (stripos($upnBrut, '#ext#') === false ? $upnBrut : '');
    }
    if ($tid === '9188040d-6c67-4c5b-b112-36a304b66dad') {     // comptes personnels Microsoft
        return str_contains($upn, '@') ? $upn : '';
    }

    $ch = curl_init('https://graph.microsoft.com/v1.0/organization?$select=verifiedDomains');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $accessToken],
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_TIMEOUT        => 10,
    ]);
    $rep  = json_decode((string)curl_exec($ch), true);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $verifies = [];
    if ($code === 200 && is_array($rep['value'] ?? null)) {
        foreach ($rep['value'] as $org) {
            foreach (($org['verifiedDomains'] ?? []) as $d) {
                if (!empty($d['name'])) $verifies[] = strtolower((string)$d['name']);
            }
        }
    }
    if (!$verifies) {
        error_log('[OAuth MS] domaines vérifiés introuvables (HTTP ' . $code . ') — connexion refusée.');
        return '';
    }
    if ($mail !== '' && in_array($dom($mail), $verifies, true)) return $mail;
    if ($upn  !== '' && in_array($dom($upn),  $verifies, true)) return $upn;
    return '';
}

$email  = ms_email_verifie($token, $profile, $accessToken);
$prenom = $profile['givenName']  ?? '';
$nom    = $profile['surname']    ?? '';
$msId   = $profile['id']         ?? '';
$telMobile = $profile['mobilePhone'] ?? '';
$telPro    = $profile['businessPhones'][0] ?? '';
$service= $profile['department'] ?? '';
$poste  = $profile['jobTitle']   ?? '';
$officeLocation = $profile['officeLocation'] ?? '';
$companyName    = $profile['companyName']    ?? '';

if (!$email) closeError('Adresse email introuvable ou non vérifiée pour ce compte Microsoft.');

/* ── Photo de profil Microsoft Graph (96×96) ────────────────────────────── */
$photoUrl = '';
try {
    // Demander la version 96x96 pour limiter la taille en DB
    $ch = curl_init('https://graph.microsoft.com/v1.0/me/photos/96x96/$value');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $accessToken],
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_TIMEOUT        => 10,
    ]);
    $photoData = curl_exec($ch);
    $photoHttpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $photoContentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);

    // Fallback vers la photo par défaut si 96x96 non disponible
    if ($photoHttpCode !== 200) {
        $ch = curl_init('https://graph.microsoft.com/v1.0/me/photo/$value');
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $accessToken],
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_TIMEOUT        => 10,
        ]);
        $photoData = curl_exec($ch);
        $photoHttpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $photoContentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
    }

    // Max 500KB en binaire pour ne pas surcharger la DB
    if ($photoHttpCode === 200 && $photoData && strlen($photoData) > 100 && strlen($photoData) < 512000) {
        $mimeType = $photoContentType ?: 'image/jpeg';
        $photoUrl = 'data:' . $mimeType . ';base64,' . base64_encode($photoData);
    }
} catch (\Exception $e) {
    error_log('MS photo error: ' . $e->getMessage());
}

/* ── Manager (responsable hiérarchique) ─────────────────────────────────── */
$managerName = '';
try {
    $ch = curl_init('https://graph.microsoft.com/v1.0/me/manager');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $accessToken],
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_TIMEOUT        => 10,
    ]);
    $managerResp = curl_exec($ch);
    $managerCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);

    if ($managerCode === 200) {
        $manager = json_decode($managerResp, true);
        $managerName = trim(($manager['givenName'] ?? '') . ' ' . ($manager['surname'] ?? ''));
        if (!$managerName || $managerName === ' ') {
            $managerName = $manager['displayName'] ?? '';
        }
    }
} catch (\Exception $e) {
    error_log('MS manager error: ' . $e->getMessage());
}

/* ── Super Admin OAuth ─────────────────────────────────────────────────────
 * ⚠️ FIX SÉCURITÉ (CRITIQUE) — Contournement d'authentification super-admin.
 *
 * AVANT : ce callback renvoyait l'email VÉRIFIÉ au navigateur, qui le
 * re-soumettait à `superadmin_oauth_check`. Ce dernier accordait la session
 * SA sur la seule foi de cet email. Résultat : n'importe qui pouvait POSTer
 * l'email d'un super-admin autorisé (souvent connu — le défaut est même
 * « admin@gmao.local » en dur) et obtenir une session super-admin complète,
 * sans jamais s'authentifier auprès de Microsoft.
 *
 * APRÈS : la session super-admin est établie ICI, CÔTÉ SERVEUR, à partir de
 * l'email réellement vérifié par Microsoft — jamais d'un email fourni par le
 * client. Un jeton à usage unique (écrit par le serveur) sert de repli
 * cross-window ; il porte l'email vérifié, le client ne fournit que le jeton.
 */
if ($isSuperAdminOAuth) {
    require_once __DIR__ . '/../api/TenantResolver.php';

    // Vérifier CÔTÉ SERVEUR que l'email vérifié par Microsoft est bien autorisé.
    $emailLc = strtolower(trim($email));
    $authorized = false;
    foreach (TenantResolver::getSuperAdminEmails() as $allowed) {
        if (strtolower(trim((string)$allowed)) === $emailLc) { $authorized = true; break; }
    }
    if (!$authorized) {
        SecurityLog::audit('sa_login_failure', [
            'login' => $email, 'oauth_provider' => 'microsoft', 'reason' => 'email_non_autorise',
        ]);
        closeError("Cet email n'est pas autorisé comme super administrateur.");
    }

    // Établir la session SA (le popup partage le cookie de session de l'app —
    // même origine — donc la fenêtre parente verra immédiatement la session).
    session_regenerate_id(true);
    $_SESSION['superadmin'] = [
        'login'         => $email,
        'authenticated' => true,
        'provider'      => 'microsoft',
        'ts'            => time(),
    ];
    SecurityLog::audit('sa_login_success', ['login' => $email, 'oauth_provider' => 'microsoft']);

    // Jeton à usage unique (repli robuste, calqué sur oauth_result_*.json).
    // Il contient l'email VÉRIFIÉ côté serveur ; jamais fourni par le client.
    $saToken = bin2hex(random_bytes(24));
    @file_put_contents(
        __DIR__ . '/../data/sa_oauth_result_' . $saToken . '.json',
        json_encode(['email' => $email, 'ts' => time()])
    );
    session_write_close();

    // On ne renvoie PLUS l'email au client — uniquement le jeton opaque.
    $payload = ['type' => 'MICROSOFT_LOGIN_SUCCESS', 'sa_token' => $saToken];
    echo popupHtml(json_encode($payload, JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE));
    exit;
}

/* ── Résolution multi-tenant par domaine email ─────────────────────────── */
// ⚠️ FIX SÉCURITÉ : même logique que la connexion locale (tenants désactivés
// exclus, y compris le joker) ; plus de repli silencieux sur la base par
// défaut quand la configuration du tenant est illisible ; et tenant_key n'est
// écrit en session qu'une fois le compte accepté.
require_once __DIR__ . '/../api/TenantResolver.php';
$_tenantDbCfg = null;
$tenantKey = null;
if (TenantResolver::isMultiTenant()) {
    $res = TenantResolver::tenantPourConnexion($email, false);
    if ($res['erreur']) closeError($res['erreur']);
    $tenantKey = $res['cle'];
    $_tenantDbCfg = TenantResolver::getDbConfigForTenant($tenantKey);
    if (!$_tenantDbCfg) closeError('Configuration de l\'organisation indisponible. Contactez l\'administrateur.');
}

/* ── Vérification domaine ────────────────────────────────────────────────── */
// (domaines de la Configuration ET acces.domaine_email_autorise de config.json)
$db = $_tenantDbCfg ? new Database($_tenantDbCfg) : new Database();
if (!$db->isEmailDomainAllowed($email)) {
    $domain = strtolower(substr(strrchr($email, '@'), 1));
    closeError("Le domaine @{$domain} n'est pas autorisé.");
}


/* ── Inscription ouverte ? ───────────────────────────────────────────────────
 * ⚠️ FIX SÉCURITÉ : sans liste de domaines (mono-tenant), TOUT compte Microsoft
 * vérifié se créait un accès Demandeur. Les comptes existants se connectent
 * toujours ; la création exige une liste de domaines, ou le choix explicite
 * acces.oauth_inscription_libre = true dans config.json. */
if (!TenantResolver::isMultiTenant() && !$db->domainesOAuthConfigures()
    && !(bool)(cfg('acces', 'oauth_inscription_libre') ?? false)
    && !$db->loginExiste($email)) {
    closeError("Aucun compte Larka pour cette adresse. Demandez à l'administrateur de vous créer un accès.");
}

/* ── Création / récupération utilisateur ─────────────────────────────────── */
$user = $db->findOrCreateMicrosoftUser($email, $prenom, $nom, $msId, $telMobile, $telPro, $service, $poste, $photoUrl, $officeLocation, $companyName, $managerName);
if (!$user) closeError('Compte désactivé ou erreur lors de la création.');

if ($tenantKey) $_SESSION['tenant_key'] = $tenantKey;
closeOk($user);

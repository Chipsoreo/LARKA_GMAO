// Larka mobile — greffon « LarkaReseau » : sockets TCP (TLS compris) et UDP (diffusion
// comprise) pour Larka Connect, qui interroge depuis le téléphone les équipements du
// réseau de l'entreprise (Modbus TCP, BACnet/IP, MQTT, API REST…).
//
// Appelé par le serveur JavaScript de l'app (worker), par l'intermédiaire de la page
// (src/pont.js, src/serveur/connect/reseau-pont.js). Octets en base64. Les données reçues
// partent en événements « tcp » ({id, octets} puis {id, ferme}) et « udp » ({id, hote, port,
// octets} ou {id, erreur: "refus"}). Codes d'erreur : refus, delai, route, nom, tls, erreur.
//
// Greffon local de l'app (mobile/natif/larka-reseau), branché par « npx cap sync ».
package app.larka.reseau;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.NoRouteToHostException;
import java.net.PortUnreachableException;
import java.net.Proxy;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

@CapacitorPlugin(name = "LarkaReseau")
public class ReseauPlugin extends Plugin {
    private final ExecutorService taches = Executors.newCachedThreadPool();
    private final Map<Integer, Socket> tcp = new ConcurrentHashMap<>();
    private final Map<Integer, DatagramSocket> udp = new ConcurrentHashMap<>();
    private final AtomicInteger suivant = new AtomicInteger(1);
    private WifiManager.MulticastLock verrouDiffusion;
    private int diffusions = 0;

    private static String b64(byte[] o, int n) { return Base64.encodeToString(o, 0, n, Base64.NO_WRAP); }
    private static byte[] deB64(String t) { return t == null ? new byte[0] : Base64.decode(t, Base64.DEFAULT); }

    /** Code d'erreur commun avec le banc d'essai (reseau-node.js). */
    private static String code(Throwable e) {
        if (e instanceof UnknownHostException) return "nom";
        if (e instanceof SocketTimeoutException) return "delai";
        if (e instanceof NoRouteToHostException) return "route";
        if (e instanceof ConnectException) {
            String m = String.valueOf(e.getMessage());
            if (m.contains("ENETUNREACH") || m.contains("EHOSTUNREACH")) return "route";
            if (m.contains("ETIMEDOUT")) return "delai";
            return "refus";
        }
        if (e instanceof PortUnreachableException) return "refus";
        if (e instanceof SSLException) return "tls";
        return "erreur";
    }
    private static void refuser(PluginCall call, Throwable e) {
        String m = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
        call.reject(m, code(e));
    }

    /** Certificats acceptés sans vérification (équipements à certificat auto-signé), à la demande. */
    private static SSLSocketFactory fabriqueConfiante() throws Exception {
        TrustManager[] tous = new TrustManager[]{ new X509TrustManager() {
            public void checkClientTrusted(X509Certificate[] c, String t) {}
            public void checkServerTrusted(X509Certificate[] c, String t) {}
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        }};
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, tous, new SecureRandom());
        return ctx.getSocketFactory();
    }

    // ── TCP ──────────────────────────────────────────────────────────────────
    /**
     * Ouvre une adresse dans le navigateur du système (téléchargement de la mise à jour de l'app :
     * Android propose ensuite de l'installer). Seulement http(s).
     */
    @PluginMethod
    public void ouvrirLien(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) { call.reject("Adresse invalide"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) { call.reject("Aucun navigateur pour ouvrir le lien : " + e.getMessage()); }
    }

    @PluginMethod
    public void tcpOuvrir(final PluginCall call) {
        final String hote = call.getString("hote", "");
        final int port = call.getInt("port", 0);
        final int delai = Math.max(100, call.getInt("delai", 3000));
        final boolean tls = Boolean.TRUE.equals(call.getBoolean("tls", false));
        final boolean ignorer = Boolean.TRUE.equals(call.getBoolean("ignorerCertificat", false));
        taches.execute(() -> {
            Socket s = null;
            try {
                InetAddress adresse = InetAddress.getByName(hote);
                Socket brut = new Socket(Proxy.NO_PROXY);          // équipements internes : jamais par un mandataire
                s = brut;
                brut.connect(new InetSocketAddress(adresse, port), delai);
                brut.setTcpNoDelay(true);
                if (tls) {
                    SSLSocketFactory f = ignorer ? fabriqueConfiante() : (SSLSocketFactory) SSLSocketFactory.getDefault();
                    SSLSocket ss = (SSLSocket) f.createSocket(brut, hote, port, true);
                    s = ss;
                    ss.setSoTimeout(delai);
                    ss.startHandshake();
                    ss.setSoTimeout(0);
                    if (!ignorer && !HttpsURLConnection.getDefaultHostnameVerifier().verify(hote, ss.getSession())) {
                        throw new SSLException("certificat qui ne correspond pas à " + hote);
                    }
                }
                final int id = suivant.getAndIncrement();
                final Socket ouverte = s;
                tcp.put(id, ouverte);
                JSObject r = new JSObject();
                r.put("id", id);
                call.resolve(r);
                taches.execute(() -> lire(id, ouverte));
            } catch (Throwable e) {
                if (s != null) try { s.close(); } catch (Exception ignore) { }
                refuser(call, e);
            }
        });
    }

    private void lire(int id, Socket s) {
        byte[] tampon = new byte[8192];
        try {
            InputStream in = s.getInputStream();
            int n;
            while ((n = in.read(tampon)) > 0) {
                JSObject d = new JSObject();
                d.put("id", id);
                d.put("octets", b64(tampon, n));
                notifyListeners("tcp", d);
            }
        } catch (Exception ignore) {
            // fermée de ce côté ou coupée par l'équipement
        } finally {
            tcp.remove(id);
            try { s.close(); } catch (Exception ignore) { }
            JSObject d = new JSObject();
            d.put("id", id);
            d.put("ferme", true);
            notifyListeners("tcp", d);
        }
    }

    @PluginMethod
    public void tcpEcrire(final PluginCall call) {
        final Socket s = tcp.get(call.getInt("id", 0));
        final byte[] o = deB64(call.getString("octets", ""));
        if (s == null) { call.reject("connexion fermée", "refus"); return; }
        taches.execute(() -> {
            try {
                OutputStream out = s.getOutputStream();
                out.write(o);
                out.flush();
                call.resolve();
            } catch (Throwable e) { refuser(call, e); }
        });
    }

    @PluginMethod
    public void tcpFermer(PluginCall call) {
        Socket s = tcp.remove(call.getInt("id", 0));
        if (s != null) try { s.close(); } catch (Exception ignore) { }
        call.resolve();
    }

    // ── UDP ──────────────────────────────────────────────────────────────────
    @PluginMethod
    public void udpOuvrir(final PluginCall call) {
        final String hote = call.getString("hote", null);
        final int port = call.getInt("port", 0);
        final boolean diffusion = Boolean.TRUE.equals(call.getBoolean("diffusion", false));
        taches.execute(() -> {
            try {
                DatagramSocket ds = new DatagramSocket();
                if (diffusion) { ds.setBroadcast(true); prendreVerrouDiffusion(); }
                // Socket « connectée » : seules les réponses de cet équipement arrivent, et un port fermé se signale.
                if (hote != null && !hote.isEmpty()) ds.connect(InetAddress.getByName(hote), port);
                final int id = suivant.getAndIncrement();
                udp.put(id, ds);
                JSObject r = new JSObject();
                r.put("id", id);
                call.resolve(r);
                taches.execute(() -> recevoir(id, ds, diffusion));
            } catch (Throwable e) { refuser(call, e); }
        });
    }

    private void recevoir(int id, DatagramSocket ds, boolean diffusion) {
        byte[] tampon = new byte[2048];
        try {
            while (!ds.isClosed()) {
                DatagramPacket p = new DatagramPacket(tampon, tampon.length);
                try {
                    ds.receive(p);
                } catch (PortUnreachableException e) {
                    JSObject d = new JSObject();
                    d.put("id", id);
                    d.put("erreur", "refus");
                    notifyListeners("udp", d);
                    continue;
                }
                JSObject d = new JSObject();
                d.put("id", id);
                d.put("hote", p.getAddress().getHostAddress());
                d.put("port", p.getPort());
                d.put("octets", b64(p.getData(), p.getLength()));
                notifyListeners("udp", d);
            }
        } catch (Exception ignore) {
            // socket fermée
        } finally {
            udp.remove(id);
            if (diffusion) rendreVerrouDiffusion();
        }
    }

    @PluginMethod
    public void udpEnvoyer(final PluginCall call) {
        final DatagramSocket ds = udp.get(call.getInt("id", 0));
        final String hote = call.getString("hote", null);
        final int port = call.getInt("port", 0);
        final byte[] o = deB64(call.getString("octets", ""));
        if (ds == null) { call.reject("socket fermée", "erreur"); return; }
        taches.execute(() -> {
            try {
                DatagramPacket p = (hote == null || hote.isEmpty())
                    ? new DatagramPacket(o, o.length)
                    : new DatagramPacket(o, o.length, InetAddress.getByName(hote), port);
                ds.send(p);
                call.resolve();
            } catch (Throwable e) { refuser(call, e); }
        });
    }

    @PluginMethod
    public void udpFermer(PluginCall call) {
        DatagramSocket ds = udp.remove(call.getInt("id", 0));
        if (ds != null) ds.close();
        call.resolve();
    }

    /** Le Wi-Fi d'Android filtre les paquets de diffusion reçus tant qu'aucune appli ne les demande. */
    private synchronized void prendreVerrouDiffusion() {
        try {
            if (verrouDiffusion == null) {
                WifiManager w = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (w == null) return;
                verrouDiffusion = w.createMulticastLock("larka-connect");
                verrouDiffusion.setReferenceCounted(false);
            }
            if (diffusions++ == 0) verrouDiffusion.acquire();
        } catch (Exception ignore) { /* sans verrou : les réponses adressées arrivent quand même */ }
    }
    private synchronized void rendreVerrouDiffusion() {
        try {
            if (diffusions > 0 && --diffusions == 0 && verrouDiffusion != null) verrouDiffusion.release();
        } catch (Exception ignore) { }
    }

    // ── Réseau du téléphone ──────────────────────────────────────────────────
    @PluginMethod
    public void interfaces(final PluginCall call) {
        taches.execute(() -> {
            JSArray liste = new JSArray();
            try {
                for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    if (!ni.isUp() || ni.isLoopback()) continue;
                    for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                        if (!(ia.getAddress() instanceof Inet4Address)) continue;
                        int n = ia.getNetworkPrefixLength();
                        long m = n <= 0 ? 0 : (0xFFFFFFFFL << (32 - n)) & 0xFFFFFFFFL;
                        JSObject x = new JSObject();
                        x.put("adresse", ia.getAddress().getHostAddress());
                        x.put("masque", ((m >> 24) & 255) + "." + ((m >> 16) & 255) + "." + ((m >> 8) & 255) + "." + (m & 255));
                        x.put("nom", ni.getName());
                        liste.put(x);
                    }
                }
            } catch (Exception ignore) { }
            JSObject r = new JSObject();
            r.put("liste", liste);
            call.resolve(r);
        });
    }

    @PluginMethod
    public void resoudre(final PluginCall call) {
        final String nom = call.getString("nom", "");
        taches.execute(() -> {
            try {
                String trouvee = null;
                for (InetAddress a : InetAddress.getAllByName(nom)) {
                    if (a instanceof Inet4Address) { trouvee = a.getHostAddress(); break; }
                    if (trouvee == null) trouvee = a.getHostAddress();
                }
                JSObject r = new JSObject();
                r.put("adresse", trouvee);
                call.resolve(r);
            } catch (Throwable e) { refuser(call, e); }
        });
    }

    @Override
    protected void handleOnDestroy() {
        for (Socket s : tcp.values()) try { s.close(); } catch (Exception ignore) { }
        for (DatagramSocket ds : udp.values()) ds.close();
        tcp.clear();
        udp.clear();
        taches.shutdownNow();
    }
}

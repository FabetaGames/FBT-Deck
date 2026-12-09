package com.fabetagames.fbtdeck;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.DhcpInfo;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

/**
 * App do FBT Deck: uma WebView em tela cheia que mostra a mesma interface do navegador,
 * mais o que só um app nativo faz bem: achar o PC sozinho na rede, manter a tela ligada,
 * vibração confiável e tela cheia imersiva.
 */
public class MainActivity extends Activity {
    private static final String LAUNCHER = "file:///android_asset/launcher.html";
    private static final String PREFS = "fbtdeck";
    private static final String KEY_SERVER = "server";
    private static final int DISCOVERY_PORT = 3901;

    private WebView web;
    private SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 28) {
            w.getAttributes().layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }

        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setHapticFeedbackEnabled(false);
        web.addJavascriptInterface(new Bridge(), "FBTDeckApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return false; // tudo abre dentro do app
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && !req.getUrl().toString().startsWith("file:")) {
                    openLauncher("Não foi possível conectar a " + req.getUrl().getHost() + ". O FBT Deck está aberto no PC?");
                }
            }
        });
        setContentView(web);
        immersive();

        String last = prefs.getString(KEY_SERVER, null);
        if (last != null) web.loadUrl(last);
        else openLauncher(null);
    }

    private void openLauncher(String error) {
        String url = LAUNCHER;
        if (error != null) url += "#erro=" + Uri.encode(error);
        web.loadUrl(url);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) immersive();
    }

    @SuppressWarnings("deprecation")
    private void immersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        String url = web.getUrl();
        if (url != null && !url.startsWith(LAUNCHER)) openLauncher(null);
        else super.onBackPressed();
    }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onPause() { web.onPause(); super.onPause(); }

    @Override
    protected void onDestroy() { web.destroy(); super.onDestroy(); }

    // ---------------- descoberta na rede ----------------

    /** Manda "FBTDECK_DISCOVER" por broadcast UDP e junta as respostas por 1,5 s. */
    private JSONArray discover() {
        JSONArray out = new JSONArray();
        Set<String> seen = new HashSet<>();
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        WifiManager.MulticastLock lock = null;
        try {
            if (wifi != null) {
                lock = wifi.createMulticastLock("fbtdeck");
                lock.acquire();
            }
            DatagramSocket sock = new DatagramSocket();
            sock.setBroadcast(true);
            sock.setSoTimeout(250);
            byte[] msg = "FBTDECK_DISCOVER".getBytes(StandardCharsets.UTF_8);
            Set<InetAddress> targets = new HashSet<>();
            targets.add(InetAddress.getByName("255.255.255.255"));
            InetAddress subnet = subnetBroadcast(wifi);
            if (subnet != null) targets.add(subnet);

            long end = System.currentTimeMillis() + 1500;
            long nextSend = 0;
            byte[] buf = new byte[1024];
            while (System.currentTimeMillis() < end) {
                if (System.currentTimeMillis() >= nextSend) { // reenvia algumas vezes (UDP pode perder pacotes)
                    for (InetAddress t : targets) {
                        try { sock.send(new DatagramPacket(msg, msg.length, t, DISCOVERY_PORT)); } catch (Exception ignored) { }
                    }
                    nextSend = System.currentTimeMillis() + 500;
                }
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                try {
                    sock.receive(p);
                } catch (SocketTimeoutException e) {
                    continue;
                }
                try {
                    JSONObject j = new JSONObject(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                    if (!"fbtdeck".equals(j.optString("app"))) continue;
                    String host = p.getAddress().getHostAddress();
                    int port = j.optInt("port", 3900);
                    if (!seen.add(host + ":" + port)) continue;
                    JSONObject o = new JSONObject();
                    o.put("name", j.optString("name", host));
                    o.put("host", host);
                    o.put("port", port);
                    out.put(o);
                } catch (Exception ignored) { }
            }
            sock.close();
        } catch (Exception ignored) {
        } finally {
            if (lock != null && lock.isHeld()) lock.release();
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private static InetAddress subnetBroadcast(WifiManager wifi) {
        try {
            if (wifi == null) return null;
            DhcpInfo d = wifi.getDhcpInfo();
            if (d == null || d.ipAddress == 0) return null;
            int b = (d.ipAddress & d.netmask) | ~d.netmask;
            byte[] q = new byte[4];
            for (int k = 0; k < 4; k++) q[k] = (byte) ((b >> (k * 8)) & 0xFF);
            return InetAddress.getByAddress(q);
        } catch (Exception e) {
            return null;
        }
    }

    // ---------------- ponte com o JavaScript ----------------

    private class Bridge {
        @JavascriptInterface
        public void discover() {
            new Thread(() -> {
                final String json = MainActivity.this.discover().toString();
                main.post(() -> web.evaluateJavascript("window.onDiscover && window.onDiscover(" + json + ")", null));
            }).start();
        }

        /** Abre a interface servida pelo PC e lembra dele para a próxima vez. */
        @JavascriptInterface
        public void connect(String host, int port) {
            if (host == null || !host.matches("[A-Za-z0-9.\\-:\\[\\]]+") || port <= 0 || port > 65535) return;
            final String url = "http://" + host + ":" + port + "/";
            prefs.edit().putString(KEY_SERVER, url).apply();
            main.post(() -> web.loadUrl(url));
        }

        @JavascriptInterface
        public String lastServer() {
            return prefs.getString(KEY_SERVER, "");
        }

        @JavascriptInterface
        public void forget() {
            prefs.edit().remove(KEY_SERVER).apply();
        }

        @JavascriptInterface
        public void openLauncher() {
            main.post(() -> MainActivity.this.openLauncher(null));
        }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public void vibrate(int ms) {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            ms = Math.max(1, Math.min(ms, 500));
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
            else v.vibrate(ms);
        }
    }
}

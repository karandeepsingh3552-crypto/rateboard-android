package com.lokidom.rateboard;

import android.annotation.SuppressLint;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Runs in the background while checking is on. It holds two hidden browsers:
 * "engine" runs Rate Board's logic (engine.js), "shop" opens one product page at a time.
 */
public class CheckerService extends Service {
    static final String TAG = "RateBoard";
    static final String DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    static CheckerService instance;
    static final List<String> pending = new ArrayList<>();

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView engine, shop;
    private boolean engineReady;
    private PowerManager.WakeLock wake;
    private String extractJs;
    private String token, params;
    private int injections, shopUses;
    private boolean pageLoading;
    private long lastNote;

    public static void start(Context c) {
        Store.set(c, "checking", "true");
        Intent i = new Intent(c, CheckerService.class);
        c.startForegroundService(i);
    }

    public static void stop(Context c) {
        Store.set(c, "checking", "false");
        c.stopService(new Intent(c, CheckerService.class));
    }

    /** a command from the screen (check now, settings changed, test alarm) */
    public static void command(Context c, String json) {
        CheckerService s = instance;
        if (s != null && s.engineReady) {
            s.main.post(() -> s.js("engineCommand(" + JSONObject.quote(json) + ")"));
        } else {
            synchronized (pending) { pending.add(json); }
            if (Store.flag(c, "checking", true)) start(c);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        Notifier.channels(this);
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(Notifier.RUNNING_ID, Notifier.running(this, "Starting"), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(Notifier.RUNNING_ID, Notifier.running(this, "Starting"));
        }
        PowerManager pm = getSystemService(PowerManager.class);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RateBoard:checking");
        wake.setReferenceCounted(false);
        wake.acquire();
        extractJs = Web.read(this, "extract.js");
        setupEngine();
        newShop();
        main.postDelayed(ticker, 4000);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;    // Android restarts it if it ever has to stop it
    }

    @Override
    public void onDestroy() {
        instance = null;
        main.removeCallbacksAndMessages(null);
        if (engine != null) engine.destroy();
        if (shop != null) shop.destroy();
        if (wake != null && wake.isHeld()) wake.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            if (engineReady) js("tick()");
            if (System.currentTimeMillis() - Updater.lastCheck > 6 * 60 * 60 * 1000L) Updater.check(CheckerService.this, true);
            main.postDelayed(this, 3000);
        }
    };

    private void js(String code) {
        if (engine != null) engine.evaluateJavascript(code, null);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupEngine() {
        engine = new WebView(this);
        WebSettings s = engine.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        engine.addJavascriptInterface(new Bridge(this, null), "Android");
        engine.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                return Web.serve(CheckerService.this, req.getUrl().toString());
            }

            @Override public void onPageFinished(WebView v, String url) {
                engineReady = true;
                List<String> todo;
                synchronized (pending) { todo = new ArrayList<>(pending); pending.clear(); }
                for (String c : todo) js("engineCommand(" + JSONObject.quote(c) + ")");
            }
        });
        engine.layout(0, 0, 400, 400);
        engine.loadUrl(Web.BASE + "engine.html");
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void newShop() {
        if (shop != null) shop.destroy();
        shopUses = 0;
        shop = new WebView(this);
        WebSettings s = shop.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUserAgentString(DESKTOP_UA);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setBlockNetworkImage(true);          // faster and less mobile data
        s.setMediaPlaybackRequiresUserGesture(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(shop, true);
        // the shop page can only hand back a result for the page it was asked to read
        shop.addJavascriptInterface(new Object() {
            @JavascriptInterface public void result(String t, String json) { deliver(t, json); }
        }, "RBX");
        shop.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView v, String url, Bitmap fav) { pageLoading = true; }

            @Override public void onPageFinished(WebView v, String url) {
                if (!pageLoading) return;
                pageLoading = false;
                final String t = token;
                if (t == null || injections >= 3) return;
                injections++;
                main.postDelayed(() -> {
                    if (t.equals(token)) shop.evaluateJavascript("(" + extractJs + ")(" + params + ")", null);
                }, 2500);
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && token != null) {
                    deliver(token, "{\"error\":" + JSONObject.quote("net::" + err.getDescription()) + "}");
                }
            }
        });
        shop.layout(0, 0, 1366, 900);
    }

    /** start the newest downloaded pages, once no page is being read */
    void reloadEngineSoon() {
        main.post(new Runnable() {
            @Override public void run() {
                if (engine == null) return;
                if (token != null) { main.postDelayed(this, 5000); return; }
                engineReady = false;
                extractJs = Web.read(CheckerService.this, "extract.js");
                engine.loadUrl(Web.BASE + "engine.html");
            }
        });
    }

    /** called by engine.js: open one product page and read it */
    void scrape(String t, String site, String url, String paramsJson) {
        main.post(() -> {
            try {
                JSONObject p = new JSONObject(paramsJson);
                p.put("token", t);
                params = p.toString();
                token = t;
                injections = 0;
                if (++shopUses > 120) newShop();
                shop.stopLoading();
                shop.loadUrl(url);
                final int limit = p.optInt("timeout", 45) + 30;
                main.postDelayed(() -> { if (t.equals(token)) deliver(t, "{\"error\":\"timeout\"}"); }, limit * 1000L);
                updateNote("Checking " + site);
            } catch (Exception e) {
                deliver(t, "{\"error\":" + JSONObject.quote("could not open page: " + e.getMessage()) + "}");
            }
        });
    }

    private void deliver(String t, String json) {
        main.post(() -> {
            if (t == null || !t.equals(token)) return;
            token = null;
            shop.stopLoading();
            shop.loadUrl("about:blank");
            js("onScrape(" + JSONObject.quote(t) + "," + JSONObject.quote(json) + ")");
        });
    }

    void updateNote(String text) {
        long now = System.currentTimeMillis();
        if (now - lastNote < 15000) return;
        lastNote = now;
        try {
            getSystemService(android.app.NotificationManager.class).notify(Notifier.RUNNING_ID, Notifier.running(this, text));
        } catch (Exception ignored) { }
    }

    String asset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            Log.e(TAG, "asset " + name, e);
            return "";
        }
    }
}

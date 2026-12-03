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
 * "engine" runs Rate Board's logic (engine.js), one hidden browser per site opens product pages (several sites side by side).
 */
public class CheckerService extends Service {
    static final String TAG = "RateBoard";
    static final String DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    static CheckerService instance;
    static final List<String> pending = new ArrayList<>();

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView engine;
    private boolean engineReady;
    private PowerManager.WakeLock wake;
    private String extractJs;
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
        for (Slot sl : slots.values()) if (sl.view != null) sl.view.destroy();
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

    /** one hidden browser per site, so several sites are read side by side */
    private final class Slot {
        final String site;
        WebView view;
        String token, params;
        int injections, uses;
        boolean loading;
        Slot(String site) { this.site = site; create(); }

        @SuppressLint("SetJavaScriptEnabled")
        void create() {
            if (view != null) view.destroy();
            uses = 0;
            view = new WebView(CheckerService.this);
            WebSettings s = view.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setUserAgentString(DESKTOP_UA);
            s.setUseWideViewPort(true);
            s.setLoadWithOverviewMode(true);
            s.setBlockNetworkImage(true);          // faster and less mobile data
            s.setMediaPlaybackRequiresUserGesture(true);
            CookieManager.getInstance().setAcceptCookie(true);
            CookieManager.getInstance().setAcceptThirdPartyCookies(view, true);
            // the shop page can only hand back a result for the page it was asked to read
            view.addJavascriptInterface(new Object() {
                @JavascriptInterface public void result(String t, String json) { deliver(Slot.this, t, json); }
            }, "RBX");
            view.setWebViewClient(new WebViewClient() {
                @Override public void onPageStarted(WebView v, String url, Bitmap fav) { loading = true; }

                @Override public void onPageFinished(WebView v, String url) {
                    if (!loading) return;
                    loading = false;
                    final String t = token;
                    if (t == null || injections >= 3 || "about:blank".equals(url)) return;
                    injections++;
                    main.postDelayed(() -> {
                        if (t.equals(token)) view.evaluateJavascript("(" + extractJs + ")(" + params + ")", null);
                    }, 2500);
                }

                @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                    if (req.isForMainFrame() && token != null) {
                        deliver(Slot.this, token, "{\"error\":" + JSONObject.quote("net::" + err.getDescription()) + "}");
                    }
                }
            });
            view.layout(0, 0, 1366, 900);
            // keep the hidden page running at full speed while the screen is off
            view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            view.onResume();
            view.resumeTimers();
        }
    }

    private final java.util.Map<String, Slot> slots = new java.util.HashMap<>();

    /** called by engine.js: open one product page and read it */
    void scrape(String t, String site, String url, String paramsJson) {
        main.post(() -> {
            Slot sl = slots.get(site);
            try {
                if (sl == null) { sl = new Slot(site); slots.put(site, sl); }
                JSONObject p = new JSONObject(paramsJson);
                p.put("token", t);
                if (++sl.uses > 60) sl.create();
                sl.params = p.toString();
                sl.token = t;
                sl.injections = 0;
                sl.view.stopLoading();
                sl.view.loadUrl(url);
                final Slot fs = sl;
                final int limit = p.optInt("timeout", 45) + 30;
                main.postDelayed(() -> { if (t.equals(fs.token)) deliver(fs, t, "{\"error\":\"timeout\"}"); }, limit * 1000L);
                updateNote("Checking " + busySites());
            } catch (Exception e) {
                if (sl != null) sl.token = t;
                js("onScrape(" + JSONObject.quote(t) + "," + JSONObject.quote("{\"error\":" + JSONObject.quote("could not open page: " + e.getMessage()) + "}") + ")");
            }
        });
    }

    private String busySites() {
        StringBuilder b = new StringBuilder();
        for (Slot s : slots.values()) if (s.token != null) b.append(b.length() > 0 ? ", " : "").append(s.site);
        return b.toString();
    }

    private void deliver(Slot sl, String t, String json) {
        main.post(() -> {
            if (t == null || !t.equals(sl.token)) return;
            sl.token = null;
            sl.view.stopLoading();
            sl.view.loadUrl("about:blank");
            js("onScrape(" + JSONObject.quote(t) + "," + JSONObject.quote(json) + ")");
        });
    }

    /** start the newest downloaded pages, once no page is being read */
    void reloadEngineSoon() {
        main.post(new Runnable() {
            @Override public void run() {
                if (engine == null) return;
                if (reading()) { main.postDelayed(this, 5000); return; }
                engineReady = false;
                extractJs = Web.read(CheckerService.this, "extract.js");
                engine.loadUrl(Web.BASE + "engine.html");
            }
        });
    }

    /** is any page being read right now */
    private boolean reading() {
        for (Slot s : slots.values()) if (s.token != null) return true;
        return false;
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

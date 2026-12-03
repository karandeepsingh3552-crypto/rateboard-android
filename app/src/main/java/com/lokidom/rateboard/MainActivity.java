package com.lokidom.rateboard;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/** The Rate Board screen: the board, alerts, products and settings, shown in a full-screen page. */
public class MainActivity extends Activity {
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Notifier.channels(this);
        getWindow().setStatusBarColor(Color.parseColor("#1F3C88"));
        web = new WebView(this);
        // keep the page clear of the status bar and navigation bar (Android 15 draws apps edge to edge)
        FrameLayout root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        root.setBackgroundColor(Color.parseColor("#1F3C88"));
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        web.addJavascriptInterface(new Bridge(this, this), "Android");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                return Web.serve(MainActivity.this, req.getUrl().toString());
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u.toString().startsWith(Web.BASE)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;    // shop links open in the phone's browser or the shop's app
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try {
                    startActivityForResult(p.createIntent(), 42);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        load();

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7);
        }
        if (Store.flag(this, "checking", true)) CheckerService.start(this);
    }

    static volatile boolean booted = false;

    /** open the screen; if a downloaded update does not start, go back to the APK's own copy */
    private void load() {
        booted = false;
        web.loadUrl(Web.BASE + "index.html");
        if (Web.usingUpdate(this)) {
            final int build = Web.updateBuild(this);
            web.postDelayed(() -> {
                if (booted || Web.updateBuild(this) != build) return;
                Store.set(this, "ota_bad", String.valueOf(build));
                Web.dropUpdate(this);
                Updater.state = "idle";
                load();
            }, 20000);
        }
        web.postDelayed(() -> Updater.check(this, true), 8000);
    }

    /** "Restart" after an update was downloaded */
    void restart() {
        runOnUiThread(() -> {
            Updater.state = "idle";
            CheckerService s = CheckerService.instance;
            if (s != null) s.reloadEngineSoon();
            load();
        });
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == 42 && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            fileCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.rbBack ? rbBack() : false", v -> {
            if (!"true".equals(v)) moveTaskToBack(true);   // keep checking in the background
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.evaluateJavascript("window.rbResume && rbResume()", null);
        Updater.check(this, true);
    }
}

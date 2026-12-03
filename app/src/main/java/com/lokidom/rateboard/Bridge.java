package com.lokidom.rateboard;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** What the Rate Board pages (screen and checker) may ask the phone to do. Only app pages get this. */
public class Bridge {
    private final Context ctx;
    private final Activity activity;   // null inside the background checker

    Bridge(Context ctx, Activity activity) {
        this.ctx = ctx.getApplicationContext();
        this.activity = activity;
    }

    @JavascriptInterface public String get(String key) { return Store.get(ctx, key); }

    @JavascriptInterface public void set(String key, String value) { Store.set(ctx, key, value); }

    @JavascriptInterface public void log(String msg) { Log.i(CheckerService.TAG, msg); }

    @JavascriptInterface public String version() {
        try { return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName; }
        catch (Exception e) { return "?"; }
    }

    /* ----- updates ----- */
    @JavascriptInterface public String updateState() { return Updater.stateJson(ctx); }

    @JavascriptInterface public void checkUpdate() { Updater.check(ctx, false); }

    @JavascriptInterface public void applyUpdate() {
        if (activity instanceof MainActivity) ((MainActivity) activity).restart();
    }

    @JavascriptInterface public void installUpdate() {
        if (activity != null) Updater.installApk(activity);
    }

    /** the screen started fine: keep this version */
    @JavascriptInterface public void booted() { MainActivity.booted = true; }

    /* ----- checker ----- */
    @JavascriptInterface public void scrape(String token, String site, String url, String params) {
        CheckerService s = CheckerService.instance;
        if (s != null) s.scrape(token, site, url, params);
    }

    @JavascriptInterface public void notify(String json) { Notifier.alert(ctx, json); }

    @JavascriptInterface public void command(String json) { CheckerService.command(ctx, json); }

    @JavascriptInterface public boolean isChecking() { return CheckerService.instance != null; }

    @JavascriptInterface public void setChecking(boolean on) {
        if (on) CheckerService.start(ctx); else CheckerService.stop(ctx);
    }

    /* ----- phone settings ----- */
    @JavascriptInterface public boolean notificationsAllowed() {
        return ctx.getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    @JavascriptInterface public void askNotifications() {
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7);
            } else {
                Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
                activity.startActivity(i);
            }
        });
    }

    @JavascriptInterface public boolean batteryLimited() {
        PowerManager pm = ctx.getSystemService(PowerManager.class);
        return !pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
    }

    @JavascriptInterface public void askBattery() {
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:" + ctx.getPackageName())));
            } catch (Exception e) {
                activity.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            }
        });
    }

    @JavascriptInterface public void openSoundSettings() {
        if (activity == null) return;
        activity.runOnUiThread(() -> activity.startActivity(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName())
                .putExtra(Settings.EXTRA_CHANNEL_ID, Notifier.URGENT)));
    }

    /** open a shop's site inside the app so the person can set the pincode / location there */
    @JavascriptInterface public void openLocation(String url) {
        if (activity == null) return;
        activity.runOnUiThread(() -> activity.startActivity(new Intent(activity, LocationActivity.class).putExtra("url", url)));
    }

    @JavascriptInterface public void openUrl(String url) {
        if (activity == null || url == null || !url.startsWith("http")) return;
        activity.runOnUiThread(() -> {
            try { activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
            catch (Exception e) { Toast.makeText(ctx, "No app can open this link", Toast.LENGTH_SHORT).show(); }
        });
    }

    /* ----- files ----- */
    /** Google Sheet / CSV link → text (returns "ERROR: …" on failure) */
    @JavascriptInterface public String fetchText(String url) {
        try {
            HttpURLConnection c = null;
            for (int hop = 0; hop < 5; hop++) {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(20000);
                c.setReadTimeout(30000);
                int code = c.getResponseCode();
                if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                    url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                    c.disconnect();
                    continue;
                }
                if (code != 200) return "ERROR: the link answered " + code;
                break;
            }
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                return out.toString(StandardCharsets.UTF_8.name());
            }
        } catch (Exception e) {
            return "ERROR: " + e.getMessage();
        }
    }

    /** save a file (Excel/CSV) to Downloads and offer to share it, e.g. on WhatsApp */
    @JavascriptInterface public String saveFile(String name, String base64, String mime, boolean share) {
        byte[] data = Base64.decode(base64, Base64.DEFAULT);
        try {
            Uri uri;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return "ERROR: could not create the file";
                try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) { out.write(data); }
            } else {
                File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                File f = new File(dir, name);
                try (FileOutputStream out = new FileOutputStream(f)) { out.write(data); }
                uri = Uri.fromFile(f);
                share = false;
            }
            if (share && activity != null) {
                final Uri u = uri;
                activity.runOnUiThread(() -> {
                    Intent send = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, u)
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    activity.startActivity(Intent.createChooser(send, "Share " + name));
                });
            }
            return "Saved to Downloads: " + name;
        } catch (Exception e) {
            return "ERROR: " + e.getMessage();
        }
    }
}

package com.lokidom.rateboard;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;

/**
 * Keeps the app up to date, like Hisaab: every GitHub build publishes the app's pages (rb-web.json)
 * next to the APK. The phone downloads newer pages by itself and offers "Restart"; nothing is
 * reinstalled and no data is touched. Only when the Android part itself changed (rare) does it offer
 * "Install", which downloads the new APK and opens Android's installer over the old app.
 */
public final class Updater {
    static final String REPO = "karandeepsingh3552-crypto/rateboard-android";
    static final String WEB_URL = "https://github.com/" + REPO + "/releases/download/latest/rb-web.json";
    static final String APK_URL = "https://github.com/" + REPO + "/releases/download/latest/RateBoard.apk";
    private Updater() { }

    // what the screen shows: idle | checking | latest | ready | native | downloading | error
    static volatile String state = "idle";
    static volatile String notes = "";
    static volatile String message = "";
    static volatile long lastCheck = 0;
    private static volatile boolean busy = false;
    private static volatile long apkDownload = -1;

    static String stateJson(Context c) {
        try {
            JSONObject o = new JSONObject();
            o.put("state", state);
            o.put("notes", notes);
            o.put("message", message);
            o.put("build", Web.currentBuild(c));
            o.put("native", BuildConfig.NATIVE);
            o.put("version", BuildConfig.VERSION_NAME);
            o.put("lastCheck", lastCheck);
            return o.toString();
        } catch (Exception e) { return "{}"; }
    }

    /** check in the background; quiet = only if the last check was a while ago */
    static void check(Context ctx, boolean quiet) {
        final Context c = ctx.getApplicationContext();
        if (busy) return;
        if (quiet && System.currentTimeMillis() - lastCheck < 30 * 60 * 1000L) return;
        busy = true;
        if (!quiet) { state = "checking"; message = ""; }
        new Thread(() -> {
            try {
                run(c);
            } catch (Exception e) {
                Log.w(CheckerService.TAG, "update check", e);
                if (!"ready".equals(state) && !"native".equals(state)) {
                    state = "error";
                    message = "Could not check for updates (" + e.getMessage() + "). Check the internet and try again.";
                }
            } finally {
                lastCheck = System.currentTimeMillis();
                busy = false;
            }
        }, "rb-update").start();
    }

    private static void run(Context c) throws Exception {
        JSONObject latest = new JSONObject(get(WEB_URL + "?t=" + System.currentTimeMillis()));
        int build = latest.getInt("build");
        int nat = latest.optInt("native", 1);
        notes = latest.optString("notes", "");
        if (nat > BuildConfig.NATIVE) {           // the Android part changed: a one-time install
            state = "native";
            message = "";
            return;
        }
        int bad = 0;
        try { bad = Integer.parseInt(Store.get(c, "ota_bad").replaceAll("\\D", "")); } catch (Exception ignored) { }
        if (build <= Web.currentBuild(c) || build == bad) {
            if (!"ready".equals(state)) state = "latest";
            return;
        }
        // write the new pages next to the old ones, then swap them in one step
        JSONObject files = latest.getJSONObject("files");
        File tmp = new File(c.getFilesDir(), "web.new");
        deleteDir(tmp);
        if (!tmp.mkdirs()) throw new Exception("no space");
        for (Iterator<String> it = files.keys(); it.hasNext(); ) {
            String name = it.next();
            if (name.contains("/") || name.contains("..")) continue;
            try (OutputStream o = new FileOutputStream(new File(tmp, name))) {
                o.write(files.getString(name).getBytes(StandardCharsets.UTF_8));
            }
        }
        try (OutputStream o = new FileOutputStream(new File(tmp, "build.json"))) {
            o.write(("{\"build\":" + build + "}").getBytes(StandardCharsets.UTF_8));
        }
        File cur = Web.dir(c), old = new File(c.getFilesDir(), "web.old");
        deleteDir(old);
        if (cur.exists() && !cur.renameTo(old)) throw new Exception("could not replace");
        if (!tmp.renameTo(cur)) { old.renameTo(cur); throw new Exception("could not replace"); }
        deleteDir(old);
        state = "ready";
        message = "";
        CheckerService s = CheckerService.instance;
        if (s != null) s.reloadEngineSoon();     // the background checker picks it up by itself
    }

    /** the Android part changed: download the new APK and open Android's installer */
    static void installApk(Activity a) {
        Context c = a.getApplicationContext();
        if (!c.getPackageManager().canRequestPackageInstalls()) {
            message = "Allow Rate Board to install updates, come back, then tap Install again.";
            try {
                a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName())));
            } catch (Exception ignored) { }
            return;
        }
        if ("downloading".equals(state)) return;
        state = "downloading";
        message = "Downloading the new version...";
        new Thread(() -> {
            try {
                DownloadManager dm = c.getSystemService(DownloadManager.class);
                File f = new File(c.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "RateBoard.apk");
                f.delete();
                DownloadManager.Request r = new DownloadManager.Request(Uri.parse(APK_URL))
                        .setTitle("Rate Board update")
                        .setMimeType("application/vnd.android.package-archive")
                        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                        .setDestinationInExternalFilesDir(c, Environment.DIRECTORY_DOWNLOADS, "RateBoard.apk");
                apkDownload = dm.enqueue(r);
                long until = System.currentTimeMillis() + 10 * 60 * 1000L;
                while (System.currentTimeMillis() < until) {
                    Thread.sleep(1000);
                    try (Cursor q = dm.query(new DownloadManager.Query().setFilterById(apkDownload))) {
                        if (q == null || !q.moveToFirst()) throw new Exception("download stopped");
                        int st = q.getInt(q.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                        if (st == DownloadManager.STATUS_FAILED) throw new Exception("download failed");
                        if (st == DownloadManager.STATUS_SUCCESSFUL) break;
                    }
                }
                Uri u = dm.getUriForDownloadedFile(apkDownload);
                if (u == null) throw new Exception("download failed");
                Intent i = new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(u, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                a.runOnUiThread(() -> {
                    try { a.startActivity(i); } catch (Exception e) { message = "Could not open the installer."; }
                });
                state = "native";
                message = "Tap Update in the box that opens. Your models and settings stay.";
            } catch (Exception e) {
                state = "native";
                message = "Download failed. Check the internet and tap Install again.";
            }
        }, "rb-apk").start();
    }

    static String get(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(20000);
        h.setReadTimeout(60000);
        h.setInstanceFollowRedirects(true);
        h.setRequestProperty("Cache-Control", "no-cache");
        try {
            int code = h.getResponseCode();
            if (code != 200) throw new Exception("HTTP " + code);
            return new String(Web.readAll(h.getInputStream()), StandardCharsets.UTF_8);
        } finally {
            h.disconnect();
        }
    }

    static void deleteDir(File d) {
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) f.delete();
        d.delete();
    }
}

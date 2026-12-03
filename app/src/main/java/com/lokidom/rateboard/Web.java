package com.lokidom.rateboard;

import android.content.Context;
import android.util.Log;
import android.webkit.WebResourceResponse;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Serves the app's pages (screen, checker, page reader). They come from the newest downloaded update
 * when there is one, otherwise from the copy built into the APK. The pages are loaded from
 * https://appassets.androidplatform.net/app/..., a name Android keeps for exactly this.
 */
public final class Web {
    public static final String BASE = "https://appassets.androidplatform.net/app/";
    private Web() { }

    /** build number of the pages inside the APK */
    static int bundledBuild(Context c) {
        try { return new JSONObject(readAsset(c, "build.json")).optInt("build", 0); }
        catch (Exception e) { return 0; }
    }

    static File dir(Context c) { return new File(c.getFilesDir(), "web"); }

    /** build number of the downloaded update in use, or 0 */
    static int updateBuild(Context c) {
        try {
            File f = new File(dir(c), "build.json");
            if (!f.exists()) return 0;
            return new JSONObject(new String(readAll(new FileInputStream(f)), StandardCharsets.UTF_8)).optInt("build", 0);
        } catch (Exception e) { return 0; }
    }

    /** true when the pages come from a downloaded update newer than the APK's own */
    static boolean usingUpdate(Context c) { return updateBuild(c) > bundledBuild(c); }

    static int currentBuild(Context c) { return Math.max(updateBuild(c), bundledBuild(c)); }

    /** drop a downloaded update (it did not start, or the APK is newer) */
    static void dropUpdate(Context c) {
        File[] fs = dir(c).listFiles();
        if (fs != null) for (File f : fs) f.delete();
    }

    static String read(Context c, String name) {
        try { return new String(open(c, name), StandardCharsets.UTF_8); }
        catch (Exception e) { Log.e(CheckerService.TAG, "read " + name, e); return ""; }
    }

    static byte[] open(Context c, String name) throws Exception {
        if (name.contains("..") || name.contains("/")) throw new SecurityException(name);
        if (usingUpdate(c)) {
            File f = new File(dir(c), name);
            if (f.exists()) return readAll(new FileInputStream(f));
        }
        return readAll(c.getAssets().open("app/" + name));
    }

    /** for WebViewClient.shouldInterceptRequest */
    static WebResourceResponse serve(Context c, String url) {
        if (url == null || !url.startsWith(BASE)) return null;
        String name = url.substring(BASE.length());
        int q = name.indexOf('?');
        if (q >= 0) name = name.substring(0, q);
        int h = name.indexOf('#');
        if (h >= 0) name = name.substring(0, h);
        try {
            WebResourceResponse r = new WebResourceResponse(mime(name), "utf-8", new ByteArrayInputStream(open(c, name)));
            java.util.Map<String, String> hd = new java.util.HashMap<>();
            hd.put("Cache-Control", "no-store");
            r.setResponseHeaders(hd);
            return r;
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, new ByteArrayInputStream(new byte[0]));
        }
    }

    private static String mime(String n) {
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js")) return "application/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    private static String readAsset(Context c, String name) throws Exception {
        return new String(readAll(c.getAssets().open("app/" + name)), StandardCharsets.UTF_8);
    }

    static byte[] readAll(InputStream in) throws Exception {
        try (InputStream i = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = i.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }
}

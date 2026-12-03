package com.lokidom.rateboard;

import android.content.Context;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** Small key/value storage shared by the screen and the background checker (one file per key). */
public final class Store {
    private static final Object LOCK = new Object();

    private Store() {}

    private static File file(Context c, String key) {
        File dir = new File(c.getFilesDir(), "store");
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, key.replaceAll("[^A-Za-z0-9_-]", "_") + ".json");
    }

    public static String get(Context c, String key) {
        synchronized (LOCK) {
            File f = file(c, key);
            if (!f.exists()) return "";
            try (FileInputStream in = new FileInputStream(f)) {
                byte[] data = new byte[(int) f.length()];
                int off = 0;
                while (off < data.length) {
                    int n = in.read(data, off, data.length - off);
                    if (n < 0) break;
                    off += n;
                }
                return new String(data, 0, off, StandardCharsets.UTF_8);
            } catch (IOException e) {
                return "";
            }
        }
    }

    public static void set(Context c, String key, String value) {
        synchronized (LOCK) {
            File f = file(c, key);
            File tmp = new File(f.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write((value == null ? "" : value).getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            } catch (IOException e) {
                return;
            }
            if (!tmp.renameTo(f)) {
                f.delete();
                tmp.renameTo(f);
            }
        }
    }

    public static boolean flag(Context c, String key, boolean dflt) {
        String v = get(c, key).trim();
        if (v.isEmpty()) return dflt;
        return v.equals("true");
    }
}

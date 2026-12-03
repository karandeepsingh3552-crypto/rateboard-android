package com.lokidom.rateboard;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;

import org.json.JSONObject;

/** Phone notifications: normal deal alerts, a loud alarm for urgent drops, and the "checking" note. */
public final class Notifier {
    static final String RUNNING = "rb_running";
    static final String DEALS = "rb_deals";
    static final String URGENT = "rb_urgent_alarm";
    static final int RUNNING_ID = 1;

    private Notifier() {}

    static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel run = new NotificationChannel(RUNNING, "Checking prices", NotificationManager.IMPORTANCE_LOW);
        run.setDescription("Shown while Rate Board checks prices in the background");
        run.setShowBadge(false);
        nm.createNotificationChannel(run);

        NotificationChannel deals = new NotificationChannel(DEALS, "Price drops and restocks", NotificationManager.IMPORTANCE_HIGH);
        deals.setDescription("A site became the lowest price, came back in stock, or reached your target");
        deals.enableVibration(true);
        nm.createNotificationChannel(deals);

        NotificationChannel urgent = new NotificationChannel(URGENT, "Urgent big drops (alarm)", NotificationManager.IMPORTANCE_HIGH);
        urgent.setDescription("Rare big drops and price errors. Rings like an alarm until you open it.");
        Uri alarm = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (alarm == null) alarm = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        urgent.setSound(alarm, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        urgent.enableVibration(true);
        urgent.setVibrationPattern(new long[]{0, 600, 300, 600, 300, 1200});
        urgent.setBypassDnd(true);
        urgent.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(urgent);
    }

    static Notification running(Context c, String text) {
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(c, RUNNING)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Rate Board is checking prices")
                .setContentText(text)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build();
    }

    /** json: {title, body, url, urgent, id} */
    static void alert(Context c, String json) {
        try {
            JSONObject o = new JSONObject(json);
            boolean urgent = o.optBoolean("urgent");
            String url = o.optString("url", "");
            String key = o.optString("id", String.valueOf(System.currentTimeMillis()));
            Intent tap;
            if (url.startsWith("http")) {
                tap = new Intent(Intent.ACTION_VIEW, Uri.parse(url));      // straight to the deal on the shop's site or app
            } else {
                tap = new Intent(c, MainActivity.class);
            }
            tap.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent pi = PendingIntent.getActivity(c, key.hashCode(), tap,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Intent board = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent piBoard = PendingIntent.getActivity(c, key.hashCode() + 1, board,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification.Builder b = new Notification.Builder(c, urgent ? URGENT : DEALS)
                    .setSmallIcon(R.drawable.ic_stat)
                    .setContentTitle(o.optString("title", "Rate Board"))
                    .setContentText(o.optString("body", ""))
                    .setStyle(new Notification.BigTextStyle().bigText(o.optString("body", "")))
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .setCategory(urgent ? Notification.CATEGORY_ALARM : Notification.CATEGORY_RECOMMENDATION)
                    .addAction(new Notification.Action.Builder(null, "Open Rate Board", piBoard).build());
            if (urgent) b.setFullScreenIntent(pi, false);
            Notification n = b.build();
            if (urgent) n.flags |= Notification.FLAG_INSISTENT;   // keep ringing until it is opened
            c.getSystemService(NotificationManager.class).notify(key.hashCode(), n);
        } catch (Exception ignored) {
            // a bad alert must never stop the checker
        }
    }
}

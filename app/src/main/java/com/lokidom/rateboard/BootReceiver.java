package com.lokidom.rateboard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Starts checking again after the phone restarts (if checking was on). */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) {
            if (Store.flag(c, "checking", true)) {
                try { CheckerService.start(c); } catch (Exception ignored) { }
            }
        }
    }
}

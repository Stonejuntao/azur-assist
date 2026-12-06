package com.dsh.azurpad;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

/** 无障碍手势点击 + 无障碍截图。截图走 takeScreenshot，云游戏串流也能截到。 */
public class TapService extends AccessibilityService {
    public static volatile TapService instance;

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
    }

    @Override
    public void onInterrupt() {
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        super.onDestroy();
    }

    public boolean tap(int x, int y) {
        try {
            Path path = new Path();
            path.moveTo(x, y);
            GestureDescription.StrokeDescription stroke = new GestureDescription.StrokeDescription(path, 0, 40);
            GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
            return dispatchGesture(gesture, null, null);
        } catch (Throwable t) {
            return false;
        }
    }

    public String activePackage() {
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root == null) return "";
            CharSequence pkg = root.getPackageName();
            return pkg == null ? "" : pkg.toString();
        } catch (Throwable t) {
            return "";
        }
    }

    public Bitmap shot(int timeoutMs) {
        if (Build.VERSION.SDK_INT < 30) return null;
        final Object lock = new Object();
        final Bitmap[] out = new Bitmap[1];
        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
                @Override
                public void onSuccess(ScreenshotResult result) {
                    try {
                        HardwareBuffer buffer = result.getHardwareBuffer();
                        if (buffer != null) {
                            Bitmap wrapped = Bitmap.wrapHardwareBuffer(buffer, null);
                            if (wrapped != null) out[0] = wrapped.copy(Bitmap.Config.ARGB_8888, false);
                            buffer.close();
                        }
                    } catch (Throwable ignored) {
                    }
                    synchronized (lock) {
                        lock.notifyAll();
                    }
                }

                @Override
                public void onFailure(int errorCode) {
                    synchronized (lock) {
                        lock.notifyAll();
                    }
                }
            });
            synchronized (lock) {
                lock.wait(timeoutMs);
            }
        } catch (Throwable ignored) {
        }
        return out[0];
    }
}

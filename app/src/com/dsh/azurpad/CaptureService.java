package com.dsh.azurpad;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.view.WindowManager;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * 屏幕投影抓帧：MediaProjection -> VirtualDisplay -> ImageReader。
 * 持续把最新画面压成 JPEG 放在内存里，引擎按需取（比无障碍截图快）。
 */
public class CaptureService extends Service {
    public static volatile CaptureService instance;
    public static volatile int lastWidth;
    public static volatile int lastHeight;

    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private int width;
    private int height;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private volatile byte[] jpeg;
    private volatile long jpegAt;
    private long lastEncode;
    private long fpsAt;
    private int fpsFrames;
    private volatile int fps;
    private boolean ticking;

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        startForeground(8, notification());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && intent.hasExtra("code")) {
            startProjection(intent.getIntExtra("code", 0), (Intent) intent.getParcelableExtra("data"));
        }
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        try {
            if (display != null) display.release();
            if (reader != null) reader.close();
            if (projection != null) projection.stop();
        } catch (Throwable ignored) {
        }
        if (instance == this) instance = null;
        super.onDestroy();
    }

    public byte[] jpeg() {
        return jpeg;
    }

    public long jpegAt() {
        return jpegAt;
    }

    public int width() {
        return width;
    }

    public int height() {
        return height;
    }

    public int fps() {
        return fps;
    }

    private void startProjection(int resultCode, Intent data) {
        try {
            MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            projection = manager.getMediaProjection(resultCode, data);
            projection.registerCallback(new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopSelf();
                }
            }, handler);
            rebuild();
            startTicking();
        } catch (Throwable ignored) {
        }
    }

    private void startTicking() {
        if (ticking) return;
        ticking = true;
        handler.postDelayed(new Runnable() {
            public void run() {
                checkRotation();
                handler.postDelayed(this, 800);
            }
        }, 800);
    }

    private Point realSize() {
        Point point = new Point();
        try {
            ((WindowManager) getSystemService(WINDOW_SERVICE)).getDefaultDisplay().getRealSize(point);
        } catch (Throwable t) {
            point.set(2453, 1133);
        }
        return point;
    }

    private void checkRotation() {
        Point real = realSize();
        float scale = Math.min(1f, 1280f / Math.max(1, Math.max(real.x, real.y)));
        int expectedWidth = Math.max(64, Math.round(real.x * scale));
        int expectedHeight = Math.max(64, Math.round(real.y * scale));
        if (width == 0 || Math.abs(expectedWidth - width) > 8 || Math.abs(expectedHeight - height) > 8) {
            rebuild();
        }
    }

    private void rebuild() {
        try {
            if (display != null) {
                display.release();
                display = null;
            }
            if (reader != null) {
                reader.close();
                reader = null;
            }
            Point real = realSize();
            float scale = Math.min(1f, 1280f / Math.max(1, Math.max(real.x, real.y)));
            width = Math.max(64, Math.round(real.x * scale));
            height = Math.max(64, Math.round(real.y * scale));
            if (width < height) {
                width = Math.max(64, Math.round(real.x * scale));
            }
            reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
            reader.setOnImageAvailableListener(new ImageReader.OnImageAvailableListener() {
                public void onImageAvailable(ImageReader source) {
                    grab(source);
                }
            }, handler);
            display = projection.createVirtualDisplay("azur-capture", width, height,
                    getResources().getDisplayMetrics().densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, handler);
            lastWidth = width;
            lastHeight = height;
        } catch (Throwable ignored) {
        }
    }

    private void grab(ImageReader source) {
        Image image = null;
        try {
            image = source.acquireLatestImage();
            if (image == null) return;
            fpsFrames++;
            long now = System.currentTimeMillis();
            if (now - fpsAt >= 1000) {
                fps = fpsFrames;
                fpsFrames = 0;
                fpsAt = now;
            }
            if (now - lastEncode < 70) return;
            lastEncode = now;
            Image.Plane plane = image.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int pixelStride = plane.getPixelStride();
            int rowStride = plane.getRowStride();
            int rowPadding = rowStride - pixelStride * width;
            Bitmap raw = Bitmap.createBitmap(width + rowPadding / pixelStride, height, Bitmap.Config.ARGB_8888);
            raw.copyPixelsFromBuffer(buffer);
            Bitmap cropped = Bitmap.createBitmap(raw, 0, 0, width, height);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            cropped.compress(Bitmap.CompressFormat.JPEG, 68, out);
            jpeg = out.toByteArray();
            jpegAt = now;
            raw.recycle();
            cropped.recycle();
        } catch (Throwable ignored) {
        } finally {
            try {
                if (image != null) image.close();
            } catch (Throwable ignored) {
            }
        }
    }

    private Notification notification() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel("cap", "屏幕投影", NotificationManager.IMPORTANCE_LOW);
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager != null) manager.createNotificationChannel(channel);
            return new Notification.Builder(this, "cap")
                    .setContentTitle("星原助手")
                    .setContentText("正在读取屏幕画面")
                    .setSmallIcon(R.drawable.ic_launcher)
                    .build();
        }
        return new Notification.Builder(this)
                .setContentTitle("星原助手")
                .setContentText("正在读取屏幕画面")
                .setSmallIcon(R.drawable.ic_launcher)
                .build();
    }
}

package com.dsh.azurpad;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.List;

public class PadService extends Service {
    private WindowManager wm;
    private WindowManager.LayoutParams lp;
    private View panel;
    private View body;
    private View dot;
    private TextView statusText;
    private TextView collapse;
    private Config cfg;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean running = false;
    private String routine = "";
    private int index = 0;
    private int taps = 0;
    private Thread serverThread;
    private boolean collapsed = false;

    private final Runnable tick = new Runnable() {
        public void run() {
            step();
        }
    };

    private final Runnable poll = new Runnable() {
        public void run() {
            refreshBrainStatus();
            handler.postDelayed(this, 3000);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        cfg = Config.load();
        startForeground(7, buildNotification());
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        buildPanel();
        startServer();
        handler.postDelayed(poll, 1200);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        handler.removeCallbacks(tick);
        handler.removeCallbacks(poll);
        try {
            if (serverThread != null) serverThread.interrupt();
        } catch (Throwable ignored) {
        }
        try {
            if (panel != null && wm != null) wm.removeView(panel);
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    private Notification buildNotification() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel("azur", "星原助手", NotificationManager.IMPORTANCE_LOW);
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager != null) manager.createNotificationChannel(channel);
            return new Notification.Builder(this, "azur")
                    .setContentTitle("星原助手")
                    .setContentText("悬浮面板运行中")
                    .setSmallIcon(R.drawable.ic_launcher)
                    .build();
        }
        return new Notification.Builder(this)
                .setContentTitle("星原助手")
                .setContentText("悬浮面板运行中")
                .setSmallIcon(R.drawable.ic_launcher)
                .build();
    }

    private void buildPanel() {
        panel = LayoutInflater.from(this).inflate(R.layout.panel_overlay, null);
        body = panel.findViewById(R.id.body);
        dot = panel.findViewById(R.id.panelDot);
        statusText = (TextView) panel.findViewById(R.id.panelStatus);
        collapse = (TextView) panel.findViewById(R.id.btnCollapse);
        statusText.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                setStatus("重连中…");
                refreshBrainStatus();
            }
        });
        View drag = panel.findViewById(R.id.drag);

        panel.findViewById(R.id.btnBattle).setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                start("battle");
            }
        });
        panel.findViewById(R.id.btnSkip).setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                start("skip");
            }
        });
        panel.findViewById(R.id.btnSmart).setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                smart();
            }
        });
        panel.findViewById(R.id.btnStop).setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                stopAll();
            }
        });
        collapse.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                collapsed = !collapsed;
                body.setVisibility(collapsed ? View.GONE : View.VISIBLE);
                collapse.setText(collapsed ? "展开" : "收起");
            }
        });

        lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.x = dp(12);
        lp.y = dp(140);

        drag.setOnTouchListener(new View.OnTouchListener() {
            private float downX;
            private float downY;
            private int startX;
            private int startY;

            public boolean onTouch(View v, MotionEvent event) {
                if (event.getAction() == MotionEvent.ACTION_DOWN) {
                    downX = event.getRawX();
                    downY = event.getRawY();
                    startX = lp.x;
                    startY = lp.y;
                    return true;
                }
                if (event.getAction() == MotionEvent.ACTION_MOVE) {
                    lp.x = startX + (int) (event.getRawX() - downX);
                    lp.y = startY + (int) (event.getRawY() - downY);
                    try {
                        wm.updateViewLayout(panel, lp);
                    } catch (Throwable ignored) {
                    }
                    return true;
                }
                return false;
            }
        });

        try {
            wm.addView(panel, lp);
        } catch (Throwable t) {
            setStatus("没有悬浮窗权限");
        }
    }

    private void setStatus(String text) {
        if (statusText != null) statusText.setText(text);
    }

    private void setDot(boolean ok) {
        if (dot != null) dot.setBackgroundResource(ok ? R.drawable.dot_on : R.drawable.dot_off);
    }

    private void start(String which) {
        if (TapService.instance == null) {
            setStatus("先开无障碍服务");
            return;
        }
        routine = which;
        running = true;
        index = 0;
        taps = 0;
        handler.removeCallbacks(tick);
        setStatus("battle".equals(which) ? "战斗开始" : "跳过开始");
        setDot(true);
        handler.post(tick);
    }

    private void stopWith(String message) {
        running = false;
        handler.removeCallbacks(tick);
        setStatus(message);
        setDot(false);
    }

    private void stopAll() {
        stopWith("就绪");
        new Thread(new Runnable() {
            public void run() {
                Net.post("http://127.0.0.1:8521/stop", "{}", 1500);
            }
        }).start();
    }

    private void smart() {
        setStatus("正在叫大脑…");
        new Thread(new Runnable() {
            public void run() {
                final String response = Net.post("http://127.0.0.1:8521/start", "{\"routine\":\"battle\"}", 2500);
                runOnUiThreadOnce(new Runnable() {
                    public void run() {
                        if (response == null) {
                            setStatus("大脑离线 · 点我重试");
                            setDot(false);
                            return;
                        }
                        try {
                            JSONObject object = new JSONObject(response);
                            boolean ok = object.optBoolean("ok", false);
                            setStatus(ok ? "智能已开" : String.valueOf(object.optString("error", "失败")));
                            setDot(ok);
                        } catch (Throwable t) {
                            setStatus("响应看不懂");
                        }
                    }
                });
            }
        }).start();
    }

    private void runOnUiThreadOnce(Runnable runnable) {
        handler.post(runnable);
    }

    private void refreshBrainStatus() {
        if (running) return;
        new Thread(new Runnable() {
            public void run() {
                final String response = Net.get("http://127.0.0.1:8521/status", 1500);
                handler.post(new Runnable() {
                    public void run() {
                        if (running) return;
                        if (response == null) {
                            setDot(false);
                            setStatus("大脑离线 · 点我重试");
                            return;
                        }
                        try {
                            JSONObject object = new JSONObject(response);
                            String state = object.optString("state", "idle");
                            String pageName = object.optString("pageName", "");
                            if ("idle".equals(state)) {
                                setDot(true);
                                setStatus("就绪 · 点智能开始");
                            } else {
                                setDot(true);
                                setStatus("智能：" + (pageName.length() > 0 ? pageName : "运行中"));
                            }
                        } catch (Throwable t) {
                            setStatus("状态解析失败");
                        }
                    }
                });
            }
        }).start();
    }

    private void step() {
        if (!running) return;
        TapService service = TapService.instance;
        if (service == null) {
            stopWith("无障碍断了");
            return;
        }
        String pkg = service.activePackage();
        if (pkg != null && pkg.length() > 0 && cfg.gamePackage != null && !pkg.startsWith(cfg.gamePackage)) {
            stopWith("前台不是游戏，已停");
            return;
        }
        List<Config.Step> steps = "battle".equals(routine) ? cfg.battle : cfg.skip;
        if (steps == null || steps.isEmpty()) {
            stopWith("没有步骤");
            return;
        }
        Config.Step step = steps.get(index % steps.size());
        index++;
        float[] point = cfg.points.get(step.point);
        if (point != null) {
            Point size = screenSize();
            int x = (int) (point[0] * size.x);
            int y = (int) (point[1] * size.y);
            if (service.tap(x, y)) taps++;
        }
        setStatus(("battle".equals(routine) ? "战斗中 " : "跳过中 ") + taps + " 次");
        handler.postDelayed(tick, Math.max(80, step.wait));
    }

    private Point screenSize() {
        Point size = new Point();
        try {
            wm.getDefaultDisplay().getRealSize(size);
        } catch (Throwable t) {
            size.set(2453, 1133);
        }
        if (size.x <= 0 || size.y <= 0) size.set(2453, 1133);
        return size;
    }

    private int dp(int value) {
        return (int) (value * getResources().getDisplayMetrics().density);
    }

    // ---- 本地接口：给引擎的视觉大脑用 ----

    private void startServer() {
        serverThread = new Thread(new Runnable() {
            public void run() {
                serve();
            }
        }, "azur-http");
        serverThread.start();
    }

    private void serve() {
        try {
            ServerSocket server = new ServerSocket(8520, 4, InetAddress.getByName("127.0.0.1"));
            while (!Thread.currentThread().isInterrupted()) {
                try {
                    Socket socket = server.accept();
                    socket.setSoTimeout(10000);
                    handle(socket);
                } catch (Throwable t) {
                    try {
                        Thread.sleep(50);
                    } catch (Throwable ignored) {
                    }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private void handle(Socket socket) {
        try {
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();
            StringBuilder head = new StringBuilder();
            byte[] one = new byte[1];
            while (head.length() < 8192) {
                int n = in.read(one);
                if (n < 0) break;
                head.append((char) one[0]);
                if (head.toString().endsWith("\r\n\r\n")) break;
            }
            String request = head.toString();
            String[] firstLine = request.split("\r\n", 2)[0].split(" ");
            String method = firstLine.length > 0 ? firstLine[0] : "GET";
            String path = firstLine.length > 1 ? firstLine[1] : "/";
            int contentLength = 0;
            for (String line : request.split("\r\n")) {
                if (line.toLowerCase().startsWith("content-length:")) {
                    try {
                        contentLength = Integer.parseInt(line.split(":", 2)[1].trim());
                    } catch (Exception ignored) {
                    }
                }
            }
            byte[] bodyBytes = new byte[contentLength];
            int off = 0;
            while (off < contentLength) {
                int n = in.read(bodyBytes, off, contentLength - off);
                if (n < 0) break;
                off += n;
            }

            if ("GET".equals(method) && "/frame.jpg".equals(path)) {
                CaptureService capture = CaptureService.instance;
                if (capture != null) {
                    byte[] cached = capture.jpeg();
                    if (cached != null && System.currentTimeMillis() - capture.jpegAt() < 4000) {
                        respond(out, 200, "image/jpeg", cached);
                        return;
                    }
                }
                TapService tap = TapService.instance;
                if (tap == null) {
                    respond(out, 503, "text/plain", "no a11y".getBytes("UTF-8"));
                    return;
                }
                Bitmap bitmap = tap.shot(3500);
                if (bitmap == null) {
                    respond(out, 503, "text/plain", "shot failed".getBytes("UTF-8"));
                    return;
                }
                ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.JPEG, 72, jpeg);
                bitmap.recycle();
                respond(out, 200, "image/jpeg", jpeg.toByteArray());
                return;
            }
            if ("GET".equals(method) && "/screen".equals(path)) {
                Point size = screenSize();
                String pkg = "";
                TapService tap = TapService.instance;
                if (tap != null) pkg = tap.activePackage();
                CaptureService capture = CaptureService.instance;
                boolean live = capture != null && capture.jpeg() != null;
                int pw = live ? capture.width() : size.x;
                int ph = live ? capture.height() : size.y;
                int fps = live ? capture.fps() : 0;
                String json = "{\"w\":" + size.x + ",\"h\":" + size.y
                        + ",\"pw\":" + pw + ",\"ph\":" + ph + ",\"fps\":" + fps
                        + ",\"src\":\"" + (live ? "projection" : "a11y") + "\",\"pkg\":\"" + pkg + "\"}";
                respond(out, 200, "application/json", json.getBytes("UTF-8"));
                return;
            }
            if ("POST".equals(method) && "/tap".equals(path)) {
                JSONObject o = new JSONObject(new String(bodyBytes, "UTF-8"));
                TapService tap = TapService.instance;
                boolean ok = tap != null && tap.tap(o.optInt("x", 0), o.optInt("y", 0));
                respond(out, 200, "application/json", ("{\"ok\":" + ok + "}").getBytes("UTF-8"));
                return;
            }
            respond(out, 404, "text/plain", "not found".getBytes("UTF-8"));
        } catch (Throwable ignored) {
        } finally {
            try {
                socket.close();
            } catch (Throwable ignored) {
            }
        }
    }

    private void respond(OutputStream out, int code, String type, byte[] data) throws Exception {
        String head = "HTTP/1.1 " + code + " OK\r\nContent-Type: " + type + "\r\nContent-Length: " + data.length + "\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes("UTF-8"));
        out.write(data);
        out.flush();
    }
}

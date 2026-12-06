package com.dsh.azurpad;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.media.projection.MediaProjectionManager;
import android.widget.Toast;
import android.provider.Settings;
import android.view.View;
import android.widget.TextView;

public class MainActivity extends Activity {
    private View dotOverlay;
    private View dotA11y;
    private View dotBrain;
    private View dotProj;
    private TextView btnProj;
    private static final int REQ_PROJECTION = 1001;
    private TextView btnOverlay;
    private TextView btnA11y;
    private TextView brainText;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        dotOverlay = findViewById(R.id.dotOverlay);
        dotA11y = findViewById(R.id.dotA11y);
        dotBrain = findViewById(R.id.dotBrain);
        dotProj = findViewById(R.id.dotProj);
        btnProj = (TextView) findViewById(R.id.btnProj);
        btnOverlay = (TextView) findViewById(R.id.btnOverlay);
        btnA11y = (TextView) findViewById(R.id.btnA11y);
        brainText = (TextView) findViewById(R.id.brainText);
        TextView btnStart = (TextView) findViewById(R.id.btnStart);

        btnOverlay.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + getPackageName())));
            }
        });
        btnA11y.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
            }
        });
        btnProj.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                startActivityForResult(manager.createScreenCaptureIntent(), REQ_PROJECTION);
            }
        });
        btnStart.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                Intent service = new Intent(MainActivity.this, PadService.class);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(service);
                else startService(service);
                finish();
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, android.content.Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PROJECTION && resultCode == RESULT_OK && data != null) {
            Intent service = new Intent(this, CaptureService.class);
            service.putExtra("code", resultCode);
            service.putExtra("data", data);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(service);
            else startService(service);
            Toast.makeText(this, "屏幕投影已开启", Toast.LENGTH_SHORT).show();
        }
        refresh();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    private void refresh() {
        boolean overlay = Settings.canDrawOverlays(this);
        boolean a11y = a11yEnabled();
        dotOverlay.setBackgroundResource(overlay ? R.drawable.dot_on : R.drawable.dot_off);
        btnOverlay.setText(overlay ? "已开启" : "去开启");
        dotA11y.setBackgroundResource(a11y ? R.drawable.dot_on : R.drawable.dot_off);
        btnA11y.setText(a11y ? "已开启" : "去开启");

        boolean projecting = CaptureService.instance != null;
        dotProj.setBackgroundResource(projecting ? R.drawable.dot_on : R.drawable.dot_off);
        btnProj.setText(projecting ? "已开启" : "去授权");
        dotBrain.setBackgroundResource(R.drawable.dot_off);
        brainText.setText("检查中");
        new Thread(new Runnable() {
            public void run() {
                final String status = Net.get("http://127.0.0.1:8521/status", 2000);
                final boolean online = status != null && status.contains("\"ok\":true");
                runOnUiThread(new Runnable() {
                    public void run() {
                        dotBrain.setBackgroundResource(online ? R.drawable.dot_on : R.drawable.dot_off);
                        brainText.setText(online ? "在线" : "未启动");
                    }
                });
            }
        }).start();
    }

    private boolean a11yEnabled() {
        try {
            String expected = getPackageName() + "/" + TapService.class.getName();
            String flat = Settings.Secure.getString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (flat == null) return false;
            for (String part : flat.split(":")) {
                if (part.equalsIgnoreCase(expected)) return true;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }
}

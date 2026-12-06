package com.dsh.azurpad;

import android.os.Environment;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;

public class Config {
    public static class Step {
        public final String point;
        public final int wait;

        public Step(String point, int wait) {
            this.point = point;
            this.wait = wait;
        }
    }

    public final LinkedHashMap<String, float[]> points = new LinkedHashMap<String, float[]>();
    public final List<Step> battle = new ArrayList<Step>();
    public final List<Step> skip = new ArrayList<Step>();
    public String gamePackage = "com.manjuu.promilia.cloud";

    /** 认游戏包名：云版、完整版、国际版都包含 promilia / manjuu / jimi */
    public static boolean isGame(String pkg) {
        if (pkg == null) return false;
        String name = pkg.toLowerCase();
        return name.contains("promilia") || name.contains("manjuu") || name.contains("azurpromilia");
    }

    public static Config defaults() {
        Config c = new Config();
        c.points.put("attack", new float[]{0.785f, 0.72f});
        c.points.put("skill", new float[]{0.705f, 0.64f});
        c.points.put("ultimate", new float[]{0.88f, 0.73f});
        c.points.put("dodge", new float[]{0.795f, 0.94f});
        c.points.put("center", new float[]{0.5f, 0.45f});
        c.points.put("kibo", new float[]{0.905f, 0.9f});
        c.points.put("sprint", new float[]{0.82f, 0.55f});
        c.battle.add(new Step("attack", 260));
        c.battle.add(new Step("attack", 260));
        c.battle.add(new Step("skill", 520));
        c.battle.add(new Step("attack", 300));
        c.battle.add(new Step("ultimate", 620));
        c.battle.add(new Step("attack", 260));
        c.battle.add(new Step("dodge", 800));
        c.skip.add(new Step("center", 650));
        return c;
    }

    public static Config load() {
        Config c = defaults();
        try {
            File file = new File(Environment.getExternalStorageDirectory(), "Download/DSH-Go/azur.json");
            if (!file.exists()) return c;
            String text = read(file);
            JSONObject root = new JSONObject(text);
            String pkg = root.optString("package", "");
            if (pkg.length() > 0) c.gamePackage = pkg;
            JSONObject pts = root.optJSONObject("points");
            if (pts != null) {
                Iterator<String> it = pts.keys();
                while (it.hasNext()) {
                    String key = it.next();
                    JSONArray arr = pts.optJSONArray(key);
                    if (arr == null || arr.length() < 2) continue;
                    c.points.put(key, new float[]{(float) arr.optDouble(0), (float) arr.optDouble(1)});
                }
            }
            JSONObject routines = root.optJSONObject("routines");
            if (routines != null) {
                JSONObject battle = routines.optJSONObject("battle");
                if (battle != null) fill(c.battle, battle.optJSONArray("steps"));
                JSONObject skip = routines.optJSONObject("story");
                if (skip == null) skip = routines.optJSONObject("skip");
                if (skip != null) fill(c.skip, skip.optJSONArray("steps"));
            }
        } catch (Throwable ignored) {
        }
        return c;
    }

    private static void fill(List<Step> out, JSONArray steps) {
        if (steps == null) return;
        out.clear();
        for (int i = 0; i < steps.length(); i++) {
            JSONObject step = steps.optJSONObject(i);
            if (step == null) continue;
            String point = step.optString("point", "");
            int wait = step.optInt("wait", 300);
            if (point.length() > 0) out.add(new Step(point, wait));
        }
    }

    private static String read(File file) throws Exception {
        FileInputStream in = new FileInputStream(file);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), "UTF-8");
        } finally {
            in.close();
        }
    }
}

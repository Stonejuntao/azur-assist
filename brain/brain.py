#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 星原大脑：BetterGI 思路 —— 截图 -> 识别（模板匹配 + OCR）-> 判断状态 -> 决策 -> 无障碍点击。
# 与悬浮 App 配合：App 出画面/执行点击（127.0.0.1:8520），本程序出眼睛和脑子（127.0.0.1:8521）。
import base64
import io
import json
import os
import sys
import threading
import time
import traceback
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2
import numpy as np

APP = os.environ.get('AZUR_APP', 'http://127.0.0.1:8520')
TEMPLATE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'templates')
GAME_MATCH = ('promilia', 'manjuu')
EXTRA_PKGS = tuple(p.strip() for p in os.environ.get('AZUR_PKGS', '').split(',') if p.strip())


def is_game(pkg):
    name = (pkg or '').lower()
    if name == '':
        return False
    if any(name.startswith(p) or p in name for p in EXTRA_PKGS):
        return True
    return any(key in name for key in GAME_MATCH)

# ---------- OCR ----------
_ocr = None
_ocr_kind = 'rapid'


def get_ocr():
    global _ocr
    if _ocr is not None:
        return _ocr
    try:
        from rapidocr_onnxruntime import RapidOCR
        _ocr = RapidOCR()
        return _ocr
    except Exception:
        return None


def ocr_rapid(frame):
    engine = get_ocr()
    if engine is None:
        return []
    try:
        result, _ = engine(frame)
    except Exception:
        return []
    out = []
    for item in result or []:
        try:
            box, text, score = item[0], item[1], item[2]
            pts = np.array(box, dtype=np.float32)
            cx = float(np.mean(pts[:, 0]))
            cy = float(np.mean(pts[:, 1]))
            out.append((str(text), cx, cy, float(score)))
        except Exception:
            continue
    return out


def ocr_tesseract(frame):
    import subprocess
    import tempfile
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    gray = cv2.resize(gray, None, fx=1.6, fy=1.6, interpolation=cv2.INTER_CUBIC)
    _, binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    path = os.path.join(tempfile.gettempdir(), 'azur_ocr.png')
    cv2.imwrite(path, binary)
    try:
        out = subprocess.run(
            ['tesseract', path, 'stdout', '-l', 'chi_sim', '--psm', '11', 'tsv'],
            capture_output=True, text=True, timeout=20)
        lines = out.stdout.splitlines()
    except Exception:
        return []
    items = []
    for line in lines[1:]:
        cols = line.split('\t')
        if len(cols) < 12:
            continue
        try:
            left, top, w, h = int(cols[6]), int(cols[7]), int(cols[8]), int(cols[9])
            text = cols[11].strip()
            if not text:
                continue
            scale = 1.0 / 1.6
            items.append((text, (left + w / 2) * scale, (top + h / 2) * scale, float(cols[10]) / 100.0))
        except Exception:
            continue
    return items


def ocr(frame):
    items = ocr_rapid(frame)
    if items:
        return items
    return ocr_tesseract(frame)


# ---------- 模板匹配 ----------
_cache = {}


def imread_raw(path):
    return cv2.imread(path, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)


def imdecode_raw(data):
    arr = np.frombuffer(data, np.uint8)
    return cv2.imdecode(arr, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)


def load_template(name):
    if name in _cache:
        return _cache[name]
    path = os.path.join(TEMPLATE_DIR, name + '.png')
    if not os.path.exists(path):
        _cache[name] = None
        return None
    img = imread_raw(path)
    _cache[name] = img
    return img


def find_template(frame, name, threshold=0.80, scales=None, roi=None):
    """在 frame（可限定 ROI）里找模板，返回 (x, y, score, scale)，坐标是 frame 空间。"""
    tpl = load_template(name)
    if tpl is None:
        return None
    gray_tpl = cv2.cvtColor(tpl, cv2.COLOR_BGR2GRAY)
    x0, y0 = 0, 0
    region = frame
    if roi is not None:
        x0, y0, x1, y1 = roi
        region = frame[max(0, y0):y1, max(0, x0):x1]
        if region.size == 0:
            return None
    gray_frame = cv2.cvtColor(region, cv2.COLOR_BGR2GRAY)
    if scales is None:
        scales = [round(0.5 + 0.1 * i, 2) for i in range(11)]
    best = None
    for scale in scales:
        if scale <= 0:
            continue
        tpl_scaled = cv2.resize(gray_tpl, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        if tpl_scaled.shape[0] >= gray_frame.shape[0] or tpl_scaled.shape[1] >= gray_frame.shape[1]:
            continue
        res = cv2.matchTemplate(gray_frame, tpl_scaled, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if max_val >= threshold and (best is None or max_val > best[2]):
            cx = x0 + max_loc[0] + tpl_scaled.shape[1] / 2.0
            cy = y0 + max_loc[1] + tpl_scaled.shape[0] / 2.0
            best = (cx, cy, float(max_val), scale)
    return best


# 以 2453x1133 标定的按钮相对位移（像素），找不到图时按屏幕高度等比推算
CLUSTER_OFFSETS = {
    'skill': (-196, -91),
    'ultimate': (233, 11),
    'dodge': (25, 249),
}
COMBAT_NAMES = ('attack', 'skill', 'ultimate', 'dodge')


def locate_buttons(frame, width, height, scale):
    """逐个按钮存图匹配（右下角 ROI）；匹配不到的用普攻锚点推算，再不行用相对比例。"""
    fh, fw = frame.shape[:2]
    roi = (int(fw * 0.50), int(fh * 0.38), fw, fh)
    points = {}
    base_scale = 1.0
    attack = find_template(frame, 'attack', 0.70, roi=roi)
    if attack is not None:
        points['attack'] = (attack[0] * scale, attack[1] * scale)
        base_scale = attack[3]
    for name in ('skill', 'ultimate', 'dodge', 'kibo', 'sprint'):
        window = [round(max(0.35, base_scale - 0.15) + 0.05 * i, 2) for i in range(7)]
        hit = find_template(frame, name, 0.72, scales=window, roi=roi)
        if hit is not None:
            points[name] = (hit[0] * scale, hit[1] * scale)
    if 'attack' in points:
        ax, ay = points['attack']
        ratio = height / 1133.0
        for name, (dx, dy) in CLUSTER_OFFSETS.items():
            if name not in points:
                points[name] = (ax + dx * ratio, ay + dy * ratio)
    return points


# ---------- App 接口 ----------
def http_get(path, timeout=6):
    with urllib.request.urlopen(APP + path, timeout=timeout) as resp:
        return resp.read()


def http_post(path, payload, timeout=4):
    req = urllib.request.Request(APP + path, data=json.dumps(payload).encode('utf-8'),
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read() or b'{}')


class App:
    def __init__(self):
        self.last_screen = {'w': 2453, 'h': 1133, 'pkg': ''}

    def frame(self):
        try:
            data = http_get('/frame.jpg')
            img = imdecode_raw(data)
            if img is not None:
                return img
        except Exception:
            pass
        # 兜底：App 不在时用 adb 截屏（需要 adb tcpip 在线）
        try:
            import subprocess
            out = subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True, timeout=12)
            img = imdecode_raw(out.stdout)
            if img is not None:
                return img
        except Exception:
            pass
        return None

    def screen(self):
        try:
            self.last_screen = json.loads(http_get('/screen'))
        except Exception:
            pass
        return self.last_screen

    def tap(self, x, y):
        try:
            http_post('/tap', {'x': int(round(x)), 'y': int(round(y))})
            return True
        except Exception:
            pass
        try:
            import subprocess
            subprocess.run(['adb', 'shell', f'input tap {int(round(x))} {int(round(y))}'], capture_output=True, timeout=10)
            return True
        except Exception:
            return False


# ---------- 套路 ----------
class Routine:
    def step(self, frame):
        raise NotImplementedError


def classify(ocr_items, frame):
    """认页面：返回 launcher / result / popup / menu / world / unknown。"""
    texts = [t for t, _x, _y, score in ocr_items if score >= 0.5]
    joined = ' '.join(texts)

    def has(*keywords):
        return any(k in joined for k in keywords)

    if has('开始游戏'):
        return 'launcher'
    if has('再次挑战', '重新挑战', '挑战成功', '挑战失败', '退出关卡', '是否离开'):
        return 'result'
    if has('领取', '一键领取', '获得', '确认', '确定'):
        return 'popup'
    if has('星轨旅录', '旅录积分'):
        return 'menu'
    if has('UID:', '编队'):
        return 'world'
    if has('加载', '连接中', '正在进入', '排队'):
        return 'loading'
    return 'unknown'


class VoiceOfState:
    """把状态翻成面板上看得懂的字。"""

    NAMES = {
        'launcher': '启动页',
        'result': '结算',
        'popup': '弹窗',
        'menu': '菜单',
        'world': '主界面',
        'loading': '加载中',
        'unknown': '识别中',
    }

    @classmethod
    def name(cls, state):
        return cls.NAMES.get(state, state)


class StoryRoutine(Routine):
    """看剧情：有「跳过/自动播放」就点它，有领取就领，否则点屏幕推进。"""

    def __init__(self, brain):
        self.brain = brain

    def step(self, frame, state):
        if state == 'popup':
            for keyword in ('领取', '确认', '确定'):
                hit = self.brain.tap_text(keyword)
                if hit:
                    return 900
        # 剧情右上角的 SKIP：先按存图匹配（快），再靠 OCR 兜底
        skip = find_template(frame, 'skip', 0.80)
        if skip is not None:
            self.brain.app.tap(skip[0] * self.brain.scale, skip[1] * self.brain.scale)
            self.brain.log('剧情 → SKIP')
            return 600
        for keyword in ('跳过', 'skip', '自动播放', '全部跳过', '跳过剧情'):
            if self.brain.tap_text(keyword):
                return 700
        self.brain.app.tap(self.brain.w / 2, self.brain.h * 0.45)
        return 900


class BattleRoutine(Routine):
    """刷本：按页面状态决定动作——启动页开游戏、结算点再次挑战、弹窗点领取，其余按节奏打。"""

    ROTATION = [
        ('attack', 260), ('attack', 260), ('skill', 520),
        ('attack', 300), ('ultimate', 620), ('attack', 260), ('dodge', 800),
    ]
    POINTS = {
        'attack': (0.785, 0.72), 'skill': (0.705, 0.64),
        'ultimate': (0.88, 0.73), 'dodge': (0.795, 0.94),
    }

    def __init__(self, brain):
        self.brain = brain
        self.index = 0
        self.points = None

    def step(self, frame, state):
        if state == 'launcher':
            if self.brain.tap_text('开始游戏'):
                self.brain.log('启动页 → 开始游戏')
                return 2500
            return 1200
        if state == 'result':
            for keyword in ('再次挑战', '重新挑战', '下一关', '确定'):
                if self.brain.tap_text(keyword):
                    self.brain.log('结算页 → ' + keyword)
                    return 1800
        if state == 'popup':
            for keyword in ('领取', '一键领取', '确认', '确定'):
                if self.brain.tap_text(keyword):
                    self.brain.log('弹窗 → ' + keyword)
                    return 900
        self.index += 1
        name, wait = self.ROTATION[self.index % len(self.ROTATION)]
        # 每 8 次或还没定位到时，用普攻图标重新锚定整套按钮
        if self.points is None or self.index % 8 == 1:
            located = locate_buttons(frame, self.brain.w, self.brain.h, self.brain.scale)
            if located:
                if self.points is None:
                    names = ','.join(sorted(located))
                    self.brain.log('按钮匹配：' + names)
                self.points = located
        if self.points is not None:
            x, y = self.points[name]
        else:
            px, py = self.POINTS[name]
            x, y = self.brain.w * px, self.brain.h * py
        self.brain.app.tap(x, y)
        return wait


# ---------- 大脑 ----------
class Brain:
    def __init__(self):
        self.app = App()
        self.state = 'idle'
        self.routine = None
        self.thread = None
        self.stopped = False
        self.logs = []
        self.stats = {'frames': 0, 'taps': 0, 'started': 0}
        self.w = 2453
        self.h = 1133
        self.scale = 1.0
        self.source = 'a11y'
        self.ocr_items = []
        self.page = 'idle'

    def log(self, message):
        line = time.strftime('%H:%M:%S') + ' ' + message
        self.logs.append(line)
        self.logs = self.logs[-30:]
        print(line, flush=True)

    def tap_text(self, keyword):
        hit = self.find_text(None, keyword)
        if hit is None:
            return False
        self.app.tap(hit[0], hit[1])
        return True

    def find_text(self, frame, keyword):
        """在画面里找文字，返回第一个匹配的中心点。"""
        needle = keyword.lower()
        for text, cx, cy, score in self.ocr_items:
            if needle in text.lower() and score >= 0.5:
                # 识别坐标是抓帧空间的，换算回真实屏幕坐标
                return (cx * self.scale, cy * self.scale)
        return None

    def start(self, name):
        routines = {'story': StoryRoutine, 'battle': BattleRoutine}
        if name not in routines:
            return False, '没有这个套路'
        if self.state != 'idle':
            return False, '已经在跑：' + self.state
        screen = self.app.screen()
        if not is_game(screen.get('pkg', '')):
            return False, '前台不是云游戏'
        self.w = screen.get('w', self.w)
        self.h = screen.get('h', self.h)
        pw = screen.get('pw') or self.w
        self.scale = float(self.w) / float(pw) if pw else 1.0
        self.source = screen.get('src', 'a11y')
        self.log('抓帧源 %s %sx%s 帧率 %s' % (self.source, screen.get('pw'), screen.get('ph'), screen.get('fps')))
        self.stopped = False
        self.routine = routines[name](self)
        self.state = name
        self.stats['started'] = time.time()
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()
        return True, 'ok'

    def stop(self):
        self.stopped = True
        self.state = 'idle'
        return True, 'ok'

    def loop(self):
        self.log('开始 ' + self.state)
        while not self.stopped:
            try:
                frame = self.app.frame()
                self.stats['frames'] += 1
                if frame is None:
                    self.log('拿不到画面，App 在吗？')
                    time.sleep(2)
                    continue
                # 一帧只做一次 OCR，供所有关键词复用
                self.ocr_items = ocr(frame)
                screen = self.app.screen()
                self.w = screen.get('w', self.w)
                self.h = screen.get('h', self.h)
                pw = screen.get('pw') or self.w
                self.scale = float(self.w) / float(pw) if pw else 1.0
                self.source = screen.get('src', 'a11y')
                if not is_game(screen.get('pkg', '')):
                    self.log('前台不是云游戏，暂停')
                    time.sleep(3)
                    continue
                state = classify(self.ocr_items, frame)
                self.page = state
                delay = self.routine.step(frame, state)
                self.stats['taps'] += 1
                time.sleep(max(0.15, delay / 1000.0))
            except Exception as error:
                self.log('出错 ' + str(error))
                time.sleep(2)
        self.state = 'idle'
        self.page = 'idle'
        self.log('停止')

    def snapshot(self):
        return {
            'state': self.state,
            'stats': self.stats,
            'page': self.page,
            'pageName': VoiceOfState.name(self.page),
            'logs': self.logs[-8:],
        }


# ---------- 离线自检 ----------
def offline_check(path):
    img = imread_raw(path)
    if img is None:
        print('读不了', path)
        return
    print('图片', img.shape, path)
    print('OCR 结果：')
    for text, cx, cy, score in ocr(img)[:40]:
        print(f'  [{score:.2f}] ({cx:.0f},{cy:.0f}) {text}')
    items = ocr(img)
    print('页面判断：', classify(items, img))
    for name in ('attack', 'skill', 'start', 'close_x'):
        hit = find_template(img, name)
        if hit:
            print(f'模板 {name} → ({hit[0]:.0f},{hit[1]:.0f}) 相似度 {hit[2]:.2f}')


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, obj, code=200):
        data = json.dumps(obj).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == '/status':
            self._json({'ok': True, **brain.snapshot()})
        else:
            self._json({'error': 'not found'}, 404)

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        body = json.loads(self.rfile.read(length) or b'{}')
        if self.path == '/start':
            ok, message = brain.start(body.get('routine', 'battle'))
            self._json({'ok': ok, 'error': '' if ok else message})
        elif self.path == '/stop':
            ok, _ = brain.stop()
            self._json({'ok': ok})
        else:
            self._json({'error': 'not found'}, 404)


brain = Brain()


def main():
    if len(sys.argv) > 1 and sys.argv[1] == 'offline':
        for path in sys.argv[2:]:
            offline_check(path)
        return
    server = ThreadingHTTPServer(('127.0.0.1', 8521), Handler)
    print('brain ready on 127.0.0.1:8521', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()

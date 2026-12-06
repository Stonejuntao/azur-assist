#!/usr/bin/env python3
"""从截图里裁一个按钮模板，存到 brain/templates。

用法：
  python3 tools/crop_template.py 截图.png 名字 中心x 中心y 边长
  python3 tools/crop_template.py 截图.png 名字 --box x0,y0,x1,y1
"""
import os
import sys

import cv2

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATES = os.path.join(HERE, 'templates')


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 1
    path, name = sys.argv[1], sys.argv[2]
    img = cv2.imread(path, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if img is None:
        print('读不了', path)
        return 1
    if sys.argv[3] == '--box':
        x0, y0, x1, y1 = [int(v) for v in sys.argv[4].split(',')]
    else:
        cx, cy, size = int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
        half = size // 2
        x0, y0, x1, y1 = cx - half, cy - half, cx + half, cy + half
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(img.shape[1], x1), min(img.shape[0], y1)
    crop = img[y0:y1, x0:x1]
    os.makedirs(TEMPLATES, exist_ok=True)
    out = os.path.join(TEMPLATES, name + '.png')
    cv2.imwrite(out, crop)
    print('已保存', out, crop.shape[1], 'x', crop.shape[0])
    return 0


if __name__ == '__main__':
    sys.exit(main())

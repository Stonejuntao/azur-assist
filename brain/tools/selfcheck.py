#!/usr/bin/env python3
"""在一张截图上试跑所有模板，检查识别效果和页面判断。

用法：python3 tools/selfcheck.py 截图.png
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import brain  # noqa: E402


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    image = brain.imread_raw(sys.argv[1])
    if image is None:
        print('读不了', sys.argv[1])
        return 1
    height, width = image.shape[:2]
    items = brain.ocr(image)
    print('图片', width, 'x', height)
    print('页面判断：', brain.classify(items, image))
    points = brain.locate_buttons(image, width, height, 1.0)
    for name in ('attack', 'skill', 'ultimate', 'dodge', 'kibo', 'sprint'):
        hit = brain.find_template(image, name, 0.6)
        print('  模板 %-9s' % name, '未命中' if hit is None else
              '(%d,%d) 相似度 %.2f 缩放 %.2f' % (hit[0], hit[1], hit[2], hit[3]))
    print('按钮坐标：', {k: (round(v[0]), round(v[1])) for k, v in sorted(points.items())})
    return 0


if __name__ == '__main__':
    sys.exit(main())

#!/bin/sh
# 看门狗：大脑进程掉了就拉起来
while true; do
  if ! pgrep -f 'brain[.]py' >/dev/null 2>&1; then
    cd "$(dirname "$0")" || exit 1
    nohup python3 ./brain.py >> brain.log 2>&1 &
  fi
  sleep 5
done

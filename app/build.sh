#!/usr/bin/env bash
# 构建星原助手 APK（不依赖 Android Studio / Gradle）
# 需要：JDK 17+、aapt2、zipalign、apksigner、python3、r8.jar、android.jar
set -euo pipefail
cd "$(dirname "$0")"

SDK_JAR=${ANDROID_JAR:-/opt/android.jar}
R8_JAR=${R8_JAR:-/opt/r8.jar}
MIN_SDK=${MIN_SDK:-26}
TARGET_SDK=${TARGET_SDK:-31}
OUT=build/AzurPad.apk

command -v aapt2 >/dev/null || { echo "缺 aapt2（apt install aapt）"; exit 1; }
command -v javac >/dev/null || { echo "缺 JDK"; exit 1; }
command -v zipalign >/dev/null || { echo "缺 zipalign（apt install zipalign）"; exit 1; }
command -v apksigner >/dev/null || { echo "缺 apksigner（apt install apksigner）"; exit 1; }
[ -f "$SDK_JAR" ] || { echo "缺 android.jar，可用 ANDROID_JAR=... 指定"; exit 1; }
[ -f "$R8_JAR" ] || { echo "缺 r8.jar，可用 R8_JAR=... 指定"; exit 1; }

rm -rf build/gen build/classes build/dex build/res.zip build/base.apk build/unsigned.apk build/aligned.apk
mkdir -p build/gen build/classes build/dex

aapt2 compile --dir res -o build/res.zip
aapt2 link -o build/base.apk -I "$SDK_JAR" --manifest AndroidManifest.xml \
  --java build/gen --min-sdk-version "$MIN_SDK" --target-sdk-version "$TARGET_SDK" build/res.zip

javac -encoding UTF-8 -source 8 -target 8 -classpath "$SDK_JAR" -d build/classes \
  build/gen/com/dsh/azurpad/R.java src/com/dsh/azurpad/*.java

java -cp "$R8_JAR" com.android.tools.r8.D8 --lib "$SDK_JAR" --min-api "$MIN_SDK" \
  --output build/dex build/classes/com/dsh/azurpad/*.class

python3 - <<'PY'
import shutil, zipfile
shutil.copyfile('build/base.apk', 'build/unsigned.apk')
with zipfile.ZipFile('build/unsigned.apk', 'a', zipfile.ZIP_DEFLATED) as archive:
    archive.write('build/dex/classes.dex', 'classes.dex')
PY

zipalign -f 4 build/unsigned.apk build/aligned.apk

if [ ! -f build/azurpad.jks ]; then
  keytool -genkeypair -keystore build/azurpad.jks -alias azur -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass azurpad -keypass azurpad -dname "CN=AzurPad"
fi

apksigner sign --ks build/azurpad.jks --ks-pass pass:azurpad --key-pass pass:azurpad \
  --out "$OUT" build/aligned.apk
apksigner verify "$OUT"
echo "OK: $OUT"

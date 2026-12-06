#!/usr/bin/env bash
# 一键发布 App：升版本号 → 构建 → 上传服务器 → 更新版本清单
#
# 用法：
#   bash tools/publish-app.sh "这次改了什么"
#
# 发完之后老师打开 App，3 秒内会看到「有新版本」的弹窗，点更新即可。
# 前提：本机 JDK / Flutter 路径不变，SSH 配置在 D:/AI/微信消息推送。
set -euo pipefail

NOTES="${1:-常规更新}"
APP="/d/AI/xinghe_workbench_flutter"
SSH_CFG="/d/AI/微信消息推送"
REMOTE_DIR="/var/www/xinghe-app"
BASE_URL="https://wb.luisclaw.cloud/xinghe-app"

export JAVA_HOME="D:/dev/jdk-17.0.21.1+2"
# 用 shell 版 flutter，不要用 flutter.bat：.bat 会走 cmd，
# 而 Git Bash 传过去的 PATH 是冒号分隔的，cmd 认不了，直接报 "Unable to find git"。
FLUTTER="/d/dev/flutter/bin/flutter"

cd "$APP"

# ---------- 1. 版本号 +1 ----------
CUR=$(grep -E "^version: " pubspec.yaml | sed 's/^version: //' | tr -d '\r')
NAME="${CUR%%+*}"
CODE="${CUR##*+}"
if [ "$NAME" = "$CODE" ]; then
  echo "pubspec.yaml 里的 version 缺少 +build 号，例如 1.2.3+15"; exit 1
fi
# 版本名也要跟着升（1.2.3 → 1.2.4）。只升 build 号的话，
# 老师看到的弹窗会写「有新版本 1.2.3」，跟已装的完全一样，没法判断到底更没更。
MAJOR="${NAME%%.*}"
REST="${NAME#*.}"
MINOR="${REST%%.*}"
PATCH="${REST##*.}"
NEW_NAME="$MAJOR.$MINOR.$((PATCH + 1))"
NEW_CODE=$((CODE + 1))
NEW="$NEW_NAME+$NEW_CODE"
sed -i "s/^version: .*/version: $NEW/" pubspec.yaml
echo "版本：$CUR → $NEW"

# ---------- 2. 构建 ----------
"$FLUTTER" build apk --release | tail -3

APK="$APP/build/app/outputs/flutter-apk/app-release.apk"
[ -f "$APK" ] || { echo "没找到构建产物"; exit 1; }
FILE="xinghe-workbench-$NEW_NAME.apk"
SIZE=$(stat -c %s "$APK")

# ---------- 3. 上传 APK ----------
scp -F "$SSH_CFG/config" -i "$SSH_CFG/id_ed25519" -o StrictHostKeyChecking=no \
    -o ConnectTimeout=20 "$APK" "tencent-jp:$REMOTE_DIR/$FILE"
echo "APK 已上传：$FILE（$((SIZE / 1024 / 1024)) MB）"

# ---------- 4. 更新版本清单 ----------
TMP=$(mktemp)
cat > "$TMP" <<EOF
{
  "versionCode": $NEW_CODE,
  "versionName": "$NEW_NAME",
  "apkUrl": "$BASE_URL/$FILE",
  "size": $SIZE,
  "publishedAt": "$(date +%F)",
  "notes": "$NOTES",
  "force": false
}
EOF
scp -F "$SSH_CFG/config" -i "$SSH_CFG/id_ed25519" -o StrictHostKeyChecking=no \
    -o ConnectTimeout=20 "$TMP" "tencent-jp:$REMOTE_DIR/version.json"

# ---------- 4.5 本地归档（发版台账 + 回滚资产）----------
# 以前这一步是手工做的，结果 1.2.15 / 1.2.16 两个包和清单都没归档，
# dist/version.json 一直停在 1.2.14。这里固化成脚本，发完自动落本地。
DIST="/d/AI/星禾教师工作台/dist"
mkdir -p "$DIST"
STAMP="$(date +%Y%m%d)"
ARCHIVE="$DIST/星禾·教师智能工作台_App_v${NEW_NAME}_${STAMP}.apk"
# 旧清单留一份备份，便于回看上一版发了什么
if [ -f "$DIST/version.json" ]; then
  cp -f "$DIST/version.json" "$DIST/version.json.bak-before-$(echo "$NEW_NAME" | tr -d '.')"
fi
cp -f "$APK" "$ARCHIVE"
cp -f "$TMP" "$DIST/version.json"
echo "本地归档：$(basename "$ARCHIVE") + version.json（v$NEW_NAME / code $NEW_CODE）"

# SAFE_DELETE 可能拦 rm 导致 set -e 中断，这里显式放过，别让归档后的收尾毁掉整个脚本
rm -f "$TMP" 2>/dev/null || true

# ---------- 5. 验证 ----------
echo "--- 线上清单 ---"
curl -s "$BASE_URL/version.json" || { echo "清单拉不到，检查 nginx"; exit 1; }
echo
echo "完成：$NAME (versionCode $NEW_CODE)"
echo "老师打开 App → 3 秒内弹「有新版本」→ 点更新即可，不用再发安装包"

#!/usr/bin/env bash
# Luna 模拟器 UI 冒烟截图：装 APK -> 冷启动 -> 依次截 首页/分类/详情(可选)/追剧/我的/设置。
# 模拟器注入无 token 公开测试源（emulator-test-sources.json）让首页填充；注入失败或源站不通则空态记录，不判失败。
# 禁止把任何 token 写进本脚本。真机验收不可替代（播放/网络/华为差异仍靠真机）。
set -eo pipefail

ADB="${ADB:-adb}"
PKG="${PKG:-com.luna.streaming}"
APK="${APK:?APK env required (path to luna-preview.apk)}"
OUT="${OUT:-emulator-screenshots}"
BOOT_TIMEOUT="${BOOT_TIMEOUT:-180}"
UI_TIMEOUT="${UI_TIMEOUT:-60}"
mkdir -p "$OUT"
LOG="$OUT/smoke.log"
: > "$LOG"

log() { echo "[smoke] $*" | tee -a "$LOG"; }
die() { echo "[smoke] FAIL: $*" | tee -a "$LOG" >&2; exit 1; }

command -v "$ADB" >/dev/null 2>&1 || die "adb not found: $ADB"
[ -f "$APK" ] || die "APK not found: $APK"
command -v python3 >/dev/null 2>&1 || die "python3 not found (needed to parse UI dump)"

# --- 等设备就绪：状态 device 且 boot_completed=1，条件轮询不死等 ---
wait_device() {
  local deadline=$((SECONDS + BOOT_TIMEOUT)) state boot
  while [ "$SECONDS" -lt "$deadline" ]; do
    state="$("$ADB" get-state 2>/dev/null || true)"
    if [ "$state" = "device" ]; then
      boot="$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
      [ "$boot" = "1" ] && { log "device ready"; return 0; }
    fi
    sleep 2
  done
  die "device not ready within ${BOOT_TIMEOUT}s (state=${state:-unknown})"
}

dump_ui() { # 输出本地 dump 文件路径
  local f="$OUT/.window_dump.xml"
  "$ADB" shell uiautomator dump /sdcard/window_dump.xml >/dev/null 2>&1 || return 1
  "$ADB" pull /sdcard/window_dump.xml "$f" >/dev/null 2>&1 || return 1
  [ -s "$f" ] || return 1
  echo "$f"
}

# 在 UI 树里按 text/content-desc 找中心点，输出 "x y"；找不到返回非零
find_text() {
  local dump="$1" text="$2"
  python3 - "$dump" "$text" <<'PY'
import re, sys
import xml.etree.ElementTree as ET
dump, want = sys.argv[1], sys.argv[2]
try:
    root = ET.parse(dump).getroot()
except Exception:
    sys.exit(1)
for node in root.iter("node"):
    label = node.get("text") or node.get("content-desc") or ""
    if label.strip() == want:
        m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.get("bounds") or "")
        if m:
            x1, y1, x2, y2 = map(int, m.groups())
            print((x1 + x2) // 2, (y1 + y2) // 2)
            sys.exit(0)
sys.exit(1)
PY
}

wait_text() { # wait_text <文本> <超时秒>：轮询 UI 树，出现返回 0
  local text="$1" timeout="${2:-$UI_TIMEOUT}" deadline=$((SECONDS + ${2:-$UI_TIMEOUT})) dump
  while [ "$SECONDS" -lt "$deadline" ]; do
    if dump="$(dump_ui)" && find_text "$dump" "$text" >/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}

screen_size() { # 输出 "宽 高"
  "$ADB" shell wm size 2>/dev/null | tr -d '\r' | sed -n 's/.*: \([0-9]*\)x\([0-9]*\).*/\1 \2/p' | head -1
}

tap_xy() { log "tap $1 $2"; "$ADB" shell input tap "$1" "$2" >/dev/null; }

# 元素定位优先，找不到用屏幕比例坐标兜底：tap_label <文本> <x比例> <y比例>
tap_label() {
  local text="$1" fx="$2" fy="$3" dump xy w h
  if dump="$(dump_ui)" && xy="$(find_text "$dump" "$text")"; then
    log "tap by element: $text -> $xy"
    # shellcheck disable=SC2086
    tap_xy $xy
    return 0
  fi
  read -r w h <<EOF
$(screen_size)
EOF
  [ -n "${w:-}" ] && [ -n "${h:-}" ] || die "cannot get screen size for fallback tap: $text"
  xy="$(python3 -c "print(int($w*$fx), int($h*$fy))")"
  log "tap by fallback coords: $text -> $xy (element not found, may be empty state)"
  # shellcheck disable=SC2086
  tap_xy $xy
}

shot() { # shot <文件名>：截图失败直接 FAIL，不吞错
  local name="$1" f="$OUT/$1"
  if ! "$ADB" exec-out screencap -p > "$f" 2>>"$LOG"; then
    die "screencap failed: $name"
  fi
  [ -s "$f" ] || die "screenshot empty: $name"
  head -c 4 "$f" | grep -q "$(printf '\211PNG')" || die "screenshot not PNG: $name"
  log "screenshot ok: $name ($(wc -c < "$f") bytes)"
}

# --- 注入无 token 测试源：adb root 写 AsyncStorage 数据库 RKStorage ---
# release 包 run-as 不可用；GitHub 模拟器 google_apis 镜像可 adb root。失败只 WARN 降级空态。
seed_sources() {
  local cfg="${TEST_SOURCES:-$(dirname "$0")/emulator-test-sources.json}"
  [ "${SEED_SOURCES:-1}" = "1" ] || { log "seed skipped (SEED_SOURCES=0)"; return 0; }
  [ -f "$cfg" ] || { log "WARN: test sources not found: $cfg; home may be empty"; return 0; }
  "$ADB" root >>"$LOG" 2>&1 || { log "WARN: adb root failed; cannot seed sources, home may be empty"; return 0; }
  "$ADB" wait-for-device >>"$LOG" 2>&1 || true
  local sql="$OUT/.seed.sql"
  python3 - "$cfg" "$sql" <<'PY'
import json, sys
src = open(sys.argv[1], encoding="utf-8").read()
json.loads(src)  # 校验合法 JSON
esc = src.replace("'", "''")
with open(sys.argv[2], "w", encoding="utf-8") as f:
    f.write("CREATE TABLE IF NOT EXISTS catalystLocalStorage (key TEXT PRIMARY KEY, value TEXT NOT NULL);\n")
    f.write(f"INSERT OR REPLACE INTO catalystLocalStorage VALUES ('luna-video-sources', '{esc}');\n")
    f.write("INSERT OR REPLACE INTO catalystLocalStorage VALUES ('luna-disclaimer-accepted', '1');\n")
PY
  "$ADB" push "$sql" /sdcard/luna-seed.sql >>"$LOG" 2>&1 || { log "WARN: push seed sql failed"; return 0; }
  if "$ADB" shell "mkdir -p /data/data/$PKG/databases && sqlite3 /data/data/$PKG/databases/RKStorage < /sdcard/luna-seed.sql" >>"$LOG" 2>&1; then
    log "seeded test sources into RKStorage (no token, public sources only)"
  else
    log "WARN: sqlite3 seed failed (no sqlite3 or no root); home may be empty"
  fi
}

wait_device

log "installing $APK"
"$ADB" install -r "$APK" >>"$LOG" 2>&1 || die "adb install failed (see $LOG)"
"$ADB" shell pm clear "$PKG" >>"$LOG" 2>&1 || log "pm clear failed (fresh install, ignore)"

seed_sources

log "cold start $PKG"
"$ADB" shell am start -n "$PKG/.MainActivity" >>"$LOG" 2>&1 \
  || "$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >>"$LOG" 2>&1 \
  || die "launch failed (see $LOG)"

# 等 App 到前台
deadline=$((SECONDS + UI_TIMEOUT))
until "$ADB" shell dumpsys window windows 2>/dev/null | tr -d '\r' | grep -q "mCurrentFocus.*$PKG"; do
  [ "$SECONDS" -lt "$deadline" ] || die "app not in foreground within ${UI_TIMEOUT}s"
  sleep 2
done
log "app in foreground"
shot "00-launch.png"

# 首启声明门：出现就点同意，没出现跳过
if wait_text "同意并继续" 15; then
  tap_label "同意并继续" 0.5 0.85
  log "disclaimer accepted"
else
  log "no disclaimer gate (already accepted or different first screen)"
fi

if wait_text "首页" "$UI_TIMEOUT"; then
  log "home tab visible"
else
  log "WARN: 首页 not found in UI tree within ${UI_TIMEOUT}s; screenshot anyway (empty/error state evidence)"
fi
# 等首页内容填充：轮询「最新上映」出现，超时容忍空态标注，不判失败
if wait_text "最新上映" "${CONTENT_TIMEOUT:-60}"; then
  log "home-content: filled (最新上映 visible)"
else
  log "home-content: empty/timeout (source unreachable or seed failed; check screenshot)"
fi
shot "01-home.png"

tap_label "分类" 0.375 0.96
wait_text "分类" 15 || log "WARN: category screen not confirmed"
sleep 3
shot "02-category.png"

# 详情可选：回首页点第一张卡区域；空态无卡则截图记录，不判失败
tap_label "首页" 0.125 0.96
sleep 3
tap_label "__first_card__" 0.25 0.42
sleep 4
shot "03-detail-or-empty.png"
log "detail shot taken (empty state possible without source config; check image)"
"$ADB" shell input keyevent 4 >/dev/null || true
sleep 2

tap_label "追剧" 0.625 0.96
wait_text "追剧" 15 || log "WARN: watchlist screen not confirmed"
sleep 3
shot "04-watchlist.png"

tap_label "我的" 0.875 0.96
wait_text "我的" 15 || log "WARN: profile screen not confirmed"
sleep 3
shot "05-profile.png"

# 设置 = 我的页菜单「播放与外观」；禁止进「网络与代理」页截图（防 token 出现在产物里）
tap_label "播放与外观" 0.5 0.35
sleep 3
shot "06-settings.png"

"$ADB" shell dumpsys window windows > "$OUT/final-window.txt" 2>&1 || true
log "done: $(ls "$OUT"/*.png | wc -l) screenshots in $OUT"

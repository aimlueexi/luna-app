#!/usr/bin/env bash
# Luna 模拟器 UI 冒烟截图：装 APK -> 冷启动 -> 依次截 首页/分类/详情(可选)/追剧/我的/设置。
# 模拟器注入无 token 公开测试源（emulator-test-sources.json）让首页填充；注入失败或源站不通则空态记录，不判失败。
# 禁止把任何 token 写进本脚本。真机验收不可替代（播放/网络/华为差异仍靠真机）。
set -eo pipefail

ADB="${ADB:-adb}"
PKG="${PKG:-com.luna.streaming}"  # 与 app.json android.package 一致；装后 pm list 核对自愈
APK="${APK:?APK env required (path to luna-preview.apk)}"
OUT="${OUT:-emulator-screenshots}"
BOOT_TIMEOUT="${BOOT_TIMEOUT:-180}"
UI_TIMEOUT="${UI_TIMEOUT:-60}"
mkdir -p "$OUT"
LOG="$OUT/smoke.log"
: > "$LOG"

log() { echo "[smoke] $*" | tee -a "$LOG"; }
die() { echo "[smoke] FAIL: $*" | tee -a "$LOG" >&2; exit 1; }

dump_failure() { # 失败取证：logcat 关键行 + dumpsys 原始输出，打到 stdout 和日志
  log "--- failure evidence: pm list packages (luna) ---"
  "$ADB" shell pm list packages 2>/dev/null | tr -d '\r' | grep -i luna | tee -a "$LOG" || true
  log "--- failure evidence: logcat (AndroidRuntime/ActivityTaskManager/FATAL) ---"
  "$ADB" logcat -d 2>/dev/null | grep -iE 'AndroidRuntime|ActivityTaskManager|FATAL' | tail -100 | tee -a "$LOG" || true
  log "--- failure evidence: dumpsys window (mCurrentFocus/mFocusedApp) ---"
  
# 基线补帧场景（Lu 同意 Muse 自行补）：空态/320/失败页，证据型不判失败
"$ADB" shell input keyevent 4 >/dev/null || true; sleep 2
tap_label "追剧" 0.625 0.96; sleep 3
shot "07-watchlist-empty.png"
tap_label "我的" 0.875 0.96; sleep 3
if wait_text "观看历史" 10; then tap_label "观看历史" 0.5 0.5; sleep 3; shot "08-history-empty.png";
else log "WARN: history entry not found; history-empty frame missing"; fi
"$ADB" shell input keyevent 4 >/dev/null || true; sleep 2
# 320dp 小屏：720px @ density 360 = 320dp 宽
"$ADB" shell wm size 720x1280 >/dev/null || true
"$ADB" shell wm density 360 >/dev/null || true
sleep 3; tap_label "首页" 0.125 0.96; sleep 4
shot "09-home-320.png"
"$ADB" shell wm size reset >/dev/null || true
"$ADB" shell wm density reset >/dev/null || true
sleep 3
# 播放失败页尝试：点首卡进详情点播放，等失败页；源可达则拍到播放器，标注未确认
tap_label "__first_card__" 0.25 0.42; sleep 4
if wait_text "播放" 10; then tap_label "播放" 0.5 0.4; sleep 20; fi
shot "10-player-or-failure.png"
log "player/failure shot taken (failure page only if source dead; check image)"

"$ADB" shell dumpsys window windows 2>/dev/null | tr -d '\r' | grep -E 'mCurrentFocus|mFocusedApp' | tee -a "$LOG" || true
  log "--- failure evidence: pidof $PKG ---"
  "$ADB" shell pidof "$PKG" 2>&1 | tee -a "$LOG" || true
}


command -v "$ADB" >/dev/null 2>&1 || die "adb not found: $ADB"
[ -f "$APK" ] || die "APK not found: $APK"
command -v python3 >/dev/null 2>&1 || die "python3 not found (needed to parse UI dump)"

# --- 等设备就绪：状态 device 且 boot_completed=1，条件轮询不死等 ---
# wait_device [超时秒]：等状态 device 且 boot_completed=1；超时返回 1（由调用方决定 die 还是降级），不死等
wait_device() {
  local timeout="${1:-$BOOT_TIMEOUT}" deadline state boot
  deadline=$((SECONDS + timeout))
  while [ "$SECONDS" -lt "$deadline" ]; do
    state="$("$ADB" get-state 2>/dev/null || true)"
    if [ "$state" = "device" ]; then
      boot="$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
      [ "$boot" = "1" ] && { log "device ready"; return 0; }
    fi
    sleep 2
  done
  log "device not ready within ${timeout}s (state=${state:-unknown})"
  return 1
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
  # adb root 会重启 adbd，设备短暂 offline 是正常现象：等它回来再继续（#43 教训：不等就往下跑，
  # 后面冷启动失败会被误判成 App 问题）。等不回来只降级空态，冷启动前的在线检查会明确报设备丢失。
  wait_device "${RECOVER_TIMEOUT:-60}" || { log "WARN: device did not come back after adb root; skip seed, home may be empty"; return 0; }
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

wait_device || die "device not ready within ${BOOT_TIMEOUT}s"

log "installing $APK"
if ! "$ADB" install -r "$APK" >>"$LOG" 2>&1; then
  log "install failed once; waiting for device and retrying"
  wait_device "${RECOVER_TIMEOUT:-60}" || die "device lost during install (emulator died, not app)"
  "$ADB" install -r "$APK" >>"$LOG" 2>&1 || die "adb install failed after retry (see $LOG)"
fi
# 核对实际安装包名（#45/#46 教训：脚本写死 com.luna.app 与实际 com.luna.streaming 不符，
# Monkey -4/am start 类不存在全是查错包名）。pm list 为准，不符则自愈切换，无 luna 包才判失败。
installed="$("$ADB" shell pm list packages 2>/dev/null | tr -d '\r' | sed 's/^package://' | grep -i luna || true)"
log "installed luna packages: ${installed:-none}"
if ! printf '%s\n' "$installed" | grep -qx "$PKG"; then
  detected="$(printf '%s\n' "$installed" | head -1)"
  [ -n "$detected" ] || { dump_failure; die "no luna package installed after adb install (APK applicationId mismatch?)"; }
  log "WARN: expected $PKG not installed; using detected package $detected"
  PKG="$detected"
fi
"$ADB" shell pm clear "$PKG" >>"$LOG" 2>&1 || log "pm clear failed (fresh install, ignore)"

seed_sources

# 冷启动前先确认设备还在线：掉线就等恢复，等不回来明确报设备丢失，不误判成 App 启动失败（#43）
wait_device "${RECOVER_TIMEOUT:-60}" || die "device offline before cold start (emulator died, not app)"


launch_app() {
  # 先解析 MAIN/LAUNCHER 入口再 am start 明确组件，不靠 monkey 猜（Monkey -4=找不到入口）
  local resolved component
  resolved="$("$ADB" shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER "$PKG" 2>&1 | tr -d '\r')"
  log "resolve-activity output: $resolved"
  component="$(printf '%s\n' "$resolved" | grep -E '^[A-Za-z0-9_.]+/[A-Za-z0-9_.$]+$' | tail -1 || true)"
  if [ -z "$component" ]; then
    dump_failure
    die "no MAIN/LAUNCHER activity resolved for $PKG (manifest entry missing or wrong package)"
  fi
  # 清旧 logcat：前台判定靠本次启动的 Displayed 行，旧缓冲会误判
  "$ADB" logcat -c >/dev/null 2>&1 || true
  log "am start output:"
  "$ADB" shell am start -n "$component" 2>&1 | tee -a "$LOG"
}

app_in_foreground() {
  # #47 教训：App 已 Displayed、pidof 存在、无 FATAL，但 dumpsys 焦点段为空，
  # 只认 mCurrentFocus 把正常启动误判成失败。前台判定改 pidof 存在 + logcat
  # 本次 Displayed；dumpsys 焦点只作另一充分信号，为空不判死。
  local pid
  pid="$("$ADB" shell pidof "$PKG" 2>/dev/null | tr -d '\r' || true)"
  [ -n "$pid" ] || return 1
  if "$ADB" logcat -d 2>/dev/null | grep "Displayed $PKG/" >/dev/null; then
    return 0
  fi
  
# 基线补帧场景（Lu 同意 Muse 自行补）：空态/320/失败页，证据型不判失败
"$ADB" shell input keyevent 4 >/dev/null || true; sleep 2
tap_label "追剧" 0.625 0.96; sleep 3
shot "07-watchlist-empty.png"
tap_label "我的" 0.875 0.96; sleep 3
if wait_text "观看历史" 10; then tap_label "观看历史" 0.5 0.5; sleep 3; shot "08-history-empty.png";
else log "WARN: history entry not found; history-empty frame missing"; fi
"$ADB" shell input keyevent 4 >/dev/null || true; sleep 2
# 320dp 小屏：720px @ density 360 = 320dp 宽
"$ADB" shell wm size 720x1280 >/dev/null || true
"$ADB" shell wm density 360 >/dev/null || true
sleep 3; tap_label "首页" 0.125 0.96; sleep 4
shot "09-home-320.png"
"$ADB" shell wm size reset >/dev/null || true
"$ADB" shell wm density reset >/dev/null || true
sleep 3
# 播放失败页尝试：点首卡进详情点播放，等失败页；源可达则拍到播放器，标注未确认
tap_label "__first_card__" 0.25 0.42; sleep 4
if wait_text "播放" 10; then tap_label "播放" 0.5 0.4; sleep 20; fi
shot "10-player-or-failure.png"
log "player/failure shot taken (failure page only if source dead; check image)"

"$ADB" shell dumpsys window windows 2>/dev/null | tr -d '\r' | grep "mCurrentFocus.*$PKG" >/dev/null
}

log "cold start $PKG"
launch_app || { dump_failure; die "launch failed (see $LOG)"; }

# 等 App 到前台；中途掉线先等设备恢复并重拉一次，仍不行才判失败
deadline=$((SECONDS + UI_TIMEOUT))
relaunched=0
until app_in_foreground; do
  if [ "$("$ADB" get-state 2>/dev/null || true)" != "device" ]; then
    log "device went offline while waiting for foreground"
    wait_device "${RECOVER_TIMEOUT:-60}" || die "device lost while waiting for foreground (emulator died, not app)"
    if [ "$relaunched" = "0" ]; then
      relaunched=1
      log "relaunching after device recovery"
      launch_app || die "relaunch failed (see $LOG)"
      deadline=$((SECONDS + UI_TIMEOUT))
    fi
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    dump_failure
    die "app not in foreground within ${UI_TIMEOUT}s (device online, app-side)"
  fi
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


# 基线补帧场景（Lu 同意 Muse 自行补）：空态/320/失败页，证据型不判失败
"$ADB" shell input keyevent 4 >/dev/null || true; sleep 2
tap_label "追剧" 0.625 0.96; sleep 3
shot "07-watchlist-empty.png"
tap_label "我的" 0.875 0.96; sleep 3
if wait_text "观看历史" 10; then tap_label "观看历史" 0.5 0.5; sleep 3; shot "08-history-empty.png";
else log "WARN: history entry not found; history-empty frame missing"; fi
"$ADB" shell input keyevent 4 >/dev/null || true; sleep 2
# 320dp 小屏：720px @ density 360 = 320dp 宽
"$ADB" shell wm size 720x1280 >/dev/null || true
"$ADB" shell wm density 360 >/dev/null || true
sleep 3; tap_label "首页" 0.125 0.96; sleep 4
shot "09-home-320.png"
"$ADB" shell wm size reset >/dev/null || true
"$ADB" shell wm density reset >/dev/null || true
sleep 3
# 播放失败页尝试：点首卡进详情点播放，等失败页；源可达则拍到播放器，标注未确认
tap_label "__first_card__" 0.25 0.42; sleep 4
if wait_text "播放" 10; then tap_label "播放" 0.5 0.4; sleep 20; fi
shot "10-player-or-failure.png"
log "player/failure shot taken (failure page only if source dead; check image)"

"$ADB" shell dumpsys window windows > "$OUT/final-window.txt" 2>&1 || true
log "done: $(ls "$OUT"/*.png | wc -l) screenshots in $OUT"

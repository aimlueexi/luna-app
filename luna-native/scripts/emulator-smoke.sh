#!/usr/bin/env bash
# Luna 模拟器 UI 冒烟：装 APK -> 冷启动 -> 严格到达确认 10 页（首页内容/分类/搜索/详情/播放失败页/
# 追剧/我的/播放设置/视频源管理/观看历史），任一页未到达或内容为空直接 FAIL，不再空态容忍。
# 种子源为确定性 Fixture源（emulator-test-sources.json，api 指向仓库内 fixture-cms.json 静态 JSON，
# 以 # 结尾使取数后缀落入 fragment 被忽略，任何 ac/wd/ids/t 请求都回同一份 12 条内容）；无 token。
# 禁止把任何 token 写进本脚本。真机验收不可替代（播放/网络/华为差异仍靠真机）。
# 种子注入（#49 教训）：先冷启让 App 自己建 RKStorage（owner/user_version 都对），force-stop 后
# root 写种子 + PRAGMA user_version=1 + chown 还给 App + restorecon + 自检证据进日志；
# 直接 root 建库会因 user_version=0 触发 AsyncStorage onCreate 建表冲突且 root 所有权 App 无权读写，种子整体读不到。
# 10 页到达后默认跑对抗模式（CHAOS=1）：固定种子随机点按/滑动/返回/长按乱操作找崩，
# 事件序列落 chaos-events.log 可复现，崩溃日志+截图收集后 FAIL；Test Runner 只收原始结果不判定。
# 模拟器内只有 Fixture 种子源、无真实配置，随机点按不会截到 token。CHAOS=0 可关。
# 实操录屏（RECORD=1 默认）：冷启动起全程录屏（10 页到达+对抗），screenrecord 单段上限
# 170 秒自动续段 record-001.mp4、record-002.mp4… 落 $OUT 随 artifact 上传，早上扫视频验收；
# 失败退出也停录拉回（失败视频最有价值）；RECORD=1 却无有效 mp4 判 FAIL，没录屏不准合。RECORD=0 可关。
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
  log "--- failure evidence: logcat (AndroidRuntime/ActivityTaskManager/FATAL/AsyncStorage/SQLite) ---"
  # AsyncStorage/SQLite/RKStorage 关键字：#49 种子库打不开时 DB 错误不在旧采集范围，日志里看不到直接报错
  "$ADB" logcat -d 2>/dev/null | grep -iE 'AndroidRuntime|ActivityTaskManager|FATAL|AsyncStorage|SQLite|RKStorage|catalystLocalStorage' | tail -100 | tee -a "$LOG" || true
  log "--- failure evidence: dumpsys window (mCurrentFocus/mFocusedApp) ---"
  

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

# 子串匹配版（按钮文案带集数后缀等场景）：find_text_contains / wait_text_contains
find_text_contains() {
  local dump="$1" text="$2"
  python3 - "$dump" "$text" <<'PYEOF'
import re, sys
import xml.etree.ElementTree as ET
dump, want = sys.argv[1], sys.argv[2]
try:
    root = ET.parse(dump).getroot()
except Exception:
    sys.exit(1)
for node in root.iter("node"):
    label = node.get("text") or node.get("content-desc") or ""
    if want in label:
        m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.get("bounds") or "")
        if m:
            x1, y1, x2, y2 = map(int, m.groups())
            print((x1 + x2) // 2, (y1 + y2) // 2)
            sys.exit(0)
sys.exit(1)
PYEOF
}

wait_text_contains() { # wait_text_contains <子串> <超时秒>
  local text="$1" timeout="${2:-$UI_TIMEOUT}" deadline=$((SECONDS + ${2:-$UI_TIMEOUT})) dump
  while [ "$SECONDS" -lt "$deadline" ]; do
    if dump="$(dump_ui)" && find_text_contains "$dump" "$text" >/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}

# 严格到达断言：等不到目标文案即取证并 FAIL（空内容/未到达不容忍）
assert_page() { # assert_page <页名> <目标文案> <超时秒>
  local page="$1" text="$2" timeout="${3:-30}"
  if wait_text_contains "$text" "$timeout"; then
    log "page ok: $page (saw: $text)"
  else
    shot "FAIL-$page.png" || true
    dump_failure
    die "page not reached or empty: $page (missing: $text)"
  fi
}

tap_contains() { # tap_contains <子串> <x比例> <y比例>：子串定位优先，坐标兜底
  local text="$1" fx="$2" fy="$3" dump xy w h
  if dump="$(dump_ui)" && xy="$(find_text_contains "$dump" "$text")"; then
    log "tap by element(contains): $text -> $xy"
    # shellcheck disable=SC2086
    tap_xy $xy
    return 0
  fi
  read -r w h <<EOF2
$(screen_size)
EOF2
  [ -n "${w:-}" ] && [ -n "${h:-}" ] || die "cannot get screen size for fallback tap: $text"
  xy="$(python3 -c "print(int($w*$fx), int($h*$fy))")"
  log "tap by fallback coords: $text -> $xy (element not found)"
  # shellcheck disable=SC2086
  tap_xy $xy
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

# 底栏 tab 固定坐标点按（#50 教训）：tab 文案与页内按钮同名（追剧=详情+追剧钮、
# 首页/分类/我的亦可能同名），tap_label 元素定位会误匹配页内元素假过；tab 只按比例坐标点
tap_tab() { # tap_tab <名称> <x比例>
  local name="$1" fx="$2" w h xy
  read -r w h <<EOF_TAB
$(screen_size)
EOF_TAB
  [ -n "${w:-}" ] && [ -n "${h:-}" ] || die "cannot get screen size for tab tap: $name"
  # y 比例按 #51 截图实测：1080x2400 tab 图标+文字 y 2140-2241，中心 2190/2400=0.9125；
  # 旧值 0.96=2304 落系统导航区（2320+），点按无效停首页（#51 第二页失败真因）
  xy="$(python3 -c "print(int($w*$fx), int($h*0.9125))")"
  log "tap tab by coords: $name -> $xy"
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

# --- 实操录屏：冷启动到对抗结束全程，分段续录，退出（含 FAIL）停录拉回 $OUT 随 artifact ---
RECORD="${RECORD:-1}"
RECORD_SEGMENT="${RECORD_SEGMENT:-170}"   # screenrecord 单段上限约 180 秒，170 续段留余量
RECORD_BITRATE="${RECORD_BITRATE:-2500000}"
RECORD_PID=""
RECORD_STARTED=0
RECORD_STOP="$OUT/.record-stop"
RECORD_DONE="$OUT/.record-done"

record_loop() { # 后台续段录制；段满/改分辨率提前结束都立即续下一段，拉取后台跑不挡续录
  local i=1 fails=0 started dur dev name
  while [ ! -f "$RECORD_STOP" ] && [ "$i" -le 20 ]; do
    name="$(printf 'record-%03d.mp4' "$i")"
    dev="/sdcard/luna-$name"
    started=$SECONDS
    # 先删设备旧段：否则本轮录制失败时 pull 会拉回上轮残留 mp4 冒充本轮录屏
    "$ADB" shell rm -f "$dev" >/dev/null 2>&1 || true
    "$ADB" shell screenrecord --time-limit "$RECORD_SEGMENT" --bit-rate "$RECORD_BITRATE" "$dev" >>"$LOG" 2>&1 || true
    dur=$((SECONDS - started))
    if [ -f "$RECORD_STOP" ]; then
      "$ADB" pull "$dev" "$OUT/$name" >>"$LOG" 2>&1 || true
      break
    fi
    ( "$ADB" pull "$dev" "$OUT/$name" >>"$LOG" 2>&1 || true ) &
    if [ "$dur" -lt 3 ]; then
      fails=$((fails + 1))
      if [ "$fails" -ge 3 ]; then
        log "WARN: screenrecord failed repeatedly, giving up recording"
        break
      fi
      sleep 1
    else
      fails=0
    fi
    i=$((i + 1))
  done
  wait || true
  : > "$RECORD_DONE"
}

record_start() {
  [ "$RECORD" = "1" ] || { log "record skipped (RECORD=0)"; return 0; }
  rm -f "$RECORD_STOP" "$RECORD_DONE" "$OUT"/record-*.mp4
  RECORD_STARTED=1
  record_loop &
  RECORD_PID=$!
  log "record start: segment=${RECORD_SEGMENT}s bitrate=$RECORD_BITRATE -> $OUT/record-NNN.mp4"
}

record_stop() { # 停录并拉回全部段；有有效 mp4 返回 0。未开录（装包前失败）不判录屏失败
  [ "$RECORD" = "1" ] || return 0
  [ "$RECORD_STARTED" = "1" ] || return 0
  : > "$RECORD_STOP"
  # SIGINT 让 screenrecord 正常收尾写 mp4 索引；直接 kill 会损坏文件
  "$ADB" shell pkill -INT screenrecord >/dev/null 2>&1 || "$ADB" shell killall -INT screenrecord >/dev/null 2>&1 || true
  local waited=0
  while [ ! -f "$RECORD_DONE" ] && [ "$waited" -lt 30 ]; do sleep 1; waited=$((waited + 1)); done
  if [ ! -f "$RECORD_DONE" ]; then
    log "WARN: record loop did not stop in 30s, killing it and pulling segments directly"
    [ -n "$RECORD_PID" ] && kill "$RECORD_PID" 2>/dev/null || true
    "$ADB" shell pkill -INT screenrecord >/dev/null 2>&1 || true
    sleep 2
    local dev
    for dev in $("$ADB" shell ls /sdcard/luna-record-*.mp4 2>/dev/null | tr -d '\r'); do
      "$ADB" pull "$dev" "$OUT/$(basename "$dev" | sed 's/^luna-//')" >>"$LOG" 2>&1 || true
    done
  fi
  [ -n "$RECORD_PID" ] && { wait "$RECORD_PID" 2>/dev/null || true; }
  RECORD_PID=""
  local count=0 bytes=0 f sz
  for f in "$OUT"/record-*.mp4; do
    [ -s "$f" ] || continue
    sz="$(wc -c < "$f")"
    if [ "$sz" -gt 1024 ]; then count=$((count + 1)); bytes=$((bytes + sz)); fi
  done
  log "record result: segments=$count bytes=$bytes dir=$OUT"
  [ "$count" -gt 0 ]
}

on_exit() { # 任何退出（含 FAIL）都停录拉回；录屏缺失把成功升级为 FAIL，没录屏不准合
  local rc=$?
  trap - EXIT
  if ! record_stop; then
    log "FAIL: no valid recording produced (RECORD=1 but no mp4 segment)"
    [ "$rc" -eq 0 ] && rc=1
  fi
  exit "$rc"
}
trap on_exit EXIT

# 启动/前台判定（定义在种子注入之前：种子注入要先冷启让 App 自己建库）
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
  

"$ADB" shell dumpsys window windows 2>/dev/null | tr -d '\r' | grep "mCurrentFocus.*$PKG" >/dev/null
}

# --- 注入无 token Fixture源：先冷启建库，再 adb root 写 AsyncStorage 数据库 RKStorage ---
# release 包 run-as 不可用；GitHub 模拟器 google_apis 镜像可 adb root。
# #49 根因：首启前 root 直接 mkdir+sqlite3 建库两处致命——user_version=0 触发 AsyncStorage
# onCreate 执行无 IF NOT EXISTS 的建表抛 SQLiteException；root 所有权 App uid 无写权限且
# deleteDatabase 自愈删不掉。结果种子整体读不到（声明门照弹、源池为空、首页无「最新上映」）。
# 修法：先冷启让 App 自己建库（owner/user_version 都对），force-stop 后写种子，
# 仍补 PRAGMA user_version=1 + chown 还给 App + restorecon 兜底（App 没建库时手动建也成立），
# 写完自检（user_version/keys/ls -lZ）进日志，不合格直接 FAIL 不再降级空态等 90 秒误判。
seed_sources() {
  local cfg="${TEST_SOURCES:-$(dirname "$0")/emulator-test-sources.json}"
  [ "${SEED_SOURCES:-1}" = "1" ] || { log "seed skipped (SEED_SOURCES=0)"; return 0; }
  [ -f "$cfg" ] || { dump_failure; die "seed: test sources not found: $cfg (strict pages need Fixture source)"; }
  "$ADB" root >>"$LOG" 2>&1 || { dump_failure; die "seed: adb root failed; cannot seed Fixture source"; }
  # adb root 会重启 adbd，设备短暂 offline 是正常现象：等它回来再继续（#43 教训）
  wait_device "${RECOVER_TIMEOUT:-60}" || { dump_failure; die "seed: device did not come back after adb root"; }
  local dbdir="/data/data/$PKG/databases" db="/data/data/$PKG/databases/RKStorage"
  # 1) 先冷启让 App 自己建库，再 force-stop 写种子（不改变文件 owner）
  log "seed: priming cold start so app creates RKStorage itself"
  launch_app || log "WARN: seed priming launch failed; will create seed db manually"
  local deadline=$((SECONDS + ${SEED_DB_TIMEOUT:-30})) db_seen=""
  while [ "$SECONDS" -lt "$deadline" ]; do
    db_seen="$("$ADB" shell "ls $db 2>/dev/null" 2>/dev/null | tr -d '\r' || true)"
    [ -n "$db_seen" ] && break
    sleep 2
  done
  if [ -n "$db_seen" ]; then
    log "seed: app created RKStorage; force-stop before writing seed"
  else
    log "WARN: app did not create RKStorage within ${SEED_DB_TIMEOUT:-30}s; creating seed db manually (user_version=1 + chown)"
  fi
  "$ADB" shell am force-stop "$PKG" >>"$LOG" 2>&1 || true
  sleep 1
  # 2) 生成 seed SQL（含 PRAGMA user_version=1，与 AsyncStorage DATABASE_VERSION 对齐）
  local sql="$OUT/.seed.sql"
  python3 - "$cfg" "$sql" <<'PYEOF'
import json, sys
src = open(sys.argv[1], encoding="utf-8").read()
json.loads(src)  # 校验合法 JSON
esc = src.replace("'", "''")
with open(sys.argv[2], "w", encoding="utf-8") as f:
    f.write("CREATE TABLE IF NOT EXISTS catalystLocalStorage (key TEXT PRIMARY KEY, value TEXT NOT NULL);\n")
    f.write(f"INSERT OR REPLACE INTO catalystLocalStorage VALUES ('luna-video-sources', '{esc}');\n")
    f.write("INSERT OR REPLACE INTO catalystLocalStorage VALUES ('luna-disclaimer-accepted', '1');\n")
    f.write("PRAGMA user_version=1;\n")
PYEOF
  "$ADB" push "$sql" /sdcard/luna-seed.sql >>"$LOG" 2>&1 || { dump_failure; die "seed: push seed sql failed"; }
  # 3) 写种子
  if ! "$ADB" shell "mkdir -p $dbdir && sqlite3 $db < /sdcard/luna-seed.sql" >>"$LOG" 2>&1; then
    dump_failure
    die "seed: sqlite3 seed write failed (see $LOG)"
  fi
  # 4) 所有权还给 App + 权限收紧 + SELinux 上下文修复（root 写过的文件三样都可能不对）
  local uid
  uid="$("$ADB" shell "stat -c %u /data/data/$PKG" 2>/dev/null | tr -d '\r' || true)"
  case "$uid" in
    ''|*[!0-9]*)
      uid="$("$ADB" shell dumpsys package "$PKG" 2>/dev/null | tr -d '\r' | sed -n 's/.*userId=\([0-9]*\).*/\1/p' | head -1 || true)"
      ;;
  esac
  if [ -n "$uid" ]; then
    if "$ADB" shell "chown -R $uid:$uid $dbdir && chmod 700 $dbdir && chmod 600 $dbdir/*" >>"$LOG" 2>&1; then
      log "seed: chown -R $uid:$uid $dbdir done"
    else
      log "WARN: seed chown/chmod failed (uid=$uid); app may not read RKStorage"
    fi
  else
    log "WARN: seed could not resolve app uid; chown skipped, app may not read RKStorage"
  fi
  if "$ADB" shell "restorecon -R $dbdir" >>"$LOG" 2>&1; then
    log "seed: restorecon -R $dbdir done"
  else
    log "WARN: seed restorecon failed or unavailable; SELinux context may block app"
  fi
  # 5) 种子自检证据进日志：user_version + keys + 所有权/上下文；不合格直接 FAIL
  local check
  check="$("$ADB" shell "sqlite3 $db 'PRAGMA user_version; SELECT key FROM catalystLocalStorage ORDER BY key;'" 2>&1 | tr -d '\r' || true)"
  log "seed check: user_version + keys => $(printf '%s' "$check" | tr '\n' ' ')"
  log "seed check: ls -lZ $dbdir =>"
  "$ADB" shell "ls -lZ $dbdir" 2>&1 | tr -d '\r' | tee -a "$LOG" || "$ADB" shell "ls -l $dbdir" 2>&1 | tr -d '\r' | tee -a "$LOG" || true
  if ! printf '%s\n' "$check" | grep -qx '1' \
     || ! printf '%s\n' "$check" | grep -qx 'luna-video-sources' \
     || ! printf '%s\n' "$check" | grep -qx 'luna-disclaimer-accepted'; then
    dump_failure
    die "seed self-check failed: user_version/keys not as expected (see seed check lines above)"
  fi
  "$ADB" shell rm -f /sdcard/luna-seed.sql >/dev/null 2>&1 || true
  log "seeded Fixture source into RKStorage (no token, static fixture JSON only; self-check ok)"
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


log "cold start $PKG"
record_start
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
# --- 严格到达确认 10 页：任一页未到达/内容为空即 FAIL（Fixture源确定性内容） ---
CONTENT_TIMEOUT="${CONTENT_TIMEOUT:-90}"
PAGE_TIMEOUT="${PAGE_TIMEOUT:-30}"
PLAY_TIMEOUT="${PLAY_TIMEOUT:-120}"

# 1/10 首页内容：最新上映区 + Fixture 条目上屏才算到达，空态判 FAIL
assert_page "01-home" "首页" "$UI_TIMEOUT"
assert_page "01-home-content" "最新上映" "$CONTENT_TIMEOUT"
assert_page "01-home-content" "Fixture Alpha" "$CONTENT_TIMEOUT"
shot "01-home.png"

# 2/10 分类：分类签 + Fixture 内容
tap_tab "分类" 0.375
assert_page "02-category" "全部" "$PAGE_TIMEOUT"
assert_page "02-category" "Fixture" "$CONTENT_TIMEOUT"
shot "02-category.png"

# 3/10 搜索：回首页点头部搜索，输入 Fixture，结果含 Fixture Alpha
tap_tab "首页" 0.125
sleep 2
tap_label "搜索" 0.92 0.06
assert_page "03-search" "搜索片名" "$PAGE_TIMEOUT"
tap_contains "搜索片名" 0.5 0.06
sleep 1
"$ADB" shell input text "Fixture" >/dev/null
assert_page "03-search" "Fixture Alpha" "$CONTENT_TIMEOUT"
shot "03-search.png"

# 4/10 详情：点搜索结果首条，详情含立即播放
tap_label "Fixture Alpha" 0.25 0.3
assert_page "04-detail" "立即播放" "$PAGE_TIMEOUT"
assert_page "04-detail" "Fixture Alpha" "$PAGE_TIMEOUT"
shot "04-detail.png"

# 5/10 播放失败页：Fixture 播放地址确定性不可达（example.com 404），
# 必须落播放失败页（标题+重试钮）；一直转圈/无失败页判 FAIL
tap_contains "立即播放" 0.5 0.4
assert_page "05-playback-failure" "播放失败" "$PLAY_TIMEOUT"
assert_page "05-playback-failure" "重试" "$PAGE_TIMEOUT"
shot "05-playback-failure.png"
"$ADB" shell input keyevent 4 >/dev/null || true
sleep 2
# 失败页返回可能回详情：仍见立即播放则再退一层回主框架
if wait_text_contains "立即播放" 5; then
  "$ADB" shell input keyevent 4 >/dev/null || true
  sleep 2
fi

# 6/10 追剧
tap_tab "追剧" 0.625
assert_page "06-watchlist" "追剧清单" "$PAGE_TIMEOUT"
shot "06-watchlist.png"

# 7/10 我的：菜单含播放与外观/视频源管理（禁止进网络与代理页截图防 token 入产物）
tap_tab "我的" 0.875
assert_page "07-profile" "播放与外观" "$PAGE_TIMEOUT"
assert_page "07-profile" "视频源管理" "$PAGE_TIMEOUT"
shot "07-profile.png"

# 8/10 播放设置（播放与外观）
tap_label "播放与外观" 0.5 0.35
assert_page "08-playback-settings" "自动连播下一集" "$PAGE_TIMEOUT"
shot "08-playback-settings.png"
"$ADB" shell input keyevent 4 >/dev/null || true
sleep 2

# 9/10 视频源管理：种子 Fixture源必须在列（证明种子注入生效）
tap_label "视频源管理" 0.5 0.45
assert_page "09-sources" "Fixture源" "$PAGE_TIMEOUT"
shot "09-sources.png"
"$ADB" shell input keyevent 4 >/dev/null || true
sleep 2

# 10/10 观看历史（追剧页历史页签；我的页无此入口）
tap_tab "追剧" 0.625
sleep 2
tap_label "历史" 0.83 0.2
assert_page "10-history" "观看历史" "$PAGE_TIMEOUT"
shot "10-history.png"
"$ADB" shell input keyevent 4 >/dev/null || true
sleep 2

# 基线补帧（证据型，不判失败）：320dp 小屏首页
"$ADB" shell wm size 720x1280 >/dev/null || true
"$ADB" shell wm density 360 >/dev/null || true
sleep 3
tap_tab "首页" 0.125
sleep 4
shot "11-home-320.png"
"$ADB" shell wm size reset >/dev/null || true
"$ADB" shell wm density reset >/dev/null || true
sleep 2

# --- 对抗模式：随机乱操作找崩（出包后、真机验前；崩溃先在这里暴露，不浪费真机轮次） ---
if [ "${CHAOS:-1}" = "1" ]; then
  CHAOS_EVENTS="${CHAOS_EVENTS:-120}"
  CHAOS_SEED="${CHAOS_SEED:-20261230}"
  CHAOS_LOG="$OUT/chaos-events.log"
  : > "$CHAOS_LOG"
  read -r cw ch <<EOF3
$(screen_size)
EOF3
  [ -n "${cw:-}" ] && [ -n "${ch:-}" ] || die "chaos: cannot get screen size"
  # 固定种子生成事件序列：同种子同序列，崩溃可按 chaos-events.log 逐步复现
  python3 - "$CHAOS_SEED" "$CHAOS_EVENTS" "$cw" "$ch" > "$OUT/.chaos-events.txt" <<'PY'
import random, sys
seed, n, w, h = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
rng = random.Random(seed)
def pt():
    return rng.randint(int(w*0.02), int(w*0.98)), rng.randint(int(h*0.03), int(h*0.98))
for _ in range(n):
    r = rng.random()
    if r < 0.60:
        x, y = pt(); print(f"tap {x} {y}")
    elif r < 0.85:
        x1, y1 = pt(); x2, y2 = pt(); print(f"swipe {x1} {y1} {x2} {y2}")
    elif r < 0.95:
        print("back")
    else:
        x, y = pt(); print(f"longpress {x} {y}")
PY
  # 清 logcat 建基线：之后扫到的 FATAL/ANR 都是对抗期间新发生的
  "$ADB" logcat -c >/dev/null 2>&1 </dev/null || true
  log "chaos start: events=$CHAOS_EVENTS seed=$CHAOS_SEED screen=${cw}x${ch}"
  chaos_exits=0
  chaos_i=0
  chaos_adb_failures=0
  # #53 教训：退出检测只看 pidof，退到桌面进程仍存活，事件全打在桌面仍报
  # exits=0 假绿。前台判定改看焦点窗口包名；焦点瞬时为空（#47）重试 3 次再判退出。
  chaos_foreground() {
    local try
    for try in 1 2 3; do
      if "$ADB" shell dumpsys window windows 2>/dev/null </dev/null | tr -d '\r' \
          | grep -E 'mCurrentFocus|mFocusedApp' | grep -q "$PKG"; then
        return 0
      fi
      sleep 0.5
    done
    return 1
  }
  chaos_ensure_foreground() { # 投递事件前调用：不在前台=已退出，计数+重拉+等回前台，拉不回 FAIL
    chaos_foreground && return 0
    chaos_exits=$((chaos_exits + 1))
    echo "exit #$chaos_exits before event $((chaos_i + 1)): app not in foreground, relaunching" >> "$CHAOS_LOG"
    log "chaos: app not in foreground before event $((chaos_i + 1)) (exit #$chaos_exits), relaunching"
    launch_app </dev/null >/dev/null 2>&1 || true
    local waited=0
    while [ "$waited" -lt 10 ]; do
      chaos_foreground && return 0
      sleep 1
      waited=$((waited + 1))
    done
    log "chaos result: events_done=$chaos_i crashes=0 exits=$chaos_exits adb_failures=$chaos_adb_failures seed=$CHAOS_SEED incomplete"
    die "chaos: app did not return to foreground after relaunch at event $((chaos_i + 1)) FAIL"
  }
  chaos_check_crash() { # 扫崩溃/ANR；命中收集日志+截图并 FAIL（原始结果交 Test Runner，不在此判定根因）
    local hits
    hits="$("$ADB" logcat -d 2>/dev/null </dev/null | grep -E 'FATAL EXCEPTION|ANR in '"$PKG" || true)"
    if [ -n "$hits" ]; then
      printf '%s\n' "$hits" | tee -a "$LOG" "$CHAOS_LOG" >/dev/null
      "$ADB" logcat -d > "$OUT/chaos-crash-logcat.txt" 2>&1 </dev/null || true
      shot "chaos-crash.png" </dev/null || true
      log "chaos result: events_done=$chaos_i crashes=1 exits=$chaos_exits seed=$CHAOS_SEED"
      die "chaos crash detected at event $chaos_i (see chaos-crash-logcat.txt + chaos-events.log)"
    fi
  }
  while IFS= read -r ev; do
    # 轮3 M7：循环 stdin 是事件文件，循环内全部 adb（含
    # chaos_check_crash/shot/launch_app 内部 adb，靠调用处
    # 重定向继承）一律 </dev/null，防 adb shell 吃掉后续事件行
    # 整改 M7：adb input 失败计数且不计入 events_done，
    # 失败>0 最终判 FAIL（旧写法 || true 吞失败仍计数假绿）
    # shellcheck disable=SC2086
    set -- $ev
    chaos_ensure_foreground </dev/null
    chaos_rc=0
    case "$1" in
      tap)       "$ADB" shell input tap "$2" "$3" >/dev/null 2>&1 </dev/null || chaos_rc=$? ;;
      swipe)     "$ADB" shell input swipe "$2" "$3" "$4" "$5" 200 >/dev/null 2>&1 </dev/null || chaos_rc=$? ;;
      back)      "$ADB" shell input keyevent 4 >/dev/null 2>&1 </dev/null || chaos_rc=$? ;;
      longpress) "$ADB" shell input swipe "$2" "$3" "$2" "$3" 800 >/dev/null 2>&1 </dev/null || chaos_rc=$? ;;
      *)         chaos_rc=1 ;;
    esac
    if [ "$chaos_rc" -ne 0 ]; then
      chaos_adb_failures=$((chaos_adb_failures + 1))
      echo "adb-failure rc=$chaos_rc $ev" >> "$CHAOS_LOG"
      continue
    fi
    chaos_i=$((chaos_i + 1))
    echo "$chaos_i $ev" >> "$CHAOS_LOG"
    sleep 0.3
    if [ $((chaos_i % 20)) -eq 0 ]; then
      chaos_check_crash </dev/null
      shot "chaos-$(printf '%03d' "$chaos_i").png" </dev/null
    fi
  done < "$OUT/.chaos-events.txt"
  chaos_check_crash </dev/null
  # 末事件后若已退出，计数并拉回再拍 final，避免 final 图是桌面却报 exits=0
  chaos_ensure_foreground </dev/null
  shot "chaos-final.png" </dev/null
  # B3-32 事件数不足目标判 FAIL 不假绿（生成/读取中断、循环提前退出）
  # M7：adb 失败>0 同判 FAIL，events_done 只算成功投递事件
  if [ "$chaos_adb_failures" -gt 0 ]; then
    log "chaos result: events_done=$chaos_i crashes=0 exits=$chaos_exits adb_failures=$chaos_adb_failures seed=$CHAOS_SEED incomplete"
    die "chaos adb failures: events_done=$chaos_i adb_failures=$chaos_adb_failures FAIL"
  fi
  if [ "$chaos_i" -lt "$CHAOS_EVENTS" ]; then
    log "chaos result: events_done=$chaos_i crashes=0 exits=$chaos_exits adb_failures=$chaos_adb_failures seed=$CHAOS_SEED incomplete"
    die "chaos incomplete: events_done=$chaos_i < $CHAOS_EVENTS FAIL"
  fi
  log "chaos result: events_done=$chaos_i crashes=0 exits=$chaos_exits adb_failures=$chaos_adb_failures seed=$CHAOS_SEED"
fi

"$ADB" shell dumpsys window windows > "$OUT/final-window.txt" 2>&1 || true
log "done: 10/10 pages reached, $(ls "$OUT"/*.png | wc -l) screenshots in $OUT"

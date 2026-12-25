#!/usr/bin/env bash
# Daemon WS liveness harness. Runs the worktree daemon against a loopback fake
# server and judges each scenario.
#
# usage: run.sh [H1|H1X|H2|H3|H4|credit|credit-on|pty-gate|unthrottled|collapse|media|sim|ptysim|detect|all] [--expect current|fixed] [--build]
#
#   --expect current  (default) judge as the unmodified code should behave: H1, H2 RED; H3, H4 GREEN
#   --expect fixed    judge the after-fix contract. `all` accepts H1B/H2/H3/H4 only;
#                     H1A and H1X remain runnable exploratory diagnostics, not acceptance gates.
#   --build           rebuild the daemon into packages/daemon/.harness-dist first
#
# Safety: refuses to run outside a linked git worktree; uses a throwaway HOME,
# profile "wsharness", HEALTH_PORT 3104 and a file token store, so it never
# reads or writes the real ~/.jerico, ~/.bridge or the Keychain. Every run
# snapshots the prod/dev daemons before and after; any change is a FAIL.
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
WT="$(git -C "$HERE" rev-parse --show-toplevel)"
if [ "$(git -C "$WT" rev-parse --git-dir)" = "$(git -C "$WT" rev-parse --git-common-dir)" ]; then
  echo "REFUSED: $WT is not a linked worktree (launchd runs the main checkout's daemon)"; exit 2
fi

SCEN="${1:-all}"; shift || true
EXPECT=current; BUILD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --expect) EXPECT="$2"; shift 2 ;;
    --build) BUILD=1; shift ;;
    *) echo "unknown arg $1"; exit 2 ;;
  esac
done
case "$EXPECT" in current|fixed) ;; *) echo "--expect must be current|fixed"; exit 2 ;; esac

DAEMON_DIR="$WT/packages/daemon"
DAEMON_ENTRY="$DAEMON_DIR/.harness-dist/index.js"
WS_MODULE="$(ls -d "$WT"/node_modules/.pnpm/ws@8.20.0/node_modules/ws 2>/dev/null | head -1)"
SERVER_PORT=47811
HEALTH_PORT=3104
export BRIDGE_KEEPALIVE_MS="${BRIDGE_KEEPALIVE_MS:-15000}"
export BRIDGE_PONG_DEADLINE_MS="${BRIDGE_PONG_DEADLINE_MS:-15000}"
CREDIT_DURATION_SEC="${WSLH_CREDIT_DURATION_SEC:-120}"
MIN_FREE_KB=$((5 * 1024 * 1024))
LOG_CAP=$((20 * 1024 * 1024))
HOME_CAP_KB=$((50 * 1024))

if [ "$BUILD" = 1 ]; then
  (cd "$DAEMON_DIR" && JERICO_DAEMON_BUILD_OUT=.harness-dist bun run build) || { echo "BUILD FAILED"; exit 2; }
fi
[ -f "$DAEMON_ENTRY" ] || { echo "missing $DAEMON_ENTRY (run with --build)"; exit 2; }
case "$(cd "$(dirname "$DAEMON_ENTRY")" && pwd -P)" in "$(cd "$WT" && pwd -P)"/*) ;; *) echo "REFUSED: daemon entry outside worktree"; exit 2 ;; esac
[ -n "$WS_MODULE" ] || { echo "ws@8.20.0 not installed in worktree (npx pnpm@10 install --frozen-lockfile)"; exit 2; }

RUN_DIR="${TMPDIR:-/tmp}/ws-liveness-harness/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$RUN_DIR"
echo "run dir: $RUN_DIR"
echo "daemon:  $DAEMON_ENTRY sha1=$(shasum "$DAEMON_ENTRY" | cut -c1-12) node=$(node --version)"
echo "timers:  BRIDGE_KEEPALIVE_MS=$BRIDGE_KEEPALIVE_MS BRIDGE_PONG_DEADLINE_MS=$BRIDGE_PONG_DEADLINE_MS expect=$EXPECT"

now_ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time*1000'; }
free_kb() { df -k /System/Volumes/Data | awk 'NR==2{print $4}'; }

guard_snapshot() {
  local prod dev
  prod=$(launchctl list | awk '$3=="com.jerico.bridge-agent"{print $1}')
  dev=$(launchctl list | awk '$3=="com.jerico.bridge-agent.dev"{print $1}')
  echo "prod_pid=$prod dev_pid=$dev"
  echo "prod_proc=$(ps -axo pid=,command= | awk '$2=="/Applications/jerico.app/Contents/Resources/bridge-agent" && $3=="start" && NF==3 {print $1}' | tr '\n' ' ')"
  launchctl list | grep com.jerico.bridge-agent | awk '{print "launchctl", $1, $3}' | sort
  echo "health3101_version=$(curl -s --max-time 3 127.0.0.1:3101/health | jq -r .version 2>/dev/null)"
}

DPID=""; SPID=""; CPID=""; NPID=""; WPID=""; SIM_BIN=""
kill_stack() {
  [ -n "$NPID" ] && kill "$NPID" 2>/dev/null
  if [ -n "$DPID" ] && kill -0 "$DPID" 2>/dev/null; then
    kill -CONT "$DPID" 2>/dev/null
    kill -TERM "$DPID" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$DPID" 2>/dev/null || break; sleep 0.5; done
    kill -KILL "$DPID" 2>/dev/null
  fi
  pkill -f ': wslh-flood' 2>/dev/null
  [ -n "$SPID" ] && kill "$SPID" 2>/dev/null
  sleep 0.5
  [ -n "$CPID" ] && kill "$CPID" 2>/dev/null
  wait 2>/dev/null
  DPID=""; SPID=""; CPID=""; NPID=""
}
leftovers() {
  pgrep -fl ': wslh-flood|ws-liveness-harness/fake-server.mjs|ws-liveness-harness/capwrite.mjs|--profile wsharness' | grep -v "$$" || true
}

TRIP=""
check_limits() {   # $1 = scenario dir
  local f; f=$(free_kb)
  if [ "$f" -lt "$MIN_FREE_KB" ]; then TRIP="disk free ${f}KB < ${MIN_FREE_KB}KB"; return 1; fi
  local h; h=$(du -sk "$RUN_DIR/home" 2>/dev/null | awk '{print $1}')
  if [ "${h:-0}" -gt "$HOME_CAP_KB" ]; then TRIP="isolated daemon home ${h}KB > ${HOME_CAP_KB}KB"; return 1; fi
  local l; l=$(stat -f %z "$1/daemon.log" 2>/dev/null || echo 0)
  if [ "$l" -gt $((LOG_CAP + 4096)) ]; then TRIP="daemon.log ${l}B over cap"; return 1; fi
  return 0
}
# Sleeps $1 seconds in 10 s slices, checking disk/log limits each slice.
guarded_sleep() {  # $1 seconds, $2 scenario dir
  local left=$1
  while [ "$left" -gt 0 ]; do
    check_limits "$2" || return 1
    local step=$(( left < 10 ? left : 10 ))
    sleep "$step"; left=$((left - step))
  done
  check_limits "$2"
}

start_stack() {  # $1 dir, $2 mode, $3 tickMs, $4 flood, $5 ack, $6 credit window
  local dir=$1
  local home_leaf=home
  local harness_home="$RUN_DIR/$home_leaf"
  mkdir -p "$dir" "$harness_home/.bridge" "$harness_home/.jerico/profiles/wsharness"
  local cfg="$harness_home/.jerico/profiles/wsharness/settings.json"
  printf '{"server":"ws://127.0.0.1:%s/ws/daemon","name":"ws-liveness-harness","token":"wslh-fake-token-not-a-secret"}\n' "$SERVER_PORT" > "$cfg"
  chmod 600 "$cfg"
  WSLH_WS_MODULE="$WS_MODULE" WSLH_PORT=$SERVER_PORT WSLH_MODE="$2" WSLH_TICK_MS="$3" WSLH_FLOOD="$4" WSLH_ACK="${5:-0}" \
    WSLH_SERVER_LOG="$dir/server.log" node "$HERE/fake-server.mjs" &
  SPID=$!
  for _ in $(seq 1 40); do grep -q '"ev":"listening"' "$dir/server.log" 2>/dev/null && break; sleep 0.25; done
  rm -f "$dir/d.fifo"; mkfifo "$dir/d.fifo"
  node "$HERE/capwrite.mjs" "$dir/daemon.log" "$LOG_CAP" < "$dir/d.fifo" &
  CPID=$!
  # PATH holds only system dirs plus a node-only bin dir: with a fresh HOME, agent
  # detection would otherwise run e.g. `copilot --version`, which unpacks ~150 MB
  # into ~/Library/Caches. Only `sh` needs to be detectable here.
  mkdir -p "$RUN_DIR/bin"; ln -sf "$(command -v node)" "$RUN_DIR/bin/node"
  # SIM rows prepend the harness shim dir (SIM_BIN): xcrun with its screenshot
  # source and a timing wrapper around the real sips; both refuse outside this harness.
  ( cd "$RUN_DIR/home" && exec env -i PATH="${SIM_BIN:+$SIM_BIN:}/usr/bin:/bin:/usr/sbin:/sbin:$RUN_DIR/bin" \
      HOME="$RUN_DIR/home" TMPDIR="${TMPDIR:-/tmp}" SHELL=/bin/sh TERM=xterm-256color \
      BRIDGE_DAEMON=1 HEALTH_PORT=$HEALTH_PORT \
      JERICO_ISOLATED_HARNESS=1 JERICO_HARNESS_FILE_TOKEN_STORE=1 \
      BRIDGE_KEEPALIVE_MS="$BRIDGE_KEEPALIVE_MS" BRIDGE_PONG_DEADLINE_MS="$BRIDGE_PONG_DEADLINE_MS" \
      BRIDGE_CREDIT_WINDOW_BYTES="${6:-0}" \
      node "$DAEMON_ENTRY" --profile wsharness start ) > "$dir/d.fifo" 2>&1 &
  DPID=$!
  for _ in $(seq 1 120); do grep -q '"event":"ws.connected"' "$dir/daemon.log" 2>/dev/null && return 0; sleep 0.25; done
  echo "  daemon did not connect within 30 s"; return 1
}

start_netstat() {  # $1 dir
  ( while :; do
      [ "$(stat -f %z "$1/netstat.log" 2>/dev/null || echo 0)" -gt "$LOG_CAP" ] && exit 0
      t=$(now_ms); netstat -anv -p tcp 2>/dev/null | grep "127.0.0.1.$SERVER_PORT " | sed "s/^/$t /" >> "$1/netstat.log"
      sleep 1
    done ) &
  NPID=$!
}

write_marks() { echo "$1" > "$2/marks.json"; }

RESULTS=()
FAILED=0
record() { RESULTS+=("$1"); case "$1" in *" FAIL "*) FAILED=1 ;; esac; }

run_h1a() {
  local dir="$RUN_DIR/H1A"; echo "== H1A: throttled read + PTY flood + 2 s ticks (150 s)"
  check_limits "$RUN_DIR" || { record "H1A FAIL aborted: $TRIP"; return; }
  if start_stack "$dir" throttle 2000 1; then
    start_netstat "$dir"
    local t0; t0=$(now_ms)
    guarded_sleep 150 "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT,\"runMs\":$(( $(now_ms) - t0 ))}" "$dir"
    kill_stack
    [ $ok -ne 0 ] && { record "H1A FAIL aborted: $TRIP"; return; }
    record "$(node "$HERE/judge.mjs" H1A "$EXPECT" "$dir")"
  else kill_stack; record "H1A FAIL harness: daemon never connected"; fi

}

run_h1b() {
  local dir="$RUN_DIR/H1B"; echo "== H1B: PTY flood, server stops reading entirely, still sends ticks (75 s)"
  check_limits "$RUN_DIR" || { record "H1B FAIL aborted: $TRIP"; return; }
  if start_stack "$dir" stopread 2000 1; then
    start_netstat "$dir"
    guarded_sleep 75 "$dir"; local ok2=$?
    write_marks "{\"serverPort\":$SERVER_PORT}" "$dir"
    kill_stack
    [ $ok2 -ne 0 ] && { record "H1B FAIL aborted: $TRIP"; return; }
    record "$(node "$HERE/judge.mjs" H1B "$EXPECT" "$dir")"
  else kill_stack; record "H1B FAIL harness: daemon never connected"; fi
}

run_h1() {
  run_h1a
  [ -z "$TRIP" ] && run_h1b
}

# The brief's H1 throttle (20 ms/s) drains a loopback queue in one window, so
# H1X caps the read rate in bytes/s to model a slow uplink. --expect current:
# INFO only (characterises the self-kill). --expect fixed: a gate (V1b).
run_h1x() {
  local bps="${WSLH_READ_BPS:-65536}"
  # The fixed-mode gate is defined at 64 KiB/s; an override only applies to exploration.
  if [ "$EXPECT" = fixed ] && [ "$bps" != 65536 ]; then echo "  H1X gate pins 65536 B/s (ignoring WSLH_READ_BPS=$bps)"; bps=65536; fi
  local dir="$RUN_DIR/H1X"; echo "== H1X ($([ "$EXPECT" = fixed ] && echo gate || echo exploratory)): PTY flood, server reads at most ${bps} B/s, 2 s ticks (150 s)"
  check_limits "$RUN_DIR" || { record "H1X FAIL aborted: $TRIP"; return; }
  export WSLH_READ_BPS=$bps
  if start_stack "$dir" ratelimit 2000 1; then
    start_netstat "$dir"
    local t0; t0=$(now_ms)
    guarded_sleep 150 "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT,\"runMs\":$(( $(now_ms) - t0 )),\"readBps\":$bps}" "$dir"
    kill_stack
    [ $ok -ne 0 ] && { record "H1X FAIL aborted: $TRIP"; return; }
    record "$(node "$HERE/judge.mjs" H1X "$EXPECT" "$dir")"
  else kill_stack; record "H1X FAIL harness: daemon never connected"; fi
}

run_h2() {
  local dir="$RUN_DIR/H2"; echo "== H2: idle, SIGSTOP 90 s, SIGCONT, observe 45 s"
  check_limits "$RUN_DIR" || { record "H2 FAIL aborted: $TRIP"; return; }
  if start_stack "$dir" normal 0 0; then
    guarded_sleep 20 "$dir" || { kill_stack; record "H2 FAIL aborted: $TRIP"; return; }
    local stopAt contAt
    stopAt=$(now_ms); kill -STOP "$DPID"
    guarded_sleep 90 "$dir"; local ok=$?
    contAt=$(now_ms); kill -CONT "$DPID"
    [ $ok -ne 0 ] && { kill_stack; record "H2 FAIL aborted: $TRIP"; return; }
    guarded_sleep 45 "$dir"; ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT,\"stopAt\":$stopAt,\"contAt\":$contAt}" "$dir"
    kill_stack
    [ $ok -ne 0 ] && { record "H2 FAIL aborted: $TRIP"; return; }
    record "$(node "$HERE/judge.mjs" H2 "$EXPECT" "$dir")"
  else kill_stack; record "H2 FAIL harness: daemon never connected"; fi
}

run_h3() {
  local dir="$RUN_DIR/H3"; echo "== H3: black hole (30 s)"
  check_limits "$RUN_DIR" || { record "H3 FAIL aborted: $TRIP"; return; }
  if start_stack "$dir" blackhole 0 0; then
    guarded_sleep 30 "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT}" "$dir"
    kill_stack
    [ $ok -ne 0 ] && { record "H3 FAIL aborted: $TRIP"; return; }
    record "$(node "$HERE/judge.mjs" H3 "$EXPECT" "$dir")"
  else kill_stack; record "H3 FAIL harness: daemon never connected"; fi
}

run_h4() {
  local dir="$RUN_DIR/H4"; echo "== H4: normal baseline, 2 s ticks (300 s)"
  check_limits "$RUN_DIR" || { record "H4 FAIL aborted: $TRIP"; return; }
  if start_stack "$dir" normal 2000 0; then
    local t0; t0=$(now_ms)
    guarded_sleep 300 "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT,\"runMs\":$(( $(now_ms) - t0 ))}" "$dir"
    kill_stack
    [ $ok -ne 0 ] && { record "H4 FAIL aborted: $TRIP"; return; }
    record "$(node "$HERE/judge.mjs" H4 "$EXPECT" "$dir")"
  else kill_stack; record "H4 FAIL harness: daemon never connected"; fi
}

run_credit_one() { # $1 rate B/s (0=unthrottled), $2 off|on, $3 optional window, $4 optional tag suffix
  local rate=$1 flag=$2 window=${3:-262144} suffix=${4:-}
  local tag="${rate}_${flag}${suffix}"
  local dir="$RUN_DIR/CREDIT_$tag" mode=ratelimit ack=0 credit=0
  [ "$rate" = 0 ] && mode=normal
  [ "$flag" = on ] && { ack=1; credit=$window; }
  echo "== CREDIT $tag: ${CREDIT_DURATION_SEC}s, rate=${rate}B/s window=${credit} grace=${WSLH_GRACE:-real} tick=0"
  export WSLH_READ_BPS=$rate
  if start_stack "$dir" "$mode" 0 1 "$ack" "$credit"; then
    start_netstat "$dir"; local t0; t0=$(now_ms)
    guarded_sleep "$CREDIT_DURATION_SEC" "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT,\"runMs\":$(( $(now_ms) - t0 )),\"readBps\":$rate,\"flag\":\"$flag\",\"windowBytes\":$credit}" "$dir"
    kill_stack
    [ $ok -ne 0 ] && { record "CREDIT_$tag FAIL aborted: $TRIP"; return; }
    local base=""; [ "$flag" = on ] && base="$RUN_DIR/CREDIT_${rate}_off${suffix}"
    record "$(node "$HERE/judge.mjs" CREDIT fixed "$dir" "$base")"
  else kill_stack; record "CREDIT_$tag FAIL harness: daemon never connected"; fi
}

run_credit_stop() { # $1 stopread|swallow
  local mode=$1
  local dir="$RUN_DIR/CREDIT_$mode"
  echo "== CREDIT $mode detection (75 s)"
  if start_stack "$dir" "$mode" 0 1 1 262144; then
    start_netstat "$dir"; guarded_sleep 75 "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT}" "$dir"; kill_stack
    [ $ok -ne 0 ] && { record "CREDIT_$mode FAIL aborted: $TRIP"; return; }
    record "$(node "$HERE/judge.mjs" CREDIT_STOP fixed "$dir")"
  else kill_stack; record "CREDIT_$mode FAIL harness: daemon never connected"; fi
}

run_credit() {
  if [ "${WSLH_CREDIT_SKIP_SWEEP:-0}" != 1 ]; then
    for rate in ${WSLH_CREDIT_RATES:-8192 16384 32768 65536 131072 262144 0}; do
      run_credit_one "$rate" off
      run_credit_one "$rate" on
    done
    run_credit_one 65536 on 131072
  fi
  if [ "${WSLH_CREDIT_SKIP_DETECTION:-0}" != 1 ]; then
    run_credit_stop stopread
    run_credit_stop swallow
  fi
}

# Generic credit-mode row. The caller sets ROW_* knobs; run_row clears them.
#   ROW_FLAG=on|off (default on)  ROW_WINDOW=<flag bytes> (default 131072)
#   ROW_STEP=<atMs>:<bps>[,...]   rate steps after the limiter starts
#   ROW_GATE4001=1|0              whether a server 4001 fails the row (default 1)
#   ROW_DUR=<sec>                 default WSLH_CREDIT_DURATION_SEC
#   ROW_PTY=flood|trickle|none    PTY producer (default flood)
#   ROW_MEDIA=<count>             media_preview requests for the MEDIA405 fixture
#   ROW_MEDIA_CAP=<bytes>         base64 cap the MEDIA judge enforces
#   ROW_SIM=1                     spawn a stubbed sim_ios panel (sim-shims/)
#   ROW_STOP=stopread|swallow     stop the reader ROW_STOP_AFTER ms after load
run_row() { # $1 tag, $2 judge scenario, $3 rate B/s (0 = unthrottled)
  local tag=$1 judge=$2 rate=$3
  local flag=${ROW_FLAG:-on} window=${ROW_WINDOW:-131072} dur=${ROW_DUR:-$CREDIT_DURATION_SEC}
  local dir="$RUN_DIR/$tag" mode=ratelimit ack=0 credit=0
  [ "$rate" = 0 ] && mode=normal
  [ "$flag" = on ] && { ack=1; credit=$window; }
  echo "== $tag: ${dur}s judge=$judge rate=${rate}B/s step=${ROW_STEP:-none} window=$credit grace=${WSLH_GRACE:-real} tick=0"
  check_limits "$RUN_DIR" || { record "$tag FAIL aborted: $TRIP"; unset ROW_FLAG ROW_WINDOW ROW_STEP ROW_GATE4001 ROW_DUR; return; }
  export WSLH_READ_BPS=$rate WSLH_READ_BPS_STEP="${ROW_STEP:-}" WSLH_PTY="${ROW_PTY:-flood}" WSLH_MEDIA_COUNT="${ROW_MEDIA:-0}"
  [ "${ROW_MEDIA:-0}" -gt 0 ] && { make_media_fixture || { record "$tag FAIL harness: media fixture"; return; }; }
  export WSLH_SIM="${ROW_SIM:-0}" WSLH_STOP="${ROW_STOP:-}" WSLH_STOP_AFTER_MS="${ROW_STOP_AFTER:-5000}"
  SIM_BIN=""
  [ "${ROW_SIM:-0}" = 1 ] && { make_sim_fixture || { record "$tag FAIL harness: sim fixture"; return; }; SIM_BIN="$RUN_DIR/simbin"; }
  if start_stack "$dir" "$mode" 0 1 "$ack" "$credit"; then
    start_netstat "$dir"; local t0; t0=$(now_ms)
    guarded_sleep "$dur" "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT,\"runMs\":$(( $(now_ms) - t0 )),\"readBps\":$rate,\"step\":\"${ROW_STEP:-}\",\"flag\":\"$flag\",\"windowBytes\":$credit,\"grace\":\"${WSLH_GRACE:-real}\",\"gate4001\":${ROW_GATE4001:-1},\"mediaCount\":${ROW_MEDIA:-0},\"mediaCap\":${ROW_MEDIA_CAP:-0},\"mediaRung1B64\":${MEDIA_RUNG1_B64:-0},\"sim\":${ROW_SIM:-0},\"pty\":\"${ROW_PTY:-flood}\"}" "$dir"
    kill_stack
    # The daemon's capture path writes /tmp/sim_frame_<agentId>.{png,jpg}; drop this row's.
    for id in $(grep '"ev":"sim_spawn_sent"' "$dir/server.log" 2>/dev/null | grep -o '"agentId":"[0-9a-f-]*"' | cut -d'"' -f4); do rm -f "/tmp/sim_frame_$id.png" "/tmp/sim_frame_$id.jpg"; done
    [ "${ROW_SIM:-0}" = 1 ] && [ -f "$RUN_DIR/simbin/capture-timing.log" ] && mv "$RUN_DIR/simbin/capture-timing.log" "$dir/capture-timing.log"
    if [ $ok -ne 0 ]; then record "$tag FAIL aborted: $TRIP"
    else record "$tag $(node "$HERE/judge.mjs" "$judge" fixed "$dir")"; fi
  else kill_stack; record "$tag FAIL harness: daemon never connected"; fi
  unset WSLH_READ_BPS_STEP WSLH_PTY WSLH_MEDIA_COUNT WSLH_SIM WSLH_STOP WSLH_STOP_AFTER_MS ROW_FLAG ROW_WINDOW ROW_STEP ROW_GATE4001 ROW_DUR ROW_PTY ROW_MEDIA ROW_MEDIA_CAP ROW_SIM ROW_STOP ROW_STOP_AFTER
  SIM_BIN=""
}

# SIM fixture: xcrun/idb shims plus a synthetic iPhone-size (1179x2556) PNG
# with 10 px block grain (amp 220): detailed enough that the 1280/900/640/480
# rungs measure about 409/204/57/20 KB with real sips, harder than the review's
# 447/232/60/16 KB screen. The daemon's own sips calls encode it.
make_sim_fixture() {
  local bin="$RUN_DIR/simbin"
  : > "$bin/capture-timing.log" 2>/dev/null
  [ -x "$bin/xcrun" ] && [ -x "$bin/sips" ] && [ -x "$RUN_DIR/home/.local/bin/idb" ] && return 0
  mkdir -p "$bin" "$RUN_DIR/home/.local/bin"
  cp "$HERE/sim-shims/xcrun" "$bin/xcrun" && cp "$HERE/sim-shims/sips" "$bin/sips" && cp "$HERE/sim-shims/idb" "$RUN_DIR/home/.local/bin/idb" || return 1
  chmod 755 "$bin/xcrun" "$bin/sips" "$RUN_DIR/home/.local/bin/idb"
  : > "$bin/capture-timing.log"
  node "$HERE/fixture.mjs" "$bin/sim-source.png" 1179 2556 220 720 10 || return 1
  /usr/bin/sips -s format jpeg "$bin/sim-source.png" --out "$RUN_DIR/sim-default.jpg" >/dev/null || return 1
  echo "  sim fixture: $(stat -f %z "$bin/sim-source.png") B png source, pre-change default jpeg $(stat -f %z "$RUN_DIR/sim-default.jpg") B"
  rm -f "$RUN_DIR/sim-default.jpg"
}

run_sim() {
  for rate in ${WSLH_SIM_RATES:-8192 16384 65536 262144}; do
    ROW_PTY=none ROW_SIM=1 run_row "SIM_${rate}_${WSLH_GRACE:-real}" SIM "$rate"
  done
}

run_ptysim() {
  for rate in ${WSLH_SIM_RATES:-8192 16384 65536 262144}; do
    ROW_PTY=flood ROW_SIM=1 run_row "PTYSIM_${rate}_${WSLH_GRACE:-real}" PTYSIM "$rate"
  done
}

# R11 informational rows (#720 work-conserving SIM admission). They have no judge
# gate: r11-analyze.mjs measures server-side PTY arrival times and SIM frames on the
# wire and prints one line plus evidence.json. Same stack setup as run_row.
#   ROW_PTY_START_MS=<ms>  delay the PTY producer's input after the load starts
run_row_r11() { # $1 tag, $2 analyzer mode (burst|trickle), $3 rate B/s
  local tag=$1 mode=$2 rate=$3
  local flag=${ROW_FLAG:-on} window=${ROW_WINDOW:-131072} dur=${ROW_DUR:-$CREDIT_DURATION_SEC}
  local dir="$RUN_DIR/$tag" smode=ratelimit ack=0 credit=0
  [ "$flag" = on ] && { ack=1; credit=$window; }
  echo "== $tag: ${dur}s analyzer=$mode rate=${rate}B/s window=$credit grace=${WSLH_GRACE:-real} pty=${ROW_PTY:-flood} pty_start=${ROW_PTY_START_MS:-0}ms tick=0"
  check_limits "$RUN_DIR" || { record "$tag FAIL aborted: $TRIP"; return; }
  export WSLH_READ_BPS=$rate WSLH_READ_BPS_STEP="" WSLH_PTY="${ROW_PTY:-flood}" WSLH_MEDIA_COUNT=0 WSLH_SIM=1 WSLH_STOP="" WSLH_STOP_AFTER_MS=5000
  export WSLH_PTY_START_MS="${ROW_PTY_START_MS:-0}" WSLH_LOG_PTY=1
  SIM_BIN=""; make_sim_fixture || { record "$tag FAIL harness: sim fixture"; return; }; SIM_BIN="$RUN_DIR/simbin"
  if start_stack "$dir" "$smode" 0 1 "$ack" "$credit"; then
    start_netstat "$dir"; local t0; t0=$(now_ms)
    guarded_sleep "$dur" "$dir"; local ok=$?
    write_marks "{\"serverPort\":$SERVER_PORT,\"runMs\":$(( $(now_ms) - t0 )),\"readBps\":$rate,\"flag\":\"$flag\",\"windowBytes\":$credit,\"grace\":\"${WSLH_GRACE:-real}\",\"sim\":1,\"pty\":\"${ROW_PTY:-flood}\",\"ptyStartMs\":${ROW_PTY_START_MS:-0}}" "$dir"
    kill_stack
    for id in $(grep '"ev":"sim_spawn_sent"' "$dir/server.log" 2>/dev/null | grep -o '"agentId":"[0-9a-f-]*"' | cut -d'"' -f4); do rm -f "/tmp/sim_frame_$id.png" "/tmp/sim_frame_$id.jpg"; done
    [ -f "$RUN_DIR/simbin/capture-timing.log" ] && mv "$RUN_DIR/simbin/capture-timing.log" "$dir/capture-timing.log"
    if [ $ok -ne 0 ]; then record "$tag FAIL aborted: $TRIP"
    else record "$tag $(node "$HERE/r11-analyze.mjs" "$mode" "$dir")"; fi
  else kill_stack; record "$tag FAIL harness: daemon never connected"; fi
  unset WSLH_PTY_START_MS WSLH_LOG_PTY WSLH_READ_BPS_STEP WSLH_PTY WSLH_MEDIA_COUNT WSLH_SIM WSLH_STOP WSLH_STOP_AFTER_MS ROW_FLAG ROW_WINDOW ROW_DUR ROW_PTY ROW_PTY_START_MS
  SIM_BIN=""
}

# SIM only for 40 s, then a PTY flood (rates from WSLH_SIM_RATES, default 8192 16384).
run_sim_then_ptyburst() {
  for rate in ${WSLH_SIM_RATES:-8192 16384}; do
    ROW_PTY=flood ROW_PTY_START_MS=40000 run_row_r11 "SIM_THEN_PTYBURST_${rate}_${WSLH_GRACE:-real}" burst "$rate"
  done
}

# Small PTY bursts (about 800 B each second) with SIM on, 16 KiB/s.
run_ptytrickle_sim() {
  for rate in ${WSLH_SIM_RATES:-16384}; do
    ROW_PTY=trickle1 run_row_r11 "PTYTRICKLE_SIM_${rate}_${WSLH_GRACE:-real}" trickle "$rate"
  done
}

# Detection: stopread and swallow x {PTY, SIM, both} at 16 and 256 KiB/s. The
# reader stops 30 s after the load starts so the estimator has settled.
run_detect() {
  for stop in ${WSLH_DETECT_STOPS:-stopread swallow}; do
    for prod in ${WSLH_DETECT_PRODUCERS:-pty sim both}; do
      for rate in ${WSLH_DETECT_RATES:-16384 262144}; do
        local pty=flood sim=0
        [ "$prod" = sim ] && { pty=none; sim=1; }
        [ "$prod" = both ] && sim=1
        ROW_PTY=$pty ROW_SIM=$sim ROW_STOP=$stop ROW_STOP_AFTER=30000 ROW_DUR=75 run_row "DETECT_${stop}_${prod}_${rate}" CREDIT_STOP "$rate"
      done
    done
  done
}

# MEDIA405 fixture: a synthetic PNG in the throwaway HOME whose first default
# ladder rung (sips -Z 1600, quality 78) is about 405 KB of base64. The rung
# size is measured here with the same sips call the daemon makes.
MEDIA_RUNG1_B64=0
make_media_fixture() {
  local dir="$RUN_DIR/home/media"
  export WSLH_MEDIA_CWD="$dir" WSLH_MEDIA_PATH=media405.png
  [ -f "$dir/media405.png" ] && return 0
  mkdir -p "$dir"
  node "$HERE/fixture.mjs" "$dir/media405.png" 1600 1600 5.2 405 || return 1
  /usr/bin/sips -Z 1600 -s format jpeg -s formatOptions 78 "$dir/media405.png" --out "$RUN_DIR/media-rung1.jpg" >/dev/null || return 1
  local jpeg; jpeg=$(stat -f %z "$RUN_DIR/media-rung1.jpg"); rm -f "$RUN_DIR/media-rung1.jpg"
  MEDIA_RUNG1_B64=$(( (jpeg + 2) / 3 * 4 ))
  echo "  media fixture: $(stat -f %z "$dir/media405.png") B png, default ladder rung 1 = $jpeg B jpeg / $MEDIA_RUNG1_B64 B base64"
}

# MEDIA405 @ 16 and 64 KiB/s: 10 requests 16.5 s apart (10 phase offsets of
# the 15 s keepalive cycle) over a trickle PTY. Cap per Opus section 4.
run_media() {
  for rate in ${WSLH_MEDIA_RATES:-16384 65536}; do
    local cap=$([ "$rate" -le 16384 ] && echo 65536 || echo 131072)
    ROW_PTY=trickle ROW_MEDIA=10 ROW_MEDIA_CAP=$cap ROW_DUR=${WSLH_MEDIA_DURATION_SEC:-200} run_row "MEDIA405_${rate}_${WSLH_GRACE:-real}" MEDIA "$rate"
  done
}

# Rate collapse 256 KiB/s -> WSLH_COLLAPSE_TO at 60 s (Opus section 4). A 4001
# fails only the ->32 KiB/s row; deeper collapses document it (D4).
run_collapse() {
  for to in ${WSLH_COLLAPSE_TO:-32768 16384 8192}; do
    ROW_SIM=1 ROW_STEP="60000:$to" ROW_GATE4001=$([ "$to" -ge 32768 ] && echo 1 || echo 0) run_row "COLLAPSE_262144_${to}_${WSLH_GRACE:-real}" COLLAPSE 262144
  done
}

# Opus section 4 PTY flood gate: flag ON only, every supported rate, in the
# grace mode WSLH_GRACE selects (run once real, once strict).
run_pty_gate() {
  for rate in ${WSLH_CREDIT_RATES:-8192 16384 32768 65536 131072 262144}; do
    run_credit_one "$rate" on 131072 "_${WSLH_GRACE:-real}"
  done
}

# Unthrottled ON vs OFF, interleaved x5 per daemon (ruling R7 R-A). Each ON
# row reports its ratio to the OFF row that ran just before it; the gate is the
# set. WSLH_UNTHROTTLED_ITER picks pairs (one per run keeps a single pair's
# logs on disk at a time). With WSLH_UNTHROTTLED_LEDGER=<file> and
# WSLH_DAEMON_LABEL=new|today every pair appends one JSON line there; judge the
# set with: node judge.mjs UNTHROTTLED_SET fixed <file>
run_unthrottled() {
  for i in ${WSLH_UNTHROTTLED_ITER:-1 2 3 4 5}; do
    run_credit_one 0 off 131072 "_$i"
    run_credit_one 0 on 131072 "_$i"
    [ -n "${WSLH_UNTHROTTLED_LEDGER:-}" ] && append_unthrottled_pair "$i"
  done
}

append_unthrottled_pair() { # $1 pair index
  local off="$RUN_DIR/CREDIT_0_off_$1/evidence.json" on="$RUN_DIR/CREDIT_0_on_$1/evidence.json"
  case "${WSLH_DAEMON_LABEL:-}" in new|today) ;; *) record "UNTHROTTLED_PAIR_$1 FAIL harness: WSLH_DAEMON_LABEL must be new or today"; return ;; esac
  if [ ! -f "$off" ] || [ ! -f "$on" ]; then record "UNTHROTTLED_PAIR_$1 FAIL harness: missing pair evidence"; return; fi
  node -e '
    const fs = require("fs"); const [off, on, daemon, pair, ledger] = process.argv.slice(1)
    const o = JSON.parse(fs.readFileSync(off, "utf8")), n = JSON.parse(fs.readFileSync(on, "utf8"))
    fs.appendFileSync(ledger, JSON.stringify({ daemon, pair: Number(pair), offBps: Math.round(o.credit.goodputBps), onBps: Math.round(n.credit.goodputBps), onPass: n.pass === true, offPass: o.pass === true, at: new Date().toISOString() }) + "\n")
  ' "$off" "$on" "$WSLH_DAEMON_LABEL" "$1" "$WSLH_UNTHROTTLED_LEDGER"
}

# A short affirmative smoke: one credit-enabled throttled row, without the
# intentionally-unfixed OFF comparison rows from the full characterization.
run_credit_on() {
  run_credit_one "${WSLH_CREDIT_RATE:-65536}" on
}

trap 'kill_stack; echo "interrupted"; exit 130' INT TERM

if [ -n "$(leftovers)" ]; then echo "REFUSED: leftover harness processes:"; leftovers; exit 2; fi
if lsof -nP -iTCP:$SERVER_PORT -iTCP:$HEALTH_PORT -sTCP:LISTEN >/dev/null 2>&1; then echo "REFUSED: port $SERVER_PORT or $HEALTH_PORT busy"; exit 2; fi

guard_snapshot > "$RUN_DIR/guard.before"
echo "guard before:"; sed 's/^/  /' "$RUN_DIR/guard.before"

case "$SCEN" in
  H1) run_h1 ;; H1X) run_h1x ;; H2) run_h2 ;; H3) run_h3 ;; H4) run_h4 ;;
  credit) run_credit ;;
  credit-on) run_credit_on ;;
  pty-gate) run_pty_gate ;;
  unthrottled) run_unthrottled ;;
  collapse) run_collapse ;;
  media) run_media ;;
  sim) run_sim ;;
  ptysim) run_ptysim ;;
  sim_then_ptyburst) run_sim_then_ptyburst ;;
  ptytrickle_sim) run_ptytrickle_sim ;;
  detect) run_detect ;;
  all) run_h1b; [ -z "$TRIP" ] && run_h2; [ -z "$TRIP" ] && run_h3; [ -z "$TRIP" ] && run_h4 ;;
  *) echo "unknown scenario $SCEN"; exit 2 ;;
esac
kill_stack

guard_snapshot > "$RUN_DIR/guard.after"
echo "guard after:"; sed 's/^/  /' "$RUN_DIR/guard.after"
LEFT="$(leftovers)"

echo "---- results ($EXPECT) ----"
for r in "${RESULTS[@]}"; do echo "$r"; done
if [ -n "$TRIP" ]; then echo "LIMIT TRIPPED: $TRIP"; FAILED=1; fi
if diff -q "$RUN_DIR/guard.before" "$RUN_DIR/guard.after" >/dev/null; then echo "GUARD PASS prod/dev daemons and 3101 version unchanged"
else echo "GUARD FAIL"; diff "$RUN_DIR/guard.before" "$RUN_DIR/guard.after"; FAILED=1; fi
if [ -n "$LEFT" ]; then echo "CLEANUP FAIL leftover processes:"; echo "$LEFT"; FAILED=1; else echo "CLEANUP PASS no leftover processes"; fi
echo "free disk: $(( $(free_kb) / 1024 )) MB · logs: $RUN_DIR"
exit $FAILED

#!/usr/bin/env bash
# Newt test runner: unit tests (no Gecko) + integration tests (real runtime).
# Usage: bash tests/run-all.sh [unit|integration|all]
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:-all}"
export NAV_PORT="${NAV_PORT:-18766}"
export MOZ_ENABLE_WAYLAND=0
export GDK_BACKEND=x11
export XTEST_CLICK="${XTEST_CLICK:-$ROOT/tests/.build/xtest-click}"
export XTEST_DRAG="${XTEST_DRAG:-$ROOT/tests/.build/xtest-drag}"

TEST_HOME="$(mktemp -d /tmp/newt-tests-home.XXXXXX)"
export HOME="$TEST_HOME"
export CLIP_FILE="$TEST_HOME/clip.txt"
export ZENITY_ARGS_FILE="$TEST_HOME/zenity-args.txt"

FAILURES=0
SKIPS=0
SERVER_PID=""
STARTED_SERVER=0
LAUNCHER_PID=""

pass() { echo "[run-all] PASS $1"; }
fail() { echo "[run-all] FAIL $1 :: $2"; FAILURES=$((FAILURES + 1)); }
skip() { echo "[run-all] SKIP $1 :: $2"; SKIPS=$((SKIPS + 1)); }

cleanup() {

  pkill -f "$TEST_HOME" 2>/dev/null
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null
  fi
  rm -rf "$TEST_HOME"
}
trap cleanup EXIT

orphans() {
  pgrep -f "$TEST_HOME" 2>/dev/null | head -5
}

check_no_orphans() {
  local name="$1" left
  sleep 1
  left="$(orphans)"
  if [ -n "$left" ]; then
    fail "$name orphans" "processes remain: $left"
    pkill -f "$TEST_HOME" 2>/dev/null
  fi
}

ensure_server() {
  if curl -s -o /dev/null "http://127.0.0.1:$NAV_PORT/normal.html" 2>/dev/null; then
    echo "[run-all] reusing server already listening on :$NAV_PORT"
    return 0
  fi
  python3 "$ROOT/tests/fixtures/server.py" > "$TEST_HOME/server.log" 2>&1 &
  SERVER_PID=$!
  STARTED_SERVER=1
  for _ in $(seq 1 20); do
    if curl -s -o /dev/null "http://127.0.0.1:$NAV_PORT/normal.html" 2>/dev/null; then
      echo "[run-all] test server up on :$NAV_PORT (pid $SERVER_PID)"
      return 0
    fi
    sleep 0.5
  done
  fail "server fixture" "did not start; see $TEST_HOME/server.log"
  return 1
}

build_xtest() {
  mkdir -p "$ROOT/tests/.build"
  if command -v gcc >/dev/null 2>&1 &&
     gcc -O2 -o "$XTEST_CLICK" "$ROOT/tests/helpers/xtest-click.c" -lX11 -lXtst 2>/dev/null &&
     gcc -O2 -o "$XTEST_DRAG" "$ROOT/tests/helpers/xtest-drag.c" -lX11 -lXtst 2>/dev/null; then
    chmod +x "$XTEST_CLICK" "$XTEST_DRAG"
    return 0
  fi
  return 1
}

run_probe() {
  local name="$1" dir="$2" timeout_s="$3" marker="$4"
  local log="$TEST_HOME/$name.log"
  echo "[run-all] RUN $name (timeout ${timeout_s}s)"
  ( cd "$ROOT/tests/integration/$dir" && timeout "$timeout_s" "$ROOT/build/newt" . ) >"$log" 2>&1
  local ec=$?
  if [ $ec -ne 0 ]; then
    fail "$name" "exit=$ec log tail: $(tail -3 "$log" | tr '\n' ' ')"
    check_no_orphans "$name"
    return
  fi
  if ! grep -q "$marker" "$log"; then
    fail "$name" "missing marker '$marker'; log tail: $(tail -3 "$log" | tr '\n' ' ')"
    check_no_orphans "$name"
    return
  fi
  if grep -qE '\] (FAIL|FATAL)' "$log"; then
    fail "$name" "failure lines: $(grep -E '\] (FAIL|FATAL)' "$log" | head -3 | tr '\n' ' ')"
    check_no_orphans "$name"
    return
  fi
  pass "$name"
  check_no_orphans "$name"
}

run_packaging() {
  local log="$TEST_HOME/packaging.log"
  echo "[run-all] RUN packaging"
  timeout 600 node "$ROOT/tests/packaging/run.js" >"$log" 2>&1
  local ec=$?
  if [ $ec -eq 0 ] && grep -q '\[PKG\] SUMMARY 15/15 PASS' "$log"; then
    pass "packaging"
  else
    fail "packaging" "exit=$ec tail: $(tail -4 "$log" | tr '\n' ' ')"
  fi
}

run_unit() {
  echo "[run-all] RUN unit utf8-ipc"
  local log="$TEST_HOME/unit.log"
  timeout 60 node "$ROOT/tests/unit/utf8-ipc.test.js" >"$log" 2>&1
  local ec=$?
  if [ $ec -eq 0 ] && grep -q 'SUMMARY 9/9 PASS' "$log"; then
    pass "unit utf8-ipc"
  else
    fail "unit utf8-ipc" "exit=$ec tail: $(tail -3 "$log" | tr '\n' ' ')"
  fi
}

run_lifecycle() {
  local dir="$ROOT/tests/integration/lifecycle"
  local log ec

  log="$TEST_HOME/lifecycle-before.log"
  ( cd "$dir" && timeout 30 env QUIT_MODE=before-window "$ROOT/build/newt" . ) >"$log" 2>&1
  ec=$?
  if [ $ec -eq 0 ] && grep -q 'Quit requested before window creation' "$log" &&
     [ "$(grep -c 'before-quit #' "$log")" = "1" ]; then
    pass "lifecycle quit-before-window"
  else
    fail "lifecycle quit-before-window" "exit=$ec tail: $(tail -3 "$log" | tr '\n' ' ')"
  fi
  check_no_orphans "lifecycle quit-before-window"

  log="$TEST_HOME/lifecycle-after.log"
  ( cd "$dir" && timeout 30 env QUIT_MODE=after-window "$ROOT/build/newt" . ) >"$log" 2>&1
  ec=$?
  if [ $ec -eq 0 ] && grep -q 'Shutdown requested; closing Gecko and Node' "$log" &&
     [ "$(grep -c 'before-quit #' "$log")" = "1" ]; then
    pass "lifecycle quit-after-window"
  else
    fail "lifecycle quit-after-window" "exit=$ec tail: $(tail -3 "$log" | tr '\n' ' ')"
  fi
  check_no_orphans "lifecycle quit-after-window"


  log="$TEST_HOME/lifecycle-signal.log"
  ( cd "$dir" && exec env QUIT_MODE=close-button "$ROOT/build/newt" . ) >"$log" 2>&1 &
  LAUNCHER_PID=$!
  local waited=0
  while [ $waited -lt 20 ]; do
    grep -q 'waiting for UI close' "$log" 2>/dev/null && break
    sleep 1; waited=$((waited + 1))
  done
  kill -TERM "$LAUNCHER_PID" 2>/dev/null
  wait "$LAUNCHER_PID" 2>/dev/null
  ec=$?
  if [ $ec -eq 0 ] && grep -q 'Shutdown requested; closing Gecko and Node' "$log"; then
    pass "lifecycle SIGTERM launcher"
  else
    fail "lifecycle SIGTERM launcher" "exit=$ec tail: $(tail -3 "$log" | tr '\n' ' ')"
  fi
  check_no_orphans "lifecycle SIGTERM launcher"
  LAUNCHER_PID=""
}

run_sessions() {
  local dir="$ROOT/tests/integration/sessions"
  local log ec
  log="$TEST_HOME/sessions-write.log"
  ( cd "$dir" && timeout 180 env SESSION_MODE=write "$ROOT/build/newt" . ) >"$log" 2>&1
  ec=$?
  if [ $ec -eq 0 ] && grep -q '\[SESS\] SUMMARY' "$log" && ! grep -qE '\] (FAIL|FATAL)' "$log"; then
    pass "sessions write+isolation"
  else
    fail "sessions write+isolation" "exit=$ec $(grep -a '\[SESS\]' "$log" | tail -3 | tr '\n' ' ')"
  fi
  check_no_orphans "sessions write"
  log="$TEST_HOME/sessions-read.log"
  ( cd "$dir" && timeout 180 env SESSION_MODE=read "$ROOT/build/newt" . ) >"$log" 2>&1
  ec=$?
  if [ $ec -eq 0 ] && grep -q '\[SESS\] SUMMARY' "$log" && ! grep -qE '\] (FAIL|FATAL)' "$log"; then
    pass "sessions persistence-after-restart"
  else
    fail "sessions persistence-after-restart" "exit=$ec $(grep -a '\[SESS\]' "$log" | tail -3 | tr '\n' ' ')"
  fi
  check_no_orphans "sessions read"
}

run_permissions() {
  local dir="$ROOT/tests/integration/permissions"
  local log ec profile_dir
  profile_dir="$HOME/.config/newt/profiles/newt-test-permissions"
  mkdir -p "$profile_dir"
  cat > "$profile_dir/prefs.js" <<EOF
user_pref("geo.provider.use_geoclue", false);
user_pref("geo.provider.network.url", "http://127.0.0.1:$NAV_PORT/geo");
user_pref("geo.provider.network.timeToWaitBeforeSending", 100);
user_pref("geo.provider.network.timeout", 5000);
EOF
  log="$TEST_HOME/permissions-write.log"
  ( cd "$dir" && timeout 180 env PERM_MODE=write "$ROOT/build/newt" . ) >"$log" 2>&1
  ec=$?
  if [ $ec -eq 0 ] && grep -q '\[PERM\] SUMMARY' "$log" && ! grep -qE '\] (FAIL|FATAL)' "$log"; then
    pass "permissions write+isolation"
  else
    fail "permissions write+isolation" "exit=$ec $(grep -a '\[PERM\]' "$log" | tail -3 | tr '\n' ' ')"
  fi
  check_no_orphans "permissions write"
  log="$TEST_HOME/permissions-verify.log"
  ( cd "$dir" && timeout 180 env PERM_MODE=verify "$ROOT/build/newt" . ) >"$log" 2>&1
  ec=$?
  if [ $ec -eq 0 ] && grep -q '\[PERM\] SUMMARY' "$log" && ! grep -qE '\] (FAIL|FATAL)' "$log"; then
    pass "permissions persistence-after-restart"
  else
    fail "permissions persistence-after-restart" "exit=$ec $(grep -a '\[PERM\]' "$log" | tail -3 | tr '\n' ' ')"
  fi
  check_no_orphans "permissions verify"
  log="$TEST_HOME/permissions-live.log"
  ( cd "$dir" && timeout 240 env PERM_MODE=live "$ROOT/build/newt" . ) >"$log" 2>&1
  ec=$?
  if [ $ec -eq 0 ] && grep -q '\[PERM\] SUMMARY' "$log" && ! grep -qE '\] (FAIL|FATAL)' "$log"; then
    pass "permissions live+media"
  else
    fail "permissions live+media" "exit=$ec $(grep -a '\[PERM\]' "$log" | tail -3 | tr '\n' ' ')"
  fi
  check_no_orphans "permissions live"
}

run_clipboard_dialog() {
  local log="$TEST_HOME/clipboard-dialog.log"
  echo "[run-all] RUN clipboard-dialog"
  ( cd "$ROOT/tests/integration/clipboard-dialog" &&
    timeout 60 env -u WAYLAND_DISPLAY PATH="$ROOT/tests/fixtures/fakebin:$PATH" \
      "$ROOT/build/newt" . ) >"$log" 2>&1
  local ec=$?
  if [ $ec -eq 0 ] && grep -q 'write=true' "$log" && grep -q 'roundtrip=true' "$log" &&
     grep -q -- '--title=Abrir' "$log" 2>/dev/null; then

    if grep -q 'zenityArgsOpen=' "$log" && grep -q -- '--multiple' "$log"; then
      pass "clipboard-dialog"
    else
      fail "clipboard-dialog" "dialog argv incomplete: $(grep -a '\[E2\]' "$log" | tail -3 | tr '\n' ' ')"
    fi
  elif [ $ec -eq 0 ] && grep -q '\[E2\] DONE' "$log"; then
    fail "clipboard-dialog" "unexpected output: $(grep -a '\[E2\]' "$log" | tail -3 | tr '\n' ' ')"
  else
    fail "clipboard-dialog" "exit=$ec tail: $(tail -3 "$log" | tr '\n' ' ')"
  fi
  check_no_orphans "clipboard-dialog"
}

main() {
  if [ ! -x "$ROOT/build/newt" ]; then
    echo "[run-all] build/newt missing. Build first: cmake -B build && cmake --build build"
    exit 2
  fi
  if [ "$MODE" != "unit" ] && [ -z "${DISPLAY:-}" ]; then
    echo "[run-all] DISPLAY is not set; integration tests need an X/Wayland display (try xvfb-run)."
    exit 2
  fi

  if [ "$MODE" = "unit" ] || [ "$MODE" = "all" ]; then
    run_unit
  fi

  if [ "$MODE" = "unit" ]; then
    finish
    return
  fi


  local have_xtest=0
  if build_xtest; then have_xtest=1; else skip "xtest-click build" "gcc/libXtst unavailable; click-driven scenarios will be skipped"; fi

  ensure_server || { finish; return; }

  run_probe "api" "api" 90 '\[API\] SUMMARY 11/11 PASS'
  run_probe "ipc" "ipc" 60 '\[IPC-PROBE\] DONE'

  if [ "$have_xtest" = "1" ]; then
    run_probe "nav-events" "nav-events" 240 '\[NAVEV\] SUMMARY 24/24 PASS'
    run_probe "menu-persist" "menu-persist" 240 '\[MENU\] SUMMARY'
    run_probe "window-events" "window-events" 240 '\[WEV\] SUMMARY'
  else
    skip "nav-events" "xtest-click unavailable"
    skip "menu-persist" "xtest-click unavailable"
    skip "window-events" "xtest-click/xtest-drag unavailable"
  fi
  run_probe "page-control" "page-control" 240 '\[PAGE\] SUMMARY'

  run_lifecycle
  run_sessions
  run_permissions
  run_probe "downloads" "downloads" 240 '\[DL\] SUMMARY'
  run_clipboard_dialog


  run_packaging
  finish
}

finish() {
  echo "[run-all] SUMMARY failures=$FAILURES skips=$SKIPS"
  if [ "$FAILURES" -gt 0 ]; then
    exit 1
  fi
  exit 0
}

main "$@"

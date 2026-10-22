#!/usr/bin/env bash
#
# Build a throwaway Firefox with the Vitamin poison files patched in and run it
# on a fresh profile. Nothing on the system is modified - everything lands in
# $WORK. This is for testing the poison code, NOT a substitute for a real
# LibreWolf build (no LibreWolf prefs, no branding).
#
#   ./dev-run.sh              build and launch for clicking around
#   ./dev-run.sh --verify-ua  headless: prove poison tabs send the real UA
#
set -euo pipefail

SRC_FF="${SRC_FF:-/usr/lib64/firefox}"
WORK="${WORK:-${TMPDIR:-/tmp}/vitamin-dev}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OMNI_SRC="$HERE/src/browser-omni"
VERIFY_UA=0
[ "${1:-}" = "--verify-ua" ] && VERIFY_UA=1

[ -d "$SRC_FF" ] || { echo "No Firefox at $SRC_FF (set SRC_FF=...)"; exit 1; }
[ -d "$OMNI_SRC" ] || { echo "No source tree at $OMNI_SRC"; exit 1; }

echo "==> Staging Firefox from $SRC_FF"
rm -rf "$WORK"; mkdir -p "$WORK"
cp -a "$SRC_FF" "$WORK/firefox"

echo "==> Unpacking omni.ja"
mkdir -p "$WORK/omni"
# omni.ja is an "optimized" jar (central directory relocated to the front), so
# unzip warns and exits non-zero while still extracting everything. Check the
# result rather than the exit code.
( cd "$WORK/omni" && unzip -qo "$WORK/firefox/browser/omni.ja" 2>/dev/null ) || true
[ -f "$WORK/omni/modules/BrowserGlue.sys.mjs" ] || { echo "omni.ja extraction failed"; exit 1; }
echo "   $(find "$WORK/omni" -type f | wc -l) files"

echo "==> Applying Vitamin"
"$HERE/apply.sh" "$WORK/omni"

if [ "$VERIFY_UA" = "1" ]; then
  echo "==> Pointing poison at the local echo server (test build only)"
  M="$WORK/omni/modules/VitaminPoison.sys.mjs"
  python3 - "$M" <<'PY'
import re, sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
s = re.sub(r"const NOISE_SITES = \[.*?\];",
           'const NOISE_SITES = ["http://127.0.0.1:8731/poison"];',
           s, flags=re.S)
# always take the noise-site branch so every tab hits the echo server
s = s.replace("if (Math.random() < 0.75) {", "if (false) {")
open(p, "w", encoding="utf-8").write(s)
PY
fi

echo "==> Repacking omni.ja"
rm -f "$WORK/firefox/browser/omni.ja"
( cd "$WORK/omni" && zip -qr9XD "$WORK/firefox/browser/omni.ja" . )

PROFILE="$WORK/profile"
mkdir -p "$PROFILE"
cat > "$PROFILE/user.js" <<EOF
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("toolkit.telemetry.enabled", false);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("privacy.resistFingerprinting", true);
user_pref("vitamin.poison.frequency", 8);
user_pref("vitamin.poison.lifetime", 20);
user_pref("vitamin.poison.maxTabs", 1);
EOF

if [ "$VERIFY_UA" = "0" ]; then
  echo
  echo "Launching. Click the pill icon in the toolbar to toggle poison;"
  echo "right-click it for settings. Profile: $PROFILE"
  echo
  exec "$WORK/firefox/firefox" --profile "$PROFILE" --no-remote
fi

# ---- automated UA verification -----------------------------------------
echo 'user_pref("vitamin.poison.autoStart", true);' >> "$PROFILE/user.js"

LOG="$WORK/ua.log"; : > "$LOG"
python3 - "$LOG" <<'PY' &
import sys, http.server
log = open(sys.argv[1], "a", buffering=1)
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        log.write(self.headers.get("User-Agent", "<none>") + "\n")
        body = b"<html><body>poison echo</body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", 8731), H).serve_forever()
PY
ECHO_PID=$!
trap 'kill $ECHO_PID 2>/dev/null || true' EXIT

echo "==> Running headless for 45s with poison auto-started"
"$WORK/firefox/firefox" --headless --profile "$PROFILE" --no-remote >"$WORK/ff.log" 2>&1 &
FF_PID=$!
for _ in $(seq 45); do sleep 1; [ -s "$LOG" ] && sleep 3 && break; done
kill $FF_PID 2>/dev/null || true; wait $FF_PID 2>/dev/null || true

echo
if [ ! -s "$LOG" ]; then
  echo "FAIL: no poison request reached the echo server."
  echo "      Check $WORK/ff.log - poison may not have started."
  exit 1
fi

echo "User-Agents seen by the server:"
sort -u "$LOG" | sed 's/^/  /'
if grep -qi "chrome\|edg/\|safari/605" "$LOG"; then
  echo
  echo "FAIL: a spoofed non-Firefox User-Agent was sent."
  exit 1
fi
if ! grep -q "Gecko/" "$LOG"; then
  echo
  echo "FAIL: expected a Gecko User-Agent."
  exit 1
fi
echo
echo "ok - poison tabs send the browser's real Gecko UA, no Chrome spoofing"

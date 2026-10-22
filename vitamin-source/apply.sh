#!/usr/bin/env bash
#
# Apply Vitamin to an unpacked browser omni.ja tree.
#
# Single source of truth for what Vitamin adds - dev-run.sh and build.sh both
# call this, so there is no file list to keep in sync in three places.
#
#   ./apply.sh /path/to/unpacked/browser-omni
#
set -euo pipefail

TARGET="${1:?usage: apply.sh <unpacked browser-omni dir>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/src/browser-omni"

[ -d "$SRC" ] || { echo "No source tree at $SRC" >&2; exit 1; }
[ -f "$TARGET/modules/BrowserGlue.sys.mjs" ] || {
  echo "Not an unpacked browser-omni tree: $TARGET" >&2; exit 1
}

# Whatever is in the source tree gets copied - no hardcoded list to drift.
( cd "$SRC" && find . -type f -print0 ) | while IFS= read -r -d '' f; do
  mkdir -p "$TARGET/$(dirname "$f")"
  cp "$SRC/$f" "$TARGET/$f"
done
echo "   $(find "$SRC" -type f | wc -l) Vitamin files copied"

python3 "$HERE/patch-base.py" "$TARGET"

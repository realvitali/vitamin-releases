#!/usr/bin/env python3
"""Patch the browser's own base files to load Vitamin.

Vitamin needs exactly one hook: an init call in BrowserGlue. Everything else it
adds is a new file. Editing the base file in place - rather than shipping a
vendored copy of it - means a browser upgrade doesn't silently revert to a
months-old BrowserGlue.

Idempotent: running it twice is a no-op.

Usage: patch-base.py <unpacked browser-omni dir>
"""
import sys
from pathlib import Path

LAZY_ANCHOR = "ChromeUtils.defineESModuleGetters(lazy, {\n"
LAZY_ADD = '  VitaminPoison: "resource:///modules/VitaminPoison.sys.mjs",\n'

# Poison needs the container service, so hook in right after it loads.
TASK_ANCHOR = """      {
        name: "ContextualIdentityService.load",
"""
TASK_ADD = """      {
        name: "VitaminPoison.init",
        task: () => {
          try {
            lazy.VitaminPoison.init();
          } catch (e) {
            console.error("VitaminPoison init failed:", e);
          }
        },
      },
"""


def main(target: Path) -> int:
    glue = target / "modules" / "BrowserGlue.sys.mjs"
    if not glue.is_file():
        print(f"error: {glue} not found", file=sys.stderr)
        return 1

    src = glue.read_text(encoding="utf-8")
    if "VitaminPoison" in src:
        print("   BrowserGlue already patched")
        return 0

    for name, anchor in (("lazy getter block", LAZY_ANCHOR), ("startup idle tasks", TASK_ANCHOR)):
        if anchor not in src:
            print(
                f"error: {name} not found in BrowserGlue - the browser base "
                f"changed shape and patch-base.py needs updating",
                file=sys.stderr,
            )
            return 1

    src = src.replace(LAZY_ANCHOR, LAZY_ANCHOR + LAZY_ADD, 1)
    src = src.replace(TASK_ANCHOR, TASK_ADD + TASK_ANCHOR, 1)
    glue.write_text(src, encoding="utf-8")
    print("   BrowserGlue patched")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__.strip().splitlines()[-1], file=sys.stderr)
        sys.exit(2)
    sys.exit(main(Path(sys.argv[1])))

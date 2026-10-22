# Vitamin Browser

**Supplement your search.** A privacy-focused browser based on LibreWolf with built-in data poisoning to fight tracker profiling.

## What it does

Vitamin Browser includes a "Data Poison" feature that runs fake browsing sessions in the background, generating realistic but false activity to pollute the profiles that data brokers and ad networks build about you.

## Features

- Built on LibreWolf (Firefox fork) with strict privacy defaults
- Data Poison mode: generates fake browsing sessions with human-like behavior
- Enhanced Tracking Protection in Strict mode out of the box
- No telemetry, no sponsored content, no pocket

## Install

Download the latest `.deb` from [Releases](https://github.com/realvitali/vitamin-releases/releases):

```bash
sudo dpkg -i vitamin-browser_*.deb
```

## Hacking on it

You don't need to build a browser to work on the poison code.

```bash
node vitamin-source/test-poison.mjs        # guards against regressions
node vitamin-source/test-poison-logic.mjs  # runs the real code, no browser
./vitamin-source/dev-run.sh                # patched browser on a throwaway profile
./vitamin-source/dev-run.sh --verify-ua    # headless: assert no UA spoofing
```

`dev-run.sh` copies your system Firefox into a temp directory, patches Vitamin
into it and runs it on a fresh profile. Nothing on your system is modified. It
is not a substitute for a LibreWolf build — no LibreWolf prefs, no branding —
but it exercises the poison code in a real browser.

## Building the .deb

Requires a LibreWolf installation in `~/vitamin-deb-build/librewolf/` (extract
one from an official LibreWolf `.tar.bz2` or `.deb`).

```bash
bash vitamin-source/build.sh deb
```

Output: `~/vitamin-deb-build/vitamin-browser_<version>_amd64.deb`

## Project structure

- `vitamin-source/src/browser-omni/` — the files Vitamin adds to the browser
- `vitamin-source/apply.sh` — copies those files in and hooks `VitaminPoison.init()`
  into the browser's own `BrowserGlue`; used by both `dev-run.sh` and `build.sh`
- `vitamin-source/build.sh` — packages a LibreWolf install into a rebranded `.deb`
- `vitamin-patches/` — upstream LibreWolf build system, for producing the
  LibreWolf that `build.sh` consumes. Not wired into `build.sh` today.

Vitamin edits exactly one base browser file (`BrowserGlue.sys.mjs`, to get an
init hook) and does it by anchored in-place patch rather than by shipping a
vendored copy — so a browser upgrade can't silently revert it.

## Fingerprinting

Vitamin does **not** spoof your fingerprint. Poison tabs deliberately present
the same fingerprint as your normal browsing: a tracker has to believe the fake
activity is yours, or it files it under a different phantom user and your real
profile stays clean. Fingerprint protection itself is LibreWolf's
`privacy.resistFingerprinting`, which is on by default.

## License

Vitamin Browser is free and open-source software licensed under GPL-3.0.
See [LICENSE](./LICENSE) for details.

/* Regression guard for the fingerprint/synthetic-event removal.
 *
 * Vitamin used to ship a fake-Chrome User-Agent layer and synthesised mouse
 * events. Both made poison tabs MORE identifiable, not less (see issues #18-#21,
 * #30, #32). If either comes back, this fails.
 *
 * Run: node vitamin-source/test-poison.mjs
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const ROOT = new URL("./src/browser-omni/", import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), "utf8");

const module_ = read("modules/VitaminPoison.sys.mjs");
const child = read("actors/VitaminPoisonChild.sys.mjs");
const both = module_ + child;

// Every file must still parse.
for (const f of [
  "modules/VitaminPoison.sys.mjs",
  "actors/VitaminPoisonChild.sys.mjs",
  "actors/VitaminPoisonParent.sys.mjs",
]) {
  execFileSync("node", ["--check", new URL(f, ROOT).pathname]);
}

// No fake fingerprints: a Gecko browser claiming to be Chrome is a unique
// combination no real user produces (#18, #20, #32).
for (const banned of [
  "FINGERPRINT_PROFILES",
  "getRandomFingerprint",
  "setupUserAgentSpoofing",
  "registerHttpObserver",
  "_browserFingerprints",
  "http-on-modify-request",
  "Chrome/1",
]) {
  assert.ok(!both.includes(banned), `fingerprint spoofing came back: ${banned}`);
}

// No stale browsingContextID map means no way to leak a spoofed UA into a
// normal tab after an ID is reused (#21).
assert.ok(!module_.includes("browsingContextID"), "BC-id UA mapping came back");

// No synthesised mouse events: they carry isTrusted === false, so anti-bot
// systems reject them and their presence is itself a bot signal (#20).
for (const banned of [
  "dispatchMouseEvent",
  "MouseEvent(",
  "simulateMouseMove",
  "mouseMove",
  "microTremor",
  "fittsMovementTime",
]) {
  assert.ok(!both.includes(banned), `synthetic mouse events came back: ${banned}`);
}

// Real scrolling and real link navigation are kept - those go through the
// browser rather than through fake events.
assert.ok(child.includes("scrollBy"), "scrolling was removed");
assert.ok(child.includes("targetLink.click()"), "link following was removed");

// resistFingerprinting is what actually protects the fingerprint (#30, #32).
// It ships from the LibreWolf install that build.sh packages, NOT from the
// reference copy in vitamin-patches/ - so what this guards is the part Vitamin
// controls: that Vitamin never overrides the UA or weakens RFP on top of it.
const build = readFileSync(new URL("./build.sh", import.meta.url), "utf8");
assert.ok(
  !/resistFingerprinting/.test(build),
  "build.sh must not rewrite the resistFingerprinting pref"
);
assert.ok(
  !/general\.useragent\.override/.test(both + build),
  "a UA override would defeat resistFingerprinting"
);

// The reference config in vitamin-patches/ documents the intended default.
// It is not what ships, so this is a consistency check, not a guarantee.
const cfg = readFileSync(
  new URL("../vitamin-patches/settings/librewolf.cfg", import.meta.url),
  "utf8"
);
assert.match(cfg, /defaultPref\("privacy\.resistFingerprinting", true\)/);

console.log("ok - fingerprint spoofing and synthetic mouse events stay gone");

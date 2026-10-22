/* Runs the real VitaminPoison module and content actor against stub browser
 * globals, so the logic can be exercised without building a browser.
 *
 * Run: node vitamin-source/test-poison-logic.mjs
 */
import assert from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SRC = new URL("./src/browser-omni/", import.meta.url);
const tmp = mkdtempSync(join(tmpdir(), "vitamin-"));

// ---- stub chrome globals -----------------------------------------------
const prefs = new Map();
globalThis.Services = {
  prefs: {
    getIntPref: (k, d) => (prefs.has(k) ? prefs.get(k) : d),
    getBoolPref: (k, d) => (prefs.has(k) ? prefs.get(k) : d),
    setIntPref: (k, v) => prefs.set(k, v),
    setBoolPref: (k, v) => prefs.set(k, v),
  },
  wm: { getMostRecentWindow: () => null, getEnumerator: () => ({ hasMoreElements: () => false }) },
  obs: { addObserver() {} },
  tm: { dispatchToMainThread: (f) => f() },
  scriptSecurityManager: { getSystemPrincipal: () => ({}) },
};
globalThis.ChromeUtils = {
  defineESModuleGetters: (o, defs) => { for (const k of Object.keys(defs)) o[k] = {}; },
  registerWindowActor() {},
  generateQI: () => () => {},
};
globalThis.Ci = { nsIWebProgressListener: { STATE_STOP: 1, STATE_IS_WINDOW: 2 }, nsIHttpChannel: {} };

// The module imports setPoisonActive over resource:///, which node cannot
// resolve. Rewrite that one import to a local stub and load the rest as-is.
const modSrc = readFileSync(new URL("modules/VitaminPoison.sys.mjs", SRC), "utf8")
  .replace(/import \{ setPoisonActive \}[^\n]*\n/, "const setPoisonActive = () => {};\n");
const modPath = join(tmp, "VitaminPoison.mjs");
writeFileSync(modPath, modSrc);
const { VitaminPoison } = await import(modPath);

// ---- module: URL + behaviour generation --------------------------------
const KNOWN_ACTIONS = new Set(["pause", "scroll", "clickSearchResult"]);

for (let i = 0; i < 200; i++) {
  const url = VitaminPoison.getRandomUrl();
  assert.ok(url.startsWith("https://"), `bad poison url: ${url}`);
  assert.doesNotThrow(() => new URL(url));
}

let sawScroll = false, sawClick = false;
for (let i = 0; i < 500; i++) {
  const isSearch = i % 2 === 0;
  const seq = VitaminPoison.generateBehaviorSequence(isSearch, true);
  assert.ok(Array.isArray(seq) && seq.length > 0, "empty behaviour sequence");
  for (const a of seq) {
    assert.ok(KNOWN_ACTIONS.has(a.type), `unknown action re-introduced: ${a.type}`);
    if (a.type === "pause") assert.ok(a.duration > 0, "non-positive pause");
    if (a.type === "scroll") { sawScroll = true; assert.ok(a.duration > 0, "non-positive scroll"); }
    if (a.type === "clickSearchResult") {
      sawClick = true;
      assert.ok(isSearch, "clicked a result on a non-search page");
    }
  }
}
assert.ok(sawScroll, "sequences never scroll");
assert.ok(sawClick, "sequences never follow a result");

// Google is off by default because it CAPTCHAs poison tabs immediately.
const engines = VitaminPoison.getActiveSearchEngines();
assert.ok(engines.length > 0, "no search engines");
assert.ok(!engines.some((e) => e.includes("google")), "Google is on by default");

// ---- content actor: sequence execution ---------------------------------
globalThis.JSWindowActorChild = class { sendAsyncMessage() {} };
const childSrc = readFileSync(new URL("actors/VitaminPoisonChild.sys.mjs", SRC), "utf8");
const childPath = join(tmp, "Child.mjs");
writeFileSync(childPath, childSrc);
const { VitaminPoisonChild } = await import(childPath);

// Fake clock: queue callbacks instead of waiting, then drain.
function makeWindow() {
  const queue = [];
  return {
    queue,
    innerWidth: 1280, innerHeight: 800,
    scrolls: [],
    setTimeout(fn) { queue.push(fn); return queue.length; },
    scrollBy(o) { this.scrolls.push(o.top); },
    location: { href: "https://www.bing.com/search?q=test" },
    drain() { let n = 0; while (queue.length && n++ < 200000) queue.shift()(); return n; },
  };
}
const makeDoc = (over = {}) => ({
  querySelector: () => null,
  querySelectorAll: () => [],
  body: { innerText: "" },
  ...over,
});

// A full sequence must run to completion and actually scroll the page.
{
  const actor = new VitaminPoisonChild();
  const win = makeWindow();
  actor.contentWindow = win;
  actor.document = makeDoc();

  const seq = [
    { type: "pause", duration: 10 },
    { type: "scroll", amount: 300, duration: 200 },
    { type: "pause", duration: 10 },
    { type: "scroll", amount: -100, duration: 200 },
  ];
  let done = false;
  actor.executeSequence(seq.concat([{ type: "pause", duration: 1 }]), 0);
  win.drain();
  const total = win.scrolls.reduce((a, b) => a + b, 0);
  assert.ok(win.scrolls.length > 0, "sequence never scrolled");
  assert.ok(Math.abs(total - 200) < 1, `scroll did not land on target: ${total}`);
  done = true;
  assert.ok(done);
}

// An unknown action must not stall the sequence (forward compatibility).
{
  const actor = new VitaminPoisonChild();
  const win = makeWindow();
  actor.contentWindow = win;
  actor.document = makeDoc();
  actor.executeSequence([{ type: "mouseMove", x: 1, y: 1 }, { type: "scroll", amount: 50, duration: 50 }], 0);
  win.drain();
  assert.ok(win.scrolls.length > 0, "an unknown action stalled the sequence");
}

// CAPTCHA: detected pages must close the tab, never claim to be solved.
{
  const actor = new VitaminPoisonChild();
  const win = makeWindow();
  actor.contentWindow = win;
  actor.document = makeDoc({ querySelector: (s) => (s.includes("recaptcha") ? {} : null) });
  assert.equal(actor.detectCaptcha(), true, "reCAPTCHA not detected");

  let notified = false;
  actor.sendAsyncMessage = (name) => { notified = name === "VitaminPoison:CaptchaDetected"; };
  actor.simulateBehavior({ sequence: [{ type: "scroll", amount: 100, duration: 50 }] });
  win.drain();
  assert.ok(notified, "CAPTCHA did not close the tab");
  assert.equal(win.scrolls.length, 0, "kept browsing a CAPTCHA wall");
}

// A clean page must not be mistaken for a CAPTCHA.
{
  const actor = new VitaminPoisonChild();
  actor.contentWindow = makeWindow();
  actor.document = makeDoc({ body: { innerText: "Best hiking trails near me - 10 results" } });
  assert.equal(actor.detectCaptcha(), false, "false positive CAPTCHA detection");
}

// ---- content actor: link safety ----------------------------------------
const actor = new VitaminPoisonChild();
for (const bad of [
  "https://example.com/setup.exe",
  "https://example.com/archive.zip",
  "https://shop.example.com/checkout",
  "https://example.com/cart/add",
  "https://example.com/login",
  "https://example.com/signup",
  "https://bit.ly/abc123",
  "https://example.com/keygen",
  "https://paypal.com/pay",
]) {
  assert.equal(actor.isUrlSafe(bad), false, `unsafe url allowed: ${bad}`);
}
for (const ok of [
  "https://en.wikipedia.org/wiki/Hiking",
  "https://www.bbc.com/news/science",
  "https://arstechnica.com/gadgets/",
]) {
  assert.equal(actor.isUrlSafe(ok), true, `safe url blocked: ${ok}`);
}

console.log("ok - poison logic runs clean (sequences, captcha, link safety)");

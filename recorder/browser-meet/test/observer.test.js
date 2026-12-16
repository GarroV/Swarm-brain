import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import vm from "node:vm";

const sandbox = { URL, URLSearchParams };
vm.runInNewContext(readFileSync(new URL("../page-observer.js", import.meta.url), "utf8"), sandbox);
const { classify, roomFromUrl } = sandbox.BumblebeeMeetObserver;
const NONCE = "63ed5503-44be-4d19-9cab-407f9b42bf00";

test("manifest fixes the public extension identity and limits permissions", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  assert.equal([...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join(""),
    "eaohhojdekbggkleamadijfdjngaojnh");
  assert.deepEqual(manifest.permissions, ["nativeMessaging"]);
  assert.deepEqual(manifest.host_permissions, ["https://meet.google.com/*"]);
  assert.equal(manifest.content_scripts[0].run_at, "document_start");
});

test("room identity is the exact Meet origin and canonical room path", () => {
  assert.equal(roomFromUrl("https://meet.google.com/abc-defg-hij?authuser=person%40example.test"), "abc-defg-hij");
  for (const url of ["https://meet.google.com.evil.test/abc-defg-hij", "http://meet.google.com/abc-defg-hij",
    "https://meet.google.com/abc-defg-hij/other", "https://meet.google.com/lookup/name", "invalid"]) {
    assert.equal(roomFromUrl(url), null);
  }
});

test("only the explicit initial UUID fragment grants a document its join nonce", () => {
  const { joinNonceFromHash } = sandbox.BumblebeeMeetObserver;
  assert.equal(joinNonceFromHash(`#bumblebee-join=${NONCE}`), NONCE);
  for (const hash of ["", "#", "#bumblebee-join=not-a-uuid", `#nonce=${NONCE}`,
    `#bumblebee-join=${NONCE}&bumblebee-join=${NONCE}`]) {
    assert.equal(joinNonceFromHash(hash), null);
  }
  assert.equal(roomFromUrl(`https://accounts.google.com/AccountChooser?continue=https://meet.google.com/abc-defg-hij#bumblebee-join=${NONCE}`), null);
});

test("structural in-call evidence is required; Leave/Present/mic/focus alone never admit", () => {
  assert.equal(classify({ hasParticipant: true }), "joined");
  assert.equal(classify({ hasSelf: true }), "joined");
  for (const snapshot of [{}, { hasLeave: true }, { hasPresent: true }, { micActive: true },
    { active: true, focused: true }, { text: "Leave call Present now" }]) {
    assert.equal(classify(snapshot), "unknown");
  }
});

test("precall and waiting override retained participant DOM, English and Russian", () => {
  for (const text of ["Ready to join?", "Ask to join", "Join now", "Choose an account",
    "Готовы присоединиться?", "Выберите аккаунт"]) {
    assert.equal(classify({ text, hasSelf: true }), "lobby", text);
  }
  for (const text of ["Asking to be let in", "You’ll join the call when someone lets you in",
    "Waiting for the host", "You're in the waiting room", "Ожидание допуска",
    "Вы находитесь в зале ожидания", "Запрос на присоединение отправлен"]) {
    assert.equal(classify({ text, hasSelf: true, hasParticipant: true, hasJoin: true }), "waiting", text);
  }
  assert.equal(classify({ hasJoin: true, hasParticipant: true }), "lobby");
});

test("ended/refused states beat both stale participant DOM and waiting text", () => {
  for (const text of ["You left the meeting", "This meeting has ended", "You weren't allowed to join",
    "Someone denied your request asking to be let in", "Вы покинули встречу",
    "Встреча завершена", "Вам отказано в доступе"]) {
    assert.equal(classify({ text, hasParticipant: true, hasSelf: true, hasJoin: true }), "left", text);
  }
});

test("document start comes from navigation timeOrigin, never script injection time", () => {
  let poll;
  function docWithOrigin(origin) {
    return { body: { innerText: "Ready to join?" }, querySelectorAll: () => [], documentElement: {},
      defaultView: { performance: { timeOrigin: origin },
        MutationObserver: class { observe() {} disconnect() {} },
        setInterval: (fn) => { poll = fn; return 1; }, clearInterval() {}, clearTimeout() {},
      } };
  }
  const reports = [];
  const location = { href: "https://meet.google.com/abc-defg-hij", hash: `#bumblebee-join=${NONCE}` };
  const options = { location,
    emit: (message) => reports.push(message), documentId: "6d749457-c987-47bb-9b74-faa84cbe716e" };
  const stop = sandbox.BumblebeeMeetObserver.observe({ ...options, doc: docWithOrigin(1234.75) });
  assert.equal(reports[0].documentStartedAt, 1234);
  assert.equal(reports[0].joinNonce, NONCE);
  assert.ok(reports[0].observedAt > reports[0].documentStartedAt);
  location.hash = "";
  poll();
  assert.equal(reports.at(-1).joinNonce, NONCE, "page removal does not erase the initial tag");
  location.hash = "#bumblebee-join=73ed5503-44be-4d19-9cab-407f9b42bf00";
  poll();
  assert.equal(reports.at(-1).joinNonce, NONCE, "later hash changes cannot replace the captured intent");
  stop();
  for (const origin of [undefined, null, NaN, Infinity, 0, -1]) {
    const before = reports.length;
    sandbox.BumblebeeMeetObserver.observe({ ...options, doc: docWithOrigin(origin) })();
    assert.equal(reports.length, before, "invalid/missing timeOrigin never emits an admission");
  }
  const before = reports.length;
  const untagged = { ...location, hash: "" };
  const stopUntagged = sandbox.BumblebeeMeetObserver.observe({ ...options, location: untagged,
    doc: docWithOrigin(1234) });
  untagged.hash = `#bumblebee-join=${NONCE}`;
  poll();
  stopUntagged();
  assert.equal(reports.length, before, "untagged documents never emit, even if the room matches");
});

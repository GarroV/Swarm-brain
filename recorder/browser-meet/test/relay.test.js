import test from "node:test";
import assert from "node:assert/strict";
import { NativeRelay, NATIVE_HOST } from "../relay.js";

const DOCUMENT = "6d749457-c987-47bb-9b74-faa84cbe716e";
const NONCE = "63ed5503-44be-4d19-9cab-407f9b42bf00";
function setup() {
  const posted = [], listeners = {}, clock = { now: 10000 };
  const port = {
    postMessage(message) { posted.push(message); }, disconnect() {},
    onMessage: { addListener(fn) { listeners.message = fn; } },
    onDisconnect: { addListener(fn) { listeners.disconnect = fn; } },
  };
  const relay = new NativeRelay({ now: () => clock.now, extensionId: "our-extension",
    connectNative(host) { assert.equal(host, NATIVE_HOST); return port; } });
  const sender = { id: "our-extension", frameId: 0, tab: { id: 12 },
    url: "https://meet.google.com/abc-defg-hij" };
  const report = { type: "meet-page-state", room: "abc-defg-hij", state: "joined",
    document: DOCUMENT, documentStartedAt: 9500, joinNonce: NONCE, observedAt: clock.now };
  relay.tick();
  const pending = () => listeners.message({ nonce: NONCE, room: report.room,
    createdAt: 9000, expiresAt: 30000 });
  return { relay, listeners, clock, posted, sender, report, pending };
}

test("no native pending intent, no admission; state relay contains only protocol fields", () => {
  const x = setup();
  assert.equal(x.relay.report(x.report, x.sender), false);
  x.pending();
  assert.equal(x.relay.report({ ...x.report, nonce: "page-nonce", text: "private text",
    participants: ["private name"], cookie: "private cookie" }, x.sender), true);
  assert.deepEqual(x.posted.at(-1), { type: "state", nonce: NONCE,
    room: "abc-defg-hij", state: "joined", document: DOCUMENT,
    documentStartedAt: 9500, observedAt: 10000 });
});

test("foreign origin, room, extension, frame, document and stale samples cannot relay", () => {
  const x = setup(); x.pending();
  for (const sender of [{ ...x.sender, id: "foreign" }, { ...x.sender, frameId: 1 },
    { ...x.sender, url: "https://meet.google.com.evil.test/abc-defg-hij" },
    { ...x.sender, url: "https://meet.google.com/xyz-qwer-stu" }, { ...x.sender, tab: {} }]) {
    assert.equal(x.relay.report(x.report, sender), false);
  }
  for (const patch of [{ room: "xyz-qwer-stu" }, { document: "not-a-document" },
    { observedAt: 1 }, { observedAt: 20000 }, { observedAt: NaN }, { state: "record" },
    { joinNonce: undefined }, { joinNonce: "not-a-uuid" },
    { joinNonce: "73ed5503-44be-4d19-9cab-407f9b42bf00" },
    { documentStartedAt: undefined }, { documentStartedAt: 9500.5 },
    { documentStartedAt: NaN }, { documentStartedAt: 10001 }]) {
    assert.equal(x.relay.report({ ...x.report, ...patch }, x.sender), false);
  }
  assert.equal(x.posted.filter((message) => message.type === "state").length, 0);
});

test("an old joined tab in the same room cannot satisfy a new manual Join intent", () => {
  const x = setup(); x.pending();
  assert.equal(x.relay.report({ ...x.report, documentStartedAt: 8999 }, x.sender), false);
  assert.equal(x.relay.report({ ...x.report, documentStartedAt: 9000 }, x.sender), true);
  const nextNonce = "73ed5503-44be-4d19-9cab-407f9b42bf00";
  x.listeners.message({ nonce: nextNonce, room: x.report.room,
    createdAt: 10000, expiresAt: 30000 });
  assert.equal(x.relay.report(x.report, x.sender), false);
  assert.equal(x.relay.report({ ...x.report, documentStartedAt: 10000 }, x.sender), false);
  assert.equal(x.relay.report({ ...x.report, joinNonce: nextNonce, documentStartedAt: 10000 }, x.sender), true);
});

test("a native pending response without navigation-time boundary cannot admit", () => {
  const x = setup();
  x.listeners.message({ nonce: "legacy", room: x.report.room, expiresAt: 30000 });
  assert.equal(x.relay.report(x.report, x.sender), false);
  x.listeners.message({ nonce: "not-a-uuid", room: x.report.room, createdAt: 9000, expiresAt: 30000 });
  assert.equal(x.relay.report({ ...x.report, joinNonce: "not-a-uuid" }, x.sender), false);
});

test("expiration, disconnect and native cancellation invalidate pending immediately", () => {
  const x = setup(); x.pending();
  x.listeners.message({ ok: true });
  assert.equal(x.relay.report(x.report, x.sender), true);
  x.listeners.message({ pending: false });
  assert.equal(x.relay.report(x.report, x.sender), false);
  x.pending(); x.listeners.disconnect();
  assert.equal(x.relay.report(x.report, x.sender), false);
  x.clock.now += 1000; x.relay.tick(); x.pending(); x.clock.now = 30000;
  assert.equal(x.relay.report({ ...x.report, observedAt: 30000 }, x.sender), false);
});

test("pending poll has one outstanding request and reconnects after unanswered timeout", () => {
  const x = setup(); x.relay.tick(); x.relay.tick();
  assert.equal(x.posted.length, 1);
  x.pending(); x.relay.tick();
  assert.equal(x.posted.length, 2);
  x.clock.now = 16000; x.relay.tick();
  assert.equal(x.relay.port, null);
  assert.equal(x.relay.pending, null);
});

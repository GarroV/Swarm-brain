export const NATIVE_HOST = "io.dodobrands.bumblebee.meet";
const ROOM = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const DOCUMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES = new Set(["lobby", "waiting", "joined", "left", "unknown"]);

function senderRoom(raw) {
  try {
    const url = new URL(raw);
    const room = url.pathname.replace(/^\//, "").replace(/\/$/, "");
    return url.protocol === "https:" && url.hostname === "meet.google.com" && ROOM.test(room) ? room : null;
  } catch { return null; }
}

/** Native IPC is injected so unit checks never launch a helper or a browser. */
export class NativeRelay {
  constructor({ connectNative, extensionId, now = Date.now }) {
    this.connectNative = connectNative; this.extensionId = extensionId; this.now = now;
    this.port = null; this.pending = null; this.retryAt = 0; this.pollSentAt = null;
  }

  tick() {
    const now = this.now();
    if (!this.port && now >= this.retryAt) {
      try {
        const port = this.connectNative(NATIVE_HOST);
        this.port = port;
        port.onMessage.addListener((message) => { if (this.port === port) this.receive(message); });
        port.onDisconnect.addListener(() => { if (this.port === port) this.drop(); });
      } catch { this.drop(); }
    }
    if (!this.port) return;
    if (this.pollSentAt !== null && now - this.pollSentAt > 5000) { this.drop(); return; }
    if (this.pollSentAt === null) {
      this.pollSentAt = now;
      this.post({ type: "pending" });
    }
  }

  drop() {
    const old = this.port;
    this.port = null; this.pending = null; this.pollSentAt = null; this.retryAt = this.now() + 1000;
    try { old?.disconnect(); } catch { /* Already disconnected. */ }
  }

  post(message) {
    if (!this.port) return false;
    try { this.port.postMessage(message); return true; }
    catch { this.drop(); return false; }
  }

  receive(message) {
    if (!message || typeof message !== "object") { this.pending = null; return; }
    if (typeof message.ok === "boolean") return;
    this.pollSentAt = null;
    if (message.pending === false) { this.pending = null; return; }
    const { nonce, room, createdAt, expiresAt } = message;
    this.pending = typeof nonce === "string" && DOCUMENT.test(nonce)
      && typeof room === "string" && ROOM.test(room)
      && Number.isSafeInteger(createdAt) && createdAt > 0
      && Number.isSafeInteger(expiresAt) && expiresAt > this.now() && expiresAt > createdAt
      ? { nonce, room, createdAt, expiresAt } : null;
  }

  report(message, sender) {
    const now = this.now(), pending = this.pending;
    if (!this.port || !pending || pending.expiresAt <= now) return false;
    if (!sender || sender.id !== this.extensionId || sender.frameId !== 0
      || !Number.isInteger(sender.tab?.id) || sender.tab.id < 0) return false;
    if (!message || message.type !== "meet-page-state" || message.room !== pending.room
      || message.joinNonce !== pending.nonce
      || senderRoom(sender.url) !== pending.room || !STATES.has(message.state)
      || typeof message.document !== "string" || !DOCUMENT.test(message.document)
      || !Number.isSafeInteger(message.observedAt)
      || !Number.isSafeInteger(message.documentStartedAt)
      || message.documentStartedAt < pending.createdAt
      || message.documentStartedAt > message.observedAt
      || message.observedAt > now + 1000 || now - message.observedAt > 5000) return false;
    return this.post({ type: "state", nonce: pending.nonce, room: pending.room,
      state: message.state, document: message.document, documentStartedAt: message.documentStartedAt,
      observedAt: message.observedAt });
  }
}

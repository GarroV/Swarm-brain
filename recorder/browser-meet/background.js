import { NativeRelay } from "./relay.js";

const relay = new NativeRelay({ extensionId: chrome.runtime.id,
  connectNative(host) {
    const port = chrome.runtime.connectNative(host);
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; });
    return port;
  },
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  reply({ ok: relay.report(message, sender) });
  return false;
});
// An open native port keeps the MV3 worker alive. Reconnects stay bounded to 1/s.
relay.tick();
setInterval(() => relay.tick(), 1000);

/* Shared by the isolated content-script world and the synthetic DOM checks.
 * Based on bot/src/meet-adapter/{admission,dom}.ts. Do not copy Playwright
 * :has-text selectors into querySelector; do not use Leave/Present as admission.
 */
(() => {
  const ROOM = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const normalize = (text) => text.replace(/[’ʼ]/g, "'").toLowerCase().replace(/\s+/gu, " ").trim();
  const has = (text, phrases) => phrases.some((phrase) => text.includes(phrase));
  const LEFT = [
    "you left the meeting", "you've left the meeting", "you left the call",
    "this meeting has ended", "meeting has ended", "you were removed", "removed from the meeting",
    "denied your request", "your request to join was denied", "weren't allowed to join",
    "you were denied", "wasn't admitted", "were not admitted", "not allowed to join",
    "no one responded to your request", "you can't join this video call",
    "check your meeting code", "meeting not found", "invalid video call name",
    "вы покинули встречу", "вы вышли из встречи", "встреча завершена", "встреча завершилась",
    "вам отказано", "вам не разрешили", "вас не допустили", "вас удалили", "вы удалены",
    "не удалось присоединиться", "нельзя присоединиться", "проверьте код встречи",
  ];
  const WAITING = [
    "asking to be let in", "asking to join", "you'll join the call when someone lets you",
    "waiting for the host", "please wait until a meeting host", "you're in the waiting room",
    "ожидание допуска", "ожидание ответа", "ожидание организатора", "ожидайте, пока",
    "ожидайте пока", "когда организатор разрешит", "вас допустят", "кто-нибудь разрешит",
    "вы находитесь в зале ожидания", "вы в зале ожидания", "запрос на присоединение отправлен",
  ];
  const LOBBY = [
    "ready to join?", "ask to join", "join now", "choose an account", "sign in to continue",
    "verify it's you", "use your google account", "готовы присоединиться", "готовы подключиться",
    "выберите аккаунт", "выберите учетную запись", "подтвердите, что это вы",
  ];
  const JOIN_LABEL = /^(ask to join|join now|join|присоединиться|присоединиться сейчас|попросить присоединиться|запросить доступ|подключиться|войти)$/u;

  function roomFromUrl(raw) {
    try {
      const url = new URL(raw);
      const room = url.pathname.replace(/^\//, "").replace(/\/$/, "");
      return url.protocol === "https:" && url.hostname === "meet.google.com" && ROOM.test(room) ? room : null;
    } catch { return null; }
  }

  function classify(snapshot) {
    const text = normalize(snapshot.text || "");
    // Negative states win even if Meet retains participant nodes after a transition.
    if (has(text, LEFT)) return "left";
    if (has(text, WAITING)) return "waiting";
    if (snapshot.hasJoin || has(text, LOBBY)) return "lobby";
    if (snapshot.hasParticipant || snapshot.hasSelf) return "joined";
    return "unknown";
  }

  function joinNonceFromHash(hash) {
    if (typeof hash !== "string" || !hash.startsWith("#")) return null;
    const values = new URLSearchParams(hash.slice(1)).getAll("bumblebee-join");
    return values.length === 1 && UUID.test(values[0]) ? values[0] : null;
  }

  function snapshot(doc) {
    const visible = (element) => {
      if (!element.isConnected) return false;
      const rect = element.getBoundingClientRect(), style = doc.defaultView.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none"
        && style.visibility !== "hidden" && style.opacity !== "0";
    };
    const any = (selector) => [...doc.querySelectorAll(selector)].some(visible);
    const hasJoin = [...doc.querySelectorAll('button, [role="button"]')].some((button) => {
      if (!visible(button)) return false;
      return JOIN_LABEL.test(normalize(button.getAttribute("aria-label") || button.textContent || ""));
    });
    return {
      // Text remains inside the isolated content script; it never leaves the page.
      text: (doc.body?.innerText || "").slice(0, 8000), hasJoin,
      hasParticipant: any("[data-participant-id]"), hasSelf: any("[data-self-name]"),
    };
  }

  function observe({ doc, location, emit, documentId = crypto.randomUUID(), pollMs = 2000 }) {
    const win = doc.defaultView;
    // Capture once at document_start, before Meet can discard the URL fragment.
    const joinNonce = joinNonceFromHash(location.hash);
    const origin = win.performance?.timeOrigin;
    // Navigation time, never content-script injection time. A reused pre-click tab
    // must remain distinguishable from a document opened by the manual Join intent.
    const documentStartedAt = Number.isFinite(origin) && origin > 0 ? Math.floor(origin) : null;
    let timer = null, stopped = false;
    const sample = () => {
      if (stopped || documentStartedAt === null || joinNonce === null) return;
      const room = roomFromUrl(location.href);
      if (room) emit({ type: "meet-page-state", room, state: classify(snapshot(doc)),
        document: documentId, documentStartedAt, joinNonce, observedAt: Date.now() });
    };
    const observer = new win.MutationObserver(() => {
      if (timer !== null) return;
      timer = win.setTimeout(() => { timer = null; sample(); }, 350);
    });
    observer.observe(doc, { childList: true, subtree: true, attributes: true,
      characterData: true, attributeFilter: ["class", "style", "hidden", "aria-label", "data-participant-id", "data-self-name"] });
    const poll = win.setInterval(sample, pollMs);
    sample();
    // Neither focus nor document.hidden participates in the verdict or polling.
    return () => { stopped = true; observer.disconnect(); win.clearInterval(poll);
      if (timer !== null) win.clearTimeout(timer); };
  }
  globalThis.BumblebeeMeetObserver = Object.freeze({ roomFromUrl, joinNonceFromHash, classify, snapshot, observe });
})();

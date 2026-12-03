/* No account data, participant names, audio or page text is sent to the worker. */
(() => {
  globalThis.BumblebeeMeetObserver.observe({ doc: document, location,
    emit(message) {
      try {
        chrome.runtime.sendMessage(message, () => { void chrome.runtime.lastError; });
      } catch { /* Extension reload/revocation: native pending intent expires without admission. */ }
    },
  });
  // Do not stop on pagehide: a back/forward-cache restoration reuses this document.
  // A destroyed document naturally releases its observer/timers; a restored one resumes polling.
})();

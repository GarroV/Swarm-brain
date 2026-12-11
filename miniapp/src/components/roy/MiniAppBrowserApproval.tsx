"use client";
import { useEffect, useState } from "react";
import { getDictionaryTranslator } from "@/lib/i18n";
import { miniappApproval } from "@/lib/miniappApproval";
import { telegramApp } from "@/lib/telegramMiniApp";

/** Browser verification is one-use and bound by the server to this Telegram session. */
export function MiniAppBrowserApproval({ language }: { language: string }) {
  const t = getDictionaryTranslator(language);
  const [request, setRequest] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (!request) return;
    let active = true, polling = false;
    const poll = async () => {
      if (polling || document.hidden) return;
      polling = true;
      try {
        const result = await miniappApproval("status", request);
        if (active && result.state === "approved") window.location.reload();
      } catch (e) {
        if (active && e instanceof Error && e.message === "expired") {
          setExpired(true); setRequest(null);
        }
        // Network failures are retried while the short-lived request is active.
      } finally { polling = false; }
    };
    const interval = window.setInterval(() => void poll(), 2000);
    document.addEventListener("visibilitychange", poll);
    const timeout = window.setTimeout(() => { setExpired(true); setRequest(null); }, 5 * 60_000);
    void poll();
    return () => { active = false; window.clearInterval(interval); window.clearTimeout(timeout); document.removeEventListener("visibilitychange", poll); };
  }, [request]);

  const open = async () => {
    if (busy) return;
    setBusy(true); setError(false); setExpired(false);
    try {
      const id = request ?? (await miniappApproval("start")).id;
      if (typeof id !== "string") throw new Error("failed");
      setRequest(id);
      const url = `${window.location.origin}/miniapp-approve?request=${encodeURIComponent(id)}`;
      const app = telegramApp();
      if (app?.openLink) app.openLink(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch { setError(true); }
    finally { setBusy(false); }
  };

  return <>
    <p className="text-sm leading-relaxed text-ink-soft">{t("miniapp.auth.browserIntro")}</p>
    <button type="button" onClick={() => void open()} disabled={busy}
      className="min-h-11 rounded-[10px] bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">
      {busy ? t("miniapp.auth.opening") : t("miniapp.auth.openBrowser")}
    </button>
    {request && <p role="status" className="text-sm text-ink-soft">{t("miniapp.auth.waiting")}</p>}
    {expired && <p role="status" className="text-sm text-ink-soft">{t("miniapp.auth.expired")}</p>}
    {error && <p role="alert" className="text-sm text-ink-soft">{t("miniapp.auth.failed")}</p>}
  </>;
}

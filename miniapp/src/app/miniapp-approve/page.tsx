"use client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { SecondStepGate } from "@/components/roy/SecondStepGate";
import { fetchMe } from "@/lib/api";
import { getDictionaryTranslator } from "@/lib/i18n";
import { miniappApproval } from "@/lib/miniappApproval";
import type { Me } from "@/types";

/** The link identifies a request only. Authentication remains in the browser's HttpOnly session. */
export default function MiniAppApprovalPage() {
  return <Suspense><Approval /></Suspense>;
}

function Approval() {
  const params = useSearchParams();
  const candidate = params.get("request");
  const id = candidate && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(candidate) ? candidate : null;
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [language, setLanguage] = useState("ru");
  const t = getDictionaryTranslator(language);
  useEffect(() => {
    if (!id) return;
    fetchMe().then((person) => { setMe(person); setLanguage(person.language ?? "ru"); }).catch((e) => {
      if (e?.status === 401) window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      else setFailed(true);
    });
  }, [id]);
  // A pending step is never skipped, even if rollout temporarily marks the hard gate optional.
  if (me?.second_step?.applies && !me.second_step.done) return <SecondStepGate me={me} />;
  const approve = async () => {
    if (!id || busy) return;
    setBusy(true); setFailed(false);
    try { await miniappApproval("approve", id); setDone(true); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <main className="auth-step-screen flex items-start justify-center bg-background px-4 py-12 text-foreground sm:items-center">
    <section className="flex w-full max-w-[400px] flex-col gap-4 rounded-[14px] border border-line bg-surface p-5">
      <h1 className="text-xl font-semibold text-ink">{done ? t("miniapp.auth.approved") : t("miniapp.auth.approveTitle")}</h1>
      {done ? <p role="status" className="text-sm leading-relaxed text-ink-soft">{t("miniapp.auth.return")}</p> : <>
        <p className="text-sm leading-relaxed text-ink-soft">{t("miniapp.auth.approveIntro")}</p>
        {me && <p className="break-words text-sm text-ink">{me.name}{me.username ? ` · @${me.username}` : ""}</p>}
        {(failed || !id) && <p role="alert" className="text-sm text-ink-soft">{t("miniapp.auth.approveFailed")}</p>}
        {failed && id && <a className="text-sm text-primary underline"
          href={`/api/auth/google/start?next=${encodeURIComponent(`/miniapp-approve?request=${id}`)}`}>{t("miniapp.auth.switchAccount")}</a>}
        {me && id && <button type="button" onClick={() => void approve()} disabled={busy}
          className="min-h-11 rounded-[10px] bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">
          {busy ? t("miniapp.auth.confirming") : t("miniapp.auth.approveButton")}
        </button>}
        {!me && !failed && id && <p role="status" className="text-sm text-ink-soft">{t("miniapp.auth.loading")}</p>}
      </>}
    </section>
  </main>;
}

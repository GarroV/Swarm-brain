"use client";
import { useEffect, useState } from "react";
import { fetchTextProvider, saveTextProvider, checkTextProvider, deleteTextProvider } from "@/lib/api";
import { textProviderErrorCode, type TextChannel, type TextConnections, type TextProviderUpdate } from "@/lib/textProviderApi";
import { useT } from "@/components/roy/nav";
import { useConfirm } from "@/components/ui/confirm";
import { TextProviderChannel } from "./TextProviderChannel";
import { btnGhost } from "./ui";

export function WorkspaceKeyPanel({ wsId }: { wsId: string }) {
  return <TextProviderPanel key={wsId} wsId={wsId} />;
}

function TextProviderPanel({ wsId }: { wsId: string }) {
  const t = useT(), confirm = useConfirm();
  const [status, setStatus] = useState<TextConnections | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof textProviderErrorCode> | null>(null);
  const [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    fetchTextProvider(wsId).then((next) => { if (live) setStatus(next); })
      .catch((e: unknown) => { if (live) setError(textProviderErrorCode(e)); });
    return () => { live = false; };
  }, [wsId, revision]);

  async function run(action: () => Promise<TextConnections>) {
    setBusy(true); setError(null); setSaved(false);
    try { setStatus(await action()); setSaved(true); }
    catch (e) { setError(textProviderErrorCode(e)); }
    finally { setBusy(false); }
  }
  async function remove(channel: TextChannel) {
    setBusy(true);
    const accepted = await confirm({ title: t("admin.textProvider.removeChannel"), description: channel === "reserve" ? t("admin.textProvider.removeReserveHint") : t("admin.textProvider.removePrimaryHint"), confirmText: t("admin.textProvider.remove") });
    if (accepted) await run(() => deleteTextProvider(wsId, channel));
    else setBusy(false);
  }
  async function restore() {
    setBusy(true);
    const accepted = await confirm({ title: t("admin.textProvider.legacyTitle"), description: t("admin.textProvider.legacyHint"), confirmText: t("admin.textProvider.legacy") });
    if (accepted) await run(() => saveTextProvider(wsId, { channel: "primary", provider: "legacy", confirm_server_key: true }));
    else setBusy(false);
  }
  const errorText = {
    invalid_provider: t("admin.textProvider.error.invalid_provider"),
    invalid_model: t("admin.textProvider.error.invalid_model"),
    invalid_format: t("admin.textProvider.error.invalid_format"),
    storage_unavailable: t("admin.textProvider.error.storage_unavailable"),
    confirmation_required: t("admin.textProvider.error.confirmation_required"),
    provider_disabled: t("admin.textProvider.error.provider_disabled"),
    provider_unavailable: t("admin.textProvider.error.provider_unavailable"),
    key_missing: t("admin.textProvider.error.key_missing"),
    key_unreadable: t("admin.textProvider.error.key_unreadable"),
    auth: t("admin.textProvider.error.auth"), quota: t("admin.textProvider.error.quota"),
    rate_limit: t("admin.textProvider.error.rate_limit"), provider: t("admin.textProvider.error.provider"),
    network: t("admin.textProvider.error.network"), permission: t("admin.textProvider.error.permission"),
    unknown: t("admin.textProvider.error.unknown"),
  };
  const locked = busy || error === "permission";
  const save = (update: TextProviderUpdate) => run(() => saveTextProvider(wsId, update));
  return (
    <section className="max-w-[720px] space-y-3 rounded-[10px] border border-line bg-surface p-3 text-sm" aria-busy={busy}>
      <div><h3 className="font-semibold text-ink">{t("admin.textProvider.title")}</h3>
        <p className="mt-1 text-xs text-ink-mute">{t("admin.textProvider.scope")}</p>
        <p className="mt-1 text-xs text-ink-mute">{t("admin.textProvider.separate")}</p></div>
      {error && <div><p role="alert" className="mb-2 text-xs text-destructive">{errorText[error]}</p>
        <button type="button" disabled={busy} className={btnGhost} onClick={() => { setError(null); setStatus(null); setRevision((n) => n + 1); }}>{t("admin.textProvider.retry")}</button></div>}
      {!status && !error && <p role="status">{t("admin.textProvider.loading")}</p>}
      {status && <>
        <TextProviderChannel key={JSON.stringify(["primary", status.primary.model, status.primary.last4, status.primary.provider])} channel="primary" status={status.primary} enabled={status.primary.provider !== "disabled"} locked={locked} onSave={save} onCheck={() => run(() => checkTextProvider(wsId, "primary"))} onRemove={() => remove("primary")} onRestore={restore} />
        <TextProviderChannel key={JSON.stringify(["reserve", status.reserve.model, status.reserve.last4, status.reserve.provider])} channel="reserve" status={status.reserve} enabled={status.reserve_enabled} locked={locked} onSave={save} onCheck={() => run(() => checkTextProvider(wsId, "reserve"))} onRemove={() => remove("reserve")} />
      </>}
      <p className="text-xs text-ink-mute">{t("admin.textProvider.checkHint")}</p>
      {saved && !error && <p role="status" className="text-xs text-ink-soft">{t("admin.textProvider.saved")}</p>}
    </section>
  );
}

"use client";
import { useState } from "react";
import { maskedTextProviderKey, textProviderUpdate, type TextChannel, type TextProviderStatus, type TextProviderUpdate } from "@/lib/textProviderApi";
import { useLang, useT } from "@/components/roy/nav";
import { btnGhost, btnPrimary, fieldCls, Lbl } from "./ui";

type Props = {
  channel: TextChannel; status: TextProviderStatus; enabled: boolean; locked: boolean;
  onSave: (update: TextProviderUpdate) => Promise<void>; onCheck: () => Promise<void>;
  onRemove: () => Promise<void>; onRestore?: () => Promise<void>;
};
const isReserve = (channel: TextChannel) => channel === "reserve";

export function TextProviderChannel({ channel, status, enabled, locked, onSave, onCheck, onRemove, onRestore }: Props) {
  const t = useT(), lang = useLang();
  const reserve = isReserve(channel);
  const provider = reserve ? "anthropic" : "openai";
  const initialModel = status.model ?? status.defaults?.[provider] ?? "";
  const [model, setModel] = useState(initialModel);
  const [key, setKey] = useState("");
  const update = textProviderUpdate(status, channel, model, key);
  const dirty = !!key || model.trim() !== initialModel || (!reserve && !enabled);
  async function save() {
    if (!update) return;
    setKey("");
    await onSave({ ...update, ...(reserve ? { enabled } : {}) });
  }
  async function act(action: () => Promise<void>) { setKey(""); await action(); }
  const sourceText = { workspace: t("admin.textProvider.source.workspace"), server: t("admin.textProvider.source.server") };
  const checkText = {
    none: t("admin.textProvider.check.none"), accepted: t("admin.textProvider.check.accepted"),
    auth: t("admin.textProvider.check.auth"), quota: t("admin.textProvider.check.quota"),
    rate_limit: t("admin.textProvider.check.rate_limit"), provider: t("admin.textProvider.check.provider"), network: t("admin.textProvider.check.network"),
  };
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <h4 className="font-semibold text-ink">{reserve ? t("admin.textProvider.reserveTitle") : t("admin.textProvider.primaryTitle")}</h4>
      <div role="status" className="space-y-1 text-xs text-ink-soft">
        <p>{enabled ? t("admin.textProvider.enabled") : t("admin.textProvider.disabled")}</p>
        <p>{sourceText[status.source]}<span className="ml-1 font-mono">{maskedTextProviderKey(status)}</span></p>
        <p>{checkText[status.check_status ?? "none"]}</p>
        {status.checked_at && Number.isFinite(Date.parse(status.checked_at)) && <p>{t("admin.textProvider.checkedAt", { date: new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(status.checked_at)) })}</p>}
      </div>
      <fieldset disabled={locked || !status.storage_available} className="space-y-2 disabled:opacity-60">
        <div className="grid gap-2 sm:grid-cols-2">
          <label><Lbl t={t("admin.textProvider.model")} /><input className={fieldCls} value={model} maxLength={120} autoComplete="off" spellCheck={false} onChange={(e) => setModel(e.target.value)} /></label>
          <label><Lbl t={status.last4 ? t("admin.textProvider.replaceKey") : t("admin.textProvider.key")} />
            <input className={fieldCls} type="password" value={key} autoComplete="new-password" spellCheck={false} autoCapitalize="none" onChange={(e) => setKey(e.target.value)} />
          </label>
        </div>
        <p className="text-xs text-ink-mute">{status.last4 ? t("admin.textProvider.keepKey") : t("admin.textProvider.newProviderKey")}</p>
        <button type="button" disabled={!update || !dirty} className={btnPrimary} onClick={save}>{key && status.last4 ? t("admin.textProvider.replace") : t("admin.textProvider.save")}</button>
      </fieldset>
      {!status.storage_available && <p className="text-xs text-ink-soft">{t("admin.textProvider.error.storage_unavailable")}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnGhost} disabled={locked || !!key || model.trim() !== initialModel || !status.last4} onClick={() => act(onCheck)}>{t("admin.textProvider.check")}</button>
        {reserve && <button type="button" aria-pressed={enabled} className={btnGhost} disabled={locked || (!enabled && (!status.last4 || !status.storage_available))} onClick={() => act(() => onSave({ channel: "reserve", enabled: !enabled }))}>{enabled ? t("admin.textProvider.disableReserve") : t("admin.textProvider.enableReserve")}</button>}
        <button type="button" className={btnGhost} disabled={locked || (!enabled && !status.last4)} onClick={() => act(onRemove)}>{reserve ? t("admin.textProvider.removeReserve") : t("admin.textProvider.disablePrimary")}</button>
        {onRestore && <button type="button" className={btnGhost} disabled={locked || status.source === "server"} onClick={() => act(onRestore)}>{t("admin.textProvider.legacy")}</button>}
      </div>
      {reserve && <p className="text-xs text-ink-mute">{t("admin.textProvider.reserveHint")}</p>}
    </div>
  );
}

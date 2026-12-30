"use client";
import { useEffect, useState } from "react";
import { aiConnections, maskedConnectionKey } from "@/lib/aiConnectionsApi";
import type {
  AiConnection,
  AiConnections,
  AiConnectionUpdate,
} from "@/lib/aiConnectionsApi";
import { textProviderErrorCode } from "@/lib/textProviderApi";
import { useLang, useT } from "@/components/roy/nav";
import { useConfirm } from "@/components/ui/confirm";
import { btnGhost, btnPrimary, fieldCls, Lbl } from "./ui";
export function AiConnectionsPanel({ wsId }: { wsId: string }) {
  const t = useT(), confirm = useConfirm();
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
    auth: t("admin.textProvider.error.auth"),
    quota: t("admin.textProvider.error.quota"),
    rate_limit: t("admin.textProvider.error.rate_limit"),
    provider: t("admin.textProvider.error.provider"),
    network: t("admin.textProvider.error.network"),
    permission: t("admin.textProvider.error.permission"),
    unknown: t("admin.textProvider.error.unknown"),
  };
  const [data, setData] = useState<AiConnections | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [draft, setDraft] = useState(false);
  useEffect(() => {
    let live = true;
    aiConnections(wsId).then((v) => {
      if (live) setData(v);
    }).catch(() => {
      if (live) setError(t("admin.textProvider.error.storage_unavailable"));
    });
    return () => {
      live = false;
    };
  }, [wsId, t]);
  async function run(method: string, body?: AiConnectionUpdate, check = false) {
    setBusy(true);
    setError("");
    try {
      setData(await aiConnections(wsId, method, body, check));
      setDraft(false);
    } catch (e) {
      setError(errorText[textProviderErrorCode(e)]);
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    if (
      await confirm({
        title: t("admin.connections.removeTitle"),
        description: t("admin.connections.removeHint"),
        confirmText: t("admin.connections.remove"),
      })
    ) await run("DELETE", { id });
  }
  return (
    <section className="max-w-[720px] space-y-3 text-sm" aria-busy={busy}>
      <h3 className="font-semibold">{t("admin.connections.title")}</h3>
      <p className="text-xs text-ink-mute">{t("admin.connections.hint")}</p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!data && !error && <p>{t("admin.textProvider.loading")}</p>}
      {data && !data.managed && (
        <p className="text-xs">{t("admin.connections.inherited")}</p>
      )}
      {data?.connections.map((c) => (
        <ConnectionEditor
          key={`${c.id}:${c.model}:${c.enabled}:${c.last4}:${c.priority}`}
          connection={c}
          defaults={data.defaults}
          locked={busy || !data.storage_available}
          save={(v) => run("PUT", v)}
          check={() => run("POST", { id: c.id }, true)}
          remove={() => remove(c.id)}
        />
      ))}
      {draft && data && (
        <ConnectionEditor
          defaults={data.defaults}
          locked={busy || !data.storage_available}
          save={(v) => run("PUT", v)}
          remove={() => setDraft(false)}
        />
      )}
      {data && !draft && (
        <button
          type="button"
          className={btnGhost}
          disabled={busy || !data.storage_available}
          onClick={() => setDraft(true)}
        >
          {t("admin.connections.add")}
        </button>
      )}
      <p className="text-xs text-ink-mute">
        {t("admin.textProvider.checkHint")}
      </p>
    </section>
  );
}
function ConnectionEditor({
  connection: c,
  defaults,
  locked,
  save,
  check,
  remove,
}: {
  connection?: AiConnection;
  defaults: Record<string, string>;
  locked: boolean;
  save: (v: AiConnectionUpdate) => Promise<void>;
  check?: () => Promise<void>;
  remove: () => void;
}) {
  const t = useT(), lang = useLang();
  const capText = {
    text: t("admin.connections.cap.text"),
    vision: t("admin.connections.cap.vision"),
    tools: t("admin.connections.cap.tools"),
    stt: t("admin.connections.cap.stt"),
    embeddings: t("admin.connections.cap.embeddings"),
  };
  const keyLabel = c
    ? t("admin.textProvider.replaceKey")
    : t("admin.textProvider.key");
  const checkText: Record<string, string> = {
    accepted: t("admin.textProvider.check.accepted"),
    auth: t("admin.textProvider.check.auth"),
    quota: t("admin.textProvider.check.quota"),
    rate_limit: t("admin.textProvider.check.rate_limit"),
    provider: t("admin.textProvider.check.provider"),
    network: t("admin.textProvider.check.network"),
  };
  const [provider, setProvider] = useState(c?.provider ?? "openai"),
    [label, setLabel] = useState(c?.label ?? ""),
    [model, setModel] = useState(c?.model ?? defaults.openai),
    [key, setKey] = useState(""),
    [priority, setPriority] = useState(c?.priority ?? 100),
    [enabled, setEnabled] = useState(c?.enabled ?? false),
    [caps, setCaps] = useState(c?.capabilities ?? ["text", "vision", "tools"]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    await save({
      ...(c ? { id: c.id } : {}),
      label,
      provider,
      model,
      priority,
      enabled,
      capabilities: caps,
      ...(key.trim() ? { key: key.trim() } : {}),
    });
    setKey("");
  }
  return (
    <form
      onSubmit={submit}
      className="space-y-2 rounded-lg border border-line bg-surface p-3"
    >
      <details open={!c}>
        <summary className="cursor-pointer font-semibold text-ink">
          {c?.label}
          <span className="ml-2 font-normal text-ink-mute">{c?.model}</span>
          {c && (
            <span className="ml-2 font-normal text-ink-mute">
              {new Intl.NumberFormat(lang).format(c.priority)}
            </span>
          )}
          {c && (
            <span className="ml-2 text-xs font-normal text-ink-mute">
              {c.enabled
                ? t("admin.textProvider.enabled")
                : t("admin.textProvider.disabled")}
            </span>
          )}
          {!c && t("admin.connections.add")}
        </summary>
        <fieldset disabled={locked} className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <label>
              <Lbl t={t("admin.connections.label")} />
              <input
                required
                maxLength={80}
                className={fieldCls}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <label>
              <Lbl t={t("admin.textProvider.provider")} />
              <select
                className={fieldCls}
                disabled={!!c}
                value={provider}
                onChange={(e) => {
                  const p = e.target.value as AiConnection["provider"];
                  setProvider(p);
                  setModel(defaults[p]);
                  setCaps(["text", "vision", "tools"]);
                }}
              >
                <option value="openai">
                  {t("admin.textProvider.current.openai")}
                </option>
                <option value="anthropic">
                  {t("admin.textProvider.current.anthropic")}
                </option>
              </select>
            </label>
            <label>
              <Lbl t={t("admin.textProvider.model")} />
              <input
                required
                className={fieldCls}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
            <label>
              <Lbl t={t("admin.connections.priority")} />
              <input
                type="number"
                required
                min={0}
                max={100000}
                className={fieldCls}
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
              />
            </label>
          </div>
          <label className="block">
            <Lbl t={keyLabel} />
            <input
              type="password"
              autoComplete="new-password"
              required={!c}
              className={fieldCls}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-3">
            {(["text", "vision", "tools", "stt", "embeddings"] as const).filter(
              (cap) =>
                provider === "openai" || !["stt", "embeddings"].includes(cap),
            ).map((cap) => (
              <label key={cap} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={caps.includes(cap)}
                  onChange={(e) =>
                    setCaps(
                      e.target.checked
                        ? [...caps, cap]
                        : caps.filter((v) => v !== cap),
                    )}
                />
                {capText[cap]}
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            {t("admin.connections.enabled")}
          </label>
          {c && (
            <p className="text-xs text-ink-mute">
              {c.source === "server"
                ? t("admin.connections.server")
                : (maskedConnectionKey(c) || t("admin.connections.retained"))}
            </p>
          )}
          {c && (
            <p className="text-xs text-ink-mute">
              {c.check_status
                ? checkText[c.check_status] ?? t("admin.connections.unchecked")
                : t("admin.connections.unchecked")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button className={btnPrimary} type="submit">
              {t("admin.textProvider.save")}
            </button>
            {check && (
              <button className={btnGhost} type="button" onClick={check}>
                {t("admin.textProvider.check")}
              </button>
            )}
            <button className={btnGhost} type="button" onClick={remove}>
              {t("admin.connections.remove")}
            </button>
          </div>
        </fieldset>
      </details>
    </form>
  );
}

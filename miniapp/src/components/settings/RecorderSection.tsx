"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { fetchRecorderSetup, mintRecorderToken } from "@/lib/api";
import { useT } from "@/components/roy/nav";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { IntegrationStatusLine } from "@/components/profile/IntegrationStatusLine";
import { STALE_DAYS } from "@/lib/integrationStatus";

const subscribePlatform = () => () => {};
const isWindows = () => /Windows/i.test(navigator.userAgent);

const WINDOWS_RECORDER_VERSION = "0.2.1";
const WINDOWS_RECORDER_DOWNLOAD = `https://github.com/GarroV/Swarm-brain/releases/download/bumblebee-win-${WINDOWS_RECORDER_VERSION}/bumblebee-win-${WINDOWS_RECORDER_VERSION}-setup.exe`;

export function RecorderSection() {
  const confirm = useConfirm();
  const t = useT();
  const detectedWindows = useSyncExternalStore(subscribePlatform, isWindows, () => false);
  const [chosenPlatform, setPlatform] = useState<"mac" | "windows" | null>(null);
  const platform = chosenPlatform ?? (detectedWindows ? "windows" : "mac");
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ active: boolean; expiresAt: string | null; lastSeenAt?: string | null; updateOneLiner?: string } | null>(null);
  const [oneLiner, setOneLiner] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetchRecorderSetup().then(setSetup).catch(() => setSetup({ active: false, expiresAt: null }));
  }, []);

  const getCommand = async (reissue: boolean) => {
    // Про перекрытие говорим, только если сервер уже умеет его давать. Признак — updateOneLiner
    // в ответе: он появляется той же раскаткой, что и перекрытие. Иначе веб (он уезжает раньше,
    // Pages собирает прод сам на мёрж) пообещал бы сутки запаса, которых на сервере ещё нет.
    const serverHasGrace = !!setup?.updateOneLiner;
    if (reissue && !(await confirm({
      title: t("settings.recorder.reissueBumblebeeKey"),
      description: serverHasGrace
        ? t("settings.recorder.theNewKeyReplacesThePreviousOne")
        : t("settings.recorder.thePreviousKeyWillStopWorkingOn"),
      confirmText: t("settings.recorder.reissue"),
    }))) return;
    setMinting(true);
    setError(null);
    try {
      const { oneLiner: cmd, expiresAt } = await mintRecorderToken();
      setOneLiner(cmd);
      setSetup((cur) => ({ ...cur, active: true, expiresAt }));
    } catch {
      setError(t("settings.recorder.couldNotIssueAKeyPleaseTry"));
    } finally {
      setMinting(false);
    }
  };

  const [copiedUpdate, setCopiedUpdate] = useState(false);

  const copyText = async (text: string, mark: (v: boolean) => void = setCopiedUpdate) => {
    try {
      await navigator.clipboard.writeText(text);
      mark(true);
      setTimeout(() => mark(false), 2000);
    } catch { /* clipboard недоступен — пользователь скопирует вручную */ }
  };

  const copy = () => oneLiner && copyText(oneLiner, setCopied);

  const expStr = setup?.expiresAt
    ? new Date(setup.expiresAt).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" })
    : null;

  const windowsKey = oneLiner?.match(/SWARM_TOKEN='([^']+)'/)?.[1] ?? null;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border bg-muted/30 p-4 space-y-2">
        <div className="font-medium">{t("settings.recorder.bumblebeeForWindows")}</div>
        <p className="text-xs text-muted-foreground">{t("settings.recorder.windows11X64Preview", { version: WINDOWS_RECORDER_VERSION })}</p>
        <a href={WINDOWS_RECORDER_DOWNLOAD} rel="noreferrer" className={buttonVariants({ size: "sm" })} onClick={() => setPlatform("windows")}>
          {t("settings.recorder.downloadWindowsInstallerExe")}
        </a>
        <p className="text-xs text-muted-foreground">{t("settings.recorder.noAdministratorRightsRequiredThisPreviewHas")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2" aria-label={t("settings.recorder.recorderSetup")}>
        <span className="text-sm text-muted-foreground">{t("settings.recorder.setup")}</span>
        <Button size="sm" variant={platform === "mac" ? "default" : "outline"} aria-pressed={platform === "mac"} onClick={() => setPlatform("mac")}>{t("settings.recorder.mac")}</Button>
        <Button size="sm" variant={platform === "windows" ? "default" : "outline"} aria-pressed={platform === "windows"} onClick={() => setPlatform("windows")}>{t("settings.recorder.windows")}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {platform === "windows" ? (
        <div className="space-y-3">
          <ol className="list-decimal pl-5 space-y-2 text-sm">
            <li>{t("settings.recorder.downloadTheInstallerAboveInstallItThen")}</li>
            <li>{t("settings.recorder.getYourPersonalKeyBelowInThe")}</li>
            <li>{t("settings.recorder.connectGoogleCalendarInSwarmToSee")}</li>
          </ol>
          {setup?.active && !windowsKey && <p className="text-xs text-muted-foreground">{t("settings.recorder.youAlreadyHaveARecorderKeyIf")}</p>}
          {windowsKey ? <div className="space-y-2">
            <p className="text-sm font-medium">{t("settings.recorder.yourPersonalAppKey")}</p>
            <code className="block break-all rounded-lg border bg-muted/50 p-2.5 text-xs select-all">{windowsKey}</code>
            <Button size="sm" variant="secondary" onClick={() => copyText(windowsKey, setCopied)}>{copied ? t("settings.recorder.copied") : t("settings.recorder.copyKey")}</Button>
          </div> : <Button size="sm" onClick={() => getCommand(setup?.active ?? false)} disabled={minting || setup === null}>
            {minting ? t("settings.recorder.preparing") : setup?.active ? t("settings.recorder.reissueKey") : t("settings.recorder.getWindowsKey")}
          </Button>}
          {oneLiner && !windowsKey && <p role="alert" className="text-sm text-destructive">{t("settings.recorder.theServerReturnedAnUnsupportedKeyFormat")}</p>}
          <p className="text-xs text-muted-foreground">{t("settings.recorder.keepYourKeyPrivateRecordingsStayOn")}</p>
        </div>
      ) : <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {t("settings.recorder.bumblebeeRecordsCallAudioOnMacThe")}
      </p>

      {setup?.active && !oneLiner && (
        <IntegrationStatusLine
          active
          lastSeenAt={setup.lastSeenAt}
          staleDays={STALE_DAYS.recorder}
          suffix={expStr ? t("settings.recorder.tokenValidUntilDate", { date: expStr }) : null}
        />
      )}

      {/* Уже подключённым почти всегда нужно обновить приложение, а не сменить токен. Эта команда
          идёт БЕЗ токена: установщик возьмёт прописанный на маке, поэтому брошенная на полпути
          установка ничего не ломает. Перевыпуск ниже — для потери токена и другого мака. */}
      {setup?.active && setup.updateOneLiner && !oneLiner && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t("settings.recorder.updateBumblebeeOnThisMacPasteInto")}</p>
          <div className="rounded-lg border bg-muted/50 p-2.5">
            <code className="block break-all text-xs">{setup.updateOneLiner}</code>
          </div>
          <Button size="sm" variant="secondary" onClick={() => copyText(setup.updateOneLiner!)} className="w-full">
            {copiedUpdate ? t("settings.recorder.copied") : t("settings.recorder.copyUpdateCommand")}
          </Button>
        </div>
      )}

      {!oneLiner ? (
        <Button size="sm" variant={setup?.active ? "ghost" : "default"} onClick={() => getCommand(setup?.active ?? false)} disabled={minting || setup === null} className="w-full">
          {minting ? t("settings.recorder.preparing") : setup?.active ? t("settings.recorder.reissueKeyLostAnotherComputer") : t("settings.recorder.getSetupCommand")}
        </Button>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t("settings.recorder.step1OpenTerminalCommandSpaceTerminalPaste")}</p>
          <div className="rounded-lg border bg-muted/50 p-2.5">
            <code className="block break-all text-xs">{oneLiner}</code>
          </div>
          <Button size="sm" variant="secondary" onClick={copy} className="w-full">
            {copied ? t("settings.recorder.copied") : t("settings.recorder.copyCommand")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("settings.recorder.step2TheScriptInstallsAndOpensThe")}</p>
          <p className="text-xs text-muted-foreground">
            {t("settings.recorder.step3GrantPermission")} <b>{t("settings.recorder.systemSettingsPrivacySecurityScreenSystemAudio")}</b> {t("settings.recorder.enableBumblebeeQuitCommandQAndReopen")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("settings.recorder.keepYourKeyPrivateConnectGoogleCalendar")}
          </p>
        </div>
      )}
      </div>}
    </div>
  );
}

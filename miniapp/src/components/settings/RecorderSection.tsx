"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { fetchRecorderSetup, mintRecorderToken } from "@/lib/api";
import { useDt } from "@/components/roy/nav";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { IntegrationStatusLine } from "@/components/profile/IntegrationStatusLine";
import { STALE_DAYS } from "@/lib/integrationStatus";

const subscribePlatform = () => () => {};
const isWindows = () => /Windows/i.test(navigator.userAgent);

const WINDOWS_RECORDER_DOWNLOAD = "https://github.com/GarroV/Swarm-brain/releases/download/bumblebee-win-0.2.0/bumblebee-win-0.2.0-setup.exe";

export function RecorderSection() {
  const confirm = useConfirm();
  const dt = useDt();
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
      title: dt("Перевыпустить токен bumblebee?", "Reissue bumblebee key?"),
      description: serverHasGrace
        ? dt("Новый ключ заменит прежний на всех компьютерах. Прежний поработает ещё сутки: за это время обновите ключ на других устройствах. Если прежний ключ сохранился, используйте его для Windows без перевыпуска.", "The new key replaces the previous one on all computers. The previous key remains valid for one day; update your other devices in that time. If you kept the previous key, use it for Windows without reissuing.")
        : dt("Прежний ключ перестанет работать на всех компьютерах. Новый ключ нужно будет указать на каждом устройстве.", "The previous key will stop working on all computers. Enter the new key on every device."),
      confirmText: dt("Перевыпустить", "Reissue"),
    }))) return;
    setMinting(true);
    setError(null);
    try {
      const { oneLiner: cmd, expiresAt } = await mintRecorderToken();
      setOneLiner(cmd);
      setSetup((cur) => ({ ...cur, active: true, expiresAt }));
    } catch {
      setError(dt("Не удалось получить ключ. Попробуйте ещё раз.", "Could not issue a key. Please try again."));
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
        <div className="font-medium">{dt("bumblebee для Windows", "bumblebee for Windows")}</div>
        <p className="text-xs text-muted-foreground">{dt("Windows 11 · x64 · тестовая версия 0.2.0", "Windows 11 · x64 · preview 0.2.0")}</p>
        <a href={WINDOWS_RECORDER_DOWNLOAD} rel="noreferrer" className={buttonVariants({ size: "sm" })} onClick={() => setPlatform("windows")}>
          {dt("Скачать установщик для Windows (.exe)", "Download Windows installer (.exe)")}
        </a>
        <p className="text-xs text-muted-foreground">{dt("Установка без прав администратора. Тестовая версия пока без подписи издателя — Windows может показать предупреждение.", "No administrator rights required. This preview has no publisher certificate yet; Windows may show a warning.")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2" aria-label={dt("Подключение рекордера", "Recorder setup")}>
        <span className="text-sm text-muted-foreground">{dt("Подключение:", "Setup:")}</span>
        <Button size="sm" variant={platform === "mac" ? "default" : "outline"} aria-pressed={platform === "mac"} onClick={() => setPlatform("mac")}>Mac</Button>
        <Button size="sm" variant={platform === "windows" ? "default" : "outline"} aria-pressed={platform === "windows"} onClick={() => setPlatform("windows")}>Windows</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {platform === "windows" ? (
        <div className="space-y-3">
          <ol className="list-decimal pl-5 space-y-2 text-sm">
            <li>{dt("Скачайте установщик выше, установите приложение и откройте bumblebee win из меню «Пуск».", "Download the installer above, install it, then open bumblebee win from the Start menu.")}</li>
            <li>{dt("Получите личный ключ кнопкой ниже. В приложении раскройте «Подключить Рой», вставьте ключ и нажмите «Проверить и сохранить ключ».", "Get your personal key below. In the app, expand Connect to Swarm, paste the key and select Check and save key.")}</li>
            <li>{dt("Для списка встреч подключите Google Календарь в Рое. Войдите во встречу в браузере, затем нажмите «Начать запись» в приложении.", "Connect Google Calendar in Swarm to see meetings. Join the meeting in your browser, then select Start recording in the app.")}</li>
          </ol>
          {setup?.active && !windowsKey && <p className="text-xs text-muted-foreground">{dt("У вас уже есть ключ рекордера. Если он сохранился в прежней команде установки, вставьте его в Windows-приложение. Перевыпуск заменяет ключ на других компьютерах.", "You already have a recorder key. If you kept the previous setup command, paste it into the Windows app. Reissuing replaces the key on other computers.")}</p>}
          {windowsKey ? <div className="space-y-2">
            <p className="text-sm font-medium">{dt("Личный ключ для приложения", "Your personal app key")}</p>
            <code className="block break-all rounded-lg border bg-muted/50 p-2.5 text-xs select-all">{windowsKey}</code>
            <Button size="sm" variant="secondary" onClick={() => copyText(windowsKey, setCopied)}>{copied ? dt("✓ Скопировано", "✓ Copied") : dt("Скопировать ключ", "Copy key")}</Button>
          </div> : <Button size="sm" onClick={() => getCommand(setup?.active ?? false)} disabled={minting || setup === null}>
            {minting ? dt("Готовлю…", "Preparing…") : setup?.active ? dt("Перевыпустить ключ", "Reissue key") : dt("Получить ключ для Windows", "Get Windows key")}
          </Button>}
          {oneLiner && !windowsKey && <p role="alert" className="text-sm text-destructive">{dt("Сервер вернул неподдерживаемый формат ключа. Повторите получение ключа.", "The server returned an unsupported key format. Please try again.")}</p>}
          <p className="text-xs text-muted-foreground">{dt("Ключ личный: не пересылайте его другим людям. Записи сохраняются на ПК; техническая диагностика отправляется автоматически.", "Keep your key private. Recordings stay on your PC; operational diagnostics are sent automatically.")}</p>
        </div>
      ) : <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {dt("bumblebee пишет звук созвона на Mac, сервер делает расшифровку и тезисы — готовая встреча приходит во «Встречи» сама. Токен bumblebee отдельный от Claude Desktop.", "bumblebee records call audio on Mac. The server creates a transcript and notes in Meetings. The bumblebee key is separate from Claude Desktop.")}
      </p>

      {setup?.active && !oneLiner && (
        <IntegrationStatusLine
          active
          lastSeenAt={setup.lastSeenAt}
          staleDays={STALE_DAYS.recorder}
          suffix={expStr ? dt(`токен действует до ${expStr}`, `token valid until ${expStr}`) : null}
        />
      )}

      {/* Уже подключённым почти всегда нужно обновить приложение, а не сменить токен. Эта команда
          идёт БЕЗ токена: установщик возьмёт прописанный на маке, поэтому брошенная на полпути
          установка ничего не ломает. Перевыпуск ниже — для потери токена и другого мака. */}
      {setup?.active && setup.updateOneLiner && !oneLiner && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{dt("Обновить bumblebee на этом маке — вставь в Терминал (токен менять не нужно):", "Update bumblebee on this Mac: paste into Terminal (no key change needed):")}</p>
          <div className="rounded-lg border bg-muted/50 p-2.5">
            <code className="block break-all text-xs">{setup.updateOneLiner}</code>
          </div>
          <Button size="sm" variant="secondary" onClick={() => copyText(setup.updateOneLiner!)} className="w-full">
            {copiedUpdate ? dt("✓ Скопировано", "✓ Copied") : dt("Скопировать команду обновления", "Copy update command")}
          </Button>
        </div>
      )}

      {!oneLiner ? (
        <Button size="sm" variant={setup?.active ? "ghost" : "default"} onClick={() => getCommand(setup?.active ?? false)} disabled={minting || setup === null} className="w-full">
          {minting ? dt("Готовлю…", "Preparing…") : setup?.active ? dt("Перевыпустить токен (потерял / другой компьютер)", "Reissue key (lost / another computer)") : dt("Получить команду установки", "Get setup command")}
        </Button>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{dt("1. Открой Терминал (⌘+Пробел → «Терминал»), вставь строку и нажми Enter:", "1. Open Terminal (Command+Space \u2192 Terminal), paste the command and press Enter:")}</p>
          <div className="rounded-lg border bg-muted/50 p-2.5">
            <code className="block break-all text-xs">{oneLiner}</code>
          </div>
          <Button size="sm" variant="secondary" onClick={copy} className="w-full">
            {copied ? dt("✓ Скопировано", "✓ Copied") : dt("Скопировать команду", "Copy command")}
          </Button>
          <p className="text-xs text-muted-foreground">{dt("2. Скрипт поставит приложение и откроет его.", "2. The script installs and opens the app.")}</p>
          <p className="text-xs text-muted-foreground">
            {dt("3. Выдай разрешение:", "3. Grant permission:")} <b>System Settings → Privacy &amp; Security → Screen &amp; System Audio Recording</b> {dt("→ включи bumblebee → перезапусти (⌘Q и открой заново).", "→ enable bumblebee → quit (Command+Q) and reopen.")}
          </p>
          <p className="text-xs text-muted-foreground">
            {dt("Токен личный, никому не пересылай. Для авто-предложения записи нужен подключённый Google-календарь (секция выше).", "Keep your key private. Connect Google Calendar above for automatic recording suggestions.")}
          </p>
        </div>
      )}
      </div>}
    </div>
  );
}

/**
 * Служба оркестратора: долгоживущий процесс рядом с Docker. Поднимает поводок, подхватывает
 * контейнеры прошлого запуска и получает внутренние сигналы о заданиях календаря (T100) и
 * приглашениях из веба (D017) — по каждому поднимает бота от имени человека, а на площадку без
 * адаптера отвечает громким отказом.
 *
 * Запуск (внутри WSL2 рядом с Docker):
 *   node bot/src/orchestrator/orchestrator-main.ts
 *
 * Окружение (перечень и смысл — docs/ARCHITECTURE.md, «Бот scriba: оркестратор встреч»):
 *   SCRIBA_SWARM_URL            — корень функций Swarm (обязательно);
 *   SCRIBA_BOT_TOKEN            — токен служебного агента (обязательно, только из секретов);
 *   SCRIBA_IMAGE                — образ контейнера встречи (обязательно);
 *   SCRIBA_LEASE_HOST_DIR       — каталог поводка на хосте (обязательно, свой у службы);
 *   SCRIBA_RUN_LOG_DIR          — куда писать журнал каждого запуска `<run>.log` (#832); пусто —
 *                                 журнал встречи не сохраняется (контейнер удаляется вместе с ним);
 *   SCRIBA_PROJECT              — имя стенда, метка контейнеров и томов (по умолчанию scriba);
 *   SCRIBA_BOT_VERSION          — номер сборки, уходит в heartbeat и заявку (по умолчанию 0);
 *   SCRIBA_SIGNAL_SECRET        — общий секрет внутренних сигналов Swarm (обязательно, ≥32 символа);
 *   SCRIBA_SIGNAL_HOST/PORT     — адрес внутреннего listener (по умолчанию 0.0.0.0:8091);
 *   SCRIBA_API_NETWORK          — общая сеть API только для egress proxy, не контейнеров встреч;
 *   SCRIBA_CONTAINER_SWARM_URL  — корень функций, каким его видит контейнер (по умолчанию
 *                                 SCRIBA_SWARM_URL; для стенда — host.docker.internal);
 *   SCRIBA_CONTAINER_ENV        — JSON-объект добавочного окружения контейнера (ручки смоука);
 *   SCRIBA_AUDIO_ONLY           — «1»/«true»: контейнеры встреч не принимают входящее видео и
 *                                 стартуют Chromium с флагами экономии CPU (#1049); по умолчанию
 *                                 выключено, едет в контейнер как есть;
 *   SCRIBA_MAX_MEETINGS         — потолок одновременных встреч (по умолчанию 4); сверх него —
 *                                 громкий отказ человеку, контейнер не поднимается;
 *   SCRIBA_CONTAINER_MEMORY_MB  — потолок памяти контейнера встречи, МБ (по умолчанию 2048);
 *   SCRIBA_CONTAINER_CPUS       — потолок процессора контейнера, ядер (по умолчанию 2);
 *   SCRIBA_CONTAINER_PIDS       — потолок процессов и потоков контейнера (по умолчанию 1024);
 *   SCRIBA_GOOGLE_STATE_FILE    — сохранённый вход аккаунта бота (storageState, T175); задан —
 *                                 обязателен и SCRIBA_ACCOUNT_COPIES_DIR. Файла нет — гостем;
 *   SCRIBA_ACCOUNT_COPIES_DIR   — каталог копий входа, путь как у демона Docker (приём поводка):
 *                                 в контейнер монтируется своя копия одним файлом на чтение;
 *   SCRIBA_LOGIN_PROBE_HOUR     — час суток по Белграду для ежедневного пробного захода в Meet под
 *                                 входом бота (#1140), 0–23 (по умолчанию 6);
 *   SCRIBA_LOGIN_STATUS_FILE    — файл состояния входа (слетел ли, когда слали тревогу, когда
 *                                 была проба); по умолчанию `login-status.json` рядом с
 *                                 SCRIBA_GOOGLE_STATE_FILE. Каталог файла входа должен быть
 *                                 записываемым: туда возвращается продлённый вход;
 *   SCRIBA_EGRESS_EXTRA         — добавка к списку выхода контейнеров встреч наружу (T178), через
 *                                 запятую, только точные host:port. Всё остальное, кроме
 *                                 Google/Meet и SCRIBA_CONTAINER_SWARM_URL, закрыто;
 *   SCRIBA_ALERT_CHANNEL_URL    — канал FURCA для срочных предупреждений владельцу (#861), например
 *                                 http://furca-channel-bot-1:8090; задаётся вместе с
 *   SCRIBA_ALERT_CHANNEL_SECRET — секретом канала. Не заданы — тревога только в журнале.
 *
 * Кривое окружение — отказ на старте с именем переменной: служба, которая «работает» и никого
 * не зовёт, — ровно та тишина, против которой она заведена.
 */
import { AUDIO_ONLY_ENV, isAudioOnly } from "../container/audio-only.ts";
import {
  type ContainerLimits,
  DEFAULT_CONTAINER_LIMITS,
  DEFAULT_MAX_MEETINGS,
} from "../container/isolation.ts";
import path from "node:path";

import { type AccountCopies, FileAccountCopies } from "./account.ts";
import { DockerodeEngine } from "./docker-engine.ts";
import { DockerMeetingEgress } from "./egress.ts";
import { calendarTriggerFor } from "./calendar-service.ts";
import { signalServer } from "./signal-server.ts";
import { inviteTriggerFor } from "./invite-service.ts";
import { NoticeClient } from "./notice-client.ts";
import { JournaledNotifier, type Notifier } from "./notices.ts";
import { Orchestrator } from "./orchestrator.ts";
import { LoginWatch } from "./login-watch.ts";
import { channelAlert } from "./owner-alert.ts";
import { RunLogs } from "./run-log.ts";
import { DockerRecoveryRunner, uploadRecoveryService } from "./upload-recovery-service.ts";

type Environment = Readonly<Record<string, string | undefined>>;

function log(line: string): void {
  console.log(`[orchestrator ${new Date().toISOString()}] ${line}`);
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}

function required(environment: Environment, name: string): string {
  const value = environment[name]?.trim() ?? "";
  if (value === "") throw new Error(`${name} не задан`);
  return value;
}

function positive(environment: Environment, name: string, fallback: number): number {
  const raw = environment[name]?.trim() ?? "";
  if (raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} должен быть целым неотрицательным числом, получено «${raw}»`);
  }
  return value;
}

function extraEnvironment(environment: Environment): Record<string, string> {
  const raw = environment.SCRIBA_CONTAINER_ENV?.trim() ?? "";
  const audioOnly = isAudioOnly(environment) ? { [AUDIO_ONLY_ENV]: "1" } : {};
  if (raw === "") return audioOnly;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("SCRIBA_CONTAINER_ENV должен быть JSON-объектом");
  }
  return {
    ...Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)])),
    ...audioOnly,
  };
}

const MIB = 1024 * 1024;
const NANO_PER_CPU = 1_000_000_000;

/**
 * Потолки контейнера встречи из окружения; не задано — значения по умолчанию, а не «без
 * ограничений». Ноль или мусор — служба не стартует (проверка в `isolation.ts`).
 */
function containerLimits(environment: Environment): ContainerLimits {
  const base = DEFAULT_CONTAINER_LIMITS;
  return {
    memoryBytes: positive(environment, "SCRIBA_CONTAINER_MEMORY_MB", base.memoryBytes / MIB) * MIB,
    nanoCpus:
      positive(environment, "SCRIBA_CONTAINER_CPUS", base.nanoCpus / NANO_PER_CPU) * NANO_PER_CPU,
    pids: positive(environment, "SCRIBA_CONTAINER_PIDS", base.pids),
  };
}

/**
 * Вход аккаунта бота: обе переменные вместе или ни одной. Половина — ошибка настройки стенда,
 * и молча пойти гостем значило бы спрятать её за «Meet не пустил».
 */
function accountCopies(environment: Environment): AccountCopies | undefined {
  const stateFile = nonEmpty(environment.SCRIBA_GOOGLE_STATE_FILE);
  const copiesDirectory = nonEmpty(environment.SCRIBA_ACCOUNT_COPIES_DIR);
  if (stateFile === undefined && copiesDirectory === undefined) {
    log("вход аккаунта бота не настроен — бот ходит на встречи гостем");
    return undefined;
  }
  if (stateFile === undefined || copiesDirectory === undefined) {
    throw new Error("SCRIBA_GOOGLE_STATE_FILE и SCRIBA_ACCOUNT_COPIES_DIR задаются только вместе");
  }
  return new FileAccountCopies({ stateFile, copiesDirectory, log });
}

/**
 * Срочные предупреждения владельцу: обе переменные вместе или ни одной (как вход аккаунта).
 */
function ownerAlert(environment: Environment): ((text: string) => Promise<void>) | undefined {
  const url = nonEmpty(environment.SCRIBA_ALERT_CHANNEL_URL);
  const secret = nonEmpty(environment.SCRIBA_ALERT_CHANNEL_SECRET);
  if (url === undefined && secret === undefined) {
    log("канал предупреждений владельцу не настроен — тишина в записи только в журнале");
    return undefined;
  }
  if (url === undefined || secret === undefined) {
    throw new Error(
      "SCRIBA_ALERT_CHANNEL_URL и SCRIBA_ALERT_CHANNEL_SECRET задаются только вместе",
    );
  }
  return channelAlert({ url, secret });
}

const LAST_HOUR = 23;

/**
 * Продление входа и слежение за ним (#1140): включается вместе со входом аккаунта бота.
 */
function loginKeepalive(
  environment: Environment,
  alertOwner: ((text: string) => Promise<void>) | undefined,
): NonNullable<ConstructorParameters<typeof Orchestrator>[0]["loginKeepalive"]> | undefined {
  const stateFile = nonEmpty(environment.SCRIBA_GOOGLE_STATE_FILE);
  if (stateFile === undefined) return undefined;
  const probeHour = positive(environment, "SCRIBA_LOGIN_PROBE_HOUR", 6);
  if (probeHour > LAST_HOUR) {
    throw new Error(`SCRIBA_LOGIN_PROBE_HOUR — час 0–23, получено ${String(probeHour)}`);
  }
  const file =
    nonEmpty(environment.SCRIBA_LOGIN_STATUS_FILE) ??
    path.join(path.dirname(stateFile), "login-status.json");
  const watch = new LoginWatch({
    file,
    log,
    language: nonEmpty(environment.SCRIBA_ALERT_LANGUAGE) ?? "en",
    ...(alertOwner !== undefined && { send: alertOwner }),
  });
  return { stateFile, watch, probeHour };
}

async function main(environment: Environment): Promise<void> {
  const swarmUrl = required(environment, "SCRIBA_SWARM_URL");
  const token = required(environment, "SCRIBA_BOT_TOKEN");
  const version = positive(environment, "SCRIBA_BOT_VERSION", 0);
  const signalSecret = required(environment, "SCRIBA_SIGNAL_SECRET");
  if (signalSecret.length < 32)
    throw new Error("SCRIBA_SIGNAL_SECRET must contain at least 32 characters");
  const signalPort = positive(environment, "SCRIBA_SIGNAL_PORT", 8091);
  if (signalPort < 1 || signalPort > 65_535) throw new Error("SCRIBA_SIGNAL_PORT must be 1–65535");
  // Нотиса за человека — по пропуску его встречи (T165); общий токен сервер за человека не принимает.
  const notifierFor = (onBehalfOf: number, grant: string): Notifier =>
    new JournaledNotifier(new NoticeClient({ baseUrl: swarmUrl, token: grant, onBehalfOf }), log);

  const account = accountCopies(environment);
  const alertOwner = ownerAlert(environment);
  const keepalive = loginKeepalive(environment, alertOwner);
  const runLogDirectory = nonEmpty(environment.SCRIBA_RUN_LOG_DIR);
  const runLogs =
    runLogDirectory === undefined ? undefined : new RunLogs({ directory: runLogDirectory, log });
  runLogs?.prune();
  const engine = new DockerodeEngine(undefined, nonEmpty(environment.SCRIBA_MEETING_NETWORK_POOL));
  const project = nonEmpty(environment.SCRIBA_PROJECT) ?? "scriba";
  const image = required(environment, "SCRIBA_IMAGE");
  const containerSwarmUrl = nonEmpty(environment.SCRIBA_CONTAINER_SWARM_URL) ?? swarmUrl;
  const apiNetwork = nonEmpty(environment.SCRIBA_API_NETWORK);
  const egress = new DockerMeetingEgress({
    engine,
    project,
    image,
    swarmUrl: containerSwarmUrl,
    ...(apiNetwork !== undefined && { apiNetwork }),
    extraTargets: (environment.SCRIBA_EGRESS_EXTRA ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== ""),
    log,
  });
  const orchestrator = new Orchestrator({
    engine,
    egress,
    project,
    image,
    leaseDirectory: required(environment, "SCRIBA_LEASE_HOST_DIR"),
    swarmUrl: containerSwarmUrl,
    token,
    version,
    notifierFor,
    log,
    extraEnv: extraEnvironment(environment),
    maxMeetings: positive(environment, "SCRIBA_MAX_MEETINGS", DEFAULT_MAX_MEETINGS),
    limits: containerLimits(environment),
    ...(account !== undefined && { account }),
    ...(runLogs !== undefined && { runLogs }),
    ...(alertOwner !== undefined && { alertOwner }),
    ...(account !== undefined && keepalive !== undefined && { loginKeepalive: keepalive }),
  });
  const trigger = inviteTriggerFor({
    swarmUrl,
    token,
    version,
    startForMeeting: async (joinUrl, platform, onBehalfOf, invite) =>
      orchestrator.startForMeeting(joinUrl, platform, onBehalfOf, invite),
    whenExited: async (id) => orchestrator.whenExited(id),
    notifierFor,
    log,
  });

  const calendar = calendarTriggerFor({
    swarmUrl,
    token,
    version,
    startForMeeting: async (joinUrl, platform, onBehalfOf, event) =>
      orchestrator.startForMeeting(joinUrl, platform, onBehalfOf, event),
    notifierFor,
    log,
  });

  const recovery = uploadRecoveryService(
    new DockerRecoveryRunner({ project, image, swarmUrl: containerSwarmUrl, token, log }),
    log,
  );

  await orchestrator.init();
  let signals: Awaited<ReturnType<typeof signalServer>>;
  try {
    await orchestrator.startLoginKeepalive();
    signals = await signalServer({
      secret: signalSecret,
      host: nonEmpty(environment.SCRIBA_SIGNAL_HOST) ?? "0.0.0.0",
      port: signalPort,
      log,
      dispatch: async (signal) => {
        await (signal.kind === "invite"
          ? trigger.dispatch(signal.id)
          : calendar.dispatch(signal.id));
      },
    });
  } catch (error) {
    orchestrator.close();
    throw error;
  }
  recovery.start();
  log(
    `служба запущена: приглашения и календарные задания принимаются внутренними сигналами на порту ${String(signalPort)}`,
  );

  const shutdown = async (signal: string): Promise<void> => {
    log(`${signal}: перестаю принимать сигналы; идущие встречи не трогаю — поводок их отпустит`);
    await Promise.all([signals.close(), recovery.close()]);
    orchestrator.close();
    // eslint-disable-next-line unicorn/no-process-exit -- служба и есть CLI
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void shutdown(signal);
    });
  }
}

try {
  await main(process.env);
} catch (error) {
  log(`СЛУЖБА НЕ ЗАПУСТИЛАСЬ: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

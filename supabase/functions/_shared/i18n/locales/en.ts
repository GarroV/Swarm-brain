// Английский — запасной язык и образец набора ключей: остальные словари обязаны иметь тот же
// набор (i18n.test.ts). Ключи плоские, `область.имя`; подстановки — `{имя}`, значение вставляется
// как есть и повторно не разбирается. Новый текст для человека заводится здесь и в каждом словаре.
// Разметка текстов Telegram — HTML (parse_mode: "HTML"): допустимы <b>, <i>, <code>.
export const meta = { code: "en", name: "English", dir: "ltr", intl: "en-US" } as const;

export const messages = {
  // Бот стоит у двери (профиль: door.waitSeconds), его не впустили. Просит впустить, называет встречу,
  // предупреждает, что напомнит ещё один раз и уйдёт.
  "notice.door_waiting":
    "<b>{title}</b>: {bot} has been waiting at the door for {door_wait} seconds and nobody has let it in yet. Please admit it now — if it's still stuck, {bot} will remind you once more and then leave without recording.",
  // Тот самый единственный повтор, через door.repeatSeconds профиля. Обязан сказать: это последнее напоминание,
  // бот уходит, встреча записана НЕ будет — если запись нужна, записывайте сами.
  "notice.door_waiting_last":
    "<b>{title}</b>: this is {bot}'s last reminder — it still hasn't been let in and is leaving now. The meeting will not be recorded; if you need a recording, please make one yourself.",
  // Хост отклонил вход. Ждать нечего, запись не идёт.
  "notice.door_denied":
    "<b>{title}</b>: the host declined {bot}'s request to join. There's nothing to wait for — the meeting will not be recorded.",
  // Meet показал «You can't join this video call» ещё до лобби. Никто вход не отклонял: так
  // Google отвечает гостю без аккаунта, когда доступ встречи — «Trusted» (по умолчанию в
  // рабочем домене), и ровно так же — на неверную ссылку. Говорим обе причины и что сделать.
  "notice.door_blocked":
    "<b>{title}</b>: Google Meet didn't let {bot} in: it showed \"You can't join this video call\" before the waiting room, so nobody even saw a request to join. Usually this means the meeting only admits people with an account from your organization, and {bot} joins as a guest without one. To record this meeting, set Host controls → Meeting access to <b>Open</b> and invite {bot} again; otherwise it will be able to join once it has its own account. If access is already Open, check the meeting link. The meeting will not be recorded.",
  // Контур.Толк, комната закрыта для внешних участников (D040): бот заходит гостем, без
  // аккаунта Контура, поэтому если комната не открыта для гостей — его не пускает. Бот
  // перезагружает страницу и ждёт guest_wait минут, потом уходит.
  "notice.guest_access_closed":
    "<b>{title}</b>: {bot} couldn't get into the Kontur.Talk room: it's closed to external participants (guests). {bot} waited {guest_wait} minutes for it to open and left. To record, turn on access for external participants in the room settings and invite {bot} again. If access is already on, check the link — Kontur.Talk shows the same page for a room that doesn't exist. The meeting will not be recorded.",
  // Контур.Толк, комната закрыта для гостей: ранний «стук» в момент, когда бот это увидел. Он идёт
  // всем, кто принял встречу, — кто в звонке, тот и откроет доступ. Коротко: что не так и что сделать.
  // Итоговое guest_access_closed придёт, только если не открыли.
  "notice.guest_access_waiting":
    "{bot} can't join the Kontur.Talk meeting <b>{title}</b>: it is closed to external participants.",
  // Страница прямо говорит, что встречи нет: неверный код или встреча уже закончилась.
  "notice.meeting_unavailable":
    "<b>{title}</b>: Google Meet says this meeting doesn't exist or has already ended, so {bot} had nowhere to join. Check the meeting link — if the meeting was moved to a new link, invite {bot} with that one. The meeting will not be recorded.",
  // Сохранённый вход аккаунта бота не действует: Google показал страницу входа или попросил
  // подтвердить, что это он. Организатор встречи тут ни при чём — войти заново должен тот, кто
  // ведёт аккаунт бота; пароль бот не вводит и не хранит.
  "notice.account_signin_required":
    "<b>{title}</b>: {bot} couldn't get to the meeting: Google asked it to sign in to its Google account again (the saved sign-in expired or Google wants to confirm it). This isn't about the meeting's settings — whoever runs {bot} needs to sign the bot in again, then invite it once more. The meeting will not be recorded.",
  // На входе капча. Бот её не проходит по устройству, ждать бесполезно.
  "notice.captcha":
    "<b>{title}</b>: {bot} hit a captcha at the door and can't solve it as a device. Waiting won't help — the meeting will not be recorded.",
  // В приглашении нет распознаваемой ссылки на звонок — бот не пошёл никуда.
  // Человеку стоит подсказать: добавить ссылку в приглашение.
  "notice.no_conference_link":
    "<b>{title}</b>: {bot} found no recognizable call link in the invite, so it didn't join anything. Add a direct link to the invite and it will find the meeting next time.",
  // Не удалось определить владельца встречи. Бот НЕ заходит намеренно: запись без владельца
  // не попадёт ни в чью очередь вычитки (принцип приватности).
  "notice.no_owner":
    "<b>{title}</b>: {bot} couldn't determine who owns this meeting and deliberately skipped it. A recording with no owner would never reach anyone's review queue, so none is made.",
  // Бот в звонке, но звука нет: запись не начата. Лучше сказать о тишине, чем записать тишину.
  "notice.no_audio":
    "<b>{title}</b>: {bot} joined but heard no audio at all, so it never started recording. Better to say so than hand you a recording full of silence.",
  // Запись сделана, но не доехала в Swarm (сеть, токен). Сама она в очередь вычитки не придёт.
  "notice.recording_lost":
    "<b>{title}</b>: {bot} recorded this meeting, but the recording never reached Swarm — likely a network or token issue. It won't appear in the review queue on its own.",
  // Контейнер бота умер посреди встречи: записанное до этого момента может быть неполным.
  "notice.container_died":
    "<b>{title}</b>: {bot}'s container crashed partway through the meeting. Whatever was recorded up to that point survived, but the recording may be incomplete.",
  // Не смог зайти по иной причине. Причина придёт отдельной строкой (detail обязателен).
  "notice.join_failed":
    "<b>{title}</b>: {bot} could not join for a reason that doesn't fit the usual cases, so no recording was made. See the details below.",
  "notice.bot_silent":
    "⚠️ <b>{title}</b>: {bot} stopped responding in the middle of the meeting — it was recording and then went silent, most likely its container crashed. The recording may be incomplete or missing; check the meeting in Swarm.",
  "notice.no_title": "untitled meeting",
  "notice.detail_label": "Details:",
  "setup.desktop": "Open Swarm → Settings → Claude Desktop and copy the installation command for Terminal on your Mac.",
  "setup.recorder": "Open Swarm → Settings → bumblebee and copy the installation command for Terminal on your Mac.",
  "setup.keys":
    "Keys for Claude Desktop and bumblebee are issued only on the web after signing in with Touch ID: Swarm → Settings → Claude Desktop or bumblebee. Existing keys keep working.",
  "setup.desktopRevoked":
    "Token revoked. Claude access is disabled. Get a new key and installation command in Swarm → Settings → Claude Desktop.",
  "setup.recorderRevoked":
    "bumblebee token revoked. Get a new key and installation command in Swarm → Settings → bumblebee.",
  "setup.recorderExpiry":
    "Your bumblebee token expires in {days} days. To keep recording, open Swarm → Settings → bumblebee, issue a new key and reinstall using the provided command.",
  "setup.connectClaude":
    "Claude Desktop on Mac: Swarm → Settings → Claude Desktop → copy the installation command and run it in Terminal. Once connected, create Projects → New Project and paste the instructions from /claude into Instructions.\n\nclaude.ai connector: Settings → Connectors → Add custom connector → URL {mcpUrl} → Authentication → Bearer token. This requires a personal MCP token, not an installation command. Manage keys in Swarm → Settings → Claude Desktop.\n\nIf the key is revoked or expired, issue a new one in the same settings section and update the connection.",
  "setup.noIdentity":
    "Identity is unavailable: the connector has no token. Open Swarm → Settings → Claude Desktop and update the connection.",
  "setup.expiredAgent":
    "Token expired — issue a new one in Swarm → Settings → bumblebee or Claude Desktop, depending on the application.",
  "project.definition":
    "Archive a board project and its subprojects by id from get_projects. They disappear from the board; tasks and their project links are preserved. Delete tasks separately only when explicitly requested. Sprint spaces are a different entity (archive_sprint_space).",
  "project.id": "Full project UUID from get_projects",
  "project.invalidId": "A full project UUID from get_projects is required.",
  "project.notFound": "Project not found or unavailable in your workspace.",
  "project.privateChildren": "The project has subprojects you cannot see; their authors must archive them first.",
  "project.failed":
    "Could not archive the project. No successful result was confirmed; check the project before retrying.",
  "project.archived": "✅ Project and its subprojects archived. Tasks and their project links are preserved.",
  "keyhealth.workspace_alert":
    "The AI key for workspace «{workspace}» has stopped working. Update it: Settings → Workspace.",
  "keyhealth.server_alert":
    "The shared AI key has stopped working ({reason}). Workspaces without their own key are not being processed right now.",
  "keyhealth.server_reason.rejected": "key rejected",
  "keyhealth.server_reason.quota": "out of funds or quota",
  "keyhealth.server_reason.errors": "requests keep failing",
  "sprint.reason.carry_over": "Carry-over",
  "sprint.reason.check": "Check",
  "sprint.reason.check_with_status": "Check — {status}",
  "sprint.reason.status.ok": "on track",
  "sprint.reason.status.risk": "at risk",
  "sprint.reason.status.problem": "problem",
  "sprint.reason.work_plan": "Work plan",
} as const;

# Контроль подключений и личные уведомления владельцу (deliverable140)

Основа установлена aa30569e (PR1421/1422), CONNECTION_HEALTH_ENABLED=on.
Сохранение/очередь проверены; реальный private receipt подтвердил доставку30.12.2026.
Восстановление OpenAI не подтверждено. Следующий описанный budget-dedup follow-up
требует миграцию20261230190000 до функций; установка фиксируется отдельно от source.

## Охват и доказательства

Инвентарь строится из `workspaces`, `allowed_markets`, `workspace_text_provider` и
существующих resolver-функций ключей. Список стран не дублируется: уведомление
называет максимум два пространства без списка стран. Это область настройки пространства,
а не вывод о местонахождении пользователя или стране биллинга провайдера.
Credential identifiers, ключи и их digest не попадают в сообщения.

Поддержаны OpenAI (текст, STT, embeddings) и Anthropic (текст), ключи пространства
и сервера. Источник и пространство наследуются из того же async-контекста, что
учёт расхода; явная подпись запроса уточняет контекст. Неидентифицированный
workspace-источник без пространства не объединяется с серверным.
Officina, Google, Granola и Read.ai этим AI-key механизмом не проверяются.

Рабочий результат фиксируется через `externalFetch` после ограниченных повторов.
Отмена вызывающим не считается аварией. Для OpenAI валидный завершённый JSON с
текстом/tool calls или STT-текстом подтверждает соответствующую capability;
для Anthropic сначала проходят нормализация и продуктовая проверка ответа.
HTTP 200 и начало SSE сами по себе не подтверждают завершённую генерацию:
в таком случае evidence остаётся limited. Embeddings подтверждает только
корректный вектор; recovery-probe и backlog остаются у139, второй генерации нет.

GET models проверяет только приём ключа/API-доступ, никогда баланс, генерацию или
доступ к выбранной модели. Успех снимает только соответствующий auth/network/5xx/
rate-limit инцидент endpoint auth; quota и инциденты генерации им не снимаются.
Автоматических платных health probes нет. Ручной повтор embeddings использует
существующий authenticated maintenance handler и source job, без второй генерации,
с тем же gate/lease и15минутным ограничением раннего повтора:
[контракт139](embedding-recovery.md). Новый экран/API не добавлен.

## Состояние, периодичность и доставка

`embedding_incidents` расширяется полями provider/capability/evidence/relations и
служебным состоянием уведомления. Строки140 имеют отдельный префикс scope и
внутреннюю credential identity. Сам ключ, last4 и digest не попадают в сообщения.
Смена ключа создаёт другую область: успех нового ключа не закрывает старый инцидент.
Capability сохраняет свой reason/evidence независимо от других функций. Бюджетный
инцидент и доставка определяются отдельным контрактом ниже. Row lock и запись в
outbox в одной транзакции защищают постановку от параллельных workers и перезапусков.

### Общий budget incident и совместимость

`20261230190000_budget_incident_notifications.sql` создаёт service-role-only/RLS
`connection_budget_incidents`: budget_scope, provider/source/group_id, affected_scopes,
started_at/next_check_at, active/known, generation/event_id и notice_scope. Внутренний
budget_scope вычисляется из фактической credential, source, tenant для workspace-key
и явно переданных OpenAI project/organization headers. Без подтверждённого project
связь ограничена конкретным соединением. Независимые ключи, tenant и явные billing
partitions не объединяются. Hash прежних capability scopes без partition сохранён.
`embedding_incidents.budget_scope` связывает отдельные capability rows; очередь139
и её CAS/lease/version/vector-space не изменяются.

Порт `observeProviderResult(..., deferDelivery=false)` сохранён. Это разрешение
попытаться доставить, а не обход readiness. SQL RPC `note_connection_health` сохраняет
прежние11 аргументов и добавляет optional p_budget_scope/p_related_scopes/p_review_at/
p_budget_texts. Сначала блокируется budget row, затем capability. Старые quota rows
принимаются как known только через scopes той же фактической credential; первое
новое наблюдение не вызывает тревогу о давно известном ограничении. Дальнейшая STT
quota после embeddings обновляет affected scopes, без новой owner аварии.

Новый действительный budget failure создаёт один event/generation. Только его
notice_scope может завершить deferred readiness; auth tick и другая capability этого
не делают. GET models остаётся limited и не закрывает budget incident. Recovery
возможен после подтверждённых результатов всех затронутых capability/gate; частичный
успех не снимает общий outage. После полного recovery следующий отказ создаёт новую
generation. Нормализованный quota сам по себе не доказывает общий billing project.

Review для enforced monthly limit — начало следующего календарного месяца UTC,
не обещание reset. Известный139 review сохраняется при принятии старого состояния.
Другие quota review используют6ч; это статус ожидания, не новый платный probe.
Нейтральные RU/EN dictionaries объясняют сохранность материалов, начало и следующий
review. Язык берётся из действующего profile/user language, при его отсутствии —
текущий RU default non-demo продукта; неизвестная явная locale использует English.
Даты форматируются Intl в UTC непосредственно перед отправкой; служебные health_dates
не передаются Telegram.

Почасовой `granola_poll` вызывает `runProductMaintenance`: один существующий tick,
никакого нового cron/daemon. Страница до20 пространств, до20 scope probes за проход,
последовательные probes,
GET models до10с; после15с новые probes не начинаются. Время HTTP-части до25с,
плюс работа БД и одна попытка уведомления до10с. Курсор и probe leases durable;
повторный probe той же credential допускается через1ч плюс случайные0–5мин.
При большом числе пространств или медленных запросах полный обход занимает
несколько тиков; это не гарантия проверки каждого подключения каждый час.
Серверная credential объединяет пространства в один scope/event; SQL-инвентарь
всех подходящих legacy/OpenAI либо allowlisted Anthropic отношений даёт полный
агрегат независимо от текущей страницы. Отключённые отношения исключаются.

Намеренное отключение/удаление фиксируется как configuration без provider alert и
без обращения к ключу. Для обязательного active-подключения missing/unreadable
создают отдельный понятный инцидент. Удаление legacy OpenAI при включённом140
ставит `workspaces.openai_key_disabled`: отсутствие ключа больше не включает
серверный fallback; повторное сохранение своего ключа снимает запрет. Настройки
явного text primary/reserve сохраняют прежнюю политику без cross-tenant fallback.

Владелец определяется существующей `SUPERADMIN_TELEGRAM_ID` идентичностью.
SQL требует `allowed_users.telegram_chat_id = telegram_id > 0`, то есть привязанный
личный маршрут; группы, ADMIN_CHAT_ID и прочие администраторы не используются.
Нет привязки — event остаётся undeliverable в outbox без попытки отправки; после
появления подтверждённой привязки transport проверяет актуальность заново, а не
выпускает накопленные старые тревоги. События сохраняются для audit отдельно.
Для legacy positive owner account старые receipts без bot provenance недостаточны.
После установки владелец открывает `https://t.me/swarm_brain_bot?start=owner_health`
и нажимает Start. Текущий authenticated webhook принимает только private inbound
от канонического владельца, прошедшего whitelist, и записывает явную route в его
текущем tenant. Cron, группа, другой sender/identity и отсутствующий доступ route
не подтверждают. Эта команда молча подтверждает маршрут, не отправляя сообщение;
первое подтверждение хранится в telegram_private_confirmed_at. Уже принятый текущим
transport личный receipt также доказывает маршрут; одного совпадения чисел мало.
Реальная доставка30.12 подтвердила маршрут, отдельный искусственный тест отменён.

Перед claim проверяются current event/generation, known ongoing incident, private
binding и его время. Событие старше15мин либо созданное до первого подтверждения
маршрута архивируется с health_resolution=stale_or_known_incident. Тот же event
после recovery/новой generation не отправляется как свежая авария. Миграция сохраняет
старые unsent quota events как known_incident_retained: sent_at не подделывается,
payload/event/hold marker остаются. Retained11/12 не переотправлять: они являются
историческими недоставленными наблюдениями известного incident, не новой очередью
уведомлений. Sent receipt13 сохраняется неизменным.

Доставка — существующий `telegram_outbox` и `sendTelegramCall`, отдельный kind
`connection_health_owner`. Для технической тревоги действует немедленная попытка
после рабочего результата, без комендантского часа; отдельная транспортная ветка
существующего минутного `scriba-push-delivery` подхватывает очередь, даже когда нет
meeting/calendar signals. Она вызывает `/scriba-dispatch?action=owner-health` с
прежним внутренним `X-Scriba-Signal-Secret`, обрабатывает до4 событий и после20с
не начинает новую отправку (финальная попытка до10с, итого до30с плюс БД).
Ни inventory, ни provider probes в минутной ветке нет. Обычный drain этот kind
пропускает. SQL claim общий с inline sender и допускает одну попытку:
если отправка оборвалась/исход неизвестен, запись архивируется с безопасной
причиной и не отправляется повторно вслепую. Это исключает повторную попытку,
но не обещает доставку при сетевой неопределённости; нужен разбор archived записи.
Фактический reserve outcome — succeeded/failed/disabled/unknown, без обещаний о
резерве на основании настройки. Primary-отказ сохраняется немедленно, его единственный
outbox event ждёт результата резерва; готовый исход обновляет ту же неотправленную
запись. Если обработка оборвалась, через3мин следующий transport tick может забрать
её с честным unknown. RU/EN шаблоны, неизвестный язык → English.
Raw provider body, почта, встречи и credential identifiers в шаблоны не входят.

### Контракт задержки транспорта

В исходном83fe80bc inline sender уже вызывался в рабочем запросе, но при его
пропуске/обрыве резервный drain был только почасовым и не имел минутной гарантии.
Теперь cadence транспорта отделён от detection: существующая регистрация
`scriba-push-delivery` в миграции `20261128010000` задаёт `* * * * *`;
миграция `20261229190000` расширяет её tick и не создаёт новый cron/daemon.

При исправных scheduler/БД/pg_net/Telegram и без очереди впереди: готовое событие
имеет inline-возможность сразу после enqueue, отправка ограничена10с; при
пропущенном inline ближайший минутный tick даёт возможность менее чем через60с,
завершение bounded drain — не позднее90с от готовности плюс накладные задержки
scheduler/pg_net/БД. Для оборванного reserve-pending eligibility наступает ровно
через180с от enqueue; ближайшая минутная возможность — менее чем через240с,
завершение попытки — в пределах270с плюс те же накладные задержки.

Очередь впереди добавляет тики: не более4 событий за проход и ограничение времени
могут уменьшить фактический batch. Поэтому глобальный максимум без ограничения
backlog и доступности внешних служб не заявляется. Нет private binding, scheduler
остановлен либо результат отправки ambiguous — гарантии сообщения нет; состояние
остаётся queued/undeliverable либо archived, без слепой повторной отправки.
Это границы попытки доставки/Telegram acceptance, не времени прочтения человеком.
Detection неиспользуемого ключа остаётся почасовым обходом по20 пространств и
может занимать несколько часов; рабочий отказ фиксируется независимо от обхода.
Установленный минутный cron active с прежней auth; реальная доставка подтверждена
receipt. Будущая доступность scheduler/Telegram не гарантируется этим наблюдением.

## Проверка и выпуск

Адресные проверки: `deno test --allow-env --allow-read` с `key-health.test.ts`,
`text-fetch.test.ts`, `external-fetch.test.ts`, `telegram-outbox.test.ts`;
`bash scripts/test-connection-health` создаёт отдельную synthetic DB на
документированном MUSPELHEIM test-контуре через `stand_ssh_psql` и удаляет её
через EXIT trap. Общая БД стенда и production не мигрируются этим тестом.

Основа уже включает миграции `20261229170000_connection_health.sql`
и `20261229190000_owner_health_delivery_tick.sql` поверх базы139, функции со всеми
потребителями `_shared`, включая `scriba-dispatch`, и действующий bot transport.
Личный маршрут подтверждён, `CONNECTION_HEALTH_ENABLED=on`.
Флаг одновременно переключает старые прямые model/key/embedding notices на owner
outbox; состояние и recovery gate139 продолжают работать. Применять миграцию до
кода/флага. Сначала проверить ограниченный synthetic runtime-flow, затем разрешить
реальные probes/рассылки. Нового scheduler нет: подтвердить существующий
`scriba-push-delivery` active с cadence `* * * * *` и прежний внутренний transport,
а также часовой tick для provider detection. Budget-dedup follow-up: scoped backup,
миграция20261230190000, затем все consumers изменённого shared через штатные
ACT1/2/3/source/migration gates. Ни новых probes, ни тестовых отправок для него нет.

Адресная проверка этой транспортной правки: `deno test
supabase/functions/_shared/key-health-delivery.test.ts` (fake clock, inline и
ближайший минутный tick, pending180с, batch/time budget, общий claim, ambiguous
без повтора); `bash scripts/test-owner-health-delivery` — отдельная synthetic DB,
10 SQL-проверок eligibility и claim, cleanup через EXIT trap, без старого31/25 набора.

Откат уведомлений: `CONNECTION_HEALTH_ENABLED=off` возвращает старые отправители;
это также возвращает legacy resolver-политику, поэтому до отката проверить
`openai_key_disabled` и отдельно согласовать возможность серверного расхода.
Не удалять инциденты/outbox ради отката. Они входят в обычный backup БД; restore
выполняется вместе с БД по действующей инструкции, без отдельного хранилища.
Единый пакет139+140 включает [backlog, recovery, проверки и rollback](embedding-recovery.md).
Адресная budget проверка: `budget-health.test.ts` вместе с health/delivery/route
тестами —17 mocks; `bash scripts/test-budget-health` —20 SQL assertions в собственной
synthetic DB с cleanup. Покрыты late binding, принятие legacy quota, STT после
embedding failure, разные keys/tenant/project, partial recovery, readiness и
stale claim. Общая БД стенда и реальные provider calls не используются.

Rollback budget follow-up: сохранить таблицу и health_resolution/audit, не снимать
hold и не сбрасывать claim. Возврат к aa30569e возобновит старую quota notification
семантику, поэтому предпочтительно исправление вперёд. Для совместимого возврата
старого SQL требуется отдельная migration с прежними note/claim definitions из
20261229170000; обратный SQL не выполнять автоматически и новые данные не удалять.

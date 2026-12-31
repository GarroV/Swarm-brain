# Несколько подключений ИИ (задача152)

Администрирование → своё пространство → Ключ: произвольный список OpenAI/Anthropic.
Каждое подключение имеет название, модель, функции, приоритет и отдельное включение. Карточки компактно свёрнуты; название, модель, приоритет и включение видны сразу.
Меньший приоритет вызывается раньше; при равенстве порядок стабилен по UUID.
Новый ключ сохраняется выключенным, включение — явный выбор администратора.
Save/replace/check/delete действуют на одну строку. Readback содержит только last4,
source и состояние проверки; моделей GET не доказывает доступную генерацию.
Обычный администратор управляет своим пространством, мастер — любым.

## Хранение и совместимость

Миграция `20261230120000_workspace_ai_connections.sql` добавляет service-role-only
`workspace_ai_policy` и `workspace_ai_connections`. Наличие policy, включая пустой список,
запрещает неявное наследование сервера. До миграции и в пространствах без policy
действует существующий legacy/server canary путь. Сохранение первого подключения
явно прекращает наследование в этом пространстве. Старые mutation routes для
managed-пространства возвращают409, чтобы старый клиент не правил затенённые slots.

Миграция сохраняет прежние disable/delete и выключенный резерв. Импортированные
подключения ссылаются на прежнюю `workspace_secrets` через `legacy_kind`, без копий
ciphertext или изменения AAD. Секреты старого OpenAI разделяют текст, STT и embeddings:
удаление ссылки удаляет исходный секрет лишь после последней ссылки. Замена создаёт
собственный AES-GCM envelope с AAD `group_id:connection:UUID` и versioned secret-box.
Импортированный legacy OpenAI сохраняет поведение WORKSPACE_OWN_KEYS=off.
Смена модели/приоритета не заменяет ключ. Старые envelopes читаются своей версией и при обращении перешифровываются активной через CAS revision+key_version; это не меняет credential identity, cooldown или incident. Ротация учитывает оба vault в docs/DEPLOY.md. При переезде человека policy, connections,
секреты и opt-out остаются в исходном workspace; копирования в другой tenant нет.

## Маршрутизация

`ai-connections.ts` — vault/manifest adapter и чистая eligibility policy;
`ai-connection-router.ts` — bounded provider computation, `external-fetch.ts` —
общая точка для текста, STT, embeddings; `text-fetch.ts` сохраняет прежний контракт.
Срок всех попыток общий, берётся из timeoutMs вызывающего, попыток не более8;
одно соединение вызывается не более одного раза. Отключённые, неподходящие по
capability и cooldown строки пропускаются. Порядок может быть
OpenAI1 → OpenAI2 → Anthropic1 или иным явным порядком.

Auth401, quota402/429, rate429 и network/5xx допускают переход. Ошибки запроса,
прав403 и safety/invalid-result не воспроизводятся. Auth/quota cooldown —1час,
rate —1минута, network/provider —15секунд. Проверка `/models` не снимает
cooldown генерации. Успех подтверждается содержимым ответа, STT text или валидным
вектором; факт попытки/смены ключа не закрывает incident. Для начатого SSE нет
повторного вызова и автоматического recovery по HTTP headers. Прежние внешние model fallback/бот retry для managed manifest отключены, чтобы не запускать список второй раз. Tools выполняются
вызывающим после ответа; transport их не вызывает и не повторяет business writes.
Anthropic Messages нормализуются существующим адаптером; SSE отдаётся после
валидации всего native ответа. В model_usage пишутся фактические provider/model,
key_source и connection_id. Upstream error bodies наружу не возвращаются.

Embeddings разрешены только OpenAI, `text-embedding-3-small`, прежнее пространство1536;
STT — OpenAI `whisper-1`. Для этих функций выделяются отдельные строки с одной
capability, чтобы модель текста не меняла векторы. Миграция не трогает139 jobs,
monthly pause, incident scopes или lease. Gate получает фактический credential и
прежний source/tenant: его hash не содержит нового UUID. Новый независимый ключ
имеет отдельное состояние; успешный другой ключ не снимает старый incident.
Одинаковый provider не доказывает общий billing project. Notification budget
coalescing и late-binding revalidation принадлежат исправлению140 и сохраняют
его контракт. Health tick перечисляет enabled manifest вместо устаревших slots. Финальный observeProviderResult использует прежний guarded delivery port; auth и другая capability не выпускают deferred notice_scope140.

Нет ключей/все отказали: возвращается безопасный provider_unavailable/последний
тип отказа, storage и durable embedding jobs продолжают прежний deferred flow.
Новый provider adapter требует явного capability/endpoint/identity контракта.
Третий серверный уровень сейчас unavailable: Officina async STT требует отдельной
Swarm service identity; общего chat/vision/vector API не подтверждено.

## API

GET/PUT/DELETE `/admin/workspaces/:id/ai-connections`;
POST `/admin/workspaces/:id/ai-connections/check`.
PUT: id для изменения, label/provider/model/capabilities/priority/enabled, key
только при создании/замене. Provider существующей строки неизменяем.
DELETE/check: `{id}`. ID всегда фильтруется вместе с авторизованным workspace.
Ответ: managed, connections (только публичные поля), storage_available, defaults.
Нет новых env secrets, endpoint настройки или клиентских grants.

## Проверка, выпуск и откат

Целевые synthetic тесты: `ai-connections.test.ts`, прежние text-fetch/workspace-keys/
text-provider. `bash scripts/test-ai-connections` создаёт отдельную временную БД
на документированном MUSPELHEIM stand, проверяет migration/disable/права и удаляет БД.
Никаких реальных ключей, генераций или человеческих сообщений.
Headless browser fixture: miniapp/e2e/ai-connections.mjs, собранный miniapp/out,
Chrome for Testing и полностью перехваченные API/static requests; stand на Mac
не запускается. Скриншоты остаются во внутренней reports/task152.

Пакет установлен31.12.2026 как `eef048b9` (PR #1424), с явным разрешением дневного
выпуска и сохранением ACT/source/migration gates. Применена только миграция152;
517 runtime TS совпали с revision, веб подтверждён тем же SHA. Legacy vault/selection,
holds11/12/13, monthly pause и acceptance job сохранены. Policy/connections на момент
приёмки —0: это установленная схема и интерфейс, а не настроенный рабочий резерв.

Положительный runtime admin CRUD/readback не проверен: отсутствует разрешённый
owner/test web-admin auth context или штатный authenticated operator product route.
Прежние synthetic CRUD/tenant/права проверены отдельно; фактические RLS/схема,
health200 и отказ anonymous401 подтверждены после установки. Live generation и
восстановление embeddings не подтверждены. При появлении штатной сессии: GET списка,
проверка запрета чужого tenant и CRUD в отдельном разрешённом test workspace без
изменения реальных slots; затем отдельное подтверждение фактического provider outcome.
Не извлекать env/JWT/cookies и не создавать impersonated owner session ради проверки.

Для следующего выпуска после отдельного разрешения:
сохранить budget-fix140 из main `fc8a39fb` (PR #1423), повторно сверить runtime hashes и migration ledger,
сделать штатный backup БД, миграция → весь затронутый shared consumer closure → UI.
Не заменять весь runtime checkout; bootstrap main/hello сохраняются отдельно.
До выпуска проверить safe branch/preview и CI для точного head.

Откат UI безопасен при сохранении нового backend (старые записи получают409).
Откат backend без согласованного преобразования manifest опасен: старый код
игнорирует policy и может восстановить серверное наследование. Поэтому rollback
по умолчанию — исправление вперёд либо восстановление согласованного backup после
остановки AI consumers; таблицы/ключи/versions не удалять механически. Обычный backup
БД должен включать обе новые таблицы и прежний vault; secret-box keyring хранится
отдельно штатным защищённым способом.

Подтверждение кандидата30.12.2026: 61целевой тест ключей/text/API,9проверок139
и6проверок короткой транскрибации прошли (пересечения наборов не считаются повторным
охватом); synthetic remote migration, build, i18n gate и headless desktop/phone
с добавлением OpenAI3 прошли. Live provider generation и production выпуск не
выполнялись. Ветка включает fix140 из main `fc8a39fb` (PR #1423); миграцию
`20261230190000_budget_incident_notifications.sql`, уже установленную отдельным выпуском140,
не применять повторно: ledger определяет только оставшуюся миграцию152. Совместимый observe port сохранён; shared ai-providers не изменялся.

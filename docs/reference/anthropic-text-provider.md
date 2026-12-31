# Текстовый провайдер пространства

Для кандидата задачи152 основной контракт — [несколько подключений](multiple-ai-connections.md).
Ниже описан совместимый legacy путь для пространств без workspace_ai_policy.

Администрирование → пространство → ключ AI: настройте основной OpenAI и отдельный резерв Anthropic,
модели и API-ключи. Резерв включается отдельной кнопкой. Администратор меняет только своё пространство,
мастер-администратор — любое. Общий серверный ключ через экран не читается
и не заменяется. Anthropic API не равен подписке Claude Pro или входу в браузере.

Сохранение делает только GET /v1/models (10 секунд, без перенаправлений), затем
сохраняет зашифрованный ключ. Проверка повторяет read-only запрос. Статус
«API принял ключ» не подтверждает баланс, генерацию или доступность модели.
Экран содержит только последние четыре символа и дату проверки. Модель можно
изменить без повторного ввода ключа; для замены внесите новый ключ.

По умолчанию Anthropic — claude-haiku-5-5, OpenAI — gpt-4o-mini.
Каталог и цены проверены 28.12.2026:
[модели](https://platform.claude.com/docs/en/models/overview),
[Haiku](https://platform.claude.com/docs/en/models/haiku-5-5/overview),
[стоимость](https://platform.claude.com/docs/en/about-claude/pricing).
Модель задаётся явно; неизвестная цена — unknown/null, не ноль.
Haiku: USD 0.10/0.50 за миллион входных/выходных токенов до 100000 входных
токенов, выше — 0.50/2.50; cache read 0.01 либо 0.05. Cache creation учитывается
отдельными токенами, денежная оценка при нём пока unknown: адаптер не включает
prompt caching и не определяет длительность записи кэша.

Текстовые этапы задач, тезисов, метаданных, web/MCP/bot assistant, chat,
описание уже поддерживаемых изображений и tool loops используют основной OpenAI; при network/timeout, 401/402/429 или 5xx до начала ответа выполняется один запрос к явно включённому Anthropic. Успех, ошибки запроса/прав и отказ безопасности не переключают канал. Включённый резерв ограничивает primary attempts одним; уже отданный стрим и выполненные tools не воспроизводятся.
Anthropic получает нативный Messages-запрос с system, text/image/tool blocks.
JSON-schema переводится в output_config.format; object mode сохраняет
существующую продуктовую валидацию. Отказ, пустой ответ и усечение — ошибка.
Sonnet 5.6, Opus 5.6 и Fable 5.2 используют auto вместо required tools с проверкой
наличия tool call; named forced tool получает явный отказ. Haiku поддерживает
forced tools. SSE-контракт веба сохранён: Anthropic-ответ сначала полностью
проверяется, затем отдаётся одним текстовым SSE-кадром. Посимвольной доставки нет.

Распознавание аудио и embeddings остаются на существующем OpenAI-подключении,
независимо от выбора текста: Anthropic не предоставляет соответствующий API.
Недоступность OpenAI на этих этапах остаётся отдельным отказом. Для голосовой
задачи сохраняется штатное поведение: распознанный текст остаётся заголовком,
если последующий текстовый parse недоступен.

Удаление primary отключает текстовую генерацию; удаление reserve отключает и удаляет резерв. Серверный ключ сам не включается.
Секрет Anthropic удаляется; OpenAI сохраняется для аудио и embeddings. Возврат
к legacy — отдельное подтверждённое действие. В legacy может использоваться
прежний ключ пространства OpenAI, при отсутствии — OPENAI_API_KEY, как раньше.
Выбор с отсутствующим, нечитаемым или отклонённым ключом не переключает провайдера.
Ошибки: auth, quota, rate_limit, provider, network, key_missing, key_unreadable,
provider_disabled. OpenAI project_spend_limit_exceeded относится к quota.
Upstream error bodies не возвращаются клиенту. Проверки ключа не шлют уведомлений.
В model_usage сохраняются provider/model/key_source/group_id и input/output/cache
токены; здоровье выбранного ключа видно в карточке настройки.

## API и хранение

GET/PUT/DELETE /admin/workspaces/:id/text-provider;
POST /admin/workspaces/:id/text-provider/check. Права: прежние admin gate и
canManageWorkspace. GET возвращает primary/reserve/reserve_enabled. PUT принимает
channel (primary/reserve), model, key и enabled для резерва. key необязателен
при сохранённом подключении; смена enabled ключ не заменяет. DELETE/check требуют
body {channel}. Primary legacy требует provider:legacy и confirm_server_key:true.
Readback каждого канала: provider/model/source/last4/checked_at/check_status/
storage_available/defaults/capabilities. Ключ не возвращается.

Выбор — workspace_text_provider. Секрет — прежняя workspace_secrets, kind
anthropic/openai, AES-GCM AAD group_id:kind, versioned envelope из secret-box.
RLS без клиентских политик, доступ только service_role. Новых env-секретов нет:
используются WORKSPACE_SECRETS_KEY и его версии. Миграция не меняет существующие
OpenAI ciphertext, AAD и права. WORKSPACE_OWN_KEYS управляет только прежней
OpenAI-механикой; явный выбор текста от него не меняется.

## Выпуск и откат

Production/merge требуют отдельного разрешения и ночного окна. Сначала
20261228180000_workspace_text_provider.sql, затем изменённые edge-файлы кандидата
с проверкой хешей runtime-основания, затем совместимая сборка miniapp.
Не заменять runtime старым checkout целиком. Отсутствие выбора сохраняет прежний
путь; до миграции настройка недоступна, вызовы без выбора работают по legacy.

Откат UI не требует удаления данных. Старый backend игнорирует Anthropic-выбор
и может использовать OpenAI: перед таким откатом необходимо явно согласовать
возврат затронутых пространств в legacy либо оставить backend до исправления.
Новые таблицы/колонки сохраняются, секреты и encryption versions не менять.

Целевые проверки: text-provider.test.ts, text-fetch.test.ts, прежние
workspace-keys/model-usage, frontend textProviderApi и i18n. Данные синтетические,
HTTP provider заменён стабом. Live generation требует отдельно разрешённого
тестового ключа; models check не является live-приёмкой генерации.

## Резерв серверного основного ключа и canary

Основной OPENAI_API_KEY может использовать серверный резерв, независимо от наличия
workspace OpenAI key. Для серверного резерва оператор через штатный защищённый
канал задаёт в functions.env следующие slots (значения секретов в чат не передаются):

- ANTHROPIC_API_KEY — выделенный ключ проекта;
- ANTHROPIC_RESERVE_MODEL — claude-haiku-5-5 по умолчанию;
- ANTHROPIC_RESERVE_ENABLED — on только после явного включения;
- ANTHROPIC_RESERVE_GROUP_IDS — список уже подтверждённых UUID пространств canary.

Без on и конкретного allowlist серверный резерв выключен. Сначала включается
только подтверждённый owner scope. Серверный резерв применим только при фактическом
primary source=server и отсутствии явной строки настройки этого пространства.
Любое сохранение tenant-настройки, disable или delete создаёт явное исключение;
после удаления серверный резерв сам не возвращается. Workspace-ключ Anthropic
приоритетен только если его резерв явно enabled. Серверные ключи/last4 не выдаются
обычным администраторам. Карточка показывает source=server без секрета; отключение
создаёт собственный opt-out. Управление серверными slots доступно только оператору,
не обычному workspace-admin. Изменение env — отдельный штатный env-reload с тем же
activity gate; наличие ключа не является подтверждением live generation.

Для ручного workspace-ключа: веб → администрирование → пространства → выбранное
пространство → вкладка ключа AI → резерв Anthropic. Сохраните ключ, затем включите
резерв отдельной кнопкой. Обычный primary остаётся legacy/server, если не настроен
собственный OpenAI. Ключ каждого пространства шифруется в прежнем vault.

Officina STT до выдачи выделенной Swarm identity остаётся off. Core token с
files/jobs/transcript scopes сам по себе не подтверждает доступ через публичный
BFF: необходим отдельный поддерживаемый service route и enabled machine actor.
Личные профили и чужие ключи не являются таким доступом. OFFICINA_STT_GROUP_IDS
содержит только подтверждённые UUID Swarm, а не principal/scopes Officina.

При переезде пользователя настройки workspace_text_provider остаются в исходном
пространстве вместе с workspace_secrets; выбор/opt-out и ключи не копируются человеку
или целевому пространству. Реестр member-move проверяет наличие этого решения.

# Отложенная индексация OpenAI: пакет139+140

Сохранение встреч, тезисов, личных заметок, знаний и документов не зависит от
embeddings. Исходный материал сохраняется, индекс догоняет его после восстановления
провайдера. Основа установлена aa30569e (PR1421/1422). Реальная private запись
сохранена с одним durable job; quota review назначен на 01.01.2027 00:00 UTC.
Восстановление OpenAI и catch-up до фактического успешного vector не подтверждены.

## Входы и durable backlog

| Источник | Сохранение | Индекс |
| --- | --- | --- |
| Бот: заметки, фрагменты, правки тезисов | storage/handlers | entries trigger |
| Публикация/слияние встречи | meeting-publish/manual-meeting-merge | тот же trigger |
| Granola, Read.ai, личные заметки | прежние meetings/entries writers | при записи entries |
| MCP add/upload/update/reindex, web create/resummarize | entries | тот же trigger |
| Query search/ask | запрос не сохраняется | только немедленный вызов |

Все persistent vector writers runtime сходятся в entries.embedding. Отдельного
persistent task/segment vector writer нет; сегменты незавершённых встреч сохраняет
прежний processing flow. Anthropic text не заменяет embeddings. Лексические и
quick-search пути сохранены; semantic search/ask при outage может вернуть ошибку.

Миграция141000 от29.12.2026 создаёт service-only RLS таблицы embedding_jobs и
embedding_incidents. Job хранит source FK, tenant, UUID version, model, due time,
attempts и lease/token, без копии transcript. BEFORE trigger и deferred FK делают
source+enqueue атомарными. Изменение content/summary/countries/tenant/kind
инвалидирует vector/version и lease. Повтор неизменённого source сохраняет lease.
Архив отменяет job/lease и сохраняет прежний vector; существующие archive filters
поиска остаются обязательными. Unarchive неизменённого готового source не требует
повторной генерации; при отсутствующем vector создаёт новый job. Физическое удаление
каскадно. Person move следует entries;
credential incident остаётся при своём scope. Identity не выводится в сообщения/логи.

Claim использует SKIP LOCKED и90s lease. Completion блокирует сначала source,
потом job, проверяет tenant/version/token/expiry/live state. Сеть вне транзакции.
Результат идемпотентен; после crash возможен повтор оплаченного API запроса,
exactly-once billing не обещается. Завершённые jobs удаляются, закрытые incidents
очищаются reconcile через90дней; открытые остаются.

## Incident и восстановление

139 хранит recovery gate,140 получает тот же фактический ответ для capability health
и owner notification. Раздельные внутренние строки не создают второй генерации.
Monthly policy применяется только к project_spend_limit_exceeded: первое review —
начало следующего календарного месяца UTC, без гарантии reset. Один scope lease
допускает один запрос. Повтор quota после окна даёт6h backoff без новой тревоги.
Другие ошибки обновляют отдельный reason, retry15минут. Смена фактического ключа
создаёт новый scope после штатного15s key-cache, без наследования старого cooldown.

Только корректный конечный числовой vector1536 подтверждает recovery; этот же vector
применяется к source. Text/models GET success не закрывает embeddings. При включении
CONNECTION_HEALTH_ENABLED старые model/key/embedding отправители подавлены. Один
owner event сообщает сохранность content, начало и следующее review; повторный отказ
обновляет состояние без повторного event. Реальный success создаёт один recovery,
следующий отказ может создать новый incident. Budget-dedup миграция принимает старое
quota-состояние как известное только по scope, вычисленным из той же фактической
credential/source/tenant и явного request billing partition. Одинаковый provider или
reason не связывает независимые подключения. Capability health остаётся раздельным;
общий recovery требует фактического успеха всех затронутых функций, включая139 gate.
При включении140 старые key issues исключены из прежнего admin health response:
сохранённые legacy quota rows больше не показывают ложное «AI не работает».
Stalled-meeting status остаётся прежним; новая админская панель не добавляется.
Private binding, RU/EN dictionaries, unknown→EN, минутный transport и ambiguous
delivery описаны в [контроле подключений](connection-health.md).

## Scheduler, bounds и ручной повтор

MCP save-deferred сообщает «содержимое сохранено, индексация в очереди», без
утверждения о новом отказе модели. RU/EN-тексты в embeddingMessages; при отсутствии
языка вызывающего используется English fallback. Это текстовый результат сохранения,
не отдельная тревога и не повторный provider check.

Существующий hourly granola_poll вызывает runProductMaintenance. Processing freeze
останавливает embedding drain. Reconcile выбирает до100 live missing vectors без
jobs, исключая demo/пустой input. Anti-join jobs+готовых vectors служит checkpoint;
полной переиндексации нет. Input прежнего backfill: summary/content + specific
countries, до8000символов; personal_notes использует сами заметки вместо заголовка.
Модель text-embedding-3-small, размерность1536 и пространство не меняются.

Drain последовательный: до20 jobs/запросов, после45s новый job не начинается;
последний HTTP ограничен30s. Ошибка останавливает tenant в этом проходе, scope gate
останавливает все tenants общего server credential. Job due не дальше15минут,
поэтому смена ключа не застревает в месячном cooldown очереди.

Ручной повтор: существующий authenticated swarm-bot cron handler, body
`{granola_poll:true,embedding_recheck:true}`, прежний X-Cron-Secret. Он не обходит
freeze/CAS/lease; ранний повтор разрешён лишь через15минут от фактической проверки,
параллельные запросы coalesced. Без pending source job отдельной генерации нет.
Вызов также выполняет обычный Granola maintenance, поэтому допустим только как
согласованная эксплуатационная операция проекта. Нового экрана/API/daemon нет.

## Проверки и установка

Повторно используются139 evidence:40 focused mocks и30 real synthetic SQL assertions,
а также отдельные140 evidence из его commits. Интеграционная delta:
`deno test --allow-env --allow-read supabase/functions/_shared/embedding-transport.integration.test.ts`
и `bash scripts/test-embedding-recovery`. SQL script создаёт свою disposable DB на
документированном MUSPELHEIM test-контуре через существующий stand_ssh_psql, применяет
точные три миграции и проверяет manual lease/dedup/recovery/delivery. EXIT trap
удаляет только свою БД. Providers, реальные сообщения и материалы не используются.

Единый пакет: миграции20261229141000 →20261229170000 →20261229190000, затем functions
со всеми consumers изменённых _shared (включая swarm-bot/api/mcp, meeting-claim/process,
read-ai-webhook, scriba-dispatch), затем включение140.
Consumers сверять по dependency graph точного release commit. Подтвердить existing
hourly tick и минутный scriba-push-delivery с прежним private transport и private
binding владельца. Проверить разрешённый synthetic flow и counts pending/expired/
recovered без чтения source content, identity или payload. Основа уже установлена
по отдельному разрешению с ACT/source/migration gates; очередь принята на одной
реальной private технической записи. Доставка подтверждена реальным receipt,
дополнительного тестового сообщения не требуется. Budget-dedup follow-up устанавливается
после миграции20261230190000; подробности в [контроле подключений](connection-health.md).

## Backup и rollback

Тестовая изоляция: model/demo guard выполняется до health store. Тесты140 восстанавливают
environment после каждого case. Исторический migration contract проверяется без139
trigger только в rolled-back synthetic транзакции; production trigger и assertions
не ослабляются. Это не операторский способ обхода индексации.

Jobs/incidents/outbox входят в обычный backup PostgreSQL; restore вместе с entries
и схемой. При откате сохранить backlog. Выключение140 возвращает legacy отправителей
и resolver semantics: предварительно проверить openai_key_disabled, чтобы не вернуть
неоговорённый server fallback. Полный rollback — согласованный откат functions и
удаление trigger entries_embedding_outbox отдельной одобренной миграцией; новые
таблицы не удалять. Это возвращает quota-зависимые writers и старый backfill без CAS,
поэтому при продолжающемся outage предпочтительно исправление вперёд. Повторная
установка139 восстановит missing jobs bounded reconciliation.

# Шлюз раскатки на своём сервере

Канон скрипта шлюза — [`gate.sh`](gate.sh). Живая копия лежит на сервере в
`/opt/swarm-deploy/gate.sh`; правка здесь без копирования туда ничего не меняет (и наоборот —
правка на сервере мимо репозитория пропадёт при следующем обновлении). Контекст — issue #919
(перестройка CI после переезда прода на свой сервер 13.10.2026, #915). Как шлюз используется в
раскатке — [docs/DEPLOY.md](../../docs/DEPLOY.md), раздел «Прод — свой сервер».

## Лимиты памяти стека (#916)

Канон — решение владельца 13.10.2026 и комментарий в #916: `db`/`functions` — 2g,
`storage`/`imgproxy` — 512m, `auth`/`rest`/`api-gw` — 256m. Они должны сохраняться
в `docker-compose.swarm.yml`, иначе пересоздание контейнера потеряет ручную настройку.
Для всех семи служб `memswap_limit` равен `mem_limit`: это сохраняет политику
шести уже ограниченных контейнеров; у `functions` восстанавливаются 2g в обоих полях.
Равенство означает отсутствие доступного контейнеру swap, а не ещё один такой же объём
([Docker Compose: memswap_limit](https://docs.docker.com/reference/compose-file/services/#memswap_limit)).

`scripts/prepare-swarm-memory-limits.py` — stdlib-инструмент для **приватной локальной копии**:

```bash
python3 scripts/prepare-swarm-memory-limits.py private-copy.yml
python3 scripts/prepare-swarm-memory-limits.py prepare private-copy.yml candidate.yml
python3 scripts/prepare-swarm-memory-limits.py check candidate.yml
python3 scripts/test-prepare-swarm-memory-limits.py
```

Без команды выполняется только check: 0 — политика совпала, 1 — нужны изменения,
2 — вход/структура/выход не подходят. Вывод — JSON со статусом, фиксированным типом
ошибки и изменениями только семи разрешённых служб; содержимое/пути не печатаются.
Prepare создаёт отдельный **новый** файл 0600, исходник не меняет; существующий путь,
включая симлинк, не перезаписывает. При ошибке валидации кандидат не создаётся.

Это узкий line-parser: один обычный блок `services:`, имена служб с отступом 2 пробела,
поля служб с 4; обязательны все семь целевых служб. Дубли, табы, неоднозначные заголовки,
merge-ключи и неподдерживаемые значения memory отклоняются. Многострочные quoted/flow/block
значения намеренно не поддерживаются: физическая строка внутри такого значения не должна
выглядеть как отдельный memory-ключ. Даже валидный YAML вне этого подмножества отклоняется.
Только два memory-поля
в целевых службах добавляются/меняют значение; прочие байты, комментарии, вложенные
поля и значения с Compose `!reset`/`!override` сохраняются. Полноценную проверку YAML/Compose
инструмент не заменяет.

До применения оператор проверяет актуальный хеш исходника, сохраняет приватный backup
и сравнивает `docker compose config --format json` до/после в памяти: вне memory-полей
изменений быть не должно. Обновление конфигурации и runtime — отдельное согласованное
действие с проверкой активности/результата. Инструмент ничего не выкладывает, не вызывает
Docker/SSH, не меняет контейнеры и не отправляет сообщения. Его фикстуры идут в CI без стенда.

## Что это

Прод Swarm — self-hosted Supabase на VPS Contabo (`/srv/swarm/supabase`). Раскатке нужны шесть
действий: выложить edge-функции, пересоздать рантайм после смены `functions.env`, посмотреть, какие миграции применены, накатить миграцию, залить
сборку рекордера в Storage, поставить или снять плашку и заморозку. Шлюз —
это ssh-пользователь `swarm-deploy`, у ключа которого **нет оболочки**: что бы клиент ни передал,
sshd запускает только `gate.sh`, а тот разрешает ровно эти команды (всё остальное — отказ):

| Команда (после `ssh swarm-deploy@host`) | stdin | Что делает |
|---|---|---|
| `functions` | tar.gz содержимого `supabase/functions` (корень архива — сам каталог функций) | сохраняет копию текущих функций, выкладывает **все** разом (rsync `--delete`, рантайм-роутер `main`, `hello`, `deno.jsonc` не трогает), **пересоздаёт** сервис `functions` (compose проекта `swarm`, `up -d --no-deps --force-recreate`), чтобы контейнер перечитал `functions.env`; если compose не сработал — предупреждает и делает `docker restart` (env тогда не перечитан), ждёт ответа пробы; печатает строку результата, ненулевой код при ошибке |
| `env-reload` | — | то же пересоздание сервиса `functions` без выкладки кода: после правки `/srv/swarm/supabase/functions.env` (`env_file` читается только при создании контейнера, #1032); ждёт ответа пробы, на провал печатает понятную причину и ненулевой код |
| `migrations-applied [names]` | — | без аргумента сохраняет прежний список версий; с `names` — только SELECT пар `версия<TAB>имя` существующего ledger, без его инициализации |
| `migrate <версия> <имя>` | SQL файла миграции | накат одной транзакцией вместе с записью в `supabase_migrations.schema_migrations`; повтор пропускается только при совпадении номера и имени, чужое имя или ошибка чтения ledger — отказ до SQL. Имя — `[a-z0-9_]` |
| `recorder-upload <сборка>` | zip рекордера (≤ 100 МБ, начинается с `PK\x03\x04`) | кладёт в Storage `swarm_drive/recorder/SwarmRecorder-<сборка>.zip` через API-шлюз `127.0.0.1:8400` с service-role ключом из `/srv/swarm/supabase/.env` (ключ в аргументы и вывод не попадает), **без перезаписи**: объект уже есть и совпадает по sha256 — «уже загружен», код 0; отличается — отказ. Номер сборки — только цифры. Печатает `sha256`; после заливки сам перечитывает объект и сверяет сумму |
| `activity` | — | только чтение, без аргументов: строки TSV `recording<TAB>N`, `processing<TAB>N`, `processing_stalled<TAB>N` и `person<TAB>кто<TAB>что<TAB>сколько<TAB>ЧЧ:ММ` — рекордеры в записи (heartbeat свежее 3 мин), встречи в обработке (`processing_stalled` — из них без прогресса 15+ мин: `last_progress_at`, а если его нет — `created_at`; клиент без этой строки считает, что зависших нет), кто правил задачи/записи/комментарии за 10 мин. Читает `scripts/deploy-activity.sh` |
| `demo-reset` | — | `select public.demo_reset();` — сброс демо-воркспейса к эталону; кнопка «Демо-данные (руками)» (`seed-demo.yml`) |
| `maintenance announce <начало> <минут>` | необязательно: две строки своего текста — русский, английский (до 300 символов) | `public.maintenance_announce`: плашка, заморозка и уведомление в колокольчик одной транзакцией. Начало 0–1440, длительность 1–180 минут — только цифры |
| `maintenance cancel` / `status` | — | `public.maintenance_cancel()` — снять заморозку и свою плашку; `status` — строки `maintenance`, `deploy_notice` и число встреч в обработке |
| `maintenance notice <минут>` / `notice-off` / `notice-show` | для `notice` — те же две строки текста | плашка «скоро обновление» (строка `deploy_notice`, гаснет сама через 20 мин после срока), её снятие и показ |

Произвольного SQL шлюз не принимает: тексты запросов `maintenance` зашиты в `gate.sh`, аргументы — проверенные числа, текст уходит переменными psql. Telegram эта команда не трогает (только плашка в вебе и колокольчик). Решение — [docs/decisions/2026-10-16-maintenance-gate.md](../../docs/decisions/2026-10-16-maintenance-gate.md).

Клиентская сторона: `scripts/lib/swarm-server.sh` (`swarm_server <команда>`), `scripts/maintenance.sh`, `scripts/deploy-notice.sh`, `notice.yml`,
`scripts/deploy-window.sh go`, `scripts/migrate-server.sh`, `recorder-release.yml` (шаг заливки), composite-шаг
`.github/actions/swarm-deploy-ssh` (ключ из секретов CI).

## Как установлен

- Пользователь `swarm-deploy`, без пароля.
- `~swarm-deploy/.ssh/authorized_keys` — один ключ с принудительной командой:
  `command="sudo /opt/swarm-deploy/gate.sh",no-pty,… ssh-ed25519 AAAA… swarm-deploy`.
  Что клиент пытался выполнить, sshd кладёт в `SSH_ORIGINAL_COMMAND` — шлюз разбирает его сам.
- `/etc/sudoers.d/swarm-deploy`:
  ```
  Defaults:swarm-deploy env_keep += "SSH_ORIGINAL_COMMAND"
  swarm-deploy ALL=(root) NOPASSWD: /opt/swarm-deploy/gate.sh
  ```
  Без `env_keep` sudo выбросил бы `SSH_ORIGINAL_COMMAND`, и шлюз не узнал бы команду. NOPASSWD —
  только на `gate.sh`, больше ни на что.
- `/opt/swarm-deploy/gate.sh` — принадлежит root, не доступен пользователю на запись (иначе
  `sudo` превратился бы в повышение прав).
- Копии функций перед каждой выкладкой: `/var/backups/swarm-functions/functions-<время>.tgz`,
  хранится 10 последних.

Ключи: приватная часть — локально `~/Documents/workbench/private/swarm-deploy-key` и секрет
репозитория `SWARM_DEPLOY_SSH_KEY`; строка known_hosts сервера — секрет `SWARM_DEPLOY_KNOWN_HOSTS`.
Замена ключа: сгенерировать пару, заменить публичную часть в `authorized_keys` (сохранив
`command=…`), обновить оба места с приватной частью.

## Как обновить шлюз

1. Правка — здесь, в `deploy/server/gate.sh`, через обычный PR.
2. Положить на сервер от имени владельца сервера (у `swarm-deploy` прав на запись нет):
   ```bash
   scp deploy/server/gate.sh <админ>@95.111.249.216:/tmp/gate.sh
   ssh <админ>@95.111.249.216 'sudo install -o root -g root -m 0755 /tmp/gate.sh /opt/swarm-deploy/gate.sh && rm /tmp/gate.sh'
   ```
3. Проверить чтением: `ssh -i ~/Documents/workbench/private/swarm-deploy-key swarm-deploy@95.111.249.216 migrations-applied`
   (список версий) — или `make migrate-plan`.

Проверка команды `recorder-upload` без сервера — `scripts/test-gate.sh` (отказы и «не перезаписывать»
на подставном `curl`; `test-gate.sh porcha` ломает шлюз и требует, чтобы проверки покраснели; в CI — job
«Скрипты раскатки»). Шлюз после правки нужно **заново положить на сервер** (раздел выше).

### Переход на сверку номера и имени (#775)

**Сначала обновлённый шлюз, затем клиенты.** Оператор берёт `gate.sh` из точного проверенного
SHA зелёного PR и обновляет установленный файл по инструкции выше. Прежний вызов
`migrations-applied` остаётся совместимым. Чтением `migrations-applied names` оператор
проверяет новый формат (пары с табуляцией); полный ledger хранится приватно, не в PR/доске.
После этого можно вливать новые `migrate-server.sh` / `migrations-gate.sh` и проверять dry-run.

Старый шлюз может молча игнорировать аргумент `names` и вернуть только версии. Новый клиент
откажет с конкретной причиной обновить шлюз, до любой отправки SQL. Совпавший номер с другим
именем и два локальных файла одного номера блокируют всю пачку до первой записи. Ночной гейт
тоже блокирует такой релиз; `MIGRATIONS_OK` не обходит доказанный конфликт имён.
Автоматической правки старых SQL или строк ledger нет.
Новый вызов `migrate` требует непустое имя: иначе он создал бы строку, которую нельзя сверить.

Фикстуры: `scripts/test-migrate-names.sh` (реальный клиент и подставной SSH),
`scripts/test-migrations-gate.sh porcha` (план/ночной merge) и `scripts/test-gate.sh porcha`
(серверный пропуск и ошибка чтения). Накат SQL проверяется только на временных фикстурах;
эти проверки не накатывают миграции на общий стенд или production.

## Откат функций

Шлюз сам печатает команду отката, если рантайм не ответил после перезапуска. Вручную на сервере:

```bash
ls -1t /var/backups/swarm-functions/            # выбрать копию «до»
tar -xzf /var/backups/swarm-functions/functions-<время>.tgz -C /srv/swarm/supabase/volumes/functions
docker restart supabase-edge-functions
```

Обычный путь отката кода — `git revert` и раскатка как обычно. Миграции откатом шлюза не
снимаются: транзакция откатывается только при сбое самого наката.

## Main-router Edge Runtime

Канон установленного app-router, provenance и порядок сравнения/обновления —
[edge-runtime/README.md](edge-runtime/README.md) (#1129). Это отдельный host artifact;
команда `functions` шлюза его не устанавливает.

# swarm-files — файлы к задачам и вложения записей (VPS)

Хранилище байтов для файлов к задачам (#638) и, с 13.10.2026, для НОВЫХ вложений записей и скринов фидбека (реестр `storage_files`, `bucket='swarm-files'`; функции `swarm-api`, `swarm-bot`, `swarm-mcp` кладут их PUT-ом по подписанной ссылке, ключ `<uuid>_<имя>`, права проверяет `getFileSecure`). Старые вложения остаются в Supabase Storage. Почему здесь, а не в Supabase, —
[решение владельца](../docs/decisions/2026-09-30-task-files-on-muspelheim.md): экономия на
хранилище. С 28.12.2026 сервис работает на VPS рядом с самим Swarm (`/srv/swarm-files`, канон развёртывания — GarroV/vps-infra `projects/swarm-files/`), до этого жил на MUSPELHEIM и пропадал, когда тот спал или у него лежал Docker.

## Как устроено

```
браузер ──POST /tasks/:id/files──▶ swarm-api ── права (canViewTask), строка task_files: uploading
   │                                   │
   │◀──────── upload_url (подпись Ed25519, 15 мин, лимит = размер файла) ─┘
   │
   └──PUT байты──▶ api.swarm-team.app/swarm-files ──▶ Caddy (VPS) ──▶ swarm-files:8031 ──▶ /srv/swarm-files/data/<uuid>
   │
   └──POST …/complete──▶ swarm-api ──HEAD──▶ swarm-files: размер сошёлся → ready
```

- Сервис базы не знает и прав не проверяет — только подпись ссылки (`_shared/files-token.ts`).
  На сервере лежит лишь открытый ключ: утечка с сервера не даёт выпустить ни одной ссылки.
- Объект пишется один раз (повторный PUT — 409), больше лимита из ссылки — 413, и частичный
  файл не остаётся. Скачивание — с `nosniff` и `Content-Security-Policy: sandbox`: даже открытый
  в браузере файл не выполнит скрипт. В браузере открываются только PDF и картинки.
- Имя файла на диске — uuid; настоящее имя живёт в `task_files` и приходит в ссылке на скачивание.

## Раскатка (по «да» владельца, в окно 23:00–06:59)

Сервис живёт на VPS: `/srv/swarm-files` (`compose.yaml` из GarroV/vps-infra `projects/swarm-files/`,
`src/` — выгрузка `files/` и `supabase/functions/_shared/` из `main`, `data/` — файлы,
`state/files.env` — открытый ключ и разрешённые origins, вне git). Наружу он выходит путём
`/swarm-files/*` в `edge/sites/swarm.caddy` (vps-infra), своих портов у него нет.

1. Миграция `20260930090000_task_files.sql` и функция `swarm-api` — обычной ночной раскаткой.
2. Кнопка **«Ключ файлов задач»** (`files-signing-key.yml`) — пара ключей, закрытый уходит в
   секреты функций вместе с `FILES_BASE_URL`, открытый печатается в сводке прогона.
3. Открытый ключ — строкой `FILES_PUBLIC_KEY=` в `/srv/swarm-files/state/files.env` (права 600).
4. Новый код сервиса: `git archive origin/main files supabase/functions/_shared/files-token.ts
   supabase/functions/_shared/task-files.ts | ssh contabo "tar -xf - -C /srv/swarm-files/src"`,
   затем `ssh contabo "cd /srv/swarm-files && docker compose up -d --build"`.
5. Проверка: `https://api.swarm-team.app/swarm-files/health` отвечает 200 (её же смотрит утренняя
   сводка VPS).

`scripts/swarm-files.sh` управлял прежней установкой на MUSPELHEIM и для VPS не подходит.

Ротация ключа — шаги 2–3 заново и перезапуск контейнера: старые ссылки гаснут, когда сервер получит новый открытый ключ.

## Лимиты

`TASK_FILES_MAX_MB` (50) и `TASK_FILES_MAX_COUNT` (10) — в секретах функций. Сервис своего
лимита не держит: он берёт его из подписанной ссылки, поэтому правится одно место.

## Чего нет

- Отдельного бэкапа файлов нет и не нужно: с 28.12.2026 `/srv/swarm-files/data` входит в ночной бэкап VPS (vps-infra `backup/targets.conf`, restic на MUSPELHEIM). Инструменты из [BACKUP.md](BACKUP.md) (#652) рассчитаны на прежнюю установку на MUSPELHEIM.
- Физического удаления (у сервиса нет DELETE; удаление записи со вложением снимает строку реестра, байты остаются): «Убрать» архивирует строку, байты остаются на диске.

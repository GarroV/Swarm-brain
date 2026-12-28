#!/usr/bin/env bash
# Накопитель раскатки: что готово, но ещё не на проде.
#
# Зачем: раскатка на Swarm — отдельное действие с отдельным «да» владельца и в согласованное
# окно (решение 24.08.2026, docs/decisions/2026-08-24-deploy-window.md). Без списка «что
# накопилось» одобренное теряется, а неодобренное уезжает вместе с соседним пушем.
#
#   ./scripts/deploy-window.sh plan   — показать, что накопилось с прошлой раскатки
#   ./scripts/deploy-window.sh go     — раскатать edge-функции на свой сервер и передвинуть метку
#   ./scripts/deploy-window.sh init   — поставить метку на текущий HEAD (первый раз)
#
# Окно: 23:00–06:59 по Белграду, любой день. Вне окна `go` отказывается — обойти осознанно:
# ALLOW_DAYTIME_DEPLOY=1 ./scripts/deploy-window.sh go — только часы; остальные gates обязательны.
# FORCE=1 — прежний расширенный override (также люди в системе), не time-only путь.
#
# Куда катим: свой сервер (VPS Contabo), через шлюз по ssh — scripts/lib/swarm-server.sh,
# docs/DEPLOY.md, deploy/server/README.md. Нужен ключ раскатки (в CI его пишет шаг swarm-deploy-ssh).
set -euo pipefail

TAG=prod-deployed
REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO_ROOT"

die() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
head_() { printf '\n\033[1m%s\033[0m\n' "$*"; }

source_context() {
  head_ "Исходник раскатки"
  printf '  папка: %s\n  ветка: %s\n  HEAD: %s\n  метка: %s → HEAD\n' \
    "$REPO_ROOT" "$(git symbolic-ref --short -q HEAD || printf detached)" "$(git rev-parse HEAD)" "$TAG"
}

# #124: имя папки/ветки не доказывает состав релиза. Разрешён чистый HEAD свежего
# origin/main, в том числе detached SHA в отдельном worktree; основную копию не переключаем.
published_source() {
  [ -z "$(git status --porcelain)" ] || die "Исходник не подтверждён: рабочее дерево не чистое."
  git fetch --quiet --no-tags origin refs/heads/main:refs/remotes/origin/main \
    || die "Исходник не подтверждён: не удалось получить актуальный origin/main. Раскатки и сдвига метки нет."
  local current approved
  current=$(git rev-parse HEAD)
  approved=$(git rev-parse --verify refs/remotes/origin/main)
  [ "$current" = "$approved" ] \
    || die "Исходник не подтверждён: HEAD=$current, актуальный origin/main=$approved. Раскатки и сдвига метки нет."
}

base_ref() {
  git rev-parse -q --verify "refs/tags/$TAG" >/dev/null \
    || die "Метки $TAG нет. Первый раз: ./scripts/deploy-window.sh init (ставит её на текущий HEAD)."
  echo "$TAG"
}

# Гейт миграций (pending_migrations и др.) — общий с ночной автоматикой, см. scripts/lib/migrations-gate.sh.
# Зачем: до 25.09.2026 раскатка катила функции, не глядя на миграции, и код уезжал вперёд схемы
# (issue #509, случаи #494 и #508). Опаснее всего, что мину взрывает ЧУЖАЯ раскатка: достаточно
# влить такой PR в main, и ближайший ночной прогон по любому другому PR увезёт его функции вместе
# со своими. Коды pending_migrations: 0 — всё применено, 1 — есть неприменённые, 3 — проверить НЕЧЕМ.
# shellcheck source=lib/migrations-gate.sh
. "$REPO_ROOT/scripts/lib/migrations-gate.sh"

# Изменённые edge-функции. Правка в _shared/ тянет за собой всех её потребителей —
# иначе на проде окажется функция со старой копией общего модуля.
changed_functions() {
  local base=$1 direct queue seen consumers f bn importers
  direct=$(git diff --name-only "$base"..HEAD -- supabase/functions/ \
    | awk -F/ 'NF >= 4 && $3 != "_shared" {print $3}' | sort -u | grep -v '^_' || true)
  # Обход транзитивный: _shared → _shared → функция (issue #292). Изменённый history.ts
  # импортирует только _shared/tasks/db.ts, а уже его — swarm-api, swarm-bot, swarm-mcp; прежний
  # обход останавливался на первом шаге и печатал «функций нет».
  queue=$(git diff --name-only "$base"..HEAD -- supabase/functions/_shared/ \
    | grep -v '\.test\.ts$' || true)
  seen=$'\n'
  consumers=""
  while [ -n "$queue" ]; do
    f=$(printf '%s\n' "$queue" | head -1)
    queue=$(printf '%s\n' "$queue" | sed 1d)
    case "$seen" in *$'\n'"$f"$'\n'*) continue ;; esac
    seen+="$f"$'\n'
    bn=$(basename "$f")
    importers=$(grep -rl -- "$bn" supabase/functions --include='*.ts' 2>/dev/null \
      | grep -v '\.test\.ts$' || true)
    consumers+=$(printf '%s\n' "$importers" | awk -F/ 'NF >= 4 && $3 != "_shared" {print $3}')
    consumers+=$'\n'
    queue+=$'\n'$(printf '%s\n' "$importers" | awk -F/ '$3 == "_shared"')
    queue=$(printf '%s\n' "$queue" | sed '/^$/d')
  done
  printf '%s\n%s\n' "$direct" "$consumers" | sed '/^$/d' | sort -u
}

case "${1:-plan}" in
  init)
    source_context
    published_source
    git tag -f "$TAG" HEAD >/dev/null
    git push -f origin "refs/tags/$TAG" >/dev/null 2>&1 || echo "(метка локальная — пуш не прошёл)"
    echo "Метка $TAG стоит на $(git rev-parse --short HEAD). Дальше: ./scripts/deploy-window.sh plan"
    ;;

  plan|go)
    source_context
    [ "${1:-plan}" != "go" ] || published_source
    BASE=$(base_ref)
    FUNCS=$(changed_functions "$BASE")
    WEB=$(git diff --name-only "$BASE"..HEAD -- miniapp/ | wc -l | tr -d ' ')
    MIGR=$(git diff --name-only --diff-filter=A "$BASE"..HEAD -- supabase/migrations/ || true)
    REC=$(git diff --name-only "$BASE"..HEAD -- recorder/ | wc -l | tr -d ' ')
    COMMITS=$(git log --oneline "$BASE"..HEAD | wc -l | tr -d ' ')

    head_ "Накопилось с прошлой раскатки ($(git rev-parse --short "$BASE"), $COMMITS коммит(ов))"
    git log --oneline "$BASE"..HEAD | sed 's/^/  /'

    head_ "Edge-функции к раскатке"
    if [ -n "$FUNCS" ]; then
      echo "$FUNCS" | sed 's/^/  · /'
      echo "  (шлюз выкладывает ВСЕ функции разом из HEAD — идемпотентно; список — что изменилось с метки)"
    else
      echo "  (нет)"
    fi

    head_ "Веб (miniapp)"
    if [ "$WEB" -gt 0 ]; then
      echo "  $WEB файл(ов) — раскатается САМ при пуше в main (Cloudflare Pages), отдельной команды нет"
    else
      echo "  (нет)"
    fi

    head_ "Миграции БД"
    MIGR_PENDING=""
    MIGR_STATE=0
    if [ -n "$MIGR" ]; then
      echo "$MIGR" | sed 's/^/  · /'
      echo "  ⚠ накатывать вручную и НОЧЬЮ — тяжёлое идёт вне утреннего окна"
      MIGR_PENDING=$(pending_migrations "$MIGR") || MIGR_STATE=$?
      case "$MIGR_STATE" in
        0) echo "  ✅ на проде уже применены — функции можно катить" ;;
        1) echo "  ⛔ НЕ применены на проде:"; echo "$MIGR_PENDING" | sed 's/^/       · /' ;;
        *) echo "  ⚠ проверить нечем (нет ключа раскатки или сервер не ответил)" ;;
      esac
    else
      echo "  (нет)"
    fi

    head_ "Рекордер"
    [ "$REC" -gt 0 ] && echo "  $REC файл(ов) — отдельный runbook recorder/README.md (LATEST_BUILD)" || echo "  (нет)"

    [ "${1:-plan}" = "plan" ] && exit 0

    # ── go ──────────────────────────────────────────────────────────────────────
    # Окно — НОЧНОЕ (решение владельца 2026-08-27, docs/decisions/2026-08-27-deploy-at-night.md):
    # «катим апдейты всегда во внерабочее время. т.е. ночью». Утреннее 09:00–10:00 отменено.
    # Time-only operator path: no composition with flags that relax any other gate.
    case "${ALLOW_DAYTIME_DEPLOY:-0}" in 0|1) ;; *) die "ALLOW_DAYTIME_DEPLOY должен быть 0 или 1." ;; esac
    if [ "${ALLOW_DAYTIME_DEPLOY:-0}" = "1" ]; then
      [ "${FORCE:-0}" != "1" ] && [ "${SKIP_ACTIVITY_CHECK:-0}" != "1" ] && [ "${MIGRATIONS_OK:-0}" != "1" ] \
        || die "Time-only выпуск несовместим с FORCE, SKIP_ACTIVITY_CHECK и MIGRATIONS_OK."
    fi
    HOUR=$(TZ=Europe/Belgrade date +%H)
    if [ "$((10#$HOUR))" -lt 23 ] && [ "$((10#$HOUR))" -ge 7 ]; then
      [ "${FORCE:-0}" = "1" ] || [ "${ALLOW_DAYTIME_DEPLOY:-0}" = "1" ] || die "Сейчас $(TZ=Europe/Belgrade date '+%a %H:%M') по Белграду — вне окна раскатки (23:00–06:59).
Днём в Swarm работают, поэтому апдейты уезжают ночью.
Живой баг окно обгоняет — тогда: FORCE=1 ./scripts/deploy-window.sh go"
      echo; echo "⚠ Вне окна: явно разрешён дневной выпуск; остальные gates сохраняются."
    fi

    # Релиз без функций — нормальный случай: правка только веба уезжает САМА при мёрже в main
    # (Cloudflare Pages). Раскатывать нечего, но метку двинуть надо — иначе следующий plan
    # снова покажет эти коммиты, и в шуме потеряется то, что действительно ждёт раскатки.
    # Код вперёд схемы не пускаем: функция, которой нужна новая колонка, ответит 400 и
    # положит раздел у всей команды до утра (issue #509). FORCE здесь НЕ обходит — он про
    # окно и про людей в системе, а не про то, что база к этому коду не готова.
    if [ -n "$FUNCS" ] && [ "$MIGR_STATE" != "0" ]; then
      if [ "$MIGR_STATE" = "1" ]; then
        die "Раскатка отменена: в релизе есть миграции, которых НЕТ на проде:
$(echo "$MIGR_PENDING" | sed 's/^/  · /')
Функции ждут этих изменений схемы — уехав раньше, они начнут отвечать 400.
Сначала накатить миграции (кнопка «Накат миграций БД» в Actions или scripts/migrate-server.sh), потом раскатывать."
      fi
      [ "${MIGRATIONS_OK:-0}" = "1" ] || die "Раскатка отменена: в релизе есть миграции, а проверить их на проде НЕЧЕМ (причина выше).
Это НЕ значит «миграции не накатаны» — проверка просто не выполнилась.
Убедись сам, что схема на проде готова к этому коду, и запусти осознанно:
  MIGRATIONS_OK=1 ./scripts/deploy-window.sh go"
      echo "⚠ Проверить миграции нечем, но MIGRATIONS_OK=1 — раскатываю."
    fi

    # Последняя проверка непосредственно перед mutation (после проверки миграций).
    # Кто в проде прямо сейчас. Запись/обработка встречи — стоп без обхода окном: оборванный
    # кусок аудио это потерянная встреча. Люди в вебе — предупреждение (им прилетит reload).
    #
    # SKIP_ACTIVITY_CHECK — прежний ночной путь автоматики. Time-only запрещает этот флаг;
    # дневной оператор всегда выполняет реальную проверку без обхода ACT1/ACT2/ACT3.
    if [ "${SKIP_ACTIVITY_CHECK:-0}" = "1" ]; then
      head_ "Кто в проде"
      echo "  проверка пропущена: ночное окно (записи и людей нет), обработка тезисов durable"
      ACT=0
    else
    head_ "Кто в проде"
    ACT=0; ./scripts/deploy-activity.sh || ACT=$?
    if [ "$ACT" = "2" ]; then
      die "Раскатка отменена: идёт запись или обработка встречи. Это НЕ обходится FORCE.
Если обработка зависла (нет прогресса 15+ мин), см. подсказку выше: STALLED_PROCESSING_OK=1."
    elif [ "$ACT" = "3" ]; then
      # Не «идёт запись», а «неизвестно». Раньше оба случая говорили про запись встречи, и
      # человек ждал события, которого нет: в CI привязки к проду нет никогда (прод-ключ там не
      # держим, решение 2026-08-28), поэтому кнопка раскатки падала ВСЕГДА (issue #429).
      die "Проверить активность нечем — состояние прода неизвестно (причина выше).
Про запись встречи это НИЧЕГО не говорит: проверка просто не выполнилась.
Проверь сам (идёт ли запись, обрабатываются ли встречи, работает ли кто-то в вебе)
и запусти осознанно: кнопка раскатки → «Пропустить проверку кто в проде»."
    elif [ "$ACT" = "1" ]; then
      [ "${FORCE:-0}" = "1" ] || die "В системе кто-то работает — раскатка перезагрузит ему страницу.
Объяви обновление и подожди:  make notice MIN=15
Либо осознанно:               FORCE=1 ./scripts/deploy-window.sh go"
      echo "⚠ Люди в системе, но FORCE=1 — раскатываю."
    fi
    fi

    if [ -n "$FUNCS" ]; then
      head_ "Раскатка"
      # Весь каталог из HEAD одним архивом: шлюз кладёт его в рантайм, держит копию прежнего
      # состояния и перезапускает рантайм (~11 с). verify_jwt у self-hosted рантайма не включён.
      # Ошибка любой стороны конвейера (pipefail) валит раскатку: метку не двигаем.
      git archive --format=tar.gz --prefix= HEAD:supabase/functions | swarm_server functions
    elif [ "$WEB" -gt 0 ] || [ "$COMMITS" -gt 0 ]; then
      head_ "Edge-функций к раскатке нет"
      echo "  Веб уехал сам при мёрже в main (Cloudflare Pages) — двигаю только метку."
    else
      die "Нечего раскатывать и нечего отмечать: с прошлой раскатки ничего не менялось."
    fi

    # Плашка сделала свою работу — снимаем сразу, не дожидаясь `until`: люди не должны видеть
    # «скоро обновление» после того, как оно прошло.
    ./scripts/deploy-notice.sh off >/dev/null 2>&1 || echo "(объявление снять не удалось — оно погаснет само по until)"

    git tag -f "$TAG" HEAD >/dev/null
    if ! push_err=$(git push -f origin "refs/tags/$TAG" 2>&1 >/dev/null); then
      # Раскатка уже прошла; не запушенная метка — накопитель на другой машине будет врать (#943).
      echo "(метка осталась локальной — пуш отклонён; причина ниже; повторить: git push -f origin refs/tags/$TAG)"
      printf '%s\n' "$push_err" | sed 's/^/    /' >&2
    fi
    head_ "Готово. Метка $TAG → $(git rev-parse --short HEAD)"
    echo "Дальше по правилу: проверить на реальном окружении и отчитаться владельцу."
    ;;

  *) die "Использование: ./scripts/deploy-window.sh [plan|go|init]" ;;
esac

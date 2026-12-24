#!/usr/bin/env bash
# Сверка: веб на проде собран из текущего main?
#
# Зачем (GarroV/backlog#1614): Cloudflare Pages может молча не запустить сборку на вливание в
# main (13.11.2026 — два раза подряд). Функции и миграции при этом уже новые, а веб старый.
# «Влито в main» ≠ «веб обновлён», поэтому после раскатки запускай:
#
#   ./scripts/pages-check.sh            # сверить с origin/main
#   ./scripts/pages-check.sh <sha>      # сверить с конкретным коммитом
#
# Сайт отдаёт /version.json с коммитом сборки (miniapp/scripts/write-version.mjs). Нужен только
# curl, ключей Cloudflare не требуется. Код возврата: 0 — совпало, 1 — отстаёт или не отвечает.
# Сборка может ещё идти: Pages собирает 1–3 минуты, скрипт ждёт до WAIT секунд (по умолчанию 240).
# Если веб так и не догнал — пустой коммит в main перезапускает сборку (так починили 13.11.2026),
# но это пуш в main, то есть раскатка: только по «да» владельца и в окно.
set -euo pipefail

SITE="${SITE_URL:-https://swarm-team.app}"
WAIT="${WAIT:-240}"
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ $# -ge 1 ]; then
  want="$1"
else
  git fetch --quiet --no-tags origin refs/heads/main:refs/remotes/origin/main
  want=$(git rev-parse refs/remotes/origin/main)
fi

deadline=$(( $(date +%s) + WAIT ))
while :; do
  body=$(curl -fsS --max-time 20 "$SITE/version.json?t=$(date +%s)" 2>/dev/null || true)
  got=$(printf '%s' "$body" | grep -oE '"commit" *: *"([0-9a-f]{7,40}|unknown)"' | grep -oE '[0-9a-f]{7,40}|unknown' | head -1 || true)
  if [ -n "$got" ] && [ "$got" != unknown ] && { [[ "$want" == "$got"* ]] || [[ "$got" == "$want"* ]]; }; then
    echo "✅ веб на проде = ${got:0:10} (ждали ${want:0:10})"
    exit 0
  fi
  [ "$(date +%s)" -ge "$deadline" ] && break
  sleep 15
done

echo "❌ веб на проде: ${got:-нет version.json}; ждали ${want:0:10}." >&2
echo "   Pages мог не запустить сборку (случай 13.11.2026). Проверь дашборд Cloudflare Pages → swarm-brain." >&2
exit 1

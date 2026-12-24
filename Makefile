# Swarm Brain — пред-прод / деплой. Контуры: local (supabase start) → staging (MUSPELHEIM) → prod.
# Staging = self-hosted Supabase на домашнем сервере MUSPELHEIM (по Tailscale, приватно).
# См. docs/DEPLOY.md.

STAGING_FN := http://100.64.116.67:8020/functions/v1
PROD_FN    := https://api.swarm-team.app/functions/v1
MUSPEL     := muspelheim
SB         := C:/projects/swarm-staging
# Пароль staging-БД НЕ в git — читаем из ~/.swarm/staging_pgpw (git-ignored, вне репо).
# Инициализация (демо-дефолт Supabase для приватного staging): см. docs/DEPLOY.md.
STAGING_PGPW := $(shell cat $(HOME)/.swarm/staging_pgpw 2>/dev/null)

.PHONY: themes-walk help smoke-staging smoke-prod staging-sync-functions staging-migrate staging-psql staging-ps staging-up staging-down deploy-plan deploy migrate-plan migrate who notice notice-off freeze unfreeze freeze-status pages-check

check: ## Единый прогон проверок доски инициатив (формат, линт, типы, тесты, покрытие, мёртвый код, границы)
	@./scripts/check

# Тесты базы — явной командой, для тех, кто правит SQL: в pre-push их нет (решение 01.10.2026,
# #595/#693). Общий стенд на MUSPELHEIM один на все сессии — параллельный прогон соседа может
# окрасить твой; источник истины — CI. Обёртка печатает, на какой базе идут тесты.
test-db: ## Тесты базы (*.db.test.ts) — на контуре, который выберет scripts/with-local-db
	@./scripts/with-local-db sh -c 'deno test -A $$(find supabase/functions files -name "*.db.test.ts" | sort)'

themes-walk: ## Визуальный обход цветовых схем: ключевые экраны во всех схемах и режимах → reports/themes-live (или THEMES_LIVE_OUT=путь)
	@node miniapp/e2e/themes-walk.mjs

porcha: ## Порча: ломаем ядро нарочно и убеждаемся, что тесты краснеют (код + база)
	@./scripts/with-local-db ./scripts/porcha
	@./scripts/with-local-db ./scripts/porcha-sql

help:
	@echo "deploy-plan            — что готово, но НЕ раскатано (накопитель; ничего не меняет)"
	@echo "deploy                 — раскатать накопленное на свой сервер (окно 23:00–06:59 Белград; нужно «да» владельца)"
	@echo "migrate-plan           — какие миграции не применены на проде (ничего не меняет)"
	@echo "migrate                — накатить неприменённые миграции на прод (нужно «да» владельца; сначала миграции, потом deploy)"
	@echo "who                    — кто сейчас в проде (запись/обработка встречи = стоп; люди = предупреждение)"
	@echo "notice MIN=15          — объявить обновление: плашка в вебе с отсчётом (правка прод-данных!)"
	@echo "notice-off             — снять объявление вручную (deploy снимает его сам)"
	@echo "freeze MIN=30          — ЗАМОРОЗИТЬ: заглушка «идут работы», изменения не принимаются"
	@echo "unfreeze               — снять заморозку (она и сама гаснет по сроку)"
	@echo "freeze-status          — заморожено ли сейчас и до какого времени"
	@echo "smoke-staging          — смоук edge-функций на staging (MUSPELHEIM)"
	@echo "smoke-prod             — смоук edge-функций на проде"
	@echo "staging-sync-functions — залить supabase/functions на staging + рестарт edge-runtime"
	@echo "staging-migrate FILE=… — накатить SQL-файл на staging-БД (ON_ERROR_STOP)"
	@echo "staging-psql           — psql в staging-БД (ad-hoc, стдин)"
	@echo "staging-ps / -up / -down — статус/подъём/останов staging-стека"

smoke-staging:
	bash scripts/smoke.sh $(STAGING_FN)

smoke-prod:
	bash scripts/smoke.sh $(PROD_FN)

# Залить актуальные функции на staging (tar → scp → распаковка → рестарт edge-runtime).
staging-sync-functions:
	tar czf /tmp/swfns.tgz -C supabase/functions --exclude='.DS_Store' .
	scp /tmp/swfns.tgz $(MUSPEL):$(SB)/volumes/functions/swfns.tgz
	ssh $(MUSPEL) "powershell -NoProfile -Command \"cd $(SB)/volumes/functions; tar xzf swfns.tgz; Remove-Item swfns.tgz; docker restart supabase-edge-functions | Out-Null; Write-Output synced\""

# Накатить один SQL-файл на staging-БД. Пример: make staging-migrate FILE=supabase/migrations/2026...sql
staging-migrate:
	@test -n "$(FILE)" || (echo "нужно FILE=<путь к .sql>"; exit 1)
	@test -n "$(STAGING_PGPW)" || (echo "нет пароля staging-БД — положи в ~/.swarm/staging_pgpw (см. docs/DEPLOY.md)"; exit 1)
	cat $(FILE) | ssh $(MUSPEL) "docker exec -e PGPASSWORD=$(STAGING_PGPW) -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1"

# psql в staging-БД: echo "SELECT ..." | make staging-psql
staging-psql:
	@test -n "$(STAGING_PGPW)" || (echo "нет пароля staging-БД — положи в ~/.swarm/staging_pgpw (см. docs/DEPLOY.md)"; exit 1)
	ssh $(MUSPEL) "docker exec -e PGPASSWORD=$(STAGING_PGPW) -i supabase-db psql -U postgres -d postgres"

staging-ps:
	ssh $(MUSPEL) "powershell -NoProfile -Command \"cd $(SB); docker compose ps --format '{{.Name}}  {{.Status}}'\""

staging-up:
	ssh $(MUSPEL) "powershell -NoProfile -Command \"cd $(SB); docker compose up -d\""

staging-down:
	ssh $(MUSPEL) "powershell -NoProfile -Command \"cd $(SB); docker compose stop\""

# ── Раскатка на прод ──────────────────────────────────────────────────────────
# Раскатка — отдельное действие с отдельным «да» владельца и в согласованное окно
# (docs/decisions/2026-08-24-deploy-window.md). deploy-plan только показывает.
deploy-plan:
	@./scripts/deploy-window.sh plan

deploy:
	@./scripts/deploy-window.sh go

# Веб на проде собран из текущего main? (Pages может молча не запустить сборку, backlog#1614)
pages-check:
	@./scripts/pages-check.sh

# Миграции на свой сервер через шлюз (scripts/migrate-server.sh, docs/DEPLOY.md).
migrate-plan:
	@./scripts/migrate-server.sh --dry-run

migrate:
	@./scripts/migrate-server.sh

# Кто в проде прямо сейчас. Отдельная цель, потому что смотреть полезно и без раскатки.
who:
	@./scripts/deploy-activity.sh

notice:
	@./scripts/deploy-notice.sh set $(or $(MIN),15)

notice-off:
	@./scripts/deploy-notice.sh off

# Заморозка: в отличие от notice — не предупреждение, а отказ принимать изменения.
freeze:
	@LEAD_MIN=$(or $(LEAD),0) ./scripts/maintenance.sh freeze $(or $(MIN),30)

unfreeze:
	@./scripts/maintenance.sh unfreeze

freeze-status:
	@./scripts/maintenance.sh status

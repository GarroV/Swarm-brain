// Метка сборки веба: out/version.json с коммитом, из которого Cloudflare Pages собрал сайт.
//
// Зачем (GarroV/backlog#1614). 13.11.2026 Pages молча не запустил сборку на два вливания в main
// подряд: функции и миграции уже были новые, веб на проде отставал, и узнали об этом случайно.
// «Влито в main» не значит «веб обновлён», а снаружи отличить было нечем. Теперь сайт сам
// называет свой коммит, и `scripts/pages-check.sh` сверяет его с main.
//
// CF_PAGES_COMMIT_SHA задаёт Cloudflare Pages на сборке. Локально его нет — пишем "unknown":
// такая сборка на прод не уходит. Файл лежит вне `_next/static`, поэтому отпечаток service
// worker (sw-stamp.mjs) от него не зависит и вкладки на ровном месте не перезагружаются.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Тело version.json: только коммит (репозиторий публичный, секретов тут нет). */
export function versionPayload(env = process.env) {
  const sha = (env.CF_PAGES_COMMIT_SHA ?? "").trim();
  return { commit: /^[0-9a-f]{7,40}$/.test(sha) ? sha : "unknown" };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] ?? "out";
  const payload = versionPayload();
  writeFileSync(join(outDir, "version.json"), JSON.stringify(payload) + "\n", "utf8");
  console.log(`✅ ${outDir}/version.json: коммит ${payload.commit}`);
}

// Built static UI + real useful-link handlers against isolated rows on the remote Supabase test stand.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { connect, shutdown, BASE_URL } from "./lib.mjs";
import { installMobileFixture } from "./mobile-nav.fixture.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = process.env.SWARM_E2E_ARTIFACTS;
assert(artifacts, "Set SWARM_E2E_ARTIFACTS to an internal evidence directory");
fs.mkdirSync(artifacts, { recursive: true });
const child = spawn(path.join(repo, "scripts/with-local-db"), ["deno", "run", "-A", path.join(repo, "supabase/tests/useful-links-screen-backend.ts")], { cwd: repo, stdio: ["pipe", "pipe", "inherit"] });
const waiters = new Map();
let nextId = 0;
let readyResolve, readyReject;
const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
const done = new Promise((resolve) => child.once("exit", resolve));
child.on("exit", (code) => {
  readyReject(new Error(`Test transport exited: ${code}`));
  for (const waiter of waiters.values()) waiter.reject(new Error("Test transport exited"));
});
createInterface({ input: child.stdout }).on("line", (line) => {
  if (!line.startsWith("{")) return;
  const message = JSON.parse(line);
  if (message.ready) return readyResolve();
  const waiter = waiters.get(message.id);
  if (waiter) { waiters.delete(message.id); waiter.resolve(message); }
});
const invoke = (request) => new Promise((resolve, reject) => {
  const id = ++nextId;
  waiters.set(id, { resolve, reject });
  child.stdin.write(JSON.stringify({ id, url: request.url(), method: request.method(), body: request.postData() }) + "\n");
});
const out = path.join(repo, "miniapp/out");
const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
try {
  await ready;
  const { page, errors } = await connect({ width: 1440, height: 1000, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
  const handlers = [];
  const on = page.on.bind(page);
  page.on = (event, handler) => { if (event === "request") { handlers.push(handler); return page; } return on(event, handler); };
  await installMobileFixture(page);
  page.on = on;
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem("swarm-scheme", "swarm");
    localStorage.setItem("swarm-theme", "light");
  });
  page.on("request", async (req) => {
    if (req.isInterceptResolutionHandled()) return;
    const url = new URL(req.url());
    if (url.pathname.startsWith("/api/useful-links")) {
      const response = await invoke(req);
      return req.respond({ status: response.status, contentType: response.type ?? "application/json", body: Buffer.from(response.body, "base64") });
    }
    if (url.origin === new URL(BASE_URL).origin && !url.pathname.startsWith("/api/")) {
      let file = path.join(out, decodeURIComponent(url.pathname));
      if (url.pathname === "/") file = path.join(out, "index.html");
      if (!fs.existsSync(file) && fs.existsSync(file + ".html")) file += ".html";
      if (file.startsWith(out + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return req.respond({ status: 200, contentType: MIME[path.extname(file)] ?? "application/octet-stream", body: fs.readFileSync(file) });
      }
    }
    for (const handler of handlers) if (!req.isInterceptResolutionHandled()) await handler(req);
  });
  const text = (value) => `::-p-text(${value})`;
  const wait = (value) => page.waitForFunction((v) => document.body.textContent.includes(v), {}, value);
  const closed = () => page.waitForSelector('[data-slot="dialog-overlay"]', { hidden: true });
  await page.goto(BASE_URL + "?view=tools", { waitUntil: "networkidle2" });
  await page.click(text("Полезные ссылки"));
  await wait("Показатели доставки");
  await page.waitForFunction(() => [...document.querySelectorAll("article img")].every((img) => img.complete));
  await page.screenshot({ path: path.join(artifacts, "links-desktop-light.png"), fullPage: true });
  await page.click(text("Категория"));
  await page.type('[role="dialog"] input', "Финансы");
  await page.click(text("Создать категорию"));
  await wait("Здесь будут полезные ссылки");
  await closed();
  await page.click(text("Добавить ссылку"));
  await page.type('[role="dialog"] input[placeholder="Например, продажи по странам"]', "План бюджета");
  await page.type('[role="dialog"] input[inputmode="url"]', "https://sheets.example/budget");
  await page.type('[role="dialog"] textarea', "Тестовый бюджет команды");
  await page.screenshot({ path: path.join(artifacts, "links-add-dialog.png"), fullPage: true });
  await page.click(text("Сохранить ссылку"));
  await wait("План бюджета");
  await closed();
  await page.reload({ waitUntil: "networkidle2" });
  await wait("План бюджета");
  await page.type('input[type="search"]', "sheets.example");
  await page.waitForFunction(() => document.querySelectorAll("article").length === 1);
  await page.click('[aria-label="Изменить: План бюджета"]');
  await page.locator('[role="dialog"] input[placeholder="Например, продажи по странам"]').fill("Бюджет команды");
  await page.click(text("Сохранить ссылку"));
  await wait("Бюджет команды");
  await closed();
  await page.waitForSelector('[aria-label="Удалить: Бюджет команды"]');
  await page.click('[aria-label="Удалить: Бюджет команды"]');
  await page.click('[role="dialog"] button' + text("Удалить ссылку"));
  await wait("Ничего не найдено");
  await page.goto(BASE_URL + "?view=usefulLinks", { waitUntil: "networkidle2" });
  await wait("Показатели доставки");
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await wait("Показатели доставки");
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important}" });
  await page.waitForFunction(() => document.querySelectorAll("article").length === 3 && [...document.querySelectorAll("article img")].every((img) => img.complete));
  await page.screenshot({ path: path.join(artifacts, "links-mobile-light.png"), fullPage: true });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({ path: path.join(artifacts, "links-mobile-dark.png"), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const result = { checks: ["tools navigation", "create category", "create link", "reload persistence", "search address", "edit own link", "archive link", "desktop/mobile light/dark"], changedRoutes: "real route handlers and remote test DB", shellIdentity: "synthetic test profile", embedding: "deterministic test vector", console: errors };
  fs.writeFileSync(path.join(artifacts, "browser.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error);
  throw error;
} finally {
  await shutdown();
  child.stdin.end();
  await done;
}

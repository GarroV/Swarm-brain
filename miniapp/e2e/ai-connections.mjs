// Compiled app + browser fixture. Every request is intercepted; no stand or real account.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { CHROME, connect, DESKTOP, PHONE, shutdown } from "./lib.mjs";
import { installMobileFixture } from "./mobile-nav.fixture.mjs";
assert(CHROME.includes("Testing"), "Chrome for Testing required");
const out = resolve("out"), evidence = resolve("../reports/task152");
await mkdir(evidence, { recursive: true });
const connections = Array.from({ length: 3 }, (_, i) => ({
  id: `synthetic-${i}`,
  label: i < 2 ? `OpenAI ${i + 1}` : "Anthropic 1",
  provider: i < 2 ? "openai" : "anthropic",
  model: i < 2 ? "gpt-4o-mini" : "claude-haiku-5-5",
  capabilities: ["text", "vision", "tools"],
  priority: (i + 1) * 100,
  enabled: true,
  source: "workspace",
  last4: "1234",
  checked_at: null,
  check_status: "accepted",
}));
const writes = [];
try {
  const { page, errors } = await connect(DESKTOP);
  await page.evaluateOnNewDocument(() => {
    ServiceWorkerContainer.prototype.register = async () => ({
      update: async () => {},
    });
    sessionStorage.setItem("swarm_stack", JSON.stringify([{ view: "admin" }]));
  });
  await installMobileFixture(page, {
    staticResponse: async (req) => {
      const path = new URL(req.url()).pathname;
      if (path === "/js/telegram-web-app.js") {
        return req.respond({ contentType: "application/javascript", body: "" });
      }
      const file = resolve(out, path === "/" ? "index.html" : "." + path);
      if (!file.startsWith(out + "/")) return req.abort();
      try {
        await req.respond({
          contentType: ({
            ".html": "text/html",
            ".js": "application/javascript",
            ".css": "text/css",
            ".woff2": "font/woff2",
            ".json": "application/json",
            ".svg": "image/svg+xml",
          })[extname(file)] ?? "application/octet-stream",
          body: await readFile(file),
        });
      } catch {
        console.log("missing static", path);
        await req.respond({ status: 404, body: "" });
      }
    },
    apiResponse: (req) => {
      const path = new URL(req.url()).pathname, method = req.method();
      let value;
      if (path === "/api/admin/workspaces") {
        value = [{
          id: "fixture",
          name: "Fixture",
          member_count: 1,
          allowed_markets: ["RS"],
        }];
      } else if (path === "/api/admin/workspaces/fixture/stats") {
        value = {
          id: "fixture",
          name: "Fixture",
          window_days: 7,
          people: { total: 1, pending: 0, admins: 1, active: 0 },
          meetings: { home: 0, shared_in: 0 },
          entries: 0,
          tasks_open: 0,
          model_spend_usd: 0,
          recorder_bot: {
            configured: false,
            active: false,
            last_seen_at: null,
          },
        };
      } else if (
        path.startsWith("/api/admin/workspaces/fixture/ai-connections")
      ) {
        const body = req.postData() ? JSON.parse(req.postData()) : {};
        if (method !== "GET") {
          writes.push({ method, body });
          if (method === "PUT") {
            const old = connections.find((c) => c.id === body.id);
            if (old) Object.assign(old, body);
            else {connections.push({
                ...body,
                id: "new",
                source: "workspace",
                last4: "5678",
                check_status: "accepted",
              });}
          }
        }
        value = {
          managed: true,
          connections,
          storage_available: true,
          defaults: { openai: "gpt-4o-mini", anthropic: "claude-haiku-5-5" },
        };
      } else return false;
      void req.respond({
        contentType: "application/json",
        body: JSON.stringify(value),
      });
      return true;
    },
  });
  await page.goto("https://swarm-task152.invalid/", {
    waitUntil: "networkidle0",
  });
  console.log("loaded app");
  await page.waitForFunction(
    () => document.body.innerText.includes("Fixture"),
    { timeout: 5000 },
  );
  const clickText = async (text) => {
    await page.evaluate((text) => {
      const b = [...document.querySelectorAll("button")].find((e) =>
        e.textContent.trim() === text
      );
      if (!b) throw Error("missing " + text);
      b.click();
    }, text);
  };
  await clickText("Ключ");
  await page.waitForFunction(() =>
    document.body.innerText.includes("Подключения ИИ")
  );
  assert.equal(
    await page.$$eval(
      "form",
      (forms) =>
        forms.filter((f) => f.textContent.includes("Сохранить подключение"))
          .length,
    ),
    3,
  );
  await page.screenshot({
    path: join(evidence, "connections-desktop.png"),
    fullPage: true,
  });
  await page.setViewport(PHONE);
  await new Promise((r) => setTimeout(r, 300));
  await clickText("Ключ");
  await page.waitForFunction(() =>
    document.body.innerText.includes("Подключения ИИ")
  );
  await page.screenshot({
    path: join(evidence, "connections-phone.png"),
    fullPage: true,
  });
  assert(
    await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth + 1
    ),
    "horizontal overflow",
  );
  await clickText("Добавить подключение");
  const forms = await page.$$("form"), form = forms.at(-1);
  const inputs = await form.$$("input");
  await inputs[0].type("OpenAI 3");
  const secret = await form.$("input[type=password]");
  await secret.type("synthetic-test-key-12345678");
  await form.$eval("button[type=submit]", (e) => e.click());
  await page.waitForFunction(() =>
    document.querySelectorAll("form").length === 4 &&
    [...document.querySelectorAll("input[type=password]")].every((e) =>
      !e.value
    )
  );
  assert.equal(writes.filter((w) => w.method === "PUT").length, 1);
  assert.equal(writes[0].body.provider, "openai");
  assert.equal(
    await page.$$eval(
      "input[type=password]",
      (els) => els.every((e) => !e.value),
    ),
    true,
  );
  assert.equal(errors.length, 0, JSON.stringify(errors));
  console.log(
    "AI connections: desktop/phone, same-provider add and secret clearing passed",
  );
} finally {
  await shutdown();
}

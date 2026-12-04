// Ручка meeting-notice: единственная поверхность блока notices.
//
// Здесь проверяется не «сообщение красивое», а то, что уже было источником молчаливого сбоя или
// спама в этом продукте:
//   • решение «слать или хватит» — за базой (meeting_notice_reserve): ручка передаёт ей
//     получателя из личности и все потолки, а её отказ доводит до бота как 409 «уходи».
//     Сами потолки под параллельным натиском держит живой смоук scripts/scriba-notices-smoke.ts;
//   • встреча сверяется: воркспейс агента, владелец — тот, кому уходит сообщение;
//   • получатель НЕ приходит из тела запроса — иначе токен бота становится рассылкой по людям;
//   • отказ доставки виден вызывающему и не съедает единственный повтор.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { NOTICE_LIMITS } from "../_shared/notices.ts";
import type { OutcomeRecord } from "../_shared/join-outcomes.ts";
import { handleNotice } from "./handle.ts";
import {
  asBot,
  chatIds,
  CO_MEETING,
  FOREIGN_OWNER,
  FOREIGN_WS,
  grantToken,
  HUMAN_TOKEN,
  KEY,
  makeDeps,
  makeSupabase,
  MEETING,
  newStore,
  OWN_OTHER,
  OWNER,
  payload,
  request,
  withParticipants,
} from "./fixtures.ts";

// ── Дверь: первое, ровно один повтор — по журналу сервера ─────────────────────

Deno.test("бот у двери: уведомление уходит владельцу с названием из встречи, ответ ведёт бота дальше", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), deps);
  assertEquals(res.status, 200);
  assertEquals(await payload(res), {
    ok: true,
    delivered: true,
    attempt: 1,
    should_leave: false,
    next_reminder_in_s: 180,
  });
  assertEquals(sent.length, 1);
  assertEquals(sent[0].chatId, OWNER.telegram_id);
  assert(sent[0].text.includes("Weekly sync"), sent[0].text);
});

Deno.test("БЛОКИРУЮЩИЙ: сбой Telegram — 502 с причиной, слот помечен failed и не сгорает", async () => {
  const store = newStore();
  const { deps } = makeDeps(await makeSupabase(store), "telegram 429: too many requests");
  const failed = await handleNotice(asBot({ kind: "container_died", meeting_id: MEETING }), deps);
  assertEquals(failed.status, 502, "недоставленное уведомление отчиталось успехом — человек не узнает ничего");
  const body = await payload(failed);
  assertEquals(body.delivered, false);
  assert(String(body.error).includes("429"), `причина недоставки должна дойти до вызывающего: ${String(body.error)}`);
  assertEquals(store.meeting_notices[0].status, "failed", "слот остался занят — повтор после сбоя невозможен");
});

Deno.test("доставлено — слот помечен sent", async () => {
  const store = newStore();
  const { deps } = makeDeps(await makeSupabase(store));
  assertEquals((await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps)).status, 200);
  assertEquals(store.meeting_notices[0].status, "sent");
});

// ── Решение за базой ──────────────────────────────────────────────────────────

Deno.test("БЛОКИРУЮЩИЙ: база получает получателя из личности, встречу и ВСЕ потолки", async () => {
  const store = newStore();
  const { deps } = makeDeps(await makeSupabase(store));
  await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING, telegram_id: 999 }), deps);
  assertEquals(store.reserveCalls, [{
    p_recipient: OWNER.telegram_id,
    p_meeting_id: MEETING,
    p_meeting_key: null,
    p_kind: "no_audio",
    p_limits: NOTICE_LIMITS,
  }]);
});

Deno.test("до-встречный отказ резервируется по ключу календаря", async () => {
  const store = newStore();
  const { deps } = makeDeps(await makeSupabase(store));
  await handleNotice(asBot({ kind: "no_owner", meeting_key: KEY }, grantToken(null, KEY)), deps);
  assertEquals(store.reserveCalls[0].p_meeting_id, null);
  assertEquals(store.reserveCalls[0].p_meeting_key, KEY);
});

Deno.test("БЛОКИРУЮЩИЙ: база отказала по потолку — 409, ничего не отправлено, боту сказано уйти", async () => {
  const store = newStore();
  store.reserve = () => ({ data: { refused: "door notice limit reached: one reminder only" }, error: null });
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), deps);
  assertEquals(res.status, 409);
  assertEquals(sent.length, 0, "база сказала «хватит», а сообщение ушло");
  const body = await payload(res);
  assertEquals(body.should_leave, true, "боту не сказали уйти — он останется висеть у двери");
  assert(String(body.error).includes("one reminder"), String(body.error));
});

Deno.test("повтор у двери: база дала номер 2 — ответ велит уходить", async () => {
  const store = newStore();
  store.reserve = () => ({ data: { id: 7, attempt: 2 }, error: null });
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), deps);
  const body = await payload(res);
  assertEquals([res.status, body.attempt, body.should_leave, body.next_reminder_in_s], [200, 2, true, null]);
  assertEquals(sent.length, 1);
});

Deno.test("страховочный индекс поймал дубль — 409, ничего не отправлено", async () => {
  const store = newStore();
  store.reserve = () => ({ data: null, error: { code: "23505", message: "duplicate key" } });
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 409);
  assertEquals(sent.length, 0);
});

Deno.test("журнал недоступен или ответил мусором — 503, ничего не отправлено: вслепую не шлём", async () => {
  for (
    const answer of [
      { data: null, error: { code: "08006", message: "db down" } },
      { data: null, error: null },
      { data: { id: "x" }, error: null },
    ]
  ) {
    const store = newStore();
    store.reserve = () => answer;
    const { deps, sent } = makeDeps(await makeSupabase(store));
    const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
    assertEquals(res.status, 503, JSON.stringify(answer));
    assertEquals(sent.length, 0);
  }
});

Deno.test("БЛОКИРУЮЩИЙ: встреча чужого воркспейса — 403, ничего не отправлено", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: FOREIGN_WS }, grantToken(FOREIGN_WS)), deps);
  assertEquals(res.status, 403);
  assertEquals(sent.length, 0);
});

Deno.test("БЛОКИРУЮЩИЙ: уведомляемый — не владелец встречи — 403, ничего не отправлено", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(
    asBot({ kind: "door_denied", meeting_id: FOREIGN_OWNER }, grantToken(FOREIGN_OWNER)),
    deps,
  );
  assertEquals(res.status, 403);
  assertEquals(sent.length, 0, "сообщение о чужой встрече ушло человеку");
});

Deno.test("встречи нет — 404 с подсказкой, ничего не отправлено", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(
    // Человек: у бота встреча вне пропуска — 403 раньше, чем дело дойдёт до поиска строки.
    request({ kind: "no_audio", meeting_id: "00000000-0000-4000-8000-000000000000" }, { token: HUMAN_TOKEN }),
    deps,
  );
  assertEquals(res.status, 404);
  assertEquals(sent.length, 0);
  assert(String((await payload(res)).error).includes("claim"));
});

Deno.test("БЛОКИРУЮЩИЙ: получатель не берётся из тела запроса", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(
    asBot({ kind: "no_audio", meeting_id: MEETING, telegram_id: 999, chat_id: 999, owner_id: 999 }),
    deps,
  );
  assertEquals(res.status, 200);
  assertEquals(sent[0].chatId, OWNER.telegram_id, "уведомление ушло по id из тела запроса — это рассылка чужим");
});

Deno.test("личный токен человека тоже открывает дверь — без X-On-Behalf-Of", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(
    request({ kind: "no_conference_link", meeting_key: KEY, title: "Weekly sync" }, { token: HUMAN_TOKEN }),
    deps,
  );
  assertEquals(res.status, 200);
  assertEquals(sent[0].chatId, OWNER.telegram_id);
  assert(sent[0].text.includes("Weekly sync"));
});

Deno.test("чужой токен — 401 с внятным текстом, ничего не отправлено", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(request({ kind: "no_audio", meeting_id: MEETING }, { token: "who-is-this" }), deps);
  assertEquals(res.status, 401);
  assertEquals(sent.length, 0);
  const body = await payload(res);
  assertEquals(body.ok, false);
  assert(String(body.error).length > 0, "401 без объяснения — тот же молчаливый отказ");
});

Deno.test("токен бота без X-On-Behalf-Of прав не даёт", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(request({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 403);
  assertEquals(sent.length, 0);
});

// ── Пропуск встречи (T165): бот говорит человеку только о встрече своего пропуска ──

Deno.test("БЛОКИРУЮЩИЙ: общий токен агента с X-On-Behalf-Of — 403, ничего не отправлено", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  for (const body of [{ kind: "no_audio", meeting_id: MEETING }, { kind: "no_conference_link", meeting_key: KEY }]) {
    const res = await handleNotice(request(body, { onBehalfOf: OWNER.telegram_id }), deps);
    assertEquals(res.status, 403, JSON.stringify(body));
  }
  assertEquals(sent.length, 0);
});

Deno.test("БЛОКИРУЮЩИЙ: пропуск одной встречи не шлёт уведомление о другой встрече того же человека", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: OWN_OTHER }), deps);
  assertEquals(res.status, 403);
  assertEquals(sent.length, 0, "уведомление о встрече вне пропуска ушло человеку");
});

Deno.test("БЛОКИРУЮЩИЙ: до-встречный отказ бота — только по ключу своего пропуска, название — сервера", async () => {
  const store = newStore();
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const other = await handleNotice(
    asBot({ kind: "no_conference_link", meeting_key: "made-up:2026-09-23", title: "x" }, grantToken(null, KEY)),
    deps,
  );
  assertEquals(other.status, 403, "ключ не из пропуска");
  const ok = await handleNotice(
    asBot({ kind: "no_conference_link", meeting_key: KEY, title: "Text from the request body" }, grantToken(null, KEY)),
    deps,
  );
  assertEquals(ok.status, 200);
  assertEquals(sent.length, 1);
  assert(sent[0].text.includes("Weekly sync (calendar)"), sent[0].text);
  assert(!sent[0].text.includes("Text from the request body"), "текст из тела дошёл до человека");
});

Deno.test("неизвестный kind — 400, в ответе видно что прислали, ничего не отправлено", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(asBot({ kind: "vsyo_horosho", meeting_id: MEETING }), deps);
  assertEquals(res.status, 400);
  assertEquals(sent.length, 0);
  assert(String((await payload(res)).error).includes("vsyo_horosho"));
});

Deno.test("тело не JSON — 400, а не 500 и не тишина", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const res = await handleNotice(asBot("{не json"), deps);
  assertEquals(res.status, 400);
  assertEquals(sent.length, 0);
});

Deno.test("не POST — 405 с объяснением", async () => {
  const { deps } = makeDeps(await makeSupabase());
  const res = await handleNotice(request({ kind: "no_audio" }, { method: "GET", onBehalfOf: OWNER.telegram_id }), deps);
  assertEquals(res.status, 405);
});

// ── Встречные нотисы — всем участникам встречи (решение 12.11.2026) ────────────

Deno.test("БЛОКИРУЮЩИЙ: встречная нотиса уходит запустившему и принявшим встречу (notice_recipients), без дублей и служебных id", async () => {
  // 111 (запустивший) в списке — дубль; -5 — веб без Telegram; 999 — другой воркспейс; 404 — нет в allowed_users.
  const store = withParticipants(newStore(), [222, 333, 111, 222, -5, 999, 404]);
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "guest_access_closed", meeting_id: MEETING }), deps);
  assertEquals(res.status, 200);
  assertEquals(chatIds(sent), [111, 222, 333], "нотиса ушла не всем участникам или ушла лишним");
  assertEquals(store.reserveCalls.map((c) => c.p_recipient).sort(), [111, 222, 333], "потолки считаются на каждого");
});

Deno.test("встречная нотиса: у каждого получателя свой слот в журнале и свой номер отправки", async () => {
  const store = withParticipants(newStore(), [222]);
  store.reserve = (args) => {
    const attempt = args.p_recipient === 222 ? 2 : 1;
    const id = store.meeting_notices.length + 1;
    store.meeting_notices.push({ id, status: "sending", ...args });
    return { data: { id, attempt }, error: null };
  };
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const body = await payload(await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), deps));
  // Бот получает расписание по номеру ЗАПУСТИВШЕГО: число и номера со-получателей решение «уходить» не меняют.
  assertEquals([body.attempt, body.should_leave], [1, false]);
  const last = sent.find((m) => m.chatId === 222)!;
  assert(last.text.includes("last reminder"), `со-участнику с номером 2 ушёл не последний текст: ${last.text}`);
  assert(!sent.find((m) => m.chatId === 111)!.text.includes("last reminder"));
});

Deno.test("БЛОКИРУЮЩИЙ: недоставка участнику не роняет доставку запустившему и не даёт боту 502", async () => {
  const store = withParticipants(newStore(), [222, 333]);
  const base = makeDeps(await makeSupabase(store));
  const sent: number[] = [];
  const deps = {
    ...base.deps,
    sendTelegram: (chatId: number, _text: string) => {
      if (chatId === 222) return Promise.reject(new Error("Forbidden: bot was blocked by the user"));
      sent.push(chatId);
      return Promise.resolve();
    },
  };
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 200, "чужая недоставка дала боту ложный сбой");
  assertEquals(sent.sort(), [111, 333]);
  const byRecipient = (id: number) => store.meeting_notices.find((r) => r.recipient_id === id || r.p_recipient === id)!;
  assertEquals(byRecipient(222).status, "failed", "недоставленному слот не освобождён");
  assertEquals(byRecipient(333).status, "sent");
});

Deno.test("БЛОКИРУЮЩИЙ: потолок у участника не мешает запустившему и не меняет ответ боту", async () => {
  const store = withParticipants(newStore(), [222]);
  store.reserve = (args) => {
    if (args.p_recipient === 222) return { data: { refused: "daily notice limit reached" }, error: null };
    const id = store.meeting_notices.length + 1;
    store.meeting_notices.push({ id, status: "sending", ...args });
    return { data: { id, attempt: 1 }, error: null };
  };
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 200);
  assertEquals(chatIds(sent), [111]);
});

Deno.test("отказ базы запустившему — 409 боту, но участникам нотиса всё равно уходит (у них свой счёт)", async () => {
  const store = withParticipants(newStore(), [222]);
  store.reserve = (args) => {
    if (args.p_recipient === OWNER.telegram_id) return { data: { refused: "already notified" }, error: null };
    const id = store.meeting_notices.length + 1;
    store.meeting_notices.push({ id, status: "sending", ...args });
    return { data: { id, attempt: 1 }, error: null };
  };
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 409);
  assertEquals((await payload(res)).should_leave, true);
  assertEquals(chatIds(sent), [222]);
});

Deno.test("участников не прочитать — нотиса уходит одному запустившему, как раньше", async () => {
  const store = withParticipants(newStore(), [222, 333]);
  store.failAllowedUsersRead = true;
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 200);
  assertEquals(chatIds(sent), [111]);
});

Deno.test("БЛОКИРУЮЩИЙ: участник с co_owners, но без принятия (его нет в notice_recipients) нотису не получает", async () => {
  const store = withParticipants(newStore(), [222]);
  // 333 — в co_owners встречи (он в приглашении), но встречу не принял: needsAction/tentative/declined.
  store.meetings[0].co_owners = [222, 333];
  const { deps, sent } = makeDeps(await makeSupabase(store));
  await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(chatIds(sent), [111, 222]);
});

Deno.test("запрос человека (не бота) и встреча без задания — только запустившему, задание не читается", async () => {
  const store = withParticipants(newStore(), [222, 333]);
  store.failJobsRead = true;
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(request({ kind: "no_audio", meeting_id: MEETING }, { token: HUMAN_TOKEN }), deps);
  assertEquals(res.status, 200);
  assertEquals(chatIds(sent), [111]);
});

Deno.test("задание не прочитать — нотиса уходит одному запустившему", async () => {
  const store = withParticipants(newStore(), [222, 333]);
  store.failJobsRead = true;
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 200);
  assertEquals(chatIds(sent), [111]);
});

Deno.test("до-встречный отказ — только запустившему, со-участники не читаются", async () => {
  const store = withParticipants(newStore(), [222, 333]);
  const { deps, sent } = makeDeps(await makeSupabase(store));
  await handleNotice(asBot({ kind: "no_owner", meeting_key: KEY }, grantToken(null, KEY)), deps);
  assertEquals(chatIds(sent), [111]);
});

Deno.test("guest_access_waiting — встречная нотиса: у каждого получателя название встречи, имя бота подставлено", async () => {
  const store = withParticipants(newStore(), [222]);
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "guest_access_waiting", meeting_id: MEETING, lang: "ru" }), deps);
  assertEquals(res.status, 200);
  assertEquals(chatIds(sent), [111, 222]);
  for (const m of sent) {
    assert(m.text.includes("Weekly sync") && !m.text.includes("{"), m.text);
  }
  // Ранний «стук» — не отказ: бот остаётся ждать открытия комнаты, а не уходит.
  assertEquals((await payload(res)).should_leave, false);
});

Deno.test("БЛОКИРУЮЩИЙ: встречи самостоятельны — нотиса по X пишет только в журнал; Y со-участника и её адресаты не тронуты", async () => {
  const store = withParticipants(newStore(), [222, 333]);
  // Y — параллельная встреча участника 333: свой владелец, свои записавшие, свои со-владельцы.
  store.meetings.push({
    id: CO_MEETING,
    title: "Own call of 333",
    group_id: "alpha",
    claim_owner: 333,
    recorders: [{ telegram_id: 333 }],
    co_owners: [444],
    process_state: "recording",
  });
  const before = JSON.parse(JSON.stringify(store.meetings.slice(1)));
  const { deps, sent } = makeDeps(await makeSupabase(store));
  await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), deps);
  assertEquals(chatIds(sent), [111, 222, 333]);
  assertEquals(
    [...new Set(store.writes)],
    ["meeting_notices"],
    "нотиса записала что-то кроме журнала нотис — например, чужую встречу",
  );
  assertEquals(store.meetings.slice(1), before, "строки других встреч изменились");
  assert(!sent.some((m) => m.chatId === 444), "адресаты Y попали в рассылку по X");
  assert(
    store.meeting_notices.every((r) => (r.meeting_id ?? r.p_meeting_id) === MEETING),
    "в журнал по X попала запись о другой встрече",
  );
});

Deno.test("БЛОКИРУЮЩИЙ: нотиса по Y не меняет получателей нотис по X, и наоборот", async () => {
  const store = withParticipants(newStore(), [222]);
  store.meetings.push({
    id: CO_MEETING,
    title: "Own call of 222",
    group_id: "alpha",
    claim_owner: 222,
    co_owners: [333],
  });
  // У Y свои участники (222 владелец, 333 со-владелец): адресатов X они не расширяют.
  const x = makeDeps(await makeSupabase(store));
  await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), x.deps);
  assertEquals(chatIds(x.sent), [111, 222]);
  assertEquals(
    store.reserveCalls.filter((c) => c.p_meeting_id === MEETING).map((c) => c.p_recipient).sort(),
    [111, 222],
  );
});

// ── Исходы заходов бота (#1244): пишутся независимо от судьбы сообщения человеку ─────────

function withOutcomes(deps: ReturnType<typeof makeDeps>["deps"]) {
  const rows: OutcomeRecord[] = [];
  const outcomes = { record: (r: readonly OutcomeRecord[]) => (rows.push(...r), Promise.resolve()) };
  return { deps: { ...deps, outcomes }, rows };
}

Deno.test("исход: не впустили (door_denied) пишется с человеком, воркспейсом и встречей", async () => {
  const { deps } = makeDeps(await makeSupabase());
  const o = withOutcomes(deps);
  await handleNotice(asBot({ kind: "door_denied", meeting_id: MEETING }), o.deps);
  assertEquals(o.rows.length, 1);
  assertEquals(
    [o.rows[0].outcome, o.rows[0].invited_by, o.rows[0].group_id, o.rows[0].meeting_id, o.rows[0].source],
    ["door_denied", OWNER.telegram_id, "alpha", MEETING, "notice"],
  );
});

Deno.test("исход: «жду у двери» — исхода нет, пока боту не сказано уходить; тогда door_timeout", async () => {
  const stay = withOutcomes(makeDeps(await makeSupabase()).deps);
  await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), stay.deps);
  assertEquals(stay.rows.length, 0, "промежуточная нотиса записана как исход");

  const store = newStore();
  store.reserve = () => ({ data: { id: 7, attempt: 2 }, error: null });
  const leave = withOutcomes(makeDeps(await makeSupabase(store)).deps);
  await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), leave.deps);
  assertEquals(leave.rows.map((r) => r.outcome), ["door_timeout"]);
});

Deno.test("исход: потолок отказал в сообщении, а исход всё равно записан", async () => {
  const store = newStore();
  store.reserve = () => ({ data: { refused: "per-meeting notice limit reached" }, error: null });
  const o = withOutcomes(makeDeps(await makeSupabase(store)).deps);
  const res = await handleNotice(asBot({ kind: "container_died", meeting_id: MEETING }), o.deps);
  assertEquals(res.status, 409);
  assertEquals(o.rows.map((r) => r.outcome), ["container_died"]);
});

Deno.test("исход: до-встречный отказ — по ключу календаря; сбой записи ответа боту не меняет", async () => {
  const { deps, sent } = makeDeps(await makeSupabase());
  const o = withOutcomes(deps);
  await handleNotice(asBot({ kind: "no_owner", meeting_key: KEY }, grantToken(null, KEY)), o.deps);
  assertEquals([o.rows[0].outcome, o.rows[0].meeting_id, o.rows[0].calendar_key], ["no_owner", null, KEY]);

  const broken = { ...deps, outcomes: { record: () => Promise.reject(new Error("db down")) } };
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), broken);
  assertEquals(res.status, 200, "сбой учёта исходов уронил доставку нотисы");
  assertEquals(sent.length, 2);
});

Deno.test("исход: отказ проверки (чужая встреча) исхода не пишет", async () => {
  const { deps } = makeDeps(await makeSupabase());
  const o = withOutcomes(deps);
  const res = await handleNotice(
    asBot({ kind: "door_denied", meeting_id: FOREIGN_WS }, grantToken(FOREIGN_WS)),
    o.deps,
  );
  assertEquals(res.status, 403);
  assertEquals(o.rows.length, 0, "исход записан по встрече, которую сервер не признал");
});

Deno.test("muted launcher: no Telegram delivery, door schedule and co-recipient stay independent", async () => {
  const store = withParticipants(newStore(), [111, 222]);
  store.allowedUsers[0].scriba_notifications = false;
  store.reserve = () => {
    const id = store.meeting_notices.length + 1;
    const attempt = store.reserveCalls.filter((r) => r.p_recipient === 111).length;
    store.meeting_notices.push({ id, status: "sending" });
    return { data: { id, attempt: attempt || 1 }, error: null };
  };
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const first = await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), deps);
  assertEquals(await payload(first), {
    ok: true,
    delivered: false,
    suppressed: true,
    attempt: 1,
    should_leave: false,
    next_reminder_in_s: 180,
  });
  const second = await handleNotice(asBot({ kind: "door_waiting", meeting_id: MEETING }), deps);
  assertEquals((await payload(second)).should_leave, true);
  assertEquals(sent.map((s) => s.chatId), [222, 222]);
  assertEquals(store.meeting_notices.filter((r) => r.status === "suppressed").length, 2);
});

Deno.test("muted co-recipient does not affect launcher or other participants", async () => {
  const store = withParticipants(newStore(), [111, 222, 333]);
  store.allowedUsers[1].scriba_notifications = false;
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(res.status, 200);
  assertEquals(sent.map((s) => s.chatId).sort(), [111, 333]);
  assertEquals(store.reserveCalls.some((r) => r.p_recipient === 222), false);
});

Deno.test("muted pre-meeting notice is suppressed; preference failure sends nothing", async () => {
  const store = newStore();
  store.allowedUsers = [{ ...OWNER, scriba_notifications: false }];
  const { deps, sent } = makeDeps(await makeSupabase(store));
  const res = await handleNotice(asBot({ kind: "no_owner", meeting_key: KEY }, grantToken(null, KEY)), deps);
  assertEquals((await payload(res)).suppressed, true);
  assertEquals(sent, []);
  store.failPreferenceRead = true;
  const failure = await handleNotice(asBot({ kind: "no_audio", meeting_id: MEETING }), deps);
  assertEquals(failure.status, 503);
  assertEquals(store.reserveCalls.length, 1);
  assertEquals(sent, []);
});

"use client";
import { useCallback, useContext, useEffect, useState } from "react";
import { useDt, useRoyNav } from "../nav";
import { DetailPanelContext, NavHeader, Market, SectionLabel, Segmented, StorageBadge } from "../ui";
import { DashTaskRow } from "../dash/shared";
import { CopyButton } from "@/components/roy/CopyButton";
import { RoyIcon, type RoyIconName } from "../icons";
import { ReprocessMenu } from "../ReprocessMenu";
import { deriveEntryTitle } from "../entry";
import { meetingSourceLabel } from "@/lib/sourceLabels";
import { TasksFromMeeting } from "../TasksFromMeeting";
import { TezisyEditor } from "../tezisy/TezisyEditor";
import { TezisyReader } from "../tezisy/TezisyReader";
import type { AskApply } from "../tezisy/AskPopover";
import { applyAskAnswerToText } from "@/lib/tezisyLines";
import { askMeeting, fetchMeeting, patchMeeting, deleteMeeting, fetchTasks, resummarizeMeetingEntry, fetchConfig } from "@/lib/api";
import { countryCode } from "@/lib/countries";
import type { Entry, Task } from "@/types";
import { formatDate } from "@/lib/displayFormat";
import { EditPencil } from "../EditPencil";
import { PurgeMeetingButton } from "../PurgeMeetingButton";
import { purgeMeeting } from "@/lib/meetingPurgeApi";
import { MeetingContextBlocks } from "./MeetingContextCard";

const MEETING_COPY = {
  meeting: { ru: "Встреча", en: "Meeting" },
  loadError: { ru: "Не удалось загрузить встречу.", en: "Could not load the meeting." },
  aiSummary: { ru: "Кратко от ИИ", en: "AI summary" },
  recording: { ru: "Запись", en: "Recording" },
  save: { ru: "Сохранить", en: "Save" },
  cancel: { ru: "Отмена", en: "Cancel" },
  countries: { ru: "Страны", en: "Countries" },
  remove: { ru: "Удалить", en: "Delete" },
  meetingCountries: { ru: "Страны встречи", en: "Meeting countries" },
  shared: { ru: "Общее", en: "Shared" },
  personal: { ru: "Личное", en: "Personal" },
  savePersonal: { ru: "Сохранить в личное", en: "Save to personal" },
  saveBase: { ru: "Опубликовать встречу", en: "Publish meeting" },
  published: { ru: "Встреча опубликована в команду", en: "Meeting published to the team" },
  publishedHelp: { ru: "Повторная публикация не нужна. Сохранённые правки сразу видны команде.", en: "No need to publish again. Saved changes are immediately visible to the team." },
  reprocessedByRequest: { ru: "Тезисы перестроены по запросу", en: "Summary rebuilt as requested" },
  reprocessed: { ru: "Тезисы переобработаны", en: "Summary reprocessed" },
  reprocessFailed: { ru: "Не удалось переобработать", en: "Could not reprocess" },
  savedPersonal: { ru: "Сохранено в личное", en: "Saved to personal" },
  savedBase: { ru: "Сохранено в базу", en: "Saved to the knowledge base" },
  failed: { ru: "Не удалось", en: "Failed" },
  titleUpdated: { ru: "Название обновлено", en: "Title updated" },
  summaryUpdated: { ru: "Тезисы обновлены", en: "Summary updated" },
  countriesUpdated: { ru: "Страны обновлены", en: "Countries updated" },
  removed: { ru: "Встреча удалена", en: "Meeting deleted" },
  removeFailed: { ru: "Не удалось удалить", en: "Could not delete" },
} as const;

function fmtDate(iso: string | null): string {
  return formatDate(iso, { day: "numeric", month: "long" }) ?? "";
}

// Видимая кнопка-действие (иконка + подпись). Раньше действия были спрятаны в меню «...».
export function ActionChip({ icon, label, onClick, danger }: { icon: RoyIconName; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-full border px-3 py-2 font-semibold transition-transform active:scale-[0.96]"
      // Тач-цель: правка названия/тезисов/стран и удаление были 38px при норме 44.
      style={{ fontSize: 13, borderColor: "var(--line-2)", color: danger ? "var(--pri-high)" : "var(--accent-ink)", minHeight: 40 }}
    >
      <RoyIcon name={icon} size={16} strokeWidth={1.9} />
      {label}
    </button>
  );
}

export function MeetingDetail({ id }: { id: string }) {
  const { me, pop, toast, tasksVersion } = useRoyNav();
  const panel = useContext(DetailPanelContext);
  const dt = useDt();
  const tx = (key: keyof typeof MEETING_COPY) => dt(MEETING_COPY[key].ru, MEETING_COPY[key].en);
  const [view, setView] = useState<"tez" | "tasks" | "tr">("tez");
  const [e, setE] = useState<Entry | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [err, setErr] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [reproc, setReproc] = useState(false);
  const [editingCountries, setEditingCountries] = useState(false);
  const [selCountries, setSelCountries] = useState<string[]>([]);
  const [allowedMarkets, setAllowedMarkets] = useState<string[]>([]);

  // Переобработать тезисы текущим ИИ-промптом из транскрипта (доступно для встреч рекордера).
  const reprocess = async (note?: string) => {
    if (reproc) return;
    setReproc(true);
    try {
      const u = await resummarizeMeetingEntry(id, note);
      setE(u);
      toast(note ? tx("reprocessedByRequest") : tx("reprocessed"));
    } catch {
      toast(tx("reprocessFailed"));
    } finally {
      setReproc(false);
    }
  };

  const load = useCallback(() => {
    fetchMeeting(id)
      .then(setE)
      .catch(() => setErr(true));
  }, [id]);

  const loadTasks = useCallback(() => {
    fetchTasks()
      .then((ts) => setTasks(ts.filter((t) => t.meeting_id === id)))
      .catch(() => {});
  }, [id, tasksVersion]);

  useEffect(() => {
    load();
    loadTasks();
  }, [id, load, loadTasks]);

  const confirmed = e ? e.metadata?.confirmed === true : false;
  // Куда сохранить при подтверждении: общая база команды (дефолт) или личное хранилище.
  const [storage, setStorage] = useState<"shared" | "personal">("shared");

  const confirm = async () => {
    setBusy(true);
    try {
      await patchMeeting(id, { confirmed: true, is_private: storage === "personal" });
      toast(storage === "personal" ? tx("savedPersonal") : tx("savedBase"));
      load();
    } catch {
      toast(tx("failed"));
    }
    setBusy(false);
  };
  // Правка названия встречи (бэкенд PATCH /meetings/:id принимает title → metadata.title).
  const startTitleEdit = () => {
    if (!e) return;
    setTitleDraft(deriveEntryTitle(e));
    setEditingTitle(true);
  };
  const saveTitle = async () => {
    const t = titleDraft.trim();
    if (!t) { setEditingTitle(false); return; }
    setBusy(true);
    try {
      const u = await patchMeeting(id, { title: t });
      setE(u);
      setEditingTitle(false);
      toast(tx("titleUpdated"));
    } catch {
      toast(tx("failed"));
    }
    setBusy(false);
  };
  // Точечный вопрос по тезисам. Ответ пересказывает транскрипт, поэтому только тем, кто встречу
  // записывал (сервер проверяет записавших и совладельцев; здесь — владелец записи, чтобы не
  // показывать кнопку, которая откажет). Встреча 1-1 на двоих — и второй участник (#641).
  const askEntry = e && e.metadata?.meeting_id && me &&
      (e.owner_id === me.telegram_id || (e.is_private && (e.shared_with ?? []).includes(me.telegram_id)))
    ? (fragment: string, question: string) => askMeeting("entry", id, fragment, question)
    : undefined;
  const applyFromReading = (answer: string, mode: AskApply, fragment: string) => {
    setDraft(applyAskAnswerToText(e?.summary ?? "", fragment, answer, mode));
    setEditing(true);
    setView("tez");
  };
  const startSummaryEdit = () => { setDraft(e?.summary ?? ""); setEditing(true); setView("tez"); };
  const saveSummary = async () => {
    setBusy(true);
    try {
      const u = await patchMeeting(id, { summary: draft });
      setE(u);
      setEditing(false);
      toast(tx("summaryUpdated"));
    } catch {
      toast(tx("failed"));
    }
    setBusy(false);
  };
  // Редактура стран встречи: мультивыбор рынков воркспейса (авто-теги часто неполные/неточные).
  const openCountriesEdit = async () => {
    if (!allowedMarkets.length) {
      try { const c = await fetchConfig(); setAllowedMarkets(c.allowed_markets); } catch { /* оставим пустым */ }
    }
    setSelCountries((e?.countries ?? []).filter((c) => c !== "General"));
    setEditingCountries(true);
  };
  const toggleCountry = (code: string) =>
    setSelCountries((prev) => prev.includes(code) ? prev.filter((x) => x !== code) : [...prev, code]);
  const saveCountries = async () => {
    setBusy(true);
    try {
      const u = await patchMeeting(id, { countries: selCountries });
      setE(u);
      setEditingCountries(false);
      toast(tx("countriesUpdated"));
    } catch {
      toast(tx("failed"));
    }
    setBusy(false);
  };
  const del = async () => {
    try {
      await deleteMeeting(id);
      toast(tx("removed"));
      pop();
    } catch {
      toast(tx("removeFailed"));
    }
  };

  const tasksBlock = e && (
    <>
            {/* Задачи из встречи — на виду, сразу под действиями (генерация из тезисов/транскрипта
                или своя). Берём content||summary, чтобы блок не исчезал у встреч с пустым content. */}
            {(e.content || e.summary) && (
              <div className="mb-4">
                <TasksFromMeeting text={e.content || e.summary || ""} meetingId={e.id} resetKey={e.id} onAdded={loadTasks} countries={e.countries} />
                {tasks.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {tasks.map((t) => <DashTaskRow key={t.id} task={t} showAssignee />)}
                  </div>
                )}
              </div>
            )}

    </>
  );
  const tezBlock = e && (
    <>
            {editing ? (
              <TezisyEditor value={draft} onChange={setDraft} onSave={saveSummary} onCancel={() => setEditing(false)}
                busy={busy} label={dt("Тезисы встречи", "Meeting summary")} ask={askEntry} />
            ) : e.summary ? (
              <div className="mb-4 px-4 py-3.5" style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-line)", borderRadius: 10 }}>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="font-bold uppercase text-accent-ink" style={{ fontSize: 11, letterSpacing: "0.05em" }}>
                    {tx("aiSummary")}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {Boolean(e.metadata?.meeting_id) && (
                      <ReprocessMenu busy={reproc} onPick={reprocess} iconSize={12}
                        buttonClassName="inline-flex items-center gap-1.5 rounded-full border border-accent-line bg-card/60 font-semibold text-accent-ink transition-transform active:scale-[0.97] disabled:opacity-50"
                        buttonStyle={{ padding: "3px 9px", fontSize: 11 }} />
                    )}
                    <EditPencil label={dt("Править тезисы", "Edit summary")} size={26} tone="accent" onClick={startSummaryEdit} />
                  </div>
                </div>
                <TezisyReader text={e.summary} copyMeta={{ title: deriveEntryTitle(e), date: e.entry_date || e.created_at }}
                  ask={askEntry} onApply={applyFromReading} />
              </div>
            ) : null}

    </>
  );
  // Транскрипт нужен только на вычитке — по нему сверяют тезисы; после подтверждения он их
  // дублирует (решение владельца 2026-09-25; подтверждённой встречи без тезисов не бывает).
  const showTranscript = !!e && !confirmed;
  const tab = view === "tr" && !showTranscript ? "tez" : view;
  const transcriptBlock = showTranscript && e && (
    <>
            <div className="mb-2 flex items-center justify-between gap-2">
              <SectionLabel className="!mb-0">{tx("recording")}</SectionLabel>
              <CopyButton title={dt("Скопировать запись", "Copy the recording text")} getText={() => e.content ?? ""} />
            </div>
            <p className="whitespace-pre-wrap text-ink" style={{ fontSize: 14.5, lineHeight: 1.65 }}>
              {e.content}
            </p>
    </>
  );

  return (
    <div className="roy-pop flex h-full flex-col">
      <NavHeader onBack={pop} title={tx("meeting")} />
      <div className="flex-1 overflow-y-auto px-5 pb-28">
        {err && <div className="py-8 text-center text-sm text-ink-soft">{tx("loadError")}</div>}
        {e && (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-2 pt-1">
              <span className="inline-flex items-center gap-1.5 font-semibold" style={{ fontSize: 12, color: "var(--meet-ink)", background: "var(--meet-soft)", borderRadius: 8, padding: "3px 9px" }}>
                <RoyIcon name="meet" size={12} strokeWidth={1.9} />
                {meetingSourceLabel(e, dt)}
              </span>
              {confirmed && <StorageBadge isPrivate={e.is_private} />}
              {(e.countries ?? []).filter((c) => c !== "General").map((c) => <Market key={c} code={c} />)}
              {fmtDate(e.entry_date || e.created_at) && (
                <span className="text-ink-mute" style={{ fontSize: 12 }}>
                  {fmtDate(e.entry_date || e.created_at)}
                </span>
              )}
            </div>

            {editingTitle ? (
              <div className="mb-4">
                <input
                  value={titleDraft}
                  onChange={(ev) => setTitleDraft(ev.target.value)}
                  autoFocus
                  className="w-full rounded-[8px] border border-line-2 bg-surface px-3.5 py-2.5 font-bold text-ink outline-none focus:border-primary"
                  style={{ fontSize: 20, letterSpacing: "-0.01em" }}
                />
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={saveTitle} disabled={busy} className="flex-1 rounded-full bg-primary py-2.5 font-semibold text-primary-foreground disabled:opacity-60" style={{ fontSize: 14 }}>{tx("save")}</button>
                  <button type="button" onClick={() => setEditingTitle(false)} className="rounded-full border border-line-2 px-4 py-2.5 font-semibold text-ink-soft" style={{ fontSize: 14 }}>{tx("cancel")}</button>
                </div>
              </div>
            ) : (
              <h1 className="mb-3 font-bold text-ink" style={{ fontSize: 24, letterSpacing: "-0.02em", lineHeight: 1.2 }}>
                {deriveEntryTitle(e)}
                <span className="ml-1.5 inline-block align-middle" style={{ verticalAlign: "0.15em" }}>
                  <EditPencil label={dt("Изменить название", "Edit title")} onClick={startTitleEdit} />
                </span>
              </h1>
            )}

            {confirmed && <MeetingContextBlocks entryId={e.id} />}

            {/* Видимая панель действий (раньше была спрятана в меню «...»). */}
            <div className="mb-4 flex flex-wrap gap-2">
              <ActionChip icon="globe" label={tx("countries")} onClick={openCountriesEdit} />
              <ActionChip icon="trash" label={tx("remove")} onClick={del} danger />
              <PurgeMeetingButton purge={() => purgeMeeting(id)} onDone={pop} />
            </div>

            {editingCountries && (
              <div className="mb-4 rounded-[10px] border border-line-2 bg-surface p-4">
                <SectionLabel>{tx("meetingCountries")}</SectionLabel>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {allowedMarkets.map((code) => {
                    const on = selCountries.includes(code);
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() => toggleCountry(code)}
                        className={`rounded-full border px-2.5 py-1 transition-colors ${on ? "bg-primary text-primary-foreground border-primary" : "text-ink-soft border-line-2 hover:bg-surface-2"}`}
                        style={{ fontSize: 12 }}
                      >
                        {countryCode(code)}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={saveCountries} disabled={busy} className="flex-1 rounded-full bg-primary py-2.5 font-semibold text-primary-foreground disabled:opacity-60" style={{ fontSize: 14 }}>
                    {tx("save")}
                  </button>
                  <button type="button" onClick={() => setEditingCountries(false)} className="rounded-full border border-line-2 px-4 py-2.5 font-semibold text-ink-soft" style={{ fontSize: 14 }}>
                    {tx("cancel")}
                  </button>
                </div>
              </div>
            )}

            {confirmed && !e.is_private && (
              <div role="status" className="mb-3 flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                <RoyIcon name="check" size={16} className="mt-0.5 shrink-0 text-accent-ink" />
                <div>
                  <p className="text-sm font-semibold text-ink">{tx("published")}</p>
                  <p className="mt-0.5 text-xs text-ink-soft">{tx("publishedHelp")}</p>
                </div>
              </div>
            )}

            {panel ? (
              <>
                {/* В правой панели (десктоп) — вкладками, как на стенде (detail.js → detailMeeting):
                    три ленты подряд в 560px не читаются. На мобайле — по-прежнему лентой. */}
                <div role="tablist" className="mb-3 flex items-end gap-4 border-b border-line">
                  {([
                    ["tez", "Тезисы", "Summary", null],
                    ["tasks", "Задачи", "Tasks", tasks.length || null],
                    ...(showTranscript ? [["tr", "Транскрипт", "Transcript", null] as const] : []),
                  ] as const).map(([id, ru, en, n]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setView(id)}
                      className={`-mb-px flex items-center gap-1.5 border-b-2 pb-2 font-medium transition-colors ${tab === id ? "border-primary font-semibold text-ink" : "border-transparent text-ink-soft hover:text-ink"}`}
                      style={{ fontSize: 13 }}>
                      {dt(ru, en)}
                      {n != null && <span className="text-ink-mute" style={{ fontSize: 11 }}>{n}</span>}
                    </button>
                  ))}
                </div>
                {tab === "tez" && (editing || e.summary ? tezBlock : (
                  <p className="text-ink-mute" style={{ fontSize: 13 }}>{dt("Тезисов пока нет — они появятся после обработки", "No summary yet — it appears after processing")}</p>
                ))}
                {tab === "tasks" && tasksBlock}
                {tab === "tr" && transcriptBlock}
              </>
            ) : (
              <>
                {tasksBlock}
                {tezBlock}
                {transcriptBlock}
              </>
            )}
          </>
        )}
      </div>
      {e && !confirmed && !editing && !editingTitle && (
        <div className="shrink-0 border-t border-line bg-background dark:bg-[var(--surface)] px-5 pt-3" style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}>
          <div className="mb-2.5">
            <Segmented
              items={[
                { id: "shared", label: tx("shared") },
                { id: "personal", label: tx("personal") },
              ]}
              value={storage}
              onChange={(s) => setStorage(s as "shared" | "personal")}
            />
          </div>
          <button type="button" onClick={confirm} disabled={busy} className="w-full rounded-full bg-primary py-3.5 font-semibold text-primary-foreground transition-transform active:scale-[0.99] disabled:opacity-60" style={{ fontSize: 15 }}>
            {storage === "personal" ? tx("savePersonal") : tx("saveBase")}
          </button>
        </div>
      )}
    </div>
  );
}

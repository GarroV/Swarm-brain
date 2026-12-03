"use client";
import { useEffect, useState } from "react";
import { useT, useRoyNav } from "../nav";
import { NavHeader, SectionLabel } from "../ui";
import { fetchMeetingContext } from "@/lib/meetingContextApi";
import type { MeetingContextView } from "@/lib/api-types/meeting-context";
import { countryCode, countryName } from "@/lib/countries";
import { countryOf } from "@/lib/homeQuality";
import { useQuality } from "../home/useQuality";
import { Stat } from "../home/QualityWidgets";

const linkClass = "text-left font-semibold text-accent-ink underline-offset-2 hover:underline focus-visible:underline";

function CountryRatings({ countries }: { countries: string[] }) {
  const t = useT();
  const quality = useQuality();
  if (quality.loading) return <p role="status" className="text-sm text-ink-soft">{t("meetings.context.loading")}</p>;
  if (quality.failed || !quality.data) return <div className="text-sm text-ink-soft">{t("meetings.context.ratingsFailed")} <button type="button" className={linkClass} onClick={quality.retry}>{t("meetings.context.retry")}</button></div>;
  return <section className="space-y-2" aria-label={t("meetings.context.country")}>
    <SectionLabel>{t("meetings.context.country")}</SectionLabel>
    {[...new Set(countries.map(countryCode))].map((cc) => {
      const row = countryOf(quality.data!, cc);
      return <div key={cc} className="space-y-1.5">
        <h3 className="text-sm font-semibold text-ink">{t("meetings.context.countryLabel", { code: cc, name: countryName(cc) })}</h3>
        <div className="grid grid-cols-2 gap-2">
          <Stat label={t("meetings.context.rs")} value={row.rs == null ? "—" : row.rs.toFixed(1)} />
          <Stat label={t("meetings.context.rko")} value={row.rko == null ? "—" : row.rko.toFixed(1)} />
        </div>
      </div>;
    })}
  </section>;
}

/** Shared read-only blocks for a published entry and an actor-owned calendar occurrence. */
export function MeetingContextBlocks({ entryId, calendarKey, showTitle = false }: { entryId?: string; calendarKey?: string; showTitle?: boolean }) {
  const t = useT();
  const { push, tasksVersion } = useRoyNav();
  const [state, setState] = useState<{ key: string; data: MeetingContextView | null; failed: boolean }>({ key: "", data: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  const requestKey = JSON.stringify([entryId, calendarKey, tasksVersion, attempt]);
  const data = state.key === requestKey ? state.data : null;
  const failed = state.key === requestKey && state.failed;
  useEffect(() => {
    let alive = true;
    const input = entryId ? { entryId } : { calendarKey: calendarKey ?? "" };
    fetchMeetingContext(input).then((next) => { if (alive) setState({ key: requestKey, data: next, failed: false }); }).catch(() => { if (alive) setState({ key: requestKey, data: null, failed: true }); });
    return () => { alive = false; };
  }, [entryId, calendarKey, requestKey]);
  if (failed) return <section className="my-4 text-sm text-ink-soft" role="alert">{t("meetings.context.failed")} <button type="button" className={linkClass} onClick={() => setAttempt((n) => n + 1)}>{t("meetings.context.retry")}</button></section>;
  if (!data) return <p className="my-4 text-sm text-ink-soft" role="status">{t("meetings.context.loading")}</p>;
  const countries = data.meeting.countries.filter((c) => c && c !== "General");
  return <section className="my-4 space-y-5 rounded-[10px] border border-line p-4" aria-label={t("meetings.context.preparation")}>
    {showTitle && <h1 className="text-xl font-bold text-ink">{data.meeting.title ?? t("meetings.context.meeting")}</h1>}
    <section className="space-y-2" aria-label={t("meetings.context.previous")}>
      <SectionLabel>{t("meetings.context.previous")}</SectionLabel>
      {data.previous ? <>
        <button type="button" className={linkClass} onClick={() => push({ view: "meetingDetail", params: { id: data.previous!.id } })}>
          {data.previous.title || t("meetings.context.open")}
        </button>
        <p className="font-mono text-xs text-ink-mute">{data.previous.date}</p>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{data.previous.summary}</p>
        {data.previous.truncated && <p className="text-xs text-ink-mute">{t("meetings.context.summaryPartial")}</p>}
      </> : !data.previousTruncated && <p className="text-sm text-ink-soft">{t("meetings.context.noPrevious")}</p>}
      {data.previousTruncated && <p className="text-xs text-ink-mute">{t("meetings.context.historyPartial")}</p>}
    </section>
    <section className="space-y-2" aria-label={t("meetings.context.tasks")}>
      <SectionLabel>{data.tasksTotal == null ? t("meetings.context.tasks") : t("meetings.context.taskCountLabel", { count: data.tasksTotal })}</SectionLabel>
      {data.tasks.length === 0 && !data.tasksTruncated && <p className="text-sm text-ink-soft">{t("meetings.context.noTasks")}</p>}
      <ul className="space-y-2">{data.tasks.map((task) => <li key={task.id} className="flex items-start justify-between gap-2 text-sm">
        <button type="button" className={linkClass} onClick={() => push({ view: "taskDetail", params: { id: task.id } })}>{task.title}</button>
        {task.dueDate && <time className="shrink-0 font-mono text-xs text-ink-mute" dateTime={task.dueDate}>{task.dueDate}</time>}
      </li>)}</ul>
      {data.tasksTruncated && <p className="text-xs text-ink-mute">{t("meetings.context.tasksPartial")}</p>}
    </section>
    {countries.length > 0 && <CountryRatings countries={countries} />}
  </section>;
}

export function CalendarContextCard({ id }: { id: string }) {
  const t = useT();
  const { pop } = useRoyNav();
  return <div className="flex h-full flex-col">
    <NavHeader title={t("meetings.context.meeting")} onBack={pop} />
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-20"><MeetingContextBlocks calendarKey={id} showTitle /></div>
  </div>;
}

"use client";
import { useRoyNav, useT } from "./nav";
import { RoyIcon } from "./icons";

/** Personal review navigation is available independently of role, queue size and home preferences. */
export function ReviewQueueButton() {
  const { push } = useRoyNav();
  const t = useT();
  return <button type="button" onClick={() => push({ view: "meetAdmin", params: { mode: "review" } })}
    className="inline-flex shrink-0 items-center gap-1.5 rounded-[8px] border border-accent-line bg-accent-soft px-2.5 py-1.5 font-semibold text-accent-ink hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    style={{ fontSize: "calc(12.5px * var(--home-text-scale, 1))" }}>
    <RoyIcon name="check" size={15} />{t("meetings.review.waitingAcceptance")}
  </button>;
}

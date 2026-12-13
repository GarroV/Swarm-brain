"use client";
import { useState } from "react";
import { RoyIcon } from "./icons";
import { useRoyNav, useT } from "./nav";
import { useConfirm } from "@/components/ui/confirm";

// «Удалить навсегда» — только суперадмину (`me.is_superadmin`; права проверяет и сервер). Рядом с
// обычной урной, которая остаётся архивом (решение 13.12.2026,
// docs/decisions/2026-12-13-superadmin-purge-meeting.md). Компактная кнопка-чип: в строку не растягивается.

export function PurgeMeetingButton({ purge, onDone }: { purge: () => Promise<void>; onDone: () => void }) {
  const { me, toast } = useRoyNav();
  const t = useT();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  if (!me?.is_superadmin) return null;

  const run = async () => {
    if (busy) return;
    const ok = await confirm({
      title: t("meetings.purge.confirmTitle"),
      description: t("meetings.purge.confirmDescription"),
      confirmText: t("meetings.purge.button"),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await purge();
      toast(t("meetings.purge.done"));
      onDone();
    } catch (error) {
      console.error("[PurgeMeetingButton]", error);
      toast(t("meetings.purge.failed"));
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={run}
      disabled={busy}
      className="inline-flex items-center gap-1.5 self-start rounded-full border px-3 py-2 font-semibold transition-transform active:scale-[0.96] disabled:opacity-50"
      style={{ fontSize: 13, borderColor: "var(--line-2)", color: "var(--pri-high)", minHeight: 40 }}
    >
      <RoyIcon name="trash" size={16} strokeWidth={1.9} />
      {t("meetings.purge.button")}
    </button>
  );
}

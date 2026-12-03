"use client";
import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useT } from "../nav";
import { PAPER } from "./stickerUi";
import type { StickerTone } from "@/types";
import styles from "./stickers.module.css";

type Props = {
  title: string; tone: StickerTone; meta?: string; hot?: boolean;
  completed?: boolean; transitionName?: string; children: ReactNode;
};

export function StickerTile({ title, tone, meta, hot, completed, transitionName, children }: Props) {
  return <details className={`${styles.tile} ${PAPER[tone]}`} data-sticker data-completed={completed || undefined}
    style={{ viewTransitionName: transitionName }}>
    <summary className={styles.summary}>
      <span className={styles.topline}><span className={hot ? styles.hot : styles.meta}>{meta}</span><ChevronDown aria-hidden="true" size={14} className={styles.chevron} /></span>
      <span className={styles.title}>{title}</span>
    </summary>
    <div className={styles.content}>{children}</div>
  </details>;
}

export function StickerAction({ children, onClick }: { children: ReactNode; onClick: () => void | Promise<void> }) {
  const t = useT();
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const run = async () => {
    setBusy(true); setFailed(false);
    try { await onClick(); } catch { setFailed(true); } finally { setBusy(false); }
  };
  return <div className={styles.actionGroup}>
    <button type="button" className={styles.action} disabled={busy} aria-busy={busy} onClick={run}>{children}</button>
    {failed && <p role="alert" className={styles.error}>{t("home.stickers.actionFailed")}</p>}
  </div>;
}

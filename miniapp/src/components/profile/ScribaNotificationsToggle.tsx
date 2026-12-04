"use client";
import { useEffect, useState } from "react";
import { fetchScribaNotifications, setScribaNotifications } from "@/lib/api";
import { Toggle } from "@/components/ui/Toggle";
import { useT } from "@/components/roy/nav";

export function ScribaNotificationsToggle() {
  const t = useT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchScribaNotifications().then((v) => { if (alive) setEnabled(v.enabled); })
      .catch(() => { if (alive) setError("load"); });
    return () => { alive = false; };
  }, []);
  const flip = async () => {
    if (enabled === null || busy) return;
    setBusy(true);
    setError(null);
    try { setEnabled((await setScribaNotifications(!enabled)).enabled); }
    catch { setError("save"); }
    finally { setBusy(false); }
  };
  const label = t("settings.scribaNotifications.title");
  return (
    <div className="space-y-1 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-ink">{label}</span>
        {enabled === null && !error
          ? <span className="text-xs text-muted-foreground">{t("settings.scribaNotifications.loading")}</span>
          : enabled !== null && <Toggle on={enabled} onChange={flip} ariaLabel={label} className={busy ? "opacity-60" : undefined} />}
      </div>
      <p className="text-xs text-muted-foreground">{t("settings.scribaNotifications.description")}</p>
      {error && <p className="text-xs text-destructive" role="alert">{error === "load"
        ? t("settings.scribaNotifications.loadFailed")
        : t("settings.scribaNotifications.saveFailed")}</p>}
    </div>
  );
}

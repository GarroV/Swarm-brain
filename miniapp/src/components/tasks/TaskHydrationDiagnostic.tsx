import { useT } from "@/components/roy/nav";

export function TaskHydrationDiagnostic({ code }: { code: string }) {
  const t = useT();
  return <span className="w-full break-all text-xs text-ink-soft">{t("tasks.detail.diagnostic", { code })}</span>;
}

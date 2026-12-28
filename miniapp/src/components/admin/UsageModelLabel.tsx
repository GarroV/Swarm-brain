"use client";
import { useT } from "@/components/roy/nav";
export function UsageModelLabel({ provider, model, source }: { provider?: string; model: string; source?: string | null }) {
  const t = useT();
  return <>
    {provider && <span className="mr-1">{provider}</span>}{model}
    {source && <span className="block text-[11px]">{source === "workspace" ? t("admin.textProvider.source.workspace") : t("admin.textProvider.source.server")}</span>}
  </>;
}

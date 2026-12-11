"use client";
import { useEffect, useState } from "react";
import { fetchClaudeInstructions, fetchMcpSetup, mintMcpToken } from "@/lib/api";
import { IntegrationStatusLine } from "@/components/profile/IntegrationStatusLine";
import { STALE_DAYS } from "@/lib/integrationStatus";
import { useT } from "@/components/roy/nav";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";

// Зеркало бот-команды /setup: минт MCP-токена (Claude Desktop) + однострочник установки.
// Токен отдельный от рекордера, живёт 3 месяца и продлевается при использовании.

const COPIED_MS = 2000;

async function copyText(text: string, onCopied: (v: boolean) => void): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    onCopied(true);
    setTimeout(() => onCopied(false), COPIED_MS);
  } catch { /* clipboard недоступен — пользователь скопирует из блока ниже вручную */ }
}

export function ClaudeDesktopSection() {
  const t = useT();
  const confirm = useConfirm();
  const [active, setActive] = useState<boolean | null>(null);
  // undefined — сервер ещё не отдаёт поле; null — клиент ни разу не обращался.
  const [lastSeenAt, setLastSeenAt] = useState<string | null | undefined>(undefined);
  const [oneLiner, setOneLiner] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  const [copied, setCopied] = useState(false);
  // Инструкции для проекта Claude Desktop (зеркало /claude): грузятся по клику, сразу в буфер.
  const [instructions, setInstructions] = useState<string | null>(null);
  const [loadingInstr, setLoadingInstr] = useState(false);
  const [copiedInstr, setCopiedInstr] = useState(false);

  useEffect(() => {
    fetchMcpSetup().then((s) => { setActive(s.active); setLastSeenAt(s.lastSeenAt); }).catch(() => setActive(false));
  }, []);

  const getInstructions = async () => {
    setLoadingInstr(true);
    try {
      const { instructions: text } = await fetchClaudeInstructions();
      setInstructions(text);
      await copyText(text, setCopiedInstr);
    } finally {
      setLoadingInstr(false);
    }
  };

  const getCommand = async (reissue: boolean) => {
    if (reissue && !(await confirm({
      title: t("settings.claudeDesktop.reissueTitle"),
      description: t("settings.claudeDesktop.reissueDescription"),
      confirmText: t("settings.claudeDesktop.reissueConfirm"),
    }))) return;
    setMinting(true);
    try {
      const { oneLiner: cmd } = await mintMcpToken();
      setOneLiner(cmd);
      setActive(true);
    } finally {
      setMinting(false);
    }
  };

  const instrLabel = loadingInstr
    ? t("settings.claudeDesktop.preparing")
    : copiedInstr
    ? t("settings.claudeDesktop.copied")
    : instructions
    ? t("settings.claudeDesktop.copyAgain")
    : t("settings.claudeDesktop.projectInstructions");

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("settings.claudeDesktop.description")}</p>

      {active && !oneLiner && <IntegrationStatusLine active lastSeenAt={lastSeenAt} staleDays={STALE_DAYS.claude} />}

      {!oneLiner ? (
        <Button size="sm" onClick={() => getCommand(active ?? false)} disabled={minting || active === null} className="w-full">
          {minting
            ? t("settings.claudeDesktop.preparing")
            : active
            ? t("settings.claudeDesktop.reissueCommand")
            : t("settings.claudeDesktop.getCommand")}
        </Button>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t("settings.claudeDesktop.step1")}</p>
          <div className="rounded-lg border bg-muted/50 p-2.5">
            <code className="block break-all text-xs">{oneLiner}</code>
          </div>
          <Button size="sm" variant="secondary" onClick={() => copyText(oneLiner, setCopied)} className="w-full">
            {copied ? t("settings.claudeDesktop.copied") : t("settings.claudeDesktop.copyCommand")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("settings.claudeDesktop.step2")}</p>
          <p className="text-xs text-muted-foreground">{t("settings.claudeDesktop.step3")}</p>
        </div>
      )}

      <div className="space-y-2 border-t pt-3">
        <p className="text-xs text-muted-foreground">{t("settings.claudeDesktop.projectHint")}</p>
        <Button size="sm" variant="secondary" onClick={getInstructions} disabled={loadingInstr} className="w-full">
          {instrLabel}
        </Button>
        {instructions && (
          <div className="max-h-40 overflow-y-auto rounded-lg border bg-muted/50 p-2.5">
            <code className="block whitespace-pre-wrap break-words text-xs">{instructions}</code>
          </div>
        )}
      </div>
    </div>
  );
}

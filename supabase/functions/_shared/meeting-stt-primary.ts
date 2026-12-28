import { type ModelAuth, openaiFetch } from "./meeting-processor.ts";
import { ExternalFetchError } from "./external-fetch.ts";
import { sttAvailabilityFailure, SttFailure } from "./stt-reserve.ts";
import { glossaryWhisperHint } from "./glossary.ts";
import { refineWhisperReply, type WhisperReply } from "./whisper-segments.ts";
import type { ConfidenceCount } from "./transcript-quality.ts";
import type { Segment } from "./speakers.ts";

export async function transcribeAudio(
  auth: ModelAuth,
  audio: Blob,
  filename: string,
  languageHint?: string,
  withGlossary = true,
  signal?: AbortSignal,
): Promise<{ segments: Segment[]; language?: string; viaFallback: boolean; conf?: ConfidenceCount }> {
  const form = new FormData();
  form.append("file", audio, filename);
  form.append("model", "whisper-1");
  form.append("response_format", "verbose_json");
  // Хинт написания имён собственных (Wolt/Београд/Нови Сад…) — снижает мишеринг Whisper.
  // best-effort: `prompt` в Whisper только смещает распознавание, не гарантирует.
  // Запись бота идёт без подсказки: профиль бота, #620 (`useGlossaryHint`).
  if (withGlossary) form.append("prompt", glossaryWhisperHint());
  // languageHint (ISO-639-1) — пин языка встречи для дорожки, чей автодетект ненадёжен (тихий/
  // молчащий микрофон Whisper иначе детектит как английский и генерит галлюцинации-«аутро»).
  // ВАЖНО: на hosted OpenAI API `language` — это ТОЛЬКО хинт распознавания, он НИКОГДА не переводит
  // речь (перевод живёт лишь на отдельном /translations, всегда только в английский). Прежний
  // комментарий «language="ru" переводил всё на русский» был ошибочным диагнозом — пин безопасен.
  if (languageHint) form.append("language", languageHint);
  let res: Response;
  try {
    res = await openaiFetch(
      auth,
      "https://api.openai.com/v1/audio/transcriptions",
      {
        method: "POST",
        body: form,
      },
      signal,
      1,
      "meeting:transcription",
    );
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ExternalFetchError) throw new SttFailure("openai_stt_unavailable", true);
    throw error;
  }
  if (!res.ok) {
    const failure = await res.json().catch(() => null) as { error?: { code?: unknown } } | null;
    throw new SttFailure(`openai_stt_http_${res.status}`, sttAvailabilityFailure(res.status, failure?.error?.code));
  }
  const data = await res.json();
  const d = data as WhisperReply & {
    language?: string; // язык, определённый Whisper (имя на англ.: "russian"/"english"/…)
  };
  const { segments, viaFallback, conf } = refineWhisperReply(d);
  return { segments, language: typeof d.language === "string" ? d.language : undefined, viaFallback, conf };
}

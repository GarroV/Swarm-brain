import { describe, expect, it } from "vitest";

import { LOGIN_ALERT_LANGUAGES, loginAlertText } from "./login-alert-text.ts";

function placeholders(text: string): string[] {
  return (text.match(/\{\w+\}/gu) ?? []).toSorted((a, b) => a.localeCompare(b));
}

describe("login-alert dictionaries", () => {
  it("every registered language has all English keys, nonempty values and matching placeholders", () => {
    const english = LOGIN_ALERT_LANGUAGES.find((language) => language.code === "en");
    expect(english).toBeDefined();
    for (const language of LOGIN_ALERT_LANGUAGES) {
      expect(Object.keys(language.dictionary).toSorted((a, b) => a.localeCompare(b))).toEqual(
        Object.keys(english?.dictionary ?? {}).toSorted((a, b) => a.localeCompare(b)),
      );
      for (const [key, value] of Object.entries(language.dictionary)) {
        expect(value.trim()).not.toBe("");
        const reference = Object.entries(english?.dictionary ?? {}).find(([name]) => name === key);
        expect(placeholders(value)).toEqual(placeholders(reference?.[1] ?? ""));
      }
    }
  });

  it("unknown language uses English and regional tags resolve through the registry", () => {
    expect(loginAlertText("probeFailed", "network unavailable", "unknown")).toBe(
      loginAlertText("probeFailed", "network unavailable", "en"),
    );
    expect(loginAlertText("probeRecovered", "", "RU-ru")).toBe(
      "🟢 Scriba: проверка входа Google снова работает.",
    );
    expect(loginAlertText("broken", "", "unknown")).toContain("Reason: no reason provided.");
  });

  it("inserts the reason literally even when it contains replacement tokens", () => {
    expect(loginAlertText("probeFailed", "$&", "en")).toContain("Reason: $&.");
  });
});

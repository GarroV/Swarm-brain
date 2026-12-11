type Insets = { top: number; bottom: number; left: number; right: number };
export type MiniApp = {
  initData: string;
  ready(): void;
  expand(): void;
  disableVerticalSwipes?(): void;
  openLink?(url: string): void;
  platform?: string;
  isVersionAtLeast?(version: string): boolean;
  requestFullscreen?(): void;
  safeAreaInset?: Insets;
  contentSafeAreaInset?: Insets;
  onEvent?(event: string, callback: () => void): void;
};

let login: Promise<void> | null = null;
export class MiniAppAuthError extends Error {
  constructor(public status: number) { super("Mini App sign-in failed"); }
}

export function telegramApp(): MiniApp | null {
  if (typeof window === "undefined") return null;
  const app = (window as unknown as { Telegram?: { WebApp?: MiniApp } }).Telegram?.WebApp;
  return app?.initData ? app : null;
}

export function miniAppKeyBlocked(): boolean {
  if (!telegramApp()) return false;
  const policy = (document as unknown as { permissionsPolicy?: { allowsFeature(name: string): boolean }; featurePolicy?: { allowsFeature(name: string): boolean } });
  const active = policy.permissionsPolicy ?? policy.featurePolicy;
  return active ? !active.allowsFeature("publickey-credentials-get") || !active.allowsFeature("publickey-credentials-create") : false;
}

/** Insets include Telegram's floating controls in full-screen mode. */
export function configureMiniAppViewport(tg: MiniApp): void {
  document.documentElement.dataset.telegram = "true";
  const update = () => {
    for (const edge of ["top", "bottom", "left", "right"] as const) {
      const inset = Math.max(0, tg.safeAreaInset?.[edge] ?? 0) + Math.max(0, tg.contentSafeAreaInset?.[edge] ?? 0);
      document.documentElement.style.setProperty(`--swarm-tg-${edge}`, `${inset}px`);
    }
  };
  update();
  for (const event of ["safeAreaChanged", "contentSafeAreaChanged", "fullscreenChanged"]) tg.onEvent?.(event, update);
  tg.expand();
  tg.disableVerticalSwipes?.();
  if (tg.isVersionAtLeast?.("8.0")) {
    try { tg.requestFullscreen?.(); } catch { /* Older desktop clients retain the expanded view. */ }
  }
}

/** Probe the actual authenticator, not just the existence of the WebAuthn constructor. */
export async function miniAppSupportsKey(): Promise<boolean> {
  if (miniAppKeyBlocked() || typeof PublicKeyCredential === "undefined") return false;
  // WKWebView cannot use this relying party without associated domains in Telegram itself.
  const platform = telegramApp()?.platform;
  if (platform === "ios" || platform === "macos") return false;
  try { return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); }
  catch { return false; }
}

/** The existing mobile application, launched by Telegram; regular browser sessions are unchanged. */
export function prepareMiniApp(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const tg = telegramApp();
  if (!tg?.initData) return Promise.resolve();
  if (!login) {
    tg.ready();
    configureMiniAppViewport(tg);
    login = fetch("/api/auth/miniapp", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ init_data: tg.initData }),
    }).then((response) => {
      if (!response.ok) {
        throw new MiniAppAuthError(response.status);
      }
    }).catch((error) => { login = null; throw error; });
  }
  return login;
}

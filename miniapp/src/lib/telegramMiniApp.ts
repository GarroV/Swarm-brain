type MiniApp = {
  initData: string;
  ready(): void;
  expand(): void;
  disableVerticalSwipes?(): void;
  openLink?(url: string): void;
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

/** The existing mobile application, launched by Telegram; regular browser sessions are unchanged. */
export function prepareMiniApp(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const tg = telegramApp();
  if (!tg?.initData) return Promise.resolve();
  if (!login) {
    tg.ready();
    tg.expand();
    tg.disableVerticalSwipes?.();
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

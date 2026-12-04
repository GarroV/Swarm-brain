type Request = <T>(path: string, options?: RequestInit) => Promise<T>;

export function createScribaNotificationsApi(request: Request, mock: boolean) {
  let enabled = true;
  return {
    fetchScribaNotifications: () => mock
      ? Promise.resolve({ enabled })
      : request<{ enabled: boolean }>("/scriba/notifications"),
    setScribaNotifications: (next: boolean) => {
      if (mock) { enabled = next; return Promise.resolve({ enabled }); }
      return request<{ enabled: boolean }>("/scriba/notifications", {
        method: "PUT", body: JSON.stringify({ enabled: next }),
      });
    },
  };
}

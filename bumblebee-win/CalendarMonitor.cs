namespace BumblebeeWin;

public sealed record CalendarCall(string Key, string Title, DateTimeOffset? Start, DateTimeOffset? End,
    string Room, string? Open, bool Covered);
public sealed record CalendarSnapshot(List<CalendarCall> Calls, string? Reason);

public sealed class CalendarMonitor
{
    private readonly HashSet<string> reminded = [];
    private string? previous;
    public CalendarSnapshot Snapshot { get; private set; } = new([], null);
    public DateTimeOffset? LastSuccess { get; private set; }
    public string Message { get; private set; } = Words.Russian ? "Календарь ещё не проверен" : "Calendar not checked yet";
    public CalendarCall? Accept(CalendarSnapshot snapshot, DateTimeOffset now, bool recording)
    {
        Snapshot = snapshot; LastSuccess = now;
        Message = snapshot.Reason switch {
            "token_refresh_failed" => Words.Russian ? "Переподключите Google Calendar в Рое" : "Reconnect Google Calendar in Swarm",
            "google_not_connected" => Words.Russian ? "Google Calendar не подключён в Рое" : "Connect Google Calendar in Swarm",
            _ => (Words.Russian ? "Календарь обновлён: " : "Calendar updated: ") + now.ToLocalTime().ToString("HH:mm")
        };
        var keys = snapshot.Calls.Select(x => x.Key).ToHashSet();
        var fingerprint = string.Join("|", snapshot.Calls.Select(x => x.Key).Order());
        if (previous is not null && previous != fingerprint)
            Diagnostics.Write("calendar_changed", new { added = snapshot.Calls.Count(x => !previous.Split('|').Contains(x.Key)),
                removed = previous.Split('|', StringSplitOptions.RemoveEmptyEntries).Count(x => !keys.Contains(x)) });
        previous = fingerprint;
        Diagnostics.Write("calendar_sync", new { calls = snapshot.Calls.Count, reason = snapshot.Reason,
            covered = snapshot.Calls.Count(x => x.Covered) });
        // Only calendars with a bounded time window produce reminders; opening a browser is never admission.
        var call = snapshot.Calls.FirstOrDefault(x => !x.Covered && x.Start is not null &&
            x.Start <= now.AddMinutes(3) && (x.End ?? x.Start.Value.AddHours(1)) > now && !reminded.Contains(x.Key));
        if (recording || call is null) return null;
        reminded.Add(call.Key);
        if (reminded.Count > 256) { reminded.IntersectWith(keys); reminded.Add(call.Key); }
        return call;
    }
    public void Failure(Exception error)
    {
        Message = error is ApiFailure { Status: 401 or 403 }
            ? Words.InvalidKey
            : (Words.Russian ? "Календарь недоступен; последнее обновление: " : "Calendar offline; last sync: ") +
                (LastSuccess?.ToLocalTime().ToString("HH:mm") ?? "—");
        Diagnostics.Error("calendar_sync", error);
    }
}

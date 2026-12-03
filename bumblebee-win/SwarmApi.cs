using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;

namespace BumblebeeWin;

public sealed record BoardTask(string Id, string Title);
public sealed record BoardMeeting(string Id, string Title, string Time, string? Join, string? CalendarKey, string? RoomUrl = null);
public sealed record Today(List<BoardTask> Tasks, List<BoardMeeting> Meetings);
public sealed class ApiFailure(int status) : Exception(status is 401 or 403 ? Words.InvalidKey : $"HTTP {status}")
{
    public int Status { get; } = status;
}

public sealed class RecordingOwnerMismatch() : Exception(Words.OtherAccount);

public sealed class SwarmApi : IDisposable
{
    public const string Base = "https://api.swarm-team.app/functions/v1/";
    public const string Web = "https://swarm-team.app";
    private readonly HttpClient client;
    private string? jwt;
    public long? AccountId { get; private set; }
    private DateTimeOffset jwtAt;
    public SwarmApi(string token, HttpMessageHandler? handler = null)
    {
        client = handler is null ? new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) : new(handler);
        client.BaseAddress = new Uri(Base);
        client.Timeout = TimeSpan.FromMinutes(15);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        client.DefaultRequestHeaders.UserAgent.ParseAdd("bumblebee-win/" + UpdateService.Current);
    }
    private static async Task<JsonDocument> Json(HttpResponseMessage response)
    {
        using (response)
        {
            if (!response.IsSuccessStatusCode) throw new ApiFailure((int)response.StatusCode);
            return JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        }
    }
    public async Task Validate()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        using var json = await Json(await client.GetAsync("meeting-current", timeout.Token));
        await Jwt();
    }
    private async Task<string> Jwt()
    {
        if (jwt is not null && DateTimeOffset.UtcNow - jwtAt < TimeSpan.FromHours(10)) return jwt;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        using var json = await Json(await client.PostAsJsonAsync("meeting-webtoken", new { }, timeout.Token));
        jwt = json.RootElement.GetProperty("jwt").GetString()!;
        AccountId = json.RootElement.GetProperty("telegram_id").GetInt64();
        jwtAt = DateTimeOffset.UtcNow;
        return jwt;
    }
    public async Task<Today> GetToday()
    {
        var tz = (int)TimeZoneInfo.Local.GetUtcOffset(DateTime.Now).TotalMinutes;
        using var request = new HttpRequestMessage(HttpMethod.Get,
            $"swarm-api/board/today?date={DateTime.Now:yyyy-MM-dd}&tz_offset={tz}");
        request.Headers.Authorization = new("Bearer", await Jwt());
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        using var json = await Json(await client.SendAsync(request, timeout.Token));
        var root = json.RootElement;
        static string? S(JsonElement e, string key) => e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        var tasks = new List<BoardTask>();
        if (root.TryGetProperty("tasks", out var list))
            foreach (var e in list.EnumerateArray()) tasks.Add(new(S(e, "id")!, S(e, "title") ?? ""));
        var meetings = new List<BoardMeeting>();
        if (root.TryGetProperty("meetings", out list))
            foreach (var e in list.EnumerateArray())
            {
                var time = DateTimeOffset.TryParse(S(e, "starts_at"), out var t) ? t.ToLocalTime().ToString("HH:mm") : "";
                meetings.Add(new(S(e, "id") ?? "", S(e, "title") ?? Words.Meeting, time,
                    e.TryGetProperty("open_url", out var open) ? (open.ValueKind == JsonValueKind.String ? open.GetString() : null) : S(e, "join_url"), S(e, "identity_key"), S(e, "join_url")));
            }
        return new(tasks, meetings);
    }
    public async Task SendDiagnostics(string kind, string[] lines)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        using var response = await client.PostAsJsonAsync("recorder-diag", new { kind, lines }, timeout.Token);
        if (!response.IsSuccessStatusCode) throw new ApiFailure((int)response.StatusCode);
    }
    public async Task<CalendarSnapshot> GetCalendar()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        using var json = await Json(await client.GetAsync("meeting-current", timeout.Token));
        var root = json.RootElement;
        static string? S(JsonElement e, string key) => e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        static DateTimeOffset? D(JsonElement e, string key) => DateTimeOffset.TryParse(S(e, key), out var date) ? date : null;
        static HashSet<string> Keys(JsonElement r, string name) => r.TryGetProperty(name, out var a) && a.ValueKind == JsonValueKind.Array
            ? a.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToHashSet() : [];
        var covered = Keys(root, "recorded_now"); covered.ExceptWith(Keys(root, "backup_available"));
        var raw = root.TryGetProperty("meetings", out var list) && list.ValueKind == JsonValueKind.Array ? list.EnumerateArray().ToArray()
            : root.TryGetProperty("meeting", out var one) && one.ValueKind == JsonValueKind.Object ? [one] : Array.Empty<JsonElement>();
        var calls = new List<CalendarCall>();
        foreach (var e in raw)
        {
            var key = S(e, "identity_key"); var room = S(e, "join_url");
            if (string.IsNullOrEmpty(key) || !Uri.TryCreate(room, UriKind.Absolute, out var uri) || uri.Scheme != "https") continue;
            calls.Add(new(key, S(e, "title") ?? Words.Meeting, D(e, "started_at"), D(e, "ended_at"), room!,
                e.TryGetProperty("open_url", out var open) ? (open.ValueKind == JsonValueKind.String ? open.GetString() : null) : room, covered.Contains(key)));
        }
        return new(calls, S(root, "reason"));
    }
    public async Task CompleteTask(string id)
    {
        using var request = new HttpRequestMessage(HttpMethod.Patch, "swarm-api/tasks/" + Uri.EscapeDataString(id));
        request.Headers.Authorization = new("Bearer", await Jwt());
        request.Content = JsonContent.Create(new { status = "done" });
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        using var response = await client.SendAsync(request, timeout.Token);
        if (!response.IsSuccessStatusCode) throw new ApiFailure((int)response.StatusCode);
    }
    public async Task Upload(Recording recording)
    {
        await Jwt();
        if (recording.AccountId is not null && recording.AccountId != AccountId) throw new RecordingOwnerMismatch();
        recording.AccountId = AccountId;
        recording.Save();
        using var claim = await Json(await client.PostAsJsonAsync("meeting-claim", new
        {
            identity_kind = recording.CalendarKey is null ? "manual" : "calendar",
            identity_key = recording.CalendarKey ?? "manual:" + recording.Id,
            title = string.IsNullOrWhiteSpace(recording.Title) ? null : recording.Title,
            started_at = recording.StartedAt.ToString("O"),
            ended_at = recording.StartedAt.AddSeconds(recording.Seconds).ToString("O"),
            recorded_seconds = recording.Seconds, mic_start_offset = 0,
            agent_version = "bumblebee-win/" + UpdateService.Current, join_url = recording.JoinUrl
        }));
        recording.MeetingId = claim.RootElement.GetProperty("meeting_id").GetString();
        if (claim.RootElement.GetProperty("decision").GetString() != "transcribe")
        {
            recording.State = "deferred"; recording.Save(); return;
        }
        recording.Save();
        using var form = new MultipartFormDataContent();
        form.Add(new StringContent(recording.MeetingId!), "meeting_id");
        void Track(string prefix, List<AudioPart> parts)
        {
            var manifest = parts.Select((p, i) => new { name = $"{prefix}_{i}", offset = p.Offset }).ToArray();
            form.Add(new StringContent(JsonSerializer.Serialize(manifest)), prefix + "_parts");
            for (var i = 0; i < parts.Count; i++)
            {
                var path = recording.PartPath(parts[i]);
                if (new FileInfo(path).Length > 25 * 1024 * 1024) throw new IOException(Words.PartTooLarge);
                var content = new StreamContent(File.OpenRead(path));
                content.Headers.ContentType = new("audio/mp4");
                form.Add(content, $"{prefix}_{i}", Path.GetFileName(path));
            }
        }
        Track("sys", recording.System); Track("mic", recording.Microphone);
        using var response = await client.PostAsync("meeting-ingest", form);
        if (!response.IsSuccessStatusCode) throw new ApiFailure((int)response.StatusCode);
        recording.State = "uploaded";
        recording.Save(); // Acceptance retains every local audio file.
    }
    public void CancelPending() => client.CancelPendingRequests();
    public void Dispose() => client.Dispose();
}

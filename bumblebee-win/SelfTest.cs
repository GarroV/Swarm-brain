using System.Net;
using System.Net.Http;
using System.Text;
using System.Globalization;
using System.Windows;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace BumblebeeWin;

public static class SelfTest
{
    private static int checks;
    private static readonly List<string> evidence = [];
    private static void Check(bool condition, string name)
    {
        if (!condition) throw new InvalidOperationException(name);
        checks++; evidence.Add(name);
    }
    private static string Output(string[] args)
    {
        var index = Array.IndexOf(args, "--output");
        var path = index >= 0 ? args[index + 1] : Path.Combine(Path.GetTempPath(), "BumblebeeWinChecks");
        Directory.CreateDirectory(path); return path;
    }
    private static void Isolate() => Paths.Root = Path.Combine(Path.GetTempPath(), "BumblebeeWin-" + Guid.NewGuid());
    private static void Report(string folder, string name, Exception? error = null)
    {
        Paths.WriteJson(Path.Combine(folder, name + ".json"), new {
            passed = error is null, checks, evidence, error = error?.GetType().Name,
            detail = error?.Message, windows = Environment.OSVersion.VersionString
        });
    }
    public static async Task<int> Run(string[] args)
    {
        Isolate(); var output = Output(args);
        try
        {
            await Contracts();
            await OperationsContracts();
            if (args.Contains("--audio")) await Capture();
            Report(output, "selftest"); Directory.Delete(Paths.Root, true); return 0;
        }
        catch (Exception e) { Report(output, "selftest", e); return 1; }
    }
    private static async Task Contracts()
    {
        Check(CredentialInput.Extract("curl fixture | SWARM_TOKEN='fixture-key' bash") == "fixture-key", "web setup command imports only credential and never executes shell");
        var settings = new Settings { Token = new string('x', 40) };
        settings.Save();
        Check(Settings.Load().Token == settings.Token, "DPAPI current-user credential roundtrip");
        Check(!Encoding.UTF8.GetString(File.ReadAllBytes(Path.Combine(Paths.Root, "settings.dpapi"))).Contains(settings.Token), "credential not stored as plaintext");
        var recording = new Recording { Title = "Protocol fixture", Seconds = 2 };
        Directory.CreateDirectory(recording.Folder);
        File.WriteAllBytes(Path.Combine(recording.Folder, "system.m4a"), [1, 2, 3, 4]);
        File.WriteAllBytes(Path.Combine(recording.Folder, "mic.m4a"), [5, 6, 7, 8]);
        recording.System = [new("system.m4a", 0)]; recording.Microphone = [new("mic.m4a", 0)];
        recording.State = "prepared"; recording.Save();
        var handler = new FixtureApi { FailUpload = true };
        using var api = new SwarmApi(settings.Token, handler);
        var failed = false;
        try { await api.Upload(recording); } catch (ApiFailure) { failed = true; }
        Check(failed && recording.State != "uploaded", "failed upload is not reported as accepted");
        Check(File.Exists(recording.PartPath(recording.System[0])) && Recording.Pending().Count == 1, "offline audio and queue entry retained");
        handler.FailUpload = false;
        await api.Upload(recording);
        Check(recording.State == "uploaded" && handler.Uploads == 2, "retry sends existing audio successfully");
        Check(handler.Keys.Distinct().Count() == 1, "retry keeps original meeting identity");
        Check(handler.ValidMultipart, "system and microphone multipart manifests match ingest contract");
        Check(File.Exists(recording.PartPath(recording.System[0])), "accepted upload retains local audio");
        handler.Defer = true;
        await api.Upload(recording);
        Check(recording.State == "deferred" && handler.Uploads == 2 && File.Exists(recording.PartPath(recording.System[0])), "server arbitration retains audio without unauthorized upload");
        handler.Defer = false;
        var other = new FixtureApi { Owner = 2 };
        using var otherApi = new SwarmApi(new string('y', 40), other);
        var rejected = false;
        try { await otherApi.Upload(recording); } catch (RecordingOwnerMismatch) { rejected = true; }
        Check(rejected && other.Keys.Count == 0 && other.Uploads == 0, "saved audio stays with its original authenticated account");
        var board = await api.GetToday();
        Check(board.Tasks.Count == 4 && board.Meetings.Count == 3, "board and JWT exchange parsed");
        await api.CompleteTask(board.Tasks[0].Id);
        Check(handler.Completed == 1, "task completion uses authenticated task route");
        var denied = new FixtureApi { Deny = true };
        using var deniedApi = new SwarmApi(new string('z', 40), denied);
        var unauthorized = false;
        try { await deniedApi.Validate(); } catch (ApiFailure e) { unauthorized = e.Status == 401; }
        Check(unauthorized && Settings.Load().Token == settings.Token, "401 cannot replace saved credential");
        var recovery = Path.Combine(Paths.Root, "crashed.wav");
        using (var writer = new WaveFileWriter(recovery, new WaveFormat(48000, 16, 1))) writer.Write(new byte[96000], 0, 96000);
        using (var stream = new FileStream(recovery, FileMode.Open, FileAccess.Write))
        { stream.Position = 4; stream.Write(new byte[4]); }
        AudioSession.RepairWave(recovery);
        using var recovered = new WaveFileReader(recovery);
        Check(Math.Abs(recovered.TotalTime.TotalSeconds - 1) < 0.01, "interrupted WAV header repaired without deleting samples");
    }
    private static async Task OperationsContracts()
    {
        using var rsa = System.Security.Cryptography.RSA.Create(2048);
        var payload = JsonSerializer.Serialize(new UpdateDescriptor("0.3.0", "https://github.com/GarroV/Swarm-brain/releases/download/bumblebee-win-0.3.0/bumblebee-win.exe", new string('a', 64), 2048, DateTimeOffset.UtcNow.AddDays(30)));
        var signature = Convert.ToBase64String(rsa.SignData(Encoding.UTF8.GetBytes(payload), System.Security.Cryptography.HashAlgorithmName.SHA256, System.Security.Cryptography.RSASignaturePadding.Pkcs1));
        var envelope = JsonSerializer.Serialize(new SignedUpdate(payload, signature));
        Check(UpdateService.Verify(envelope, rsa.ExportSubjectPublicKeyInfoPem(), DateTimeOffset.UtcNow).Version == "0.3.0", "signed Windows update manifest accepted");
        var rejected = false;
        try { UpdateService.Verify(envelope.Replace("0.3.0", "0.4.0"), rsa.ExportSubjectPublicKeyInfoPem(), DateTimeOffset.UtcNow); }
        catch (System.Security.Cryptography.CryptographicException) { rejected = true; }
        Check(rejected && !UpdateService.AllowedAsset("https://example.org/bumblebee-win.exe"), "tampered manifest and foreign update host rejected");
        var monitor = new CalendarMonitor(); var now = DateTimeOffset.UtcNow;
        var call = new CalendarCall("fixture", "Private fixture title", now.AddMinutes(1), now.AddHours(1), "https://meet.google.com/fixture", null, false);
        Check(monitor.Accept(new([call], null), now, false) is not null && monitor.Accept(new([call], null), now, false) is null, "calendar reminds once without starting recording");
        Check(new CalendarMonitor().Accept(new([call with { Covered = true }], null), now, false) is null, "calendar does not remind for already covered meeting");
        monitor.Accept(new([], null), now, false); monitor.Failure(new ApiFailure(401));
        Check(monitor.Snapshot.Calls.Count == 0 && monitor.Message == Words.InvalidKey, "removed calendar meeting and expired credential are reflected");
        using var handler = new FixtureApi(); using var api = new SwarmApi(new string('d', 40), handler);
        Diagnostics.Write("fixture", new { pending = 1 });
        Check(await Diagnostics.Send(api) && handler.DiagnosticsReceived && !string.Join("", Diagnostics.Tail()).Contains(call.Title), "per-user diagnostics contract excludes meeting content");
    }
    private static async Task Capture()
    {
        var recording = new Recording { Title = "Audio fixture" };
        var session = await AudioSession.Start(recording);
        await using var playback = new WasapiPlayerBuilder().Build();
        playback.Init(new SignalGenerator(48000, 2) { Frequency = 440, Gain = 0.025 }.ToWaveProvider16());
        playback.Play();
        var peak = 0f;
        for (var i = 0; i < 20; i++) { await Task.Delay(100); peak = Math.Max(peak, session.SystemLevel); }
        playback.Stop();
        await Task.Delay(1000); // The following silence must not shorten either track.
        await session.Stop();
        Check(recording.System.Count > 0 && recording.Microphone.Count > 0, "real WASAPI system and microphone capture");
        using var system = new MediaFoundationReader(recording.PartPath(recording.System[0]));
        using var mic = new MediaFoundationReader(recording.PartPath(recording.Microphone[0]));
        Check(system.TotalTime.TotalSeconds >= 2.8 && mic.TotalTime.TotalSeconds >= 2.8, "silence preserves elapsed audio duration");
        Check(Math.Abs(system.TotalTime.TotalSeconds - mic.TotalTime.TotalSeconds) < 0.15, "two tracks share one timeline");
        using var raw = new WaveFileReader(Path.ChangeExtension(recording.PartPath(recording.System[0]), ".wav"));
        var samples = new byte[8192]; var savedPeak = 0;
        int bytes;
        while ((bytes = raw.Read(samples.AsSpan())) > 0)
            for (var i = 0; i + 1 < bytes; i += 2) savedPeak = Math.Max(savedPeak, Math.Abs((int)BitConverter.ToInt16(samples, i)));
        Check(savedPeak > 3, "loopback contains the application's test tone");
        Check(peak > 0.0001 && session.SystemLevel < peak * 0.5, "live meters show audio and decay during silence");
        evidence.Add($"audio_seconds={system.TotalTime.TotalSeconds:0.00}; loopback_peak={savedPeak / 32768f:0.0000}");
    }
    public static int RunUi(string[] args)
    {
        CultureInfo.CurrentUICulture = CultureInfo.GetCultureInfo("ru-RU");
        Isolate(); var output = Output(args);
        var app = new System.Windows.Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var exitCode = 0;
        app.Startup += async (_, _) =>
        {
            MainWindow? window = null;
            try
            {
                var handler = new FixtureApi();
                window = new MainWindow(new Settings(), new SwarmApi(new string('x', 40), handler));
                window.Show(); await window.RefreshBoard(); await Task.Delay(500);
                Check(window.IsVisible && !window.IsCompact, "today screen shown");
                window.Snapshot(Path.Combine(output, "bumblebee-win-today.png"));
                window.Collapse(); await Task.Delay(150);
                Check(window.IsCompact, "bee collapses to one compact surface");
                window.Expand(); await Task.Delay(150);
                Check(!window.IsCompact && window.IsVisible, "bee expands to today");
                await window.ToggleRecording();
                Check(window.IsRecording, "record button starts physical audio capture");
                await Task.Delay(1800);
                window.Snapshot(Path.Combine(output, "bumblebee-win-recording.png"));
                await window.ToggleRecording();
                Check(!window.IsRecording, "stop button saves audio");
                await window.PendingSend;
                for (var i = 0; i < 40 && handler.Uploads == 0; i++) await Task.Delay(100);
                Check(handler.Uploads == 1 && handler.ValidMultipart, "UI stop sends captured tracks through ingest contract");
                await window.Quit(); Directory.Delete(Paths.Root, true);
                Report(output, "ui-check");
            }
            catch (Exception e)
            {
                exitCode = 1;
                Report(output, "ui-check", e);
                if (window is not null) await window.Quit();
                app.Shutdown(1);
            }
        };
        app.Run();
        return exitCode;
    }
}

internal sealed class FixtureApi : HttpMessageHandler
{
    public bool FailUpload, Deny, ValidMultipart, Defer;
    public int Uploads, Completed;
    public bool DiagnosticsReceived;
    public long Owner = 1;
    public List<string> Keys { get; } = [];
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        if (Deny) return new(HttpStatusCode.Unauthorized);
        var path = request.RequestUri!.AbsolutePath;
        object response = new { ok = true };
        if (path.EndsWith("meeting-webtoken")) response = new { jwt = "fixture-session", telegram_id = Owner };
        else if (path.EndsWith("recorder-diag"))
        {
            using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(token));
            DiagnosticsReceived = body.RootElement.GetProperty("lines").GetArrayLength() > 0 && request.Headers.Authorization?.Scheme == "Bearer";
        }
        else if (path.EndsWith("meeting-current")) response = new { meetings = Array.Empty<object>(), reason = "google_not_connected" };
        else if (path.EndsWith("meeting-claim"))
        {
            using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(token));
            Keys.Add(body.RootElement.GetProperty("identity_key").GetString()!);
            response = new { meeting_id = "00000000-0000-0000-0000-000000000001", decision = Defer ? "defer" : "transcribe" };
        }
        else if (path.EndsWith("meeting-ingest"))
        {
            Uploads++;
            var body = await request.Content!.ReadAsStringAsync(token);
            ValidMultipart = new[] { "sys_parts", "mic_parts", "sys_0", "mic_0", "meeting_id" }.All(body.Contains);
            if (FailUpload) return new(HttpStatusCode.ServiceUnavailable);
        }
        else if (path.Contains("/tasks/")) Completed++;
        else if (path.EndsWith("board/today"))
            response = new
            {
                tasks = new[] {
                    new { id = "one", title = "Проверить уведомления и подготовить предложения по улучшению" },
                    new { id = "two", title = "Согласовать материалы для рабочей встречи" },
                    new { id = "three", title = "Обновить справочники и проверить доступы" },
                    new { id = "four", title = "Подготовить итоговый документ" } },
                meetings = new[] {
                    new { id = "m1", title = "Команда и планы на неделю", starts_at = "2026-12-02T09:00:00Z", open_url = "https://meet.google.com/example" },
                    new { id = "m2", title = "Вопросы качества", starts_at = "2026-12-02T11:00:00Z", open_url = "https://meet.google.com/example" },
                    new { id = "m3", title = "Обсуждение результатов", starts_at = "2026-12-02T13:00:00Z", open_url = "https://meet.google.com/example" } }
            };
        return new(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(response), Encoding.UTF8, "application/json") };
    }
}

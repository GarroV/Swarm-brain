using System.Globalization;
using System.Media;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Windows;
using System.Windows.Controls;
using NAudio.Wave;

namespace BumblebeeWin;

// Deliberate operator check only: isolated local state and an explicit private test upload.
public static class LiveVerification
{
    public static int Run(string[] args)
    {
        string Argument(string name)
        {
            var at = Array.IndexOf(args, name);
            if (at < 0 || at + 1 >= args.Length) throw new ArgumentException(name);
            return Path.GetFullPath(args[at + 1]);
        }
        if (!args.Contains("--allow-meeting-upload")) return 2;
        string tokenFile, speechFile, output;
        try
        {
            tokenFile = Argument("--token-file"); speechFile = Argument("--speech-wav"); output = Argument("--output");
            if (!File.Exists(tokenFile) || !File.Exists(speechFile)) return 2;
            using var source = new WaveFileReader(speechFile);
            if (source.TotalTime.TotalSeconds is < 5 or > 120) return 2;
        }
        catch (Exception) { return 2; }
        Directory.CreateDirectory(output);
        Paths.Root = Path.Combine(output, "client-state");
        CultureInfo.CurrentUICulture = CultureInfo.GetCultureInfo("ru-RU");
        var app = new System.Windows.Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var checks = new List<string>();
        var code = 1;
        string? meetingId = null, failure = null;
        app.Startup += async (_, _) =>
        {
            MainWindow? window = null;
            try
            {
                var token = CredentialInput.Extract(await File.ReadAllTextAsync(tokenFile));
                using var api = new SwarmApi(token);
                await api.Validate();
                await api.GetCalendar();
                checks.Add("live credential and calendar accepted");
                var settings = new Settings { Token = token, AccountId = api.AccountId };
                settings.Save();
                Diagnostics.Begin();
                window = new MainWindow(settings, api);
                window.Show(); await window.RefreshBoard(); await window.RefreshCalendar();
                ((TextBox)window.FindName("MeetingTitle")).Text = "Проверка рекордера Windows";
                await window.ToggleRecording();
                if (!window.IsRecording) throw new InvalidOperationException();
                using var speech = new SoundPlayer(speechFile);
                speech.Play();
                using (var source = new WaveFileReader(speechFile))
                    await Task.Delay(source.TotalTime + TimeSpan.FromSeconds(1));
                window.Snapshot(Path.Combine(output, "live-recording.png"));
                speech.Stop(); await window.ToggleRecording(); await window.PendingSend;
                var path = Directory.GetFiles(Paths.Recordings, "recording.json", SearchOption.AllDirectories).Single();
                var recording = JsonSerializer.Deserialize<Recording>(await File.ReadAllTextAsync(path))!;
                meetingId = recording.MeetingId;
                if (recording.State != "uploaded" || meetingId is null) throw new InvalidOperationException();
                checks.Add("physical WASAPI recording accepted by live claim and ingest");
                Diagnostics.Write("live_verification", new { seconds = recording.Seconds, accepted = true });
                if (!await Diagnostics.Send(api)) throw new InvalidOperationException();
                checks.Add("per-device diagnostics delivered");
                using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(25) };
                client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
                for (var attempt = 0; attempt < 90; attempt++)
                {
                    using var response = await client.GetAsync(SwarmApi.Base + "meeting-status?ids=" + Uri.EscapeDataString(meetingId));
                    if (!response.IsSuccessStatusCode) throw new ApiFailure((int)response.StatusCode);
                    using var status = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                    var summary = status.RootElement.GetProperty("statuses").EnumerateArray()
                        .FirstOrDefault(x => x.GetProperty("id").GetString() == meetingId);
                    if (summary.ValueKind == JsonValueKind.Object && summary.TryGetProperty("summary_status", out var value))
                    {
                        if (value.GetString() == "done") { checks.Add("live transcription and summary completed"); code = 0; break; }
                        if (value.GetString() == "failed") throw new InvalidOperationException();
                    }
                    await Task.Delay(TimeSpan.FromSeconds(5));
                }
                if (code != 0) failure = "TranscriptionTimeout";
                window.Snapshot(Path.Combine(output, "live-sent.png"));
            }
            catch (Exception error) { failure = error.GetType().Name; }
            finally
            {
                Paths.WriteJson(Path.Combine(output, "live-verification.json"), new
                { passed = code == 0, checks, meeting_id = meetingId, error = failure, device_id = Diagnostics.DeviceId });
                Diagnostics.End();
                if (window is not null) await window.Quit();
                var secret = Path.Combine(Paths.Root, "settings.dpapi");
                if (File.Exists(secret)) File.Delete(secret);
                app.Shutdown(code);
            }
        };
        app.Run();
        return code;
    }
}

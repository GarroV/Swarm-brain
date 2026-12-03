using System.Net.Http;
using System.Text;
using System.IO.Compression;

namespace BumblebeeWin;

// Only operational fields enter the journal. Never pass titles, URLs, credentials or exception messages.
public static class Diagnostics
{
    private static readonly object gate = new();
    private static readonly SemaphoreSlim upload = new(1, 1);
    private static string Folder => Path.Combine(Paths.Root, "diagnostics");
    private static string Marker => Path.Combine(Folder, "running");
    private static string Log => Path.Combine(Folder, DateTime.UtcNow.ToString("yyyy-MM-dd") + ".jsonl");
    public static string DeviceId
    {
        get
        {
            lock (gate)
            {
                Directory.CreateDirectory(Folder);
                var path = Path.Combine(Folder, "device.id");
                if (File.Exists(path) && Guid.TryParse(File.ReadAllText(path), out var id)) return id.ToString();
                var value = Guid.NewGuid().ToString(); File.WriteAllText(path, value); return value;
            }
        }
    }
    public static string SessionKind { get; private set; } = "session_first_run";
    public static void Begin()
    {
        try
        {
            var existed = Directory.Exists(Folder);
            SessionKind = File.Exists(Marker) ? "session_abnormal" : existed ? "session_clean" : "session_first_run";
            Directory.CreateDirectory(Folder); File.WriteAllText(Marker, DateTimeOffset.UtcNow.ToString("O"));
            Write("session", new { previous = SessionKind, os = Environment.OSVersion.Version.ToString() });
        }
        catch (IOException) { }
    }
    public static void End()
    {
        Write("exit", new { clean = true });
        try { File.Delete(Marker); } catch (IOException) { }
    }
    public static bool NeedsRecovery => File.Exists(Marker);
    public static void Error(string operation, Exception error) => Write(operation, new {
        error = error.GetType().Name, status = error is ApiFailure a ? a.Status : (int?)null });
    public static void Write(string operation, object state)
    {
        lock (gate)
        {
            try
            {
                Directory.CreateDirectory(Folder);
                if (File.Exists(Log) && new FileInfo(Log).Length > 512 * 1024) File.Move(Log, Log + ".previous", true);
                File.AppendAllText(Log, JsonSerializer.Serialize(new { at = DateTimeOffset.UtcNow,
                    platform = "windows", version = UpdateService.Current.ToString(), device = DeviceId, operation, state }) + "\n");
                foreach (var old in Directory.GetFiles(Folder, "*.jsonl*").Where(x => File.GetLastWriteTimeUtc(x) < DateTime.UtcNow.AddDays(-7))) File.Delete(old);
            }
            catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }
    public static string[] Tail()
    {
        lock (gate)
        {
            if (!Directory.Exists(Folder)) return [];
            // Bound reads even after a damaged or manually modified file.
            var lines = new List<string>();
            foreach (var path in Directory.GetFiles(Folder, "*.jsonl*").OrderBy(File.GetLastWriteTimeUtc).TakeLast(4))
            {
                using var file = File.OpenRead(path);
                if (file.Length > 512 * 1024) file.Seek(-512 * 1024, SeekOrigin.End);
                using var reader = new StreamReader(file);
                if (file.Position > 0) reader.ReadLine();
                while (reader.ReadLine() is { } line) lines.Add(line.Length <= 1000 ? line : line[..1000]);
            }
            return lines.TakeLast(400).ToArray();
        }
    }
    public static async Task<bool> Send(SwarmApi? api)
    {
        if (api is null || !await upload.WaitAsync(0)) return false;
        try
        {
            var lines = Tail();
            await api.SendDiagnostics(SessionKind, lines);
            SessionKind = "log"; return true;
        }
        catch (Exception e) { Error("diagnostics_send", e); return false; }
        finally { upload.Release(); }
    }
    public static string Export()
    {
        var destination = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            "bumblebee-support-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".zip");
        using var zip = ZipFile.Open(destination, ZipArchiveMode.Create);
        var entry = zip.CreateEntry("diagnostics.jsonl");
        using var writer = new StreamWriter(entry.Open(), Encoding.UTF8);
        foreach (var line in Tail()) writer.WriteLine(line);
        return destination;
    }
}

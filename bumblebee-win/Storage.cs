using System.Security.Cryptography;
using System.Text;

namespace BumblebeeWin;

public static class Paths
{
    public static string Root { get; set; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BumblebeeWin");
    public static string Recordings => Path.Combine(Root, "recordings");
    public static void WriteJson<T>(string path, T value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(value, new JsonSerializerOptions { WriteIndented = true }));
        File.Move(temporary, path, true);
    }
}

public sealed class Settings
{
    public string Token { get; set; } = "";
    public long? AccountId { get; set; }
    public double PillLeft { get; set; } = 80;
    public double PillTop { get; set; } = 120;
    private static string FilePath => Path.Combine(Paths.Root, "settings.dpapi");
    public static Settings Load()
    {
        if (!File.Exists(FilePath)) return new();
        var bytes = ProtectedData.Unprotect(File.ReadAllBytes(FilePath), null, DataProtectionScope.CurrentUser);
        return JsonSerializer.Deserialize<Settings>(bytes) ?? new();
    }
    public void Save()
    {
        Directory.CreateDirectory(Paths.Root);
        var bytes = ProtectedData.Protect(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(this)), null,
            DataProtectionScope.CurrentUser);
        File.WriteAllBytes(FilePath + ".tmp", bytes);
        File.Move(FilePath + ".tmp", FilePath, true);
    }
}

public sealed record AudioPart(string File, double Offset);
public sealed class Recording
{
    public string Id { get; set; } = Guid.NewGuid().ToString();
    public string Title { get; set; } = "";
    public DateTimeOffset StartedAt { get; set; } = DateTimeOffset.UtcNow;
    public double Seconds { get; set; }
    public string State { get; set; } = "recording";
    public string? MeetingId { get; set; }
    public long? AccountId { get; set; }
    public string? CalendarKey { get; set; }
    public string? JoinUrl { get; set; }
    public List<AudioPart> System { get; set; } = [];
    public List<AudioPart> Microphone { get; set; } = [];
    public string Folder => Path.Combine(Paths.Recordings, Guid.Parse(Id).ToString());
    public void Save() => Paths.WriteJson(Path.Combine(Folder, "recording.json"), this);
    public string PartPath(AudioPart part)
    {
        var path = Path.GetFullPath(Path.Combine(Folder, part.File));
        if (!path.StartsWith(Folder + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Invalid audio path");
        return path;
    }
    public static List<Recording> Pending()
    {
        if (!Directory.Exists(Paths.Recordings)) return [];
        var result = new List<Recording>();
        foreach (var file in Directory.EnumerateFiles(Paths.Recordings, "recording.json", SearchOption.AllDirectories))
        {
            try
            {
                var recording = JsonSerializer.Deserialize<Recording>(File.ReadAllText(file));
                if (recording is not null && Guid.TryParse(recording.Id, out _)
                    && recording.State != "uploaded") result.Add(recording);
            }
            catch (JsonException) { }
        }
        return result.OrderBy(x => x.StartedAt).ToList();
    }
}

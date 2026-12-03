using System.Diagnostics;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;

namespace BumblebeeWin;

public sealed record UpdateDescriptor(string Version, string Url, string Sha256, long Length, DateTimeOffset Expires);
public sealed record SignedUpdate(string Payload, string Signature);
public sealed class UpdateService
{
    public static readonly Version Current = new(0, 2, 1);
    public const string Feed = "https://github.com/GarroV/Swarm-brain/releases/download/bumblebee-win-stable/windows-update.json";
    public const string AppMutex = "Local\\BumblebeeWin";
    internal const string PublicKey = """
-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAvFeNlxrmv6ubQvGFv4B+
zMgbGhYng3C48DXqYCT/CJEaGsY2HVGdh/hgTAKzHcGL27+d6pNEhbMy4KQ7SHmi
2wWXzOXDIieJEvtM41RQKBDjbDec6hU6W3uD5FPqG8hkbShq4ENO44jGI9kGP5DE
Ve7gZo6LS2FHD4ZjslG1HE1Wwx8t+icndffsPTSukPkwfrX5h2MGpEC9DnqS+VH1
jQ3kkmFJvFcI34ejui3ph5oPDBg7oKxjvpqsDFZMnPzZ2BoHh3TktGJrIk63Njaa
+8KuC3WyqoXwucT9ALFQA0wIRZ0iqpovfM88ZPEVs9kpGgi7/U4B1/1mKxB3jOVQ
rJZeEHt71GNoIMBw0EeKfjmqURN1v0K+dUCCXEiSh+FHPRgVtL4f5fT/IdPm2ics
9bnyR0d8rrR3DII6SliZBeNUJFM2UD9kMxGXQ6mS5YV4XFSyVi4zYdWiWmiEZD7G
G4N04UbsI1N5d8NF66CLj/9SuQ3pKDAZ8fklgeE8sVczAgMBAAE=
-----END PUBLIC KEY-----
""";
    public static string InstallDirectory => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "bumblebee-win");
    public static string InstalledExe => Path.Combine(InstallDirectory, "bumblebee-win.exe");
    public static bool Installed => string.Equals(Environment.ProcessPath, InstalledExe, StringComparison.OrdinalIgnoreCase);
    private static string Updates => Path.Combine(Paths.Root, "updates");
    public string Message { get; private set; } = Words.Russian ? "Обновление ещё не проверено" : "Updates not checked yet";
    public string? Ready { get; private set; }
    internal static bool AllowedAsset(string value) => Uri.TryCreate(value, UriKind.Absolute, out var uri) &&
        uri.Scheme == "https" && uri.Host == "github.com" && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        uri.AbsolutePath.StartsWith("/GarroV/Swarm-brain/releases/download/bumblebee-win-", StringComparison.Ordinal) &&
        uri.AbsolutePath.EndsWith("/bumblebee-win.exe", StringComparison.Ordinal) && uri.Query.Length == 0 && uri.Fragment.Length == 0;
    internal static UpdateDescriptor Verify(string envelope, string publicKey, DateTimeOffset now)
    {
        if (envelope.Length > 16000) throw new InvalidDataException("Manifest size");
        var signed = JsonSerializer.Deserialize<SignedUpdate>(envelope) ?? throw new InvalidDataException("Manifest");
        using var rsa = RSA.Create(); rsa.ImportFromPem(publicKey);
        if (!rsa.VerifyData(Encoding.UTF8.GetBytes(signed.Payload), Convert.FromBase64String(signed.Signature),
            HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1)) throw new CryptographicException("Manifest signature");
        var item = JsonSerializer.Deserialize<UpdateDescriptor>(signed.Payload) ?? throw new InvalidDataException("Payload");
        if (!Version.TryParse(item.Version, out var version) || version.Major < 0 || item.Version != version.ToString() ||
            item.Length < 1024 || item.Length > 250L * 1024 * 1024 ||
            item.Sha256.Length != 64 || !item.Sha256.All(Uri.IsHexDigit) || !AllowedAsset(item.Url) ||
            item.Expires <= now || item.Expires > now.AddDays(90)) throw new InvalidDataException("Release constraints");
        return item;
    }
    internal static bool Matches(string path, UpdateDescriptor item)
    {
        using var file = File.OpenRead(path);
        return file.Length == item.Length && Convert.ToHexString(SHA256.HashData(file)).Equals(item.Sha256, StringComparison.OrdinalIgnoreCase);
    }
    public async Task Check()
    {
        if (!Installed) { Message = Words.Russian ? "Автообновление доступно после установки" : "Install to enable automatic updates"; return; }
        try
        {
            using var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromMinutes(5) };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("bumblebee-win/" + Current);
            using var feedResponse = await client.GetAsync(Feed, HttpCompletionOption.ResponseHeadersRead);
            // GitHub sends release assets through a CDN. Only its asset redirect is allowed.
            using var response = await AssetResponse(client, feedResponse, 16000);
            var envelope = await response.Content.ReadAsStringAsync();
            var item = Verify(envelope, PublicKey, DateTimeOffset.UtcNow);
            if (Version.Parse(item.Version) <= Current) { Message = Words.Russian ? "Установлена актуальная версия" : "Up to date"; return; }
            var folder = Path.Combine(Updates, item.Version);
            Directory.CreateDirectory(folder);
            var destination = Path.Combine(folder, "bumblebee-win.exe");
            if (!File.Exists(destination) || !Matches(destination, item))
            {
                using var initial = await client.GetAsync(item.Url, HttpCompletionOption.ResponseHeadersRead);
                using var download = await AssetResponse(client, initial, item.Length);
                await using (var source = await download.Content.ReadAsStreamAsync())
                await using (var file = File.Create(destination + ".tmp"))
                {
                    var buffer = new byte[65536]; long total = 0; int count;
                    while ((count = await source.ReadAsync(buffer)) > 0)
                    {
                        total += count; if (total > item.Length) throw new InvalidDataException("Asset size");
                        await file.WriteAsync(buffer.AsMemory(0, count));
                    }
                }
                if (!Matches(destination + ".tmp", item)) throw new CryptographicException("Asset checksum");
                File.Move(destination + ".tmp", destination, true);
            }
            File.WriteAllText(Path.Combine(folder, "manifest.json"), envelope);
            Ready = folder;
            Message = Words.Russian ? "Обновление готово; ждёт окончания записи и отправки" : "Update ready; waiting for recording and uploads";
            Diagnostics.Write("update_ready", new { version = item.Version });
        }
        catch (Exception e)
        {
            Diagnostics.Error("update_check", e);
            Message = Words.Russian ? "Обновление недоступно; повторим автоматически" : "Update unavailable; will retry automatically";
        }
    }
    private static async Task<HttpResponseMessage> AssetResponse(HttpClient client, HttpResponseMessage initial, long limit)
    {
        HttpResponseMessage response = initial;
        if ((int)initial.StatusCode is 302 or 301 or 307)
        {
            var location = initial.Headers.Location;
            if (location is null || !location.IsAbsoluteUri || location.Scheme != "https" ||
                location.Host != "release-assets.githubusercontent.com") throw new InvalidDataException("Asset redirect");
            response = await client.GetAsync(location, HttpCompletionOption.ResponseHeadersRead);
        }
        try
        {
            response.EnsureSuccessStatusCode();
            if (response.Content.Headers.ContentLength is not { } size || size < 0 || size > limit) throw new InvalidDataException("Asset length");
            return response;
        }
        catch { if (response != initial) response.Dispose(); throw; }
    }
    public bool LaunchApply()
    {
        if (Ready is null || !Installed) return false;
        var helper = Path.Combine(Updates, "apply.exe");
        File.Copy(InstalledExe, helper, true);
        var start = new ProcessStartInfo(helper) { UseShellExecute = false, CreateNoWindow = true };
        start.ArgumentList.Add("--apply-update"); start.ArgumentList.Add(Ready); start.ArgumentList.Add(Environment.ProcessId.ToString());
        Process.Start(start); return true;
    }
    public static int Apply(string[] args)
    {
        try
        {
            if (args.Length != 3 || !int.TryParse(args[2], out var pid)) return 1;
            var folder = Path.GetFullPath(args[1]);
            if (!folder.StartsWith(Path.GetFullPath(Updates) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return 1;
            var item = Verify(File.ReadAllText(Path.Combine(folder, "manifest.json")), PublicKey, DateTimeOffset.UtcNow);
            var candidate = Path.Combine(folder, "bumblebee-win.exe");
            if (Version.Parse(item.Version) <= Current || !Matches(candidate, item)) return 1;
            try { if (!Process.GetProcessById(pid).WaitForExit(60000)) return 1; } catch (ArgumentException) { }
            var backup = InstalledExe + ".previous";
            using (var mutex = new Mutex(false, AppMutex))
            {
                bool acquired; try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) return 1;
                var next = InstalledExe + ".new";
                try
                {
                    File.Copy(candidate, next, true);
                    if (!Matches(next, item)) throw new CryptographicException("Copied checksum");
                    File.Replace(next, InstalledExe, backup, true);
                }
                finally { mutex.ReleaseMutex(); }
            }
            var nonce = Guid.NewGuid().ToString("N");
            var health = Path.Combine(Updates, "healthy-" + nonce);
            var start = new ProcessStartInfo(InstalledExe) { UseShellExecute = false };
            start.ArgumentList.Add("--background"); start.ArgumentList.Add("--update-health"); start.ArgumentList.Add(nonce);
            using var child = Process.Start(start)!;
            for (var i = 0; i < 150 && !child.HasExited && !File.Exists(health); i++) Thread.Sleep(200);
            if (!File.Exists(health))
            {
                if (!child.HasExited) { child.Kill(); child.WaitForExit(5000); }
                using (var rollback = new Mutex(false, AppMutex))
                {
                    bool available; try { available = rollback.WaitOne(0); } catch (AbandonedMutexException) { available = true; }
                    if (!available) return 1;
                    try { File.Move(backup, InstalledExe, true); } finally { rollback.ReleaseMutex(); }
                }
                Diagnostics.Write("update_rollback", new { version = item.Version });
                Process.Start(new ProcessStartInfo(InstalledExe, "--background") { UseShellExecute = false });
                return 1;
            }
            File.Delete(health);
            Diagnostics.Write("update_applied", new { version = item.Version });
            return 0;
        }
        catch (Exception e) { Diagnostics.Error("update_apply", e); return 1; }
    }
    public static void Healthy(string[] args)
    {
        var index = Array.IndexOf(args, "--update-health");
        if (index < 0 || index + 1 >= args.Length || !Guid.TryParseExact(args[index + 1], "N", out _)) return;
        Directory.CreateDirectory(Updates); File.WriteAllText(Path.Combine(Updates, "healthy-" + args[index + 1]), Current.ToString());
    }
    public static async Task<int> Maintenance()
    {
        var service = new UpdateService();
        await service.Check();
        if (service.LaunchApply()) return 0;
        if (Diagnostics.NeedsRecovery && File.Exists(InstalledExe))
            Process.Start(new ProcessStartInfo(InstalledExe, "--background") { UseShellExecute = false });
        return 0;
    }
}

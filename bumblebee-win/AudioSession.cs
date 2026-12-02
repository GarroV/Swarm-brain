using System.Diagnostics;
using System.Text;
using NAudio.Wave;

namespace BumblebeeWin;

public sealed class AudioSession
{
    private readonly Recording recording;
    private readonly AudioTrack system;
    private readonly AudioTrack microphone;
    private readonly Stopwatch clock = new();
    private readonly CancellationTokenSource cancel = new();
    private Task pump = Task.CompletedTask;
    public double Seconds => clock.Elapsed.TotalSeconds;
    public float SystemLevel => system.Level;
    public float MicrophoneLevel => microphone.Level;
    public Exception? Fault { get; private set; }
    private AudioSession(Recording recording, AudioTrack system, AudioTrack microphone)
    { this.recording = recording; this.system = system; this.microphone = microphone; }

    public static async Task<AudioSession> Start(Recording recording)
    {
        Directory.CreateDirectory(recording.Folder);
        recording.Save();
        AudioTrack? system = null, mic = null;
        try
        {
            system = new(recording.Folder, "system", loopback: true);
            mic = new(recording.Folder, "mic", loopback: false);
            var session = new AudioSession(recording, system, mic);
            session.clock.Start();
            system.Start(); mic.Start();
            session.pump = Task.Run(async () =>
            {
                try
                {
                    using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(50));
                    while (await timer.WaitForNextTickAsync(session.cancel.Token))
                    {
                        var seconds = session.Seconds;
                        system.WriteUntil(seconds); mic.WriteUntil(seconds);
                        if (system.Error is not null || mic.Error is not null)
                            throw new IOException("Audio endpoint stopped");
                        if (new DriveInfo(Path.GetPathRoot(recording.Folder)!).AvailableFreeSpace < 100 * 1024 * 1024)
                            throw new IOException("Disk space exhausted");
                    }
                }
                catch (OperationCanceledException) { }
                catch (Exception e) { session.Fault = e; }
            });
            return session;
        }
        catch
        {
            if (system is not null) await system.Close();
            if (mic is not null) await mic.Close();
            recording.State = "interrupted"; recording.Save();
            throw;
        }
    }
    public async Task Stop()
    {
        // Freeze the user's stop time before waiting for endpoint teardown.
        clock.Stop();
        await system.StopCapture(); await microphone.StopCapture();
        cancel.Cancel(); await pump;
        try { system.WriteUntil(Seconds); microphone.WriteUntil(Seconds); }
        finally { await system.Close(); await microphone.Close(); cancel.Dispose(); }
        recording.Seconds = Seconds;
        recording.State = "encoding"; recording.Save();
        await Task.Run(() => Encode(recording));
    }
    public static void Encode(Recording recording)
    {
        List<AudioPart> Track(string prefix)
        {
            var parts = new List<AudioPart>();
            foreach (var wav in Directory.EnumerateFiles(recording.Folder, prefix + "-*.wav").Order())
            {
                RepairWave(wav);
                using var reader = new WaveFileReader(wav);
                if (reader.Length == 0) continue;
                var index = int.Parse(Path.GetFileNameWithoutExtension(wav).Split('-').Last());
                var name = Path.GetFileNameWithoutExtension(wav) + ".m4a";
                var output = Path.Combine(recording.Folder, name);
                if (!File.Exists(output))
                {
                    var temporary = output + ".encoding.m4a";
                    MediaFoundationEncoder.EncodeToAac(reader, temporary, 96000);
                    File.Move(temporary, output, true);
                }
                parts.Add(new(name, index * 600));
                recording.Seconds = Math.Max(recording.Seconds, index * 600 + reader.TotalTime.TotalSeconds);
            }
            return parts;
        }
        recording.System = Track("system");
        recording.Microphone = Track("mic");
        if (recording.System.Count == 0 || recording.Microphone.Count == 0)
            throw new InvalidDataException(Words.AudioUnavailable);
        recording.State = "prepared"; recording.Save();
    }
    public static void RepairWave(string path)
    {
        using var file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        using var reader = new BinaryReader(file, Encoding.ASCII, leaveOpen: true);
        using var writer = new BinaryWriter(file, Encoding.ASCII, leaveOpen: true);
        if (file.Length < 44 || Encoding.ASCII.GetString(reader.ReadBytes(4)) != "RIFF")
            throw new InvalidDataException("Invalid WAV");
        file.Position = 4; writer.Write(checked((uint)(file.Length - 8))); file.Position = 12;
        while (file.Position + 8 <= file.Length)
        {
            var tag = Encoding.ASCII.GetString(reader.ReadBytes(4));
            var length = reader.ReadUInt32();
            if (tag == "data")
            {
                var start = file.Position;
                file.Position -= 4; writer.Write(checked((uint)(file.Length - start))); return;
            }
            file.Position += length + length % 2;
        }
        throw new InvalidDataException("Missing WAV data");
    }
}

internal sealed class AudioTrack
{
    private readonly WasapiRecorder capture;
    private readonly BufferedWaveProvider buffer;
    private readonly string folder, prefix;
    private WaveFileWriter? writer;
    private long frames;
    private int segment = -1;
    private readonly object meterGate = new();
    private float level;
    private long measuredAt = Stopwatch.GetTimestamp();
    public float Level
    {
        get { lock (meterGate) return level * (float)Math.Exp(-5 * Stopwatch.GetElapsedTime(measuredAt).TotalSeconds); }
        private set
        {
            lock (meterGate)
            {
                var decayed = level * (float)Math.Exp(-5 * Stopwatch.GetElapsedTime(measuredAt).TotalSeconds);
                level = Math.Max(value, decayed); measuredAt = Stopwatch.GetTimestamp();
            }
        }
    }
    public Exception? Error { get; private set; }
    public AudioTrack(string folder, string prefix, bool loopback)
    {
        this.folder = folder; this.prefix = prefix;
        var builder = new WasapiRecorderBuilder().WithFormat(new WaveFormat(48000, 16, loopback ? 2 : 1));
        capture = (loopback ? builder.WithLoopbackCapture() : builder).Build();
        buffer = new(capture.WaveFormat, TimeSpan.FromSeconds(5)) { ReadFully = true };
        capture.DataAvailable += (data, flags, position, qpc) =>
        {
            try
            {
                var bytes = data.ToArray(); buffer.AddSamples(bytes, 0, bytes.Length);
                var peak = 0;
                for (var i = 0; i + 1 < bytes.Length; i += 2)
                    peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(bytes, i)));
                Level = peak / 32768f;
            }
            catch (Exception e) { Error = e; }
        };
        capture.RecordingStopped += (_, e) => { if (e.Exception is not null) Error = e.Exception; };
    }
    public void Start() => capture.StartRecording();
    public Task StopCapture() { capture.StopRecording(); return Task.CompletedTask; }
    public void WriteUntil(double seconds)
    {
        var target = (long)(seconds * capture.WaveFormat.SampleRate);
        var block = capture.WaveFormat.BlockAlign;
        var samples = new byte[4800 * block];
        while (frames < target)
        {
            var index = (int)(frames / (48000 * 600L));
            if (index != segment)
            {
                writer?.Dispose(); segment = index;
                writer = new(Path.Combine(folder, $"{prefix}-{segment:000}.wav"), capture.WaveFormat);
            }
            var count = (int)Math.Min(Math.Min(target - frames, 4800), (index + 1) * 48000 * 600L - frames);
            buffer.Read(samples.AsSpan(0, count * block));
            var peak = 0;
            for (var i = 0; i + 1 < count * block; i += 2) peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(samples, i)));
            Level = peak / 32768f;
            writer!.Write(samples, 0, count * block);
            frames += count;
        }
        writer?.Flush();
    }
    public async Task Close()
    {
        try { await capture.DisposeAsync(); }
        finally { writer?.Dispose(); writer = null; }
    }
}

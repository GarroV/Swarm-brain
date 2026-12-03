using System.Diagnostics;
using System.Net.Http;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using System.Windows.Media.Imaging;
using System.Windows.Media;
using Forms = System.Windows.Forms;

namespace BumblebeeWin;

public partial class MainWindow : Window
{
    private readonly Settings settings;
    private readonly PillWindow pill;
    private readonly Forms.NotifyIcon tray;
    private SwarmApi? api;
    private AudioSession? audio;
    private Recording? recording;
    private bool busy, exiting, notesReady, retrying;
    private readonly SemaphoreSlim sending = new(1, 1);
    private Task lastSend = Task.CompletedTask;
    public Task PendingSend => lastSend;
    private BoardMeeting? selectedMeeting;
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromMilliseconds(150) };
    public bool IsRecording => audio is not null;
    public bool IsBusy => busy;
    public bool IsCompact => pill.IsVisible && !IsVisible;

    public MainWindow(Settings settings, SwarmApi? testApi = null)
    {
        this.settings = settings;
        InitializeComponent();
        api = testApi ?? (settings.Token.Length > 0 ? new SwarmApi(settings.Token) : null);
        DateText.Text = DateTime.Now.ToString("ddd, d MMM");
        Height = Math.Min(760, SystemParameters.WorkArea.Height - 32);
        Width = Math.Min(800, SystemParameters.WorkArea.Width - 32);
        pill = new(Expand, RememberPill) { Left = settings.PillLeft, Top = settings.PillTop };
        WindowMovement.Clamp(pill);
        Left = Math.Max(SystemParameters.WorkArea.Left, pill.Left + 56 - Width); Top = pill.Top;
        WindowMovement.Clamp(this);
        WindowMovement.Attach(this, Bee, Collapse, () =>
        {
            pill.Left = Left + Width - pill.Width; pill.Top = Top; RememberPill();
        });
        tray = new() { Visible = true, Text = "bumblebee win",
            Icon = System.Drawing.Icon.ExtractAssociatedIcon(Environment.ProcessPath!) };
        tray.DoubleClick += (_, _) => Dispatcher.Invoke(Expand);
        var menu = new Forms.ContextMenuStrip();
        menu.Items.Add(Words.Today, null, (_, _) => Dispatcher.Invoke(Expand));
        menu.Items.Add(Words.Folder, null, (_, _) => OpenFolder());
        menu.Items.Add(Words.Russian ? "Выход" : "Quit", null, async (_, _) => await Quit());
        tray.ContextMenuStrip = menu;
        var noteFile = Path.Combine(Paths.Root, "notes.txt");
        if (File.Exists(noteFile)) Notes.Text = File.ReadAllText(noteFile);
        notesReady = true;
        timer.Tick += async (_, _) =>
        {
            if (audio is null) return;
            TimerText.Text = TimeSpan.FromSeconds(audio.Seconds).ToString(@"hh\:mm\:ss");
            MicLevel.Value = audio.MicrophoneLevel; SystemLevel.Value = audio.SystemLevel;
            if (!busy && (audio.Fault is not null || audio.Seconds >= 4 * 3600)) await ToggleRecording();
        };
        timer.Start();
        StartOperations(testApi is not null);
        Closing += (_, e) => { if (!exiting) { e.Cancel = true; Collapse(); } };
        Closed += (_, _) => { timer.Stop(); tray.Dispose(); api?.Dispose(); pill.Close(); };
    }
    private void RememberPill()
    {
        settings.PillLeft = pill.Left; settings.PillTop = pill.Top;
        try { settings.Save(); } catch (IOException) { StatusText.Text = Words.Network; }
    }
    public void Collapse()
    {
        pill.Left = Left + Width - pill.Width; pill.Top = Top;
        WindowMovement.Clamp(pill); RememberPill(); Hide(); pill.Show();
    }
    public void Expand()
    {
        Left = pill.Left + pill.Width - Width; Top = pill.Top;
        WindowMovement.Clamp(this); pill.Hide(); Show(); Activate();
    }
    private void UpdateControls()
    {
        RecordButton.IsEnabled = !busy;
        RetryButton.IsEnabled = !busy && !IsRecording;
        SaveKeyButton.IsEnabled = !busy && !IsRecording && !retrying && sending.CurrentCount != 0;
        RecordButton.Content = IsRecording ? Words.Stop : Words.Record;
        pill.SetRecording(IsRecording);
    }
    public async Task ToggleRecording()
    {
        if (busy) return;
        busy = true; UpdateControls();
        try
        {
            if (audio is null)
            {
                var draft = new Recording { Title = MeetingTitle.Text.Trim(), AccountId = settings.AccountId,
                    CalendarKey = selectedMeeting?.CalendarKey, JoinUrl = selectedMeeting?.RoomUrl };
                audio = await Task.Run(() => AudioSession.Start(draft));
                recording = draft; StatusText.Text = Words.Recording;
                Diagnostics.Write("record_start", new { calendar = draft.CalendarKey is not null, system = true, microphone = true });
            }
            else
            {
                StatusText.Text = Words.Working;
                var current = audio; audio = null;
                await current.Stop();
                Diagnostics.Write("record_stop", new { seconds = recording?.Seconds, state = recording?.State, fault = current.Fault?.GetType().Name });
                StatusText.Text = Words.Saved;
                if (api is not null && recording is not null)
                {
                    lastSend = SendRecording(recording);
                }
                selectedMeeting = null;
            }
        }
        catch (ApiFailure e) { StatusText.Text = e.Message; }
        catch (HttpRequestException) { StatusText.Text = Words.Network; }
        catch (TaskCanceledException) { StatusText.Text = Words.Network; }
        catch (Exception error) { Diagnostics.Error("record", error); StatusText.Text = Words.AudioUnavailable; }
        finally { busy = false; UpdateControls(); }
    }
    private async Task SendRecording(Recording item)
    {
        await sending.WaitAsync();
        try
        {
            if (api is null || exiting) return;
            await api.Upload(item);
            Diagnostics.Write("upload", new { state = item.State, seconds = item.Seconds });
            if (!IsRecording) StatusText.Text = item.State == "uploaded" ? Words.Sent : Words.Deferred;
        }
        catch (RecordingOwnerMismatch e) { Diagnostics.Error("upload", e); if (!IsRecording) StatusText.Text = e.Message; }
        catch (ApiFailure e) { Diagnostics.Error("upload", e); if (!IsRecording) StatusText.Text = e.Message; }
        catch (Exception error) { Diagnostics.Error("upload", error); if (!IsRecording) StatusText.Text = Words.Network; }
        finally { sending.Release(); }
    }
    private async void Record_Click(object sender, RoutedEventArgs e) => await ToggleRecording();
    public async Task RefreshBoard()
    {
        if (api is null) { StatusText.Text = Words.Empty; return; }
        try
        {
            var today = await api.GetToday();
            settings.AccountId = api.AccountId; settings.Save();
            TasksList.ItemsSource = today.Tasks; MeetingsList.ItemsSource = today.Meetings;
        }
        catch (ApiFailure e) { StatusText.Text = e.Message; }
        catch (Exception) { StatusText.Text = Words.Network; }
    }
    private async void Refresh_Click(object sender, RoutedEventArgs e) => await RefreshBoard();
    private async void SaveKey_Click(object sender, RoutedEventArgs e)
    {
        if (IsRecording || busy || retrying || sending.CurrentCount == 0) return;
        var token = CredentialInput.Extract(TokenBox.Password);
        if (token.Length < 16 || token.Any(c => c < 33 || c > 126)) { StatusText.Text = Words.InvalidKey; return; }
        SaveKeyButton.IsEnabled = false;
        var candidate = new SwarmApi(token);
        try
        {
            await candidate.Validate();
            var previous = settings.Token; var previousAccount = settings.AccountId;
            settings.Token = token; settings.AccountId = candidate.AccountId;
            try { settings.Save(); } catch { settings.Token = previous; settings.AccountId = previousAccount; throw; }
            api?.Dispose(); api = candidate; TokenBox.Clear(); Connection.IsExpanded = false;
            StatusText.Text = Words.Connected; await RefreshBoard(); await RefreshCalendar();
            await Diagnostics.Send(api);
        }
        catch (Exception error) { candidate.Dispose(); StatusText.Text = error is ApiFailure ? error.Message : Words.Network; }
        finally { SaveKeyButton.IsEnabled = true; }
    }
    private async void Retry_Click(object sender, RoutedEventArgs e) => await RetrySaved();
    private async Task RetrySaved()
    {
        if (busy || IsRecording || retrying) return;
        if (api is null) return;
        retrying = true; RetryButton.IsEnabled = false;
        try
        {
            foreach (var item in Recording.Pending())
            {
                if (item.State is "recording" or "interrupted" or "encoding") await Task.Run(() => AudioSession.Encode(item));
                await SendRecording(item);
            }
        }
        catch (ApiFailure error) { StatusText.Text = error.Message; }
        catch (Exception) { StatusText.Text = Words.Network; }
        finally { retrying = false; UpdateControls(); }
    }
    private async void Task_Checked(object sender, RoutedEventArgs e)
    {
        if (sender is not CheckBox box || box.Tag is not string id || api is null) return;
        box.IsEnabled = false;
        try { await api.CompleteTask(id); await RefreshBoard(); }
        catch (Exception) { box.IsChecked = false; box.IsEnabled = true; StatusText.Text = Words.Network; }
    }
    private void Join_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button button || button.Tag is not BoardMeeting meeting) return;
        if (!Uri.TryCreate(meeting.Join, UriKind.Absolute, out var uri) || uri.Scheme != "https") return;
        selectedMeeting = meeting; MeetingTitle.Text = meeting.Title;
        Diagnostics.Write("join_open", new { calendar = meeting.CalendarKey is not null });
        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        StatusText.Text = Words.JoinHint;
    }
    private void Notes_Changed(object sender, TextChangedEventArgs e)
    {
        if (!notesReady) return;
        try { Directory.CreateDirectory(Paths.Root); File.WriteAllText(Path.Combine(Paths.Root, "notes.txt"), Notes.Text); }
        catch (IOException) { if (StatusText is not null) StatusText.Text = Words.Network; }
    }
    private static void OpenFolder() { Directory.CreateDirectory(Paths.Recordings); Process.Start(new ProcessStartInfo(Paths.Recordings) { UseShellExecute = true }); }
    private void Folder_Click(object sender, RoutedEventArgs e) => OpenFolder();
    private void Web_Click(object sender, RoutedEventArgs e) => Process.Start(new ProcessStartInfo(SwarmApi.Web) { UseShellExecute = true });
    public async Task Quit()
    {
        if (busy) return;
        if (audio is not null) await ToggleRecording();
        exiting = true;
        operations.Stop(); Diagnostics.End();
        api?.CancelPending();
        await lastSend;
        Close(); System.Windows.Application.Current.Shutdown();
    }
    public void Snapshot(string path)
    {
        UpdateLayout();
        var bitmap = new RenderTargetBitmap((int)RootCard.ActualWidth, (int)RootCard.ActualHeight, 96, 96, PixelFormats.Pbgra32);
        bitmap.Render(RootCard);
        var encoder = new PngBitmapEncoder(); encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var file = File.Create(path); encoder.Save(file);
    }
}

using System.Diagnostics;
using System.Windows;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

namespace BumblebeeWin;

public partial class MainWindow
{
    private readonly CalendarMonitor calendar = new();
    private readonly UpdateService updates = new();
    private readonly DispatcherTimer operations = new() { Interval = TimeSpan.FromMinutes(1) };
    private bool polling, testing;
    private DateTimeOffset nextBoard, nextDiagnostics, nextUpdate, nextRetry;
    public string CalendarStatus => calendar.Message;
    private void StartOperations(bool isolated)
    {
        testing = isolated;
        operations.Tick += async (_, _) => await Poll();
        if (!testing) Loaded += async (_, _) => await Poll();
        Closed += (_, _) => operations.Stop();
        if (!testing) operations.Start();
        Support.Header = Words.Russian ? "Поддержка и обновления" : "Support and updates";
        SupportId.Text = "ID: " + Diagnostics.DeviceId + " · " + UpdateService.Current;
        SupportId.ToolTip = Words.Russian ? "Назовите этот ID поддержке, чтобы найти журнал именно этого ПК" : "Share this ID to locate diagnostics for this PC";
        SendDiagnostics.Content = Words.Russian ? "Отправить диагностику" : "Send diagnostics";
        ExportDiagnostics.Content = Words.Russian ? "Сохранить отчёт" : "Save support report";
        UpdateNow.Content = Words.Russian ? "Проверить обновления" : "Check updates";
        SupportExplanation.Text = Words.Russian
            ? "Технический журнал отправляется в Рой автоматически. Аудио, заметки, ключ и содержимое встреч в отчёт не входят."
            : "Operational diagnostics are sent to Swarm automatically. Reports exclude audio, notes, credentials and meeting content.";
    }
    public async Task RefreshCalendar()
    {
        if (api is null) return;
        try
        {
            var reminder = calendar.Accept(await api.GetCalendar(), DateTimeOffset.UtcNow, IsRecording);
            if (reminder is not null && !testing)
            {
                tray.ShowBalloonTip(12000, Words.Russian ? "Скоро встреча" : "Upcoming meeting", reminder.Title,
                    Forms.ToolTipIcon.Info);
            }
        }
        catch (Exception error) { calendar.Failure(error); }
        CalendarText.Text = calendar.Message;
    }
    private async Task Poll()
    {
        if (polling || exiting) return;
        polling = true;
        try
        {
            var now = DateTimeOffset.UtcNow;
            await RefreshCalendar();
            if (now >= nextBoard) { nextBoard = now.AddMinutes(5); await RefreshBoard(); }
            if (now >= nextRetry && !busy && !IsRecording && !retrying)
            { nextRetry = now.AddMinutes(10); await RetrySaved(); }
            if (now >= nextDiagnostics)
            {
                nextDiagnostics = now.AddMinutes(5);
                Diagnostics.Write("status", new { recording = IsRecording, sending = sending.CurrentCount == 0,
                    pending = Recording.Pending().Count, calendar_age_seconds = calendar.LastSuccess is { } at ? (now - at).TotalSeconds : (double?)null,
                    microphone_level = audio?.MicrophoneLevel, system_level = audio?.SystemLevel });
                if (api is not null) await Diagnostics.Send(api);
            }
            if (!testing && now >= nextUpdate) { nextUpdate = now.AddMinutes(30); await updates.Check(); }
            UpdateText.Text = updates.Message;
            TryApplyUpdate();
        }
        catch (Exception error) { Diagnostics.Error("background", error); }
        finally { polling = false; }
    }
    private void TryApplyUpdate()
    {
        if (testing || exiting || busy || IsRecording || retrying || sending.CurrentCount == 0 || !lastSend.IsCompleted) return;
        if (updates.Ready is null) return;
        try
        {
            if (!updates.LaunchApply()) return;
            exiting = true; operations.Stop(); Diagnostics.End(); Close(); System.Windows.Application.Current.Shutdown();
        }
        catch (Exception error) { Diagnostics.Error("update_launch", error); }
    }
    private async void SendDiagnostics_Click(object sender, RoutedEventArgs e)
    {
        var sent = await Diagnostics.Send(api);
        SupportExplanation.Text = sent
            ? (Words.Russian ? "Диагностика доставлена. Поддержка найдёт её по ID этого ПК." : "Diagnostics delivered. Support can locate this PC by its ID.")
            : (Words.Russian ? "Отправить не удалось. Журнал сохранён на ПК; повторим автоматически." : "Delivery failed. Logs remain on this PC and will be retried automatically.");
    }
    private void ExportDiagnostics_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var file = Diagnostics.Export();
            Process.Start(new ProcessStartInfo("explorer.exe") { Arguments = "/select,\"" + file + "\"", UseShellExecute = true });
        }
        catch (Exception error) { Diagnostics.Error("support_export", error); SupportExplanation.Text = Words.Network; }
    }
    private async void UpdateNow_Click(object sender, RoutedEventArgs e)
    {
        UpdateNow.IsEnabled = false;
        try { await updates.Check(); UpdateText.Text = updates.Message; TryApplyUpdate(); }
        finally { UpdateNow.IsEnabled = true; }
    }
}

using System.Globalization;
namespace BumblebeeWin;
public static class Words
{
    public static bool Russian => CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ru";
    private static string T(string en, string ru) => Russian ? ru : en;
    public static string Today => T("Today", "Сегодня");
    public static string Tasks => T("Tasks", "Задачи");
    public static string Meeting => T("Meeting", "Встреча");
    public static string Meetings => T("Meetings", "Встречи");
    public static string Notes => T("Notes on this PC", "Заметки на этом ПК");
    public static string Record => T("Start recording", "Начать запись");
    public static string Stop => T("Stop and send", "Остановить и отправить");
    public static string Local => T("Ready · saves locally even offline", "Готов · сохраняет запись и без сети");
    public static string Connect => T("Connect to Swarm", "Подключить Рой");
    public static string KeyHint => T("Recorder key from Swarm → Settings → bumblebee", "Ключ рекордера: Рой → Настройки → bumblebee");
    public static string Save => T("Check and save key", "Проверить и сохранить ключ");
    public static string Refresh => T("Refresh", "Обновить");
    public static string Open => T("Open meeting", "Открыть встречу");
    public static string Retry => T("Send saved recordings", "Отправить сохранённые записи");
    public static string Folder => T("Recordings folder", "Папка записей");
    public static string Mic => T("Microphone", "Микрофон");
    public static string SystemAudio => T("Other participants", "Собеседники");
    public static string TitleHint => T("Meeting title (optional)", "Название встречи (необязательно)");
    public static string OtherAccount => T("Use the original account key to send this saved recording.", "Для отправки этой записи нужен ключ прежней учётной записи.");
    public static string InvalidKey => T("Recorder key was not accepted. Update it in Settings.", "Ключ рекордера не принят. Обновите его в настройках.");
    public static string PartTooLarge => T("Audio part is too large. The local recording is safe.", "Часть записи слишком велика. Аудио сохранено на ПК.");
    public static string AudioUnavailable => T("Audio devices are unavailable. Check Windows microphone permissions and output device.", "Звук недоступен. Проверьте разрешение микрофона и устройство вывода Windows.");
    public static string Saved => T("Recording saved on this PC. Connect to Swarm to send it.", "Запись сохранена на ПК. Подключите Рой для отправки.");
    public static string Sent => T("Audio accepted. Your local copy is retained.", "Аудио принято. Копия на ПК сохранена.");
    public static string Deferred => T("This meeting is already being processed. Your local copy is retained.", "Встреча уже обрабатывается. Копия на ПК сохранена.");
    public static string Working => T("Saving and sending…", "Сохраняю и отправляю…");
    public static string Network => T("Could not connect. Your recording stays on this PC; try sending again.", "Нет связи с сервером. Запись остаётся на ПК; отправку можно повторить.");
    public static string Recording => T("Recording", "Идёт запись");
    public static string JoinHint => T("Join in your browser, then start recording here.", "Войдите во встречу в браузере, затем включите запись здесь.");
    public static string Empty => T("Connect to load your tasks and meetings.", "Подключите Рой, чтобы увидеть задачи и встречи.");
    public static string Connected => T("Connected to Swarm", "Рой подключён");
}

using System.Windows;
namespace BumblebeeWin;
public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        if (args.Contains("--selftest")) return SelfTest.Run(args).GetAwaiter().GetResult();
        if (args.Contains("--verify-ui")) return SelfTest.RunUi(args);
        using var mutex = new Mutex(true, "Local\\BumblebeeWin", out var first);
        if (!first) return 0;
        var app = new System.Windows.Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        Settings settings;
        try { settings = Settings.Load(); }
        catch { settings = new(); }
        var main = new MainWindow(settings);
        app.Run(main);
        return 0;
    }
}

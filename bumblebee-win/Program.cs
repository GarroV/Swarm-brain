using System.Windows;
namespace BumblebeeWin;
public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        if (args.Contains("--selftest")) return SelfTest.Run(args).GetAwaiter().GetResult();
        if (args.Contains("--verify-live")) return LiveVerification.Run(args);
        if (args.Contains("--verify-ui")) return SelfTest.RunUi(args);
        if (args.Contains("--register")) return Installation.Configure(false);
        if (args.Contains("--unregister")) return Installation.Configure(true);
        if (args.Contains("--apply-update")) return UpdateService.Apply(args);
        if (args.Contains("--maintenance"))
        {
            using var probe = new Mutex(false, UpdateService.AppMutex);
            bool available; try { available = probe.WaitOne(0); } catch (AbandonedMutexException) { available = true; }
            if (!available) return 0;
            probe.ReleaseMutex();
            return UpdateService.Maintenance().GetAwaiter().GetResult();
        }
        using var mutex = new Mutex(false, UpdateService.AppMutex);
        bool acquired;
        try { acquired = mutex.WaitOne(0); }
        catch (AbandonedMutexException) { acquired = true; }
        if (!acquired) return 0;
        Diagnostics.Begin();
        AppDomain.CurrentDomain.UnhandledException += (_, e) => {
            if (e.ExceptionObject is Exception error) Diagnostics.Error("fatal", error);
        };
        var app = new System.Windows.Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        app.DispatcherUnhandledException += (_, e) => Diagnostics.Error("ui_fatal", e.Exception);
        Settings settings;
        try { settings = Settings.Load(); }
        catch (Exception error) { Diagnostics.Error("settings_load", error); settings = new(); }
        var main = new MainWindow(settings);
        main.Loaded += (_, _) => { UpdateService.Healthy(args); if (args.Contains("--background")) main.Collapse(); };
        app.Run(main);
        mutex.ReleaseMutex();
        return 0;
    }
}

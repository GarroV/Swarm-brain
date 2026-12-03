using System.Diagnostics;
using System.Security;
using Microsoft.Win32;
using System.Security.Principal;

namespace BumblebeeWin;

public static class Installation
{
    public const string TaskName = "BumblebeeWin Maintenance";
    public static int Configure(bool remove)
    {
        if (!UpdateService.Installed) return 1;
        try
        {
            using var run = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
            if (remove) run.DeleteValue("BumblebeeWin", false);
            else run.SetValue("BumblebeeWin", "\"" + UpdateService.InstalledExe + "\" --background");
            if (remove)
            {
                RunTask(["/Delete", "/TN", TaskName, "/F"]);
                return 0;
            }
            var user = SecurityElement.Escape(WindowsIdentity.GetCurrent().Name);
            var command = SecurityElement.Escape(UpdateService.InstalledExe);
            var boundary = DateTime.Now.AddMinutes(5).ToString("yyyy-MM-ddTHH:mm:ss");
            var xml = $"""
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
 <RegistrationInfo><Description>Check signed bumblebee win updates and recover an interrupted client.</Description></RegistrationInfo>
 <Triggers><TimeTrigger><Repetition><Interval>PT1H</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>{boundary}</StartBoundary><Enabled>true</Enabled></TimeTrigger></Triggers>
 <Principals><Principal id="Author"><UserId>{user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
 <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT7M</ExecutionTimeLimit></Settings>
 <Actions Context="Author"><Exec><Command>{command}</Command><Arguments>--maintenance</Arguments></Exec></Actions>
</Task>
""";
            var temp = Path.Combine(Path.GetTempPath(), "bumblebee-task-" + Guid.NewGuid() + ".xml");
            try { File.WriteAllText(temp, xml, System.Text.Encoding.Unicode); return RunTask(["/Create", "/TN", TaskName, "/XML", temp, "/F"]); }
            finally { File.Delete(temp); }
        }
        catch (Exception error) { Diagnostics.Error("installation", error); return 1; }
    }
    private static int RunTask(string[] arguments)
    {
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "schtasks.exe"))
            { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var value in arguments) start.ArgumentList.Add(value);
        using var process = Process.Start(start)!;
        var output = process.StandardOutput.ReadToEndAsync(); var errors = process.StandardError.ReadToEndAsync();
        process.WaitForExit(); Task.WaitAll(output, errors);
        Diagnostics.Write("maintenance_registration", new { exit = process.ExitCode });
        return process.ExitCode;
    }
}

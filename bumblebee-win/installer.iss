#ifndef PublishDir
  #define PublishDir "artifacts"
#endif
#define AppVersion "0.2.1"
[Setup]
AppId={{8142281B-33DE-412A-8AB9-17A93BDCFC04}
AppName=bumblebee win
AppVersion={#AppVersion}
AppPublisher=Swarm Brain
DefaultDirName={localappdata}\Programs\bumblebee-win
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.22000
OutputDir={#PublishDir}
OutputBaseFilename=bumblebee-win-{#AppVersion}-setup
SetupIconFile=Assets\bee.ico
UninstallDisplayIcon={app}\bumblebee-win.exe
AppMutex=Local\BumblebeeWin
CloseApplications=no
RestartApplications=no
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
[Files]
Source: "{#PublishDir}\bumblebee-win.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "README.md"; DestDir: "{app}"
Source: "USER-GUIDE.txt"; DestDir: "{app}"
Source: "THIRD-PARTY-NOTICES.md"; DestDir: "{app}"
Source: "licenses\*"; DestDir: "{app}\licenses"; Flags: recursesubdirs
[Icons]
Name: "{userprograms}\bumblebee win"; Filename: "{app}\bumblebee-win.exe"
[Run]
Filename: "{app}\bumblebee-win.exe"; Parameters: "--register"; Flags: runhidden waituntilterminated
Filename: "{app}\bumblebee-win.exe"; Description: "Start bumblebee win"; Flags: nowait postinstall skipifsilent
[UninstallRun]
Filename: "{app}\bumblebee-win.exe"; Parameters: "--unregister"; RunOnceId: "RemoveMaintenance"; Flags: runhidden waituntilterminated
; Recordings, credentials and logs in LocalAppData\BumblebeeWin are deliberately preserved.

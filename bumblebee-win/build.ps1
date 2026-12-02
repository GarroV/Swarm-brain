param([switch]$VerifyAudio, [string]$Output = "$PSScriptRoot\artifacts")
$ErrorActionPreference = 'Stop'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
Push-Location $PSScriptRoot
try {
    & dotnet publish BumblebeeWin.csproj -c Release --self-contained true `
        -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true `
        -p:RestoreLockedMode=true -o $Output
    if ($LASTEXITCODE -ne 0) { throw 'Windows publish failed' }
    $exe = Join-Path $Output 'bumblebee-win.exe'
    $checks = Join-Path $Output 'checks'
    $arguments = @('--selftest', '--output', ('"'+$checks+'"'))
    if ($VerifyAudio) { $arguments += '--audio' }
    $test = Start-Process -FilePath $exe -ArgumentList $arguments -Wait -PassThru
    if ($test.ExitCode -ne 0) { throw 'Client checks failed; inspect checks/selftest.json' }
    if ($VerifyAudio) {
        # Run on an interactive Windows desktop with microphone and render endpoints.
        $ui = Start-Process -FilePath $exe -ArgumentList @('--verify-ui', '--output', ('"'+$checks+'"')) -Wait -PassThru
        if ($ui.ExitCode -ne 0) { throw 'Desktop flow failed; inspect checks/ui-check.json' }
        & "$PSScriptRoot/save-verification.ps1" -Evidence $checks -Exe $exe
    }
    Copy-Item README.md, USER-GUIDE.txt, THIRD-PARTY-NOTICES.md -Destination $Output
    Copy-Item licenses -Destination $Output -Recurse -Force
    $hash = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  bumblebee-win.exe" | Set-Content (Join-Path $Output 'SHA256SUMS') -Encoding ASCII
    $package = Join-Path $Output 'bumblebee-win-0.2.0-win-x64.zip'
    Compress-Archive -Path $exe,(Join-Path $Output 'README.md'),(Join-Path $Output 'USER-GUIDE.txt'),(Join-Path $Output 'THIRD-PARTY-NOTICES.md'),(Join-Path $Output 'licenses'),(Join-Path $Output 'SHA256SUMS') -DestinationPath $package -Force
    Write-Output $package
} finally { Pop-Location }

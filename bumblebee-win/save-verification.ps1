param([Parameter(Mandatory)][string]$Evidence, [Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
$native = Get-Content -Raw -Encoding UTF8 (Join-Path $Evidence 'selftest.json') | ConvertFrom-Json
$ui = Get-Content -Raw -Encoding UTF8 (Join-Path $Evidence 'ui-check.json') | ConvertFrom-Json
if (-not $native.passed -or -not $ui.passed) { throw 'Native and UI checks must both pass' }
if ('real WASAPI system and microphone capture' -notin $native.evidence) { throw 'Physical audio check missing' }
if ('UI stop sends captured tracks through ingest contract' -notin $ui.evidence) { throw 'Screen walkthrough missing' }
$root = $PSScriptRoot
$files = @(Get-ChildItem $root -File | Where-Object { $_.Extension -in @('.cs','.xaml','.csproj','.manifest') -or $_.Name -in @('global.json','packages.lock.json') })
$files += @(Get-ChildItem (Join-Path $root 'Assets') -File)
$relative = [string[]]@($files | ForEach-Object { $_.FullName.Substring($root.Length+1).Replace('\','/') })
[Array]::Sort($relative, [StringComparer]::Ordinal)
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $lines = @($relative | ForEach-Object {
        $path = Join-Path $root $_
        $inputBytes = [IO.File]::ReadAllBytes($path)
        if ([IO.Path]::GetExtension($path) -notin @('.png','.ico')) {
            $text = [Text.Encoding]::UTF8.GetString($inputBytes).Replace("`r`n","`n")
            $inputBytes = [Text.Encoding]::UTF8.GetBytes($text)
        }
        $_ + "`0" + [BitConverter]::ToString($sha.ComputeHash($inputBytes)).Replace('-','').ToLowerInvariant()
    })
    $bytes = [Text.Encoding]::UTF8.GetBytes(($lines -join "`n") + "`n")
    $digest = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
} finally { $sha.Dispose() }
$report = [ordered]@{
    verified_at = [DateTimeOffset]::UtcNow.ToString('O')
    source_sha256 = $digest
    artifact_sha256 = (Get-FileHash $Exe -Algorithm SHA256).Hash.ToLowerInvariant()
    native = $native
    ui = $ui
}
$report | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $root 'verification.json') -Encoding UTF8

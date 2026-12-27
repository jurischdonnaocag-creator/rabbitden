[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'download-file.ps1')
$taskProjectRoot = Split-Path -Parent $PSScriptRoot
$taskElectronRoot = Join-Path $taskProjectRoot 'node_modules\electron'
$taskPackage = Get-Content -LiteralPath (Join-Path $taskElectronRoot 'package.json') -Raw | ConvertFrom-Json
$taskVersion = $taskPackage.version
if ($taskVersion -ne '45.8.2') { throw 'Unexpected Electron dependency version.' }
$taskDist = Join-Path $taskElectronRoot 'dist'
$taskVersionFile = Join-Path $taskDist 'version'
$taskPathFile = Join-Path $taskElectronRoot 'path.txt'
if ((Test-Path -LiteralPath $taskVersionFile) -and (Test-Path -LiteralPath (Join-Path $taskDist 'electron.exe')) -and ((Get-Content -LiteralPath $taskVersionFile -Raw).Trim().TrimStart('v') -eq $taskVersion)) {
    [IO.File]::WriteAllText($taskPathFile, 'electron.exe')
    return
}
$taskCache = Join-Path $PSScriptRoot 'downloads'
New-Item -ItemType Directory -Path $taskCache -Force | Out-Null
$taskArchiveName = "electron-v$taskVersion-win32-x64.zip"
$taskArchive = Join-Path $taskCache $taskArchiveName
$taskChecksums = Get-Content -LiteralPath (Join-Path $taskElectronRoot 'checksums.json') -Raw | ConvertFrom-Json
$taskExpectedHash = $taskChecksums.$taskArchiveName
if (-not $taskExpectedHash) { throw 'Electron package omitted the expected Windows archive checksum.' }
Get-OfficialFile -Uri "https://github.com/electron/electron/releases/download/v$taskVersion/$taskArchiveName" -Output $taskArchive -Sha256 $taskExpectedHash
if ((Get-FileHash -LiteralPath $taskArchive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskExpectedHash) { throw 'Official Electron archive checksum mismatch.' }
New-Item -ItemType Directory -Path $taskDist -Force | Out-Null
$task7zip = Join-Path $PSScriptRoot '7zip\7z.exe'
if (Test-Path -LiteralPath $task7zip) {
    & $task7zip x $taskArchive "-o$taskDist" -y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to extract Electron.' }
} else { Expand-Archive -LiteralPath $taskArchive -DestinationPath $taskDist -Force }
[IO.File]::WriteAllText($taskPathFile, 'electron.exe')
if (-not (Test-Path -LiteralPath (Join-Path $taskDist 'electron.exe'))) { throw 'Official Electron archive did not contain electron.exe.' }
Write-Output "Electron $taskVersion Windows x64 runtime ready."

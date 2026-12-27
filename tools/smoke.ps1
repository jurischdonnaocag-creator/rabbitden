# Installs, self-tests and uninstalls the built package. Meant for a clean CI machine.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ('rabbitden-smoke-' + [Guid]::NewGuid().ToString('N'))
$target = Join-Path $work 'app'
New-Item -ItemType Directory -Path $work | Out-Null
function Invoke-SelfTest([string]$Exe, [string]$Name) {
    $report = Join-Path $work "$Name.json"
    $p = Start-Process -FilePath $Exe -ArgumentList '--self-test', "`"$report`"" -PassThru
    if (-not $p.WaitForExit(120000)) { $p.Kill(); throw "$Name self-test timed out." }
    if (Test-Path -LiteralPath $report) { Get-Content -LiteralPath $report -Raw -Encoding UTF8 | Write-Output }
    if (-not (Test-Path -LiteralPath $report) -or -not (Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json).passed) { throw "$Name self-test failed." }
}
$portable = Join-Path $work 'portable'
Expand-Archive -LiteralPath (Join-Path $root "dist\RabbitDen-Portable-$Version-x64.zip") -DestinationPath $portable
Invoke-SelfTest (Join-Path $portable 'RabbitDen.exe') 'portable'
# NSIS requires /D to be last and unquoted.
$setup = Start-Process -FilePath (Join-Path $root "dist\RabbitDen-Setup-$Version-x64.exe") -ArgumentList '/S', "/D=$target" -Wait -PassThru
if ($setup.ExitCode -ne 0) { throw "Installer exited with $($setup.ExitCode)." }
Invoke-SelfTest (Join-Path $target 'RabbitDen.exe') 'installed'
# A silent uninstall must keep the user's data.
$dataDir = Join-Path $env:APPDATA (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).name
$dataFile = Join-Path $dataDir 'profiles.bin'
if (Test-Path -LiteralPath $dataDir) { throw "Refusing to run: $dataDir already exists. Use a clean machine." }
New-Item -ItemType Directory -Path $dataDir | Out-Null
Set-Content -LiteralPath $dataFile -Value 'smoke'
$uninstaller = Get-ChildItem -LiteralPath $target -Filter 'Uninstall*.exe' | Select-Object -First 1
Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -Wait
$deadline = (Get-Date).AddSeconds(60)
while ((Test-Path -LiteralPath (Join-Path $target 'RabbitDen.exe')) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
if (Test-Path -LiteralPath (Join-Path $target 'RabbitDen.exe')) { throw 'Uninstall left the application behind.' }
if (-not (Test-Path -LiteralPath $dataFile)) { throw 'Silent uninstall deleted user data.' }
Remove-Item -LiteralPath $dataDir -Recurse
Write-Output 'Install, self-test and uninstall passed.'

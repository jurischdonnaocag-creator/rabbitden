[CmdletBinding()]
param([switch]$SkipSetup)
$ErrorActionPreference = 'Stop'
$taskProjectRoot = $PSScriptRoot
$taskVersion = (Get-Content -LiteralPath (Join-Path $taskProjectRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if (-not $SkipSetup) { & (Join-Path $taskProjectRoot 'tools\setup.ps1') }
$taskNode = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $taskNode) { throw 'Node.js 22.16 or later is required.' }
$taskCore = Join-Path $taskProjectRoot 'bin\sing-box.exe'
if (-not (Test-Path -LiteralPath $taskCore)) { throw 'Missing sing-box core. Run tools\setup.ps1 first.' }
$taskBuilder = Join-Path $taskProjectRoot 'node_modules\electron-builder\cli.js'
if (-not (Test-Path -LiteralPath $taskBuilder)) { throw 'Missing build dependencies. Run tools\setup.ps1 first.' }
$env:PATH = (Split-Path -Parent $taskNode) + ';' + (Join-Path $taskProjectRoot 'tools') + ';' + $env:PATH
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
& (Join-Path $taskProjectRoot 'tools\prepare-builder.ps1')
Push-Location -LiteralPath $taskProjectRoot
try {
    & $taskNode --test 'test/*.test.cjs'
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed; installer build was stopped.' }
    & $taskNode $taskBuilder --win nsis zip --x64 --publish never
    if ($LASTEXITCODE -ne 0) { throw 'Installer build failed.' }
    $taskInstaller = Join-Path $taskProjectRoot "dist\RabbitDen-Setup-$taskVersion-x64.exe"
    if (-not (Test-Path -LiteralPath $taskInstaller)) { throw 'Expected installer was not produced.' }
    $taskHash = Get-FileHash -LiteralPath $taskInstaller -Algorithm SHA256
    "$($taskHash.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($taskInstaller))" | Set-Content -LiteralPath "$taskInstaller.sha256" -Encoding ascii
    $taskPortable = Join-Path $taskProjectRoot "dist\RabbitDen-Portable-$taskVersion-x64.zip"
    if (-not (Test-Path -LiteralPath $taskPortable)) { throw 'Expected portable ZIP was not produced.' }
    $taskPortableHash = Get-FileHash -LiteralPath $taskPortable -Algorithm SHA256
    "$($taskPortableHash.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($taskPortable))" | Set-Content -LiteralPath "$taskPortable.sha256" -Encoding ascii
    Get-Item -LiteralPath $taskInstaller | Select-Object FullName, Length
    Get-Item -LiteralPath $taskPortable | Select-Object FullName, Length
} finally { Pop-Location }

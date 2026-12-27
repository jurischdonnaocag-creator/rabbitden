[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$taskProjectRoot = Split-Path -Parent $PSScriptRoot
$taskNode = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $taskNode) { throw 'Install Node.js 22.16 or later, then rerun this script.' }
$env:PATH = (Split-Path -Parent $taskNode) + ';' + $env:PATH
$taskPnpmCommand = Get-Command pnpm.cmd,pnpm -ErrorAction SilentlyContinue | Select-Object -First 1
$taskLocalPnpm = Join-Path $PSScriptRoot 'pnpm\package\bin\pnpm.cjs'
if (-not $taskPnpmCommand -and -not (Test-Path -LiteralPath $taskLocalPnpm)) {
    $taskPnpmArchive = Join-Path $PSScriptRoot 'pnpm-11.25.0.tgz'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://registry.npmjs.org/pnpm/-/pnpm-11.25.0.tgz' -OutFile $taskPnpmArchive
    if ((Get-FileHash -LiteralPath $taskPnpmArchive -Algorithm SHA512).Hash.ToLowerInvariant() -ne '5cde925b4f075f725eb71fbae18a42ffe784524789f19b61c731cb8721ec28aaee160e01a8d5af4fedb2a42cdbf300efe23db356b0d4a17b4d63e11f8ab7c956') { throw 'pnpm checksum mismatch.' }
    New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot 'pnpm') -Force | Out-Null
    & tar -xzf $taskPnpmArchive -C (Join-Path $PSScriptRoot 'pnpm')
    if ($LASTEXITCODE -ne 0) { throw 'Failed to extract pnpm.' }
}
Push-Location -LiteralPath $taskProjectRoot
try {
    $taskInstallArguments = @('install', '--ignore-scripts', '--node-linker=hoisted')
    if (Test-Path -LiteralPath (Join-Path $taskProjectRoot 'pnpm-lock.yaml')) { $taskInstallArguments += '--frozen-lockfile' }
    if ($taskPnpmCommand) { & $taskPnpmCommand.Source @taskInstallArguments }
    else { & $taskNode $taskLocalPnpm @taskInstallArguments }
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    & (Join-Path $PSScriptRoot 'fetch-electron.ps1')
    & (Join-Path $PSScriptRoot 'fetch-core.ps1')
    & (Join-Path $PSScriptRoot 'prepare-builder.ps1')
} finally { Pop-Location }

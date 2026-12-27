[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'download-file.ps1')
$taskCache = Join-Path $PSScriptRoot 'downloads'
$taskBuilderRoot = Join-Path $PSScriptRoot 'builder'
New-Item -ItemType Directory -Path $taskCache,$taskBuilderRoot -Force | Out-Null
# These hashes are pinned by app-builder-lib 26.18.0. Every download is
# verified against them.
$taskTools = @(
    @{Release='nsis-3.0.4.1'; File='nsis-3.0.4.1.7z'; Hash='9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa'; Folder='nsis'; Probe='Bin\makensis.exe'},
    @{Release='nsis-resources-3.4.1'; File='nsis-resources-3.4.1.7z'; Hash='593a9a92ef958321293ac6a2ee61e64bf1bd543142a5bd6b3d310709cc924103'; Folder='nsis-resources'; Probe='plugins\x86-unicode\INetC.dll'},
    @{Release='winCodeSign-2.6.0'; File='winCodeSign-2.6.0.7z'; Hash='cdaec7154dda7cc31f88d886e2489379a0625a737d610b5ae7f62a12f16743a4'; Folder='rcedit'; Probe='rcedit-x64.exe'}
)
$task7zip = Join-Path $PSScriptRoot '7zip\7z.exe'
if (-not (Test-Path -LiteralPath $task7zip)) { $task7zip = Join-Path $env:ProgramFiles '7-Zip\7z.exe' }
if (-not (Test-Path -LiteralPath $task7zip)) { throw 'Install 7-Zip (https://www.7-zip.org/) to prepare the NSIS toolset, then rerun.' }
foreach ($taskTool in $taskTools) {
    $taskArchive = Join-Path $taskCache $taskTool.File
    Get-OfficialFile -Uri "https://github.com/electron-userland/electron-builder-binaries/releases/download/$($taskTool.Release)/$($taskTool.File)" -Output $taskArchive -Sha256 $taskTool.Hash
    $taskDestination = Join-Path $taskBuilderRoot $taskTool.Folder
    if (-not (Test-Path -LiteralPath (Join-Path $taskDestination $taskTool.Probe))) {
        New-Item -ItemType Directory -Path $taskDestination -Force | Out-Null
        if ($taskTool.Folder -eq 'rcedit') {
            & $task7zip x $taskArchive "-o$taskDestination" -y 'rcedit-x64.exe' 'rcedit-ia32.exe' | Out-Null
        } else { & $task7zip x $taskArchive "-o$taskDestination" -y | Out-Null }
        if ($LASTEXITCODE -ne 0) { throw "Failed to extract $($taskTool.Release)." }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $taskDestination $taskTool.Probe))) { throw "Missing required tool from $($taskTool.Release)." }
}
$env:ELECTRON_BUILDER_NSIS_DIR = Join-Path $taskBuilderRoot 'nsis'
$env:ELECTRON_BUILDER_NSIS_RESOURCES_DIR = Join-Path $taskBuilderRoot 'nsis-resources'
$env:ELECTRON_BUILDER_RCEDIT_PATH = Join-Path $taskBuilderRoot 'rcedit'

[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'download-file.ps1')
$taskVersion = '1.14.10'
$taskExpectedHash = 'd7511909646e200c4e37ca518755d9c111d890eb41db7314e88c92c5f8005a77'
$taskProjectRoot = Split-Path -Parent $PSScriptRoot
$taskCache = Join-Path $PSScriptRoot 'downloads'
$taskBin = Join-Path $taskProjectRoot 'bin'
New-Item -ItemType Directory -Path $taskCache,$taskBin -Force | Out-Null
$taskArchiveName = "sing-box-$taskVersion-windows-amd64.zip"
$taskArchive = Join-Path $taskCache $taskArchiveName
$taskArchiveUrl = "https://github.com/SagerNet/sing-box/releases/download/v$taskVersion/$taskArchiveName"
Get-OfficialFile -Uri $taskArchiveUrl -Output $taskArchive -Sha256 $taskExpectedHash
if ((Get-FileHash -LiteralPath $taskArchive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskExpectedHash) { throw 'Official sing-box archive checksum mismatch.' }
$taskExtract = Join-Path $taskCache "sing-box-$taskVersion-extracted"
if (-not (Test-Path -LiteralPath $taskExtract)) { New-Item -ItemType Directory -Path $taskExtract | Out-Null }
$task7zip = Join-Path $PSScriptRoot '7zip\7z.exe'
if (Test-Path -LiteralPath $task7zip) {
    & $task7zip x $taskArchive "-o$taskExtract" -y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to extract sing-box.' }
} else { Expand-Archive -LiteralPath $taskArchive -DestinationPath $taskExtract -Force }
$taskExtractedCore = Join-Path $taskExtract "sing-box-$taskVersion-windows-amd64\sing-box.exe"
if (-not (Test-Path -LiteralPath $taskExtractedCore)) { throw 'Official archive did not contain the expected executable.' }
Copy-Item -LiteralPath $taskExtractedCore -Destination (Join-Path $taskBin 'sing-box.exe') -Force
$taskLicense = Join-Path $taskBin 'LICENSE-sing-box.txt'
Get-OfficialFile -Uri "https://raw.githubusercontent.com/SagerNet/sing-box/v$taskVersion/LICENSE" -Output $taskLicense
$taskSource = Join-Path $taskBin "sing-box-$taskVersion-source.tar.gz"
Get-OfficialFile -Uri "https://api.github.com/repos/SagerNet/sing-box/tarball/v$taskVersion" -Output $taskSource
[ordered]@{ name='sing-box'; version=$taskVersion; platform='windows-amd64'; release="https://github.com/SagerNet/sing-box/releases/tag/v$taskVersion"; archive=$taskArchiveName; sha256=$taskExpectedHash; license='GPL-3.0-or-later'; source="sing-box-$taskVersion-source.tar.gz" } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskBin 'sing-box-release.json') -Encoding utf8
& (Join-Path $taskBin 'sing-box.exe') version
if ($LASTEXITCODE -ne 0) { throw 'sing-box core version check failed.' }

function Get-OfficialFile {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Uri, [Parameter(Mandatory)][string]$Output, [string]$Sha256)
    if (Test-Path -LiteralPath $Output) {
        if (-not $Sha256 -or ((Get-FileHash -LiteralPath $Output -Algorithm SHA256).Hash.ToLowerInvariant() -eq $Sha256.ToLowerInvariant())) { return }
    }
    $taskDownloadPartial = "$Output.partial"
    $taskCurl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if ($taskCurl) {
        & $taskCurl.Source --fail --location --silent --show-error --retry 3 --retry-all-errors --retry-delay 2 --connect-timeout 20 --max-time 300 --user-agent 'RabbitDen-build' --output $taskDownloadPartial $Uri
        if ($LASTEXITCODE -ne 0) { throw "Official download failed: $Uri" }
    } else { Invoke-WebRequest -Uri $Uri -Headers @{'User-Agent'='RabbitDen-build'} -OutFile $taskDownloadPartial }
    if ($Sha256 -and ((Get-FileHash -LiteralPath $taskDownloadPartial -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Sha256.ToLowerInvariant())) { throw "Official download checksum mismatch: $Uri" }
    Move-Item -LiteralPath $taskDownloadPartial -Destination $Output -Force
}

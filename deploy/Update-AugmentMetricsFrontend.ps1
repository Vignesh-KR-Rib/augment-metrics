<#
.SYNOPSIS
  Frontend-only refresh for the augment-metrics IIS site. Mirror-copies the
  pre-built Angular bundle into the WebRoot and recycles the web app pool.

.DESCRIPTION
  Intended for routine UI deploys after the full installer has been run once
  (see Install-AugmentMetricsIis.ps1 / docs/iis-hosting.md). Does NOT touch
  app pools other than the web pool, firewall rules, env vars, the API, or
  the SQLite database. Must be run from an ELEVATED PowerShell session.

  The frontend must already be built; this script does NOT invoke `ng build`.
#>
[CmdletBinding()]
param(
    [string]$WebRoot      = 'C:\inetpub\augment-metrics\web',
    [string]$WebSourceDir = (Join-Path $PSScriptRoot '..\frontend\dist\augment-metrics\browser'),
    [string]$WebPoolName  = 'augment-metrics-web'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-Elevated {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p  = New-Object Security.Principal.WindowsPrincipal($id)
    if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'This script must be run from an elevated PowerShell session.'
    }
}

function Ensure-Directory($path) {
    if (-not (Test-Path $path)) { New-Item -ItemType Directory -Path $path -Force | Out-Null }
}

function Mirror-Copy($src, $dst) {
    if (-not (Test-Path $src)) { throw "Source not found: $src" }
    Ensure-Directory $dst
    & robocopy $src $dst /MIR /NFL /NDL /NJH /NJS /NP /R:2 /W:2 | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE) copying $src -> $dst" }
}

Assert-Elevated

if (-not (Test-Path $WebSourceDir)) {
    throw "WebSourceDir not found: $WebSourceDir. Run 'ng build --configuration production --base-href /' first."
}
if (-not (Test-Path 'IIS:\')) { Import-Module WebAdministration -ErrorAction Stop }
if (-not (Test-Path "IIS:\AppPools\$WebPoolName")) {
    throw "App pool '$WebPoolName' not found. Run Install-AugmentMetricsIis.ps1 first."
}

Write-Host "Source : $WebSourceDir"
Write-Host "Target : $WebRoot"
Write-Host "AppPool: $WebPoolName"

Mirror-Copy $WebSourceDir $WebRoot

# Recycling is not strictly required for static-content updates, but it
# guarantees in-process caches (e.g. compressed-output cache) are cleared.
Write-Host "Recycling app pool '$WebPoolName'..."
Restart-WebAppPool -Name $WebPoolName

# Quick post-deploy summary so the transcript shows what landed.
Write-Host '---'
Get-ChildItem $WebRoot | Select-Object Name, Length, LastWriteTime |
    Format-Table -AutoSize | Out-String | Write-Host

Write-Host 'Frontend update complete.'

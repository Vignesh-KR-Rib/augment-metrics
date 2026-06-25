# Smoke test for the deployed augment-metrics IIS site.
$ErrorActionPreference = 'Continue'
$base = 'http://augment-metrics:8080'

Write-Host '=== resolution ==='
try {
    [System.Net.Dns]::GetHostAddresses('augment-metrics') | ForEach-Object { Write-Host $_.IPAddressToString }
} catch { Write-Host "DNS error: $_" }

Write-Host ''
Write-Host '=== /api/today ==='
try { Invoke-RestMethod -Uri "$base/api/today" -TimeoutSec 15 | ConvertTo-Json -Depth 4 }
catch { Write-Host "ERROR: $_" }

Write-Host ''
Write-Host '=== /api/manifest ==='
try {
    $m = Invoke-RestMethod -Uri "$base/api/manifest" -TimeoutSec 30
    $m | ConvertTo-Json -Depth 4
} catch { Write-Host "ERROR: $_" }

Write-Host ''
Write-Host '=== / (dashboard HTML, head) ==='
try {
    $html = Invoke-WebRequest -Uri "$base/" -UseBasicParsing -TimeoutSec 15
    Write-Host "status=$($html.StatusCode) length=$($html.Content.Length)"
    Write-Host ($html.Content.Substring(0, [Math]::Min(400, $html.Content.Length)))
} catch { Write-Host "ERROR: $_" }

Write-Host ''
Write-Host '=== /some/deep/route (SPA fallback) ==='
try {
    $html = Invoke-WebRequest -Uri "$base/some/deep/route" -UseBasicParsing -TimeoutSec 15
    Write-Host "status=$($html.StatusCode) length=$($html.Content.Length) (should match the dashboard length)"
} catch { Write-Host "ERROR: $_" }

Write-Host ''
Write-Host '=== SQLite file ==='
$db = 'C:\ProgramData\AugmentMetrics\metrics.db'
if (Test-Path $db) { Get-Item $db | Select-Object FullName, Length, LastWriteTime } else { Write-Host "NOT YET CREATED at $db" }

Write-Host ''
Write-Host '=== Default Web Site (must be unchanged) ==='
try {
    Import-Module WebAdministration -ErrorAction Stop
    Get-WebBinding -Name 'Default Web Site' | Select-Object protocol, bindingInformation, sslFlags | Format-Table -AutoSize
} catch { Write-Host "(needs admin to read \u2014 ok)" }

# Wrapper invoked under UAC. Runs the frontend-only update with a transcript.
$ErrorActionPreference = 'Continue'
$log = Join-Path $env:TEMP 'augment-metrics-update-frontend.log'
if (Test-Path $log) { Remove-Item $log -Force }
Start-Transcript -Path $log -Force | Out-Null
$exit = 0
try {
    & (Join-Path $PSScriptRoot 'Update-AugmentMetricsFrontend.ps1')
} catch {
    Write-Host "ERROR: $_"
    Write-Host $_.ScriptStackTrace
    $exit = 1
}
Stop-Transcript | Out-Null
exit $exit

# Wrapper invoked under UAC. Runs the install script with a transcript.
$ErrorActionPreference = 'Continue'
$log = Join-Path $env:TEMP 'augment-metrics-install.log'
if (Test-Path $log) { Remove-Item $log -Force }
Start-Transcript -Path $log -Force | Out-Null
$exit = 0
try {
    & (Join-Path $PSScriptRoot 'Install-AugmentMetricsIis.ps1')
} catch {
    Write-Host "ERROR: $_"
    Write-Host $_.ScriptStackTrace
    $exit = 1
}
Stop-Transcript | Out-Null
exit $exit

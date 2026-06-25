$log = Join-Path $env:TEMP 'augment-metrics-update-frontend.log'
if (Test-Path $log) { Remove-Item $log -Force }
$proc = Start-Process -FilePath powershell `
    -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',(Join-Path $PSScriptRoot '_run-update-frontend.ps1') `
    -Verb RunAs -Wait -PassThru
Write-Host ("exit-code=" + $proc.ExitCode)
Write-Host '---transcript---'
if (Test-Path $log) { Get-Content $log } else { Write-Host 'NO TRANSCRIPT' }

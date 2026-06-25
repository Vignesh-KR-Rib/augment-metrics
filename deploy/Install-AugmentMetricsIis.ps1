<#
.SYNOPSIS
  Installs the augment-metrics IIS site (Angular at /, .NET API at /api) on the
  local machine. Must be run from an ELEVATED PowerShell session.

.DESCRIPTION
  Hard constraints (see docs/iis-hosting.md):
    * Default Web Site and any port-80 binding are NEVER touched.
    * Exactly ONE inbound firewall rule is created, tightly scoped to:
        - TCP on the chosen port (default 8080) only,
        - the Private profile only,
        - the VPN InterfaceAlias only (default 'RIB Development Environment').
      No other ports, profiles, or interfaces are widened.
    * The site is reachable only from peers on the same VPN; off-VPN traffic
      is dropped because the rule's interface filter doesn't match.

  Idempotent: re-running the script updates artefacts and reapplies config.

.PARAMETER ApiToken
  Augment API bearer token. If omitted, the script prompts (SecureString).
#>
[CmdletBinding()]
param(
    [string]$SiteName        = 'augment-metrics',
    [string]$HostHeader      = 'augment-metrics',
    [int]   $Port            = 8080,
    [string]$WebRoot         = 'C:\inetpub\augment-metrics\web',
    [string]$ApiRoot         = 'C:\inetpub\augment-metrics\api',
    [string]$DbDir           = 'C:\ProgramData\AugmentMetrics',
    [string]$DbPath          = 'C:\ProgramData\AugmentMetrics\metrics.db',
    [string]$WebPoolName     = 'augment-metrics-web',
    [string]$ApiPoolName     = 'augment-metrics-api',
    [string]$WebSourceDir    = (Join-Path $PSScriptRoot '..\frontend\dist\augment-metrics\browser'),
    [string]$ApiSourceDir    = (Join-Path $PSScriptRoot '..\backend\bin\Publish'),
    [Security.SecureString]$ApiToken,
    # Fallback: file containing the token in plain text (e.g. appsettings.Development.json
    # with Augment.ApiToken). Read once, never logged.
    [string]$ApiTokenFromAppSettings = (Join-Path $PSScriptRoot '..\backend\appsettings.Development.json'),
    # VPN inbound rule. Scoped to one InterfaceAlias + the Private profile so traffic
    # from the Wi-Fi / Public profile is still dropped. No other ports are touched.
    [string]$FirewallRuleName    = 'augment-metrics-vpn-inbound',
    [string]$VpnInterfaceAlias   = 'RIB Development Environment',
    [string]$FirewallProfile     = 'Private'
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

function Snapshot-DefaultWebSiteBindings {
    try {
        $s = Get-Website -Name 'Default Web Site' -ErrorAction Stop
        return ($s.Bindings.Collection | ForEach-Object {
            "$($_.protocol) $($_.bindingInformation) sslFlags=$($_.sslFlags)"
        }) -join '; '
    } catch { return '<no Default Web Site>' }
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

function Ensure-AppPool($name) {
    if (-not (Test-Path "IIS:\AppPools\$name")) {
        New-WebAppPool -Name $name | Out-Null
    }
    Set-ItemProperty "IIS:\AppPools\$name" -Name managedRuntimeVersion -Value ''
    Set-ItemProperty "IIS:\AppPools\$name" -Name startMode             -Value 'AlwaysRunning'
    Set-ItemProperty "IIS:\AppPools\$name" -Name processModel.idleTimeout -Value '00:00:00'
}

function Set-AppPoolEnv($poolName, [hashtable]$vars) {
    $items = $vars.GetEnumerator() | ForEach-Object { @{ name = $_.Key; value = $_.Value } }
    Set-ItemProperty "IIS:\AppPools\$poolName" -Name 'environmentVariables.collection' -Value $items
}

function Grant-Modify($identity, $path) {
    $acl  = Get-Acl $path
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        $identity, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.SetAccessRule($rule)
    Set-Acl -Path $path -AclObject $acl
}

function Add-HostsEntry($ip, $name) {
    $hosts = "$env:WINDIR\System32\drivers\etc\hosts"
    $line  = "$ip`t$name"
    $existing = Get-Content $hosts -ErrorAction SilentlyContinue
    if ($existing -notmatch "^\s*$ip\s+$name\s*$") {
        Add-Content -Path $hosts -Value "`r`n# Added by Install-AugmentMetricsIis.ps1`r`n$line"
    }
}

function Ensure-VpnInboundRule($name, $port, $interfaceAlias, $profile) {
    # PPP/VPN adapters aren't returned by Get-NetAdapter, so probe via
    # Get-NetIPInterface (covers PPP, virtual and physical NICs).
    $iface = Get-NetIPInterface -InterfaceAlias $interfaceAlias -ErrorAction SilentlyContinue
    if (-not $iface) {
        Write-Warning "Interface '$interfaceAlias' not present; skipping firewall rule. Connect to the VPN and re-run."
        return
    }
    $existing = Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
    if ($existing) { $existing | Remove-NetFirewallRule }
    New-NetFirewallRule `
        -DisplayName $name `
        -Description 'augment-metrics: allow VPN peers to reach IIS site on TCP 8080. Public profile stays closed.' `
        -Direction Inbound -Action Allow -Enabled True `
        -Protocol TCP -LocalPort $port `
        -Profile $profile `
        -InterfaceAlias $interfaceAlias | Out-Null
    Write-Host "Firewall rule '$name' applied: TCP $port, profile=$profile, interface='$interfaceAlias'."
}

# ---- main -----------------------------------------------------------------
Assert-Elevated
Import-Module WebAdministration

$plainToken = $null
if ($ApiToken) {
    $plainToken = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ApiToken))
} elseif ($ApiTokenFromAppSettings -and (Test-Path $ApiTokenFromAppSettings)) {
    try {
        $cfg = Get-Content $ApiTokenFromAppSettings -Raw | ConvertFrom-Json
        $plainToken = $cfg.Augment.ApiToken
        Write-Host "Using Augment:ApiToken from $ApiTokenFromAppSettings"
    } catch { }
}
if ([string]::IsNullOrWhiteSpace($plainToken)) {
    $sec = Read-Host -AsSecureString -Prompt 'Augment API token (Augment__ApiToken)'
    $plainToken = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
if ([string]::IsNullOrWhiteSpace($plainToken)) { throw 'Empty API token.' }

$beforeBindings = Snapshot-DefaultWebSiteBindings
Write-Host "Default Web Site bindings BEFORE: $beforeBindings"

# 1. Filesystem
Ensure-Directory (Split-Path $WebRoot -Parent)
Ensure-Directory $WebRoot
Ensure-Directory $ApiRoot
Ensure-Directory $DbDir

# 2. Stop app pools (if they exist) so we can overwrite locked DLLs
foreach ($p in @($WebPoolName, $ApiPoolName)) {
    if (Test-Path "IIS:\AppPools\$p") {
        try { Stop-WebAppPool -Name $p -ErrorAction Stop } catch { }
    }
}

# 3. Copy artefacts
Mirror-Copy $WebSourceDir $WebRoot
Mirror-Copy $ApiSourceDir $ApiRoot

# 4. App pools
Ensure-AppPool $WebPoolName
Ensure-AppPool $ApiPoolName
Set-AppPoolEnv $ApiPoolName @{
    'Augment__ApiToken'      = $plainToken
    'Storage__DbPath'        = $DbPath
    'ASPNETCORE_ENVIRONMENT' = 'Production'
}

# 5. ACL on data dir for the API pool identity
Grant-Modify "IIS AppPool\$ApiPoolName" $DbDir

# 6. Site + sub-app
if (Get-Website -Name $SiteName -ErrorAction SilentlyContinue) {
    Set-ItemProperty "IIS:\Sites\$SiteName" -Name physicalPath    -Value $WebRoot
    Set-ItemProperty "IIS:\Sites\$SiteName" -Name applicationPool -Value $WebPoolName
    Get-WebBinding -Name $SiteName | Remove-WebBinding
    New-WebBinding  -Name $SiteName -Protocol http -IPAddress '*' -Port $Port -HostHeader $HostHeader | Out-Null
} else {
    New-Website -Name $SiteName -PhysicalPath $WebRoot -ApplicationPool $WebPoolName `
        -Port $Port -HostHeader $HostHeader -Force | Out-Null
}
Set-ItemProperty "IIS:\Sites\$SiteName" -Name applicationDefaults.preloadEnabled -Value $true
Set-ItemProperty "IIS:\Sites\$SiteName" -Name serverAutoStart -Value $true

if (Get-WebApplication -Site $SiteName -Name 'api' -ErrorAction SilentlyContinue) {
    Set-ItemProperty "IIS:\Sites\$SiteName\api" -Name physicalPath    -Value $ApiRoot
    Set-ItemProperty "IIS:\Sites\$SiteName\api" -Name applicationPool -Value $ApiPoolName
} else {
    New-WebApplication -Site $SiteName -Name 'api' -PhysicalPath $ApiRoot -ApplicationPool $ApiPoolName -Force | Out-Null
}
Set-ItemProperty "IIS:\Sites\$SiteName\api" -Name preloadEnabled -Value $true

# 7. Hosts file (loopback) so the host header resolves locally
Add-HostsEntry '127.0.0.1' $HostHeader

# 8. Inbound firewall rule scoped to the VPN interface + Private profile only
Ensure-VpnInboundRule $FirewallRuleName $Port $VpnInterfaceAlias $FirewallProfile

# 9. Start pools and site
Start-WebAppPool -Name $WebPoolName
Start-WebAppPool -Name $ApiPoolName
Start-Website   -Name $SiteName

# 10. Verify Default Web Site untouched
$afterBindings = Snapshot-DefaultWebSiteBindings
Write-Host "Default Web Site bindings AFTER:  $afterBindings"
if ($beforeBindings -ne $afterBindings) {
    throw "Default Web Site bindings changed! Before: '$beforeBindings'  After: '$afterBindings'"
}

Write-Host ""
Write-Host "augment-metrics installed."
Write-Host "Smoke test (from a host on the same VPN network):"
Write-Host "  Invoke-RestMethod http://${HostHeader}:${Port}/api/today    # { today = '...' }"
Write-Host "  Invoke-RestMethod http://${HostHeader}:${Port}/api/manifest"
Write-Host "  Open http://${HostHeader}:${Port}/ in a browser              # dashboard"
